import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { Check, CheckSquare, Image as ImageIcon, Search, Trash2, X } from 'lucide-react';
import { formatDay, localDay } from '../../../shared/dates';
import type { Media } from '../../../shared/types';

export type MediaPickerDialogProps = {
  open: boolean;
  title?: string;
  mediaList: readonly Media[];
  selectedIds: readonly string[];
  persistedLinkedIds: ReadonlySet<string>;
  currentJourneyMediaIds: ReadonlySet<string>;
  onConfirm: (selectedIds: string[]) => void;
  onClose: () => void;
};

type FilterTab = 'unlinked-current' | 'unlinked-any' | 'all';

function sortMediaChronologically(mediaList: readonly Media[]): Media[] {
  return mediaList
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ta = a.item.takenAt ? Date.parse(a.item.takenAt) : Number.NaN;
      const tb = b.item.takenAt ? Date.parse(b.item.takenAt) : Number.NaN;
      const aValid = Number.isFinite(ta);
      const bValid = Number.isFinite(tb);
      if (aValid && bValid && ta !== tb) return ta - tb;
      if (aValid !== bValid) return aValid ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

export function MediaPickerDialog({
  open,
  title = '从影像库选择照片',
  mediaList,
  selectedIds,
  persistedLinkedIds,
  currentJourneyMediaIds,
  onConfirm,
  onClose,
}: MediaPickerDialogProps): JSX.Element | null {
  const [filterTab, setFilterTab] = useState<FilterTab>('unlinked-current');
  const [searchQuery, setSearchQuery] = useState('');
  const [draftSelectedSet, setDraftSelectedSet] = useState<Set<string>>(() => new Set(selectedIds));
  const [initialSelectedSet, setInitialSelectedSet] = useState<Set<string>>(() => new Set(selectedIds));
  const prevOpenRef = useRef(false);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      const initialSet = new Set(selectedIds);
      setDraftSelectedSet(new Set(initialSet));
      setInitialSelectedSet(initialSet);
      setSearchQuery('');
      const hasUnlinkedInCurrent = mediaList.some((m) => !currentJourneyMediaIds.has(m.id));
      setFilterTab(hasUnlinkedInCurrent ? 'unlinked-current' : 'all');
    }
    prevOpenRef.current = open;
  }, [open, selectedIds, mediaList, currentJourneyMediaIds]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const orderedMedia = useMemo(() => sortMediaChronologically(mediaList), [mediaList]);

  const unlinkedCurrentList = useMemo(
    () =>
      orderedMedia.filter(
        (m) => !currentJourneyMediaIds.has(m.id) || initialSelectedSet.has(m.id),
      ),
    [orderedMedia, currentJourneyMediaIds, initialSelectedSet],
  );

  const unlinkedAnyList = useMemo(
    () =>
      orderedMedia.filter(
        (m) =>
          (!persistedLinkedIds.has(m.id) && !currentJourneyMediaIds.has(m.id)) ||
          initialSelectedSet.has(m.id),
      ),
    [orderedMedia, persistedLinkedIds, currentJourneyMediaIds, initialSelectedSet],
  );

  const tabPool = useMemo(() => {
    if (filterTab === 'unlinked-current') return unlinkedCurrentList;
    if (filterTab === 'unlinked-any') return unlinkedAnyList;
    return orderedMedia;
  }, [filterTab, unlinkedCurrentList, unlinkedAnyList, orderedMedia]);

  const visibleMedia = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tabPool;
    return tabPool.filter((m) => {
      if (m.name.toLowerCase().includes(q)) return true;
      if (m.caption && m.caption.toLowerCase().includes(q)) return true;
      if (m.takenAt) {
        if (m.takenAt.toLowerCase().includes(q)) return true;
        const isoDay = localDay(m.takenAt);
        if (isoDay && isoDay.includes(q)) return true;
        const dotDay = formatDay(m.takenAt);
        if (dotDay && dotDay.includes(q)) return true;
      }
      return false;
    });
  }, [tabPool, searchQuery]);

  const toggleMedia = (id: string) => {
    setDraftSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    if (visibleMedia.length === 0) return;
    setDraftSelectedSet((prev) => {
      const next = new Set(prev);
      for (const m of visibleMedia) {
        next.add(m.id);
      }
      return next;
    });
  };

  const clearSelection = () => {
    setDraftSelectedSet(new Set());
  };

  const handleConfirm = () => {
    const preserved: string[] = [];
    const seen = new Set<string>();
    for (const id of selectedIds) {
      if (draftSelectedSet.has(id) && !seen.has(id)) {
        preserved.push(id);
        seen.add(id);
      }
    }
    const added: string[] = [];
    for (const m of orderedMedia) {
      if (draftSelectedSet.has(m.id) && !seen.has(m.id)) {
        added.push(m.id);
        seen.add(m.id);
      }
    }
    onConfirm([...preserved, ...added]);
    onClose();
  };

  if (!open) return null;

  const allVisibleSelected =
    visibleMedia.length > 0 && visibleMedia.every((m) => draftSelectedSet.has(m.id));

  const tabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: 'unlinked-current', label: '未编入当前旅程', count: unlinkedCurrentList.length },
    { id: 'unlinked-any', label: '未编入任何旅程', count: unlinkedAnyList.length },
    { id: 'all', label: '全部已定位', count: orderedMedia.length },
  ];

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-[920px] flex-col overflow-hidden rounded-[24px] border border-hairline bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <ImageIcon className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <h3 className="m-0 truncate text-[16px] font-medium text-ink">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭影像选择器"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-paper text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Filter tabs & search bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-hairline bg-paper/75 px-5 py-3">
          <div
            role="tablist"
            aria-label="影像筛选分类"
            className="flex flex-wrap items-center gap-1.5"
          >
            {tabs.map((tab) => {
              const active = filterTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilterTab(tab.id)}
                  className={[
                    'inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                    active
                      ? 'border-cta-bg bg-cta-bg font-medium text-cta-text'
                      : 'border-hairline bg-page text-ink-muted hover:bg-surface-hover hover:text-ink',
                  ].join(' ')}
                >
                  <span>{tab.label}</span>
                  <span
                    className={[
                      'tabular-nums-mono text-[11px]',
                      active ? 'opacity-80' : 'text-ink-muted',
                    ].join(' ')}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-[260px]">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索文件名、说明或拍摄日期…"
              aria-label="搜索影像"
              className="w-full rounded-full border border-hairline bg-page py-1.5 pr-8 pl-9 text-[12.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清空搜索"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-0.5 text-ink-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Media thumbnail grid */}
        <div className="min-h-[260px] flex-1 overflow-y-auto px-5 py-4">
          {visibleMedia.length === 0 ? (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center rounded-[16px] border border-dashed border-hairline bg-paper/50 p-6 text-center">
              <ImageIcon className="h-7 w-7 text-ink-muted/60" aria-hidden="true" />
              <p className="mt-2.5 mb-0 text-[13.5px] font-medium text-ink">
                {orderedMedia.length === 0
                  ? '暂无已定位影像'
                  : searchQuery.trim()
                    ? '未找到匹配的影像'
                    : '当前筛选下暂无可选影像'}
              </p>
              <p className="mt-1 mb-0 text-[12px] text-ink-muted">
                {orderedMedia.length === 0
                  ? '请先上传照片并确认坐标，再关联至站点。'
                  : filterTab !== 'all'
                    ? '可切换至「全部已定位」查看所有已确认坐标的影像。'
                    : '请尝试更换关键词或清空搜索条件。'}
              </p>
              {orderedMedia.length > 0 && (filterTab !== 'all' || searchQuery.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setFilterTab('all');
                  }}
                  className="mt-3 min-h-[30px] rounded-full border border-hairline bg-page px-3.5 text-[12px] text-ink hover:bg-surface-hover"
                >
                  查看全部已定位
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {visibleMedia.map((m) => {
                const isSelected = draftSelectedSet.has(m.id);
                const isLinkedElsewhere =
                  persistedLinkedIds.has(m.id) || currentJourneyMediaIds.has(m.id);
                const dateLabel = formatDay(m.takenAt);

                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => toggleMedia(m.id)}
                    className={[
                      'group flex flex-col overflow-hidden rounded-[14px] border text-left transition-all',
                      isSelected
                        ? 'border-accent bg-page ring-2 ring-accent/25 shadow-xs'
                        : 'border-hairline bg-paper hover:border-hairline-strong hover:bg-surface-hover/40',
                    ].join(' ')}
                  >
                    <div className="relative aspect-[4/3] w-full overflow-hidden bg-surface">
                      <img
                        src={`/api/files/${m.id}?variant=thumbnail`}
                        alt={m.name}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                      />
                      <div className="absolute top-2 left-2 flex items-center gap-1">
                        {isSelected ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-cta-bg px-2 py-0.5 text-[10.5px] font-medium text-cta-text shadow-xs">
                            <Check className="h-3 w-3" aria-hidden="true" />
                            <span>已选</span>
                          </span>
                        ) : isLinkedElsewhere ? (
                          <span className="inline-flex items-center rounded-full border border-hairline bg-page/90 px-2 py-0.5 text-[10.5px] font-medium text-postmark backdrop-blur-xs">
                            已入编
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-hairline bg-page/88 px-2 py-0.5 text-[10.5px] text-ink-muted backdrop-blur-xs">
                            未编入
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col gap-0.5 px-2.5 py-2">
                      <div className="truncate text-[12px] font-medium text-ink" title={m.name}>
                        {m.name}
                      </div>
                      <div className="tabular-nums-mono text-[11px] text-ink-muted">
                        {dateLabel || '无拍摄日期'}
                      </div>
                      {m.caption && (
                        <div
                          className="mt-0.5 truncate text-[11px] text-ink-muted/90"
                          title={m.caption}
                        >
                          {m.caption}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-hairline bg-paper px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums-mono text-[12.5px] font-medium text-ink">
              已选 {draftSelectedSet.size} 张
            </span>
            <span className="text-hairline-strong" aria-hidden="true">
              |
            </span>
            <button
              type="button"
              disabled={visibleMedia.length === 0 || allVisibleSelected}
              onClick={selectAllVisible}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-40"
            >
              <CheckSquare className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>全选当前筛选</span>
            </button>
            <button
              type="button"
              disabled={draftSelectedSet.size === 0}
              onClick={clearSelection}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>清空选择</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] rounded-full border border-hairline bg-surface px-4 text-[13px] text-ink hover:bg-surface-hover"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="tabular-nums-mono min-h-[36px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text"
            >
              确认关联（{draftSelectedSet.size} 张）
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}
