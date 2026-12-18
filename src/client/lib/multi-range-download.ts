import { detectInAppBrowser } from '../../shared/in-app-browser';
import { createTimeoutSignal } from './api';
import { logClientEvent } from './logger';
import {
  createOpfsDiskWriter,
  OpfsQuotaError,
  OpfsUnavailableError,
  supportsOpfsWorkerStreaming,
} from './opfs-download';

export interface DiskWriter {
  write: (position: number, data: Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
}

export interface MultiRangeProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  activeWorkers: number;
  completedChunks: number;
  totalChunks: number;
}

export type TurboDownloadMode =
  | 'disk'
  | 'opfs-auto'
  | 'opfs-manual'
  | 'memory-auto'
  | 'memory-manual';

export interface TurboDownloadPlan {
  mode: TurboDownloadMode;
  concurrency: number;
  maxTotalBytes: number;
  memoryFallbackMaxBytes: number;
  isAndroid: boolean;
  isIos: boolean;
  usesOpfs: boolean;
  requiresSavePicker: boolean;
  requiresManualSaveTap: boolean;
}

export interface MultiRangeDownloadResult {
  status: 'completed' | 'cancelled';
  totalBytes: number;
  elapsedMs: number;
  usedFallbackUrl?: boolean;
}

export interface AdaptiveTurboDownloadResult extends MultiRangeDownloadResult {
  mode: TurboDownloadMode;
  blob?: Blob;
  cleanup?: () => Promise<void>;
}

export interface DownloadModeRecommendation {
  preferred: 'turbo' | 'direct' | 'pending';
  badge: string;
  reason: string;
}

function formatRecommendSpeed(bps: number): string {
  if (bps < 1024 * 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

/**
 * Recommends either multi-range Turbo Download or browser-native Direct Download
 * strictly grounded in real measured network physics (HTTP/2 single-origin coalescing vs
 * multi-origin TCP/QUIC striping, per-device write overhead, and weak-link disconnect risk).
 */
export function recommendDownloadMode(opts: {
  fileSizeBytes: number;
  plan: TurboDownloadPlan | null;
  stripeCount?: number;
  measuredSpeedBytesPerSec?: number | null;
  combinedStripeSpeedBytesPerSec?: number | null;
  latencyMs?: number | null;
  effectiveConnectionType?: string | null;
  isProbing?: boolean;
}): DownloadModeRecommendation {
  const MB = 1024 * 1024;
  const stripeCount = Math.max(1, opts.stripeCount ?? 1);
  const singleSpeed =
    typeof opts.measuredSpeedBytesPerSec === 'number' && opts.measuredSpeedBytesPerSec > 0
      ? opts.measuredSpeedBytesPerSec
      : null;
  const combinedSpeed =
    typeof opts.combinedStripeSpeedBytesPerSec === 'number' && opts.combinedStripeSpeedBytesPerSec > 0
      ? opts.combinedStripeSpeedBytesPerSec
      : singleSpeed;
  const effType = (opts.effectiveConnectionType || '').toLowerCase();
  const isWeakRadio = effType === 'slow-2g' || effType === '2g' || effType === '3g';

  // 1. Certain regardless of network: file < 8 MB or unsupported / over browser sandbox cap
  if (!opts.plan) {
    if (opts.fileSizeBytes > 0 && opts.fileSizeBytes < MIN_RECOMMENDED_MULTI_BYTES) {
      return {
        preferred: 'direct',
        badge: '推荐普通下载',
        reason: '文件体积较小（< 8 MB），普通下载一键秒存，无需分片开销。',
      };
    }
    return {
      preferred: 'direct',
      badge: '推荐普通下载',
      reason: '当前浏览器或文件体积超出沙盒极速下载上限，直接下载（或复制直链给外部下载器）更稳妥。',
    };
  }

  // 2. Do not guess before initial route/speed probe finishes
  if (opts.isProbing) {
    return {
      preferred: 'pending',
      badge: '检测网络中…',
      reason: '正在实测当前可用节点与带宽，1 秒内自动为你推荐更快的下载方式。',
    };
  }

  const isDirectDisk = opts.plan.mode === 'disk';
  const isIosManual = opts.plan.isIos && opts.plan.requiresManualSaveTap;
  const singleText = singleSpeed ? formatRecommendSpeed(singleSpeed) : null;
  const combinedText = combinedSpeed ? formatRecommendSpeed(combinedSpeed) : null;

  // Minimum file size where multi-origin striping pays back Range setup / Save-As / OPFS export overhead
  const isUltraFastSingle = singleSpeed !== null && singleSpeed >= 10 * MB;
  const minStripeFileBytes = isIosManual
    ? isUltraFastSingle
      ? 80 * MB
      : 60 * MB
    : isDirectDisk
      ? isUltraFastSingle
        ? 64 * MB
        : 48 * MB
      : isUltraFastSingle
        ? 80 * MB
        : 32 * MB;
  const hasRealStripeGain =
    stripeCount >= 2 &&
    (singleSpeed === null ||
      combinedSpeed === null ||
      combinedSpeed >= singleSpeed * 1.3);

  // 3. True multi-origin striping (>= 2 independent fast TCP/QUIC edges) on sufficiently large files
  if (hasRealStripeGain && opts.fileSizeBytes >= minStripeFileBytes) {
    const speedHint =
      singleText && combinedText && combinedSpeed && singleSpeed && combinedSpeed > singleSpeed
        ? `（单线约 ${singleText}，多线可叠加至约 ${combinedText}）`
        : '';
    return {
      preferred: 'turbo',
      badge: '推荐极速下载',
      reason: `检测到 ${stripeCount} 个高速节点可建立独立通道并发拉取${speedHint}，${isDirectDisk ? '且桌面端支持磁盘直写，' : ''}大文件更快且自带分片重传。`,
    };
  }

  // 4. Single-origin fragile / very slow link (< 1.2 MB/s, or 2G/3G ONLY when real speed is unknown) on large files (>= 50 MB).
  // Never let Chromium's RTT-based `effectiveType: '3g'` override a real measured speed >= 1.2 MB/s!
  const isSlowFragileSingle =
    singleSpeed !== null ? singleSpeed < 1.2 * MB : isWeakRadio;
  if (isSlowFragileSingle && opts.fileSizeBytes >= 50 * MB) {
    const detail = singleText ? `当前单线仅约 ${singleText}` : '当前移动信号较弱';
    return {
      preferred: 'turbo',
      badge: '推荐极速下载',
      reason: `${detail}，大文件普通直下中途断流需从头再来；极速下载支持分片自动重传，更不容易失败。`,
    };
  }

  // 5. All remaining cases: either single fast/decent origin (HTTP/2 coalesces single-origin fetch onto 1 pipe)
  // OR smaller file (< 32–60 MB) where browser-native direct download finishes in seconds with zero extra copy step
  if (stripeCount >= 2 && opts.fileSizeBytes < minStripeFileBytes) {
    return {
      preferred: 'direct',
      badge: '推荐普通下载',
      reason: isIosManual
        ? `文件不大${singleText ? `且当前单线约 ${singleText}` : ''}，iOS 直接下载省去等待沙盒组装与二次点保存，最快最顺手。`
        : `文件不大${singleText ? `且当前单线约 ${singleText}` : ''}，普通下载数秒即可直存完成，无需分片与弹窗开销。`,
    };
  }

  if (singleText) {
    return {
      preferred: 'direct',
      badge: '推荐普通下载',
      reason: isIosManual
        ? `当前仅 1 个高速节点（实测约 ${singleText}），iOS 直接下载无需沙盒二次转存与手动点保存，最快最稳；仅断流时再换极速下载。`
        : opts.plan.usesOpfs
          ? `当前仅 1 个高速节点（实测约 ${singleText}），浏览器直接下载无分片重启与本地转存开销，一步到位更快；仅断流时再换极速下载。`
          : `当前仅 1 个高速节点（实测约 ${singleText}），普通单流直下无分片重启开销即可跑满带宽；若中途易断流可改用极速下载。`,
    };
  }

  return {
    preferred: 'direct',
    badge: '推荐普通下载',
    reason: '当前仅单节点可用，浏览器原生直接下载一步到位最省心；若遇下载偏慢或中途断流可随时切换极速下载。',
  };
}

export interface ChunkSpec {
  index: number;
  start: number;
  end: number;
  size: number;
}

type FilePickerHandle = {
  createWritable: () => Promise<{
    write: (data: { type: 'write'; position: number; data: Uint8Array }) => Promise<void>;
    close: () => Promise<void>;
    abort: () => Promise<void>;
  }>;
};

type WindowWithSavePicker = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    excludeAcceptAllOption?: boolean;
  }) => Promise<FilePickerHandle>;
};

