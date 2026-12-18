import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Compass, Copy, Download, Share2, X, Zap } from 'lucide-react';
import type { AppleBrowserAdvice } from '../../../shared/in-app-browser';
import {
  resolveTurboDownloadPlan,
  sanitizePickerFilename,
  startAdaptiveTurboDownload,
  triggerBlobDownload,
  type MultiRangeProgress,
  type TurboDownloadMode,
  type TurboDownloadPlan,
} from '../../lib/multi-range-download';
import { markOriginUnhealthy } from '../../lib/download-accel';
import { logClientEvent } from '../../lib/logger';
import { sweepStaleOpfsTurboFiles } from '../../lib/opfs-download';

export type LocalDeliveryReceipt = 'writing' | 'saved' | 'ready' | 'export-triggered' | 'error';

export interface ReadyTurboBlob {
  id: string;
  name: string;
  url: string;
  blob: Blob;
  mimeType: string;
  totalBytes: number;
  avgSpeedText: string;
  mode: Exclude<TurboDownloadMode, 'disk'>;
  isIos: boolean;
  usedOpfs: boolean;
  deliveryState: LocalDeliveryReceipt;
  cleanup?: () => Promise<void>;
}

export interface ActiveTurboTask {
  id: string;
  name: string;
  plan: TurboDownloadPlan;
  stripeCount: number;
  progress: MultiRangeProgress | null;
}

export interface TurboNotice {
  tone: 'ok' | 'err';
  text: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return ` · 约剩余 ${Math.max(1, Math.round(seconds))} 秒`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return s > 0 ? ` · 约剩余 ${m} 分 ${s} 秒` : ` · 约剩余 ${m} 分钟`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h >= 2 ? ' · 线路较慢，正在自动优选切线…' : ` · 约剩余 ${h} 小时 ${m} 分`;
}

function guessShareMime(filename: string, rawMime?: string): string {
  const base = (rawMime || '').split(';')[0]!.trim().toLowerCase();
  if (base && base !== 'application/octet-stream') return base;
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot).toLowerCase() : '';
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
  };
  return map[ext] || 'application/octet-stream';
}

