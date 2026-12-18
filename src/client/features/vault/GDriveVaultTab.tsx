import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Eye,
  FileText,
  Folder,
  Gauge,
  KeyRound,
  Loader2,
  X,
  Zap,
} from 'lucide-react';
import type {
  GDriveBrowseItem,
  GDriveBrowseResponse,
  GDriveRedeemResult,
} from '../../../shared/gdrive-types';
import { detectAppleBrowserAdvice, detectInAppBrowser } from '../../../shared/in-app-browser';
import {
  ACCEL_ORIGIN_DEGRADED_EVENT,
  buildDownloadUrlForRoute,
  buildStripeUrlsForRoute,
  clearOriginCooldown,
  LIGHT_SPEED_PROBE_BYTES,
  probeOriginDownloadSpeed,
  resolveBestDownloadRoute,
  type AccelSpeedResult,
  type ResolvedAccelRoute,
} from '../../lib/download-accel';
import { logClientEvent } from '../../lib/logger';
import {
  IOS_OPFS_TURBO_MAX_BYTES,
  recommendDownloadMode,
  resolveTurboDownloadPlan,
} from '../../lib/multi-range-download';
import { InAppBrowserGate } from './InAppBrowserGate';
import {
  AppleBrowserRecommendCard,
  TurboDownloadStatus,
  useTurboDownload,
} from './TurboDownloadPanel';

type Props = {
  initialCode?: string;
};