const MIN_RECOMMENDED_MULTI_BYTES = 8 * 1024 * 1024;
const MIN_ADAPTIVE_CHUNK_BYTES = 4 * 1024 * 1024;
const SMALL_CHUNK_BYTES = 12 * 1024 * 1024; // 12 MiB (> 8 MiB bypasses Worker tee() cache stutter)
const MEDIUM_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB smooth continuous segments for 64–256 MiB files
const LARGE_CHUNK_BYTES = 24 * 1024 * 1024; // 24 MiB continuous segments for large desktop files
const STREAM_WRITE_BLOCK_BYTES = 512 * 1024; // 512 KiB progressive write blocks (low RAM, smooth flash I/O)
const MEDIUM_FILE_THRESHOLD_BYTES = 64 * 1024 * 1024;
const LARGE_FILE_THRESHOLD_BYTES = 256 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_MAX_RETRIES = 4;
const RETRY_DELAYS_MS = [600, 1500, 3000, 5000];

export const MULTI_RANGE_MIN_FILE_BYTES = MIN_RECOMMENDED_MULTI_BYTES;
export const ANDROID_MEMORY_TURBO_MAX_BYTES = 200 * 1024 * 1024;
export const IOS_MEMORY_TURBO_MAX_BYTES = 150 * 1024 * 1024;
export const DESKTOP_MEMORY_TURBO_MAX_BYTES = 200 * 1024 * 1024;
export const ANDROID_OPFS_TURBO_MAX_BYTES = 1024 * 1024 * 1024;
export const IOS_OPFS_TURBO_MAX_BYTES = 1024 * 1024 * 1024;
export const DESKTOP_OPFS_TURBO_MAX_BYTES = 2 * 1024 * 1024 * 1024;

function detectRuntimeHints() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return null;
  }
  const ua = navigator.userAgent || '';
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  const inApp = detectInAppBrowser(ua, {
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
  const isIos = inApp.isIos;
  const isCoarseTouchOnly =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse) and (hover: none)').matches;
  const isAndroid =
    !isIos &&
    (/Android/i.test(ua) || Boolean(nav.userAgentData?.mobile) || isCoarseTouchOnly);
  const w = window as WindowWithSavePicker;
  const hasSavePicker = typeof w.showSaveFilePicker === 'function';
  const hasOpfs = supportsOpfsWorkerStreaming();
  return {
    isSecureContext: Boolean(window.isSecureContext),
    inAppBlocked: inApp.blocked,
    isIos,
    isAndroid,
    isCoarseTouchOnly,
    hasSavePicker,
    hasOpfs,
  };
}

/**
 * Returns true only on desktop Chromium browsers (Chrome / Edge / Opera) over HTTPS
 * that support unlimited-size File System Access API disk streaming (`showSaveFilePicker`).
 */
export function supportsMultiRangeDiskDownload(): boolean {
  const hints = detectRuntimeHints();
  if (!hints || !hints.isSecureContext || hints.inAppBlocked) return false;
  if (hints.isIos || hints.isAndroid || hints.isCoarseTouchOnly) return false;
  return hints.hasSavePicker;
}

/**
 * Resolves the optimal multi-range turbo download strategy for the current device
 * and target file size:
 * - Desktop Chrome/Edge: unlimited-size 6-thread disk streaming (`showSaveFilePicker`).
 * - Android: <= 1 GB uses 5-thread zero-picker OPFS flash streaming (or <= 200 MB memory fallback);
 *   > 1 GB uses 5-thread `showSaveFilePicker` disk streaming on Android Chrome.
 * - iPhone / iPad Safari: <= 1 GB uses 4-thread OPFS flash streaming (~20 MB RAM) + 1-tap instant save
 *   (gracefully downgrades to <= 150 MB memory mode in Private Browsing);
 *   > 1 GB falls back to native streaming download.
 * - macOS Safari / Desktop Firefox: <= 2 GB uses 6-thread OPFS flash streaming (or <= 200 MB memory fallback).
 */
export function resolveTurboDownloadPlan(fileSizeBytes: number): TurboDownloadPlan | null {
  const hints = detectRuntimeHints();
  if (!hints || !hints.isSecureContext || hints.inAppBlocked) return null;
  if (Number.isFinite(fileSizeBytes) && fileSizeBytes > 0 && fileSizeBytes < MULTI_RANGE_MIN_FILE_BYTES) {
    return null;
  }

  // 1. Desktop Chromium (Windows / macOS / Linux Chrome, Edge, Opera)
  if (!hints.isIos && !hints.isAndroid && !hints.isCoarseTouchOnly && hints.hasSavePicker) {
    return {
      mode: 'disk',
      concurrency: 6,
      maxTotalBytes: Number.MAX_SAFE_INTEGER,
      memoryFallbackMaxBytes: DESKTOP_MEMORY_TURBO_MAX_BYTES,
      isAndroid: false,
      isIos: false,
      usesOpfs: false,
      requiresSavePicker: true,
      requiresManualSaveTap: false,
    };
  }

  // 2. Android phones / tablets (including Android Chrome in "Desktop site" mode)
  if (hints.isAndroid) {
    if (hints.hasOpfs && fileSizeBytes > 0 && fileSizeBytes <= ANDROID_OPFS_TURBO_MAX_BYTES) {
      return {
        mode: 'opfs-auto',
        concurrency: 5,
        maxTotalBytes: ANDROID_OPFS_TURBO_MAX_BYTES,
        memoryFallbackMaxBytes: ANDROID_MEMORY_TURBO_MAX_BYTES,
        isAndroid: true,
        isIos: false,
        usesOpfs: true,
        requiresSavePicker: false,
        requiresManualSaveTap: false,
      };
    }
    if (!hints.hasOpfs && fileSizeBytes > 0 && fileSizeBytes <= ANDROID_MEMORY_TURBO_MAX_BYTES) {
      return {
        mode: 'memory-auto',
        concurrency: 5,
        maxTotalBytes: ANDROID_MEMORY_TURBO_MAX_BYTES,
        memoryFallbackMaxBytes: ANDROID_MEMORY_TURBO_MAX_BYTES,
        isAndroid: true,
        isIos: false,
        usesOpfs: false,
        requiresSavePicker: false,
        requiresManualSaveTap: false,
      };
    }
    if (hints.hasSavePicker) {
      return {
        mode: 'disk',
        concurrency: 5,
        maxTotalBytes: Number.MAX_SAFE_INTEGER,
        memoryFallbackMaxBytes: ANDROID_MEMORY_TURBO_MAX_BYTES,
        isAndroid: true,
        isIos: false,
        usesOpfs: false,
        requiresSavePicker: true,
        requiresManualSaveTap: false,
      };
    }
    return null;
  }

  // 3. iPhone / iPad (Safari & iOS WKWebView browsers)
  if (hints.isIos) {
    if (hints.hasOpfs && fileSizeBytes > 0 && fileSizeBytes <= IOS_OPFS_TURBO_MAX_BYTES) {
      return {
        mode: 'opfs-manual',
        concurrency: 4,
        maxTotalBytes: IOS_OPFS_TURBO_MAX_BYTES,
        memoryFallbackMaxBytes: IOS_MEMORY_TURBO_MAX_BYTES,
        isAndroid: false,
        isIos: true,
        usesOpfs: true,
        requiresSavePicker: false,
        requiresManualSaveTap: true,
      };
    }
    if (!hints.hasOpfs && fileSizeBytes > 0 && fileSizeBytes <= IOS_MEMORY_TURBO_MAX_BYTES) {
      return {
        mode: 'memory-manual',
        concurrency: 4,
        maxTotalBytes: IOS_MEMORY_TURBO_MAX_BYTES,
        memoryFallbackMaxBytes: IOS_MEMORY_TURBO_MAX_BYTES,
        isAndroid: false,
        isIos: true,
        usesOpfs: false,
        requiresSavePicker: false,
        requiresManualSaveTap: true,
      };
    }
    return null;
  }

  // 4. Desktop non-Chromium (macOS Safari, Firefox, etc.)
  if (hints.hasOpfs && fileSizeBytes > 0 && fileSizeBytes <= DESKTOP_OPFS_TURBO_MAX_BYTES) {
    return {
      mode: 'opfs-auto',
      concurrency: 6,
      maxTotalBytes: DESKTOP_OPFS_TURBO_MAX_BYTES,
      memoryFallbackMaxBytes: DESKTOP_MEMORY_TURBO_MAX_BYTES,
      isAndroid: false,
      isIos: false,
      usesOpfs: true,
      requiresSavePicker: false,
      requiresManualSaveTap: false,
    };
  }
  if (!hints.hasOpfs && fileSizeBytes > 0 && fileSizeBytes <= DESKTOP_MEMORY_TURBO_MAX_BYTES) {
    return {
      mode: 'memory-auto',
      concurrency: 6,
      maxTotalBytes: DESKTOP_MEMORY_TURBO_MAX_BYTES,
      memoryFallbackMaxBytes: DESKTOP_MEMORY_TURBO_MAX_BYTES,
      isAndroid: false,
      isIos: false,
      usesOpfs: false,
      requiresSavePicker: false,
      requiresManualSaveTap: false,
    };
  }

  return null;
}

