import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Activity, Check, ChevronDown, ChevronUp, Gauge, Globe, Loader2, Save, Zap } from 'lucide-react';
import type { DownloadAccelConfig } from '../../../shared/gdrive-types';
import { apiJson } from '../../lib/api';
import {
  clearDownloadAccelClientCache,
  LIGHT_SPEED_PROBE_BYTES,
  probeOriginDownloadSpeed,
  probeSingleAccelOrigin,
  type AccelProbeResult,
  type AccelSpeedResult,
} from '../../lib/download-accel';

type Props = {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

export function DownloadAccelCard({ onStatus, onError }: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [speedTesting, setSpeedTesting] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [edgeChunkCacheEnabled, setEdgeChunkCacheEnabled] = useState(true);
  const [originsText, setOriginsText] = useState('');
  const [note, setNote] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<AccelProbeResult[]>([]);
  const [speedResults, setSpeedResults] = useState<AccelSpeedResult[]>([]);

  const parseOrigins = (raw: string): string[] =>
    raw
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<{ config: DownloadAccelConfig }>('/api/gdrive/admin/accel', {
        cache: 'no-store',
      });
      const cfg = res.config;
      setEnabled(cfg.enabled);
      setEdgeChunkCacheEnabled(cfg.edgeChunkCacheEnabled);
      setOriginsText(cfg.origins.join('\n'));
      setNote(cfg.note || '');
      setUpdatedAt(cfg.updatedAt);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载下载加速配置失败');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const runLiveProbes = async (targets: string[]) => {
    if (typeof window === 'undefined') return;
    setProbing(true);
    try {
      const list = [window.location.origin, ...targets.filter((t) => t.startsWith('https://'))];
      const unique = Array.from(new Set(list.map((v) => v.replace(/\/+$/, ''))));
      const results = await Promise.all(unique.map((origin) => probeSingleAccelOrigin(origin, 4500)));
      setProbeResults(results);
    } finally {
      setProbing(false);
    }
  };

  const runLightSpeedTest = async (targets: string[]) => {
    if (typeof window === 'undefined' || speedTesting) return;
    setSpeedTesting(true);
    setSpeedResults([]);
    try {
      const list = [window.location.origin, ...targets.filter((t) => t.startsWith('https://'))];
      const unique = Array.from(new Set(list.map((v) => v.replace(/\/+$/, ''))));
      // Run sequentially (each node capped at 2.8s or 12 MiB across 3 streams for true steady-state speed)
      const collected: AccelSpeedResult[] = [];
      for (const origin of unique) {
        const res = await probeOriginDownloadSpeed(origin, LIGHT_SPEED_PROBE_BYTES);
        collected.push(res);
        setSpeedResults([...collected]);
      }
    } finally {
      setSpeedTesting(false);
    }
  };

  const formatSpeed = (bps: number | null): string => {
    if (!bps || bps <= 0) return '—';
    if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
    return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    onError('');
    onStatus('');
    try {
      const origins = parseOrigins(originsText);
      const res = await apiJson<{ config: DownloadAccelConfig }>('/api/gdrive/admin/accel', {
        method: 'PUT',
        json: {
          enabled,
          origins,
          note,
          edgeChunkCacheEnabled,
        },
      });
      const cfg = res.config;
      setEnabled(cfg.enabled);
      setEdgeChunkCacheEnabled(cfg.edgeChunkCacheEnabled);
      setOriginsText(cfg.origins.join('\n'));
      setNote(cfg.note || '');
      setUpdatedAt(cfg.updatedAt);
      clearDownloadAccelClientCache();
      onStatus(
        cfg.enabled
          ? `已启用 ${cfg.origins.length} 个下载加速域名（全站 CSP 与自动容灾已即时生效）`
          : `已保存加速配置（当前使用主站直出${cfg.edgeChunkCacheEnabled ? ' + 边缘分片缓存' : ''}）`,
      );
      if (cfg.origins.length > 0) {
        await runLiveProbes(cfg.origins);
      } else {
        setProbeResults([]);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存下载加速配置失败');
    } finally {
      setSaving(false);
    }
  };

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://lvtushouji.xyz';

  return (
    <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="m-0 flex items-center gap-2 text-[16px] font-medium text-ink">
            <Zap className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
            <span>国内下载加速与边缘分片缓存</span>
          </h3>
          <p className="mt-1 mb-0 text-[12.5px] leading-relaxed text-ink-muted">
            已内置 OPFS 沙盒直写（手机 1 GB / Mac 2 GB 多线程）与 Cloudflare 边缘分片缓存；另可配置 1~3 个优选加速域名（如 Cloudflare for SaaS + 三网优选 CNAME），访客端自动并发测速选最快节点，失效 2.5 秒内静默回退主站。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:border-accent"
        >
          <span>最省心 3 步配置指南</span>
          {showGuide ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {showGuide && (
        <div className="mt-4 rounded-[14px] border border-accent/25 bg-paper p-4 text-[12.5px] leading-relaxed text-ink-muted">
          <div className="font-medium text-ink">零维护配置（免手动定期扫 IP，失效自动回退主站）：</div>
          <ol className="mt-2 mb-0 space-y-1.5 pl-5">
            <li>
              <strong className="text-ink">准备第二个域名并开启 Cloudflare for SaaS</strong>：在 Cloudflare 控制台打开本站的{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-[11.5px] text-ink">SSL/TLS → 自定义主机名</code>
              （免费额度 100 个），把回退源设为本站域（如{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-[11.5px] text-ink">
                {currentOrigin.replace(/^https?:\/\//, '')}
              </code>
              ），添加你的加速子域名（如{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-[11.5px] text-ink">dl.你的备用域名.xyz</code>
              ）并按提示完成 TXT 所有权验证。
            </li>
            <li>
              <strong className="text-ink">在 DNSPod / 阿里云 DNS 配三网优选 CNAME</strong>：把备用域名 DNS 托管在免费版 DNSPod 或阿里云 DNS，将{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-[11.5px] text-ink">dl</code>{' '}
              通过 CNAME 指向社区自动维护的 CF 三网优选域名（或按电信/联通/移动分线路填 CNAME），省去手动跑测速工具的麻烦。也可直接填免费阿里云 ESA / 腾讯云 EdgeOne 或亚太反代域名。
            </li>
            <li>
              <strong className="text-ink">填入下方并点「保存并测速」</strong>：本站会自动放行该域名的 CSP{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-[11.5px] text-ink">connect-src</code> 与严格同站 CORS。访客进入密匣会自动比对主站与加速节点延迟，谁快用谁；若优选域名半夜失效或超时 2.5 秒，自动静默切回主站，绝不断下。
            </li>
          </ol>
        </div>
      )}

      {loading ? (
        <div className="mt-4 flex items-center gap-2 text-[13px] text-ink-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>读取加速配置中…</span>
        </div>
      ) : (
        <form onSubmit={handleSave} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-[14px] border border-hairline bg-paper p-3.5">
              <input
                type="checkbox"
                checked={edgeChunkCacheEnabled}
                onChange={(e) => setEdgeChunkCacheEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
              />
              <div className="text-[12.5px]">
                <div className="font-medium text-ink">Cloudflare 边缘分片缓存（0 元推荐常开）</div>
                <div className="mt-0.5 text-[11.5px] text-ink-muted">
                  校验票据通过后，把 4~8 MB 分片在边缘缓存 1 小时。多人提取同一视频 0 ms 回源 Google，防止 429 限流。
                </div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-[14px] border border-hairline bg-paper p-3.5">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
              />
              <div className="text-[12.5px]">
                <div className="font-medium text-ink">启用第三方下载加速域名（吞吐择优 + 慢速自动回切）</div>
                <div className="mt-0.5 text-[11.5px] text-ink-muted">
                  开启后访客先做轻量化吞吐校验，仅加速节点实测明显快于主站时才切换；若下载中拥堵掉速或报错，自动无感切回主站。
                </div>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-[12px] font-medium text-ink">
                下载加速域名（每行 1 个，最多 3 个，需 HTTPS）
              </span>
              <textarea
                rows={2}
                value={originsText}
                onChange={(e) => setOriginsText(e.target.value)}
                placeholder={'https://dl.example.xyz\nhttps://dl2.example.xyz'}
                className="tabular-nums-mono w-full rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12.5px] text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[12px] font-medium text-ink">线路备注（可选）</span>
              <input
                type="text"
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                placeholder="例如：CF SaaS + DNSPod 三网优选"
                className="w-full rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12.5px] text-ink outline-none focus:border-accent"
              />
              {updatedAt && (
                <div className="tabular-nums-mono mt-1.5 text-[11px] text-ink-muted">
                  上次更新：{new Date(updatedAt).toLocaleString('zh-CN')}
                </div>
              )}
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{saving ? '保存中…' : '保存并生效'}</span>
            </button>

            <button
              type="button"
              disabled={probing}
              onClick={() => void runLiveProbes(parseOrigins(originsText))}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[12.5px] text-ink hover:border-accent disabled:opacity-50"
            >
              {probing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{probing ? '检测延迟中…' : '仅测延迟（零流量）'}</span>
            </button>

            <button
              type="button"
              disabled={speedTesting}
              onClick={() => void runLightSpeedTest(parseOrigins(originsText))}
              title="3 路并发限时 2.8 秒（每节点封顶 ≤ 12 MB，自动剔除慢启动，零 Google / R2 / D1 消耗）"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-accent/40 bg-accent/10 px-4 text-[12.5px] font-medium text-accent hover:bg-accent/15 disabled:opacity-50"
            >
              {speedTesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{speedTesting ? '实测稳态速度中…' : '真实速度测试（2.8秒 / ≤12MB）'}</span>
            </button>
          </div>

          {speedResults.length > 0 && (
            <div className="rounded-[14px] border border-accent/30 bg-paper p-3 text-[12px]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium text-ink">
                  <Gauge className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>实测稳态下载速度（3 路并发剔除慢启动，贴近极速下载真实速率）</span>
                </span>
                <span className="tabular-nums-mono text-[11px] text-ink-muted">
                  本次总耗流量{' '}
                  {(
                    speedResults.reduce((acc, r) => acc + r.bytesTransferred, 0) /
                    (1024 * 1024)
                  ).toFixed(2)}{' '}
                  MB
                </span>
              </div>
              <ul className="m-0 list-none space-y-1.5 p-0">
                {speedResults.map((item) => (
                  <li
                    key={item.origin}
                    className="tabular-nums-mono flex flex-col gap-1 rounded-[10px] bg-surface px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-2"
                  >
                    <span className="min-w-0 truncate text-ink">
                      {item.origin}
                      {item.origin === currentOrigin ? '（主站）' : ''}
                    </span>
                    {item.ok ? (
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-accent sm:justify-end">
                        <strong className="shrink-0 whitespace-nowrap font-semibold">
                          {formatSpeed(item.speedBytesPerSec)}
                        </strong>
                        <span className="whitespace-nowrap text-[11.5px] text-ink-muted">
                          首包 {item.ttfbMs} ms · 耗 {(item.bytesTransferred / (1024 * 1024)).toFixed(1)} MB
                          {item.colo ? ` · ${item.colo}` : ''}
                        </span>
                      </span>
                    ) : (
                      <span className="shrink-0 text-postmark">{item.error || '不可达'}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {probeResults.length > 0 && (
            <div className="rounded-[14px] border border-hairline bg-paper p-3 text-[12px]">
              <div className="mb-2 flex items-center gap-1.5 font-medium text-ink">
                <Globe className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>当前浏览器实测延迟（验证 HTTPS / CORS / Worker 连通性）</span>
              </div>
              <ul className="m-0 list-none space-y-1.5 p-0">
                {probeResults.map((item) => (
                  <li
                    key={item.origin}
                    className="tabular-nums-mono flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-surface px-3 py-1.5"
                  >
                    <span className="truncate text-ink">
                      {item.origin}
                      {item.origin === currentOrigin ? '（主站）' : ''}
                    </span>
                    {item.ok ? (
                      <span className="inline-flex items-center gap-1 text-accent">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {item.latencyMs} ms{item.colo ? ` · ${item.colo}` : ''} · 可用
                        </span>
                      </span>
                    ) : (
                      <span className="text-postmark">{item.error || '不可达'}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
