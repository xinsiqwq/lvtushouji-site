import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Upload, X } from 'lucide-react';
import type { VaultFileRecord } from '../../../shared/types';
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

type VaultUploaderProps = {
  onUploaded: (file: VaultFileRecord) => void;
};

export function VaultUploader({ onUploaded }: VaultUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);
  const mountedRef = useRef(true);

  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileName, setFileName] = useState('');
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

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
    setProgress(0);
    setStatusMessage('已取消本次分片上传。');
  };

  const uploadSingleFile = async (file: File) => {
    if (file.size <= 0) {
      setErrorMessage('不能上传 0 字节空文件。');
      setStatusMessage('');
      return;
    }
    cancelledRef.current = false;
    setUploading(true);
    setFileName(file.name);
    setProgress(0);
    setErrorMessage('');
    setStatusMessage('正在计算校验摘要……');

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const isTaskCancelled = () => cancelledRef.current || controller.signal.aborted || !mountedRef.current;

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

      const initData = await apiJson<{
        uploadId: string;
        fileId: string;
        resumed?: boolean;
        receivedChunks?: number[];
      }>('/api/vault/uploads/init', {
        method: 'POST',
        signal: controller.signal,
        json: {
          name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          sha256,
          totalChunks,
        },
      });
      if (isTaskCancelled()) {
        // User cancelled while `/init` was in flight: delete the newly allocated server upload session
        if (initData?.uploadId) {
          void apiFetch(`/api/vault/uploads/${encodeURIComponent(initData.uploadId)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
        return;
      }

      activeUploadIdRef.current = initData.uploadId;
      const completed = new Set<number>(
        Array.isArray(initData.receivedChunks) ? initData.receivedChunks : [],
      );
      if (initData.resumed && completed.size > 0) {
        setProgress(Math.round((completed.size / totalChunks) * 100));
        setStatusMessage(`检测到上次未完成任务，已从第 ${completed.size + 1}/${totalChunks} 片续传……`);
      }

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
                  ? `正在上传分片 ${i + 1} / ${totalChunks}……`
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
            chunkOk = true;
            if (mountedRef.current) {
              setProgress(Math.round((completed.size / totalChunks) * 100));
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
              const delayMs = CHUNK_RETRY_DELAYS_MS[Math.min(attempt, CHUNK_RETRY_DELAYS_MS.length - 1)]!;
              await sleepAbortable(delayMs, controller.signal);
            }
          }
        }

        if (!chunkOk) {
          throw lastErr instanceof Error ? lastErr : new Error('分片上传失败');
        }
      }

      if (isTaskCancelled()) return;
      const done = await apiJson<{ file: VaultFileRecord }>(
        `/api/vault/uploads/${encodeURIComponent(initData.uploadId)}/complete`,
        {
          method: 'POST',
          signal: controller.signal,
          json: { partSizes },
        },
      );
      if (!mountedRef.current) return;

      activeUploadIdRef.current = null;
      setUploading(false);
      setProgress(100);
      setStatusMessage(`已存为私密文件：${done.file.name}`);
      logClientEvent('info', 'vault', '密匣分片上传完成', {
        meta: { sizeBytes: file.size, totalChunks },
      });
      onUploaded(done.file);
    } catch (err) {
      if (isTaskCancelled() || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      logClientEvent('error', 'vault', `密匣分片上传失败：${err instanceof Error ? err.message : '未知错误'}`, {
        meta: { sizeBytes: file.size },
      });
      if (!mountedRef.current) return;
      setUploading(false);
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
    handleFiles(event.dataTransfer.files);
  };

  return (
    <div className="rounded-[20px] border border-dashed border-hairline-strong bg-surface p-5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={[
          'flex flex-col items-center justify-center rounded-[14px] px-4 py-6 text-center transition-colors',
          dragging ? 'bg-surface-hover' : '',
        ].join(' ')}
      >
        <Upload className="mb-2 h-5 w-5 text-ink-muted" aria-hidden="true" />
        <p className="m-0 mb-4 text-[14px] font-medium text-ink">拖拽文件到此处分片上传至私密密匣</p>

        <input
          ref={inputRef}
          type="file"
          aria-label="选择要上传至密匣的文件"
          onChange={handleChange}
          className="sr-only"
        />

        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="min-h-[38px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text disabled:opacity-50"
          >
            选择文件分片上传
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
        <div className="mt-4">
          <div className="flex items-center justify-between text-[12px] text-ink-muted">
            <span className="truncate">{fileName}</span>
            <span className="tabular-nums-mono">{progress}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-page">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {statusMessage && (
        <p role="status" className="mt-3 mb-0 text-[12.5px] text-ink-muted">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p role="alert" className="mt-3 mb-0 text-[12.5px] text-postmark">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