export function sanitizePickerFilename(rawName: string): string {
  const cleaned = (rawName || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 160);
  return cleaned || 'download.bin';
}

/**
 * Workaround for Chromium Android SAF bug (#408345574) where non-ASCII filenames
 * longer than 8 characters can trigger `InvalidStateError` in `createWritable()`.
 * Pure ASCII filenames (e.g. `15.mp4`) and short names remain untouched.
 */
export function sanitizeAndroidSafFilename(rawName: string): string {
  const cleaned = sanitizePickerFilename(rawName);
  if (!/[^\x20-\x7e]/.test(cleaned) || cleaned.length <= 8) {
    return cleaned;
  }
  const dot = cleaned.lastIndexOf('.');
  const ext =
    dot > 0 && dot < cleaned.length - 1
      ? cleaned
          .slice(dot)
          .replace(/[^A-Za-z0-9.]/g, '')
          .slice(0, 12)
      : '';
  const asciiStem = (dot > 0 ? cleaned.slice(0, dot) : cleaned)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return `${asciiStem || 'download'}${ext}`;
}

export function createMemoryBlobWriter(): {
  writer: DiskWriter;
  getBlob: () => Blob | null;
} {
  let records: Array<{ position: number; data: Uint8Array }> = [];
  let assembledBlob: Blob | null = null;

  const writer: DiskWriter = {
    async write(position, data) {
      records.push({ position, data });
    },
    async close() {
      records.sort((a, b) => a.position - b.position);
      let cursor = 0;
      const parts: BlobPart[] = [];
      for (const rec of records) {
        if (rec.position !== cursor) {
          records = [];
          throw new Error(`分片拼接不连续（偏移 ${rec.position} != ${cursor}）`);
        }
        parts.push(rec.data as unknown as BlobPart);
        cursor += rec.data.byteLength;
      }
      if (cursor <= 0) {
        records = [];
        throw new Error('下载内容为空，请重试');
      }
      // Force application/octet-stream so mobile Safari/Chrome saves the file instead
      // of hijacking into an inline video player, while `download={filename}` preserves ext.
      assembledBlob = new Blob(parts, { type: 'application/octet-stream' });
      records = [];
    },
    async abort() {
      records = [];
      assembledBlob = null;
    },
  };

  return {
    writer,
    getBlob: () => assembledBlob,
  };
}

export function triggerBlobDownload(blobUrl: string, filename: string): void {
  if (typeof document === 'undefined') return;
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = sanitizePickerFilename(filename);
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export interface ParsedContentRange {
  start: number;
  end: number;
  total: number;
}

export function parseContentRange(header: string | null): ParsedContentRange | null {
  if (!header) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= 0 ||
    end >= total
  ) {
    return null;
  }
  return { start, end, total };
}

export function parseTotalSizeFromContentRange(header: string | null): number | null {
  return parseContentRange(header)?.total ?? null;
}

function normalizeValidatorToken(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^W\//i, '');
}

export function pickChunkSizeBytes(
  totalBytes: number,
  options?: { concurrency?: number; isMobile?: boolean },
): number {
  const concurrency = Math.max(2, options?.concurrency ?? DEFAULT_CONCURRENCY);
  let target: number;
  if (options?.isMobile) {
    target = totalBytes >= 160 * 1024 * 1024 ? 16 * 1024 * 1024 : SMALL_CHUNK_BYTES;
  } else if (totalBytes >= LARGE_FILE_THRESHOLD_BYTES) {
    target = LARGE_CHUNK_BYTES;
  } else if (totalBytes >= MEDIUM_FILE_THRESHOLD_BYTES) {
    target = MEDIUM_CHUNK_BYTES;
  } else {
    target = SMALL_CHUNK_BYTES;
  }
  // Ensure medium files still split across active workers rather than starving concurrency
  const evenSplit = Math.ceil(totalBytes / concurrency);
  if (evenSplit < target) {
    return Math.max(MIN_ADAPTIVE_CHUNK_BYTES, Math.min(target, evenSplit));
  }
  return target;
}

export function buildChunkPlan(totalBytes: number, chunkSizeBytes: number): ChunkSpec[] {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) return [];
  const step = Math.max(1, Math.floor(chunkSizeBytes));
  const chunks: ChunkSpec[] = [];
  let index = 0;
  for (let start = 0; start < totalBytes; start += step) {
    const end = Math.min(totalBytes - 1, start + step - 1);
    chunks.push({ index, start, end, size: end - start + 1 });
    index += 1;
  }
  return chunks;
}

class NonRetryableDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableDownloadError';
  }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json')) {
      const json = (await res.json()) as { error?: unknown } | null;
      if (json && typeof json.error === 'string' && json.error.trim()) {
        return json.error.trim();
      }
    }
  } catch {
    /* ignore body parse error */
  }
  return fallback;
}

function resolveFetchCredentials(targetUrl: string): RequestCredentials {
  if (typeof window === 'undefined') return 'same-origin';
  try {
    const parsed = new URL(targetUrl, window.location.origin);
    return parsed.origin.toLowerCase() === window.location.origin.toLowerCase()
      ? 'same-origin'
      : 'omit';
  } catch {
    return 'same-origin';
  }
}

