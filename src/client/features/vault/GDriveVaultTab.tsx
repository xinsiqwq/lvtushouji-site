import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  FileText,
  Folder,
  KeyRound,
  Loader2,
} from 'lucide-react';
import type {
  GDriveBrowseItem,
  GDriveBrowseResponse,
  GDriveRedeemResult,
} from '../../../shared/gdrive-types';

type Props = {
  initialCode?: string;
};

type Crumb = { id: string; name: string };

const PASSCODE_RE = /^[A-Za-z0-9]{6}$/;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatCountdown(expiresAt: string, nowMs: number): string {
  const diff = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return '本次票据已到期，请重新提取';
  const totalSeconds = Math.floor(diff / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) return `票据剩余 ${hours} 小时 ${mins} 分`;
  return `票据剩余 ${mins} 分 ${secs} 秒`;
}

function formatLocalDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString('zh-CN');
  }
}

function getSessionRequestId(passcodeValue: string): string {
  const key = `lvtushouji:gdrive-req:${passcodeValue.toLowerCase()}`;
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing) return existing;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(key, created);
    return created;
  } catch {
    return `${Date.now()}`;
  }
}

export default function GDriveVaultTab({ initialCode = '' }: Props) {
  const [code, setCode] = useState(initialCode);
  const [prefilled, setPrefilled] = useState(Boolean(initialCode));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [slip, setSlip] = useState<GDriveRedeemResult | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [listing, setListing] = useState<GDriveBrowseResponse | null>(null);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopyLink = async (id: string, relativePath: string) => {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    try {
      const fullUrl = new URL(relativePath, window.location.origin).toString();
      await navigator.clipboard.writeText(fullUrl);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (initialCode && PASSCODE_RE.test(initialCode)) {
      setCode(initialCode);
      setPrefilled(true);
    }
  }, [initialCode]);

  useEffect(() => {
    if (!slip) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [slip]);

  const loadFolder = useCallback(async (ticketId: string, folderId?: string, nextTrail?: Crumb[]) => {
    setLoadingList(true);
    setError('');
    try {
      const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
      const res = await fetch(`/api/gdrive/tickets/${encodeURIComponent(ticketId)}/list${qs}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => null)) as
        | (GDriveBrowseResponse & { error?: string })
        | null;
      if (!res.ok || !data || !Array.isArray(data.items)) {
        throw new Error(data?.error || '读取云盘共享目录失败');
      }
      setListing(data);
      setSelectedFileIds([]);
      if (nextTrail) {
        setCrumbs(nextTrail);
      } else {
        setCrumbs([{ id: data.folderId, name: data.folderName || '共享目录' }]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取云盘共享目录失败');
    } finally {
      setLoadingList(false);
    }
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = code.trim().replace(/[\s-]+/g, '');
    if (!PASSCODE_RE.test(cleaned)) {
      setError('请输入 6 位字母或数字组成的云盘提取口令');
      return;
    }
    setSubmitting(true);
    setError('');
    setListing(null);
    setCrumbs([]);
    try {
      const res = await fetch('/api/gdrive/redeem', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: cleaned, requestId: getSessionRequestId(cleaned) }),
      });
      const data = (await res.json().catch(() => null)) as
        | (GDriveRedeemResult & { error?: string })
        | null;
      if (!res.ok || !data || !data.ticketId) {
        throw new Error(data?.error || '云盘提取口令无效或已失效');
      }
      setSlip(data);
      setNowMs(Date.now());
      setPrefilled(false);
      if (data.kind === 'folder') {
        void loadFolder(data.ticketId);
      }
    } catch (err) {
      setSlip(null);
      setError(err instanceof Error ? err.message : '云盘提取口令无效或已失效');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnterFolder = (item: GDriveBrowseItem) => {
    if (!slip) return;
    void loadFolder(slip.ticketId, item.id, [...crumbs, { id: item.id, name: item.name }]);
  };

  const handleLoadMore = async () => {
    if (!slip || !listing?.nextPageToken || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        folderId: listing.folderId,
        pageToken: listing.nextPageToken,
      });
      const res = await fetch(
        `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/list?${params.toString()}`,
        { cache: 'no-store', credentials: 'same-origin' },
      );
      const data = (await res.json().catch(() => null)) as
        | (GDriveBrowseResponse & { error?: string })
        | null;
      if (!res.ok || !data || !Array.isArray(data.items)) {
        throw new Error(data?.error || '加载更多文件失败');
      }
      setListing((prev) => (prev ? { ...data, items: [...prev.items, ...data.items] } : data));
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载更多文件失败');
    } finally {
      setLoadingMore(false);
    }
  };

  const downloadableFiles = (listing?.items ?? []).filter((item) => item.kind === 'file');

  const toggleSelectFile = (id: string) => {
    setSelectedFileIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSelectAllFiles = () => {
    if (selectedFileIds.length === downloadableFiles.length) {
      setSelectedFileIds([]);
    } else {
      setSelectedFileIds(downloadableFiles.map((f) => f.id));
    }
  };

  const handleBatchDownload = async () => {
    if (!slip || selectedFileIds.length === 0 || batchDownloading) return;
    setBatchDownloading(true);
    try {
      const picked = downloadableFiles.filter((f) => selectedFileIds.includes(f.id));
      for (let i = 0; i < picked.length; i += 1) {
        const item = picked[i]!;
        const fmt = item.isGoogleWorkspaceDoc ? item.exportFormats[0] : null;
        const href = fmt
          ? `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}&export=${encodeURIComponent(fmt)}`
          : `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}`;
        const a = document.createElement('a');
        a.href = href;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        if (i < picked.length - 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 450));
        }
      }
    } finally {
      setBatchDownloading(false);
    }
  };

  const ticketExpired = slip ? Date.parse(slip.ticketExpiresAt) <= nowMs : false;

  return (
    <div className="mx-auto max-w-[680px]">
      <form
        onSubmit={handleSubmit}
        className="mt-7 flex items-center gap-2 rounded-full border border-hairline-strong bg-surface/90 p-1.5 pl-5 shadow-lg backdrop-blur-md transition-colors focus-within:border-accent"
      >
        <Cloud className="h-4.5 w-4.5 shrink-0 text-accent" aria-hidden="true" />
        <input
          type="text"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            if (prefilled) setPrefilled(false);
          }}
          maxLength={24}
          autoComplete="off"
          spellCheck={false}
          aria-label="谷歌云盘 6 位提取口令"
          placeholder="输入 6 位谷歌云盘提取口令（大陆直连流式下载）"
          className="tabular-nums-mono min-w-0 flex-1 bg-transparent py-2 text-[14.5px] tracking-[0.08em] text-ink outline-none placeholder:tracking-normal placeholder:text-ink-muted"
        />
        <button
          type="submit"
          disabled={submitting}
          className="pill-cta-primary min-h-[42px] shrink-0 px-5 text-[13.5px] disabled:opacity-55"
        >
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <KeyRound className="h-4 w-4" aria-hidden="true" />
          )}
          <span>{submitting ? '验证中…' : '验证提取'}</span>
        </button>
      </form>

      {prefilled && !slip && (
        <p className="mt-2.5 text-center text-[12px] text-ink-muted">
          已从分享链接自动填入提取口令，点击「验证提取」开始获取下载票据（刷新页面不会重复扣次）。
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-4 rounded-[14px] border border-postmark/35 bg-surface/90 px-4 py-2.5 text-center text-[13px] text-postmark"
        >
          {error}
        </p>
      )}

      {slip && (
        <section
          aria-label="谷歌云盘提取凭条"
          className="panel-fade-in mt-6 rounded-[22px] border border-hairline bg-surface/92 p-5 shadow-md backdrop-blur-md sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {slip.kind === 'folder' ? (
                  <Folder className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
                ) : (
                  <FileText className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
                )}
                <h2 className="m-0 truncate text-[18px] font-medium text-ink">{slip.name}</h2>
                {slip.isBundle && (
                  <span className="shrink-0 rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent">
                    精选合集 · {slip.itemCount ?? 0} 项
                  </span>
                )}
              </div>
              {slip.note && (
                <p className="mt-1.5 mb-0 text-[13px] text-ink-muted">站主备注：{slip.note}</p>
              )}
            </div>
            <span className="tabular-nums-mono rounded-full bg-paper px-3 py-1 text-[12px] text-ink">
              剩余提取次数 {slip.remainingDownloads}
            </span>
          </div>

          <div className="tabular-nums-mono mt-4 grid grid-cols-1 gap-2 rounded-[14px] bg-paper px-4 py-3 text-[12px] text-ink-muted sm:grid-cols-2">
            <div>
              <span className="text-ink">当前票据：</span>
              <span className={ticketExpired ? 'text-postmark' : 'text-accent'}>
                {formatCountdown(slip.ticketExpiresAt, nowMs)}
              </span>
            </div>
            <div>
              <span className="text-ink">分享总有效期：</span>
              <span>{formatLocalDateTime(slip.shareExpiresAt)}</span>
            </div>
            {slip.kind === 'file' && slip.sizeBytes > 0 && (
              <div>
                <span className="text-ink">文件大小：</span>
                <span>{formatBytes(slip.sizeBytes)}</span>
              </div>
            )}
            <div>
              <span className="text-ink">传输方式：</span>
              <span>本站边缘流式直传（支持断点续传）</span>
            </div>
          </div>

          {slip.kind === 'file' && slip.downloadUrl && (
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {slip.isGoogleWorkspaceDoc ? (
                slip.exportFormats.map((fmt, idx) => (
                  <a
                    key={fmt}
                    href={`${slip.downloadUrl}?export=${encodeURIComponent(fmt)}`}
                    className={idx === 0 ? 'pill-cta-primary' : 'pill-cta-secondary'}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>导出为 {fmt.toUpperCase()} 下载</span>
                  </a>
                ))
              ) : (
                <>
                  <a href={slip.downloadUrl} download={slip.name} className="pill-cta-primary">
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>直接下载原件</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleCopyLink('single', slip.downloadUrl!)}
                    className="pill-cta-secondary"
                  >
                    {copiedId === 'single' ? (
                      <Check className="h-4 w-4 text-accent" aria-hidden="true" />
                    ) : (
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{copiedId === 'single' ? '已复制直链' : '复制下载直链'}</span>
                  </button>
                </>
              )}
            </div>
          )}

          {slip.kind === 'folder' && (
            <div className="mt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <nav aria-label="共享目录面包屑" className="flex flex-wrap items-center gap-1 text-[12.5px]">
                  {crumbs.map((c, idx) => (
                    <span key={c.id} className="inline-flex items-center gap-1">
                      {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />}
                      <button
                        type="button"
                        onClick={() => void loadFolder(slip.ticketId, c.id, crumbs.slice(0, idx + 1))}
                        className={`rounded-md px-1.5 py-0.5 hover:bg-surface-hover ${
                          idx === crumbs.length - 1 ? 'font-medium text-ink' : 'text-ink-muted'
                        }`}
                      >
                        {c.name}
                      </button>
                    </span>
                  ))}
                </nav>

                {downloadableFiles.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleSelectAllFiles}
                      className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[11.5px] text-ink hover:bg-surface-hover"
                    >
                      {selectedFileIds.length === downloadableFiles.length
                        ? '取消全选'
                        : `全选文件 (${downloadableFiles.length})`}
                    </button>
                    {selectedFileIds.length > 0 && (
                      <button
                        type="button"
                        disabled={batchDownloading}
                        onClick={() => void handleBatchDownload()}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3.5 text-[11.5px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {batchDownloading
                            ? '正在触发下载…'
                            : `批量下载已选 (${selectedFileIds.length})`}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {loadingList ? (
                <div className="flex items-center justify-center gap-2 py-8 text-[13px] text-ink-muted">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>正在列出目录文件…</span>
                </div>
              ) : listing && listing.items.length === 0 ? (
                <p className="py-6 text-center text-[13px] text-ink-muted">当前目录暂无可下载文件。</p>
              ) : (
                <ul className="mt-3 divide-y divide-hairline rounded-[14px] border border-hairline bg-paper">
                  {(listing?.items ?? []).map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {item.kind === 'file' && downloadableFiles.length > 1 && (
                          <input
                            type="checkbox"
                            checked={selectedFileIds.includes(item.id)}
                            onChange={() => toggleSelectFile(item.id)}
                            aria-label={`勾选下载 ${item.name}`}
                            className="h-4 w-4 shrink-0 cursor-pointer accent-accent"
                          />
                        )}
                        {item.kind === 'folder' ? (
                          <Folder className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                        ) : (
                          <FileText className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          {item.kind === 'folder' ? (
                            <button
                              type="button"
                              onClick={() => handleEnterFolder(item)}
                              className="truncate text-left text-[13.5px] font-medium text-ink hover:text-accent hover:underline"
                            >
                              {item.name}
                            </button>
                          ) : (
                            <div className="truncate text-[13.5px] text-ink">{item.name}</div>
                          )}
                          <div className="tabular-nums-mono text-[11px] text-ink-muted">
                            {item.kind === 'folder'
                              ? '子目录'
                              : item.isGoogleWorkspaceDoc
                                ? `Google 文档 (${item.exportFormats.join('/').toUpperCase()})`
                                : formatBytes(item.sizeBytes)}
                          </div>
                        </div>
                      </div>

                      {item.kind === 'file' && (
                        <div className="flex shrink-0 flex-wrap gap-1.5">
                          {item.isGoogleWorkspaceDoc ? (
                            item.exportFormats.map((fmt) => (
                              <a
                                key={fmt}
                                href={`/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}&export=${encodeURIComponent(fmt)}`}
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:border-accent hover:text-accent"
                              >
                                <Download className="h-3 w-3" aria-hidden="true" />
                                <span>{fmt.toUpperCase()}</span>
                              </a>
                            ))
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyLink(
                                    item.id,
                                    `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}`,
                                  )
                                }
                                title="复制直链（可粘贴到 Safari / VLC / 下载器断点续传）"
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted hover:border-accent hover:text-ink"
                              >
                                {copiedId === item.id ? (
                                  <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{copiedId === item.id ? '已复制' : '直链'}</span>
                              </button>
                              <a
                                href={`/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}`}
                                download={item.name}
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:border-accent hover:text-accent"
                              >
                                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>下载</span>
                              </a>
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {listing?.nextPageToken && (
                <div className="mt-3 text-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                  >
                    {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>加载更多</span>
                  </button>
                </div>
              )}

              <p className="mt-3 mb-0 text-[11.5px] leading-relaxed text-ink-muted">
                苹果 iPhone / iPad 提示：建议在 Safari 中打开下载（微信或 QQ 内置浏览器可能拦截大文件保存）；大视频请等待 100% 下载完成后再打开播放，若遇到网络抖动可点击「直链」复制到支持断点续传的下载器或播放器（如 VLC / Infuse）。
              </p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
