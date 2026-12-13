import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Ban,
  Check,
  Copy,
  Download,
  ExternalLink,
  Images,
  Loader2,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { Library, Media } from '../../../shared/types';
import type { SelectionAlbumSummary } from '../../../shared/v70-contracts';
import { apiFetch, apiJson } from '../../lib/api';

export interface SelectionAdminPanelProps {
  media?: Media[];
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
}

type ExportPreviewData = {
  albumId: string;
  albumTitle: string;
  summary: {
    guestCount: number;
    totalPicks: number;
    totalMaybe: number;
    uniquePickedFiles: number;
  };
  pickedFilenames?: string[];
};

function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getAlbumStatus(album: SelectionAlbumSummary): {
  label: string;
  active: boolean;
} {
  if (album.revokedAt) return { label: '已撤销', active: false };
  const expMs = Date.parse(album.expiresAt);
  if (Number.isFinite(expMs) && expMs <= Date.now()) {
    return { label: '已过期', active: false };
  }
  return { label: '选片中', active: true };
}

export function SelectionAdminPanel({
  media: propMedia,
  onStatus,
  onError,
}: SelectionAdminPanelProps) {
  const [albums, setAlbums] = useState<SelectionAlbumSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [fallbackMedia, setFallbackMedia] = useState<Media[]>([]);

  // Create form state
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [maxPicks, setMaxPicks] = useState(30);
  const [expiresInDays, setExpiresInDays] = useState(14);
  const [mediaQuery, setMediaQuery] = useState('');
  const [selectedMediaIds, setSelectedMediaIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // Local session map of newly issued plaintext share URLs (/selection/<token>)
  const [createdShareUrls, setCreatedShareUrls] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [exportPreview, setExportPreview] = useState<ExportPreviewData | null>(null);
  const [localStatus, setLocalStatus] = useState('');
  const [localError, setLocalError] = useState('');

  const reportStatus = useCallback(
    (msg: string) => {
      setLocalError('');
      setLocalStatus(msg);
      onStatus?.(msg);
    },
    [onStatus],
  );

  const reportError = useCallback(
    (msg: string) => {
      setLocalStatus('');
      setLocalError(msg);
      onError?.(msg);
    },
    [onError],
  );

  const loadAlbums = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<{ albums?: SelectionAlbumSummary[] }>('/api/selection/albums', {
        cache: 'no-store',
      });
      setAlbums(Array.isArray(res.albums) ? res.albums : []);
    } catch (err) {
      reportError(err instanceof Error ? err.message : '加载选片相册列表失败');
    } finally {
      setLoading(false);
    }
  }, [reportError]);

  useEffect(() => {
    void loadAlbums();
  }, [loadAlbums]);

  useEffect(() => {
    if (propMedia && propMedia.length > 0) return;
    let cancelled = false;
    void apiJson<Library>('/api/library', { cache: 'no-store' })
      .then((lib) => {
        if (!cancelled && Array.isArray(lib?.media)) {
          setFallbackMedia(lib.media);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [propMedia]);

  const availableMedia = useMemo(() => {
    const source = propMedia && propMedia.length > 0 ? propMedia : fallbackMedia;
    return source.filter((item) => item.kind === 'image');
  }, [fallbackMedia, propMedia]);

  const filteredMedia = useMemo(() => {
    const q = mediaQuery.trim().toLowerCase();
    if (!q) return availableMedia;
    return availableMedia.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.caption && m.caption.toLowerCase().includes(q)) ||
        m.id.toLowerCase().includes(q),
    );
  }, [availableMedia, mediaQuery]);

  const toggleMedia = (mediaId: string) => {
    setSelectedMediaIds((prev) =>
      prev.includes(mediaId) ? prev.filter((id) => id !== mediaId) : [...prev, mediaId],
    );
  };

  const handleCreateAlbum = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      reportError('请填写选片相册标题。');
      return;
    }
    if (selectedMediaIds.length === 0) {
      reportError('请至少选择 1 张照片加入选片相册。');
      return;
    }

    setCreating(true);
    try {
      const res = await apiJson<{
        album: SelectionAlbumSummary;
        token: string;
        sharePath: string;
      }>('/api/selection/albums', {
        method: 'POST',
        json: {
          title: cleanTitle,
          note: note.trim(),
          mediaIds: selectedMediaIds.slice(0, 300),
          maxPicks: Math.max(0, Math.min(300, Math.trunc(Number(maxPicks) || 0))),
          expiresInDays: Math.max(1, Math.min(365, Math.round(Number(expiresInDays) || 14))),
        },
      });
      const fullUrl =
        typeof window !== 'undefined'
          ? `${window.location.origin}${res.sharePath}`
          : res.sharePath;
      setAlbums((prev) => [res.album, ...prev]);
      setCreatedShareUrls((prev) => ({ ...prev, [res.album.id]: fullUrl }));
      setTitle('');
      setNote('');
      setSelectedMediaIds([]);
      reportStatus(`已创建选片相册「${res.album.title}」，请复制访客链接发送给客户（链接令牌仅本次展示）。`);
    } catch (err) {
      reportError(err instanceof Error ? err.message : '创建选片相册失败');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyUrl = async (albumId: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(albumId);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === albumId ? null : prev));
      }, 2000);
      reportStatus('已复制来宾选片链接。');
    } catch {
      reportError('无法写入剪贴板，请手动复制选片链接。');
    }
  };

  const handleRevoke = async (album: SelectionAlbumSummary) => {
    if (revokingId) return;
    setRevokingId(album.id);
    try {
      const res = await apiJson<{ ok: boolean; album: SelectionAlbumSummary }>(
        `/api/selection/albums/${encodeURIComponent(album.id)}/revoke`,
        { method: 'POST' },
      );
      setAlbums((prev) => prev.map((item) => (item.id === album.id ? res.album : item)));
      reportStatus(`已撤销选片相册「${album.title}」，外部来宾链接与预览授权已即时失效。`);
    } catch (err) {
      reportError(err instanceof Error ? err.message : '撤销选片相册失败');
    } finally {
      setRevokingId(null);
    }
  };

  const handleExport = async (album: SelectionAlbumSummary, format: 'json' | 'csv' | 'txt') => {
    const key = `${album.id}:${format}`;
    if (exportingKey) return;
    setExportingKey(key);
    try {
      const url = `/api/selection/albums/${encodeURIComponent(album.id)}/export?format=${format}`;
      const res = await apiFetch(url, { cache: 'no-store' });
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errPayload?.error || `导出失败 (${res.status})`);
      }

      if (format === 'json') {
        const data = (await res.json()) as {
          summary?: ExportPreviewData['summary'];
          pickedFilenames?: string[];
        };
        setExportPreview({
          albumId: album.id,
          albumTitle: album.title,
          summary: data.summary ?? {
            guestCount: album.guestCount ?? 0,
            totalPicks: album.pickCount ?? 0,
            totalMaybe: 0,
            uniquePickedFiles: data.pickedFilenames?.length ?? 0,
          },
          pickedFilenames: Array.isArray(data.pickedFilenames) ? data.pickedFilenames : [],
        });
        const blob = new Blob([JSON.stringify(data, null, 2)], {
          type: 'application/json;charset=utf-8',
        });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = `selection-${album.id}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      } else {
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = `selection-${album.id}.${format}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      }
      reportStatus(`已导出「${album.title}」的 ${format.toUpperCase()} 选片清单。`);
    } catch (err) {
      reportError(err instanceof Error ? err.message : '导出选片清单失败');
    } finally {
      setExportingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {!onStatus && localStatus && (
        <p role="status" className="m-0 rounded-[14px] bg-surface px-4 py-2.5 text-[13px] text-ink">
          {localStatus}
        </p>
      )}
      {!onError && localError && (
        <p role="alert" className="m-0 rounded-[14px] bg-surface px-4 py-2.5 text-[13px] text-postmark">
          {localError}
        </p>
      )}

      {/* 1. Create Selection Album */}
      <section aria-label="创建限定选片相册" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
          <Images className="h-5 w-5 text-accent" aria-hidden="true" />
          <span>新建限定选片相册</span>
        </h2>
        <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
          勾选指定照片生成独立来宾选片链接（/selection/&lt;token&gt;）。来宾仅可浏览脱敏预览图、无法获取原图或精确 GPS，多来宾会话互不串台。
        </p>

        <form onSubmit={(e) => void handleCreateAlbum(e)} className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-[12px] text-ink-muted sm:col-span-2">
              <span className="font-medium text-ink">选片相册标题（必填）</span>
              <input
                type="text"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：2026 秋季高原人像初选"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink focus:border-accent focus:outline-none"
              />
            </label>
            <label className="block text-[12px] text-ink-muted">
              <span>最多可选张数（0 不限）</span>
              <input
                type="number"
                min={0}
                max={300}
                value={maxPicks}
                onChange={(e) => setMaxPicks(Number(e.target.value))}
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink"
              />
            </label>
            <label className="block text-[12px] text-ink-muted">
              <span>有效天数（1–365）</span>
              <input
                type="number"
                min={1}
                max={365}
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(Number(e.target.value))}
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink"
              />
            </label>
          </div>

          <label className="block text-[12px] text-ink-muted">
            <span className="font-medium text-ink">给来宾的选片说明（可选）</span>
            <input
              type="text"
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：请勾选希望精修的照片，可在每张下留言备注裁切需求"
              className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13px] text-ink focus:border-accent focus:outline-none"
            />
          </label>

          {/* Media Picker */}
          <div className="rounded-[16px] border border-hairline bg-paper p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative min-w-[180px] flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={mediaQuery}
                  onChange={(e) => setMediaQuery(e.target.value)}
                  placeholder="按文件名或说明筛选影像…"
                  className="min-h-[34px] w-full rounded-full border border-hairline bg-page pr-3 pl-8 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="tabular-nums-mono text-ink-muted">
                  已选 <strong className="text-ink">{selectedMediaIds.length}</strong> /{' '}
                  {availableMedia.length} 张
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedMediaIds(filteredMedia.slice(0, 300).map((m) => m.id))
                  }
                  className="rounded-full border border-hairline bg-surface px-2.5 py-1 text-ink hover:bg-surface-hover"
                >
                  全选当前筛选
                </button>
                {selectedMediaIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedMediaIds([])}
                    className="rounded-full border border-hairline bg-surface px-2.5 py-1 text-ink-muted hover:text-ink"
                  >
                    清空选择
                  </button>
                )}
              </div>
            </div>

            {filteredMedia.length === 0 ? (
              <p className="mt-3 mb-0 text-[12.5px] text-ink-muted">
                暂无可选图片，请先在「旅图整理」上传图片影像。
              </p>
            ) : (
              <div className="mt-3 grid max-h-[260px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-4 lg:grid-cols-6">
                {filteredMedia.slice(0, 120).map((item) => {
                  const selected = selectedMediaIds.includes(item.id);
                  const thumb =
                    item.thumbnail || `/api/files/${encodeURIComponent(item.id)}?variant=thumbnail`;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleMedia(item.id)}
                      className={[
                        'group relative overflow-hidden rounded-[10px] border text-left transition-all',
                        selected
                          ? 'border-accent ring-2 ring-accent/40'
                          : 'border-hairline hover:border-hairline-strong',
                      ].join(' ')}
                    >
                      <img
                        src={thumb}
                        alt={item.caption || item.name}
                        loading="lazy"
                        className="h-20 w-full object-cover"
                      />
                      <div className="truncate bg-surface px-2 py-1 text-[11px] text-ink">
                        {item.name}
                      </div>
                      {selected && (
                        <span
                          aria-hidden="true"
                          className="absolute top-1.5 right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent text-white"
                        >
                          <Check className="h-3 w-3" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating || selectedMediaIds.length === 0}
              className="pill-cta-primary disabled:opacity-50"
            >
              {creating ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{creating ? '正在生成…' : '创建选片相册并生成链接'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* 2. Export Summary Preview (when JSON exported) */}
      {exportPreview && (
        <section
          aria-label="选片导出摘要"
          className="rounded-[20px] border border-accent/35 bg-surface p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="m-0 text-[15.5px] font-medium text-ink">
                导出摘要 · {exportPreview.albumTitle}
              </h3>
              <p className="tabular-nums-mono mt-1 mb-0 text-[12px] text-ink-muted">
                参与来宾 {exportPreview.summary.guestCount} 人 · 确认入选{' '}
                {exportPreview.summary.totalPicks} 次 · 待定 {exportPreview.summary.totalMaybe} 次 ·
                去重入选文件 {exportPreview.summary.uniquePickedFiles} 张
              </p>
            </div>
            <button
              type="button"
              onClick={() => setExportPreview(null)}
              className="rounded-full border border-hairline bg-paper px-3 py-1 text-[12px] text-ink-muted hover:text-ink"
            >
              收起摘要
            </button>
          </div>
          {exportPreview.pickedFilenames && exportPreview.pickedFilenames.length > 0 && (
            <div className="mt-3 max-h-[160px] overflow-y-auto rounded-[12px] border border-hairline bg-paper p-3">
              <div className="tabular-nums-mono flex flex-wrap gap-1.5 text-[12px] text-ink">
                {exportPreview.pickedFilenames.map((name) => (
                  <span
                    key={name}
                    className="rounded border border-hairline bg-surface px-2 py-0.5"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 3. Selection Albums List */}
      <section aria-label="选片相册列表" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="m-0 text-[18px] font-medium text-ink">
              选片相册管理 ({albums.length})
            </h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              支持导出 JSON / CSV / TXT 入选文件名清单（可直接用于 Lightroom / Capture One 筛选），或随时撤销外部访问。
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAlbums()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>刷新列表</span>
          </button>
        </div>

        {loading && albums.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载选片相册……</p>
        ) : albums.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">尚未创建任何选片相册。</p>
        ) : (
          <div className="mt-4 space-y-3">
            {albums.map((album) => {
              const status = getAlbumStatus(album);
              const shareUrl = createdShareUrls[album.id];
              return (
                <article
                  key={album.id}
                  className="rounded-[16px] border border-hairline bg-paper p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="m-0 text-[15px] font-medium text-ink">{album.title}</h3>
                        <span
                          className={[
                            'rounded-full px-2 py-0.5 text-[11px] font-medium',
                            status.active
                              ? 'bg-accent/15 text-accent'
                              : 'bg-surface text-ink-muted',
                          ].join(' ')}
                        >
                          {status.label}
                        </span>
                      </div>
                      {album.note && (
                        <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">{album.note}</p>
                      )}
                      <div className="tabular-nums-mono mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
                        <span>照片 {album.mediaIds.length} 张</span>
                        <span>
                          上限 {album.maxPicks > 0 ? `${album.maxPicks} 张` : '不限'}
                        </span>
                        <span>来宾 {album.guestCount ?? 0} 人</span>
                        <span>已标记 {album.pickCount ?? 0} 条</span>
                        <span>有效期至 {formatLocalDateTime(album.expiresAt)}</span>
                      </div>

                      {shareUrl && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[10px] border border-accent/35 bg-surface px-3 py-2">
                          <code className="tabular-nums-mono min-w-0 flex-1 truncate text-[12px] text-ink">
                            {shareUrl}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopyUrl(album.id, shareUrl)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-cta-bg px-3 py-1 text-[11.5px] font-medium text-cta-text"
                          >
                            {copiedId === album.id ? (
                              <>
                                <Check className="h-3 w-3" aria-hidden="true" />
                                <span>已复制</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" aria-hidden="true" />
                                <span>复制来宾链接</span>
                              </>
                            )}
                          </button>
                          <a
                            href={shareUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink no-underline hover:bg-surface-hover"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            <span>打开</span>
                          </a>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['json', 'csv', 'txt'] as const).map((fmt) => {
                        const busy = exportingKey === `${album.id}:${fmt}`;
                        return (
                          <button
                            key={fmt}
                            type="button"
                            disabled={exportingKey !== null}
                            onClick={() => void handleExport(album, fmt)}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                            <span>{busy ? '导出中…' : fmt.toUpperCase()}</span>
                          </button>
                        );
                      })}
                      {status.active && (
                        <button
                          type="button"
                          disabled={revokingId === album.id}
                          onClick={() => void handleRevoke(album)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                        >
                          <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{revokingId === album.id ? '撤销中…' : '撤销链接'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export default SelectionAdminPanel;