export async function runMultiRangeDownloadToWriter(opts: {
  url: string;
  fallbackUrl?: string;
  /** Whether fallbackUrl (primary origin) probed healthy & fast enough to fail over to on speed dips. Defaults true. */
  fallbackHealthy?: boolean;
  stripeUrls?: readonly string[];
  writer: DiskWriter;
  signal?: AbortSignal;
  concurrency?: number;
  chunkSizeBytes?: number;
  isMobile?: boolean;
  maxTotalBytes?: number;
  maxRetries?: number;
  retryDelaysMs?: readonly number[];
  probeTimeoutMs?: number;
  slowFailoverBytesPerSec?: number;
  slowFailoverWindowMs?: number;
  onOriginDegraded?: (origin: string, reason: string) => void;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: MultiRangeProgress) => void;
}): Promise<MultiRangeDownloadResult> {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const internalAbort = new AbortController();
  const startedAt = Date.now();
  let activeUrl = opts.url;
  let usedFallbackUrl = false;

  const extractOriginSafe = (u: string): string => {
    try {
      return new URL(u, typeof window !== 'undefined' ? window.location.origin : 'https://lvtushouji.xyz').origin;
    } catch {
      return '';
    }
  };

  const notifyOriginDegraded = (badUrl: string, reason: string) => {
    const origin = extractOriginSafe(badUrl);
    if (!origin) return;
    if (opts.fallbackUrl && origin === extractOriginSafe(opts.fallbackUrl)) return;
    opts.onOriginDegraded?.(origin, reason);
  };

  // Build deduplicated multi-origin stripe pool (fastest origin first) for independent TCP/QUIC pipes
  const stripePool: string[] = [];
  for (const candidate of [opts.url, ...(opts.stripeUrls ?? [])]) {
    if (candidate && !stripePool.includes(candidate)) {
      stripePool.push(candidate);
    }
  }
  const removedUrls = new Set<string>();
  const getLiveStripeUrls = (): string[] => {
    const live = stripePool.filter((u) => !removedUrls.has(u));
    if (live.length > 0) return live;
    return [activeUrl];
  };

  const switchToFallbackUrl = (reason = '节点异常切回主站'): boolean => {
    if (!usedFallbackUrl && opts.fallbackUrl && opts.fallbackUrl !== activeUrl) {
      const prevUrl = activeUrl;
      removedUrls.add(activeUrl);
      activeUrl = opts.fallbackUrl;
      if (!stripePool.includes(activeUrl)) {
        stripePool.unshift(activeUrl);
      }
      removedUrls.delete(activeUrl);
      usedFallbackUrl = true;
      notifyOriginDegraded(prevUrl, reason);
      return true;
    }
    return false;
  };

  const pruneStripeUrl = (badUrl: string, reason = '节点掉速或出错'): boolean => {
    if (badUrl === opts.fallbackUrl) return false;
    if (removedUrls.has(badUrl)) return false;
    const liveBefore = getLiveStripeUrls();
    if (liveBefore.length > 1) {
      removedUrls.add(badUrl);
      notifyOriginDegraded(badUrl, reason);
      if (activeUrl === badUrl) {
        activeUrl = getLiveStripeUrls()[0] ?? opts.fallbackUrl ?? opts.url;
        if (activeUrl === opts.fallbackUrl) usedFallbackUrl = true;
      }
      return true;
    }
    return switchToFallbackUrl(reason);
  };

  const onExternalAbort = () => internalAbort.abort();
  if (opts.signal) {
    if (opts.signal.aborted) {
      await opts.writer.abort().catch(() => {});
      return { status: 'cancelled', totalBytes: 0, elapsedMs: 0 };
    }
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let writerFinished = false;
  const fallbackHealthy = opts.fallbackHealthy ?? true;
  const safeAbortWriter = async () => {
    if (writerFinished) return;
    writerFinished = true;
    await opts.writer.abort().catch(() => {});
  };

  try {
    // 1. Authoritative 1-byte Range probe (with independent timeout + multi-origin stripePool failover)
    const probeTimeoutMs = Math.max(50, opts.probeTimeoutMs ?? 9_000);
    let totalBytes: number | null = null;
    let expectedEtag: string | null = null;
    let expectedLastModified: string | null = null;
    const maxProbeAttempts = Math.max(2, stripePool.length + 1);
    for (let probeAttempt = 0; probeAttempt <= maxProbeAttempts; probeAttempt += 1) {
      const probeTimeout = createTimeoutSignal(probeTimeoutMs, internalAbort.signal);
      try {
        const probeRes = await fetchFn(activeUrl, {
          method: 'GET',
          credentials: resolveFetchCredentials(activeUrl),
          headers: { Range: 'bytes=0-0' },
          signal: probeTimeout.signal,
        });

        if (
          probeRes.status === 401 ||
          probeRes.status === 403 ||
          probeRes.status === 404 ||
          probeRes.status === 410
        ) {
          const msg = await readErrorMessage(probeRes, '下载票据已失效或无权访问，请重新提取口令');
          throw new NonRetryableDownloadError(msg);
        }
        if (probeRes.status === 200) {
          await probeRes.body?.cancel().catch(() => {});
          throw new NonRetryableDownloadError('该文件暂不支持多线程分片，请点击普通「下载」按钮');
        }
        if (probeRes.status !== 206) {
          await probeRes.body?.cancel().catch(() => {});
          throw new Error(`探测响应状态异常 (${probeRes.status})`);
        }

        const parsedRange = parseContentRange(probeRes.headers.get('content-range'));
        expectedEtag = normalizeValidatorToken(probeRes.headers.get('etag'));
        expectedLastModified = normalizeValidatorToken(probeRes.headers.get('last-modified'));
        await probeRes.body?.cancel().catch(() => {});
        if (!parsedRange || parsedRange.start !== 0 || parsedRange.end !== 0) {
          throw new NonRetryableDownloadError('无法获取文件总大小，请使用普通「下载」按钮');
        }
        totalBytes = parsedRange.total;
        break;
      } catch (err) {
        if (
          internalAbort.signal.aborted ||
          err instanceof NonRetryableDownloadError ||
          (!probeTimeout.signal.aborted && err instanceof DOMException && err.name === 'AbortError')
        ) {
          throw err;
        }
        const failReason = probeTimeout.signal.aborted
          ? `探测超时 (${Math.round(probeTimeoutMs / 1000)}s)`
          : '节点探测失败';
        // Prefer pruning the failed node to another healthy stripe origin before falling back to primary.
        const liveNow = getLiveStripeUrls();
        const hasOtherHealthyNode =
          liveNow.length > 1 &&
          (fallbackHealthy || liveNow.some((u) => u !== activeUrl && u !== opts.fallbackUrl));
        if (hasOtherHealthyNode && pruneStripeUrl(activeUrl, failReason)) {
          continue;
        }
        if ((fallbackHealthy || liveNow.length <= 1) && switchToFallbackUrl(failReason)) {
          continue;
        }
        if (probeAttempt >= maxProbeAttempts) {
          throw probeTimeout.signal.aborted
            ? new Error(`下载节点探测超时 (${Math.round(probeTimeoutMs / 1000)} 秒)`)
            : err;
        }
        await sleepAbortable(600 * (probeAttempt + 1), internalAbort.signal);
      } finally {
        probeTimeout.cleanup();
      }
    }

    if (!totalBytes) {
      throw new NonRetryableDownloadError('无法获取文件总大小，请使用普通「下载」按钮');
    }
    if (opts.maxTotalBytes && totalBytes > opts.maxTotalBytes) {
      const limitMb = Math.round(opts.maxTotalBytes / (1024 * 1024));
      throw new NonRetryableDownloadError(
        `文件超过当前浏览器内存极速下载上限（${limitMb} MB），请改点普通「下载」或复制直链`,
      );
    }

    const requestedConcurrency = opts.concurrency ?? DEFAULT_CONCURRENCY;
    const chunkSizeBytes =
      opts.chunkSizeBytes ??
      pickChunkSizeBytes(totalBytes, {
        concurrency: requestedConcurrency,
        isMobile: opts.isMobile,
      });
    const chunks = buildChunkPlan(totalBytes, chunkSizeBytes);
    const concurrency = Math.max(1, Math.min(requestedConcurrency, chunks.length));
    const maxRetries = Math.max(0, opts.maxRetries ?? DEFAULT_MAX_RETRIES);
    const retryDelays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;

    // 2. Non-blocking serialized disk write pipeline (512 KiB progressive blocks, strictly 1 concurrent write)
    let writeChain: Promise<void> = Promise.resolve();
    let pendingWrites = 0;
    let writeFatalError: unknown = null;
    const enqueueWrite = (position: number, data: Uint8Array): Promise<void> => {
      pendingWrites += 1;
      const next = writeChain.then(async () => {
        if (internalAbort.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        await opts.writer.write(position, data);
      });
      const tracked = next.then(
        () => {
          pendingWrites = Math.max(0, pendingWrites - 1);
        },
        (err) => {
          pendingWrites = Math.max(0, pendingWrites - 1);
          if (!writeFatalError && !internalAbort.signal.aborted) {
            writeFatalError = err;
            internalAbort.abort();
          }
          throw err;
        },
      );
      // Keep the chain alive even if an error occurs while propagating rejection cleanly
      writeChain = tracked.catch(() => {});
      return tracked;
    };

    // 3. Real-time sliding-window speed heartbeat + active in-flight stall/crawl rescue watchdog
    let downloadedBytes = 0;
    let completedChunks = 0;
    let activeWorkers = 0;
    let lastEmitAt = 0;
    let peakSpeedBytesPerSec = 0;
    let firstTransferByteAt: number | null = null;
    const transferStartedAt = Date.now();
    const isCustomSlowTuning = opts.slowFailoverWindowMs !== undefined;
    // Aggregate speed threshold across all threads on an origin (64 KB/s default so normal
    // cross-border cellular fluctuations like 130-170 KB/s never cause suicidal fallbacks).
    const slowFailoverBytesPerSec = opts.slowFailoverBytesPerSec ?? 64 * 1024;
    const slowFailoverWindowMs = opts.slowFailoverWindowMs ?? 15_000;
    const requiredSlowTicks = isCustomSlowTuning ? 1 : 5;
    const headerTimeoutMs = isCustomSlowTuning
      ? Math.max(500, slowFailoverWindowMs * 4)
      : 18_000;
    const stallTimeoutMs = isCustomSlowTuning
      ? Math.max(250, slowFailoverWindowMs + 150)
      : 12_000;
    const progressThrottleMs = Math.min(180, Math.max(20, slowFailoverWindowMs));
    const speedSamples: Array<{ t: number; bytes: number }> = [{ t: transferStartedAt, bytes: 0 }];
    let globalSlowTicks = 0;
    const originSlowTicks = new Map<string, number>();

    type ActiveSegment = {
      url: string;
      startedAt: number;
      firstByteAt: number | null;
      lastByteAt: number;
      bytesInAttempt: number;
      samples: Array<{ t: number; bytes: number }>;
      abortedByWatchdog: boolean;
      canTailRescue: boolean;
      abort: () => void;
    };
    const activeSegments = new Set<ActiveSegment>();

    const abortAllSegmentsOnUrl = (badUrl: string) => {
      for (const seg of activeSegments) {
        if (seg.url === badUrl && !seg.abortedByWatchdog) {
          seg.abortedByWatchdog = true;
          seg.abort();
        }
      }
    };

    const evaluateSpeedAndProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < progressThrottleMs) return;
      lastEmitAt = now;

      speedSamples.push({ t: now, bytes: downloadedBytes });
      while (speedSamples.length > 2 && now - speedSamples[0]!.t > 3_000) {
        speedSamples.shift();
      }
      const oldest = speedSamples[0]!;
      const dtSec = Math.max(0.25, (now - oldest.t) / 1000);
      const speedBytesPerSec = Math.max(0, (downloadedBytes - oldest.bytes) / dtSec);
      if (speedBytesPerSec > peakSpeedBytesPerSec) {
        peakSpeedBytesPerSec = speedBytesPerSec;
      }

      // Only failover on sustained aggregate crawl AFTER streaming has actually begun
      // AND ONLY when primary fallbackUrl is actually known to be healthy (never jump off
      // a working AWS/accel node onto a dead 17 KB/s primary!).
      if (
        fallbackHealthy &&
        !usedFallbackUrl &&
        opts.fallbackUrl &&
        opts.fallbackUrl !== activeUrl &&
        slowFailoverBytesPerSec > 0 &&
        downloadedBytes < totalBytes &&
        firstTransferByteAt !== null &&
        now - firstTransferByteAt >= slowFailoverWindowMs
      ) {
        if (speedBytesPerSec < slowFailoverBytesPerSec) {
          globalSlowTicks += 1;
          if (globalSlowTicks >= requiredSlowTicks) {
            const prevUrl = activeUrl;
            if (switchToFallbackUrl(`总体速率持续跌至 ${Math.round(speedBytesPerSec / 1024)} KB/s`)) {
              abortAllSegmentsOnUrl(prevUrl);
            }
          }
        } else {
          globalSlowTicks = 0;
        }
      }

      if (!opts.onProgress) return;
      const remaining = Math.max(0, totalBytes - downloadedBytes);
      const etaSeconds = speedBytesPerSec > 1024 ? Math.ceil(remaining / speedBytesPerSec) : null;

      opts.onProgress({
        downloadedBytes,
        totalBytes,
        percent: Math.min(100, (downloadedBytes / totalBytes) * 100),
        speedBytesPerSec,
        etaSeconds,
        activeWorkers,
        completedChunks,
        totalChunks: chunks.length,
      });
    };

    const emitProgress = evaluateSpeedAndProgress;

    // 400 ms heartbeat: keeps displayed speed honest during pauses AND actively aborts truly stuck/crawling streams
    const heartbeatMs = Math.min(400, Math.max(40, Math.floor(slowFailoverWindowMs / 2)));
    const heartbeatTimer = setInterval(() => {
      if (internalAbort.signal.aborted) return;
      const now = Date.now();
      emitProgress(true);

      // Compute sliding-window speed per segment AND aggregate speed per origin so 5 threads at
      // 300 KB/s each (= 1.5 MB/s total!) are never mistaken for a crawling origin.
      const segSpeedMap = new Map<ActiveSegment, number>();
      const originAggSpeedMap = new Map<string, number>();
      for (const seg of activeSegments) {
        if (seg.abortedByWatchdog || seg.firstByteAt === null) continue;
        seg.samples.push({ t: now, bytes: seg.bytesInAttempt });
        while (seg.samples.length > 2 && now - seg.samples[0]!.t > 3_000) {
          seg.samples.shift();
        }
        const segOldest = seg.samples[0]!;
        const segDt = Math.max(0.3, (now - segOldest.t) / 1000);
        const segSpeed = Math.max(0, (seg.bytesInAttempt - segOldest.bytes) / segDt);
        segSpeedMap.set(seg, segSpeed);
        originAggSpeedMap.set(seg.url, (originAggSpeedMap.get(seg.url) ?? 0) + segSpeed);
      }

      const perThreadCrawlFloor =
        concurrency <= 1
          ? slowFailoverBytesPerSec
          : Math.min(
              slowFailoverBytesPerSec,
              Math.max(50 * 1024, Math.floor(slowFailoverBytesPerSec / concurrency)),
            );

      // Evaluate sustained per-origin aggregate crawl ONCE per unique origin per heartbeat tick
      // (preventing N concurrent threads on one origin from multiplying ticks N× in a single tick).
      const originEvaluatedCrawling = new Set<string>();
      const originEligibleForCrawl = new Map<string, { allThreadsCrawling: boolean; aggSpeed: number }>();
      for (const seg of activeSegments) {
        if (seg.abortedByWatchdog || seg.firstByteAt === null) continue;
        if (seg.url === opts.fallbackUrl) continue;
        if (!opts.fallbackUrl || slowFailoverBytesPerSec <= 0) continue;
        if (now - seg.firstByteAt < slowFailoverWindowMs) continue;
        const canDrop = getLiveStripeUrls().length > 1 || fallbackHealthy;
        if (!canDrop) continue;
        const segSpeed = segSpeedMap.get(seg) ?? 0;
        const aggSpeed = originAggSpeedMap.get(seg.url) ?? segSpeed;
        const prev = originEligibleForCrawl.get(seg.url);
        const threadSlow = aggSpeed < slowFailoverBytesPerSec && segSpeed < perThreadCrawlFloor;
        originEligibleForCrawl.set(seg.url, {
          allThreadsCrawling: prev ? prev.allThreadsCrawling && threadSlow : threadSlow,
          aggSpeed,
        });
      }
      for (const [originUrl, info] of originEligibleForCrawl.entries()) {
        if (info.allThreadsCrawling) {
          const nextTicks = (originSlowTicks.get(originUrl) ?? 0) + 1;
          originSlowTicks.set(originUrl, nextTicks);
          if (nextTicks >= requiredSlowTicks) {
            originEvaluatedCrawling.add(originUrl);
          }
        } else {
          originSlowTicks.set(originUrl, 0);
        }
      }

      for (const seg of activeSegments) {
        if (seg.abortedByWatchdog) continue;

        // Phase A: still waiting for HTTP headers / first byte (allow generous 18s for Google Drive cold open)
        if (seg.firstByteAt === null) {
          if (now - seg.startedAt >= headerTimeoutMs) {
            const reason = `首包响应超时 (${Math.round(headerTimeoutMs / 1000)} 秒)`;
            logClientEvent('warn', 'download', `看门狗掐断异常流：${reason}`, {
              host: extractOriginSafe(seg.url).replace(/^https?:\/\//, ''),
              meta: {
                url: extractOriginSafe(seg.url),
                phase: 'ttfb',
                downloadedMb: Number((downloadedBytes / (1024 * 1024)).toFixed(2)),
                totalMb: Number((totalBytes / (1024 * 1024)).toFixed(2)),
              },
            });
            if (seg.url !== opts.fallbackUrl) {
              pruneStripeUrl(seg.url, reason);
              abortAllSegmentsOnUrl(seg.url);
            } else {
              seg.abortedByWatchdog = true;
              seg.abort();
            }
          }
          continue;
        }

        // Phase B: streaming bytes (evaluate mid-stream stall & sustained per-origin aggregate crawl)
        const segSpeed = segSpeedMap.get(seg) ?? 0;
        const originAggSpeed = originAggSpeedMap.get(seg.url) ?? segSpeed;
        const isStalled = now - seg.lastByteAt >= stallTimeoutMs;
        const isAccelCrawl = originEvaluatedCrawling.has(seg.url);
        const isTailCrawl =
          seg.canTailRescue &&
          nextIdx >= chunks.length &&
          now - seg.firstByteAt >= slowFailoverWindowMs &&
          segSpeed < 180 * 1024 &&
          peakSpeedBytesPerSec >= 1024 * 1024;

        if (isStalled || isAccelCrawl) {
          const reason = isStalled
            ? `传输停滞超 ${Math.round(stallTimeoutMs / 1000)} 秒`
            : `加速节点持续掉速至 ${Math.round(originAggSpeed / 1024)} KB/s`;
          logClientEvent('warn', 'download', `看门狗掐断异常流：${reason}`, {
            host: extractOriginSafe(seg.url).replace(/^https?:\/\//, ''),
            meta: {
              url: extractOriginSafe(seg.url),
              segSpeedKbps: Math.round(segSpeed / 1024),
              originAggKbps: Math.round(originAggSpeed / 1024),
              downloadedMb: Number((downloadedBytes / (1024 * 1024)).toFixed(2)),
              totalMb: Number((totalBytes / (1024 * 1024)).toFixed(2)),
            },
          });
          if (seg.url !== opts.fallbackUrl && (getLiveStripeUrls().length > 1 || fallbackHealthy)) {
            pruneStripeUrl(seg.url, reason);
            abortAllSegmentsOnUrl(seg.url);
          } else {
            // Do not abandon the last working accel node onto a dead primary — simply recycle this stalled socket!
            seg.abortedByWatchdog = true;
            seg.abort();
          }
        } else if (isTailCrawl) {
          logClientEvent(
            'warn',
            'download',
            `尾块拖尾抢救：速度降至 ${Math.round(segSpeed / 1024)} KB/s（峰值 ${Math.round(peakSpeedBytesPerSec / 1024)} KB/s）`,
            {
              host: extractOriginSafe(seg.url).replace(/^https?:\/\//, ''),
              meta: { segSpeedKbps: Math.round(segSpeed / 1024) },
            },
          );
          seg.abortedByWatchdog = true;
          seg.abort();
        }
      }
    }, heartbeatMs);

    emitProgress(true);

    // 4. Shared segment queue across N concurrent workers (weighted multi-origin striping + 512 KiB streaming writes)
    let nextIdx = 0;
    let fatalError: unknown = null;

    const pickUrlForWorker = (workerId: number, chunkIndex: number): string => {
      const live = getLiveStripeUrls();
      if (live.length <= 1) return live[0] ?? activeUrl;
      // Give the last tail chunk to the fastest origin to avoid secondary stragglers
      if (chunks.length >= 4 && chunkIndex === chunks.length - 1) {
        return live[0]!;
      }
      const primarySlots = Math.max(1, Math.ceil(concurrency * 0.6));
      if (workerId < primarySlots) {
        return live[0]!;
      }
      const secondaryIdx = 1 + ((workerId - primarySlots) % (live.length - 1));
      return live[secondaryIdx]!;
    };

    const streamSegmentToWriter = async (chunk: ChunkSpec, workerId: number): Promise<void> => {
      let writtenOffset = 0;
      let watchdogRescues = 0;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (internalAbort.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const remainingStart = chunk.start + writtenOffset;
        const remainingExpected = chunk.size - writtenOffset;
        if (remainingExpected <= 0) {
          // Chunk bytes were already completely flushed on a previous attempt that errored right at EOF.
          completedChunks += 1;
          emitProgress(false);
          return;
        }

        const chunkUrl = pickUrlForWorker(workerId, chunk.index);
        const segAbort = new AbortController();
        const forwardAbort = () => segAbort.abort();
        internalAbort.signal.addEventListener('abort', forwardAbort, { once: true });

        const attemptStartedAt = Date.now();
        const segState: ActiveSegment = {
          url: chunkUrl,
          startedAt: attemptStartedAt,
          firstByteAt: null,
          lastByteAt: attemptStartedAt,
          bytesInAttempt: 0,
          samples: [{ t: attemptStartedAt, bytes: 0 }],
          abortedByWatchdog: false,
          canTailRescue: watchdogRescues < 2,
          abort: () => segAbort.abort(),
        };
        activeSegments.add(segState);

        let stageBuf = new Uint8Array(Math.min(STREAM_WRITE_BLOCK_BYTES, remainingExpected));
        let stageLen = 0;
        let unflushedCounted = 0;

        const flushStage = async (force: boolean) => {
          if (stageLen <= 0) return;
          if (!force && stageLen < stageBuf.byteLength) return;
          const block = stageLen === stageBuf.byteLength ? stageBuf : stageBuf.slice(0, stageLen);
          const writePos = chunk.start + writtenOffset;
          writtenOffset += block.byteLength;
          unflushedCounted = Math.max(0, unflushedCounted - block.byteLength);
          const nextRem = Math.max(0, chunk.size - writtenOffset);
          stageBuf =
            nextRem > 0
              ? new Uint8Array(Math.min(STREAM_WRITE_BLOCK_BYTES, nextRem))
              : new Uint8Array(0);
          stageLen = 0;
          const wp = enqueueWrite(writePos, block);
          if (pendingWrites >= 4) {
            await wp;
          }
        };

        try {
          const res = await fetchFn(chunkUrl, {
            method: 'GET',
            credentials: resolveFetchCredentials(chunkUrl),
            headers: { Range: `bytes=${remainingStart}-${chunk.end}` },
            signal: segAbort.signal,
          });

          if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
            const msg = await readErrorMessage(res, '下载票据已失效或被撤销，请重新提取');
            throw new NonRetryableDownloadError(msg);
          }
          if (res.status !== 206) {
            await res.body?.cancel().catch(() => {});
            throw new Error(`分片响应状态异常 (${res.status})`);
          }

          // Strictly verify Content-Range bounds & file version validator before writing a single byte
          const parsedRange = parseContentRange(res.headers.get('content-range'));
          if (
            !parsedRange ||
            parsedRange.start !== remainingStart ||
            parsedRange.end !== chunk.end ||
            parsedRange.total !== totalBytes
          ) {
            await res.body?.cancel().catch(() => {});
            throw new Error(
              `分片范围响应不匹配（期望 ${remainingStart}-${chunk.end}/${totalBytes}，实际 ${res.headers.get('content-range') ?? '缺失'}）`,
            );
          }
          const respEtag = normalizeValidatorToken(res.headers.get('etag'));
          if (expectedEtag && respEtag && respEtag !== expectedEtag) {
            await res.body?.cancel().catch(() => {});
            throw new NonRetryableDownloadError('远端文件内容在下载过程中已变更，请重新开始下载');
          }
          const respLastMod = normalizeValidatorToken(res.headers.get('last-modified'));
          if (!expectedEtag && expectedLastModified && respLastMod && respLastMod !== expectedLastModified) {
            await res.body?.cancel().catch(() => {});
            throw new NonRetryableDownloadError('远端文件版本已变更，请重新开始下载');
          }

          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                if (writtenOffset + stageLen + value.byteLength > chunk.size) {
                  throw new Error('分片长度超出预期范围');
                }
                const now = Date.now();
                if (firstTransferByteAt === null) {
                  firstTransferByteAt = now;
                  speedSamples.length = 0;
                  speedSamples.push({ t: now, bytes: downloadedBytes });
                }
                if (segState.firstByteAt === null) {
                  segState.firstByteAt = now;
                  segState.samples = [{ t: now, bytes: 0 }];
                }
                downloadedBytes += value.byteLength;
                unflushedCounted += value.byteLength;
                segState.bytesInAttempt += value.byteLength;
                segState.lastByteAt = now;

                let srcOffset = 0;
                while (srcOffset < value.byteLength) {
                  const space = stageBuf.byteLength - stageLen;
                  const toCopy = Math.min(space, value.byteLength - srcOffset);
                  stageBuf.set(value.subarray(srcOffset, srcOffset + toCopy), stageLen);
                  stageLen += toCopy;
                  srcOffset += toCopy;
                  if (stageLen >= stageBuf.byteLength) {
                    await flushStage(false);
                  }
                }
                emitProgress(false);
              }
            } finally {
              reader.releaseLock();
            }
          } else {
            const ab = await res.arrayBuffer();
            if (ab.byteLength !== remainingExpected) {
              throw new Error(`分片字节长度不完整 (${ab.byteLength}/${remainingExpected})`);
            }
            const bytes = new Uint8Array(ab);
            const now = Date.now();
            if (firstTransferByteAt === null) {
              firstTransferByteAt = now;
              speedSamples.length = 0;
              speedSamples.push({ t: now, bytes: downloadedBytes });
            }
            if (segState.firstByteAt === null) {
              segState.firstByteAt = now;
            }
            downloadedBytes += bytes.byteLength;
            segState.bytesInAttempt += bytes.byteLength;
            segState.lastByteAt = now;
            const writePos = chunk.start + writtenOffset;
            writtenOffset += bytes.byteLength;
            const wp = enqueueWrite(writePos, bytes);
            if (pendingWrites >= 4) {
              await wp;
            }
            emitProgress(false);
          }

          if (writtenOffset + stageLen !== chunk.size) {
            throw new Error(`分片连接提前中断 (${writtenOffset + stageLen}/${chunk.size})`);
          }

          await flushStage(true);

          if (
            slowFailoverBytesPerSec > 0 &&
            chunkUrl !== opts.fallbackUrl &&
            (getLiveStripeUrls().length > 1 || fallbackHealthy)
          ) {
            const chunkElapsedMs = Date.now() - attemptStartedAt;
            const perThreadFloor =
              concurrency <= 1
                ? slowFailoverBytesPerSec
                : Math.min(
                    slowFailoverBytesPerSec,
                    Math.max(32 * 1024, Math.floor(slowFailoverBytesPerSec / concurrency)),
                  );
            if (
              chunkElapsedMs >= slowFailoverWindowMs &&
              segState.bytesInAttempt / (chunkElapsedMs / 1000) < perThreadFloor
            ) {
              pruneStripeUrl(chunkUrl, `单分片均速跌至 ${Math.round(segState.bytesInAttempt / (chunkElapsedMs / 1000) / 1024)} KB/s`);
            }
          }

          completedChunks += 1;
          emitProgress(false);
          return;
        } catch (err) {
          if (unflushedCounted > 0) {
            downloadedBytes = Math.max(0, downloadedBytes - unflushedCounted);
            emitProgress(false);
          }
          if (
            internalAbort.signal.aborted ||
            err instanceof NonRetryableDownloadError ||
            (!segState.abortedByWatchdog && err instanceof DOMException && err.name === 'AbortError')
          ) {
            throw err;
          }

          const canFailoverOnErr = getLiveStripeUrls().length > 1 || fallbackHealthy || attempt >= 1;
          const switchedNow = canFailoverOnErr ? pruneStripeUrl(chunkUrl) : false;
          if (segState.abortedByWatchdog) {
            watchdogRescues += 1;
            if (switchedNow || watchdogRescues <= 2) {
              // Do not burn normal retry budget when rescuing a stalled/crawling socket
              attempt -= 1;
            }
          }
          if (attempt >= maxRetries) {
            throw err;
          }
          const delayMs =
            switchedNow || segState.abortedByWatchdog
              ? Math.min(120, retryDelays[0] ?? 120)
              : (retryDelays[Math.min(Math.max(0, attempt), retryDelays.length - 1)] ?? 2000);
          await sleepAbortable(delayMs, internalAbort.signal);
        } finally {
          activeSegments.delete(segState);
          internalAbort.signal.removeEventListener('abort', forwardAbort);
        }
      }
      throw new Error('分片重试次数耗尽');
    };

    const worker = async (workerId: number) => {
      activeWorkers += 1;
      try {
        // Gentle staggered launch (80 ms apart) spreads upstream seeks evenly so speed stays smooth
        if (workerId > 0 && chunks.length >= 4 && chunkSizeBytes >= 1024 * 1024) {
          await sleepAbortable(workerId * 80, internalAbort.signal);
        }
        while (!fatalError && !writeFatalError && !internalAbort.signal.aborted) {
          const idx = nextIdx;
          if (idx >= chunks.length) break;
          nextIdx += 1;
          const chunk = chunks[idx]!;
          await streamSegmentToWriter(chunk, workerId);
        }
      } catch (err) {
        if (!fatalError) {
          fatalError = err;
          internalAbort.abort();
        }
      } finally {
        activeWorkers -= 1;
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, (_, workerId) => worker(workerId)));
      await writeChain;
    } finally {
      clearInterval(heartbeatTimer);
    }

    if (opts.signal?.aborted) {
      await safeAbortWriter();
      return { status: 'cancelled', totalBytes, elapsedMs: Date.now() - startedAt };
    }
    if (writeFatalError) {
      throw writeFatalError;
    }
    if (fatalError) {
      throw fatalError;
    }
    if (completedChunks !== chunks.length) {
      throw new Error(`下载未完整结束 (${completedChunks}/${chunks.length} 分片)`);
    }

    await opts.writer.close();
    writerFinished = true;
    emitProgress(true);
    return {
      status: 'completed',
      totalBytes,
      elapsedMs: Date.now() - startedAt,
      usedFallbackUrl,
    };
  } catch (err) {
    await safeAbortWriter();
    if (opts.signal?.aborted) {
      return { status: 'cancelled', totalBytes: 0, elapsedMs: Date.now() - startedAt };
    }
    throw err;
  } finally {
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Prompts the user for a destination file synchronously inside the click gesture,
 * then streams the file directly to disk using concurrent Range workers.
 */
export async function startMultiRangeDiskDownload(opts: {
  url: string;
  fallbackUrl?: string;
  fallbackHealthy?: boolean;
  stripeUrls?: readonly string[];
  filename: string;
  concurrency?: number;
  isAndroid?: boolean;
  signal?: AbortSignal;
  onOriginDegraded?: (origin: string, reason: string) => void;
  onProgress?: (progress: MultiRangeProgress) => void;
}): Promise<MultiRangeDownloadResult> {
  const w = window as WindowWithSavePicker;
  if (typeof w.showSaveFilePicker !== 'function') {
    throw new Error('当前浏览器不支持磁盘直写并发下载，请使用普通「下载」按钮');
  }

  let fileHandle: FilePickerHandle;
  try {
    fileHandle = await w.showSaveFilePicker({
      suggestedName: opts.isAndroid
        ? sanitizeAndroidSafFilename(opts.filename)
        : sanitizePickerFilename(opts.filename),
      excludeAcceptAllOption: false,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { status: 'cancelled', totalBytes: 0, elapsedMs: 0 };
    }
    throw err;
  }

  const writable = await fileHandle.createWritable();
  const writer: DiskWriter = {
    write: (position, data) => writable.write({ type: 'write', position, data }),
    close: () => writable.close(),
    abort: () => writable.abort(),
  };

  return runMultiRangeDownloadToWriter({
    url: opts.url,
    fallbackUrl: opts.fallbackUrl,
    fallbackHealthy: opts.fallbackHealthy,
    stripeUrls: opts.stripeUrls,
    writer,
    concurrency: opts.concurrency,
    isMobile: opts.isAndroid,
    signal: opts.signal,
    onOriginDegraded: opts.onOriginDegraded,
    onProgress: opts.onProgress,
  });
}

/**
 * Adaptive multi-range turbo download across Desktop, Android, and iPhone/iPad Safari.
 * Uses direct disk streaming (`showSaveFilePicker`) on desktop Chromium, OPFS sandbox
 * flash streaming (Web Worker `SyncAccessHandle`) for <= 1–2 GB mobile/Safari files,
 * and silently downgrades to RAM-bounded memory assembly in Private Browsing mode.
 */
export async function startAdaptiveTurboDownload(opts: {
  url: string;
  fallbackUrl?: string;
  fallbackHealthy?: boolean;
  stripeUrls?: readonly string[];
  filename: string;
  sizeBytes: number;
  signal?: AbortSignal;
  onOriginDegraded?: (origin: string, reason: string) => void;
  onProgress?: (progress: MultiRangeProgress) => void;
}): Promise<AdaptiveTurboDownloadResult> {
  const plan = resolveTurboDownloadPlan(opts.sizeBytes);
  if (!plan) {
    throw new Error('当前设备或文件大小不支持极速下载，请改点普通「下载」按钮');
  }

  const isMobile = plan.isAndroid || plan.isIos;

  if (plan.mode === 'disk') {
    const res = await startMultiRangeDiskDownload({
      url: opts.url,
      fallbackUrl: opts.fallbackUrl,
      fallbackHealthy: opts.fallbackHealthy,
      stripeUrls: opts.stripeUrls,
      filename: opts.filename,
      concurrency: plan.concurrency,
      isAndroid: plan.isAndroid,
      signal: opts.signal,
      onOriginDegraded: opts.onOriginDegraded,
      onProgress: opts.onProgress,
    });
    return { ...res, mode: 'disk' };
  }

  if (plan.mode === 'opfs-auto' || plan.mode === 'opfs-manual') {
    let opfs: Awaited<ReturnType<typeof createOpfsDiskWriter>> | null = null;
    try {
      opfs = await createOpfsDiskWriter(opts.sizeBytes);
      const res = await runMultiRangeDownloadToWriter({
        url: opts.url,
        fallbackUrl: opts.fallbackUrl,
        fallbackHealthy: opts.fallbackHealthy,
        stripeUrls: opts.stripeUrls,
        writer: opfs.writer,
        concurrency: plan.concurrency,
        isMobile,
        maxTotalBytes: plan.maxTotalBytes,
        signal: opts.signal,
        onOriginDegraded: opts.onOriginDegraded,
        onProgress: opts.onProgress,
      });
      if (res.status !== 'completed') {
        await opfs.cleanup();
        return { ...res, mode: plan.mode };
      }
      const blob = opfs.getBlob();
      if (!blob) {
        await opfs.cleanup();
        throw new Error('未能读取 OPFS 沙盒缓存文件，请改点普通「下载」按钮');
      }
      return {
        ...res,
        mode: plan.mode,
        blob,
        cleanup: opfs.cleanup,
      };
    } catch (err) {
      if (opfs) {
        await opfs.cleanup().catch(() => {});
      }
      const isOpfsRecoverable =
        err instanceof OpfsUnavailableError || err instanceof OpfsQuotaError;
      if (isOpfsRecoverable) {
        logClientEvent(
          'warn',
          'download',
          `OPFS 沙盒不可用或空间受限，尝试降级写入策略 (${err instanceof Error ? err.name : 'Error'})`,
          { meta: { sizeBytes: opts.sizeBytes, planMode: plan.mode } },
        );
        // 1. Silent downgrade to RAM-bounded memory mode when file fits safely in browser RAM ceiling
        if (opts.sizeBytes > 0 && opts.sizeBytes <= plan.memoryFallbackMaxBytes) {
          const fallbackMode: TurboDownloadMode =
            plan.mode === 'opfs-manual' ? 'memory-manual' : 'memory-auto';
          const mem = createMemoryBlobWriter();
          const res = await runMultiRangeDownloadToWriter({
            url: opts.url,
            fallbackUrl: opts.fallbackUrl,
            fallbackHealthy: opts.fallbackHealthy,
            stripeUrls: opts.stripeUrls,
            writer: mem.writer,
            concurrency: plan.concurrency,
            isMobile,
            maxTotalBytes: plan.memoryFallbackMaxBytes,
            signal: opts.signal,
            onOriginDegraded: opts.onOriginDegraded,
            onProgress: opts.onProgress,
          });
          if (res.status !== 'completed') {
            return { ...res, mode: fallbackMode };
          }
          const blob = mem.getBlob();
          if (!blob) {
            throw new Error('未能组装下载文件，请改点普通「下载」按钮');
          }
          return { ...res, mode: fallbackMode, blob };
        }
        // 2. If browser supports File System Access API (`showSaveFilePicker`, e.g. Android Chrome), downgrade to disk streaming
        const hints = detectRuntimeHints();
        if (hints?.hasSavePicker) {
          const res = await startMultiRangeDiskDownload({
            url: opts.url,
            fallbackUrl: opts.fallbackUrl,
            fallbackHealthy: opts.fallbackHealthy,
            stripeUrls: opts.stripeUrls,
            filename: opts.filename,
            concurrency: plan.concurrency,
            isAndroid: plan.isAndroid,
            signal: opts.signal,
            onOriginDegraded: opts.onOriginDegraded,
            onProgress: opts.onProgress,
          });
          return { ...res, mode: 'disk' };
        }
        if (err instanceof OpfsQuotaError) {
          throw err;
        }
        const limitMb = Math.round(plan.memoryFallbackMaxBytes / (1024 * 1024));
        throw new Error(
          `当前处于无痕浏览或沙盒存储受限，超过 ${limitMb} MB 的文件请切回普通标签页或改点普通「下载」`,
        );
      }
      throw err;
    }
  }

  const mem = createMemoryBlobWriter();
  const res = await runMultiRangeDownloadToWriter({
    url: opts.url,
    fallbackUrl: opts.fallbackUrl,
    fallbackHealthy: opts.fallbackHealthy,
    stripeUrls: opts.stripeUrls,
    writer: mem.writer,
    concurrency: plan.concurrency,
    isMobile,
    maxTotalBytes: plan.maxTotalBytes,
    signal: opts.signal,
    onOriginDegraded: opts.onOriginDegraded,
    onProgress: opts.onProgress,
  });
  if (res.status !== 'completed') {
    return { ...res, mode: plan.mode };
  }
  const blob = mem.getBlob();
  if (!blob) {
    throw new Error('未能组装下载文件，请改点普通「下载」按钮');
  }
  return {
    ...res,
    mode: plan.mode,
    blob,
  };
}
