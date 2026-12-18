import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Compass,
  Download,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { clampCanvasDimensions, decodeImageWithFallback } from '../../../components/canvas-compat';
import { logClientEvent } from '../../../lib/logger';
import { useRouter } from '../../../lib/router';
import {
  isJpegBytes,
  stripJpegMetadataLossless,
  type LosslessStripResult,
} from '../shared/jpeg-exif-stripper';
import { downloadBlob } from '../shared/toolkit-utils';

interface DetailedExifAudit {
  fileName: string;
  fileSize: number;
  mime: string;
  hasGps: boolean;
  lat: number | null;
  lng: number | null;
  altitude: number | null;
  make: string;
  model: string;
  lens: string;
  serial: string;
  software: string;
  takenAt: string;
  exposureSummary: string;
  allTagEntries: Array<[string, string]>;
  riskItems: Array<{ level: 'high' | 'medium'; label: string; detail: string }>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTagValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 6).map(formatTagValue).join(', ');
  if (ArrayBuffer.isView(value)) return `[Binary ${value.byteLength}B]`;
  return String(value).slice(0, 120);
}

export function ExifPrivacyPanel() {
  const { navigate } = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);

  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const scanId = useRef(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [audit, setAudit] = useState<DetailedExifAudit | null>(null);
  const [stripResult, setStripResult] = useState<LosslessStripResult | null>(null);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const inspectFile = useCallback(async (file: File) => {
    const id = ++scanId.current;
    setLoading(true);
    setError('');
    setAudit(null);
    setPhoto(null);
    setPreviewUrl(null);
    setStripResult(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (id !== scanId.current) return;
      const jpeg = isJpegBytes(buf);

      const exifrMod = await import('exifr');
      const parseFn = exifrMod.parse ?? exifrMod.default?.parse;
      const tags = (
        typeof parseFn === 'function'
          ? await parseFn(buf, {
              tiff: true,
              exif: true,
              gps: true,
              xmp: true,
              iptc: true,
              icc: false,
              reviveValues: false,
              translateKeys: true,
              translateValues: true,
            }).catch(() => null)
          : null
      ) as Record<string, unknown> | null;

      let lat: number | null = typeof tags?.latitude === 'number' ? tags.latitude : null;
      let lng: number | null = typeof tags?.longitude === 'number' ? tags.longitude : null;
      if ((lat === null || lng === null) && typeof (exifrMod.gps ?? exifrMod.default?.gps) === 'function') {
        try {
          const gpsFn = exifrMod.gps ?? exifrMod.default?.gps;
          const gps = await gpsFn(buf);
          if (gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude)) {
            lat = gps.latitude;
            lng = gps.longitude;
          }
        } catch {
          /* Ignore GPS fallback error */
        }
      }

      const hasGps =
        lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);
      const altitude =
        typeof tags?.GPSAltitude === 'number' && Number.isFinite(tags.GPSAltitude)
          ? tags.GPSAltitude
          : null;

      const make = formatTagValue(tags?.Make);
      const model = formatTagValue(tags?.Model);
      const lens = formatTagValue(tags?.LensModel ?? tags?.LensInfo);
      const serial = formatTagValue(
        tags?.SerialNumber ?? tags?.BodySerialNumber ?? tags?.LensSerialNumber,
      );
      const software = formatTagValue(tags?.Software ?? tags?.CreatorTool);
      const takenAt = formatTagValue(
        tags?.DateTimeOriginal ?? tags?.CreateDate ?? tags?.ModifyDate,
      );

      const focal =
        typeof tags?.FocalLength === 'number' ? `${Math.round(tags.FocalLength)}mm` : '';
      const fnum =
        typeof tags?.FNumber === 'number' ? `f/${Number(tags.FNumber.toFixed(1))}` : '';
      const exp =
        typeof tags?.ExposureTime === 'number'
          ? tags.ExposureTime >= 1
            ? `${tags.ExposureTime.toFixed(1)}s`
            : `1/${Math.round(1 / tags.ExposureTime)}s`
          : '';
      const iso = tags?.ISO ? `ISO ${String(tags.ISO)}` : '';
      const exposureSummary = [focal, fnum, exp, iso].filter(Boolean).join(' · ');

      const riskItems: DetailedExifAudit['riskItems'] = [];
      if (hasGps && lat !== null && lng !== null) {
        riskItems.push({
          level: 'high',
          label: '包含精确 GPS 地理位置',
          detail: `${lat.toFixed(5)}°, ${lng.toFixed(5)}°${altitude !== null ? ` · 海拔 ${Math.round(altitude)}m` : ''}`,
        });
      }
      if (serial) {
        riskItems.push({
          level: 'high',
          label: '包含机身/镜头序列号',
          detail: serial,
        });
      }
      if (takenAt) {
        riskItems.push({
          level: 'medium',
          label: '包含原始拍摄时间戳',
          detail: takenAt,
        });
      }
      if (make || model || software) {
        riskItems.push({
          level: 'medium',
          label: '包含设备型号或修图软件指纹',
          detail: [make, model, software].filter(Boolean).join(' / '),
        });
      }

      const allTagEntries: Array<[string, string]> = tags
        ? Object.entries(tags)
            .filter(([k, v]) => !k.startsWith('_') && v !== null && v !== undefined)
            .map(([k, v]): [string, string] => [k, formatTagValue(v)])
            .filter(([, v]) => v.length > 0)
            .sort(([a], [b]) => a.localeCompare(b))
        : [];

      if (id !== scanId.current) return;
      setPhoto(file);
      setAudit({
        fileName: file.name,
        fileSize: file.size,
        mime: file.type || (jpeg ? 'image/jpeg' : 'application/octet-stream'),
        hasGps,
        lat,
        lng,
        altitude,
        make,
        model,
        lens,
        serial,
        software,
        takenAt,
        exposureSummary,
        allTagEntries,
        riskItems,
      });
      // Warn about orientation before the user chooses a download format.
      if (jpeg) setStripResult(stripJpegMetadataLossless(buf));
    } catch (err) {
      if (id === scanId.current) setError(err instanceof Error ? err.message : '解析 EXIF 元数据失败');
    } finally {
      if (id === scanId.current) setLoading(false);
    }
  }, []);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void inspectFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void inspectFile(file);
  };

  const handleLosslessStripAndDownload = () => {
    if (!stripResult || !audit) return;
    setError('');
    try {
      const baseName = audit.fileName.replace(/\.[^.]+$/, '') || 'photo';
      const outBlob = new Blob([new Uint8Array(stripResult.bytes)], { type: 'image/jpeg' });
      downloadBlob(outBlob, `${baseName}-clean-lossless.jpg`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无损剥离失败');
    }
  };

  const handleCanvasStripDownload = async () => {
    if (!photo || !audit) return;
    setError('');
    const canvas = document.createElement('canvas');
    try {
      // Decode with EXIF orientation fallback and clamp pixel area for iOS Safari's 16.7MP 2D Canvas ceiling.
      const decoded = await decodeImageWithFallback(photo);
      const dims = clampCanvasDimensions(decoded.width, decoded.height);
      try {
        canvas.width = dims.width;
        canvas.height = dims.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('浏览器不支持 Canvas 导出');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(decoded.source, 0, 0, dims.width, dims.height);
      } finally {
        decoded.close();
      }
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      );
      if (!blob) throw new Error('无损 PNG 导出失败，图片像素可能超出浏览器显存上限');
      const baseName = audit.fileName.replace(/\.[^.]+$/, '') || 'photo';
      downloadBlob(blob, `${baseName}-clean.png`);
      if (dims.downscaled) {
        logClientEvent('info', 'toolkit', 'EXIF 重绘导出按设备画布上限安全缩放', {
          meta: { outW: dims.width, outH: dims.height },
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '重绘剥离失败';
      setError(msg);
      logClientEvent('warn', 'toolkit', `EXIF 重绘剥离失败：${msg.slice(0, 160)}`);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  };

  return (
    <div className="space-y-6">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={[
          'flex flex-col items-center justify-center rounded-[20px] border-2 border-dashed px-6 py-10 text-center transition-colors',
          dragging ? 'border-accent bg-surface-hover' : 'border-hairline bg-surface',
        ].join(' ')}
      >
        <ShieldCheck className="h-8 w-8 text-accent" aria-hidden="true" />
        <h3 className="mt-3 mb-1 text-[17px] font-medium text-ink">
          EXIF 隐私深度体检 &amp; 二进制零重编码无损剥离
        </h3>
        <p className="m-0 max-w-[540px] text-[13px] leading-relaxed text-ink-muted">
          100% 本地浏览器解析：透视照片内隐藏的 GPS 坐标、设备序列号与拍摄时间。对 JPEG 文件直接剥离
          隐私元数据与附加照片、视频，保留主图压缩数据及 ICC 色彩配置。
        </p>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/avif"
          onChange={handleFileChange}
          className="sr-only"
        />
        <button
          type="button"
          disabled={loading}
          onClick={() => inputRef.current?.click()}
          className="pill-cta-primary mt-4"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          <span>{loading ? '正在深度扫描…' : '选择或拖入本地照片体检'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[14px] border border-hairline bg-surface px-4 py-3 text-[13px] text-postmark"
        >
          {error}
        </div>
      )}

      {audit && (
        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          {/* Left preview & strip actions */}
          <div className="space-y-4">
            <div className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
              {previewUrl && (
                <img
                  src={previewUrl}
                  alt={audit.fileName}
                  className="max-h-[260px] w-full bg-paper object-contain"
                />
              )}
              <div className="space-y-1.5 p-4 text-[12.5px]">
                <div className="truncate font-medium text-ink">{audit.fileName}</div>
                <div className="tabular-nums-mono text-ink-muted">
                  {formatBytes(audit.fileSize)} · {audit.mime}
                </div>
                {(audit.make || audit.model) && (
                  <div className="flex items-center gap-1.5 text-ink-muted">
                    <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {[audit.make, audit.model, audit.lens].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                )}
                {audit.exposureSummary && (
                  <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    {audit.exposureSummary}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2.5 rounded-[18px] border border-hairline bg-surface p-4">
              {stripResult && stripResult.orientation !== 1 && (
                <>
                  <p className="m-0 text-[13px] leading-relaxed text-ink" role="status">
                    此照片依赖 EXIF 方向标记（{stripResult.orientation}）。无损剥离后 JPEG
                    可能旋转或翻转。选择 PNG 可保留预览方向。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCanvasStripDownload()}
                    className="pill-cta-primary w-full justify-center"
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>按正确方向重编码并下载 PNG</span>
                  </button>
                </>
              )}
              {stripResult ? (
                <button
                  type="button"
                  onClick={handleLosslessStripAndDownload}
                  className="pill-cta-primary w-full justify-center"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>二进制无损剥离并下载 JPEG</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleCanvasStripDownload()}
                  className="pill-cta-primary w-full justify-center"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>重建纯净无损 PNG 并下载</span>
                </button>
              )}

              {audit.hasGps && audit.lat !== null && audit.lng !== null && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const d = audit.takenAt.match(/\d{4}[-:]\d{2}[-:]\d{2}/)?.[0]?.replaceAll(':', '-') ?? '';
                      const params = new URLSearchParams({
                        tool: 'twilight',
                        lat: audit.lat!.toFixed(5),
                        lng: audit.lng!.toFixed(5),
                        place: audit.fileName.replace(/\.[^.]+$/, ''),
                      });
                      if (d) params.set('date', d);
                      navigate(`/toolkit?${params.toString()}`);
                    }}
                    className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    <Compass className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>查当日晨昏</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/atlas')}
                    className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    <MapPin className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>前往旅图</span>
                  </button>
                </div>
              )}
            </div>

            {stripResult && (
              <div className="rounded-[18px] border border-hairline bg-paper p-4 text-[12.5px]">
                <div className="flex items-center gap-1.5 font-medium text-accent">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>无损剥离完成（零重编码）</span>
                </div>
                <div className="tabular-nums-mono mt-2 space-y-1 text-ink-muted">
                  <div>
                    原体积 {formatBytes(stripResult.originalSize)} → 现体积{' '}
                    {formatBytes(stripResult.strippedSize)}（已剔除{' '}
                    {formatBytes(stripResult.savedBytes)}）
                  </div>
                  <div>
                    图像熵流原样保留：{formatBytes(stripResult.entropyByteLength)} · ICC 配置：
                    {stripResult.preservedIcc ? '已完整保留' : '无'}
                  </div>
                </div>
                {stripResult.trailingBytes > 0 && (
                  <p className="mt-2 mb-0 text-ink-muted">
                    已移除主图后的附加数据（{formatBytes(stripResult.trailingBytes)}）
                  </p>
                )}
                {stripResult.removedSegments.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {stripResult.removedSegments.map((seg, i) => (
                      <span
                        key={`${seg.markerHex}-${i}`}
                        className="tabular-nums-mono rounded-full bg-surface px-2.5 py-0.5 text-[11px] text-postmark"
                      >
                        已移除 {seg.label} ({formatBytes(seg.length)})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right risk summary & full EXIF tag table */}
          <div className="space-y-4">
            <section className="rounded-[18px] border border-hairline bg-surface p-5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="m-0 flex items-center gap-2 text-[15px] font-medium text-ink">
                  {audit.riskItems.some((r) => r.level === 'high') ? (
                    <ShieldAlert className="h-4 w-4 text-postmark" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
                  )}
                  <span>隐私风险诊断</span>
                </h4>
                <span className="tabular-nums-mono text-[12px] text-ink-muted">
                  共检出 {audit.allTagEntries.length} 项元数据标签
                </span>
              </div>

              {audit.riskItems.length === 0 ? (
                <p className="mt-3 mb-0 text-[13px] text-accent">
                  未检出 GPS 坐标、序列号或敏感拍摄时间戳，适合直接对外分享。
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {audit.riskItems.map((risk) => (
                    <div
                      key={risk.label}
                      className="flex items-start gap-2.5 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px]"
                    >
                      <AlertTriangle
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          risk.level === 'high' ? 'text-postmark' : 'text-amber-500'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-ink">{risk.label}</div>
                        <div className="tabular-nums-mono mt-0.5 break-all text-[12px] text-ink-muted">
                          {risk.detail}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-[18px] border border-hairline bg-surface p-5">
              <h4 className="m-0 mb-3 text-[14.5px] font-medium text-ink">完整 EXIF / XMP 字段清单</h4>
              {audit.allTagEntries.length === 0 ? (
                <p className="m-0 text-[13px] text-ink-muted">此文件不包含可读的 EXIF/XMP 字段。</p>
              ) : (
                <div className="max-h-[380px] overflow-y-auto rounded-[12px] border border-hairline bg-paper">
                  <table className="w-full border-collapse text-left text-[12px]">
                    <tbody>
                      {audit.allTagEntries.map(([key, val]) => (
                        <tr key={key} className="border-b border-hairline last:border-b-0">
                          <th className="tabular-nums-mono w-[38%] px-3 py-2 font-medium text-ink-muted">
                            {key}
                          </th>
                          <td className="tabular-nums-mono break-all px-3 py-2 text-ink">{val}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
