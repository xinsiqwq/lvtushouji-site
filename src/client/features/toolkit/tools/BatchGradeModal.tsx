import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Archive, CheckCircle2, Layers, Upload, X } from 'lucide-react';
import { zipSync } from 'fflate';
import { decodeImageWithFallback } from '../../../components/canvas-compat';
import { logClientEvent } from '../../../lib/logger';
import type { GradeParams, Lut3D } from '../color/grade-types';
import { WebGLColorPipeline } from '../color/webgl-color-pipeline';
import { downloadBlob } from '../shared/toolkit-utils';

interface BatchGradeModalProps {
  open: boolean;
  onClose: () => void;
  params: GradeParams;
  creativeLut: Lut3D | null;
  creativeLutStrength: number;
  recipeLabel: string;
}

interface BatchItem {
  id: string;
  file: File;
  status: 'queued' | 'processing' | 'done' | 'error';
  error?: string;
}

export function BatchGradeModal({
  open,
  onClose,
  params,
  creativeLut,
  creativeLutStrength,
  recipeLabel,
}: BatchGradeModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const [items, setItems] = useState<BatchItem[]>([]);
  const [format, setFormat] = useState<'image/jpeg' | 'image/webp' | 'image/png'>('image/jpeg');
  const [quality, setQuality] = useState(0.92);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else {
      abortRef.current?.abort();
      if (dialog.open) dialog.close();
    }
  }, [open]);

  const handleFilesSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length === 0) return;
    setItems((prev) => [
      ...prev,
      ...files.map((file, idx) => ({
        id: `${Date.now()}_${idx}_${file.name}`,
        file,
        status: 'queued' as const,
      })),
    ]);
    setStatusMsg('');
  };

  const runBatchExport = async () => {
    if (items.length === 0 || running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = performance.now();
    setRunning(true);
    setStatusMsg('');
    setProgress({ done: 0, total: items.length });

    const fallbackExt = format === 'image/png' ? 'png' : format === 'image/webp' ? 'webp' : 'jpg';
    const extFromBlobMime = (mime: string): string => {
      if (mime === 'image/png') return 'png';
      if (mime === 'image/webp') return 'webp';
      if (mime === 'image/jpeg') return 'jpg';
      return fallbackExt;
    };
    const zipEntries: Record<string, Uint8Array> = {};
    const scratchCanvas = document.createElement('canvas');
    const pipeline = new WebGLColorPipeline(scratchCanvas);
    const usedNames = new Set<string>();
    let webpFallbackCount = 0;

    try {
      for (let i = 0; i < items.length; i += 1) {
        if (controller.signal.aborted || !mountedRef.current) break;
        const item = items[i]!;
        setItems((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'processing', error: undefined } : it)),
        );
        try {
          const decoded = await decodeImageWithFallback(item.file);
          try {
            if (controller.signal.aborted || !mountedRef.current) break;
            const blob = await pipeline.renderImageToBlob(decoded.source, {
              params,
              creativeLut,
              creativeLutStrength,
              mime: format,
              quality,
            });
            if (controller.signal.aborted || !mountedRef.current) break;
            const actualExt = extFromBlobMime(blob.type);
            if (format === 'image/webp' && blob.type !== 'image/webp') {
              webpFallbackCount += 1;
            }
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const base = item.file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '-') || `photo-${i + 1}`;
            let outName = `${base}-graded.${actualExt}`;
            let suffix = 2;
            while (usedNames.has(outName)) {
              outName = `${base}-graded-${suffix++}.${actualExt}`;
            }
            usedNames.add(outName);
            zipEntries[outName] = bytes;
            if (mountedRef.current) {
              setItems((prev) =>
                prev.map((it) => (it.id === item.id ? { ...it, status: 'done' } : it)),
              );
            }
          } finally {
            decoded.close();
          }
        } catch (err) {
          if (mountedRef.current) {
            setItems((prev) =>
              prev.map((it) =>
                it.id === item.id
                  ? { ...it, status: 'error', error: err instanceof Error ? err.message : '渲染失败' }
                  : it,
              ),
            );
          }
        }
        if (mountedRef.current) {
          setProgress({ done: i + 1, total: items.length });
        }
      }

      if (controller.signal.aborted || !mountedRef.current) {
        return;
      }

      const exportedCount = Object.keys(zipEntries).length;
      if (exportedCount > 0) {
        const zipped = zipSync(zipEntries, { level: 0 });
        const safeZipBytes = new Uint8Array(zipped.byteLength);
        safeZipBytes.set(zipped);
        const zipBlob = new Blob([safeZipBytes], { type: 'application/zip' });
        downloadBlob(zipBlob, `graded-batch-${new Date().toISOString().slice(0, 10)}.zip`);
        setStatusMsg(
          `已完成 ${exportedCount} 张照片批量套色并打包 ZIP 下载。${
            webpFallbackCount > 0 ? '（当前浏览器不支持 WebP 编码，已自动保存为正确扩展名的 PNG 文件）' : ''
          }`,
        );
        logClientEvent('info', 'toolkit', '批量套色 ZIP 导出完成', {
          durationMs: Math.round(performance.now() - startedAt),
          meta: { exportedCount, total: items.length, format, webpFallbackCount },
        });
      } else {
        setStatusMsg('未能成功导出任何图片，请检查源文件格式。');
        logClientEvent('warn', 'toolkit', '批量套色未能成功导出任何图片', {
          meta: { total: items.length, format },
        });
      }
    } finally {
      pipeline.dispose(true);
      scratchCanvas.width = 0;
      scratchCanvas.height = 0;
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (mountedRef.current) {
        setRunning(false);
      }
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="batch-grade-title"
      onClose={onClose}
      onPointerDown={(e) => {
        pointerDownOutsideRef.current = e.target === dialogRef.current;
      }}
      onPointerUp={(e) => {
        if (pointerDownOutsideRef.current && e.target === dialogRef.current) {
          dialogRef.current?.close();
        }
        pointerDownOutsideRef.current = false;
      }}
      className="m-auto max-h-[86dvh] w-[min(94vw,640px)] overflow-hidden rounded-[22px] border border-hairline bg-page p-0 text-ink shadow-[0_24px_80px_rgba(0,0,0,0.3)] backdrop:bg-black/45 backdrop:backdrop-blur-[2px]"
    >
      <div className="flex items-center justify-between gap-3 border-b border-hairline bg-surface px-5 py-4">
        <div>
          <h3 id="batch-grade-title" className="m-0 flex items-center gap-2 text-[16px] font-medium">
            <Layers className="h-4 w-4 text-accent" aria-hidden="true" />
            <span>批量照片套色打包 (ZIP)</span>
          </h3>
          <p className="mt-0.5 mb-0 text-[12px] text-ink-muted">
            当前配方：{recipeLabel}
            {creativeLut ? ` + LUT「${creativeLut.title}」` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭批量套色窗口"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-page text-ink-muted hover:text-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="max-h-[calc(86dvh-74px)] space-y-4 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleFilesSelected}
            className="sr-only"
          />
          <button
            type="button"
            disabled={running}
            onClick={() => fileInputRef.current?.click()}
            className="pill-cta-secondary"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>添加多张照片</span>
          </button>

          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <select
              aria-label="导出格式"
              value={format}
              onChange={(e) => setFormat(e.target.value as 'image/jpeg' | 'image/webp' | 'image/png')}
              disabled={running}
              className="rounded-full border border-hairline bg-surface px-3 py-1.5 text-ink"
            >
              <option value="image/jpeg">JPEG</option>
              <option value="image/webp">WebP</option>
              <option value="image/png">PNG（无损）</option>
            </select>
            {format !== 'image/png' && (
              <label className="tabular-nums-mono inline-flex items-center gap-1.5 text-ink-muted">
                <span>质量 {Math.round(quality * 100)}%</span>
                <input
                  type="range"
                  min={0.65}
                  max={0.98}
                  step={0.02}
                  value={quality}
                  disabled={running}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  className="w-20 accent-accent"
                />
              </label>
            )}
          </div>
        </div>

        {items.length === 0 ? (
          <div className="rounded-[16px] border border-dashed border-hairline bg-surface px-4 py-8 text-center text-[13px] text-ink-muted">
            选择同一组旅拍的多张本地原图，将在本地 GPU 逐张套用当前调色配方并打包为 ZIP 下载。
          </div>
        ) : (
          <div className="max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-[12px] border border-hairline bg-surface px-3.5 py-2 text-[12.5px]"
              >
                <span className="truncate text-ink">{item.file.name}</span>
                <span className="tabular-nums-mono shrink-0 text-[11.5px]">
                  {item.status === 'queued' && <span className="text-ink-muted">等待中</span>}
                  {item.status === 'processing' && <span className="text-accent">GPU 渲染中…</span>}
                  {item.status === 'done' && (
                    <span className="inline-flex items-center gap-1 text-accent">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      完成
                    </span>
                  )}
                  {item.status === 'error' && (
                    <span className="text-postmark">{item.error || '失败'}</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        {statusMsg && (
          <p className="m-0 rounded-[12px] bg-surface px-3.5 py-2.5 text-[12.5px] text-accent">
            {statusMsg}
          </p>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-hairline pt-3">
          <button
            type="button"
            disabled={running || items.length === 0}
            onClick={() => {
              setItems([]);
              setStatusMsg('');
            }}
            className="text-[12.5px] text-ink-muted hover:text-ink disabled:opacity-40"
          >
            清空队列 ({items.length})
          </button>
          <button
            type="button"
            disabled={running || items.length === 0}
            onClick={() => void runBatchExport()}
            className="pill-cta-primary disabled:opacity-50"
          >
            <Archive className="h-4 w-4" aria-hidden="true" />
            <span>
              {running
                ? `正在批量渲染 (${progress.done}/${progress.total})…`
                : `批量套色并导出 ZIP (${items.length} 张)`}
            </span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
