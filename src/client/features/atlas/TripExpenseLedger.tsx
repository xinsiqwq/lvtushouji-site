import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CloudUpload,
  Lock,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  ExpenseCategory,
  ExpenseSettlementSummary,
  ExpenseSplitMode,
  JourneyExpenseRecord,
} from '../../../shared/v70-contracts';
import { ApiClientError, apiJson } from '../../lib/api';
import {
  enqueueOfflineEdit,
  listOfflineEdits,
  replayOfflineQueue,
  removeOfflineEdit,
  type OfflineTripEditRecord,
} from '../../lib/offline-trip-queue';

const CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  transport: '交通',
  lodging: '住宿',
  food: '餐饮',
  ticket: '门票',
  gear: '装备',
  other: '其他',
};

const CATEGORY_OPTIONS: readonly ExpenseCategory[] = [
  'transport',
  'lodging',
  'food',
  'ticket',
  'gear',
  'other',
];

const CURRENCY_OPTIONS = ['CNY', 'USD', 'EUR', 'JPY', 'HKD'] as const;

type ParticipantItem = {
  userId: string;
  displayName: string;
};

type LedgerSummary = ExpenseSettlementSummary & {
  byCurrency?: Record<string, ExpenseSettlementSummary>;
};

type ExpensesResponse = {
  expenses: JourneyExpenseRecord[];
  summary: LedgerSummary;
  participants: ParticipantItem[];
};

export interface TripExpenseLedgerProps {
  journeyId: string;
  journeyTitle: string;
  currentUserId: string | null;
  isAdmin: boolean;
  onConflictCreated?: () => void;
  onClose?: () => void;
}

function formatMoney(cents: number, currency = 'CNY'): string {
  const symbol =
    currency === 'CNY'
      ? '¥'
      : currency === 'USD'
        ? '$'
        : currency === 'EUR'
          ? '€'
          : currency === 'JPY'
            ? '¥'
            : `${currency} `;
  const sign = cents < 0 ? '-' : '';
  return `${sign}${symbol}${(Math.abs(cents) / 100).toFixed(2)}`;
}

