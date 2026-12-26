import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Bug,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  FileArchive,
  FileCode2,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_SEVERITIES,
  FEEDBACK_STATUSES,
  type FeedbackBatchPatchResponse,
  type FeedbackCategory,
  type FeedbackDetailRecord,
  type FeedbackListResponse,
  type FeedbackSeverity,
  type FeedbackStatus,
  type FeedbackStatusCounts,
  type FeedbackSummaryItem,
} from '../../../shared/sandstorm-feedback';
import { triggerSafeBlobDownload } from '../../components/canvas-compat';
import { copyTextSafe } from '../../components/clipboard-safe';
import { apiJson } from '../../lib/api';
import {
  buildAgentDiagnosticZip,
  buildFeedbackClusters,
  copyDataUrlImageToClipboard,
  DEFAULT_AGENT_PROMPT_OPTIONS,
  downloadDataUrlImage,
  extractAnomalies,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_SEVERITY_LABELS,
  FEEDBACK_STATUS_LABELS,
  formatBatchReportsForAgent,
  formatSingleReportForAgent,
  inferSourceHints,
  type AgentPromptOptions,
} from './feedback-agent-export';

type Props = {
  initialReportId?: string;
  navigationNonce?: number;
  onCountsChange?: (counts: FeedbackStatusCounts) => void;
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
};

const AGENT_PREF_STORAGE_KEY = 'secret:admin-feedback-agent-opts-v1';
const PAGE_LIMIT = 40;

const QUICK_ADMIN_NOTES = [
  '已交 Agent 排查定位',
  '已复现，待下版修复',
  '已由 Agent 修复并合入 main',
  '信息不足 / 暂无法复现',
] as const;

type InspectorSubTab = 'overview' | 'errors' | 'events' | 'raw';

function readAgentPromptOptions(): AgentPromptOptions {
  if (typeof window === 'undefined') return DEFAULT_AGENT_PROMPT_OPTIONS;
  try {
    const raw = window.localStorage.getItem(AGENT_PREF_STORAGE_KEY);
    if (!raw) return DEFAULT_AGENT_PROMPT_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<AgentPromptOptions>;
    return {
      mode: parsed.mode === 'full' ? 'full' : 'compact',
      includeSourceHints: parsed.includeSourceHints !== false,
      includeReproTestRule: parsed.includeReproTestRule !== false,
      includeAgentsMdRule: parsed.includeAgentsMdRule !== false,
      includeMinimalDiffRule: parsed.includeMinimalDiffRule !== false,
    };
  } catch {
    return DEFAULT_AGENT_PROMPT_OPTIONS;
  }
}

function formatTimeShort(iso: string): string {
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
    return iso.slice(5, 16).replace('T', ' ');
  }
}

function getSeverityBadgeClass(severity: FeedbackSeverity): string {
  if (severity === 'critical') {
    return 'border-postmark/50 bg-postmark/15 text-postmark font-semibold';
  }
  if (severity === 'high') {
    return 'border-amber-500/45 bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium';
  }
  if (severity === 'medium') {
    return 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300';
  }
  return 'border-hairline bg-paper text-ink-muted';
}

