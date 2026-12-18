import { useCallback, useEffect, useMemo, useState } from 'react';
import { Columns2, Plus, Trash2, X } from 'lucide-react';
import type { Media } from '../../../shared/types';
import type { MediaRevisitLinkRecord } from '../../../shared/v70-contracts';
import { useOverlayDialogA11y } from '../../components/use-dialog-a11y';
import { apiJson } from '../../lib/api';
import { BeforeAfterCompare } from '../toolkit/shared/BeforeAfterCompare';
import { resolveMediaFullUrl } from './atlas-geo';

export interface RevisitCompareItem {
  linkId?: string;
  stopName: string;
  beforeUrl: string;
  afterUrl: string;
  beforeLabel?: string;
  afterLabel?: string;
  note?: string;
}

export interface RevisitCompareDrawerProps {
  open: boolean;
  onClose: () => void;
  item?: RevisitCompareItem | null;
  journeyId?: string;
  stopId?: string;
  stopName?: string;
  availableMedia?: readonly Media[];
  canEdit?: boolean;
  shareToken?: string;
}

export function RevisitCompareDrawer({
  open,
  onClose,
  item,
  journeyId,
  stopId,
  stopName,
  availableMedia = [],
  canEdit = false,
  shareToken = '',
}: RevisitCompareDrawerProps) {
  const [links, setLinks] = useState<MediaRevisitLinkRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedLinkId, setSelectedLinkId] = useState<string>('');
  const [mediaAId, setMediaAId] = useState('');
  const [mediaBId, setMediaBId] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useOverlayDialogA11y(open, onClose);

  const imageMedia = useMemo(
    () => availableMedia.filter((m) => m.kind === 'image'),
    [availableMedia],
  );
  const mediaById = useMemo(() => {
    const map = new Map<string, Media>();
    for (const m of availableMedia) {
      map.set(m.id, m);
    }
    return map;
  }, [availableMedia]);

  const loadLinks = useCallback(async () => {
    if (!open || !journeyId || item) return;
    setLoading(true);
    setError('');
    try {
      const qs = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
      const res = await apiJson<{ revisits: MediaRevisitLinkRecord[] }>(
        `/api/trips/${encodeURIComponent(journeyId)}/revisits${qs}`,
        { cache: 'no-store' },
      );
      const list = Array.isArray(res.revisits) ? res.revisits : [];
      setLinks(list);
      if (list.length > 0) {
        const preferred = (stopId && list.find((l) => l.stopId === stopId)) || list[0]!;
        setSelectedLinkId((prev) => (prev && list.some((l) => l.id === prev) ? prev : preferred.id));
      } else {
        setSelectedLinkId('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载历年复拍记录失败');
    } finally {
      setLoading(false);
    }
  }, [item, journeyId, open, shareToken, stopId]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  useEffect(() => {
    if (imageMedia.length >= 2) {
      setMediaAId((prev) => (prev && mediaById.has(prev) ? prev : imageMedia[0]!.id));
      setMediaBId((prev) =>
        prev && mediaById.has(prev) && prev !== imageMedia[0]!.id ? prev : imageMedia[1]!.id,
      );
    }
  }, [imageMedia, mediaById]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const activeLink = links.find((l) => l.id === selectedLinkId) ?? links[0] ?? null;

  let compareView: RevisitCompareItem | null = item ?? null;
  if (!compareView && activeLink) {
    const a = mediaById.get(activeLink.mediaAId);
    const b = mediaById.get(activeLink.mediaBId);
    let before = a;
    let after = b;
    if (a?.takenAt && b?.takenAt && a.takenAt > b.takenAt) {
      before = b;
      after = a;
    }
    const beforeUrl = before
      ? resolveMediaFullUrl(before, shareToken)
      : `/api/files/${activeLink.mediaAId}?variant=preview${shareToken ? `&share=${encodeURIComponent(shareToken)}` : ''}`;
    const afterUrl = after
      ? resolveMediaFullUrl(after, shareToken)
      : `/api/files/${activeLink.mediaBId}?variant=preview${shareToken ? `&share=${encodeURIComponent(shareToken)}` : ''}`;

    compareView = {
      linkId: activeLink.id,
      stopName: stopName || '同地复拍对比',
      beforeUrl,
      afterUrl,
      beforeLabel: before?.takenAt ? `旧影 · ${before.takenAt.slice(0, 10)}` : '旧影',
      afterLabel: after?.takenAt ? `复拍 · ${after.takenAt.slice(0, 10)}` : '复拍',
      note: activeLink.note,
    };
  }

  const handleCreateLink = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!journeyId || !stopId || creating) return;
    if (!mediaAId || !mediaBId || mediaAId === mediaBId) {
      setError('请选择两张不同的照片进行同地复拍对照。');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const res = await apiJson<{ revisit: MediaRevisitLinkRecord }>(
        `/api/trips/${encodeURIComponent(journeyId)}/revisits`,
        {
          method: 'POST',
          json: {
            stopId,
            mediaAId,
            mediaBId,
            note: noteDraft.trim(),
          },
        },
      );
      setNoteDraft('');
      await loadLinks();
      if (res?.revisit?.id) {
        setSelectedLinkId(res.revisit.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '关联复拍对比失败');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteLink = async (linkId: string) => {
    if (!journeyId || deletingId) return;
    setDeletingId(linkId);
    setError('');
    try {
      await apiJson<{ ok: boolean }>(
        `/api/trips/${encodeURIComponent(journeyId)}/revisits/${encodeURIComponent(linkId)}`,
        { method: 'DELETE' },
      );
      await loadLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除复拍关联失败');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="同地历年复拍对照"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[88dvh] w-full max-w-[920px] overflow-y-auto rounded-[24px] border border-hairline-strong bg-surface p-4 shadow-2xl sm:p-6">
        <div className="flex items-center justify-between gap-3 border-b border-hairline pb-3">
          <div className="flex items-center gap-2">
            <Columns2 className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[16px] font-medium text-ink">
              {compareView?.stopName || stopName || '同地复拍对照'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭复拍对照"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-3 mb-0 rounded-[12px] border border-postmark/35 bg-paper px-3 py-2 text-[12.5px] text-postmark">
            {error}
          </p>
        )}

        {loading ? (
          <p className="mt-5 text-center text-[13.5px] text-ink-muted">正在加载复拍对比影像……</p>
        ) : compareView ? (
          <div className="mt-4 space-y-3">
            <BeforeAfterCompare
              beforeUrl={compareView.beforeUrl}
              afterUrl={compareView.afterUrl}
              beforeLabel={compareView.beforeLabel || '旧影'}
              afterLabel={compareView.afterLabel || '复拍'}
              aspectRatio="16 / 10"
              className="w-full"
            />
            {compareView.note && (
              <p className="font-editorial-serif m-0 rounded-[14px] border border-hairline bg-paper px-4 py-3 text-[13.5px] leading-relaxed text-ink-muted">
                {compareView.note}
              </p>
            )}
          </div>
        ) : (
          <p className="mt-5 mb-0 rounded-[14px] border border-hairline bg-paper/70 px-4 py-6 text-center text-[13.5px] text-ink-muted">
            当前旅程尚未建立同站点历年复拍对照。
          </p>
        )}

        {/* Saved revisit link tabs when browsing a journey */}
        {!item && links.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
            {links.map((link, idx) => {
              const selected = link.id === activeLink?.id;
              return (
                <div
                  key={link.id}
                  className={[
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px]',
                    selected
                      ? 'border-accent/55 bg-accent/10 font-medium text-ink'
                      : 'border-hairline bg-paper text-ink-muted',
                  ].join(' ')}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedLinkId(link.id)}
                    className="bg-transparent p-0 text-inherit"
                  >
                    对照 #{idx + 1}
                    {link.note ? ` · ${link.note.slice(0, 14)}` : ''}
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      disabled={deletingId === link.id}
                      onClick={() => void handleDeleteLink(link.id)}
                      aria-label={`移除对照 #${idx + 1}`}
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-muted hover:text-postmark"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Create new revisit pair when owner/collaborator */}
        {!item && canEdit && journeyId && stopId && imageMedia.length >= 2 && (
          <form
            onSubmit={(e) => void handleCreateLink(e)}
            className="mt-4 space-y-2.5 rounded-[16px] border border-hairline bg-paper p-3.5"
          >
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <Plus className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>新增同站点历年复拍关联（{stopName || '当前站点'}）</span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="text-[11.5px] text-ink-muted">
                旧影（Before）
                <select
                  value={mediaAId}
                  onChange={(e) => setMediaAId(e.target.value)}
                  className="mt-1 block w-full rounded-[8px] border border-hairline bg-surface px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                >
                  {imageMedia.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.caption || m.name} {m.takenAt ? `(${m.takenAt.slice(0, 10)})` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11.5px] text-ink-muted">
                复拍（After）
                <select
                  value={mediaBId}
                  onChange={(e) => setMediaBId(e.target.value)}
                  className="mt-1 block w-full rounded-[8px] border border-hairline bg-surface px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                >
                  {imageMedia.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.caption || m.name} {m.takenAt ? `(${m.takenAt.slice(0, 10)})` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11.5px] text-ink-muted">
                变迁附注（可选）
                <input
                  type="text"
                  maxLength={500}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="例如：同一观景台，雪线后退"
                  className="mt-1 block w-full rounded-[8px] border border-hairline bg-surface px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creating}
                className="rounded-full bg-cta-bg px-4 py-1.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
              >
                {creating ? '保存中…' : '建立复拍对照'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default RevisitCompareDrawer;
