import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Eye,
  FileText,
  Folder,
  KeyRound,
  Loader2,
  Play,
  X,
  Zap,
} from 'lucide-react';
import type {
  GDriveBrowseItem,
  GDriveBrowseResponse,
  GDriveRedeemResult,
} from '../../../shared/gdrive-types';
import { detectInAppBrowser } from '../../../shared/in-app-browser';
import {
  MULTI_RANGE_MIN_FILE_BYTES,
  startMultiRangeDiskDownload,
  supportsMultiRangeDiskDownload,
  type MultiRangeProgress,
} from '../../lib/multi-range-download';
import { InAppBrowserGate } from './InAppBrowserGate';

type Props = {
  initialCode?: string;
};

type Crumb = { id: string; name: string };
type PreviewKind = 'video' | 'audio' | 'image' | 'doc';
type PreviewMediaState = {
  id: string;
  name: string;
  sizeBytes: number;
  kind: PreviewKind;
  downloadUrl: string;
  previewImageUrl: string | null;
  inlineUrl: string;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  durationMs?: number | null;
};
type DownloadGuideState = {
  id: string;
  name: string;
  sizeBytes: number;
  downloadUrl: string;
  previewKind: PreviewKind | null;
  inlineUrl: string | null;
};

const PASSCODE_RE = /^[A-Za-z0-9]{6}$/;

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogg']);
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.aac', '.wav', '.flac']);
const RASTER_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);
const RASTER_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']);

function detectPreviewKind(
  mimeType: string,
  filename: string,
  isGoogleWorkspaceDoc: boolean,
  hasThumbnail?: boolean,
): PreviewKind | null {
  if (isGoogleWorkspaceDoc) return hasThumbnail ? 'doc' : null;
  const mime = (mimeType || '').split(';')[0]!.trim().toLowerCase();
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 && dot < filename.length - 1 ? filename.slice(dot).toLowerCase() : '';
  if (
    mime === 'video/mp4' ||
    mime === 'video/quicktime' ||
    mime === 'video/webm' ||
    mime === 'video/ogg' ||
    VIDEO_EXTS.has(ext)
  ) {
    return 'video';
  }
  if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) {
    return 'audio';
  }
  if (RASTER_IMAGE_MIMES.has(mime) || RASTER_IMAGE_EXTS.has(ext)) {
    return 'image';
  }
  if (mime === 'application/pdf' || ext === '.pdf' || hasThumbnail) {
    return 'doc';
  }
  return null;
}

function formatDurationMs(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function buildPreviewImageUrl(ticketId: string, fileId?: string, size = 1080): string {
  const params = new URLSearchParams({ size: String(size) });
  if (fileId) params.set('fileId', fileId);
  return `/api/gdrive/tickets/${encodeURIComponent(ticketId)}/preview?${params.toString()}`;
}

function buildInlineMediaUrl(downloadUrl: string): string {
  return downloadUrl.includes('?') ? `${downloadUrl}&inline=1` : `${downloadUrl}?inline=1`;
}

function attachDialogLightDismissFallback(dialog: HTMLDialogElement): () => void {
  if (typeof HTMLDialogElement === 'undefined' || 'closedBy' in HTMLDialogElement.prototype) {
    return () => {};
  }
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  const onPointerDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      dialog.close();
    }
    pressedOutside = false;
  };
  dialog.addEventListener('pointerdown', onPointerDown);
  dialog.addEventListener('pointerup', onPointerUp);
  return () => {
    dialog.removeEventListener('pointerdown', onPointerDown);
    dialog.removeEventListener('pointerup', onPointerUp);
  };
}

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

function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackExecCopy(text));
  }
  return Promise.resolve(fallbackExecCopy(text));
}

function fallbackExecCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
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
  const [copiedPageUrl, setCopiedPageUrl] = useState(false);
  const [previewMedia, setPreviewMedia] = useState<PreviewMediaState | null>(null);
  const [mediaStatus, setMediaStatus] = useState<'loading' | 'buffering' | 'ready' | 'error'>(
    'loading',
  );
  const [downloadGuide, setDownloadGuide] = useState<DownloadGuideState | null>(null);
  const [turboTask, setTurboTask] = useState<{
    id: string;
    name: string;
    progress: MultiRangeProgress | null;
  } | null>(null);
  const [turboNotice, setTurboNotice] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);

  const mediaDialogRef = useRef<HTMLDialogElement | null>(null);
  const guideDialogRef = useRef<HTMLDialogElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const turboAbortRef = useRef<AbortController | null>(null);
  const mediaTitleId = useId();
  const guideTitleId = useId();

  const canMultiRange = supportsMultiRangeDiskDownload();

  const inAppInfo = detectInAppBrowser(
    typeof navigator !== 'undefined' ? navigator.userAgent : '',
    typeof navigator !== 'undefined'
      ? { platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints }
      : undefined,
  );
  const isIosDevice = inAppInfo.isIos;
  const isInAppDownloadBlocked = inAppInfo.blocked;
  const inAppName = inAppInfo.appName || '内置浏览器';
  const externalBrowserName = inAppInfo.recommendedBrowser;

  const stopActivePlayback = useCallback(() => {
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute('src');
      a.load();
    }
  }, []);

  useEffect(() => {
    const dialog = mediaDialogRef.current;
    if (!dialog) return;
    if (previewMedia) {
      setMediaStatus('loading');
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      stopActivePlayback();
      dialog.close();
    }
  }, [previewMedia, stopActivePlayback]);

  useEffect(() => {
    const dialog = guideDialogRef.current;
    if (!dialog) return;
    if (downloadGuide) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [downloadGuide]);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    if (mediaDialogRef.current) {
      cleanups.push(attachDialogLightDismissFallback(mediaDialogRef.current));
    }
    if (guideDialogRef.current) {
      cleanups.push(attachDialogLightDismissFallback(guideDialogRef.current));
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, []);

  useEffect(() => {
    return () => {
      turboAbortRef.current?.abort();
      turboAbortRef.current = null;
    };
  }, []);

  const handleCancelTurboDownload = () => {
    turboAbortRef.current?.abort();
  };

  const handleStartTurboDownload = async (id: string, name: string, downloadUrl: string) => {
    if (turboTask) return;
    setTurboNotice(null);
    const controller = new AbortController();
    turboAbortRef.current = controller;
    setTurboTask({ id, name, progress: null });
    try {
      const result = await startMultiRangeDiskDownload({
        url: downloadUrl,
        filename: name,
        signal: controller.signal,
        onProgress: (progress) => {
          setTurboTask((prev) => (prev && prev.id === id ? { ...prev, progress } : prev));
        },
      });
      if (result.status === 'completed') {
        const avgSec = Math.max(0.2, result.elapsedMs / 1000);
        const avgSpeed = formatBytes(Math.round(result.totalBytes / avgSec));
        setTurboNotice({
          tone: 'ok',
          text: `已极速保存至本地：${name}（平均 ${avgSpeed}/s）`,
        });
      }
    } catch (err) {
      setTurboNotice({
        tone: 'err',
        text:
          err instanceof Error
            ? `${err.message}（可改点普通「下载」或复制直链）`
            : '多线程极速下载失败，请改用普通「下载」按钮',
      });
    } finally {
      if (turboAbortRef.current === controller) {
        turboAbortRef.current = null;
      }
      setTurboTask(null);
    }
  };

  const openInlinePreview = (
    id: string,
    name: string,
    sizeBytes: number,
    kind: PreviewKind,
    downloadUrl: string,
    opts?: {
      previewImageUrl?: string | null;
      mediaWidth?: number | null;
      mediaHeight?: number | null;
      durationMs?: number | null;
    },
  ) => {
    if (guideDialogRef.current?.open) {
      guideDialogRef.current.close();
    }
    setDownloadGuide(null);
    setPreviewMedia({
      id,
      name,
      sizeBytes,
      kind,
      downloadUrl,
      previewImageUrl: opts?.previewImageUrl ?? null,
      inlineUrl: buildInlineMediaUrl(downloadUrl),
      mediaWidth: opts?.mediaWidth ?? null,
      mediaHeight: opts?.mediaHeight ?? null,
      durationMs: opts?.durationMs ?? null,
    });
  };

  const handleGuardedDownloadClick = (
    event: MouseEvent<HTMLAnchorElement>,
    payload: DownloadGuideState,
  ) => {
    if (!isInAppDownloadBlocked) return;
    event.preventDefault();
    if (mediaDialogRef.current?.open) {
      stopActivePlayback();
      mediaDialogRef.current.close();
    }
    setPreviewMedia(null);
    setDownloadGuide(payload);
  };

  const handleCopyPageForSafari = async () => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'gdrive');
    const cleaned = code.trim().replace(/[\s-]+/g, '');
    if (PASSCODE_RE.test(cleaned)) {
      url.searchParams.set('g', cleaned);
    }
    const ok = await copyTextWithFallback(url.toString());
    if (ok) {
      setCopiedPageUrl(true);
      window.setTimeout(() => setCopiedPageUrl(false), 2500);
    }
  };

  const handleCopyLink = async (id: string, relativePath: string) => {
    if (typeof window === 'undefined') return;
    const fullUrl = new URL(relativePath, window.location.origin).toString();
    const ok = await copyTextWithFallback(fullUrl);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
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

  if (inAppInfo.blocked) {
    return <InAppBrowserGate info={inAppInfo} passcode={code || initialCode} mode="gdrive" />;
  }

  return (
    <div className="mx-auto max-w-[680px]">
      {isInAppDownloadBlocked && (
        <div
          role="note"
          className="mt-5 rounded-[18px] border border-postmark/45 bg-surface/95 p-4 text-[13px] shadow-md"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-postmark" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="font-medium text-ink">
                当前为 {inAppName}：视频可直接「在线播放」，保存原件请切 {externalBrowserName}
              </div>
              <p className="m-0 leading-relaxed text-ink-muted">
                列表中的视频/音频/图片可直接点 <strong className="text-ink">「在线播放」</strong> 在当前页观看。如需把原件下载保存到手机，请点右上角{' '}
                <strong className="text-ink">···</strong> → 选择{' '}
                <strong className="text-ink">在 {externalBrowserName} 中打开</strong>，或一键复制链接前往粘贴。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyPageForSafari()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text hover:opacity-90"
                >
                  {copiedPageUrl ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copiedPageUrl
                      ? `已复制提取链接，请打开 ${externalBrowserName} 粘贴`
                      : `复制本页链接（去 ${externalBrowserName} 打开）`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDownloadGuide({
                      id: 'page',
                      name: slip?.name || '当前分享页面',
                      sizeBytes: slip?.sizeBytes || 0,
                      downloadUrl: '',
                      previewKind: null,
                      inlineUrl: null,
                    })
                  }
                  className="inline-flex min-h-[36px] items-center rounded-full border border-hairline bg-paper px-3.5 text-[12px] text-ink hover:border-accent"
                >
                  切浏览器图示指引
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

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

          {turboTask && (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-[14px] border border-accent/35 bg-paper px-4 py-3 text-[12.5px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-ink">
                  <Zap className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="truncate">6 线程并发极速下载：{turboTask.name}</span>
                </div>
                <button
                  type="button"
                  onClick={handleCancelTurboDownload}
                  className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-muted hover:text-ink"
                >
                  取消
                </button>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-150"
                  style={{ width: `${Math.max(2, turboTask.progress?.percent ?? 2)}%` }}
                />
              </div>
              <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-muted">
                <span>
                  {turboTask.progress
                    ? `${turboTask.progress.percent.toFixed(1)}% · ${formatBytes(turboTask.progress.downloadedBytes)} / ${formatBytes(turboTask.progress.totalBytes)}`
                    : '请在保存弹窗中选择保存位置并探测分片…'}
                </span>
                <span>
                  {turboTask.progress && turboTask.progress.speedBytesPerSec > 0
                    ? `${formatBytes(Math.round(turboTask.progress.speedBytesPerSec))}/s${
                        turboTask.progress.etaSeconds !== null
                          ? ` · 约剩余 ${turboTask.progress.etaSeconds} 秒`
                          : ''
                      }`
                    : '正在建立并发通道…'}
                </span>
              </div>
            </div>
          )}

          {turboNotice && !turboTask && (
            <div
              role="status"
              className={`mt-4 flex items-center justify-between gap-2 rounded-[14px] border px-3.5 py-2.5 text-[12.5px] ${
                turboNotice.tone === 'ok'
                  ? 'border-accent/35 bg-accent/10 text-accent'
                  : 'border-postmark/35 bg-surface text-postmark'
              }`}
            >
              <span className="min-w-0 flex-1 break-words">{turboNotice.text}</span>
              <button
                type="button"
                onClick={() => setTurboNotice(null)}
                aria-label="关闭提示"
                className="shrink-0 opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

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
                (() => {
                  const singlePreviewKind = detectPreviewKind(
                    slip.mimeType,
                    slip.name,
                    slip.isGoogleWorkspaceDoc,
                    slip.hasThumbnail,
                  );
                  const singlePreviewImg =
                    singlePreviewKind && singlePreviewKind !== 'audio'
                      ? buildPreviewImageUrl(slip.ticketId, undefined, 1080)
                      : null;
                  return (
                    <>
                      {singlePreviewKind && (
                        <button
                          type="button"
                          onClick={() =>
                            openInlinePreview(
                              'single',
                              slip.name,
                              slip.sizeBytes,
                              singlePreviewKind,
                              slip.downloadUrl!,
                              {
                                previewImageUrl: singlePreviewImg,
                                mediaWidth: slip.mediaWidth,
                                mediaHeight: slip.mediaHeight,
                                durationMs: slip.durationMs,
                              },
                            )
                          }
                          className="pill-cta-secondary"
                        >
                          <Eye className="h-4 w-4" aria-hidden="true" />
                          <span>快速预览</span>
                        </button>
                      )}
                      {canMultiRange && slip.sizeBytes >= MULTI_RANGE_MIN_FILE_BYTES && (
                        <button
                          type="button"
                          disabled={Boolean(turboTask)}
                          onClick={() =>
                            void handleStartTurboDownload('single', slip.name, slip.downloadUrl!)
                          }
                          title="使用 6 路并发分片直接流式写入硬盘，高延迟网络提速 3~5 倍"
                          className="pill-cta-primary disabled:opacity-50"
                        >
                          <Zap className="h-4 w-4" aria-hidden="true" />
                          <span>{turboTask?.id === 'single' ? '极速下载中…' : '6 线程极速下载'}</span>
                        </button>
                      )}
                      <a
                        href={slip.downloadUrl}
                        download={slip.name}
                        onClick={(e) =>
                          handleGuardedDownloadClick(e, {
                            id: 'single',
                            name: slip.name,
                            sizeBytes: slip.sizeBytes,
                            downloadUrl: slip.downloadUrl!,
                            previewKind: singlePreviewKind,
                            inlineUrl: singlePreviewKind
                              ? buildInlineMediaUrl(slip.downloadUrl!)
                              : null,
                          })
                        }
                        className={
                          canMultiRange && slip.sizeBytes >= MULTI_RANGE_MIN_FILE_BYTES
                            ? 'pill-cta-secondary'
                            : 'pill-cta-primary'
                        }
                      >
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
                  );
                })()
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

                {downloadableFiles.length > 1 && !isIosDevice && !isInAppDownloadBlocked && (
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
                      className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                    >
                      <div className="flex w-full min-w-0 items-start gap-2.5 sm:w-auto sm:flex-1 sm:items-center">
                        {item.kind === 'file' &&
                          downloadableFiles.length > 1 &&
                          !isIosDevice &&
                          !isInAppDownloadBlocked && (
                            <input
                              type="checkbox"
                              checked={selectedFileIds.includes(item.id)}
                              onChange={() => toggleSelectFile(item.id)}
                              aria-label={`勾选下载 ${item.name}`}
                              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent sm:mt-0"
                            />
                          )}
                        {item.kind === 'folder' ? (
                          <Folder className="mt-0.5 h-4 w-4 shrink-0 text-accent sm:mt-0" aria-hidden="true" />
                        ) : item.hasThumbnail ? (
                          <img
                            src={buildPreviewImageUrl(slip.ticketId, item.id, 240)}
                            alt=""
                            loading="lazy"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                            className="h-9 w-12 shrink-0 rounded-[6px] border border-hairline bg-black/20 object-cover"
                          />
                        ) : (
                          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted sm:mt-0" aria-hidden="true" />
                        )}
                        <div className="min-w-0 flex-1">
                          {item.kind === 'folder' ? (
                            <button
                              type="button"
                              onClick={() => handleEnterFolder(item)}
                              className="block max-w-full break-all text-left text-[13.5px] font-medium leading-snug text-ink hover:text-accent hover:underline sm:truncate"
                            >
                              {item.name}
                            </button>
                          ) : (
                            <div className="break-all text-[13.5px] font-medium leading-snug text-ink sm:truncate">
                              {item.name}
                            </div>
                          )}
                          <div className="tabular-nums-mono mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-muted">
                            <span>
                              {item.kind === 'folder'
                                ? '子目录'
                                : item.isGoogleWorkspaceDoc
                                  ? `Google 文档 (${item.exportFormats.join('/').toUpperCase()})`
                                  : formatBytes(item.sizeBytes)}
                            </span>
                            {item.mediaWidth && item.mediaHeight ? (
                              <span>
                                {item.mediaWidth}×{item.mediaHeight}
                              </span>
                            ) : null}
                            {item.durationMs ? (
                              <span>{formatDurationMs(item.durationMs)}</span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {item.kind === 'file' && (
                        <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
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
                            (() => {
                              const itemDownloadUrl = `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}`;
                              const itemPreviewKind = detectPreviewKind(
                                item.mimeType,
                                item.name,
                                item.isGoogleWorkspaceDoc,
                                item.hasThumbnail,
                              );
                              const itemPreviewImg =
                                itemPreviewKind && itemPreviewKind !== 'audio'
                                  ? buildPreviewImageUrl(slip.ticketId, item.id, 1080)
                                  : null;
                              return (
                                <>
                                  {itemPreviewKind && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openInlinePreview(
                                          item.id,
                                          item.name,
                                          item.sizeBytes,
                                          itemPreviewKind,
                                          itemDownloadUrl,
                                          {
                                            previewImageUrl: itemPreviewImg,
                                            mediaWidth: item.mediaWidth,
                                            mediaHeight: item.mediaHeight,
                                            durationMs: item.durationMs,
                                          },
                                        )
                                      }
                                      className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:border-accent hover:text-accent"
                                    >
                                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>预览</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyLink(item.id, itemDownloadUrl)}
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
                                  {canMultiRange && item.sizeBytes >= MULTI_RANGE_MIN_FILE_BYTES && (
                                    <button
                                      type="button"
                                      disabled={Boolean(turboTask)}
                                      onClick={() =>
                                        void handleStartTurboDownload(
                                          item.id,
                                          item.name,
                                          itemDownloadUrl,
                                        )
                                      }
                                      title="6 线程并发分片流式直写硬盘（高延迟提速 3~5 倍）"
                                      className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50"
                                    >
                                      <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{turboTask?.id === item.id ? '下载中…' : '极速下载'}</span>
                                    </button>
                                  )}
                                  <a
                                    href={itemDownloadUrl}
                                    download={item.name}
                                    onClick={(e) =>
                                      handleGuardedDownloadClick(e, {
                                        id: item.id,
                                        name: item.name,
                                        sizeBytes: item.sizeBytes,
                                        downloadUrl: itemDownloadUrl,
                                        previewKind: itemPreviewKind,
                                        inlineUrl: itemPreviewKind
                                          ? buildInlineMediaUrl(itemDownloadUrl)
                                          : null,
                                      })
                                    }
                                    className={
                                      canMultiRange && item.sizeBytes >= MULTI_RANGE_MIN_FILE_BYTES
                                        ? 'inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:border-accent hover:text-accent'
                                        : 'inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text hover:opacity-90'
                                    }
                                  >
                                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>下载</span>
                                  </a>
                                </>
                              );
                            })()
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
            </div>
          )}

          <p className="mt-4 mb-0 text-[11.5px] leading-relaxed text-ink-muted">
            {isIosDevice
              ? '苹果 Safari 提示：可先点「预览」秒看高清封面与影片时长，再逐个点击「下载」并确认保存；等待蓝色下载箭头走完后，在系统「文件 → 下载项」中即可流畅播放或点击「存储视频」存入相册。'
              : '提示：为适配高延迟网络环境，「预览」仅秒速加载轻量高清封面与影片参数，确认无误后点击「下载」即可断点续传高速保存原件（弱网可复制「直链」到下载器）。'}
          </p>
        </section>
      )}

      {/* Native modal <dialog> for ultra-fast lightweight cover/page preview (~70KB, ideal for high-latency networks) */}
      <dialog
        ref={mediaDialogRef}
        className="gdrive-media-dialog"
        aria-labelledby={mediaTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = '';
          stopActivePlayback();
          setPreviewMedia(null);
        }}
      >
        {previewMedia && (
          <div className="flex flex-col overflow-hidden rounded-[22px] border border-hairline-strong bg-surface shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <h1 id={mediaTitleId} className="m-0 truncate text-[15px] font-medium text-ink">
                  {previewMedia.name}
                </h1>
                <div className="tabular-nums-mono mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-muted">
                  <span>{formatBytes(previewMedia.sizeBytes)}</span>
                  {previewMedia.mediaWidth && previewMedia.mediaHeight ? (
                    <span>
                      · {previewMedia.mediaWidth}×{previewMedia.mediaHeight}
                    </span>
                  ) : null}
                  {previewMedia.durationMs ? (
                    <span>· 时长 {formatDurationMs(previewMedia.durationMs)}</span>
                  ) : null}
                  <span>· 轻量高清预览</span>
                </div>
              </div>
              <button
                type="button"
                autoFocus
                onClick={() => mediaDialogRef.current?.close()}
                aria-label="关闭预览"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-paper text-ink hover:border-accent hover:text-accent"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="bg-black/92 p-3 sm:p-4">
              {previewMedia.kind === 'audio' ? (
                <div className="flex flex-col items-center gap-3 py-8">
                  <audio
                    key={previewMedia.inlineUrl}
                    ref={audioRef}
                    src={previewMedia.inlineUrl}
                    controls
                    preload="metadata"
                    controlsList="nodownload"
                    onLoadedMetadata={() => setMediaStatus('ready')}
                    onCanPlay={() => setMediaStatus('ready')}
                    onWaiting={() => setMediaStatus('buffering')}
                    onError={() => setMediaStatus('error')}
                    className="w-full max-w-[520px]"
                  />
                </div>
              ) : previewMedia.previewImageUrl && mediaStatus !== 'error' ? (
                <div className="relative flex min-h-[200px] items-center justify-center">
                  {mediaStatus === 'loading' && (
                    <div className="absolute inset-0 flex items-center justify-center gap-2 text-[13px] text-white/80">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>正在加载轻量预览图…</span>
                    </div>
                  )}
                  <img
                    key={previewMedia.previewImageUrl}
                    src={previewMedia.previewImageUrl}
                    alt={previewMedia.name}
                    onLoad={() => setMediaStatus('ready')}
                    onError={() => setMediaStatus('error')}
                    className="mx-auto max-h-[66dvh] w-full rounded-[12px] object-contain"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-[13px] text-white/75">
                  <FileText className="h-8 w-8 text-white/50" aria-hidden="true" />
                  <span>该文件暂未生成预览封面，请直接点击下方「下载原件」保存查看。</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-hairline px-4 py-3 text-[12px] sm:px-5">
              <div className="min-w-0 flex-1 text-ink-muted">
                {previewMedia.kind === 'video' ? (
                  <span>
                    为适配大陆高延迟网络，此处展示轻量高清封面与影片参数，完整播放请点击右侧下载原件。
                  </span>
                ) : previewMedia.kind === 'audio' ? (
                  <span>音频支持轻量试听，或点击右侧下载原件保存。</span>
                ) : (
                  <span>当前为压缩预览图（省流秒开），点击右侧可下载无损原件。</span>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyLink(`media-${previewMedia.id}`, previewMedia.downloadUrl)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] text-ink hover:border-accent"
                >
                  {copiedId === `media-${previewMedia.id}` ? (
                    <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedId === `media-${previewMedia.id}` ? '已复制直链' : '复制直链'}</span>
                </button>
                <a
                  href={previewMedia.downloadUrl}
                  download={previewMedia.name}
                  onClick={(e) =>
                    handleGuardedDownloadClick(e, {
                      id: previewMedia.id,
                      name: previewMedia.name,
                      sizeBytes: previewMedia.sizeBytes,
                      downloadUrl: previewMedia.downloadUrl,
                      previewKind: previewMedia.kind,
                      inlineUrl: previewMedia.inlineUrl,
                    })
                  }
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12px] font-medium text-cta-text hover:opacity-90"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>下载原件</span>
                </a>
              </div>
            </div>
          </div>
        )}
      </dialog>

      {/* Native modal <dialog> guiding WeChat / iOS QQ visitors to top-right "Open in Safari / Browser" */}
      <dialog
        ref={guideDialogRef}
        className="gdrive-guide-dialog"
        aria-labelledby={guideTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = '';
          setDownloadGuide(null);
        }}
      >
        {downloadGuide && (
          <div className="flex flex-col gap-3">
            <div className="flex items-end justify-end pr-3 text-white">
              <div className="flex items-center gap-2 text-right">
                <span className="rounded-full bg-white/15 px-3 py-1 text-[12px] font-medium backdrop-blur-sm">
                  点右上角 ··· 切浏览器
                </span>
                <svg
                  width="46"
                  height="46"
                  viewBox="0 0 48 48"
                  fill="none"
                  aria-hidden="true"
                  className="shrink-0 text-white"
                >
                  <path
                    d="M8 40C18 34 28 24 36 8M36 8L24 12M36 8L39 20"
                    stroke="currentColor"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>

            <div className="rounded-[22px] border border-hairline-strong bg-surface p-5 shadow-2xl">
              <div className="flex items-start justify-between gap-2">
                <h1 id={guideTitleId} className="m-0 text-[16px] font-semibold text-ink">
                  请用 {externalBrowserName} 下载原件
                </h1>
                <button
                  type="button"
                  onClick={() => guideDialogRef.current?.close()}
                  aria-label="关闭引导提示"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {downloadGuide.downloadUrl && (
                <p className="mt-2 mb-0 break-all text-[12px] text-ink-muted">
                  目标文件：{downloadGuide.name}
                  {downloadGuide.sizeBytes > 0 ? `（${formatBytes(downloadGuide.sizeBytes)}）` : ''}
                </p>
              )}

              <ol className="mt-3.5 mb-0 space-y-2 rounded-[14px] bg-paper p-3.5 pl-7 text-[13px] leading-relaxed text-ink">
                <li>
                  点击右上角 <strong>···</strong>（部分版本在底部菜单栏）
                </li>
                <li>
                  选择 <strong>「在 {externalBrowserName} 中打开」</strong>
                </li>
                <li>
                  在新页面点击「下载」即可完整保存
                  {isIosDevice ? '到 iPhone「文件 → 下载项」并存入相册' : ''}
                </li>
              </ol>

              <div className="mt-4 flex flex-col gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => void handleCopyPageForSafari()}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text hover:opacity-90"
                >
                  {copiedPageUrl ? (
                    <Check className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>
                    {copiedPageUrl
                      ? `已复制，请打开 ${externalBrowserName} 粘贴`
                      : `一键复制本页链接（去 ${externalBrowserName} 粘贴）`}
                  </span>
                </button>

                {downloadGuide.previewKind && (
                  <button
                    type="button"
                    onClick={() =>
                      openInlinePreview(
                        downloadGuide.id,
                        downloadGuide.name,
                        downloadGuide.sizeBytes,
                        downloadGuide.previewKind!,
                        downloadGuide.downloadUrl,
                      )
                    }
                    className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-full border border-accent/45 bg-accent/10 px-4 text-[12.5px] font-medium text-accent hover:bg-accent/15"
                  >
                    {downloadGuide.previewKind === 'image' ? (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {downloadGuide.previewKind === 'image'
                        ? '只看图？直接在这里预览'
                        : '只想看视频？先在这里在线播放'}
                    </span>
                  </button>
                )}

                {downloadGuide.downloadUrl && (
                  <div className="flex items-center justify-between gap-2 pt-1 text-[12px]">
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyLink(`guide-${downloadGuide.id}`, downloadGuide.downloadUrl)
                      }
                      className="inline-flex items-center gap-1 text-ink-muted hover:text-ink"
                    >
                      {copiedId === `guide-${downloadGuide.id}` ? (
                        <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {copiedId === `guide-${downloadGuide.id}` ? '已复制该文件直链' : '复制该文件直链'}
                      </span>
                    </button>

                    <a
                      href={downloadGuide.downloadUrl}
                      download={downloadGuide.name}
                      onClick={() => guideDialogRef.current?.close()}
                      className="text-ink-muted underline underline-offset-2 hover:text-ink"
                    >
                      仍尝试直接下载
                    </a>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
