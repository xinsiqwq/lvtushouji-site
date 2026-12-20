import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, GitMerge, RefreshCw, X } from 'lucide-react';
import type { JourneyEditConflictRecord } from '../../../shared/v70-contracts';
import { ApiClientError, apiJson } from '../../lib/api';
import {
  listOfflineEdits,
  removeOfflineEdit,
  type OfflineTripEditRecord,
} from '../../lib/offline-trip-queue';

export interface TripConflictResolverProps {
  journeyId: string;
  currentUserId?: string | null;
  onResolved?: () => void;
  onClose?: () => void;
}

const DISPLAY_FIELDS = [
  'title',
  'subtitle',
  'amountCents',
  'currency',
  'category',
  'spentAt',
  'note',
  'startDate',
  'endDate',
  'stops',
] as const;

const FIELD_LABELS: Record<string, string> = {
  title: '标题',
  subtitle: '副标题',
  amountCents: '金额',
  currency: '币种',
  category: '分类',
  spentAt: '日期',
  note: '备注',
  startDate: '开始日期',
  endDate: '结束日期',
  stops: '站点列表',
};

function formatFieldValue(key: string, value: unknown, currency: unknown): string {
  if (value === undefined || value === null || value === '') return '（空）';
  if (key === 'amountCents' && typeof value === 'number') {
    return `${(value / 100).toFixed(2)} ${String(currency ?? "CNY")}`;
  }
  if (key === 'stops' && Array.isArray(value)) {
    const names = value
      .map((s) => (s && typeof s === 'object' ? String((s as Record<string, unknown>).name ?? '') : ''))
      .filter(Boolean);
    return `${value.length} 站：${names.slice(0, 5).join(' → ')}${names.length > 5 ? '…' : ''}`;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function collectDiffKeys(
  localPayload: Record<string, unknown>,
  remotePayload: Record<string, unknown>,
): string[] {
  const keys = new Set<string>();
  for (const field of DISPLAY_FIELDS) {
    if (field in localPayload || field in remotePayload) {
      keys.add(field);
    }
  }
  for (const k of Object.keys(localPayload)) {
    if (!keys.has(k) && k !== 'version' && k !== 'updatedAt' && k !== 'createdAt' && k !== 'id') {
      keys.add(k);
    }
  }
  return [...keys].slice(0, 10);
}

export function TripConflictResolver({
  journeyId,
  currentUserId,
  onResolved,
  onClose,
}: TripConflictResolverProps) {
  const [conflicts, setConflicts] = useState<JourneyEditConflictRecord[]>([]);
  const [localQueueConflicts, setLocalQueueConflicts] = useState<OfflineTripEditRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [mergedTitle, setMergedTitle] = useState('');
  const [mergedNote, setMergedNote] = useState('');
  const [mergedAmountYuan, setMergedAmountYuan] = useState('');

  const loadConflicts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiJson<{ conflicts: JourneyEditConflictRecord[] }>(
        `/api/trips/${encodeURIComponent(journeyId)}/conflicts`,
        { cache: 'no-store' },
      );
      setConflicts(Array.isArray(res.conflicts) ? res.conflicts : []);
      if (currentUserId) {
        const queued = await listOfflineEdits(currentUserId, {
          journeyId,
          status: 'conflict',
        });
        setLocalQueueConflicts(queued);
      } else {
        setLocalQueueConflicts([]);
      }
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setError('仅旅程所有者与活跃协作者可查看和解决双版本冲突。');
      } else {
        setError(err instanceof Error ? err.message : '加载冲突列表失败');
      }
    } finally {
      setLoading(false);
    }
  }, [currentUserId, journeyId]);

  useEffect(() => {
    void loadConflicts();
  }, [loadConflicts]);

  const cleanupMatchingQueueRecord = useCallback(
    async (conflict: JourneyEditConflictRecord) => {
      if (!currentUserId) return;
      const queued = await listOfflineEdits(currentUserId, { journeyId, status: 'conflict' });
      for (const item of queued) {
        if (item.conflict?.id === conflict.id) {
          await removeOfflineEdit(currentUserId, item.id);
        }
      }
    },
    [currentUserId, journeyId],
  );

  const handleResolve = async (
    conflict: JourneyEditConflictRecord,
    resolution: 'local' | 'remote' | 'merged',
    mergedPayload?: Record<string, unknown>,
  ) => {
    if (resolvingId) return;
    setResolvingId(conflict.id);
    setError('');
    setNotice('');
    try {
      await apiJson<{ ok: boolean }>(
        `/api/trips/${encodeURIComponent(journeyId)}/conflicts/${encodeURIComponent(conflict.id)}/resolve`,
        {
          method: 'POST',
          json:
            resolution === 'merged'
              ? { resolution: 'merged', mergedPayload }
              : { resolution },
        },
      );
      await cleanupMatchingQueueRecord(conflict);
      setMergingId(null);
      setNotice(
        resolution === 'local'
          ? '已采用本地修改并完成合并。'
          : resolution === 'remote'
            ? '已保留云端版本并关闭该冲突。'
            : '已保存手动合并后的结果。',
      );
      await loadConflicts();
      onResolved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '解决冲突失败，请重试');
    } finally {
      setResolvingId(null);
    }
  };

  const openManualMerge = (conflict: JourneyEditConflictRecord) => {
    setMergingId(conflict.id);
    setMergedTitle(String(conflict.localPayload.title ?? conflict.remotePayload.title ?? ''));
    setMergedNote(
      String(
        conflict.entityKind === 'expense'
          ? (conflict.localPayload.note ?? conflict.remotePayload.note ?? '')
          : (conflict.localPayload.subtitle ?? conflict.remotePayload.subtitle ?? ''),
      ),
    );
    if (conflict.entityKind === 'expense') {
      const cents = Number(conflict.localPayload.amountCents ?? conflict.remotePayload.amountCents ?? 0);
      setMergedAmountYuan((cents / 100).toFixed(2));
    }
  };

  const submitManualMerge = async (conflict: JourneyEditConflictRecord) => {
    const base = { ...conflict.remotePayload };
    if (conflict.entityKind === 'expense') {
      const cents = Math.round(Number(mergedAmountYuan) * 100);
      if (!mergedTitle.trim() || !mergedAmountYuan.trim() || !Number.isFinite(cents) || cents < 0) {
        setError('合并后的账单标题与金额必须有效。');
        return;
      }
      base.title = mergedTitle.trim();
      base.amountCents = cents;
      base.note = mergedNote.trim();
    } else {
      if (!mergedTitle.trim()) {
        setError('合并后的旅程标题不能为空。');
        return;
      }
      base.title = mergedTitle.trim();
      base.subtitle = mergedNote.trim();
    }
    await handleResolve(conflict, 'merged', base);
  };

  const dismissLocalOnlyConflict = async (edit: OfflineTripEditRecord) => {
    if (!currentUserId) return;
    await removeOfflineEdit(currentUserId, edit.id);
    await loadConflicts();
  };

  const serverConflictIds = new Set(conflicts.map((c) => c.id));
  const orphanLocalConflicts = localQueueConflicts.filter(
    (item) => !item.conflict || !serverConflictIds.has(item.conflict.id),
  );

  return (
    <section
      aria-label="离线编辑冲突合并"
      className="mb-4 rounded-[22px] border border-hairline bg-surface/95 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
        <div className="flex items-center gap-2">
          <GitMerge className="h-4 w-4 text-postmark" aria-hidden="true" />
          <h2 className="m-0 text-[15px] font-medium text-ink">双版本冲突合并</h2>
          <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
            {conflicts.length + orphanLocalConflicts.length} 项待处理
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadConflicts()}
            aria-label="刷新冲突列表"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭冲突合并面板"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 mb-0 rounded-[12px] border border-postmark/35 bg-paper px-3 py-2 text-[12.5px] text-postmark">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 mb-0 rounded-[12px] border border-accent/35 bg-paper px-3 py-2 text-[12.5px] text-accent">
          {notice}
        </p>
      )}

      {loading ? (
        <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在检查未解决的并发冲突……</p>
      ) : conflicts.length === 0 && orphanLocalConflicts.length === 0 ? (
        <div className="mt-4 flex items-center gap-2 rounded-[14px] border border-hairline bg-paper/70 px-4 py-4 text-[13px] text-ink-muted">
          <Check className="h-4 w-4 text-accent" aria-hidden="true" />
          <span>当前行程无待处理冲突，本地与云端版本一致。</span>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {conflicts.map((conflict) => {
            const diffKeys = collectDiffKeys(conflict.localPayload, conflict.remotePayload);
            const busy = resolvingId === conflict.id;
            const isMerging = mergingId === conflict.id;

            return (
              <article
                key={conflict.id}
                className="rounded-[16px] border border-postmark/35 bg-paper p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-2.5">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-postmark" aria-hidden="true" />
                    <span className="text-[13.5px] font-medium text-ink">
                      {conflict.entityKind === 'expense' ? '账单冲突' : '站点/旅程冲突'}
                    </span>
                    <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                      基线 v{conflict.baseVersion} · {new Date(conflict.createdAt).toLocaleString('zh-CN')}
                    </span>
                  </div>
                </div>

                {/* Side-by-side comparison */}
                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="rounded-[12px] border border-accent/35 bg-surface p-3">
                    <div className="mb-2 text-[12px] font-medium text-accent">
                      本地提交版本（Local）
                    </div>
                    <dl className="m-0 space-y-1.5 text-[12px]">
                      {diffKeys.map((key) => {
                        const localVal = formatFieldValue(key, conflict.localPayload[key], conflict.localPayload.currency);
                        const remoteVal = formatFieldValue(key, conflict.remotePayload[key], conflict.remotePayload.currency);
                        const changed = localVal !== remoteVal;
                        return (
                          <div key={key} className="flex justify-between gap-2">
                            <dt className="shrink-0 text-ink-muted">{FIELD_LABELS[key] ?? key}</dt>
                            <dd
                              className={`m-0 text-right break-words ${changed ? 'font-medium text-ink' : 'text-ink-muted'}`}
                            >
                              {localVal}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </div>

                  <div className="rounded-[12px] border border-hairline-strong bg-surface p-3">
                    <div className="mb-2 text-[12px] font-medium text-ink">
                      云端当前版本（Remote）
                    </div>
                    <dl className="m-0 space-y-1.5 text-[12px]">
                      {diffKeys.map((key) => {
                        const localVal = formatFieldValue(key, conflict.localPayload[key], conflict.localPayload.currency);
                        const remoteVal = formatFieldValue(key, conflict.remotePayload[key], conflict.remotePayload.currency);
                        const changed = localVal !== remoteVal;
                        return (
                          <div key={key} className="flex justify-between gap-2">
                            <dt className="shrink-0 text-ink-muted">{FIELD_LABELS[key] ?? key}</dt>
                            <dd
                              className={`m-0 text-right break-words ${changed ? 'font-medium text-postmark' : 'text-ink-muted'}`}
                            >
                              {remoteVal}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </div>
                </div>

                {isMerging && (
                  <div className="mt-3 space-y-2 rounded-[12px] border border-hairline bg-surface p-3">
                    <div className="text-[12px] font-medium text-ink">手动合并字段</div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <label className="text-[11.5px] text-ink-muted">
                        标题
                        <input
                          type="text"
                          value={mergedTitle}
                          onChange={(e) => setMergedTitle(e.target.value)}
                          className="mt-1 block w-full rounded-[8px] border border-hairline bg-paper px-2.5 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                        />
                      </label>
                      {conflict.entityKind === 'expense' && (
                        <label className="text-[11.5px] text-ink-muted">
                          金额（{String(conflict.remotePayload.currency ?? 'CNY')}）
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={mergedAmountYuan}
                            onChange={(e) => setMergedAmountYuan(e.target.value)}
                            className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-paper px-2.5 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                          />
                        </label>
                      )}
                      <label className="text-[11.5px] text-ink-muted">
                        {conflict.entityKind === 'expense' ? '备注' : '副标题'}
                        <input
                          type="text"
                          value={mergedNote}
                          onChange={(e) => setMergedNote(e.target.value)}
                          className="mt-1 block w-full rounded-[8px] border border-hairline bg-paper px-2.5 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                        />
                      </label>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setMergingId(null)}
                        className="rounded-full border border-hairline bg-paper px-3 py-1 text-[12px] text-ink-muted"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void submitManualMerge(conflict)}
                        className="rounded-full bg-cta-bg px-3.5 py-1 text-[12px] font-medium text-cta-text disabled:opacity-50"
                      >
                        {busy ? '提交中…' : '保存合并版本'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve(conflict, 'remote')}
                    className="rounded-full border border-hairline bg-surface px-3 py-1.5 text-[12px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
                  >
                    保留云端版本
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve(conflict, 'local')}
                    className="rounded-full border border-accent/45 bg-accent/10 px-3 py-1.5 text-[12px] font-medium text-accent transition-colors hover:bg-accent/15 disabled:opacity-50"
                  >
                    采用本地版本
                  </button>
                  {!isMerging && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openManualMerge(conflict)}
                      className="rounded-full bg-cta-bg px-3.5 py-1.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
                    >
                      手动合并
                    </button>
                  )}
                </div>
              </article>
            );
          })}

          {orphanLocalConflicts.map((edit) => (
            <article
              key={edit.id}
              className="rounded-[16px] border border-hairline bg-paper p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-medium text-ink">
                    本地离线队列冲突（{edit.entityKind === 'expense' ? '账单' : '站点'} · 基线 v{edit.baseVersion}）
                  </div>
                  <p className="mt-1 mb-0 text-[12px] text-ink-muted">
                    {edit.lastError || '同步时发生 409 冲突，已保留本地草稿。'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void dismissLocalOnlyConflict(edit)}
                  className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink-muted hover:text-ink"
                >
                  放弃此条本地草稿
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export default TripConflictResolver;