function canShareLocalFile(blob: Blob, filename: string, mimeType: string): boolean {
  if (typeof navigator === 'undefined' || typeof File === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const file = new File([blob], sanitizePickerFilename(filename), {
      type: guessShareMime(filename, mimeType),
    });
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

const OPFS_AUTO_CLEANUP_GRACE_MS = 90_000;

export function useTurboDownload() {
  const [task, setTask] = useState<ActiveTurboTask | null>(null);
  const [readyBlob, setReadyBlob] = useState<ReadyTurboBlob | null>(null);
  const [notice, setNotice] = useState<TurboNotice | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const cleanupRef = useRef<(() => Promise<void>) | null>(null);
  const activeAutoOpfsRef = useRef(false);

  const releaseBlobResources = useCallback((deferOpfsCleanup: boolean) => {
    const urlToRevoke = blobUrlRef.current;
    const cleanupFn = cleanupRef.current;
    const wasAutoOpfs = activeAutoOpfsRef.current;
    blobUrlRef.current = null;
    cleanupRef.current = null;
    activeAutoOpfsRef.current = false;

    if (deferOpfsCleanup && wasAutoOpfs) {
      // Do NOT immediately delete the backing OPFS temp file or revoke the Blob URL when
      // `opfs-auto` just kicked off a browser copy to Downloads (which can take several seconds
      // for 500 MB–2 GB videos). Schedule a deferred release; if the tab closes sooner,
      // `sweepStaleOpfsTurboFiles` will reclaim it safely.
      if (typeof window !== 'undefined' && (urlToRevoke || cleanupFn)) {
        window.setTimeout(() => {
          if (urlToRevoke) {
            try {
              URL.revokeObjectURL(urlToRevoke);
            } catch {
              /* ignore */
            }
          }
          if (cleanupFn) {
            void cleanupFn().catch(() => {});
          }
        }, OPFS_AUTO_CLEANUP_GRACE_MS);
      }
      return;
    }

    if (urlToRevoke) {
      try {
        URL.revokeObjectURL(urlToRevoke);
      } catch {
        /* ignore */
      }
    }
    if (cleanupFn) {
      void cleanupFn().catch(() => {});
    }
  }, []);

  const revokeActiveBlob = useCallback(() => {
    releaseBlobResources(false);
    setReadyBlob(null);
  }, [releaseBlobResources]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    releaseBlobResources(true);
    setReadyBlob(null);
    setNotice(null);
  }, [releaseBlobResources]);

  useEffect(() => {
    // Lazily clean up any orphaned OPFS temp files left over from previously closed tabs
    void sweepStaleOpfsTurboFiles();
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      releaseBlobResources(true);
    };
  }, [releaseBlobResources]);

  const start = useCallback(
    async (opts: {
      id: string;
      name: string;
      downloadUrl: string;
      fallbackUrl?: string;
      fallbackHealthy?: boolean;
      stripeUrls?: readonly string[];
      sizeBytes: number;
      mimeType?: string;
    }) => {
      if (abortRef.current) return;
      const plan = resolveTurboDownloadPlan(opts.sizeBytes);
      if (!plan) {
        setNotice({
          tone: 'err',
          text: '当前浏览器或文件体积暂不支持极速下载，请改点普通「下载」或复制直链。',
        });
        return;
      }

      releaseBlobResources(true);
      setReadyBlob(null);
      setNotice(null);

      const controller = new AbortController();
      abortRef.current = controller;
      const stripeCount = Math.max(1, opts.stripeUrls?.length ?? 1);
      setTask({ id: opts.id, name: opts.name, plan, stripeCount, progress: null });

      try {
        // Never include filenames or passcodes in diagnostic logs
        logClientEvent('info', 'download', `开始极速下载（${formatBytes(opts.sizeBytes)}）`, {
          meta: {
            mode: plan.mode,
            concurrency: plan.concurrency,
            stripeCount,
            sizeBytes: opts.sizeBytes,
            targets: (opts.stripeUrls ?? [opts.downloadUrl]).map((u) => {
              try {
                return new URL(u, window.location.origin).host;
              } catch {
                return 'origin';
              }
            }),
          },
        });
        const result = await startAdaptiveTurboDownload({
          url: opts.downloadUrl,
          fallbackUrl: opts.fallbackUrl,
          fallbackHealthy: opts.fallbackHealthy,
          stripeUrls: opts.stripeUrls,
          filename: opts.name,
          sizeBytes: opts.sizeBytes,
          signal: controller.signal,
          onOriginDegraded: (origin, reason) => {
            if (opts.fallbackHealthy !== false || stripeCount > 1) {
              markOriginUnhealthy(origin, reason);
            }
          },
          onProgress: (progress) => {
            setTask((prev) => (prev && prev.id === opts.id ? { ...prev, progress } : prev));
          },
        });

        if (result.status === 'completed') {
          const avgSec = Math.max(0.2, result.elapsedMs / 1000);
          const avgBps = Math.round(result.totalBytes / avgSec);
          const avgSpeedText = `${formatBytes(avgBps)}/s`;
          logClientEvent(
            'info',
            'download',
            `极速下载完成（均速 ${avgSpeedText}，用时 ${avgSec.toFixed(1)}s${result.usedFallbackUrl ? '，中途已切回主站' : ''}）`,
            {
              durationMs: result.elapsedMs,
              meta: {
                mode: result.mode,
                totalBytes: result.totalBytes,
                avgKbps: Math.round(avgBps / 1024),
                usedFallbackUrl: Boolean(result.usedFallbackUrl),
              },
            },
          );

          if (result.mode === 'disk') {
            setNotice({
              tone: 'ok',
              text: `已极速保存至本地：${opts.name}（平均 ${avgSpeedText}）`,
            });
          } else if (result.blob) {
            const url = URL.createObjectURL(result.blob);
            blobUrlRef.current = url;
            cleanupRef.current = result.cleanup ?? null;
            const isManual = result.mode === 'memory-manual' || result.mode === 'opfs-manual';
            const usedOpfs = result.mode === 'opfs-auto' || result.mode === 'opfs-manual';
            activeAutoOpfsRef.current = result.mode === 'opfs-auto';
            let deliveryState: LocalDeliveryReceipt = isManual ? 'ready' : 'export-triggered';
            if (!isManual) {
              try {
                triggerBlobDownload(url, opts.name);
              } catch {
                deliveryState = 'error';
              }
            }
            const nextReady: ReadyTurboBlob = {
              id: opts.id,
              name: opts.name,
              url,
              blob: result.blob,
              mimeType: opts.mimeType || '',
              totalBytes: result.totalBytes,
              avgSpeedText,
              mode: result.mode,
              isIos: plan.isIos,
              usedOpfs,
              deliveryState,
              cleanup: result.cleanup,
            };
            setReadyBlob(nextReady);
          }
        }
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        logClientEvent('error', 'download', `极速下载失败（${errText}）`, {
          meta: { mode: plan.mode, sizeBytes: opts.sizeBytes, error: errText },
          immediate: true,
        });
        setNotice({
          tone: 'err',
          text:
            err instanceof Error
              ? `${err.message}（可改点普通「下载」或复制直链）`
              : '多线程极速下载失败，请改用普通「下载」按钮',
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setTask(null);
      }
    },
    [releaseBlobResources],
  );

  return {
    task,
    readyBlob,
    notice,
    start,
    cancel,
    reset,
    clearReadyBlob: revokeActiveBlob,
    clearNotice: () => setNotice(null),
  };
}

export function TurboDownloadStatus({
  task,
  readyBlob,
  notice,
  onCancel,
  onClearReadyBlob,
  onClearNotice,
}: {
  task: ActiveTurboTask | null;
  readyBlob: ReadyTurboBlob | null;
  notice: TurboNotice | null;
  onCancel: () => void;
  onClearReadyBlob: () => void;
  onClearNotice: () => void;
}) {
  const [shareHint, setShareHint] = useState('');
  const [manualSaved, setManualSaved] = useState(false);
  const statusContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setShareHint('');
    setManualSaved(false);
  }, [readyBlob?.id, readyBlob?.url]);

  useEffect(() => {
    if (!task && !readyBlob) return;
    statusContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [task?.id, readyBlob?.id, readyBlob?.url]);

  const handleNativeShare = async () => {
    if (!readyBlob || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      return;
    }
    try {
      const file = new File([readyBlob.blob], sanitizePickerFilename(readyBlob.name), {
        type: guessShareMime(readyBlob.name, readyBlob.mimeType),
      });
      await navigator.share({ files: [file], title: readyBlob.name });
      setShareHint('已调起系统分享菜单');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setShareHint('请改点左侧「瞬间保存」按钮存入本地文件');
    }
  };

  const showIosShare = useMemo(
    () =>
      Boolean(
        readyBlob?.isIos && canShareLocalFile(readyBlob.blob, readyBlob.name, readyBlob.mimeType),
      ),
    [readyBlob],
  );

  if (!task && !readyBlob && !notice) return null;

  return (
    <div ref={statusContainerRef}>
      {task && (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 rounded-[14px] border border-accent/35 bg-paper px-4 py-3 text-[12.5px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 font-medium text-ink">
              <Zap className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate">
                {task.stripeCount >= 2 ? `${task.stripeCount} 节点聚合 · ` : ''}
                {task.plan.concurrency} 线程{task.plan.usesOpfs ? ' OPFS 沙盒直写' : '并发极速下载'}：{task.name}
              </span>
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-muted hover:text-ink"
            >
              取消
            </button>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-150"
              style={{ width: `${Math.max(2, task.progress?.percent ?? 2)}%` }}
            />
          </div>
          <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-muted">
            <span>
              {task.progress
                ? `${task.progress.percent.toFixed(1)}% · ${formatBytes(task.progress.downloadedBytes)} / ${formatBytes(task.progress.totalBytes)}`
                : task.plan.requiresSavePicker
                  ? task.plan.isAndroid
                    ? '请在弹出的系统目录中点右下角「保存」，随后自动启动并发直写…'
                    : '请在弹出的系统保存窗口中点击「保存」，随后自动启动并发直写…'
                  : '正在探测分片并建立多线程并发通道…'}
            </span>
            <span>
              {task.progress && task.progress.speedBytesPerSec > 0
                ? `${formatBytes(Math.round(task.progress.speedBytesPerSec))}/s${formatEta(task.progress.etaSeconds)}`
                : '正在连接…'}
            </span>
          </div>
          {(task.plan.isAndroid || task.plan.isIos) && (
            <p className="mt-1.5 mb-0 text-[11px] text-ink-muted">
              {task.plan.usesOpfs
                ? '正在通过 OPFS 闪存沙盒低内存直写，请保持浏览器前台亮屏，完成后即可瞬间保存并自动释放空间。'
                : '手机端并发加速期间请保持浏览器在前台亮屏，完成后即可立即落盘保存。'}
            </p>
          )}
        </div>
      )}

      {readyBlob && !task && (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 rounded-[14px] border border-accent/45 bg-accent/10 px-4 py-3 text-[12.5px]"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 font-medium text-ink">
                <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="break-all">
                  {readyBlob.deliveryState === 'error'
                    ? `自动保存被拦截，请手动保存：${readyBlob.name}`
                    : manualSaved
                      ? `已触发本地保存：${readyBlob.name}`
                      : readyBlob.mode === 'memory-manual' || readyBlob.mode === 'opfs-manual'
                        ? `本地缓存已就绪（待手动保存）：${readyBlob.name}`
                        : `正在导出到本地下载目录：${readyBlob.name}`}
                </span>
              </div>
              <p className="mt-1 mb-0 text-[11.5px] leading-relaxed text-ink-muted">
                体积 {formatBytes(readyBlob.totalBytes)} · 平均速度 {readyBlob.avgSpeedText}
                {readyBlob.usedOpfs ? ' · OPFS 闪存直写' : ''}。
                {readyBlob.deliveryState === 'error'
                  ? ' 浏览器拦截了自动触发保存，请轻点下方按钮重试落盘；或点「释放缓存」清空临时空间。'
                  : readyBlob.mode === 'memory-manual' || readyBlob.mode === 'opfs-manual'
                    ? ' 数据已在本地闪存就绪，轻点下方按钮即可保存；确认下载栏完成后再点「释放缓存」清空临时空间。'
                    : ' 已请求浏览器拷贝至系统下载目录，请等待下载栏显示完成再关闭页面；若未弹出可点下方「重新保存」，确认落盘后可点「释放缓存」。'}
              </p>
            </div>
            <button
              type="button"
              onClick={onClearReadyBlob}
              aria-label="释放本地下载缓存"
              title="释放本地下载缓存"
              className="shrink-0 rounded-full p-1 text-ink-muted hover:bg-surface hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <a
              href={readyBlob.url}
              download={sanitizePickerFilename(readyBlob.name)}
              onClick={() => setManualSaved(true)}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12px] font-medium text-cta-text hover:opacity-90"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {readyBlob.deliveryState === 'error'
                  ? '重试保存到本地'
                  : readyBlob.isIos
                    ? '瞬间保存到「文件」'
                    : readyBlob.mode === 'opfs-auto' || readyBlob.mode === 'memory-auto'
                      ? '重新保存到本地'
                      : '立即保存到本地'}
              </span>
            </a>
            {showIosShare && (
              <button
                type="button"
                onClick={() => void handleNativeShare()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12px] text-ink hover:border-accent"
              >
                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>存相册 / 分享</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClearReadyBlob}
              className="inline-flex min-h-[32px] items-center rounded-full px-2.5 text-[11.5px] text-ink-muted hover:text-ink"
            >
              释放缓存
            </button>
          </div>
          {shareHint && <p className="mt-1.5 mb-0 text-[11px] text-ink-muted">{shareHint}</p>}
        </div>
      )}

      {notice && !task && (
        <div
          role="status"
          className={`mt-4 flex items-center justify-between gap-2 rounded-[14px] border px-3.5 py-2.5 text-[12.5px] ${
            notice.tone === 'ok'
              ? 'border-accent/35 bg-accent/10 text-accent'
              : 'border-postmark/35 bg-surface text-postmark'
          }`}
        >
          <span className="min-w-0 flex-1 break-words">{notice.text}</span>
          <button
            type="button"
            onClick={onClearNotice}
            aria-label="关闭提示"
            className="shrink-0 opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

function fallbackExecCopyText(text: string): boolean {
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

function copyCurrentPageUrl(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  const href = window.location.href;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard
      .writeText(href)
      .then(() => true)
      .catch(() => fallbackExecCopyText(href));
  }
  return Promise.resolve(fallbackExecCopyText(href));
}

/**
 * Tailored browser recommendation card for Apple users (iOS third-party browsers
 * and macOS Safari) to guide them toward the fastest, most compatible browser.
 */
export function AppleBrowserRecommendCard({
  advice,
  hasLargeFiles = false,
}: {
  advice: AppleBrowserAdvice;
  hasLargeFiles?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  if (!advice.isMacSafari && !advice.isIosThirdParty && !(advice.isIos && hasLargeFiles)) {
    return null;
  }

  const handleCopy = async () => {
    if (await copyCurrentPageUrl()) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  return (
    <div className="mt-4 flex flex-wrap items-start justify-between gap-2.5 rounded-[14px] border border-accent/25 bg-paper/90 px-3.5 py-2.5 text-[12px] leading-relaxed text-ink-muted">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <Compass className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <p className="m-0">
          {advice.isMacSafari ? (
            <>
              <strong className="text-ink">苹果 Mac 推荐浏览器：</strong>
              当前 Safari 已支持 ≤ 2 GB OPFS 6 线程极速下载；如需对更大文件开启
              <strong className="text-ink">无上限零拷贝磁盘直写</strong>，推荐改用{' '}
              <strong className="text-ink">Chrome</strong> 或{' '}
              <strong className="text-ink">Edge</strong> 打开本页。
            </>
          ) : advice.isIosThirdParty ? (
            <>
              <strong className="text-ink">苹果设备推荐浏览器：</strong>
              当前为 {advice.browserLabel}，优先推荐使用系统自带{' '}
              <strong className="text-ink">Safari</strong>{' '}
              打开（支持 ≤ 1 GB OPFS 闪存极速下载并一键存入「文件 / 相册」）；下载超大视频需后台多线程加速时，推荐复制直链到{' '}
              <strong className="text-ink">Alook / 夸克 / Documents</strong>。
            </>
          ) : (
            <>
              <strong className="text-ink">苹果超大文件加速建议：</strong>
              超过 1 GB 的视频受 iPhone Safari 后台挂起与导出限制建议走原生下载；如需多线程锁屏后台满速，建议复制「直链」到{' '}
              <strong className="text-ink">Alook / 夸克 / Documents</strong>，或在 Mac 电脑使用{' '}
              <strong className="text-ink">Chrome / Edge</strong> 打开。
            </>
          )}
        </p>
      </div>
      {(advice.isMacSafari || advice.isIosThirdParty) && (
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:border-accent"
        >
          {copied ? (
            <Check className="h-3 w-3 text-accent" aria-hidden="true" />
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{copied ? '已复制本页链接' : '复制本页链接'}</span>
        </button>
      )}
    </div>
  );
}
