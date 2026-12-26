import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  FileCode2,
  QrCode,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type {
  VpsDirectDeviceExportPayload,
  VpsProxyProtocol,
} from '../../../shared/vps-types';
import { QR_MAX_BYTE_CAPACITY, qrToStyledSvg, renderQrToPngBlob } from '../../lib/qr-svg';

type ExportTab = 'qr' | 'clash' | 'raw';

type Props = {
  payload: VpsDirectDeviceExportPayload | null;
  initialProtocol?: VpsProxyProtocol | null;
  onClose: () => void;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

const AUTO_WIPE_SEC = 180;

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}

export default function VpsDeviceExportModal({
  payload,
  initialProtocol,
  onClose,
  onStatus,
  onError,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<ExportTab>('qr');
  const [selectedProto, setSelectedProto] = useState<VpsProxyProtocol | null>(null);
  const [useEarlyData, setUseEarlyData] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [remainSec, setRemainSec] = useState(AUTO_WIPE_SEC);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Sync native <dialog> showModal() / close() with payload presence
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (payload) {
      const firstProto =
        (initialProtocol && payload.protocols.some((p) => p.protocol === initialProtocol)
          ? initialProtocol
          : payload.protocols[0]?.protocol) ?? null;
      setSelectedProto(firstProto);
      setTab('qr');
      setUseEarlyData(false);
      setCopiedId('');
      setRemainSec(AUTO_WIPE_SEC);
      if (!dlg.open) {
        dlg.showModal();
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [payload, initialProtocol]);

  // Progressive fallback for light-dismiss where HTMLDialogElement.closedBy is unsupported (e.g. Safari)
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dlg.close();
      }
      pressedOutside = false;
    };
    dlg.addEventListener('pointerdown', onDown);
    dlg.addEventListener('pointerup', onUp);
    return () => {
      dlg.removeEventListener('pointerdown', onDown);
      dlg.removeEventListener('pointerup', onUp);
    };
  }, []);

  // Auto-wipe sensitive credentials after AUTO_WIPE_SEC seconds
  useEffect(() => {
    if (!payload) return;
    const timer = window.setInterval(() => {
      setRemainSec((prev) => {
        if (prev <= 1) {
          dialogRef.current?.close();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [payload]);

  const activeLink = useMemo(() => {
    if (!payload || payload.protocols.length === 0) return null;
    return payload.protocols.find((p) => p.protocol === selectedProto) ?? payload.protocols[0]!;
  }, [payload, selectedProto]);

  const activeUri = useMemo(() => {
    if (!activeLink) return '';
    if (useEarlyData && activeLink.earlyDataUri) return activeLink.earlyDataUri;
    return activeLink.uri;
  }, [activeLink, useEarlyData]);

  const qrResult = useMemo(() => {
    if (!activeUri) return null;
    const byteLen = new TextEncoder().encode(activeUri).length;
    if (byteLen > QR_MAX_BYTE_CAPACITY) return null;
    try {
      return qrToStyledSvg(activeUri, {
        quietZone: 3,
        dotStyle: 'rounded',
        fgColor: '#0f172a',
        bgColor: '#ffffff',
      });
    } catch {
      return null;
    }
  }, [activeUri]);

  const triggerCopy = async (id: string, text: string, label: string) => {
    const ok = await copyText(text);
    if (!ok) {
      onError(`复制${label}失败，请手动选中复制。`);
      return;
    }
    setCopiedId(id);
    onStatus(`已复制${label}（请勿公开分享）`);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedId(''), 2200);
  };

  const handleDownloadYaml = () => {
    if (!payload) return;
    const blob = new Blob([payload.clashYaml], { type: 'application/x-yaml;charset=utf-8' });
    const filename =
      payload.deviceId === 'default'
        ? 'lvt-clash-meta-mihomo.yaml'
        : `lvt-${payload.deviceId}-mihomo.yaml`;
    downloadBlob(blob, filename);
    onStatus(`已导出 ${filename}，可直接拖入 Clash Verge Rev / Mihomo Party / FlClash。`);
  };

  const handleDownloadQrPng = async () => {
    if (!qrResult || !payload || !activeLink || downloadingPng) return;
    setDownloadingPng(true);
    try {
      const pngBlob = await renderQrToPngBlob(qrResult.svgMarkup, 768);
      downloadBlob(pngBlob, `lvt-${payload.deviceId}-${activeLink.protocol}-qr.png`);
      onStatus(`已保存 ${activeLink.label} 二维码图片。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '导出二维码图片失败');
    } finally {
      setDownloadingPng(false);
    }
  };

  const statusBadge = payload
    ? payload.status === 'ACTIVE'
      ? { text: '运行中', cls: 'bg-emerald-500/15 text-emerald-500' }
      : payload.status === 'EXPIRED'
        ? { text: '已过期', cls: 'bg-red-500/15 text-postmark' }
        : payload.status === 'CAPPED'
          ? { text: '超额自动停用', cls: 'bg-amber-500/15 text-amber-500' }
          : { text: '已停用', cls: 'bg-surface text-ink-muted' }
    : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="device-export-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={(e) => {
        e.currentTarget.returnValue = '';
        onClose();
      }}
      className="m-auto w-[min(94vw,660px)] max-h-[88vh] overflow-y-auto rounded-[22px] border border-hairline bg-page p-0 text-ink shadow-2xl backdrop:bg-black/55 backdrop:backdrop-blur-[2px]"
    >
      {payload && (
        <div className="flex flex-col">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 border-b border-hairline px-5 py-4 sm:px-6">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <QrCode className="h-4 w-4 text-accent shrink-0" aria-hidden="true" />
                <h1 id="device-export-title" className="m-0 text-[16.5px] font-medium text-ink">
                  {payload.label}
                </h1>
                <code className="tabular-nums-mono rounded bg-surface px-1.5 py-0.5 text-[11.5px] text-ink-muted">
                  {payload.deviceId}
                </code>
                {!payload.isDefault && payload.keyVersion > 1 && (
                  <span className="tabular-nums-mono rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                    密钥 v{payload.keyVersion}
                  </span>
                )}
                {statusBadge && (
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
                    {statusBadge.text}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  直连 VPS 内存拉取 · 绝不经过 Cloudflare / 数据库
                </span>
                <span className="tabular-nums-mono inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  {remainSec}s 后自动清空关闭
                </span>
              </div>
            </div>
            <button
              type="button"
              autoFocus
              onClick={() => dialogRef.current?.close()}
              aria-label="关闭凭据导出窗口"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Mode Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-2.5 sm:px-6">
            <div
              role="tablist"
              aria-label="导出格式切换"
              className="inline-flex items-center gap-1 rounded-full bg-surface p-1"
            >
              {(
                [
                  { id: 'qr', label: '扫码 / 单协议链接', icon: QrCode },
                  { id: 'clash', label: 'Clash / Mihomo YAML', icon: FileCode2 },
                  { id: 'raw', label: '原始文本 / SSH', icon: Terminal },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = tab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(id)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition ${
                      active ? 'bg-page text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {label}
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-ink-muted">
              {payload.protocols.length} 种可用协议
            </span>
          </div>

          {/* Tab Body */}
          <div className="p-5 sm:p-6">
            {tab === 'qr' && activeLink && (
              <div className="space-y-4">
                {/* Protocol selector */}
                <div className="flex flex-wrap gap-1.5">
                  {payload.protocols.map((item) => {
                    const active = item.protocol === activeLink.protocol;
                    return (
                      <button
                        key={item.protocol}
                        type="button"
                        onClick={() => {
                          setSelectedProto(item.protocol);
                          setUseEarlyData(false);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium transition ${
                          active
                            ? 'border-accent/55 bg-accent/15 text-accent'
                            : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                        }`}
                      >
                        {item.label}
                        <span className="tabular-nums-mono text-[10.5px] opacity-75">:{item.port}</span>
                      </button>
                    );
                  })}
                </div>

                {/* QR + Link Panel */}
                <div className="grid gap-4 sm:grid-cols-[204px_1fr] sm:items-start">
                  <div className="flex flex-col items-center rounded-[16px] border border-hairline bg-surface p-3.5">
                    {qrResult ? (
                      <div className="rounded-[12px] bg-white p-2 shadow-xs">
                        <svg
                          viewBox={qrResult.viewBox}
                          className="block h-[160px] w-[160px]"
                          role="img"
                          aria-label={`${payload.label} ${activeLink.label} 导入二维码`}
                          shapeRendering="geometricPrecision"
                        >
                          <rect width={qrResult.dimension} height={qrResult.dimension} fill="#ffffff" />
                          {qrResult.paths.map((p, idx) => (
                            <path
                              key={idx}
                              d={p.d}
                              fill="#0f172a"
                              fillRule={p.fillRule}
                            />
                          ))}
                        </svg>
                      </div>
                    ) : (
                      <div className="flex h-[176px] w-[176px] items-center justify-center rounded-[12px] bg-page p-3 text-center text-[11.5px] text-ink-muted">
                        链接较长，请直接使用右侧复制按钮导入
                      </div>
                    )}
                    <div className="mt-2.5 text-center text-[11px] text-ink-muted">
                      Shadowrocket / v2rayNG / Nekobox 扫码即用
                    </div>
                  </div>

                  <div className="min-w-0 space-y-3">
                    <div>
                      <div className="text-[13px] font-medium text-ink">
                        {activeLink.label}{' '}
                        <span className="tabular-nums-mono text-[11.5px] font-normal text-ink-muted">
                          · {activeLink.transport}
                        </span>
                      </div>
                      <p className="mt-1 mb-0 text-[11.5px] text-ink-muted">
                        {activeLink.protocol === 'reality'
                          ? '主力低延迟协议（TCP Vision + REALITY），移动端与桌面端通用。'
                          : activeLink.protocol === 'hysteria2'
                            ? '弱网/丢包环境提速首选（UDP QUIC），高吞吐低抖动。'
                            : activeLink.protocol === 'xhttp'
                              ? '经 443 HTTP/2 CDN 级伪装，需新版 Xray / Mihomo >= 1.19。'
                              : '经典 443 WebSocket + TLS，兼容性最广、几乎所有客户端均支持。'}
                      </p>
                    </div>

                    {activeLink.earlyDataUri && (
                      <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink-muted">
                        <input
                          type="checkbox"
                          checked={useEarlyData}
                          onChange={(e) => setUseEarlyData(e.target.checked)}
                          className="accent-accent"
                        />
                        启用 0-RTT Early-Data 变体（?ed=2048，适合 Mihomo / v2rayN / sing-box）
                      </label>
                    )}

                    <div className="rounded-[12px] border border-hairline bg-surface p-2.5">
                      <code className="block max-h-[84px] overflow-y-auto break-all font-mono text-[11px] leading-relaxed text-ink">
                        {activeUri}
                      </code>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void triggerCopy(`uri-${activeLink.protocol}`, activeUri, `${activeLink.label} 分享链接`)
                        }
                        className="pill-cta-primary inline-flex min-h-[34px] items-center gap-1.5 px-4 text-[12.5px]"
                      >
                        {copiedId === `uri-${activeLink.protocol}` ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {copiedId === `uri-${activeLink.protocol}` ? '已复制链接' : '复制该协议链接'}
                      </button>

                      {qrResult && (
                        <button
                          type="button"
                          disabled={downloadingPng}
                          onClick={() => void handleDownloadQrPng()}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-surface px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          保存二维码 PNG
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'clash' && (
              <div className="space-y-4">
                <div className="rounded-[14px] border border-hairline bg-surface p-4">
                  <div className="text-[13.5px] font-medium text-ink">
                    开箱即用 Mihomo（Clash.Meta）完整配置
                  </div>
                  <p className="mt-1 mb-0 text-[12px] leading-relaxed text-ink-muted">
                    已按 VPS 当前实时参数自动生成：包含{' '}
                    <strong className="font-medium text-ink">
                      {payload.protocols.map((p) => p.label).join(' / ')}
                    </strong>{' '}
                    节点、Reality <code className="font-mono">support-x25519mlkem768: true</code>、自动测速组与国内直连分流规则。适用
                    Clash Verge Rev / Mihomo Party / FlClash / CMFA。
                  </p>
                  <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDownloadYaml}
                      className="pill-cta-primary inline-flex min-h-[34px] items-center gap-1.5 px-4 text-[12.5px]"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      下载 .yaml 配置文件
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void triggerCopy('clash-yaml', payload.clashYaml, 'Clash / Mihomo YAML 配置')
                      }
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-page px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover"
                    >
                      {copiedId === 'clash-yaml' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {copiedId === 'clash-yaml' ? '已复制 YAML' : '一键复制 YAML'}
                    </button>
                  </div>
                </div>

                <details className="rounded-[14px] border border-hairline bg-surface">
                  <summary className="cursor-pointer select-none px-4 py-2.5 text-[12px] font-medium text-ink-muted hover:text-ink">
                    展开预览完整 YAML 内容（{payload.clashYaml.split('\n').length} 行）
                  </summary>
                  <pre className="m-0 max-h-[260px] overflow-auto border-t border-hairline p-3.5 font-mono text-[11px] leading-relaxed text-ink">
                    {payload.clashYaml}
                  </pre>
                </details>
              </div>
            )}

            {tab === 'raw' && (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-ink">
                    全部协议原始导入文本（等同于 /root/xray-devices/{payload.deviceId}.txt）
                  </span>
                  <button
                    type="button"
                    onClick={() => void triggerCopy('raw-text', payload.rawText, '全部协议导入文本')}
                    className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full bg-surface px-3 text-[12px] font-medium text-ink hover:bg-surface-hover"
                  >
                    {copiedId === 'raw-text' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copiedId === 'raw-text' ? '已复制全文' : '复制全文'}
                  </button>
                </div>
                <pre className="m-0 max-h-[240px] overflow-auto rounded-[12px] border border-hairline bg-surface p-3.5 font-mono text-[11px] leading-relaxed text-ink">
                  {payload.rawText}
                </pre>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-surface px-3.5 py-2.5 text-[11.5px] text-ink-muted">
                  <span className="font-mono text-ink">
                    ssh vps &quot;cat /root/xray-devices/{payload.deviceId}.txt&quot;
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void triggerCopy(
                        'ssh-cmd',
                        `ssh vps "cat /root/xray-devices/${payload.deviceId}.txt"`,
                        'SSH 查看命令',
                      )
                    }
                    className="inline-flex min-h-[26px] items-center gap-1 rounded-full bg-page px-2.5 text-[11px] font-medium text-ink hover:bg-surface-hover"
                  >
                    {copiedId === 'ssh-cmd' ? (
                      <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    复制备用命令
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