function getStatusBadgeClass(status: FeedbackStatus): string {
  if (status === 'open') {
    return 'border-postmark/40 bg-postmark/12 text-postmark';
  }
  if (status === 'triaged') {
    return 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300';
  }
  if (status === 'resolved') {
    return 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
  }
  return 'border-hairline bg-surface text-ink-muted';
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export default function FeedbackAdminPanel({
  initialReportId,
  navigationNonce,
  onCountsChange,
  onStatus,
  onError,
}: Props) {
  // List & filter state
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackStatus>('open');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FeedbackCategory>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | FeedbackSeverity>('all');
  const [onlyScreenshot, setOnlyScreenshot] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');

  const [items, setItems] = useState<FeedbackSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<FeedbackStatusCounts>({
    open: 0,
    triaged: 0,
    resolved: 0,
    closed: 0,
    total: 0,
    criticalOpen: 0,
    withScreenshot: 0,
    withErrors: 0,
  });
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Detail state & detail cache (for fast batch Agent export without redundant fetches)
  const detailCacheRef = useRef<Map<string, FeedbackDetailRecord>>(new Map());
  const [activeId, setActiveId] = useState<string | null>(initialReportId || null);
  const [detail, setDetail] = useState<FeedbackDetailRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorSubTab>('overview');

  // Triage form state
  const [editStatus, setEditStatus] = useState<FeedbackStatus>('open');
  const [editNote, setEditNote] = useState('');
  const [savingTriage, setSavingTriage] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Selection & Batch Agent Export state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [agentOpts, setAgentOpts] = useState<AgentPromptOptions>(readAgentPromptOptions);
  const [showAgentOpts, setShowAgentOpts] = useState(false);
  const [agentBusyLabel, setAgentBusyLabel] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Batch triage bar state
  const [showBatchTriage, setShowBatchTriage] = useState(false);
  const [batchStatus, setBatchStatus] = useState<FeedbackStatus>('resolved');
  const [batchNote, setBatchNote] = useState('');
  const [batchAppendNote, setBatchAppendNote] = useState(true);
  const [savingBatch, setSavingBatch] = useState(false);

  // Native <dialog closedby="any"> screenshot lightbox
  const lightboxRef = useRef<HTMLDialogElement>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const updateAgentOpts = useCallback((patch: Partial<AgentPromptOptions>) => {
    setAgentOpts((prev) => {
      const next = { ...prev, ...patch };
      try {
        window.localStorage.setItem(AGENT_PREF_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  }, []);

  const flashCopied = useCallback((key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 2000);
  }, []);

  const fetchList = useCallback(
    async (opts?: { offset?: number; append?: boolean; silent?: boolean }) => {
      const offset = opts?.offset ?? 0;
      const append = Boolean(opts?.append);
      if (append) setLoadingMore(true);
      else if (!opts?.silent) setLoading(true);

      const params = new URLSearchParams();
      params.set('limit', String(PAGE_LIMIT));
      params.set('offset', String(offset));
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (severityFilter !== 'all') params.set('severity', severityFilter);
      if (onlyScreenshot) params.set('hasScreenshot', '1');
      if (onlyErrors) params.set('hasErrors', '1');
      if (appliedQuery.trim()) params.set('q', appliedQuery.trim());

      try {
        const res = await apiJson<FeedbackListResponse>(
          `/api/sandstorm/feedback?${params.toString()}`,
          { cache: 'no-store' },
        );
        setTotal(res.total);
        if (res.counts) {
          setCounts(res.counts);
          onCountsChange?.(res.counts);
        }
        setItems((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
        });
        if (!append && !initialReportId) {
          setActiveId((cur) => {
            if (cur && res.items.some((x) => x.id === cur)) return cur;
            return res.items[0]?.id ?? null;
          });
        }
      } catch (err) {
        onError?.(err instanceof Error ? err.message : '加载问题反馈列表失败');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [
      statusFilter,
      categoryFilter,
      severityFilter,
      onlyScreenshot,
      onlyErrors,
      appliedQuery,
      initialReportId,
      onCountsChange,
      onError,
    ],
  );

  useEffect(() => {
    void fetchList({ offset: 0, append: false });
  }, [fetchList]);

  // Deep-link jump from SystemLogsPanel (/admin?tab=feedback&id=FB-...)
  useEffect(() => {
    if (!initialReportId) return;
    setStatusFilter('all');
    setActiveId(initialReportId);
  }, [initialReportId, navigationNonce]);

  const fetchReportDetail = useCallback(
    async (reportId: string, forceRefresh = false): Promise<FeedbackDetailRecord> => {
      if (!forceRefresh) {
        const cached = detailCacheRef.current.get(reportId);
        if (cached) return cached;
      }
      const res = await apiJson<{ ok: true; report: FeedbackDetailRecord }>(
        `/api/sandstorm/feedback/${encodeURIComponent(reportId)}`,
        { cache: 'no-store' },
      );
      detailCacheRef.current.set(reportId, res.report);
      return res.report;
    },
    [],
  );

  // Load selected detail
  useEffect(() => {
    if (!activeId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setConfirmDeleteId(null);
    void fetchReportDetail(activeId)
      .then((rec) => {
        if (cancelled) return;
        setDetail(rec);
        setEditStatus(rec.status);
        setEditNote(rec.adminNote || '');
      })
      .catch((err) => {
        if (cancelled) return;
        setDetail(null);
        onError?.(err instanceof Error ? err.message : `加载反馈 ${activeId} 详情失败`);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, fetchReportDetail, onError]);

  // Native <dialog closedby="any"> lightbox lifecycle + Safari fallback light-dismiss
  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;
    if (lightboxOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [lightboxOpen]);

  const handleLightboxClick = useCallback((event: React.MouseEvent<HTMLDialogElement>) => {
    const dialog = lightboxRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const inside =
      rect.top <= event.clientY &&
      event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX &&
      event.clientX <= rect.left + rect.width;
    if (!inside) dialog.close();
  }, []);

  const clusters = useMemo(() => buildFeedbackClusters(items), [items]);
  const activeAnomalies = useMemo(() => (detail ? extractAnomalies(detail) : []), [detail]);
  const activeSourceHints = useMemo(
    () =>
      detail
        ? inferSourceHints({
            category: detail.category,
            map: detail.map,
            mode: detail.mode,
            isOnline: detail.isOnline,
            errorCount: detail.errorCount,
          })
        : [],
    [detail],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    setSelectedIds(new Set(items.map((x) => x.id)));
  }, [items]);

  const selectAllOpenVisible = useCallback(() => {
    const openIds = items.filter((x) => x.status === 'open').map((x) => x.id);
    if (openIds.length === 0) {
      onStatus?.('当前列表没有待处理 (open) 反馈，可切换状态筛选后勾选。');
      return;
    }
    setSelectedIds(new Set(openIds));
    onStatus?.(`已勾选当前列表中 ${openIds.length} 条待处理反馈。`);
  }, [items, onStatus]);

  const loadDetailsForIds = useCallback(
    async (ids: string[]): Promise<FeedbackDetailRecord[]> => {
      const records: FeedbackDetailRecord[] = [];
      for (const id of ids) {
        const rec = await fetchReportDetail(id);
        records.push(rec);
      }
      return records;
    },
    [fetchReportDetail],
  );

  const handleCopySingleForAgent = useCallback(
    async (reportId: string) => {
      setAgentBusyLabel(`正在整理 ${reportId}…`);
      onError?.('');
      try {
        const rec = await fetchReportDetail(reportId);
        const md = formatSingleReportForAgent(rec, agentOpts);
        const ok = await copyTextSafe(md);
        if (!ok) throw new Error('浏览器拒绝写入剪贴板，请改用「导出诊断包 (.zip)」');
        flashCopied(`agent:${reportId}`);
        onStatus?.(
          `已复制 ${reportId} 的 Agent ${agentOpts.mode === 'compact' ? '精简定位' : '完整取证'}提示词（${md.length.toLocaleString()} 字符）${rec.screenshotDataUrl ? '；本单含截图，可点「复制截图」一并粘贴' : ''}。`,
        );
      } catch (err) {
        onError?.(err instanceof Error ? err.message : '生成 Agent 提示词失败');
      } finally {
        setAgentBusyLabel(null);
      }
    },
    [agentOpts, fetchReportDetail, flashCopied, onError, onStatus],
  );

  const handleCopyBatchForAgent = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setAgentBusyLabel(`正在拉取 ${ids.length} 条现场并聚合 Prompt…`);
    onError?.('');
    try {
      const records = await loadDetailsForIds(ids);
      const md = formatBatchReportsForAgent(records, agentOpts);
      const ok = await copyTextSafe(md);
      if (!ok) throw new Error('剪贴板写入失败，请使用「导出 Agent 诊断包 (.zip)」');
      flashCopied('batch:prompt');
      onStatus?.(
        `已复制 ${records.length} 条反馈的批量 Agent 排查提示词（${md.length.toLocaleString()} 字符），可直接粘贴开工。`,
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '生成批量 Agent 提示词失败');
    } finally {
      setAgentBusyLabel(null);
    }
  }, [selectedIds, loadDetailsForIds, agentOpts, flashCopied, onError, onStatus]);

  const handleExportAgentZip = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      setAgentBusyLabel(`正在打包 ${ids.length} 条诊断 ZIP…`);
      onError?.('');
      try {
        const records = await loadDetailsForIds(ids);
        const zipBytes = buildAgentDiagnosticZip(records, agentOpts);
        const copy = new Uint8Array(zipBytes.byteLength);
        copy.set(zipBytes);
        const blob = new Blob([copy.buffer], { type: 'application/zip' });
        const stamp = new Date().toISOString().slice(0, 10);
        const filename =
          records.length === 1
            ? `sandstorm-agent-${records[0]!.id}.zip`
            : `sandstorm-agent-batch-${stamp}-${records.length}items.zip`;
        triggerSafeBlobDownload(blob, filename);
        const shotCount = records.filter((r) => Boolean(r.screenshotDataUrl)).length;
        onStatus?.(
          `已导出 Agent 诊断包 ${filename}（含 AGENT-PROMPT.md、${records.length} 份结构化 JSON 与 ${shotCount} 张解码原图）。`,
        );
      } catch (err) {
        onError?.(err instanceof Error ? err.message : '导出 Agent 诊断包失败');
      } finally {
        setAgentBusyLabel(null);
      }
    },
    [loadDetailsForIds, agentOpts, onError, onStatus],
  );

  const handleCopyScreenshotImage = useCallback(async () => {
    if (!detail?.screenshotDataUrl) return;
    onError?.('');
    const ok = await copyDataUrlImageToClipboard(detail.screenshotDataUrl);
    if (ok) {
      flashCopied(`shot:${detail.id}`);
      onStatus?.(`已将 ${detail.id} 现场截图复制为 PNG 图片，可直接 Ctrl+V 粘贴到 Agent 对话框。`);
    } else {
      onError?.('当前浏览器上下文不支持图片剪贴板写入，请点击「下载原图」或「导出诊断包 (.zip)」。');
    }
  }, [detail, flashCopied, onError, onStatus]);

  const handleCopyRawStateJson = useCallback(async () => {
    if (!detail) return;
    const text = JSON.stringify(detail.state ?? {}, null, 2);
    const ok = await copyTextSafe(text);
    if (ok) {
      flashCopied(`json:${detail.id}`);
      onStatus?.(`已复制 ${detail.id} 原始脱敏状态 JSON。`);
    } else {
      onError?.('复制 JSON 失败');
    }
  }, [detail, flashCopied, onError, onStatus]);

  const handleSaveTriage = useCallback(async () => {
    if (!detail) return;
    setSavingTriage(true);
    onError?.('');
    try {
      const res = await apiJson<{
        ok: true;
        report: { id: string; status: FeedbackStatus; adminNote: string };
      }>(`/api/sandstorm/feedback/${encodeURIComponent(detail.id)}`, {
        method: 'PATCH',
        json: { status: editStatus, adminNote: editNote },
      });
      const updatedDetail: FeedbackDetailRecord = {
        ...detail,
        status: res.report.status,
        adminNote: res.report.adminNote,
      };
      detailCacheRef.current.set(detail.id, updatedDetail);
      setDetail(updatedDetail);
      setItems((prev) =>
        prev.map((item) =>
          item.id === detail.id
            ? { ...item, status: res.report.status, adminNote: res.report.adminNote }
            : item,
        ),
      );
      void fetchList({ offset: 0, append: false, silent: true });
      onStatus?.(`已更新 ${detail.id} 状态为「${FEEDBACK_STATUS_LABELS[res.report.status]}」。`);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '保存分诊备注失败');
    } finally {
      setSavingTriage(false);
    }
  }, [detail, editStatus, editNote, fetchList, onError, onStatus]);

  const handleDeleteReport = useCallback(
    async (reportId: string) => {
      setDeleting(true);
      onError?.('');
      try {
        await apiJson(`/api/sandstorm/feedback/${encodeURIComponent(reportId)}`, {
          method: 'DELETE',
        });
        detailCacheRef.current.delete(reportId);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(reportId);
          return next;
        });
        setConfirmDeleteId(null);
        setActiveId((cur) => (cur === reportId ? null : cur));
        await fetchList({ offset: 0, append: false });
        onStatus?.(`已删除反馈单 ${reportId}。`);
      } catch (err) {
        onError?.(err instanceof Error ? err.message : '删除反馈单失败');
      } finally {
        setDeleting(false);
      }
    },
    [fetchList, onError, onStatus],
  );

  const handleBatchTriageSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      const ids = Array.from(selectedIds);
      if (ids.length === 0) return;
      setSavingBatch(true);
      onError?.('');
      try {
        const res = await apiJson<FeedbackBatchPatchResponse>('/api/sandstorm/feedback/batch', {
          method: 'POST',
          json: {
            ids,
            status: batchStatus,
            ...(batchNote.trim() ? { adminNote: batchNote.trim(), appendNote: batchAppendNote } : {}),
          },
        });
        for (const id of res.ids) {
          detailCacheRef.current.delete(id);
        }
        setShowBatchTriage(false);
        setBatchNote('');
        setSelectedIds(new Set());
        await fetchList({ offset: 0, append: false });
        if (activeId && res.ids.includes(activeId)) {
          const fresh = await fetchReportDetail(activeId, true);
          setDetail(fresh);
          setEditStatus(fresh.status);
          setEditNote(fresh.adminNote || '');
        }
        onStatus?.(
          `已批量更新 ${res.updated} 条反馈状态为「${FEEDBACK_STATUS_LABELS[batchStatus]}」。`,
        );
      } catch (err) {
        onError?.(err instanceof Error ? err.message : '批量更新失败');
      } finally {
        setSavingBatch(false);
      }
    },
    [selectedIds, batchStatus, batchNote, batchAppendNote, fetchList, activeId, fetchReportDetail, onError, onStatus],
  );

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAppliedQuery(searchInput);
  };

  const hasActiveFilter =
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    severityFilter !== 'all' ||
    onlyScreenshot ||
    onlyErrors ||
    Boolean(appliedQuery.trim());

  const handleResetFilters = () => {
    setStatusFilter('all');
    setCategoryFilter('all');
    setSeverityFilter('all');
    setOnlyScreenshot(false);
    setOnlyErrors(false);
    setSearchInput('');
    setAppliedQuery('');
  };

  const detailState = useMemo(() => asObj(detail?.state) ?? {}, [detail]);
  const detailMatch = useMemo(() => asObj(detailState.match), [detailState]);
  const detailPlayer = useMemo(() => asObj(detailState.player), [detailState]);
  const detailWorldSync = useMemo(() => asObj(detailState.worldSync), [detailState]);
  const detailClient = useMemo(() => asObj(detailState.client), [detailState]);
  const detailErrors = useMemo(
    () => (Array.isArray(detailState.runtimeErrors) ? detailState.runtimeErrors : []),
    [detailState],
  );
  const detailEvents = useMemo(
    () => (Array.isArray(detailState.recentEvents) ? detailState.recentEvents : []),
    [detailState],
  );

  return (
    <div className="space-y-4">
      {/* KPI Quick Filter Strip */}
      <section aria-label="问题反馈统计概览" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <button
          type="button"
          onClick={() => {
            setStatusFilter('open');
            setSeverityFilter('all');
            setOnlyScreenshot(false);
            setOnlyErrors(false);
          }}
          className={[
            'rounded-[16px] border p-3.5 text-left transition-colors',
            statusFilter === 'open' && severityFilter === 'all' && !onlyScreenshot && !onlyErrors
              ? 'border-postmark/50 bg-postmark/10'
              : 'border-hairline bg-surface/90 hover:border-hairline-strong',
          ].join(' ')}
        >
          <div className="text-[11.5px] text-ink-muted">待处理 (Open)</div>
          <div className="tabular-nums-mono mt-1 text-[22px] font-semibold text-postmark">
            {counts.open}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('open');
            setSeverityFilter('critical');
          }}
          className={[
            'rounded-[16px] border p-3.5 text-left transition-colors',
            severityFilter === 'critical'
              ? 'border-postmark/60 bg-postmark/15'
              : 'border-hairline bg-surface/90 hover:border-hairline-strong',
          ].join(' ')}
        >
          <div className="text-[11.5px] text-ink-muted">紧急未处理</div>
          <div className="tabular-nums-mono mt-1 text-[22px] font-semibold text-postmark">
            {counts.criticalOpen}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('triaged');
            setSeverityFilter('all');
          }}
          className={[
            'rounded-[16px] border p-3.5 text-left transition-colors',
            statusFilter === 'triaged'
              ? 'border-amber-500/50 bg-amber-500/12'
              : 'border-hairline bg-surface/90 hover:border-hairline-strong',
          ].join(' ')}
        >
          <div className="text-[11.5px] text-ink-muted">已分诊 (Triaged)</div>
          <div className="tabular-nums-mono mt-1 text-[22px] font-semibold text-amber-600 dark:text-amber-300">
            {counts.triaged}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('resolved');
            setSeverityFilter('all');
          }}
          className={[
            'rounded-[16px] border p-3.5 text-left transition-colors',
            statusFilter === 'resolved'
              ? 'border-emerald-500/50 bg-emerald-500/12'
              : 'border-hairline bg-surface/90 hover:border-hairline-strong',
          ].join(' ')}
        >
          <div className="text-[11.5px] text-ink-muted">已修复 (Resolved)</div>
          <div className="tabular-nums-mono mt-1 text-[22px] font-semibold text-emerald-600 dark:text-emerald-300">
            {counts.resolved}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('all');
            setOnlyScreenshot((prev) => !prev);
          }}
          className={[
            'rounded-[16px] border p-3.5 text-left transition-colors',
            onlyScreenshot
              ? 'border-accent/55 bg-accent/12'
              : 'border-hairline bg-surface/90 hover:border-hairline-strong',
          ].join(' ')}
        >
          <div className="text-[11.5px] text-ink-muted">附现场截图</div>
          <div className="tabular-nums-mono mt-1 text-[22px] font-semibold text-ink">
            {counts.withScreenshot}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('all');
            setOnlyErrors((prev) => !prev);
          }}
          className={[
            'rounded-[16px] border p-3.5 text-left transition-colors',
            onlyErrors
              ? 'border-postmark/50 bg-postmark/12'
              : 'border-hairline bg-surface/90 hover:border-hairline-strong',
          ].join(' ')}
        >
          <div className="text-[11.5px] text-ink-muted">含运行报错</div>
          <div className="tabular-nums-mono mt-1 text-[22px] font-semibold text-ink">
            {counts.withErrors}
          </div>
        </button>
      </section>

      {/* Agent Optimization Toolbar + Clustering Bar */}
      <section className="rounded-[20px] border border-hairline bg-surface/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/35 bg-accent/12 px-2.5 py-1 text-[12px] font-medium text-accent">
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Agent 喂料工具箱</span>
            </span>

            <div className="inline-flex rounded-full border border-hairline bg-paper p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => updateAgentOpts({ mode: 'compact' })}
                className={[
                  'rounded-full px-2.5 py-1 transition-colors',
                  agentOpts.mode === 'compact'
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                精简定位版
              </button>
              <button
                type="button"
                onClick={() => updateAgentOpts({ mode: 'full' })}
                className={[
                  'rounded-full px-2.5 py-1 transition-colors',
                  agentOpts.mode === 'full'
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                完整取证版
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowAgentOpts((prev) => !prev)}
              aria-expanded={showAgentOpts}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink-muted hover:border-hairline-strong hover:text-ink"
            >
              <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
              <span>Prompt 约束项</span>
              {showAgentOpts ? (
                <ChevronUp className="h-3 w-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={selectAllOpenVisible}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
            >
              <CheckSquare className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
              <span>勾选全部待处理</span>
            </button>
            <button
              type="button"
              onClick={selectedIds.size === items.length && items.length > 0 ? () => setSelectedIds(new Set()) : selectAllVisible}
              disabled={items.length === 0}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40"
            >
              <span>{selectedIds.size === items.length && items.length > 0 ? '取消全选' : '全选本页'}</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchList({ offset: 0, append: false })}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={['h-3.5 w-3.5', loading ? 'animate-spin' : ''].join(' ')}
                aria-hidden="true"
              />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {/* Prompt constraint toggles */}
        {showAgentOpts && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12px] text-ink">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={agentOpts.includeSourceHints}
                onChange={(e) => updateAgentOpts({ includeSourceHints: e.target.checked })}
                className="accent-accent"
              />
              <span>自动映射高概率源码路径</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={agentOpts.includeReproTestRule}
                onChange={(e) => updateAgentOpts({ includeReproTestRule: e.target.checked })}
                className="accent-accent"
              />
              <span>要求先写复现/回归单测</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={agentOpts.includeAgentsMdRule}
                onChange={(e) => updateAgentOpts({ includeAgentsMdRule: e.target.checked })}
                className="accent-accent"
              />
              <span>附带 AGENTS.md 红线与构建门禁</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={agentOpts.includeMinimalDiffRule}
                onChange={(e) => updateAgentOpts({ includeMinimalDiffRule: e.target.checked })}
                className="accent-accent"
              />
              <span>要求最小改动并输出 adminNote 结论</span>
            </label>
          </div>
        )}

        {/* Batch selection actions */}
        {selectedIds.size > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] border border-accent/35 bg-accent/8 px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
              <span>已选中 {selectedIds.size} 条反馈</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-[11.5px] font-normal text-ink-muted hover:text-ink hover:underline"
              >
                清空
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(agentBusyLabel)}
                onClick={() => void handleCopyBatchForAgent()}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
              >
                {copiedKey === 'batch:prompt' ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedKey === 'batch:prompt' ? '已复制批量 Prompt' : '复制批量给 Agent'}</span>
              </button>

              <button
                type="button"
                disabled={Boolean(agentBusyLabel)}
                onClick={() => void handleExportAgentZip(Array.from(selectedIds))}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                <FileArchive className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>导出 Agent 诊断包 (.zip)</span>
              </button>

              <button
                type="button"
                onClick={() => setShowBatchTriage((prev) => !prev)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span>批量改状态 / 写备注</span>
              </button>
            </div>
          </div>
        )}

        {agentBusyLabel && (
          <div className="mt-2.5 flex items-center gap-2 text-[12px] text-accent">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>{agentBusyLabel}</span>
          </div>
        )}

        {/* Inline batch triage form */}
        {showBatchTriage && selectedIds.size > 0 && (
          <form
            onSubmit={(e) => void handleBatchTriageSubmit(e)}
            className="mt-3 grid gap-2.5 rounded-[14px] border border-hairline bg-paper p-3 sm:grid-cols-12"
          >
            <select
              value={batchStatus}
              onChange={(e) => setBatchStatus(e.target.value as FeedbackStatus)}
              aria-label="批量目标状态"
              className="rounded-[10px] border border-hairline bg-surface px-2.5 py-1.5 text-[12.5px] text-ink sm:col-span-3"
            >
              {FEEDBACK_STATUSES.map((st) => (
                <option key={st} value={st}>
                  设为：{FEEDBACK_STATUS_LABELS[st]} ({st})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={batchNote}
              onChange={(e) => setBatchNote(e.target.value)}
              placeholder="可选：批量写入修复备注或 Commit SHA（如 Fixed in f09e310）"
              className="rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[12.5px] text-ink sm:col-span-5"
            />
            <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted sm:col-span-2">
              <input
                type="checkbox"
                checked={batchAppendNote}
                onChange={(e) => setBatchAppendNote(e.target.checked)}
                className="accent-accent"
              />
              <span>追加到旧备注</span>
            </label>
            <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
              <button
                type="submit"
                disabled={savingBatch}
                className="min-h-[32px] rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
              >
                {savingBatch ? '提交中…' : '执行批量更新'}
              </button>
            </div>
          </form>
        )}

        {/* High-frequency cluster hotspots */}
        {clusters.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-hairline pt-3">
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ink-muted">
              <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>共性聚类热点：</span>
            </span>
            {clusters.slice(0, 5).map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  setSelectedIds(new Set(c.ids));
                  onStatus?.(
                    `已选中同类共性反馈 ${c.ids.length} 条（${FEEDBACK_CATEGORY_LABELS[c.category]} · ${c.map || '任意地图'}），可直接点「复制批量给 Agent」或「导出诊断包」。`,
                  );
                }}
                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink transition-colors hover:border-accent hover:bg-surface-hover"
              >
                <span>{FEEDBACK_CATEGORY_LABELS[c.category].split(' / ')[0]}</span>
                {c.map && <code className="text-[11px] text-accent">{c.map}</code>}
                <span className="tabular-nums-mono rounded-full bg-accent/15 px-1.5 text-[10.5px] font-semibold text-accent">
                  ×{c.ids.length}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Filter Toolbar */}
      <section className="rounded-[20px] border border-hairline bg-surface/90 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-hairline bg-paper p-0.5 text-[12px]">
            {(['all', ...FEEDBACK_STATUSES] as const).map((st) => {
              const active = statusFilter === st;
              const badge =
                st === 'all'
                  ? counts.total
                  : st === 'open'
                    ? counts.open
                    : st === 'triaged'
                      ? counts.triaged
                      : st === 'resolved'
                        ? counts.resolved
                        : counts.closed;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={[
                    'inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors',
                    active ? 'bg-cta-bg font-medium text-cta-text' : 'text-ink-muted hover:text-ink',
                  ].join(' ')}
                >
                  <span>{st === 'all' ? '全部' : FEEDBACK_STATUS_LABELS[st]}</span>
                  <span className="tabular-nums-mono text-[10.5px] opacity-80">{badge}</span>
                </button>
              );
            })}
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | FeedbackCategory)}
            aria-label="按问题分类筛选"
            className="min-h-[34px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink"
          >
            <option value="all">全部分类</option>
            {FEEDBACK_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {FEEDBACK_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>

          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as 'all' | FeedbackSeverity)}
            aria-label="按严重度筛选"
            className="min-h-[34px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink"
          >
            <option value="all">全部严重度</option>
            {FEEDBACK_SEVERITIES.map((sev) => (
              <option key={sev} value={sev}>
                严重度：{FEEDBACK_SEVERITY_LABELS[sev]}
              </option>
            ))}
          </select>

          <form onSubmit={handleSearchSubmit} className="flex min-w-[210px] flex-1 items-center gap-1.5">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜单号 FB- / 摘要 / 地图 / 玩家…"
                className="w-full rounded-full border border-hairline bg-paper py-1.5 pr-7 pl-8 text-[12px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="清空搜索"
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
              className="min-h-[34px] rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text"
            >
              筛选
            </button>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="min-h-[34px] rounded-full border border-hairline bg-paper px-2.5 text-[12px] text-ink-muted hover:text-ink"
              >
                重置
              </button>
            )}
          </form>
        </div>
      </section>

      {/* Main Master-Detail Split Workspace */}
      <div className="grid items-start gap-4 xl:grid-cols-12">
        {/* Left List */}
        <section
          aria-label="问题反馈列表"
          className="rounded-[20px] border border-hairline bg-surface/90 p-3.5 xl:col-span-5"
        >
          <div className="mb-2.5 flex items-center justify-between px-1 text-[12px] text-ink-muted">
            <span>
              共 <strong className="tabular-nums-mono text-ink">{total}</strong> 条匹配反馈
            </span>
            <span>点击条目查看完整运行态与截图</span>
          </div>

          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在加载问题反馈……</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-14 text-center">
              <Bug className="mx-auto mb-2.5 h-8 w-8 text-ink-muted/50" aria-hidden="true" />
              <p className="m-0 text-[13.5px] text-ink">
                {hasActiveFilter ? '没有匹配当前筛选条件的反馈单。' : '当前暂无玩家问题反馈。'}
              </p>
              <p className="mt-1 mb-0 text-[12px] text-ink-muted">
                玩家在沙暴射击内提交的问题与现场快照将独立汇总于此，不再刷屏系统日志。
              </p>
            </div>
          ) : (
            <div className="max-h-[780px] space-y-2 overflow-y-auto pr-0.5">
              {items.map((item) => {
                const isSelected = selectedIds.has(item.id);
                const isActive = activeId === item.id;
                return (
                  <article
                    key={item.id}
                    className={[
                      'group rounded-[14px] border p-3 transition-colors',
                      isActive
                        ? 'border-accent bg-accent/8 shadow-xs'
                        : 'border-hairline bg-paper hover:border-hairline-strong',
                    ].join(' ')}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        aria-label={isSelected ? `取消勾选 ${item.id}` : `勾选 ${item.id}`}
                        onClick={() => toggleSelect(item.id)}
                        className="mt-0.5 shrink-0 text-ink-muted hover:text-accent"
                      >
                        {isSelected ? (
                          <CheckSquare className="h-4 w-4 text-accent" aria-hidden="true" />
                        ) : (
                          <Square className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setActiveId(item.id);
                          setInspectorTab('overview');
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="tabular-nums-mono text-[11.5px] font-semibold text-ink">
                              {item.id}
                            </span>
                            <span
                              className={[
                                'rounded-full border px-1.5 py-0.5 text-[10.5px] leading-none',
                                getSeverityBadgeClass(item.severity),
                              ].join(' ')}
                            >
                              {FEEDBACK_SEVERITY_LABELS[item.severity]}
                            </span>
                            <span
                              className={[
                                'rounded-full border px-1.5 py-0.5 text-[10.5px] leading-none',
                                getStatusBadgeClass(item.status),
                              ].join(' ')}
                            >
                              {FEEDBACK_STATUS_LABELS[item.status]}
                            </span>
                          </div>
                          <span className="tabular-nums-mono text-[11px] text-ink-muted">
                            {formatTimeShort(item.createdAt)}
                          </span>
                        </div>

                        <div className="mt-1.5 line-clamp-2 text-[13px] font-medium leading-snug text-ink">
                          {item.summary}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                          <span className="rounded border border-hairline bg-surface px-1.5 py-0.5">
                            {FEEDBACK_CATEGORY_LABELS[item.category].split(' / ')[0]}
                          </span>
                          {item.map && (
                            <span className="tabular-nums-mono rounded border border-hairline bg-surface px-1.5 py-0.5 text-ink">
                              {item.map}
                              {item.mode ? ` · ${item.mode}` : ''}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-0.5">
                            {item.isOnline ? (
                              <Wifi className="h-3 w-3 text-accent" aria-hidden="true" />
                            ) : (
                              <WifiOff className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>{item.isOnline ? '联机' : '单机'}</span>
                          </span>
                          {item.fps !== null && (
                            <span className="tabular-nums-mono">{Math.round(item.fps)} fps</span>
                          )}
                          {item.errorCount > 0 && (
                            <span className="tabular-nums-mono rounded bg-postmark/15 px-1.5 py-0.5 font-medium text-postmark">
                              {item.errorCount} 报错
                            </span>
                          )}
                          {item.hasScreenshot && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-accent/12 px-1.5 py-0.5 text-accent">
                              <ImageIcon className="h-3 w-3" aria-hidden="true" />
                              <span>图</span>
                            </span>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        title="一键复制给 Agent 排查"
                        aria-label={`复制 ${item.id} 给 Agent`}
                        onClick={() => void handleCopySingleForAgent(item.id)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted transition-colors hover:border-accent hover:text-accent"
                      >
                        {copiedKey === `agent:${item.id}` ? (
                          <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        ) : (
                          <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </article>
                );
              })}

              {items.length < total && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void fetchList({ offset: items.length, append: true })}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                  >
                    {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>加载更多（剩余 {total - items.length} 条）</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Detail & Agent Export Workbench */}
        <section
          aria-label="问题反馈现场详情"
          className="rounded-[20px] border border-hairline bg-surface/90 p-4 sm:p-5 xl:col-span-7"
        >
          {detailLoading ? (
            <div className="flex items-center justify-center gap-2 py-20 text-[13px] text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在拉取完整运行状态与现场截图……</span>
            </div>
          ) : !detail ? (
            <div className="py-20 text-center text-[13px] text-ink-muted">
              请在左侧选择一条反馈单查看完整运行现场、截图与 Agent 一键喂料操作。
            </div>
          ) : (
            <div className="space-y-4">
              {/* Top Detail Title + Agent Action Bar */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="tabular-nums-mono text-[13px] font-semibold text-accent">
                      {detail.id}
                    </span>
                    <span
                      className={[
                        'rounded-full border px-2 py-0.5 text-[11px]',
                        getSeverityBadgeClass(detail.severity),
                      ].join(' ')}
                    >
                      严重度：{FEEDBACK_SEVERITY_LABELS[detail.severity]}
                    </span>
                    <span
                      className={[
                        'rounded-full border px-2 py-0.5 text-[11px]',
                        getStatusBadgeClass(detail.status),
                      ].join(' ')}
                    >
                      {FEEDBACK_STATUS_LABELS[detail.status]}
                    </span>
                    <span className="rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink">
                      {FEEDBACK_CATEGORY_LABELS[detail.category]}
                    </span>
                  </div>
                  <h2 className="mt-2 mb-1 text-[17px] font-semibold leading-snug text-ink">
                    {detail.summary}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                    <span>玩家：{detail.playerName || '游客'}</span>
                    {detail.userId && (
                      <span className="tabular-nums-mono">UID: {detail.userId}</span>
                    )}
                    <span className="tabular-nums-mono">上报：{detail.createdAt}</span>
                    {detail.clientVersion && (
                      <span className="tabular-nums-mono">版本：{detail.clientVersion}</span>
                    )}
                  </div>
                </div>

                {/* Primary Agent Export Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(agentBusyLabel)}
                    onClick={() => void handleCopySingleForAgent(detail.id)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text shadow-xs disabled:opacity-50"
                  >
                    {copiedKey === `agent:${detail.id}` ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Bot className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {copiedKey === `agent:${detail.id}` ? '已复制 Prompt' : '复制给 Agent 排查'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(agentBusyLabel)}
                    onClick={() => void handleExportAgentZip([detail.id])}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                  >
                    <FileArchive className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>导出诊断包 (.zip)</span>
                  </button>
                </div>
              </div>

              {/* Auto-Detected Anomalies & Source Hints */}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-[14px] border border-hairline bg-paper p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                    <span>自动异常信号诊断</span>
                  </div>
                  {activeAnomalies.length === 0 ? (
                    <p className="m-0 text-[12px] text-ink-muted">
                      未自动检出崩溃/掉帧/高延迟异常，请结合玩家描述与截图排查逻辑或渲染细节。
                    </p>
                  ) : (
                    <ul className="m-0 space-y-1.5 pl-0 list-none">
                      {activeAnomalies.map((a, idx) => (
                        <li
                          key={idx}
                          className={[
                            'rounded-[10px] border px-2.5 py-1.5 text-[11.5px]',
                            a.level === 'critical'
                              ? 'border-postmark/40 bg-postmark/10 text-postmark'
                              : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                          ].join(' ')}
                        >
                          <div className="font-medium">{a.label}</div>
                          <div className="mt-0.5 break-all opacity-90">{a.detail}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-[14px] border border-hairline bg-paper p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                    <FileCode2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>自动推荐 Agent 优先排查源码</span>
                  </div>
                  <ul className="m-0 space-y-1 pl-0 list-none">
                    {activeSourceHints.map((hint) => (
                      <li key={hint}>
                        <code className="block truncate rounded bg-surface px-2 py-1 text-[11.5px] text-ink" title={hint}>
                          {hint}
                        </code>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Player description & repro steps */}
              {(detail.description || detail.reproSteps) && (
                <div className="grid gap-3 md:grid-cols-2">
                  {detail.description && (
                    <div className="rounded-[14px] border border-hairline bg-paper p-3">
                      <div className="mb-1 text-[11.5px] font-medium text-ink-muted">玩家详细描述</div>
                      <p className="m-0 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink">
                        {detail.description}
                      </p>
                    </div>
                  )}
                  {detail.reproSteps && (
                    <div className="rounded-[14px] border border-hairline bg-paper p-3">
                      <div className="mb-1 text-[11.5px] font-medium text-ink-muted">复现步骤</div>
                      <p className="m-0 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink">
                        {detail.reproSteps}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Screenshot Preview + Clipboard Copy / Download */}
              {detail.screenshotDataUrl && (
                <div className="rounded-[14px] border border-hairline bg-paper p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                      <ImageIcon className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>玩家现场截图</span>
                      <span className="tabular-nums-mono text-[11px] font-normal text-ink-muted">
                        ({Math.round((detail.screenshotDataUrl.length * 3) / 4 / 1024)} KiB)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyScreenshotImage()}
                        className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-accent/35 bg-accent/10 px-2.5 text-[11.5px] font-medium text-accent hover:bg-accent/20"
                      >
                        {copiedKey === `shot:${detail.id}` ? (
                          <Check className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{copiedKey === `shot:${detail.id}` ? '已复制 PNG' : '复制图片贴给 Agent'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadDataUrlImage(detail.screenshotDataUrl!, detail.id)}
                        className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>下载原图</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                      >
                        <Maximize2 className="h-3 w-3" aria-hidden="true" />
                        <span>放大查看</span>
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLightboxOpen(true)}
                    className="group relative block w-full overflow-hidden rounded-[10px] border border-hairline bg-black/80"
                  >
                    <img
                      src={detail.screenshotDataUrl}
                      alt={`${detail.id} 现场截图`}
                      className="max-h-[280px] w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                    />
                  </button>
                </div>
              )}

              {/* Structured Runtime Telemetry Inspector */}
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex flex-wrap gap-1 rounded-full border border-hairline bg-surface p-0.5 text-[11.5px]">
                    {(
                      [
                        ['overview', '核心现场'],
                        ['errors', `运行报错 (${detailErrors.length})`],
                        ['events', `事件环 (${detailEvents.length})`],
                        ['raw', '原始 JSON'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setInspectorTab(id)}
                        className={[
                          'rounded-full px-2.5 py-1 transition-colors',
                          inspectorTab === id
                            ? 'bg-cta-bg font-medium text-cta-text'
                            : 'text-ink-muted hover:text-ink',
                        ].join(' ')}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCopyRawStateJson()}
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                  >
                    {copiedKey === `json:${detail.id}` ? (
                      <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                    ) : (
                      <Code2 className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>{copiedKey === `json:${detail.id}` ? '已复制 JSON' : '复制纯 JSON'}</span>
                  </button>
                </div>

                {inspectorTab === 'overview' && (
                  <div className="space-y-2.5 text-[12px]">
                    <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div className="rounded-[10px] border border-hairline bg-surface p-2">
                        <dt className="text-[11px] text-ink-muted">地图 / 模式</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 font-medium text-ink">
                          {detail.map || '-'} / {detail.mode || '-'}
                        </dd>
                      </div>
                      <div className="rounded-[10px] border border-hairline bg-surface p-2">
                        <dt className="text-[11px] text-ink-muted">回合 / 阶段</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 font-medium text-ink">
                          R{String(detailMatch?.round ?? '-')} · {String(detailMatch?.phase ?? '-')}
                        </dd>
                      </div>
                      <div className="rounded-[10px] border border-hairline bg-surface p-2">
                        <dt className="text-[11px] text-ink-muted">FPS / P95</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 font-medium text-ink">
                          {detail.fps ?? String(detailClient?.fps ?? '-')} / {String(detailClient?.p95Ms ?? '-')} ms
                        </dd>
                      </div>
                      <div className="rounded-[10px] border border-hairline bg-surface p-2">
                        <dt className="text-[11px] text-ink-muted">联机 / RTT</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 font-medium text-ink">
                          {detail.isOnline ? '联机' : '单机'} · {detail.rttMs ?? '-'} ms
                        </dd>
                      </div>
                    </dl>

                    {detailClient && (
                      <div className="rounded-[10px] border border-hairline bg-surface p-2.5 text-[11.5px] text-ink-muted">
                        <span className="font-medium text-ink">渲染与设备：</span>
                        GPU={String(detailClient.gpu ?? detailClient.webglRenderer ?? '-')} ｜ 视口=
                        {Array.isArray(detailClient.viewport)
                          ? detailClient.viewport.join('×')
                          : String(detailClient.viewport ?? '-')}
                        ｜ DrawCalls={String(detailClient.drawCalls ?? '-')} ｜ WebGL2=
                        {String(detailClient.isWebGL2 ?? '-')} ｜ PointerLock=
                        {String(detailClient.pointerLocked ?? '-')}
                      </div>
                    )}

                    {detailPlayer && (
                      <div className="rounded-[10px] border border-hairline bg-surface p-2.5 text-[11.5px] text-ink-muted">
                        <span className="font-medium text-ink">玩家实时状态：</span>
                        阵营={String(detailPlayer.team ?? '-')} ｜ 存活={String(detailPlayer.alive ?? '-')} ｜ HP=
                        {String(detailPlayer.hp ?? '-')} ｜ 武器={String(detailPlayer.activeWeapon ?? '-')} (
                        {String(detailPlayer.mag ?? '-')}/{String(detailPlayer.reserve ?? '-')}) ｜ 位置=
                        {JSON.stringify(detailPlayer.pos ?? null)}
                      </div>
                    )}

                    {detailWorldSync && (
                      <div className="rounded-[10px] border border-hairline bg-surface p-2.5 text-[11.5px] text-ink-muted">
                        <span className="font-medium text-ink">世界同步：</span>
                        drops={String(detailWorldSync.dropsCount ?? '-')} (ver=
                        {String(detailWorldSync.dropVer ?? '-')}) ｜ bots=
                        {String(detailWorldSync.botCount ?? '-')} ｜ bomb=
                        {String(detailWorldSync.bombState ?? '-')} ｜ net=
                        {JSON.stringify(detailWorldSync.net ?? null)}
                      </div>
                    )}

                    {detail.userAgent && (
                      <div className="break-all text-[11px] text-ink-muted">
                        <strong className="font-medium text-ink">UA：</strong>
                        {detail.userAgent}
                      </div>
                    )}
                  </div>
                )}

                {inspectorTab === 'errors' && (
                  detailErrors.length === 0 ? (
                    <div className="py-6 text-center text-[12px] text-ink-muted">
                      本条反馈未捕获客户端运行报错。
                    </div>
                  ) : (
                    <div className="max-h-[300px] space-y-2 overflow-y-auto">
                      {detailErrors.map((errItem, idx) => {
                        const obj = asObj(errItem);
                        return (
                          <div
                            key={idx}
                            className="rounded-[10px] border border-postmark/35 bg-postmark/8 p-2.5 text-[11.5px]"
                          >
                            <div className="flex items-center justify-between gap-2 text-postmark">
                              <span className="inline-flex items-center gap-1 font-medium">
                                <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{String(obj?.source ?? 'runtime')}</span>
                              </span>
                              <span className="tabular-nums-mono text-[10.5px] opacity-80">
                                {String(obj?.t ?? obj?.at ?? '')}
                              </span>
                            </div>
                            <div className="mt-1 break-words font-mono text-ink">
                              {String(obj?.message ?? JSON.stringify(errItem))}
                            </div>
                            {obj?.detail !== undefined && obj?.detail !== null && (
                              <pre className="mt-1.5 mb-0 overflow-auto rounded bg-surface p-2 text-[11px] text-ink-muted">
                                {JSON.stringify(obj.detail, null, 2)}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )
                )}

                {inspectorTab === 'events' && (
                  detailEvents.length === 0 ? (
                    <div className="py-6 text-center text-[12px] text-ink-muted">
                      本条反馈未记录最近事件环。
                    </div>
                  ) : (
                    <div className="max-h-[300px] space-y-1 overflow-y-auto font-mono text-[11.5px]">
                      {[...detailEvents].reverse().map((ev, idx) => {
                        const obj = asObj(ev);
                        return (
                          <div
                            key={idx}
                            className="flex flex-wrap items-baseline gap-2 rounded border border-hairline bg-surface px-2.5 py-1.5"
                          >
                            <span className="tabular-nums-mono text-[10.5px] text-ink-muted">
                              {String(obj?.t ?? '')}
                            </span>
                            <span className="font-semibold text-accent">
                              {String(obj?.type ?? 'event')}
                            </span>
                            {obj?.detail !== undefined && obj?.detail !== null && (
                              <span className="break-all text-ink-muted">
                                {typeof obj.detail === 'string'
                                  ? obj.detail
                                  : JSON.stringify(obj.detail)}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )
                )}

                {inspectorTab === 'raw' && (
                  <pre className="m-0 max-h-[340px] overflow-auto rounded-[10px] border border-hairline bg-surface p-3 text-[11.5px] leading-relaxed text-ink">
                    {JSON.stringify(detail.state ?? {}, null, 2)}
                  </pre>
                )}
              </div>

              {/* Admin Triage Status, Note & Safe Delete */}
              <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
                    <Terminal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>分诊处置与修复记录</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {FEEDBACK_STATUSES.map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setEditStatus(st)}
                        className={[
                          'rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors',
                          editStatus === st
                            ? 'border-accent bg-cta-bg font-medium text-cta-text'
                            : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                        ].join(' ')}
                      >
                        {FEEDBACK_STATUS_LABELS[st]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mb-2 flex flex-wrap gap-1.5">
                  {QUICK_ADMIN_NOTES.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setEditNote((prev) => (prev ? `${prev}\n${chip}` : chip))}
                      className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11px] text-ink-muted hover:border-accent hover:text-ink"
                    >
                      + {chip}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={3}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  maxLength={1000}
                  placeholder="记录排查进展、Agent 修复结论或对应 Commit SHA…"
                  className="w-full rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[12.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                />

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    {confirmDeleteId === detail.id ? (
                      <div className="flex items-center gap-2">
                        <span className="text-[11.5px] text-postmark">确认永久删除该反馈单？</span>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => void handleDeleteReport(detail.id)}
                          className="min-h-[30px] rounded-full bg-postmark px-3 text-[11.5px] font-medium text-white disabled:opacity-50"
                        >
                          {deleting ? '删除中…' : '确认删除'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[30px] rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(detail.id)}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[11.5px] text-ink-muted hover:border-postmark/50 hover:text-postmark"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>删除测试/垃圾反馈</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={savingTriage}
                    onClick={() => void handleSaveTriage()}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text disabled:opacity-50"
                  >
                    {savingTriage ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{savingTriage ? '保存中…' : '保存状态与备注'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Native <dialog closedby="any"> Full-Resolution Screenshot Lightbox */}
      <dialog
        ref={lightboxRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-label={detail ? `${detail.id} 现场截图大图` : '现场截图大图'}
        onClose={() => setLightboxOpen(false)}
        onClick={handleLightboxClick}
        className="m-auto max-h-[92dvh] max-w-[94vw] overflow-hidden rounded-[18px] border border-hairline bg-surface p-0 text-ink shadow-2xl"
      >
        {detail?.screenshotDataUrl && (
          <div className="flex max-h-[92dvh] flex-col">
            <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-3">
              <div className="min-w-0 truncate text-[13px] font-medium text-ink">
                {detail.id} · {detail.summary}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyScreenshotImage()}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-accent/40 bg-accent/12 px-3 text-[12px] font-medium text-accent"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>复制图片</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadDataUrlImage(detail.screenshotDataUrl!, detail.id)}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>下载原图</span>
                </button>
                <button
                  type="button"
                  aria-label="关闭大图预览"
                  onClick={() => setLightboxOpen(false)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="overflow-auto bg-black/90 p-3">
              <img
                src={detail.screenshotDataUrl}
                alt={`${detail.id} 现场截图大图`}
                className="mx-auto max-h-[78dvh] max-w-full object-contain"
              />
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
