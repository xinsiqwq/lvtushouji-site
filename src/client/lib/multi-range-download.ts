import { detectInAppBrowser } from '../../shared/in-app-browser';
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
const SMALL_CHUNK_BYTES = 4 * 1024 * 1024;
const LARGE_CHUNK_BYTES = 6 * 1024 * 1024;
const LARGE_FILE_THRESHOLD_BYTES = 400 * 1024 * 1024;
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

export function parseTotalSizeFromContentRange(header: string | null): number | null {
  if (!header) return null;
  const m = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  const total = Number(m[1]);
  return Number.isSafeInteger(total) && total > 0 ? total : null;
}

export function pickChunkSizeBytes(totalBytes: number): number {
  return totalBytes >= LARGE_FILE_THRESHOLD_BYTES ? LARGE_CHUNK_BYTES : SMALL_CHUNK_BYTES;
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
  writer: DiskWriter;
  signal?: AbortSignal;
  concurrency?: number;
  chunkSizeBytes?: number;
  maxTotalBytes?: number;
  maxRetries?: number;
  retryDelaysMs?: readonly number[];
  slowFailoverBytesPerSec?: number;
  slowFailoverWindowMs?: number;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: MultiRangeProgress) => void;
}): Promise<MultiRangeDownloadResult> {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const internalAbort = new AbortController();
  const startedAt = Date.now();
  let activeUrl = opts.url;
  let usedFallbackUrl = false;

  const switchToFallbackUrl = (): boolean => {
    if (!usedFallbackUrl && opts.fallbackUrl && opts.fallbackUrl !== activeUrl) {
      activeUrl = opts.fallbackUrl;
      usedFallbackUrl = true;
      return true;
    }
    return false;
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
  const safeAbortWriter = async () => {
    if (writerFinished) return;
    writerFinished = true;
    await opts.writer.abort().catch(() => {});
  };

  try {
    // 1. Authoritative 1-byte Range probe (with transient retry + automatic accel-origin failover)
    let totalBytes: number | null = null;
    for (let probeAttempt = 0; probeAttempt <= 2; probeAttempt += 1) {
      try {
        const probeRes = await fetchFn(activeUrl, {
          method: 'GET',
          credentials: resolveFetchCredentials(activeUrl),
          headers: { Range: 'bytes=0-0' },
          signal: internalAbort.signal,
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

        const parsed = parseTotalSizeFromContentRange(probeRes.headers.get('content-range'));
        await probeRes.body?.cancel().catch(() => {});
        if (!parsed) {
          throw new NonRetryableDownloadError('无法获取文件总大小，请使用普通「下载」按钮');
        }
        totalBytes = parsed;
        break;
      } catch (err) {
        if (
          internalAbort.signal.aborted ||
          err instanceof NonRetryableDownloadError ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          throw err;
        }
        // If an acceleration origin failed on first probe, seamlessly switch to primary fallbackUrl!
        if (switchToFallbackUrl()) {
          continue;
        }
        if (probeAttempt >= 2) {
          throw err;
        }
        await sleepAbortable(600 * (probeAttempt + 1), internalAbort.signal);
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

    const chunkSizeBytes = opts.chunkSizeBytes ?? pickChunkSizeBytes(totalBytes);
    const chunks = buildChunkPlan(totalBytes, chunkSizeBytes);
    const concurrency = Math.max(1, Math.min(opts.concurrency ?? DEFAULT_CONCURRENCY, chunks.length));
    const maxRetries = Math.max(0, opts.maxRetries ?? DEFAULT_MAX_RETRIES);
    const retryDelays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;

    // 2. Serialized disk write queue — FileSystemWritableFileStream does not allow concurrent writes
    let writeChain: Promise<void> = Promise.resolve();
    const enqueueWrite = (position: number, data: Uint8Array): Promise<void> => {
      const next = writeChain.then(() => {
        if (internalAbort.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        return opts.writer.write(position, data);
      });
      // Keep the chain alive even if an error occurs while propagating rejection to caller
      writeChain = next.catch(() => {});
      return next;
    };

    // 3. Sliding-window speed, throttled progress reporter, and slow-accel auto-failover
    let downloadedBytes = 0;
    let completedChunks = 0;
    let activeWorkers = 0;
    let lastEmitAt = 0;
    const transferStartedAt = Date.now();
    const slowFailoverBytesPerSec = opts.slowFailoverBytesPerSec ?? 350 * 1024;
    const slowFailoverWindowMs = opts.slowFailoverWindowMs ?? 4_500;
    const progressThrottleMs = Math.min(180, Math.max(20, slowFailoverWindowMs));
    const speedSamples: Array<{ t: number; bytes: number }> = [{ t: transferStartedAt, bytes: 0 }];

    const evaluateSpeedAndProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < progressThrottleMs) return;
      lastEmitAt = now;

      speedSamples.push({ t: now, bytes: downloadedBytes });
      while (speedSamples.length > 2 && now - speedSamples[0]!.t > 3_500) {
        speedSamples.shift();
      }
      const oldest = speedSamples[0]!;
      const dtSec = Math.max(0.2, (now - oldest.t) / 1000);
      const speedBytesPerSec = Math.max(0, (downloadedBytes - oldest.bytes) / dtSec);

      // If an acceleration origin crawls below threshold after warmup, seamlessly switch remaining chunks to primary
      if (
        !usedFallbackUrl &&
        opts.fallbackUrl &&
        opts.fallbackUrl !== activeUrl &&
        slowFailoverBytesPerSec > 0 &&
        downloadedBytes < totalBytes &&
        now - transferStartedAt >= slowFailoverWindowMs &&
        speedBytesPerSec < slowFailoverBytesPerSec
      ) {
        switchToFallbackUrl();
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

    emitProgress(true);

    // 4. Shared chunk work queue across N concurrent workers
    let nextIdx = 0;
    let fatalError: unknown = null;

    const downloadSingleChunk = async (chunk: ChunkSpec): Promise<Uint8Array> => {
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (internalAbort.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        let chunkBytesCounted = 0;
        try {
          const res = await fetchFn(activeUrl, {
            method: 'GET',
            credentials: resolveFetchCredentials(activeUrl),
            headers: { Range: `bytes=${chunk.start}-${chunk.end}` },
            signal: internalAbort.signal,
          });

          if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
            const msg = await readErrorMessage(res, '下载票据已失效或被撤销，请重新提取');
            throw new NonRetryableDownloadError(msg);
          }
          if (res.status !== 206) {
            await res.body?.cancel().catch(() => {});
            throw new Error(`分片响应状态异常 (${res.status})`);
          }

          const out = new Uint8Array(chunk.size);
          let offset = 0;

          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                if (offset + value.byteLength > chunk.size) {
                  throw new Error('分片长度超出预期范围');
                }
                out.set(value, offset);
                offset += value.byteLength;
                downloadedBytes += value.byteLength;
                chunkBytesCounted += value.byteLength;
                emitProgress(false);
              }
            } finally {
              reader.releaseLock();
            }
          } else {
            const ab = await res.arrayBuffer();
            if (ab.byteLength !== chunk.size) {
              throw new Error(`分片字节长度不完整 (${ab.byteLength}/${chunk.size})`);
            }
            out.set(new Uint8Array(ab), 0);
            offset = ab.byteLength;
            downloadedBytes += ab.byteLength;
            chunkBytesCounted += ab.byteLength;
            emitProgress(false);
          }

          if (offset !== chunk.size) {
            throw new Error(`分片连接提前中断 (${offset}/${chunk.size})`);
          }
          return out;
        } catch (err) {
          if (chunkBytesCounted > 0) {
            downloadedBytes = Math.max(0, downloadedBytes - chunkBytesCounted);
            emitProgress(false);
          }
          if (
            internalAbort.signal.aborted ||
            err instanceof NonRetryableDownloadError ||
            (err instanceof DOMException && err.name === 'AbortError') ||
            attempt >= maxRetries
          ) {
            throw err;
          }
          // Immediately fail over from a failing acceleration origin to primary fallbackUrl on first error
          const switchedNow = switchToFallbackUrl();
          const delayMs = switchedNow
            ? Math.min(150, retryDelays[0] ?? 150)
            : (retryDelays[Math.min(attempt, retryDelays.length - 1)] ?? 2000);
          await sleepAbortable(delayMs, internalAbort.signal);
        }
      }
      throw new Error('分片重试次数耗尽');
    };

    const worker = async () => {
      activeWorkers += 1;
      try {
        while (!fatalError && !internalAbort.signal.aborted) {
          const idx = nextIdx;
          if (idx >= chunks.length) break;
          nextIdx += 1;
          const chunk = chunks[idx]!;
          const data = await downloadSingleChunk(chunk);
          await enqueueWrite(chunk.start, data);
          completedChunks += 1;
          emitProgress(false);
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

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    await writeChain;

    if (opts.signal?.aborted) {
      await safeAbortWriter();
      return { status: 'cancelled', totalBytes, elapsedMs: Date.now() - startedAt };
    }
    if (fatalError) {
      throw fatalError;
    }
    if (completedChunks !== chunks.length) {
      throw new Error(`下载未完整结束 (${completedChunks}/${chunks.length} 分片)`);
    }

    writerFinished = true;
    await opts.writer.close();
    emitProgress(true);
    return {
      status: 'completed',
      totalBytes,
      elapsedMs: Date.now() - startedAt,
      usedFallbackUrl,
    };
  } catch (err) {
    await safeAbortWriter();
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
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
  filename: string;
  concurrency?: number;
  isAndroid?: boolean;
  signal?: AbortSignal;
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
    writer,
    concurrency: opts.concurrency,
    signal: opts.signal,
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
  filename: string;
  sizeBytes: number;
  signal?: AbortSignal;
  onProgress?: (progress: MultiRangeProgress) => void;
}): Promise<AdaptiveTurboDownloadResult> {
  const plan = resolveTurboDownloadPlan(opts.sizeBytes);
  if (!plan) {
    throw new Error('当前设备或文件大小不支持极速下载，请改点普通「下载」按钮');
  }

  if (plan.mode === 'disk') {
    const res = await startMultiRangeDiskDownload({
      url: opts.url,
      fallbackUrl: opts.fallbackUrl,
      filename: opts.filename,
      concurrency: plan.concurrency,
      isAndroid: plan.isAndroid,
      signal: opts.signal,
      onProgress: opts.onProgress,
    });
    return { ...res, mode: 'disk' };
  }

  if (plan.mode === 'opfs-auto' || plan.mode === 'opfs-manual') {
    try {
      const opfs = await createOpfsDiskWriter(opts.sizeBytes);
      const res = await runMultiRangeDownloadToWriter({
        url: opts.url,
        fallbackUrl: opts.fallbackUrl,
        writer: opfs.writer,
        concurrency: plan.concurrency,
        maxTotalBytes: plan.maxTotalBytes,
        signal: opts.signal,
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
      if (err instanceof OpfsQuotaError) {
        throw err;
      }
      if (err instanceof OpfsUnavailableError) {
        // Silent downgrade on Safari Private Browsing or restricted WebViews
        if (opts.sizeBytes > 0 && opts.sizeBytes <= plan.memoryFallbackMaxBytes) {
          const fallbackMode: TurboDownloadMode =
            plan.mode === 'opfs-manual' ? 'memory-manual' : 'memory-auto';
          const mem = createMemoryBlobWriter();
          const res = await runMultiRangeDownloadToWriter({
            url: opts.url,
            fallbackUrl: opts.fallbackUrl,
            writer: mem.writer,
            concurrency: plan.concurrency,
            maxTotalBytes: plan.memoryFallbackMaxBytes,
            signal: opts.signal,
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
    writer: mem.writer,
    concurrency: plan.concurrency,
    maxTotalBytes: plan.maxTotalBytes,
    signal: opts.signal,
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
