import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Radar,
  Signal,
  Wifi,
} from 'lucide-react';
import type {
  AccessLogScope,
  CloudflareChinaMonitor,
  CloudflareChinaProbeResult,
} from '../../../shared/cloudflare-types';
import { apiJson } from '../../lib/api';

type Props = {
  monitor: CloudflareChinaMonitor;
  siteHost: string;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
  onInspectLogs: (scope: AccessLogScope) => void;
};

type LocalPingResult = {
  testedAt: string;
  samplesMs: number[];
  minMs: number;
  avgMs: number;
  maxMs: number;
  failed: number;
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

function formatClock(iso: string | null): string {
  if (!iso) return '暂无记录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function ChinaAccessMonitorCard({
  monitor,
  siteHost,
  onStatus,
  onError,
  onInspectLogs,
}: Props) {
  const [probingDns, setProbingDns] = useState(false);
  const [probeResult, setProbeResult] = useState<CloudflareChinaProbeResult | null>(null);

  const [pingingLocal, setPingingLocal] = useState(false);
  const [localPing, setLocalPing] = useState<LocalPingResult | null>(null);

  const cleanDomain = siteHost.replace(/:\d+$/, '');
  const isPublicDomain =
    Boolean(cleanDomain) &&
    cleanDomain !== '127.0.0.1' &&
    cleanDomain !== 'localhost' &&
    cleanDomain !== '[::1]';

  const runDnsProbe = async () => {
    setProbingDns(true);
    onError('');
    try {
      const res = await apiJson<CloudflareChinaProbeResult>('/api/admin/cloudflare/china-probe', {
        method: 'POST',
      });
      setProbeResult(res);
      onStatus(`国内 DNS 与网络拨测完成（目标：${res.targetHost}）`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '国内 DNS 拨测失败');
    } finally {
      setProbingDns(false);
    }
  };

  const runLocalLatencyTest = async () => {
    setPingingLocal(true);
    onError('');
    const samples: number[] = [];
    let failed = 0;
    for (let i = 0; i < 3; i += 1) {
      const t0 = performance.now();
      try {
        const res = await fetch(`/api/security/auth?_ping=${Date.now()}_${i}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: AbortSignal.timeout(8000),
        });
        await res.text();
        if (res.ok) {
          samples.push(Math.max(1, Math.round(performance.now() - t0)));
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }
    setPingingLocal(false);
    if (samples.length === 0) {
      setLocalPing({
        testedAt: new Date().toISOString(),
        samplesMs: [],
        minMs: 0,
        avgMs: 0,
        maxMs: 0,
        failed,
      });
      onError('当前网络连续 3 次探测均超时或失败');
      return;
    }
    const minMs = Math.min(...samples);
    const maxMs = Math.max(...samples);
    const avgMs = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    setLocalPing({
      testedAt: new Date().toISOString(),
      samplesMs: samples,
      minMs,
      avgMs,
      maxMs,
      failed,
    });
    onStatus(`当前网络连通性测试完成：平均 ${avgMs}ms（${samples.join(' / ')}ms）`);
  };

  const badgeClass =
    monitor.status === 'healthy'
      ? 'cf-tone-ok'
      : monitor.status === 'degraded'
        ? 'cf-tone-warn'
        : 'bg-paper text-ink-muted border border-hairline';

  const { summary } = monitor;
  const activeIsps = monitor.ispBreakdown.filter((i) => i.requests > 0);

  return (
    <section className="rounded-[20px] border border-hairline bg-surface p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Globe className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[18px] font-medium text-ink">中国大陆访问监控与连通性诊断</h2>
            <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${badgeClass}`}>
              {monitor.statusLabel}
            </span>
          </div>
          <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
            汇总真实大陆访客（CN）的运营商落点、Cloudflare 边缘机房绕行比、TCP 握手延迟与国内 DNS 解析健康度，快速定位国内连接超时原因。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={probingDns}
            onClick={() => void runDnsProbe()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-cta-bg px-3.5 text-[12.5px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50"
          >
            {probingDns ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Radar className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{probingDns ? '拨测国内 DNS 中…' : '国内 DNS 与网络拨测'}</span>
          </button>

          <button
            type="button"
            disabled={pingingLocal}
            onClick={() => void runLocalLatencyTest()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            {pingingLocal ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{pingingLocal ? '测速中…' : '测当前网络延迟'}</span>
          </button>

          <button
            type="button"
            onClick={() => onInspectLogs('cn')}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-accent hover:bg-surface-hover"
          >
            <span>查看大陆访客明细</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 4 Core Mainland China KPIs */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[12px] text-ink-muted">大陆真实请求 / 独立 IP</div>
          <div className="tabular-nums-mono mt-1.5 text-[22px] font-semibold text-ink">
            {summary.chinaRequests.toLocaleString('en-US')}
            <span className="ml-1.5 text-[13px] font-normal text-ink-muted">
              / {summary.chinaUniqueIps} IP
            </span>
          </div>
          <div className="mt-1 text-[11.5px] text-ink-muted">
            占本站采样 {summary.chinaSharePct}%
            {monitor.cfZoneChina.available
              ? ` · CF 全量 CN ${monitor.cfZoneChina.requests.toLocaleString('en-US')} (${monitor.cfZoneChina.sharePct}%, ${formatBytes(monitor.cfZoneChina.bytes)})`
              : ''}
          </div>
        </div>

        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[12px] text-ink-muted">大陆客户端 TCP 延迟 (P50 / P95)</div>
          <div
            className={`tabular-nums-mono mt-1.5 text-[22px] font-semibold ${
              summary.chinaP95RttMs !== null && summary.chinaP95RttMs >= 260
                ? 'text-postmark'
                : 'text-ink'
            }`}
          >
            {summary.chinaP50RttMs !== null ? `${summary.chinaP50RttMs}ms` : '—'}
            <span className="ml-1.5 text-[13px] font-normal text-ink-muted">
              / {summary.chinaP95RttMs !== null ? `${summary.chinaP95RttMs}ms` : '—'}
            </span>
          </div>
          <div className="mt-1 text-[11.5px] text-ink-muted">
            大陆均值 {summary.chinaAvgRttMs !== null ? `${summary.chinaAvgRttMs}ms` : '—'} · 海外均值{' '}
            {summary.overseasAvgRttMs !== null ? `${summary.overseasAvgRttMs}ms` : '—'}
          </div>
        </div>

        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[12px] text-ink-muted">大陆请求成功率</div>
          <div
            className={`tabular-nums-mono mt-1.5 text-[22px] font-semibold ${
              summary.chinaSuccessRatePct !== null && summary.chinaSuccessRatePct < 92
                ? 'text-postmark'
                : 'text-ink'
            }`}
          >
            {summary.chinaSuccessRatePct !== null ? `${summary.chinaSuccessRatePct}%` : '—'}
          </div>
          <div className="mt-1 text-[11.5px] text-ink-muted">
            异常 {summary.chinaErrorCount} 次 · 最近大陆访问：{formatClock(summary.lastChinaHitAt)}
          </div>
        </div>

        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[12px] text-ink-muted">长途绕行比 & HTTP/3 占比</div>
          <div
            className={`tabular-nums-mono mt-1.5 text-[22px] font-semibold ${
              summary.detourSharePct >= 50 ? 'text-postmark' : 'text-ink'
            }`}
          >
            {summary.detourSharePct}%
            <span className="ml-1.5 text-[13px] font-normal text-ink-muted">
              绕美/欧 · H3 {summary.http3SharePct}%
            </span>
          </div>
          <div className="mt-1 text-[11.5px] text-ink-muted">
            非亚太边缘机房（如 LAX/SJC）易致晚高峰超时
          </div>
        </div>
      </div>

      {/* Local browser ping banner */}
      {localPing && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-accent/30 bg-paper px-4 py-2.5 text-[12.5px]">
          <div className="flex items-center gap-2 text-ink">
            <Signal className="h-4 w-4 text-accent" aria-hidden="true" />
            <span>
              当前浏览器实测（3 次无缓存探测）：
              {localPing.samplesMs.length > 0 ? (
                <strong className="tabular-nums-mono ml-1 text-accent">
                  最低 {localPing.minMs}ms · 平均 {localPing.avgMs}ms · 最高 {localPing.maxMs}ms
                </strong>
              ) : (
                <strong className="ml-1 text-postmark">全部失败</strong>
              )}
              {localPing.failed > 0 ? `（失败 ${localPing.failed} 次）` : ''}
            </span>
          </div>
          <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
            样本：{localPing.samplesMs.map((m) => `${m}ms`).join(' / ') || '无'}
          </span>
        </div>
      )}

      {/* Diagnostics */}
      <div className="mt-4 rounded-[16px] border border-hairline bg-paper p-4">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          {monitor.status === 'healthy' ? (
            <CheckCircle2 className="h-4 w-4 text-accent" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-postmark" aria-hidden="true" />
          )}
          <span>自动链路诊断结论</span>
        </div>
        <ul className="mt-2 mb-0 list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-ink-muted">
          {monitor.diagnostics.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>

      {/* 3-Column Breakdown: ISPs, Edge PoPs, Provinces/Regions */}
      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        {/* ISPs */}
        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[13px] font-medium text-ink">国内运营商分项（ASN 识别）</div>
          {activeIsps.length === 0 ? (
            <p className="mt-2.5 mb-0 text-[12px] text-ink-muted">
              暂无中国大陆运营商采样数据（有大陆直连请求后自动按电信/联通/移动/教育网分类汇总）。
            </p>
          ) : (
            <div className="mt-2.5 space-y-2">
              {activeIsps.map((item) => (
                <div
                  key={item.ispGroup}
                  className="flex items-center justify-between gap-2 rounded-[10px] bg-surface px-3 py-2 text-[12px]"
                >
                  <div>
                    <div className="font-medium text-ink">{item.label}</div>
                    <div className="tabular-nums-mono text-[11px] text-ink-muted">
                      {item.requests} 次 · {item.uniqueIps} IP
                      {item.topColo ? ` · 主节点 ${item.topColo}` : ''}
                    </div>
                  </div>
                  <div className="tabular-nums-mono text-right">
                    <div
                      className={
                        item.avgRttMs !== null && item.avgRttMs >= 240
                          ? 'font-medium text-postmark'
                          : 'font-medium text-ink'
                      }
                    >
                      {item.avgRttMs !== null ? `${item.avgRttMs}ms` : '—'}
                    </div>
                    {item.errorCount > 0 && (
                      <div className="text-[10.5px] text-postmark">{item.errorCount} 异常</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Edge PoPs */}
        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[13px] font-medium text-ink">大陆流量命中边缘机房</div>
          {monitor.edgePops.length === 0 ? (
            <p className="mt-2.5 mb-0 text-[12px] text-ink-muted">
              暂无大陆边缘机房落点记录。
            </p>
          ) : (
            <div className="mt-2.5 space-y-2">
              {monitor.edgePops.map((pop) => (
                <div key={pop.colo} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="flex items-center gap-1.5 text-ink">
                      <span>{pop.label}</span>
                      {pop.isLongDetour && (
                        <span className="cf-tone-warn rounded-full px-1.5 py-0.2 text-[10px]">
                          绕行
                        </span>
                      )}
                    </span>
                    <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                      {pop.sharePct}% ({pop.requests})
                      {pop.avgRttMs !== null ? ` · ${pop.avgRttMs}ms` : ''}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
                    <div
                      className={`h-full rounded-full ${pop.isLongDetour ? 'bg-postmark' : 'bg-accent'}`}
                      style={{ width: `${Math.min(100, Math.max(4, pop.sharePct))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Regions + Adjacent PoP status */}
        <div className="rounded-[16px] border border-hairline bg-paper p-4">
          <div className="text-[13px] font-medium text-ink">大陆省份/城市 & 亚太节点状态</div>
          {monitor.topRegions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {monitor.topRegions.map((reg) => (
                <span
                  key={reg.region}
                  className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11px] text-ink"
                >
                  {reg.region} · {reg.requests}
                </span>
              ))}
            </div>
          )}

          {monitor.adjacentStatusComponents.length > 0 ? (
            <div className="mt-3 space-y-1.5">
              <div className="text-[11.5px] text-ink-muted">Cloudflare 亚太/美西关键机房官方状态</div>
              <div className="grid grid-cols-2 gap-1.5">
                {monitor.adjacentStatusComponents.slice(0, 8).map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-1 rounded-[8px] bg-surface px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="truncate text-ink" title={c.name}>
                      {c.name}
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.2 text-[10px] ${
                        c.status === 'operational' ? 'cf-tone-ok' : 'cf-tone-warn'
                      }`}
                    >
                      {c.status === 'operational' ? '正常' : c.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="mt-2.5 mb-0 text-[12px] text-ink-muted">
              暂无亚太机房状态细分组件。
            </p>
          )}
        </div>
      </div>

      {/* Active DNS & Network Probe Result */}
      {probeResult && (
        <div className="mt-4 rounded-[16px] border border-hairline-strong bg-paper p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
              <Activity className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>国内 DNS 解析与 Cloudflare 网络配置拨测（{probeResult.targetHost}）</span>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                probeResult.verdict === 'healthy'
                  ? 'cf-tone-ok'
                  : probeResult.verdict === 'issue'
                    ? 'cf-tone-err'
                    : 'cf-tone-warn'
              }`}
            >
              {probeResult.verdict === 'healthy'
                ? 'DNS 与基础配置正常'
                : probeResult.verdict === 'issue'
                  ? '发现解析异常'
                  : '存在传输层优化项'}
            </span>
          </div>

          {probeResult.resolvers.length > 0 && (
            <div className="mt-3 grid gap-2.5 md:grid-cols-3">
              {probeResult.resolvers.map((r) => (
                <div key={r.id} className="rounded-[12px] border border-hairline bg-surface p-3 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{r.name}</span>
                    <span
                      className={`tabular-nums-mono rounded-full px-2 py-0.5 text-[10.5px] ${
                        r.ok && !r.suspicious ? 'cf-tone-ok' : 'cf-tone-warn'
                      }`}
                    >
                      {r.ok ? `${r.latencyMs}ms` : '超时'}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-muted">{r.regionLabel}</div>
                  <div className="tabular-nums-mono mt-2 space-y-0.5 text-[11.5px] text-ink">
                    <div>A：{r.aRecords.length > 0 ? r.aRecords.join(', ') : '无'}</div>
                    <div>AAAA：{r.aaaaRecords.length > 0 ? r.aaaaRecords.slice(0, 2).join(', ') : '无'}</div>
                  </div>
                  <div className="mt-1.5 text-[11px] text-ink-muted">{r.note}</div>
                </div>
              ))}
            </div>
          )}

          {probeResult.zoneNetworkSettings.available && (
            <div className="tabular-nums-mono mt-3 flex flex-wrap gap-2 text-[11.5px]">
              <span className="rounded-full border border-hairline bg-surface px-3 py-1 text-ink">
                HTTP/3 (QUIC):{' '}
                <strong
                  className={
                    probeResult.zoneNetworkSettings.http3 === 'on' ? 'text-postmark' : 'text-accent'
                  }
                >
                  {probeResult.zoneNetworkSettings.http3 ?? '未知'}
                </strong>
              </span>
              <span className="rounded-full border border-hairline bg-surface px-3 py-1 text-ink">
                IPv6: <strong>{probeResult.zoneNetworkSettings.ipv6 ?? '未知'}</strong>
              </span>
              <span className="rounded-full border border-hairline bg-surface px-3 py-1 text-ink">
                TLS 1.3: <strong>{probeResult.zoneNetworkSettings.tls13 ?? '未知'}</strong>
              </span>
              <span className="rounded-full border border-hairline bg-surface px-3 py-1 text-ink">
                最低 TLS: <strong>{probeResult.zoneNetworkSettings.minTlsVersion ?? '未知'}</strong>
              </span>
            </div>
          )}

          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div>
              <div className="text-[12px] font-medium text-ink">拨测发现</div>
              <ul className="mt-1 mb-0 list-disc space-y-1 pl-4 text-[12px] text-ink-muted">
                {probeResult.findings.map((f, idx) => (
                  <li key={idx}>{f}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="text-[12px] font-medium text-ink">国内连接超时排查与优化建议</div>
              <ul className="mt-1 mb-0 list-disc space-y-1 pl-4 text-[12px] text-ink-muted">
                {probeResult.recommendations.map((rec, idx) => (
                  <li key={idx}>{rec}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* External Multi-ISP China Ping Tools */}
      {isPublicDomain && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-ink-muted">
          <span>第三方全国三网实测（电信 / 联通 / 移动多省节点）：</span>
          <a
            href={`https://www.itdog.cn/http/${encodeURIComponent(cleanDomain)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-ink no-underline hover:bg-surface-hover"
          >
            <span>ITDOG 全国 HTTP 测速</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href={`https://www.itdog.cn/tcping/${encodeURIComponent(cleanDomain)}:443`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-ink no-underline hover:bg-surface-hover"
          >
            <span>ITDOG 全国 TCP 443 拨测</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href={`https://www.boce.com/http/${encodeURIComponent(cleanDomain)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-ink no-underline hover:bg-surface-hover"
          >
            <span>拨测 Boce</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      )}
    </section>
  );
}
