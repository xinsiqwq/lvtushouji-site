import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Cloud, HardDrive, Lock, Upload, X } from 'lucide-react';
import type { VaultFileRecord } from '../../../shared/types';
import type {
  VaultGrantBackendPreference,
  VaultStorageBackend,
} from '../../../shared/vault-upload-types';
import { apiFetch, apiJson } from '../../lib/api';
import { logClientEvent } from '../../lib/logger';
import { hashFileStreaming } from '../toolkit/shared/streaming-hash';

const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_CHUNK_RETRIES = 3;
const CHUNK_RETRY_DELAYS_MS = [600, 1500, 3000];
const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 413, 422]);

class NonRetryableUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableUploadError';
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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatTransferSpeed(bytesPerSec: number | null): string {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec < 1024 * 1024) {
    return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `约 ${rounded} 秒`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins < 60) return secs > 0 ? `约 ${mins} 分 ${secs} 秒` : `约 ${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `约 ${hours} 小时 ${remMins} 分`;
}

function backendLabel(backend: VaultStorageBackend): string {
  return backend === 'gdrive' ? '谷歌云盘' : 'R2 密匣';
}

const BACKEND_PICKER_OPTIONS: ReadonlyArray<{
  value: VaultGrantBackendPreference;
  label: string;
}> = [
  { value: 'auto', label: '跟随全局' },
  { value: 'gdrive', label: '谷歌云盘' },
  { value: 'r2', label: 'R2 密匣' },
];

export type VaultUploaderProps = {
  onUploaded: (file: VaultFileRecord) => void;
  mode?: 'admin' | 'user';
  storageBackend?: VaultGrantBackendPreference;
  allowBackendPicker?: boolean;
  gdriveReady?: boolean;
  maxFileBytes?: number;
  remainingBytes?: number;
  disabled?: boolean;
  disabledReason?: string;
};

export function VaultUploader({
  onUploaded,
  mode = 'admin',
  storageBackend,
  allowBackendPicker = false,
  gdriveReady,
  maxFileBytes,
  remainingBytes,
  disabled = false,
  disabledReason,
}: VaultUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);
  const mountedRef = useRef(true);
  const fileInputId = useId();
  const backendGroupId = useId();

  const [selectedBackend, setSelectedBackend] = useState<VaultGrantBackendPreference>(
    storageBackend ?? 'auto',
  );
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [progress, setProgress] = useState(0);
  const [chunkProgress, setChunkProgress] = useState<{ done: number; total: number } | null>(null);
  const [speedBps, setSpeedBps] = useState<number | null>(null);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [activeBackend, setActiveBackend] = useState<VaultStorageBackend | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    if (storageBackend !== undefined && !uploading) {
      setSelectedBackend(storageBackend);
    }
  }, [storageBackend, uploading]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const handleCancel = async () => {
    cancelledRef.current = true;
    abortControllerRef.current?.abort();
    const uploadId = activeUploadIdRef.current;
    activeUploadIdRef.current = null;
    if (uploadId) {
      await apiFetch(`/api/vault/uploads/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
    if (!mountedRef.current) return;
    setUploading(false);
    setFileName('');
    setFileSize(0);
    setProgress(0);
    setChunkProgress(null);
    setSpeedBps(null);
    setEtaSeconds(null);
    setActiveBackend(null);
    setStatusMessage('已取消本次分片上传。');
  };

  const uploadSingleFile = async (file: File) => {
    if (disabled) {
      setErrorMessage(disabledReason || '当前暂不可上传文件。');
      setStatusMessage('');
      return;
    }
    if (file.size <= 0) {
      setErrorMessage('不能上传 0 字节空文件。');
      setStatusMessage('');
      return;
    }
    if (
      typeof maxFileBytes === 'number' &&
      Number.isFinite(maxFileBytes) &&
      maxFileBytes > 0 &&
      file.size > maxFileBytes
    ) {
      setErrorMessage(
        `所选文件体积（${formatBytes(file.size)}）超过单文件上限（${formatBytes(maxFileBytes)}），上传已拦截。`,
      );
      setStatusMessage('');
      return;
    }
    if (
      typeof remainingBytes === 'number' &&
      Number.isFinite(remainingBytes) &&
      remainingBytes >= 0 &&
      file.size > remainingBytes
    ) {
      setErrorMessage(
        `所选文件体积（${formatBytes(file.size)}）超过当前剩余可用容量（${formatBytes(remainingBytes)}），请先清理旧文件或申请扩容。`,
      );
      setStatusMessage('');
      return;
    }

    cancelledRef.current = false;
    setUploading(true);
    setFileName(file.name);
    setFileSize(file.size);
    setProgress(0);
    setChunkProgress(null);
    setSpeedBps(null);
    setEtaSeconds(null);
    setActiveBackend(null);
    setErrorMessage('');
    setStatusMessage('正在计算校验摘要……');

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const isTaskCancelled = () =>
      cancelledRef.current || controller.signal.aborted || !mountedRef.current;

    try {
      const hashResult = await hashFileStreaming(file, {
        algorithms: ['sha256'],
        signal: controller.signal,
        onProgress: (pct) => {
          if (!isTaskCancelled()) {
            setStatusMessage(`正在流式计算 SHA-256 校验摘要（${pct}%）……`);
          }
        },
      });
      if (isTaskCancelled()) return;

      const sha256 = hashResult.sha256!;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const partSizes = Array.from({ length: totalChunks }, (_, idx) => {
        const start = idx * CHUNK_SIZE;
        return Math.min(file.size, start + CHUNK_SIZE) - start;
      });

      const shouldSendBackend = allowBackendPicker || storageBackend !== undefined;
      const initPayload: Record<string, unknown> = {
        name: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        sha256,
        totalChunks,
      };
      if (shouldSendBackend) {
        initPayload.storageBackend = selectedBackend;
      }

      const initData = await apiJson<{
        uploadId: string;
        fileId: string;
        chunkSize?: number;
        resumed?: boolean;
        receivedChunks?: number[];
        storageBackend?: VaultStorageBackend;
        uploadedOffset?: number;
      }>('/api/vault/uploads/init', {
        method: 'POST',
        signal: controller.signal,
        json: initPayload,
      });
      if (isTaskCancelled()) {
        if (initData?.uploadId) {
          void apiFetch(`/api/vault/uploads/${encodeURIComponent(initData.uploadId)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
        return;
      }

      activeUploadIdRef.current = initData.uploadId;
      const resolvedBackend: VaultStorageBackend =
        initData.storageBackend === 'gdrive' ? 'gdrive' : 'r2';
      setActiveBackend(resolvedBackend);

      const completed = new Set<number>(
        Array.isArray(initData.receivedChunks)
          ? initData.receivedChunks.filter(
              (idx) => Number.isInteger(idx) && idx >= 0 && idx < totalChunks,
            )
          : [],
      );
      let completedBytes = 0;
      for (const idx of completed) {
        completedBytes += partSizes[idx] ?? 0;
      }

      setChunkProgress({ done: completed.size, total: totalChunks });
      if (initData.resumed && completed.size > 0) {
        setProgress(Math.min(99, Math.round((completedBytes / file.size) * 100)));
        setStatusMessage(
          `检测到上次未完成任务，已从第 ${Math.min(completed.size + 1, totalChunks)} / ${totalChunks} 片续传至${backendLabel(resolvedBackend)}……`,
        );
      }

      const sessionStartMs = performance.now();
      let sessionSentBytes = 0;

      // Sequential chunk loop (required by GDrive resumable uploads and reliable for R2)
      for (let i = 0; i < totalChunks; i += 1) {
        if (isTaskCancelled()) return;
        if (completed.has(i)) continue;

        const start = i * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const sliceBuf = await file.slice(start, end).arrayBuffer();
        if (isTaskCancelled()) return;

        let chunkSha256 = '';
        if (typeof crypto !== 'undefined' && crypto.subtle) {
          try {
            const digest = await crypto.subtle.digest('SHA-256', sliceBuf);
            chunkSha256 = Array.from(new Uint8Array(digest), (b) =>
              b.toString(16).padStart(2, '0'),
            ).join('');
          } catch {
            chunkSha256 = '';
          }
        }

        let chunkOk = false;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES && !isTaskCancelled(); attempt += 1) {
          try {
            if (mountedRef.current) {
              setStatusMessage(
                attempt === 0
                  ? `正在上传分片 ${i + 1} / ${totalChunks} 至${backendLabel(resolvedBackend)}……`
                  : `正在重试分片 ${i + 1} / ${totalChunks}（第 ${attempt} 次重试）……`,
              );
            }
            const res = await apiFetch(
              `/api/vault/uploads/${encodeURIComponent(initData.uploadId)}/chunk`,
              {
                method: 'PUT',
                signal: controller.signal,
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-Chunk-Index': String(i),
                  ...(chunkSha256 ? { 'X-Chunk-SHA256': chunkSha256 } : {}),
                },
                body: sliceBuf,
              },
            );
            if (!res.ok) {
              const errData = (await res.json().catch(() => null)) as { error?: string } | null;
              const message = errData?.error || `分片上传失败 (${res.status})`;
              if (NON_RETRYABLE_STATUSES.has(res.status)) {
                throw new NonRetryableUploadError(message);
              }
              throw new Error(message);
            }
            completed.add(i);
            const chunkBytes = end - start;
            completedBytes += chunkBytes;
            sessionSentBytes += chunkBytes;
            chunkOk = true;
            if (mountedRef.current) {
              const elapsedSec = Math.max(0.05, (performance.now() - sessionStartMs) / 1000);
              const currentSpeed = sessionSentBytes / elapsedSec;
              const remainingTransferBytes = Math.max(0, file.size - completedBytes);
              setSpeedBps(currentSpeed);
              setEtaSeconds(currentSpeed > 0 ? remainingTransferBytes / currentSpeed : null);
              setChunkProgress({ done: completed.size, total: totalChunks });
              setProgress(Math.min(100, Math.round((completedBytes / file.size) * 100)));
            }
            break;
          } catch (err) {
            if (isTaskCancelled() || (err instanceof DOMException && err.name === 'AbortError')) {
              return;
            }
            if (err instanceof NonRetryableUploadError) {
              throw err;
            }
            lastErr = err;
            if (attempt < MAX_CHUNK_RETRIES) {
              const delayMs =
                CHUNK_RETRY_DELAYS_MS[Math.min(attempt, CHUNK_RETRY_DELAYS_MS.length - 1)]!;
              await sleepAbortable(delayMs, controller.signal);
            }
          }
        }

        if (!chunkOk) {
          throw lastErr instanceof Error ? lastErr : new Error('分片上传失败');
        }
      }

      if (isTaskCancelled()) return;
      if (mountedRef.current) {
        setStatusMessage(`正在核验并归档至${backendLabel(resolvedBackend)}……`);
      }
      const done = await apiJson<{ file: VaultFileRecord }>(
        `/api/vault/uploads/${encodeURIComponent(initData.uploadId)}/complete`,
        {
          method: 'POST',
          signal: controller.signal,
          json: { partSizes },
        },
      );
      if (!mountedRef.current) return;

      const finalBackend: VaultStorageBackend =
        done.file.storageBackend === 'gdrive' || done.file.r2Key?.startsWith('gdrive://')
          ? 'gdrive'
          : resolvedBackend;

      activeUploadIdRef.current = null;
      setUploading(false);
      setProgress(100);
      setEtaSeconds(null);
      setActiveBackend(finalBackend);
      setStatusMessage(`已存至${backendLabel(finalBackend)}：${done.file.name}`);
      logClientEvent('info', 'vault', '密匣分片上传完成', {
        meta: { sizeBytes: file.size, totalChunks, backend: finalBackend, mode },
      });
      onUploaded(done.file);
    } catch (err) {
      if (isTaskCancelled() || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      logClientEvent(
        'error',
        'vault',
        `密匣分片上传失败：${err instanceof Error ? err.message : '未知错误'}`,
        {
          meta: { sizeBytes: file.size, mode },
        },
      );
      if (!mountedRef.current) return;
      setUploading(false);
      setSpeedBps(null);
      setEtaSeconds(null);
      setErrorMessage(err instanceof Error ? err.message : '上传未能完成');
      setStatusMessage('');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  };

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (!file || uploading) return;
    void uploadSingleFile(file);
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    handleFiles(event.target.files);
    event.target.value = '';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled || uploading) return;
    handleFiles(event.dataTransfer.files);
  };

  const previewTargetBackend: VaultStorageBackend | null =
    activeBackend ??
    (selectedBackend === 'gdrive'
      ? gdriveReady === false
        ? 'r2'
        : 'gdrive'
      : selectedBackend === 'r2'
        ? 'r2'
        : gdriveReady === true
          ? 'gdrive'
          : gdriveReady === false
            ? 'r2'
            : null);

  const speedLabel = formatTransferSpeed(speedBps);
  const etaLabel = formatEta(etaSeconds);
  const hasLimitHint =
    (typeof maxFileBytes === 'number' && maxFileBytes > 0) ||
    (typeof remainingBytes === 'number' && remainingBytes >= 0);

  return (
    <div className="rounded-[20px] border border-dashed border-hairline-strong bg-surface p-5">
      {/* Top Backend Picker / Capability Row */}
      {(allowBackendPicker || gdriveReady !== undefined || activeBackend !== null) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline pb-3.5">
          {allowBackendPicker ? (
            <div className="flex flex-wrap items-center gap-2">
              <span id={backendGroupId} className="text-[12px] font-medium text-ink-muted">
                上传目标
              </span>
              <div
                role="radiogroup"
                aria-labelledby={backendGroupId}
                className="inline-flex flex-wrap items-center gap-1 rounded-full border border-hairline bg-page p-0.5"
              >
                {BACKEND_PICKER_OPTIONS.map((opt) => {
                  const active = selectedBackend === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={uploading || disabled}
                      onClick={() => setSelectedBackend(opt.value)}
                      className={[
                        'min-h-[28px] rounded-full px-3 text-[12px] font-medium transition-colors disabled:opacity-50',
                        active
                          ? 'bg-cta-bg text-cta-text'
                          : 'text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="text-[12px] font-medium text-ink-muted">
              {mode === 'user' ? '个人密匣分片上传' : '密匣分片上传'}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {gdriveReady !== undefined && (
              <span
                className={[
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium',
                  gdriveReady
                    ? 'border-accent/30 bg-accent/10 text-accent'
                    : 'border-hairline bg-page text-ink-muted',
                ].join(' ')}
              >
                {gdriveReady ? (
                  <>
                    <Cloud className="h-3 w-3" aria-hidden="true" />
                    <span>谷歌云盘写入就绪</span>
                  </>
                ) : (
                  <>
                    <HardDrive className="h-3 w-3" aria-hidden="true" />
                    <span>R2 密匣兜底</span>
                  </>
                )}
              </span>
            )}

            {previewTargetBackend && (
              <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink">
                {previewTargetBackend === 'gdrive' ? (
                  <Cloud className="h-3 w-3 text-accent" aria-hidden="true" />
                ) : (
                  <HardDrive className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                )}
                <span>
                  {activeBackend ? '当前落盘：' : '预计落盘：'}
                  {backendLabel(previewTargetBackend)}
                </span>
              </span>
            )}
          </div>
        </div>
      )}

      {disabled && (
        <div
          role="status"
          className="mb-3 flex items-center gap-2 rounded-[12px] border border-postmark/30 bg-paper px-3.5 py-2.5 text-[12.5px] text-postmark"
        >
          <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{disabledReason || '当前暂不可上传文件。'}</span>
        </div>
      )}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled && !uploading) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        aria-disabled={disabled || uploading}
        className={[
          'flex flex-col items-center justify-center rounded-[14px] px-4 py-6 text-center transition-colors',
          dragging && !disabled ? 'bg-surface-hover' : '',
          disabled ? 'opacity-65' : '',
        ].join(' ')}
      >
        <Upload className="mb-2 h-5 w-5 text-ink-muted" aria-hidden="true" />
        <p className="m-0 mb-1.5 text-[14px] font-medium text-ink">
          {mode === 'user'
            ? '拖拽文件到此处，或选择文件分片上传至个人密匣'
            : '拖拽文件到此处分片上传至私密密匣'}
        </p>

        {hasLimitHint && (
          <p className="tabular-nums-mono m-0 mb-4 text-[12px] text-ink-muted">
            {typeof maxFileBytes === 'number' && maxFileBytes > 0
              ? `单文件上限 ${formatBytes(maxFileBytes)}`
              : ''}
            {typeof maxFileBytes === 'number' &&
            maxFileBytes > 0 &&
            typeof remainingBytes === 'number' &&
            remainingBytes >= 0
              ? ' · '
              : ''}
            {typeof remainingBytes === 'number' && remainingBytes >= 0
              ? `当前剩余可用 ${formatBytes(remainingBytes)}`
              : ''}
          </p>
        )}

        {!hasLimitHint && <div className="mb-3.5" />}

        <input
          id={fileInputId}
          ref={inputRef}
          type="file"
          disabled={disabled || uploading}
          aria-label="选择要上传至密匣的文件"
          onChange={handleChange}
          className="sr-only"
        />

        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => inputRef.current?.click()}
            className="min-h-[38px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text transition-opacity disabled:opacity-50"
          >
            {uploading ? '分片上传中…' : '选择文件分片上传'}
          </button>

          {uploading && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-full bg-surface-hover px-4 text-[13px] font-medium text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>取消上传</span>
            </button>
          )}
        </div>
      </div>

      {uploading && (
        <div className="mt-4 rounded-[14px] border border-hairline bg-paper px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-muted">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate font-medium text-ink">{fileName}</span>
              {fileSize > 0 && (
                <span className="tabular-nums-mono shrink-0 text-[11.5px]">
                  {formatBytes(fileSize)}
                </span>
              )}
              {activeBackend && (
                <span
                  className={[
                    'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                    activeBackend === 'gdrive'
                      ? 'bg-accent/15 text-accent'
                      : 'bg-surface text-ink-muted',
                  ].join(' ')}
                >
                  {activeBackend === 'gdrive' ? (
                    <Cloud className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <HardDrive className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{backendLabel(activeBackend)}</span>
                </span>
              )}
            </div>
            <span className="tabular-nums-mono font-medium text-ink">{progress}%</span>
          </div>

          <div
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`正在上传 ${fileName}`}
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-page"
          >
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>

          <div className="tabular-nums-mono mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11.5px] text-ink-muted">
            <span>
              {chunkProgress
                ? `分片 ${chunkProgress.done} / ${chunkProgress.total}`
                : '正在初始化分片…'}
            </span>
            <span className="flex flex-wrap items-center gap-x-3">
              {speedLabel && <span className="text-ink">{speedLabel}</span>}
              {etaLabel && <span>预计剩余 {etaLabel}</span>}
            </span>
          </div>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-muted"
        >
          {!uploading && activeBackend && (
            <span
              className={[
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                activeBackend === 'gdrive'
                  ? 'bg-accent/15 text-accent'
                  : 'bg-paper text-ink-muted',
              ].join(' ')}
            >
              {activeBackend === 'gdrive' ? (
                <Cloud className="h-3 w-3" aria-hidden="true" />
              ) : (
                <HardDrive className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{backendLabel(activeBackend)}</span>
            </span>
          )}
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <p role="alert" className="mt-3 mb-0 text-[12.5px] text-postmark">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