export function TripExpenseLedger({
  journeyId,
  journeyTitle,
  currentUserId,
  isAdmin,
  onConflictCreated,
  onClose,
}: TripExpenseLedgerProps) {
  const [expenses, setExpenses] = useState<JourneyExpenseRecord[]>([]);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [participants, setParticipants] = useState<ParticipantItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create form state
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [amountYuan, setAmountYuan] = useState('');
  const [currency, setCurrency] = useState<string>('CNY');
  const [category, setCategory] = useState<ExpenseCategory>('food');
  const [splitMode, setSplitMode] = useState<ExpenseSplitMode>('equal');
  const [payerUserId, setPayerUserId] = useState<string>(currentUserId ?? '');
  const [customSplitsYuan, setCustomSplitsYuan] = useState<Record<string, string>>({});
  const [spentAt, setSpentAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Inline edit state (carries baseVersion for optimistic locking)
  const [editing, setEditing] = useState<JourneyExpenseRecord | null>(null);
  const [editSplits, setEditSplits] = useState<Record<string, string>>({});
  const [editTitle, setEditTitle] = useState('');
  const [editAmountYuan, setEditAmountYuan] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  // Offline queue state
  const [queuedEdits, setQueuedEdits] = useState<OfflineTripEditRecord[]>([]);
  const [replaying, setReplaying] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const actorKey = currentUserId || (isAdmin ? 'admin' : '');

  const loadOfflineQueue = useCallback(async () => {
    if (!actorKey) {
      setQueuedEdits([]);
      return;
    }
    const items = await listOfflineEdits(actorKey, { journeyId });
    setQueuedEdits(items.filter((item) => item.entityKind === 'expense'));
  }, [actorKey, journeyId]);

  const loadLedger = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiJson<ExpensesResponse>(
        `/api/trips/${encodeURIComponent(journeyId)}/expenses`,
        { cache: 'no-store' },
      );
      setExpenses(Array.isArray(res.expenses) ? res.expenses : []);
      setSummary(res.summary ?? null);
      const nextParticipants = Array.isArray(res.participants) ? res.participants : [];
      setParticipants(nextParticipants);
      if (nextParticipants.length > 0) {
        setPayerUserId((prev) =>
          nextParticipants.some((p) => p.userId === prev)
            ? prev
            : currentUserId && nextParticipants.some((p) => p.userId === currentUserId)
              ? currentUserId
              : nextParticipants[0]!.userId,
        );
      }
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setError('仅旅程所有者与受邀协作者可查看和记账本行程的 AA 账本。');
      } else {
        setError(err instanceof Error ? err.message : '加载行程账本失败');
      }
    } finally {
      setLoading(false);
    }
  }, [currentUserId, journeyId]);

  useEffect(() => {
    void loadLedger();
    void loadOfflineQueue();
  }, [loadLedger, loadOfflineQueue]);

  const pendingQueueCount = useMemo(
    () => queuedEdits.filter((item) => item.status === 'pending').length,
    [queuedEdits],
  );
  const conflictQueueCount = useMemo(
    () => queuedEdits.filter((item) => item.status === 'conflict').length,
    [queuedEdits],
  );

  const handleCreateExpense = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const trimmedTitle = title.trim();
    const numericYuan = Number(amountYuan);
    if (!trimmedTitle) {
      setError('请填写消费项目标题。');
      return;
    }
    if (!amountYuan.trim() || !Number.isFinite(numericYuan) || numericYuan < 0) {
      setError('请输入有效的消费金额。');
      return;
    }
    const amountCents = Math.round(numericYuan * 100);
    const isPrivate = splitMode === 'personal';

    let splits: Record<string, number> | undefined;
    if (!isPrivate && splitMode === 'custom') {
      splits = {};
      let total = 0;
      for (const p of participants) {
        const raw = Number(customSplitsYuan[p.userId] ?? '0');
        if (!Number.isFinite(raw) || raw < 0) {
          setError(`请为 ${p.displayName} 输入有效的分摊金额。`);
          return;
        }
        const cents = Math.round(raw * 100);
        splits[p.userId] = cents;
        total += cents;
      }
      if (total !== amountCents) {
        setError(
          `自定义分摊合计（${formatMoney(total, currency)}）必须等于账单总额（${formatMoney(amountCents, currency)}）。`,
        );
        return;
      }
    }

    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      await apiJson<{ expense: JourneyExpenseRecord }>(
        `/api/trips/${encodeURIComponent(journeyId)}/expenses`,
        {
          method: 'POST',
          json: {
            title: trimmedTitle,
            amountCents,
            currency,
            category,
            splitMode,
            isPrivate,
            payerUserId: isPrivate ? undefined : payerUserId,
            ...(splits ? { splits } : {}),
            spentAt,
            note: note.trim(),
          },
        },
      );
      setTitle('');
      setAmountYuan('');
      setNote('');
      setCustomSplitsYuan({});
      setShowForm(false);
      setNotice(isPrivate ? '已记录私人消费（仅自己可见，不计入 AA）。' : '已添加共享消费并重新结算。');
      await loadLedger();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存消费记录失败');
    } finally {
      setSubmitting(false);
    }
  };

  const beginEdit = (exp: JourneyExpenseRecord) => {
    setEditing(exp);
    setEditSplits(Object.fromEntries(Object.entries(exp.splits ?? {}).map(([id, cents]) =>
      [id, (cents / 100).toFixed(2)])));
    setEditTitle(exp.title);
    setEditAmountYuan((exp.amountCents / 100).toFixed(2));
    setEditNote(exp.note);
    setError('');
    setNotice('');
  };

  const handleSaveEdit = async (exp: JourneyExpenseRecord) => {
    if (editSaving) return;
    const trimmedTitle = editTitle.trim();
    const numericYuan = Number(editAmountYuan);
    if (!trimmedTitle || !editAmountYuan.trim() || !Number.isFinite(numericYuan) || numericYuan < 0) {
      setError('请填写有效的标题和金额。');
      return;
    }
    const payload: Record<string, unknown> = {
      title: trimmedTitle,
      amountCents: Math.round(numericYuan * 100),
      note: editNote.trim(),
      baseVersion: exp.version,
    };

    if (exp.splitMode === 'custom') {
      const splits: Record<string, number> = {};
      let total = 0;
      for (const [id, value] of Object.entries(editSplits)) {
        const cents = Math.round(Number(value) * 100);
        if (!value.trim() || !Number.isSafeInteger(cents) || cents < 0) {
          setError('请填写有效的分摊金额。');
          return;
        }
        total += cents;
        splits[id] = cents;
      }
      if (total !== payload.amountCents) {
        setError('分摊合计必须等于账单总额。');
        return;
      }
      payload.splits = splits;
    }
    setEditSaving(true);
    setError('');
    setNotice('');
    try {
      await apiJson<{ expense: JourneyExpenseRecord }>(
        `/api/trips/${encodeURIComponent(journeyId)}/expenses/${encodeURIComponent(exp.id)}`,
        {
          method: 'PATCH',
          json: payload,
        },
      );
      setEditing(null);
      setNotice('账单已更新。');
      await loadLedger();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        setEditing(null);
        setError('该账单已被同伴更新，系统已保留双版本冲突记录，请打开「冲突合并」核对。');
        onConflictCreated?.();
        await loadLedger();
      } else if (!(err instanceof ApiClientError) && actorKey) {
        // Offline / transient network error -> preserve edit in per-user offline queue with baseVersion
        const saved = await enqueueOfflineEdit(actorKey, {
          journeyId,
          entityKind: 'expense',
          entityId: exp.id,
          baseVersion: exp.version,
          method: 'PATCH',
          payload,
        });
        setEditing(null);
        setNotice(saved.memoryOnly ? '修改仅保留在本页，请保持页面打开并尽快同步。' : '修改已离线保存，恢复联网后可同步。');
        await loadOfflineQueue();
      } else {
        setError(err instanceof Error ? err.message : '更新账单失败');
      }
    } finally {
      setEditSaving(false);
    }
  };

  const handleReplayQueue = async (retryId?: string) => {
    if (!actorKey || replaying) return;
    setReplaying(true);
    setError('');
    setNotice('');
    try {
      const result = await replayOfflineQueue(actorKey, undefined, { journeyId, entityKind: 'expense', retryId });
      await loadOfflineQueue();
      await loadLedger();
      setNotice(`同步成功 ${result.applied} 条，失败 ${result.failed.length} 条，冲突 ${result.conflicts.length} 条，延后 ${result.deferred.length} 条。`);
      if (result.authRequired) setError('请重新登录后同步。');
      if (result.conflicts.length && !result.failed.length && !result.deferred.length) onConflictCreated?.();
    } catch {
      setError('同步未完成，请检查网络和本地存储。');
    } finally {
      setReplaying(false);
    }
  };

  const handleDelete = async (exp: JourneyExpenseRecord) => {
    if (deletingId) return;
    setDeletingId(exp.id);
    setError('');
    setNotice('');
    try {
      await apiJson<{ ok: boolean }>(
        `/api/trips/${encodeURIComponent(journeyId)}/expenses/${encodeURIComponent(exp.id)}`,
        { method: 'DELETE' },
      );
      setNotice(`已删除「${exp.title}」。`);
      await loadLedger();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除账单失败');
    } finally {
      setDeletingId(null);
    }
  };

  const settlements = summary ? Object.values(summary.byCurrency ?? { [summary.currency]: summary }) : [];

  return (
    <section
      aria-label="共享行程 AA 账本"
      className="mb-4 rounded-[22px] border border-hairline bg-surface/95 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
        <div className="flex items-center gap-2">
          <Receipt className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[15px] font-medium text-ink">
            行程账本与 AA 结算 · {journeyTitle}
          </h2>
          <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
            {expenses.length} 笔
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pendingQueueCount > 0 && (
            <button
              type="button"
              disabled={replaying}
              onClick={() => void handleReplayQueue()}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-postmark/45 bg-postmark/10 px-3 text-[12px] font-medium text-postmark transition-colors hover:bg-postmark/15 disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{replaying ? '同步中…' : `同步 ${pendingQueueCount} 条离线修改`}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{showForm ? '收起记账' : '记一笔'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadLedger()}
            aria-label="刷新账本"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭账本面板"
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
      {queuedEdits.some((item) => item.memoryOnly) && (
        <p role="alert">部分修改仅暂存在此页面，刷新或关闭会丢失，请尽快同步。</p>
      )}
      {queuedEdits.filter((item) => item.status === 'failed').map((item) => (
        <div key={item.id} className="mt-2 rounded-lg border border-postmark/40 p-3 text-sm">
          <p>同步失败 · {String(item.payload.title ?? item.entityId)} · {item.lastError}</p>
          <textarea readOnly aria-label="可复制的失败草稿" value={JSON.stringify(item.payload, null, 2)} className="w-full" />
          <button type="button" disabled={replaying} onClick={() => void handleReplayQueue(item.id)}>重试此条</button>
          <button type="button" disabled={replaying} className="ml-4" onClick={async () => {
            if (!window.confirm('确定放弃这条离线草稿？')) return;
            await removeOfflineEdit(actorKey, item.id);
            await loadOfflineQueue();
          }}>放弃草稿</button>
        </div>
      ))}
      {conflictQueueCount > 0 && (
        <p role="status" className="mt-2 mb-0 text-[12px] text-postmark">
          离线队列中有 {conflictQueueCount} 条存在版本冲突（409），已保留双版本，未做静默覆盖。
          <button type="button" onClick={onConflictCreated}>处理冲突</button>
        </p>
      )}

      {/* Create Expense Form */}
      {showForm && (
        <form
          onSubmit={(e) => void handleCreateExpense(e)}
          className="mt-3.5 space-y-3 rounded-[16px] border border-hairline bg-paper p-3.5"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-[12px] text-ink-muted">
              消费项目
              <input
                type="text"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：川西包车油费"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              金额（元）
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={amountYuan}
                onChange={(e) => setAmountYuan(e.target.value)}
                placeholder="0.00"
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              分类
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
              >
                {CATEGORY_OPTIONS.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[12px] text-ink-muted">
              币种与日期
              <div className="mt-1 flex gap-1.5">
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="tabular-nums-mono w-20 rounded-[10px] border border-hairline bg-surface px-2 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                >
                  {CURRENCY_OPTIONS.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={spentAt}
                  onChange={(e) => setSpentAt(e.target.value)}
                  className="tabular-nums-mono min-w-0 flex-1 rounded-[10px] border border-hairline bg-surface px-2 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                />
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="text-[12px] text-ink-muted">
              分摊方式
              <select
                value={splitMode}
                onChange={(e) => setSplitMode(e.target.value as ExpenseSplitMode)}
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
              >
                <option value="equal">AA 均摊（全员共享）</option>
                <option value="custom">自定义金额分摊</option>
                <option value="personal">仅自己可见（私人消费，不计入 AA）</option>
              </select>
            </label>

            {splitMode !== 'personal' && participants.length > 0 && (
              <label className="text-[12px] text-ink-muted">
                垫付人
                <select
                  value={payerUserId}
                  onChange={(e) => setPayerUserId(e.target.value)}
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                >
                  {participants.map((p) => (
                    <option key={p.userId || 'owner'} value={p.userId}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="text-[12px] text-ink-muted">
              备注（可选）
              <input
                type="text"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="票据或补充说明"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
              />
            </label>
          </div>

          {splitMode === 'personal' && (
            <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
              <Lock className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
              <span>私人消费仅你本人可见，不会向同伴展示，也不参与共享 AA 结余计算。</span>
            </div>
          )}

          {splitMode === 'custom' && participants.length > 0 && (
            <div className="rounded-[12px] border border-hairline bg-surface p-3">
              <p className="m-0 mb-2 text-[12px] font-medium text-ink">
                自定义分摊明细（元，合计须等于账单金额）
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {participants.map((p) => (
                  <label key={p.userId || 'owner'} className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
                    <span className="truncate">{p.displayName}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customSplitsYuan[p.userId] ?? ''}
                      onChange={(e) =>
                        setCustomSplitsYuan((prev) => ({ ...prev, [p.userId]: e.target.value }))
                      }
                      placeholder="0.00"
                      className="tabular-nums-mono w-24 rounded-[8px] border border-hairline bg-paper px-2 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-full border border-hairline bg-surface px-3.5 py-1.5 text-[12px] text-ink-muted hover:text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-full bg-cta-bg px-4 py-1.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
            >
              {submitting ? '保存中…' : '保存账单'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载共享行程账本……</p>
      ) : summary ? (
        <div className="mt-4 space-y-4">
          {settlements.map((settlement) => (
            <section key={settlement.currency} className="space-y-2">
              <h4>{settlement.currency} 结算</h4>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
              <div className="text-[11.5px] text-ink-muted">共享 AA 总支出</div>
              <div className="tabular-nums-mono mt-1 text-[18px] font-semibold text-ink">
                {formatMoney(settlement.sharedTotalCents, settlement.currency)}
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
              <div className="flex items-center gap-1 text-[11.5px] text-ink-muted">
                <Lock className="h-3 w-3 text-postmark" aria-hidden="true" />
                <span>我的私人支出（不入 AA）</span>
              </div>
              <div className="tabular-nums-mono mt-1 text-[18px] font-semibold text-ink">
                {formatMoney(settlement.personalTotalCents, settlement.currency)}
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
              <div className="flex items-center gap-1 text-[11.5px] text-ink-muted">
                <Users className="h-3 w-3 text-accent" aria-hidden="true" />
                <span>参与协作成员</span>
              </div>
              <div className="mt-1 truncate text-[13px] font-medium text-ink">
                {participants.map((p) => p.displayName).join(' · ') || '仅自己'}
              </div>
            </div>
          </div>

          {/* Settlement Transfers */}
          {settlement.transfers.length > 0 && (
            <div className="rounded-[14px] border border-hairline bg-paper p-3">
              <div className="mb-2 text-[12px] font-medium text-ink">最少转账结算建议</div>
              <div className="flex flex-wrap gap-2">
                {settlement.transfers.map((t, idx) => (
                  <div
                    key={`${t.fromUserId}-${t.toUserId}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink"
                  >
                    <span className="font-medium">{t.fromName}</span>
                    <ArrowRight className="h-3 w-3 text-accent" aria-hidden="true" />
                    <span className="font-medium">{t.toName}</span>
                    <span className="tabular-nums-mono font-semibold text-postmark">
                      {formatMoney(t.amountCents, settlement.currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

            </section>
          ))}

          {/* Expense List */}
          {expenses.length === 0 ? (
            <p className="m-0 rounded-[14px] border border-hairline bg-paper/65 px-4 py-5 text-center text-[13px] text-ink-muted">
              当前行程还没有消费记录，点击「记一笔」即可记录公共 AA 或私人开销。
            </p>
          ) : (
            <ul className="m-0 list-none space-y-2 p-0">
              {expenses.map((exp) => {
                const isEditing = editing && editing.id === exp.id;
                const canDelete = Boolean(
                  isAdmin || (currentUserId && exp.createdBy === currentUserId),
                );
                return (
                  <li
                    key={exp.id}
                    className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5"
                  >
                    {isEditing ? (
                      <div className="space-y-2">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            aria-label="编辑消费标题"
                            className="rounded-[8px] border border-hairline bg-surface px-2.5 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                          />
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editAmountYuan}
                            onChange={(e) => setEditAmountYuan(e.target.value)}
                            aria-label="编辑消费金额"
                            className="tabular-nums-mono rounded-[8px] border border-hairline bg-surface px-2.5 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                          />
                          <input
                            type="text"
                            value={editNote}
                            onChange={(e) => setEditNote(e.target.value)}
                            placeholder="备注"
                            aria-label="编辑消费备注"
                            className="rounded-[8px] border border-hairline bg-surface px-2.5 py-1 text-[12.5px] text-ink outline-none focus:border-accent"
                          />
                        </div>
                        {editing.splitMode === 'custom' && Object.entries(editSplits).map(([id, value]) => (
                          <label key={id} className="flex items-center gap-2 text-sm">
                            {participants.find((p) => p.userId === id)?.displayName ?? (id || '站主')} 分摊
                            <input type="number" min="0" step="0.01" value={value}
                              onChange={(e) => setEditSplits({ ...editSplits, [id]: e.target.value })} />
                          </label>
                        ))}
                        <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-muted">
                          <span className="tabular-nums-mono">编辑基线 v{editing.version} · {editing.currency}
                            {editing.version !== exp.version && ' · 云端已更新，保存将检查冲突'}</span>
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditing(null)}
                              className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-muted hover:text-ink"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={editSaving}
                              onClick={() => void handleSaveEdit(editing)}
                              className="rounded-full bg-cta-bg px-3 py-0.5 text-[11.5px] font-medium text-cta-text disabled:opacity-50"
                            >
                              {editSaving ? '保存中…' : '保存修改'}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                              {CATEGORY_LABELS[exp.category] ?? '其他'}
                            </span>
                            <span className="truncate text-[13.5px] font-medium text-ink">
                              {exp.title}
                            </span>
                            {exp.isPrivate && (
                              <span className="inline-flex items-center gap-0.5 rounded-full border border-postmark/40 bg-postmark/10 px-2 py-0.5 text-[10.5px] font-medium text-postmark">
                                <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>仅自己可见</span>
                              </span>
                            )}
                          </div>
                          <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                            {exp.spentAt} · 垫付：{exp.payerName} · v{exp.version}
                            {exp.note ? ` · ${exp.note}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="tabular-nums-mono text-[14px] font-semibold text-ink">
                            {formatMoney(exp.amountCents, exp.currency)}
                          </span>
                          <button
                            type="button"
                            onClick={() => beginEdit(exp)}
                            aria-label={`编辑账单 ${exp.title}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:text-ink"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              disabled={deletingId === exp.id}
                              onClick={() => void handleDelete(exp)}
                              aria-label={`删除账单 ${exp.title}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:border-postmark/45 hover:text-postmark disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}

export default TripExpenseLedger;