type Crumb = { id: string; name: string };
type PreviewKind = 'video' | 'audio' | 'image' | 'doc';
type PreviewMediaState = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: PreviewKind;
  downloadUrl: string;
  previewImageUrl: string | null;
  inlineUrl: string;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  durationMs?: number | null;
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
  const [batchNotice, setBatchNotice] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewMedia, setPreviewMedia] = useState<PreviewMediaState | null>(null);
  const [mediaStatus, setMediaStatus] = useState<'loading' | 'buffering' | 'ready' | 'error'>(
    'loading',
  );
  const [accelRoute, setAccelRoute] = useState<ResolvedAccelRoute | null>(null);
  const [manualOrigin, setManualOrigin] = useState<string | null>(null);
  const [speedProbe, setSpeedProbe] = useState<AccelSpeedResult | null>(null);
  const [testingSpeed, setTestingSpeed] = useState(false);
  const turbo = useTurboDownload();

  const primaryOriginUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const primaryFallbackHealthy =
    !manualOrigin &&
    typeof accelRoute?.primarySpeedBytesPerSec === 'number' &&
    accelRoute.primarySpeedBytesPerSec >= 250 * 1024;
  const effectiveRoute: ResolvedAccelRoute | null =
    manualOrigin && primaryOriginUrl
      ? {
          activeOrigin: manualOrigin,
          isAccelerated: manualOrigin.toLowerCase() !== primaryOriginUrl.toLowerCase(),
          latencyMs: null,
          colo: null,
          speedBytesPerSec:
            speedProbe?.ok &&
            speedProbe.origin.replace(/\/+$/, '').toLowerCase() ===
              manualOrigin.replace(/\/+$/, '').toLowerCase()
              ? speedProbe.speedBytesPerSec
              : null,
          primaryLatencyMs: accelRoute?.primaryLatencyMs ?? null,
          edgeChunkCacheEnabled: accelRoute?.edgeChunkCacheEnabled ?? true,
          stripeOrigins: [
            {
              origin: manualOrigin,
              speedBytesPerSec: null,
              latencyMs: null,
              colo: null,
            },
          ],
          allCandidateOrigins: accelRoute?.allCandidateOrigins,
        }
      : accelRoute;

  const handleLightSpeedTest = async () => {
    if (testingSpeed || typeof window === 'undefined') return;
    setTestingSpeed(true);
    try {
      const targetOrigin =
        effectiveRoute?.isAccelerated && effectiveRoute.activeOrigin
          ? effectiveRoute.activeOrigin
          : window.location.origin;
      const res = await probeOriginDownloadSpeed(targetOrigin, LIGHT_SPEED_PROBE_BYTES);
      if (res.ok && res.speedBytesPerSec && res.speedBytesPerSec >= 400 * 1024) {
        clearOriginCooldown(targetOrigin);
      }
      setSpeedProbe(res);
      logClientEvent(
        res.ok ? 'info' : 'warn',
        'route',
        res.ok
          ? `访客手动测速：${targetOrigin.replace(/^https?:\/\//, '')} ${res.speedBytesPerSec ? `${formatBytes(res.speedBytesPerSec)}/s` : '—'}（首包 ${res.ttfbMs} ms · ${res.colo || 'EDGE'}）`
          : `访客手动测速失败：${targetOrigin.replace(/^https?:\/\//, '')}（${res.error || '不可达'}）`,
        {
          host: targetOrigin.replace(/^https?:\/\//, ''),
          meta: {
            ok: res.ok,
            kbps: res.speedBytesPerSec ? Math.round(res.speedBytesPerSec / 1024) : null,
            ttfbMs: res.ttfbMs,
            colo: res.colo,
            bytesTransferred: res.bytesTransferred,
          },
        },
      );
    } finally {
      setTestingSpeed(false);
    }
  };

  const logDirectDownloadClick = (fileName: string, sizeBytes: number) => {
    const activeHost = (effectiveRoute?.activeOrigin || primaryOriginUrl).replace(/^https?:\/\//, '');
    logClientEvent('info', 'download', `点击直接下载：${fileName}（${formatBytes(sizeBytes)} · ${activeHost}）`, {
      host: activeHost,
      meta: {
        fileName,
        sizeBytes,
        isAccelerated: Boolean(effectiveRoute?.isAccelerated),
        colo: effectiveRoute?.colo ?? null,
        manualOverride: Boolean(manualOrigin),
      },
    });
  };

  const mediaDialogRef = useRef<HTMLDialogElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mediaTitleId = useId();

  const navUa = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const navOpts =
    typeof navigator !== 'undefined'
      ? { platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints }
      : undefined;
  const inAppInfo = detectInAppBrowser(navUa, navOpts);
  const appleAdvice = detectAppleBrowserAdvice(navUa, navOpts);
  const isIosDevice = inAppInfo.isIos;

  const stopActivePlayback = useCallback(() => {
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
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      stopActivePlayback();
      dialog.close();
    }
  }, [previewMedia, stopActivePlayback]);

  useEffect(() => {
    if (!mediaDialogRef.current) return;
    return attachDialogLightDismissFallback(mediaDialogRef.current);
  }, []);

  const slipHasLargeFile = slip
    ? slip.kind === 'file'
      ? !slip.isGoogleWorkspaceDoc && slip.sizeBytes >= 8 * 1024 * 1024
      : (listing?.items ?? []).some(
          (item) => item.kind === 'file' && !item.isGoogleWorkspaceDoc && item.sizeBytes >= 8 * 1024 * 1024,
        )
    : false;

  const slipReadyForRouteProbe = Boolean(slip && (slip.kind === 'file' || listing !== null));

  // Automatically fall back UI & direct-download links to primary whenever an accel origin degrades
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onDegraded = (event: Event) => {
      const detail = (event as CustomEvent<{ origin?: string; reason?: string }>).detail;
      const bad = (detail?.origin || '').replace(/\/+$/, '').toLowerCase();
      if (!bad) return;
      setManualOrigin((prev) =>
        prev && prev.replace(/\/+$/, '').toLowerCase() === bad ? window.location.origin : prev,
      );
      setAccelRoute((prev) => {
        if (!prev) return prev;
        const primary = window.location.origin;
        const nextStripes = (prev.stripeOrigins ?? []).filter(
          (s) => s.origin.replace(/\/+$/, '').toLowerCase() !== bad,
        );
        const activeWasBad = prev.activeOrigin.replace(/\/+$/, '').toLowerCase() === bad;
        if (!activeWasBad && nextStripes.length === (prev.stripeOrigins ?? []).length) {
          return prev;
        }
        return {
          ...prev,
          activeOrigin: activeWasBad ? primary : prev.activeOrigin,
          isAccelerated: activeWasBad ? false : prev.isAccelerated,
          colo: activeWasBad ? null : prev.colo,
          speedBytesPerSec: activeWasBad ? null : prev.speedBytesPerSec,
          stripeOrigins: nextStripes,
        };
      });
    };
    window.addEventListener(ACCEL_ORIGIN_DEGRADED_EVENT, onDegraded);
    return () => window.removeEventListener(ACCEL_ORIGIN_DEGRADED_EVENT, onDegraded);
  }, []);

  // On-demand accurate steady-state route probing: 0 bytes on passcode screen, runs real
  // 2-stream warmup-trimmed probe once a >= 8 MB file slip is redeemed (cached 5 minutes).
  useEffect(() => {
    if (!slipReadyForRouteProbe) return;
    let active = true;
    void resolveBestDownloadRoute({ measureThroughput: slipHasLargeFile }).then((route) => {
      if (active) setAccelRoute(route);
    });
    return () => {
      active = false;
    };
  }, [slip?.ticketId, slipReadyForRouteProbe, slipHasLargeFile]);

  const openInlinePreview = (
    id: string,
    name: string,
    mimeType: string,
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
    setMediaStatus('loading');
    setPreviewMedia({
      id,
      name,
      mimeType,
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

  const handleCopyLink = async (id: string, targetPathOrUrl: string) => {
    if (typeof window === 'undefined') return;
    const resolved = buildDownloadUrlForRoute(targetPathOrUrl, effectiveRoute);
    const fullUrl = new URL(resolved, window.location.origin).toString();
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
    turbo.reset();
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
    const picked = downloadableFiles.filter((f) => selectedFileIds.includes(f.id));
    if (picked.length === 0) return;
    setBatchDownloading(true);
    setBatchNotice(
      picked.length > 1
        ? `正在依次触发 ${picked.length} 个文件下载：如浏览器地址栏弹出「允许下载多个文件」，请点击允许；若部分文件未开始可单独点击或复制直链。`
        : '',
    );
    try {
      for (let i = 0; i < picked.length; i += 1) {
        const item = picked[i]!;
        const fmt = item.isGoogleWorkspaceDoc ? item.exportFormats[0] : null;
        const rawHref = fmt
          ? `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}&export=${encodeURIComponent(fmt)}`
          : `/api/gdrive/tickets/${encodeURIComponent(slip.ticketId)}/download?fileId=${encodeURIComponent(item.id)}`;
        const href = fmt ? rawHref : buildDownloadUrlForRoute(rawHref, effectiveRoute);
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
  const effectiveConnectionType =
    typeof navigator !== 'undefined'
      ? ((navigator as Navigator & { connection?: { effectiveType?: string } }).connection
          ?.effectiveType ?? null)
      : null;
  const routeSpeedBytesPerSec =
    speedProbe?.ok && speedProbe.speedBytesPerSec
      ? speedProbe.speedBytesPerSec
      : (effectiveRoute?.speedBytesPerSec ?? null);
  const routeLatencyMs =
    speedProbe?.ok && speedProbe.ttfbMs ? speedProbe.ttfbMs : (effectiveRoute?.latencyMs ?? null);
  const routeStripeOrigins = effectiveRoute?.stripeOrigins ?? [];
  const routeStripeCount = Math.max(1, routeStripeOrigins.length);
  const routeActiveOriginClean = (
    effectiveRoute?.activeOrigin ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  )
    .replace(/\/+$/, '')
    .toLowerCase();
  const routeCombinedStripeSpeed =
    routeStripeOrigins.length >= 2
      ? routeStripeOrigins.reduce((sum, item) => {
          const isMeasuredActive =
            speedProbe?.ok &&
            speedProbe.speedBytesPerSec &&
            item.origin.replace(/\/+$/, '').toLowerCase() === routeActiveOriginClean;
          return sum + (isMeasuredActive ? speedProbe.speedBytesPerSec! : (item.speedBytesPerSec ?? 0));
        }, 0) || null
      : routeSpeedBytesPerSec;

  const getRecommendationForSize = (sizeBytes: number) =>
    recommendDownloadMode({
      fileSizeBytes: sizeBytes,
      plan: resolveTurboDownloadPlan(sizeBytes),
      stripeCount: routeStripeCount,
      measuredSpeedBytesPerSec: routeSpeedBytesPerSec,
      combinedStripeSpeedBytesPerSec: routeCombinedStripeSpeed,
      latencyMs: routeLatencyMs,
      effectiveConnectionType,
      isProbing:
        !manualOrigin &&
        (effectiveRoute === null ||
          (slipHasLargeFile && typeof effectiveRoute.speedBytesPerSec !== 'number' && !speedProbe?.ok)),
    });

  const slipRepresentativeBytes = slip
    ? slip.kind === 'file'
      ? slip.isGoogleWorkspaceDoc
        ? 0
        : slip.sizeBytes
      : downloadableFiles
          .filter((f) => !f.isGoogleWorkspaceDoc)
          .reduce((max, f) => Math.max(max, f.sizeBytes), 0)
    : 0;
  const slipRecommendation =
    slip && slipRepresentativeBytes > 0 ? getRecommendationForSize(slipRepresentativeBytes) : null;

  if (inAppInfo.blocked) {
    return <InAppBrowserGate info={inAppInfo} passcode={code || initialCode} mode="gdrive" />;
  }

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
            <div className="flex flex-wrap items-center gap-1.5 sm:col-span-2">
              <span className="text-ink">传输方式：</span>
              <span>
                {manualOrigin
                  ? `已手动指定：${manualOrigin.replace(/^https?:\/\//, '')}${manualOrigin.toLowerCase() === primaryOriginUrl.toLowerCase() ? '（主站）' : ''}`
                  : (effectiveRoute?.stripeOrigins?.length ?? 0) >= 2
                    ? `多线聚合加速（${effectiveRoute!.stripeOrigins!.length} 节点并发 · ${effectiveRoute!.stripeOrigins!.map((s) => s.colo || 'EDGE').join(' + ')} · 自动容灾）`
                    : effectiveRoute?.isAccelerated
                      ? `优选节点 ${effectiveRoute.activeOrigin.replace(/^https?:\/\//, '')}（${effectiveRoute.speedBytesPerSec ? `边缘约 ${formatBytes(effectiveRoute.speedBytesPerSec)}/s · ` : ''}${effectiveRoute.latencyMs ?? '—'} ms${effectiveRoute.colo ? ` · ${effectiveRoute.colo}` : ''}）`
                      : `主站直传 ${primaryOriginUrl.replace(/^https?:\/\//, '')}（${effectiveRoute?.speedBytesPerSec ? `边缘约 ${formatBytes(effectiveRoute.speedBytesPerSec)}/s · ` : ''}${effectiveRoute?.colo ? `${effectiveRoute.colo} · ` : ''}${effectiveRoute?.edgeChunkCacheEnabled === false ? '断点续传' : '边缘缓存'}）`}
              </span>
              {(accelRoute?.allCandidateOrigins?.length ?? 0) > 1 && (
                <select
                  aria-label="切换下载线路节点"
                  value={manualOrigin ?? '__auto__'}
                  onChange={(e) => {
                    const next = e.target.value === '__auto__' ? null : e.target.value;
                    if (next) {
                      clearOriginCooldown(next);
                    } else {
                      clearOriginCooldown();
                    }
                    setManualOrigin(next);
                    setSpeedProbe(null);
                    logClientEvent(
                      'info',
                      'route',
                      next
                        ? `访客手动切换下载线路至：${next.replace(/^https?:\/\//, '')}`
                        : '访客切回自动优选线路',
                      { host: (next || primaryOriginUrl).replace(/^https?:\/\//, '') },
                    );
                  }}
                  className="min-h-[24px] rounded-full border border-hairline bg-surface px-2 text-[11px] text-ink outline-none hover:border-accent"
                >
                  <option value="__auto__">线路：自动优选</option>
                  {(accelRoute?.allCandidateOrigins ?? []).map((orig) => (
                    <option key={orig} value={orig}>
                      {orig.toLowerCase() === primaryOriginUrl.toLowerCase()
                        ? `主站 (${orig.replace(/^https?:\/\//, '')})`
                        : `节点 (${orig.replace(/^https?:\/\//, '')})`}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={testingSpeed}
                onClick={() => void handleLightSpeedTest()}
                title="3 路并发限时 2.8 秒（封顶 ≤ 12 MB，剔除慢启动，实测当前线路边缘速度）"
                className="ml-auto inline-flex min-h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-hairline bg-surface px-2.5 text-[11px] text-ink hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {testingSpeed ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Gauge className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{testingSpeed ? '测速中…' : '测速'}</span>
              </button>
              {speedProbe && !testingSpeed && (
                <span className={speedProbe.ok ? 'text-accent' : 'text-postmark'}>
                  {speedProbe.ok && speedProbe.speedBytesPerSec
                    ? `实测 ${formatBytes(speedProbe.speedBytesPerSec)}/s · 首包 ${speedProbe.ttfbMs} ms（耗 ${(speedProbe.bytesTransferred / (1024 * 1024)).toFixed(1)} MB）`
                    : speedProbe.error || '测速失败'}
                </span>
              )}
            </div>
            {slipRecommendation && (
              <div className="flex flex-wrap items-start gap-2 border-t border-hairline/70 pt-2 sm:col-span-2">
                <span
                  className={
                    slipRecommendation.preferred === 'turbo'
                      ? 'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent'
                      : slipRecommendation.preferred === 'pending'
                        ? 'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11px] text-ink-muted'
                        : 'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11px] font-medium text-ink'
                  }
                >
                  {slipRecommendation.preferred === 'turbo' ? (
                    <Zap className="h-3 w-3" aria-hidden="true" />
                  ) : slipRecommendation.preferred === 'pending' ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{slipRecommendation.badge}</span>
                </span>
                <span className="min-w-0 flex-1 leading-relaxed text-ink-muted">
                  {slipRecommendation.reason}
                </span>
              </div>
            )}
          </div>

          <AppleBrowserRecommendCard
            advice={appleAdvice}
            hasLargeFiles={
              slip.kind === 'file'
                ? slip.sizeBytes > IOS_OPFS_TURBO_MAX_BYTES
                : downloadableFiles.some((f) => f.sizeBytes > IOS_OPFS_TURBO_MAX_BYTES)
            }
          />

          <TurboDownloadStatus
            task={turbo.task}
            readyBlob={turbo.readyBlob}
            notice={turbo.notice}
            onCancel={turbo.cancel}
            onClearReadyBlob={turbo.clearReadyBlob}
            onClearNotice={turbo.clearNotice}
          />

          {slip.kind === 'file' && slip.downloadUrl && (
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {slip.isGoogleWorkspaceDoc ? (
                slip.exportFormats.map((fmt, idx) => (
                  <a
                    key={fmt}
                    href={`${slip.downloadUrl}?export=${encodeURIComponent(fmt)}`}
                    download={`${slip.name}.${fmt}`}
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
                  const singleTurboPlan = resolveTurboDownloadPlan(slip.sizeBytes);
                  const singleRec = getRecommendationForSize(slip.sizeBytes);
                  const preferSingleTurbo = Boolean(singleTurboPlan) && singleRec.preferred === 'turbo';
                  return (
                    <>
                      {singlePreviewKind && (
                        <button
                          type="button"
                          onClick={() =>
                            openInlinePreview(
                              'single',
                              slip.name,
                              slip.mimeType,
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
                      {singleTurboPlan && (
                        <button
                          type="button"
                          disabled={Boolean(turbo.task)}
                          onClick={() =>
                            void turbo.start({
                              id: 'single',
                              name: slip.name,
                              downloadUrl: buildDownloadUrlForRoute(slip.downloadUrl!, effectiveRoute),
                              fallbackUrl: slip.downloadUrl!,
                              fallbackHealthy: primaryFallbackHealthy,
                              stripeUrls: buildStripeUrlsForRoute(slip.downloadUrl!, effectiveRoute),
                              sizeBytes: slip.sizeBytes,
                              mimeType: slip.mimeType,
                            })
                          }
                          title={
                            singleTurboPlan.requiresSavePicker
                              ? `先弹出保存位置，点「保存」即启动 ${singleTurboPlan.concurrency} 线程直写加速`
                              : `${singleTurboPlan.concurrency} 线程${singleTurboPlan.usesOpfs ? ' OPFS 闪存沙盒' : ''}加速下载（无需选目录）`
                          }
                          className={`${preferSingleTurbo ? 'pill-cta-primary' : 'pill-cta-secondary'} disabled:opacity-50`}
                        >
                          <Zap className="h-4 w-4" aria-hidden="true" />
                          <span>
                            {turbo.task?.id === 'single'
                              ? '极速下载中…'
                              : `${singleTurboPlan.concurrency} 线程极速下载`}
                          </span>
                        </button>
                      )}
                      <a
                        href={buildDownloadUrlForRoute(slip.downloadUrl, effectiveRoute)}
                        download={slip.name}
                        onClick={() => logDirectDownloadClick(slip.name, slip.sizeBytes)}
                        className={preferSingleTurbo ? 'pill-cta-secondary' : 'pill-cta-primary'}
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

                {downloadableFiles.length > 1 && !isIosDevice && (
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

              {batchNotice && (
                <p
                  role="status"
                  className="mt-2.5 mb-0 rounded-[10px] border border-accent/25 bg-accent/8 px-3 py-2 text-[11.5px] leading-relaxed text-ink-muted"
                >
                  {batchNotice}
                </p>
              )}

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
                        {item.kind === 'file' && downloadableFiles.length > 1 && !isIosDevice && (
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
                                download={`${item.name}.${fmt}`}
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
                              const itemTurboPlan = resolveTurboDownloadPlan(item.sizeBytes);
                              const itemRec = getRecommendationForSize(item.sizeBytes);
                              const preferItemTurbo = Boolean(itemTurboPlan) && itemRec.preferred === 'turbo';
                              return (
                                <>
                                  {itemPreviewKind && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openInlinePreview(
                                          item.id,
                                          item.name,
                                          item.mimeType,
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
                                    title="复制直链（可粘贴到 Alook / 夸克 / 1DM / ADM 多线程断点续传）"
                                    className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted hover:border-accent hover:text-ink"
                                  >
                                    {copiedId === item.id ? (
                                      <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                                    ) : (
                                      <Copy className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>{copiedId === item.id ? '已复制' : '直链'}</span>
                                  </button>
                                  {itemTurboPlan && (
                                    <button
                                      type="button"
                                      disabled={Boolean(turbo.task)}
                                      onClick={() =>
                                        void turbo.start({
                                          id: item.id,
                                          name: item.name,
                                          downloadUrl: buildDownloadUrlForRoute(itemDownloadUrl, effectiveRoute),
                                          fallbackUrl: itemDownloadUrl,
                                          fallbackHealthy: primaryFallbackHealthy,
                                          stripeUrls: buildStripeUrlsForRoute(itemDownloadUrl, effectiveRoute),
                                          sizeBytes: item.sizeBytes,
                                          mimeType: item.mimeType,
                                        })
                                      }
                                      title={
                                        itemTurboPlan.requiresSavePicker
                                          ? `先弹出保存位置，点「保存」即启动 ${itemTurboPlan.concurrency} 线程直写加速`
                                          : `${itemTurboPlan.concurrency} 线程${itemTurboPlan.usesOpfs ? ' OPFS 闪存沙盒' : ''}加速下载（无需选目录）`
                                      }
                                      className={
                                        preferItemTurbo
                                          ? 'inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50'
                                          : 'inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:border-accent hover:text-accent disabled:opacity-50'
                                      }
                                    >
                                      <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{turbo.task?.id === item.id ? '下载中…' : '极速下载'}</span>
                                    </button>
                                  )}
                                  <a
                                    href={buildDownloadUrlForRoute(itemDownloadUrl, effectiveRoute)}
                                    download={item.name}
                                    onClick={() => logDirectDownloadClick(item.name, item.sizeBytes)}
                                    className={
                                      preferItemTurbo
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
              ? '苹果 Safari 提示：≤ 1 GB 文件可直接点「极速下载」（OPFS 闪存低内存 4 线程直写，完成后轻点 1 下瞬间存「文件」或「相册」）；超过 1 GB 或需锁屏后台下载，请点普通「下载」或复制「直链」到 Alook / 夸克 / Documents。'
              : '提示：手机 ≤ 1 GB 与 Mac Safari / Firefox ≤ 2 GB 支持免选目录 OPFS 多线程直写，电脑与安卓 Chrome 超大文件支持无限大直写硬盘；如需锁屏后台下载可复制「直链」到下载器。'}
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
          <div className="flex max-h-full min-h-0 flex-col overflow-hidden rounded-[22px] border border-hairline-strong bg-surface shadow-2xl">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-4 py-3 sm:px-5">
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

            <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-black/92 p-3 sm:p-4">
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
                <div className="relative flex min-h-[180px] items-center justify-center">
                  {mediaStatus === 'loading' && (
                    <div className="absolute inset-0 flex items-center justify-center gap-2 text-[13px] text-white/80">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>正在加载轻量预览图…</span>
                    </div>
                  )}
                  <img
                    key={previewMedia.previewImageUrl}
                    ref={(el) => {
                      if (el && el.complete && el.naturalWidth > 0) {
                        setMediaStatus((prev) => (prev === 'loading' ? 'ready' : prev));
                      }
                    }}
                    src={previewMedia.previewImageUrl}
                    alt={previewMedia.name}
                    onLoad={() => setMediaStatus('ready')}
                    onError={() => setMediaStatus('error')}
                    className="mx-auto max-h-[56dvh] w-full rounded-[12px] object-contain"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-[13px] text-white/75">
                  <FileText className="h-8 w-8 text-white/50" aria-hidden="true" />
                  <span>该文件暂未生成预览封面，请直接点击下方「下载原件」保存查看。</span>
                </div>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-hairline px-4 py-3 text-[12px] sm:px-5">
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
                {(() => {
                  const previewTurboPlan = resolveTurboDownloadPlan(previewMedia.sizeBytes);
                  const previewRec = getRecommendationForSize(previewMedia.sizeBytes);
                  const preferPreviewTurbo =
                    Boolean(previewTurboPlan) && previewRec.preferred === 'turbo';
                  return (
                    <>
                      {previewTurboPlan && (
                        <button
                          type="button"
                          disabled={Boolean(turbo.task)}
                          onClick={() => {
                            const target = previewMedia;
                            mediaDialogRef.current?.close();
                            void turbo.start({
                              id: target.id,
                              name: target.name,
                              downloadUrl: buildDownloadUrlForRoute(target.downloadUrl, effectiveRoute),
                              fallbackUrl: target.downloadUrl,
                              fallbackHealthy: primaryFallbackHealthy,
                              stripeUrls: buildStripeUrlsForRoute(target.downloadUrl, effectiveRoute),
                              sizeBytes: target.sizeBytes,
                              mimeType: target.mimeType,
                            });
                          }}
                          className={
                            preferPreviewTurbo
                              ? 'inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50'
                              : 'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] text-ink hover:border-accent disabled:opacity-50'
                          }
                        >
                          <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>极速下载</span>
                        </button>
                      )}
                      <a
                        href={buildDownloadUrlForRoute(previewMedia.downloadUrl, effectiveRoute)}
                        download={previewMedia.name}
                        onClick={() => logDirectDownloadClick(previewMedia.name, previewMedia.sizeBytes)}
                        className={
                          preferPreviewTurbo
                            ? 'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] text-ink hover:border-accent'
                            : 'inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12px] font-medium text-cta-text hover:opacity-90'
                        }
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>下载原件</span>
                      </a>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
