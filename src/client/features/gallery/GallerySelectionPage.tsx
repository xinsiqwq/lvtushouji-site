import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  HelpCircle,
  Send,
  X,
} from 'lucide-react';
import type {
  SelectionAlbumMediaItem,
  SelectionAlbumPublicResponse,
  SelectionPickItem,
  SelectionPickStatus,
} from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { useOverlayDialogA11y } from '../../components/use-dialog-a11y';
import { ApiClientError, apiJson } from '../../lib/api';

export interface GallerySelectionPageProps {
  token: string;
}

function readStoredGuestSession(token: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(`lvtushouji:selection-guest:${token}`)?.trim() || '';
  } catch {
    return '';
  }
}

function writeStoredGuestSession(token: string, guestSessionId: string): void {
  if (typeof window === 'undefined' || !guestSessionId) return;
  try {
    window.localStorage.setItem(`lvtushouji:selection-guest:${token}`, guestSessionId);
  } catch {
    /* ignore storage quota errors */
  }
}

function formatExifText(exif?: SelectionAlbumMediaItem['exif']): string {
  if (!exif) return '';
  return [
    exif.model,
    exif.lens,
    exif.focalLength,
    exif.aperture,
    exif.shutter,
    exif.iso ? `ISO ${exif.iso}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function GallerySelectionPage({ token }: GallerySelectionPageProps) {
  const [data, setData] = useState<SelectionAlbumPublicResponse | null>(null);
  const [guestSessionId, setGuestSessionId] = useState<string>(() => readStoredGuestSession(token));
  const [guestName, setGuestName] = useState('');
  const [loading, setLoading] = useState(true);
  const [fatalStatus, setFatalStatus] = useState<number | null>(null);
  const [fatalMessage, setFatalMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const closeLightbox = useCallback(() => setLightboxMedia(null), []);
  const [busyMediaId, setBusyMediaId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'pick' | 'maybe'>('all');
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [lightboxMedia, setLightboxMedia] = useState<SelectionAlbumMediaItem | null>(null);
  useOverlayDialogA11y(Boolean(lightboxMedia), closeLightbox);

  const loadAlbum = useCallback(async () => {
    setLoading(true);
    setFatalStatus(null);
    setFatalMessage('');
    setActionError('');
    try {
      const existingGuest = readStoredGuestSession(token);
      const headers: Record<string, string> = {};
      if (existingGuest) {
        headers['X-Guest-Session-Id'] = existingGuest;
      }
      const res = await apiJson<SelectionAlbumPublicResponse>(
        `/api/selection/public/${encodeURIComponent(token)}`,
        { headers, cache: 'no-store' },
      );
      setData(res);
      if (res.guestSessionId) {
        setGuestSessionId(res.guestSessionId);
        writeStoredGuestSession(token, res.guestSessionId);
      }
      const initialNotes: Record<string, string> = {};
      let latestSubmit: string | null = null;
      let existingName = '';
      for (const pick of res.myPicks ?? []) {
        initialNotes[pick.mediaId] = pick.note || '';
        if (pick.submittedAt && (!latestSubmit || pick.submittedAt > latestSubmit)) {
          latestSubmit = pick.submittedAt;
        }
        if (pick.guestName && !existingName) {
          existingName = pick.guestName;
        }
      }
      setNoteDrafts(initialNotes);
      setSubmittedAt(latestSubmit);
      if (existingName) {
        setGuestName((prev) => prev || existingName);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFatalStatus(err.status);
        setFatalMessage(err.message);
      } else {
        setFatalStatus(500);
        setFatalMessage('加载选片相册失败，请稍后重试。');
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadAlbum();
  }, [loadAlbum]);

  const picksByMediaId = useMemo(() => {
    const map = new Map<string, SelectionPickItem>();
    for (const pick of data?.myPicks ?? []) {
      map.set(pick.mediaId, pick);
    }
    return map;
  }, [data?.myPicks]);

  const pickCount = useMemo(
    () => (data?.myPicks ?? []).filter((p) => p.status === 'pick').length,
    [data?.myPicks],
  );
  const maybeCount = useMemo(
    () => (data?.myPicks ?? []).filter((p) => p.status === 'maybe').length,
    [data?.myPicks],
  );

  const visibleMedia = useMemo(() => {
    const list = data?.media ?? [];
    if (filterMode === 'all') return list;
    return list.filter((item) => picksByMediaId.get(item.id)?.status === filterMode);
  }, [data?.media, filterMode, picksByMediaId]);

  const updatePick = async (
    mediaId: string,
    status: SelectionPickStatus | null,
    noteOverride?: string,
  ) => {
    if (!guestSessionId || busyMediaId === mediaId) return;
    setBusyMediaId(mediaId);
    setActionError('');
    setActionNotice('');
    try {
      const noteValue = noteOverride !== undefined ? noteOverride : (noteDrafts[mediaId] ?? '');
      const res = await apiJson<{ guestSessionId: string; myPicks: SelectionPickItem[] }>(
        `/api/selection/public/${encodeURIComponent(token)}/picks`,
        {
          method: 'PUT',
          headers: { 'X-Guest-Session-Id': guestSessionId },
          json: {
            guestSessionId,
            guestName: guestName.trim(),
            mediaId,
            status,
            note: noteValue.trim().slice(0, 300),
          },
        },
      );
      setData((prev) => (prev ? { ...prev, myPicks: res.myPicks } : prev));
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 410 || err.status === 404)) {
        setFatalStatus(err.status);
        setFatalMessage(err.message);
      } else {
        setActionError(err instanceof Error ? err.message : '更新选片状态失败');
      }
    } finally {
      setBusyMediaId(null);
    }
  };

  const handleSubmitSelection = async () => {
    if (!guestSessionId || submitting) return;
    setSubmitting(true);
    setActionError('');
    setActionNotice('');
    try {
      const res = await apiJson<{
        ok: boolean;
        submittedAt: string;
        pickCount: number;
        maybeCount: number;
        myPicks: SelectionPickItem[];
      }>(`/api/selection/public/${encodeURIComponent(token)}/submit`, {
        method: 'POST',
        headers: { 'X-Guest-Session-Id': guestSessionId },
        json: {
          guestSessionId,
          guestName: guestName.trim(),
        },
      });
      setSubmittedAt(res.submittedAt);
      setData((prev) => (prev ? { ...prev, myPicks: res.myPicks } : prev));
      setActionNotice(
        `选片结果已提交（确认入选 ${res.pickCount} 张，待定 ${res.maybeCount} 张），已通知摄影师。`,
      );
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 410 || err.status === 404)) {
        setFatalStatus(err.status);
        setFatalMessage(err.message);
      } else {
        setActionError(err instanceof Error ? err.message : '提交选片失败');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="workspace" fixed />

      <div className="relative z-10 mx-auto max-w-[1320px] px-4 py-8 sm:px-6 sm:py-12">
        {loading ? (
          <div className="rounded-[24px] border border-hairline bg-surface p-10 text-center text-[14px] text-ink-muted">
            正在展开限定选片相册……
          </div>
        ) : fatalStatus !== null || !data ? (
          <section
            role="alert"
            className="mx-auto max-w-[560px] rounded-[28px] border border-hairline bg-paper px-6 py-12 text-center shadow-xs sm:px-10"
          >
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-postmark/35 bg-surface text-postmark">
              <AlertCircle className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="mt-4 mb-0 text-[22px] font-medium text-ink">
              {fatalStatus === 410
                ? fatalMessage.includes('过期')
                  ? '选片链接已过期'
                  : '选片链接已被撤销'
                : '选片相册不可访问'}
            </h1>
            <p className="font-editorial-serif mt-3 mb-0 text-[14.5px] leading-relaxed text-ink-muted">
              {fatalMessage || '该选片链接可能已过期、被摄影师撤销，或地址填写有误。'}
            </p>
          </section>
        ) : (
          <>
            {/* Album Header & Sticky Controls */}
            <header className="rounded-[24px] border border-hairline bg-surface/92 p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="tabular-nums-mono inline-flex items-center gap-1.5 text-[11.5px] text-ink-muted">
                    <Camera className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                    <span>限定预览选片 · 仅展示脱敏预览图</span>
                  </div>
                  <h1 tabIndex={-1} className="display-h1 mt-1.5 mb-0 text-[26px] text-ink sm:text-[34px]">
                    {data.album.title}
                  </h1>
                  {data.album.note && (
                    <p className="font-editorial-serif mt-2 mb-0 max-w-[65ch] text-[14px] leading-relaxed text-ink-muted">
                      {data.album.note}
                    </p>
                  )}
                  <div className="tabular-nums-mono mt-2.5 flex flex-wrap items-center gap-3 text-[12px] text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      有效期至 {new Date(data.album.expiresAt).toLocaleString('zh-CN')}
                    </span>
                    <span>共 {data.media.length} 张候选</span>
                    {data.album.maxPicks > 0 && (
                      <span className="text-postmark">
                        已确认 {pickCount} / {data.album.maxPicks} 张
                      </span>
                    )}
                    {submittedAt && (
                      <span className="inline-flex items-center gap-1 text-accent">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        已于 {new Date(submittedAt).toLocaleString('zh-CN')} 提交
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-2.5">
                  <label className="text-[12px] text-ink-muted">
                    你的称呼（可选）
                    <input
                      type="text"
                      maxLength={60}
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      placeholder="例如：阿远 / 客户称呼"
                      className="mt-1 block w-44 rounded-full border border-hairline bg-paper px-3.5 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={submitting || (pickCount === 0 && maybeCount === 0)}
                    onClick={() => void handleSubmitSelection()}
                    className="pill-cta-primary min-h-[38px] px-5 text-[13px] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{submitting ? '正在提交…' : '提交选片结果'}</span>
                  </button>
                </div>
              </div>

              {/* Filter Tabs */}
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline pt-3.5">
                {(
                  [
                    { key: 'all', label: `全部候选 (${data.media.length})` },
                    { key: 'pick', label: `已入选 (${pickCount})` },
                    { key: 'maybe', label: `待定 (${maybeCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    aria-pressed={filterMode === tab.key}
                    onClick={() => setFilterMode(tab.key)}
                    className={[
                      'min-h-[30px] rounded-full px-3.5 text-[12.5px] transition-colors',
                      filterMode === tab.key
                        ? 'bg-cta-bg font-medium text-cta-text'
                        : 'bg-paper text-ink-muted hover:text-ink',
                    ].join(' ')}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </header>

            {actionError && (
              <p
                role="alert"
                className="mt-4 mb-0 rounded-[14px] border border-postmark/40 bg-surface px-4 py-2.5 text-[13px] text-postmark"
              >
                {actionError}
              </p>
            )}
            {actionNotice && (
              <p
                role="status"
                className="mt-4 mb-0 rounded-[14px] border border-accent/40 bg-surface px-4 py-2.5 text-[13px] text-accent"
              >
                {actionNotice}
              </p>
            )}

            {/* Media Grid */}
            <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {visibleMedia.map((item, idx) => {
                const pick = picksByMediaId.get(item.id);
                const status = pick?.status ?? null;
                const busy = busyMediaId === item.id;
                const exifText = formatExifText(item.exif);

                return (
                  <figure
                    key={item.id}
                    className={[
                      'm-0 rounded-[20px] border bg-paper p-3.5 transition-colors',
                      status === 'pick'
                        ? 'border-accent/60'
                        : status === 'maybe'
                          ? 'border-postmark/50'
                          : 'border-hairline',
                    ].join(' ')}
                  >
                    <div className="tabular-nums-mono mb-2 flex items-center justify-between text-[11.5px] text-ink-muted">
                      <span>#{String(idx + 1).padStart(2, '0')} · {item.name}</span>
                      {status && (
                        <span
                          className={
                            status === 'pick'
                              ? 'font-medium text-accent'
                              : 'font-medium text-postmark'
                          }
                        >
                          {status === 'pick' ? '已入选' : '待定'}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setLightboxMedia(item)}
                      className="block w-full cursor-pointer overflow-hidden rounded-[10px] border-0 bg-surface/60 p-0 text-left"
                    >
                      <img
                        src={item.thumbnail}
                        alt={item.caption || item.name}
                        width={item.width || undefined}
                        height={item.height || undefined}
                        loading="lazy"
                        className="block h-auto w-full rounded-[8px]"
                      />
                    </button>

                    <figcaption className="mt-3 space-y-2.5">
                      {exifText && (
                        <div className="tabular-nums-mono text-[11px] text-ink-muted">
                          {exifText}
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          aria-pressed={status === 'pick'}
                          onClick={() =>
                            void updatePick(item.id, status === 'pick' ? null : 'pick')
                          }
                          className={[
                            'inline-flex flex-1 min-h-[32px] items-center justify-center gap-1 rounded-full border text-[12px] font-medium transition-colors disabled:opacity-50',
                            status === 'pick'
                              ? 'border-accent bg-accent/15 text-accent'
                              : 'border-hairline bg-surface text-ink hover:bg-surface-hover',
                          ].join(' ')}
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{status === 'pick' ? '已入选' : '入选'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          aria-pressed={status === 'maybe'}
                          onClick={() =>
                            void updatePick(item.id, status === 'maybe' ? null : 'maybe')
                          }
                          className={[
                            'inline-flex flex-1 min-h-[32px] items-center justify-center gap-1 rounded-full border text-[12px] font-medium transition-colors disabled:opacity-50',
                            status === 'maybe'
                              ? 'border-postmark bg-postmark/15 text-postmark'
                              : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                          ].join(' ')}
                        >
                          <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{status === 'maybe' ? '已待定' : '待定'}</span>
                        </button>
                      </div>

                      {status && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            maxLength={300}
                            value={noteDrafts[item.id] ?? ''}
                            onChange={(e) =>
                              setNoteDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                            }
                            onBlur={() => void updatePick(item.id, status, noteDrafts[item.id] ?? '')}
                            placeholder="给摄影师留批注（例如：想要黑白精修）"
                            aria-label={`${item.name} 选片批注`}
                            className="min-w-0 flex-1 rounded-[10px] border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                          />
                        </div>
                      )}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Preview Lightbox */}
      {lightboxMedia && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`预览 ${lightboxMedia.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxMedia(null);
          }}
        >
          <div className="relative max-h-[92dvh] max-w-[92vw]">
            <button
              type="button"
              onClick={() => setLightboxMedia(null)}
              aria-label="关闭大图预览"
              className="absolute top-3 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black/80"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <img
              src={lightboxMedia.preview}
              alt={lightboxMedia.caption || lightboxMedia.name}
              className="max-h-[84dvh] max-w-[90vw] rounded-[12px] object-contain"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-white/85">
              <span>{lightboxMedia.name}</span>
              <span className="tabular-nums-mono text-white/70">
                {formatExifText(lightboxMedia.exif)}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default GallerySelectionPage;
