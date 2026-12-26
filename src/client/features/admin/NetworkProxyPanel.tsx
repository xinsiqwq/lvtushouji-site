import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Cpu,
  FileWarning,
  Gauge,
  Globe2,
  HardDrive,
  Layers,
  Loader2,
  MapPin,
  MemoryStick,
  MonitorSmartphone,
  Network,
  Power,
  Radio,
  RefreshCw,
  RotateCw,
  Save,
  ServerCog,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import type {
  SiteSecurityLimits,
  VpsActiveClient,
  VpsAgentConfig,
  VpsAlert,
  VpsCommandName,
  VpsDailyPoint,
  VpsDeviceAlias,
  VpsErrorLogEntry,
  VpsHistoryPoint,
  VpsIpGeoSummary,
  VpsLineHealth,
  VpsLiveFrame,
  VpsLiveTokenResponse,
  VpsProcessEntry,
  VpsServiceStat,
  VpsSshLoginEntry,
  VpsSshSession,
  VpsStatusResponse,
  VpsTopEntry,
  VpsUpstreamLatency,
} from '../../../shared/vps-types';
import { apiJson } from '../../lib/api';
import VpsDevicesTab, {
  formatGeoText,
  isUnknownProxyClient,
  isValidIpv4Address,
  lookupGeo,
  useVpsIpGeoMap,
  type VpsConfirmation,
} from './VpsDevicesTab';

type Props = {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

const POLL_MS = 60_000;
const LIVE_RING_MAX = 120;
const LIVE_CONNECT_TIMEOUT_MS = 12_000;
const LIVE_NOTICE_EXPIRED = '5 分钟实时会话已到期，已自动切回常规心跳（可随时重新开启）';
const LIVE_NOTICE_HIDDEN = '标签页切入后台已暂停实时推流，切回后自动恢复';
const LIVE_NOTICE_FALLBACK = '无法直连 cn.lvtushouji.xyz 实时流，已自动保持 Cloudflare 60 秒轮询';
const LIVE_NOTICE_AUTO_FALLBACK =
  '暂未直连 cn.lvtushouji.xyz 实时流，已自动保持常规心跳轮询（可点「实时 1s」重试）';
const LIVE_NOTICE_CSP_BLOCKED =
  '当前页面安全策略拦截了 cn.lvtushouji.xyz 实时流（旧页面或缓存外壳），请按 Ctrl+Shift+R 刷新页面后再试';
const LIVE_NOTICE_TIMEOUT =
  '直连 cn.lvtushouji.xyz 实时流超时（12 秒），已自动保持 Cloudflare 60 秒轮询';

type LivePhase = 'idle' | 'connecting' | 'live' | 'renewing';
type TrendView = 'live' | '24h' | '30d';
type PanelTab = 'overview' | 'devices' | 'web-security' | 'ops-config';
type LiveRingPoint = {
  t: number;
  cpu: number;
  mem: number;
  rx: number;
  tx: number;
  rps: number;
  hit: number;
  conn: number;
  pconn: number;
};

type Confirmation = VpsConfirmation;

const inputCls =
  'tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink';
const cardCls = 'rounded-[20px] min-w-0 bg-surface p-4 sm:p-6';
const ghostBtn =
  'inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-page px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover disabled:opacity-40';

/* ------------------------------ formatters ------------------------------ */

function fmtRate(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${bytes.toFixed(0)} B/s`;
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

function fmtMbText(mb: number): string {
  if (!Number.isFinite(mb) || mb < 0) return '0 MB';
  return mb >= 100 ? `${Math.round(mb)} MB` : `${Number(mb.toFixed(1))} MB`;
}

function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} 天 ${h} 小时` : h > 0 ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

function fmtAgo(iso: string, nowMs: number): string {
  const sec = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (sec < 90) return `${sec} 秒前`;
  if (sec < 5400) return `${Math.round(sec / 60)} 分钟前`;
  return `${(sec / 3600).toFixed(1)} 小时前`;
}

function fmtUntil(iso: string, nowMs: number): string {
  const min = Math.round((Date.parse(iso) - nowMs) / 60_000);
  if (min <= 0) return '即将解封';
  if (min < 120) return `${min} 分钟后解封`;
  return `${(min / 60).toFixed(1)} 小时后解封`;
}

function fmtCountdown(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
  const ss = String(clamped % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function fmtShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(11, 19) || iso;
  try {
    const d = new Date(ms);
    const sameDay = d.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat('zh-CN', {
      ...(sameDay ? {} : { month: '2-digit', day: '2-digit' }),
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return iso.slice(11, 19) || iso;
  }
}

function fmtShortDay(day: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.slice(5) : day;
}

function calcCacheHitPct(hit: number, miss: number, expired = 0): number {
  const cacheable = Math.max(0, hit) + Math.max(0, miss) + Math.max(0, expired);
  return cacheable > 0 ? (Math.max(0, hit) / cacheable) * 100 : 0;
}

function parseLiveFrame(raw: string): VpsLiveFrame | null {
  try {
    const parsed = JSON.parse(raw) as Partial<VpsLiveFrame> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.t !== 'number' || !Number.isFinite(parsed.t)) return null;
    if (!parsed.host || typeof parsed.host.cpuPct !== 'number') return null;
    if (!parsed.nginx || typeof parsed.nginx.rps !== 'number') return null;
    if (!parsed.proxy || typeof parsed.proxy.established !== 'number') return null;
    return {
      t: parsed.t,
      intervalSec:
        typeof parsed.intervalSec === 'number' && Number.isFinite(parsed.intervalSec) && parsed.intervalSec > 0
          ? parsed.intervalSec
          : 2,
      host: parsed.host,
      traffic: parsed.traffic ?? null,
      nginx: {
        active: Boolean(parsed.nginx.active),
        activeConns: Number(parsed.nginx.activeConns) || 0,
        certDaysLeft: parsed.nginx.certDaysLeft ?? null,
        rps: Number(parsed.nginx.rps) || 0,
        bytesOutBps: Number(parsed.nginx.bytesOutBps) || 0,
        s2xx: Number(parsed.nginx.s2xx) || 0,
        s3xx: Number(parsed.nginx.s3xx) || 0,
        s4xx: Number(parsed.nginx.s4xx) || 0,
        s5xx: Number(parsed.nginx.s5xx) || 0,
        blocked: Number(parsed.nginx.blocked) || 0,
        limited: Number(parsed.nginx.limited) || 0,
        cacheHit: Number(parsed.nginx.cacheHit) || 0,
        cacheMiss: Number(parsed.nginx.cacheMiss) || 0,
        cacheBypass: Number(parsed.nginx.cacheBypass) || 0,
        cacheExpired: Number(parsed.nginx.cacheExpired) || 0,
      },
      proxy: parsed.proxy,
      services: Array.isArray(parsed.services) ? parsed.services : [],
      recentErrors: Array.isArray(parsed.recentErrors) ? parsed.recentErrors : [],
      ...(parsed.upstreamLatency !== undefined ? { upstreamLatency: parsed.upstreamLatency } : {}),
      ...(Array.isArray(parsed.activeClients) ? { activeClients: parsed.activeClients } : {}),
      ...(Array.isArray(parsed.recentClients) ? { recentClients: parsed.recentClients } : {}),
      ...(parsed.lineHealth !== undefined ? { lineHealth: parsed.lineHealth } : {}),
      ...(Array.isArray(parsed.processes) ? { processes: parsed.processes } : {}),
      ...(Array.isArray(parsed.sshSessions) ? { sshSessions: parsed.sshSessions } : {}),
      ...(Array.isArray(parsed.sshLogins) ? { sshLogins: parsed.sshLogins } : {}),
      ...(parsed.applied && typeof parsed.applied === 'object'
        ? {
            applied: {
              configHash: typeof parsed.applied.configHash === 'string' ? parsed.applied.configHash : '',
              appliedAt: typeof parsed.applied.appliedAt === 'string' ? parsed.applied.appliedAt : '',
              controlEnabled: parsed.applied.controlEnabled === true,
              localControlAllowed: parsed.applied.localControlAllowed === true,
              errors: Array.isArray(parsed.applied.errors)
                ? parsed.applied.errors.filter((e): e is string => typeof e === 'string')
                : [],
            },
          }
        : {}),
    };
  } catch {
    return null;
  }
}

/* ------------------------------ charts & widgets ------------------------------ */

function Sparkline({ values, color, max }: { values: number[]; color: string; max?: number }) {
  if (values.length < 2) {
    return <div className="flex h-[44px] items-center text-[11.5px] text-ink-muted">数据积累中…</div>;
  }
  const top = max ?? Math.max(1, ...values);
  const w = 240;
  const h = 44;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - (Math.min(v, top) / top) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-[44px] w-full" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function DailyBarChart({
  items,
  color,
  max,
}: {
  items: Array<{ day: string; value: number; tip: string }>;
  color: string;
  max?: number;
}) {
  if (items.length === 0) {
    return <div className="flex h-[56px] items-center text-[11.5px] text-ink-muted">暂无日级数据</div>;
  }
  const top = max ?? Math.max(0.01, ...items.map((x) => x.value));
  const w = 240;
  const h = 44;
  const slot = w / Math.max(items.length, 1);
  const barW = Math.max(2.5, Math.min(18, slot * 0.72));
  const firstDay = items[0]?.day ?? '';
  const lastDay = items[items.length - 1]?.day ?? '';
  return (
    <div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-[44px] w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label="30 天趋势柱状图"
      >
        {items.map((item, idx) => {
          const ratio = Math.min(1, Math.max(0, item.value / top));
          const barH = item.value > 0 ? Math.max(3, ratio * (h - 4)) : 1.5;
          const x = idx * slot + (slot - barW) / 2;
          const y = h - barH;
          return (
            <g key={item.day}>
              <title>{item.tip}</title>
              <rect
                x={x.toFixed(1)}
                y={y.toFixed(1)}
                width={barW.toFixed(1)}
                height={barH.toFixed(1)}
                rx="1.5"
                fill={color}
                fillOpacity={item.value > 0 ? 0.88 : 0.25}
              />
            </g>
          );
        })}
      </svg>
      <div className="tabular-nums-mono mt-1 flex items-center justify-between text-[10.5px] text-ink-muted">
        <span>{fmtShortDay(firstDay)}</span>
        {items.length > 1 && <span>{fmtShortDay(lastDay)}</span>}
      </div>
    </div>
  );
}

function DualSparkline({
  primary,
  secondary,
  days,
  primaryColor,
  secondaryColor,
  max = 100,
}: {
  primary: number[];
  secondary: number[];
  days: string[];
  primaryColor: string;
  secondaryColor: string;
  max?: number;
}) {
  if (primary.length === 0) {
    return <div className="flex h-[56px] items-center text-[11.5px] text-ink-muted">暂无日级数据</div>;
  }
  const w = 240;
  const h = 44;
  const toY = (v: number) => h - 3 - (Math.min(Math.max(v, 0), max) / max) * (h - 6);
  const toPoints = (vals: number[]) =>
    vals
      .map((v, i) => {
        const x = vals.length === 1 ? w / 2 : (i / (vals.length - 1)) * w;
        return `${x.toFixed(1)},${toY(v).toFixed(1)}`;
      })
      .join(' ');
  const firstDay = days[0] ?? '';
  const lastDay = days[days.length - 1] ?? '';
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-[44px] w-full" preserveAspectRatio="none" aria-hidden="true">
        {primary.length === 1 ? (
          <>
            <circle cx={w / 2} cy={toY(primary[0] ?? 0)} r="3" fill={primaryColor} />
            <circle cx={w / 2} cy={toY(secondary[0] ?? 0)} r="3" fill={secondaryColor} />
          </>
        ) : (
          <>
            <polyline points={toPoints(primary)} fill="none" stroke={primaryColor} strokeWidth="1.6" strokeLinejoin="round" />
            <polyline
              points={toPoints(secondary)}
              fill="none"
              stroke={secondaryColor}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </>
        )}
      </svg>
      <div className="tabular-nums-mono mt-1 flex items-center justify-between text-[10.5px] text-ink-muted">
        <span>{fmtShortDay(firstDay)}</span>
        <span className="inline-flex items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: primaryColor }} />
            CPU
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: secondaryColor }} />
            内存
          </span>
        </span>
        {days.length > 1 && <span>{fmtShortDay(lastDay)}</span>}
      </div>
    </div>
  );
}

function LineHealthCard({ lineHealth, isLive }: { lineHealth: VpsLineHealth | null; isLive: boolean }) {
  const cake = lineHealth?.cake ?? null;
  const cakeDelayWarn = Boolean(cake && cake.avDelayMs >= 30);
  const failedProbes = lineHealth?.probes?.filter((p) => !p.ok) ?? [];

  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Gauge className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">9929 线路体检 &amp; CAKE 队列健康</h2>
          {isLive && (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
              实时同步
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {cakeDelayWarn && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11.5px] font-medium text-amber-500">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              CAKE 排队延迟预警
            </span>
          )}
          {failedProbes.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-0.5 text-[11.5px] font-medium text-red-500">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              出站探针异常 ({failedProbes.length})
            </span>
          )}
        </div>
      </div>

      {!lineHealth ? (
        <p className="mt-3 mb-0 text-[12.5px] text-ink-muted">
          暂无线路体检数据（等待 Agent v1.2 上报 CAKE 队列、客户端 RTT 与三路出站探针）。
        </p>
      ) : (
        <div className="mt-4 space-y-4">
          {/* CAKE queue health */}
          <div
            className={`rounded-[16px] border p-3.5 ${
              cakeDelayWarn ? 'border-amber-500/45 bg-amber-500/[0.04]' : 'border-hairline bg-paper'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-ink">CAKE 队列调度状态</span>
              {cake ? (
                <span className="tabular-nums-mono rounded-full bg-page px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  整形带宽 {cake.bandwidth || 'unlimited'}
                </span>
              ) : (
                <span className="text-[11.5px] text-ink-muted">未检测到 tc-cake 规则</span>
              )}
            </div>
            {cake ? (
              <div className="tabular-nums-mono mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">整形带宽</span>
                  <span className="mt-0.5 block text-[14px] font-medium text-ink">
                    {cake.bandwidth || '—'}
                  </span>
                </div>
                <div
                  className={`rounded-[12px] px-3 py-2 ${
                    cakeDelayWarn ? 'bg-amber-500/15 text-amber-500' : 'bg-page/70'
                  }`}
                >
                  <span className={`block text-[11px] ${cakeDelayWarn ? 'text-amber-500' : 'text-ink-muted'}`}>
                    平均排队延迟
                  </span>
                  <span
                    className={`mt-0.5 block text-[14px] font-medium ${
                      cakeDelayWarn ? 'text-amber-500' : 'text-ink'
                    }`}
                  >
                    {cake.avDelayMs.toFixed(1)} ms
                  </span>
                </div>
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">峰值延迟</span>
                  <span
                    className={`mt-0.5 block text-[14px] font-medium ${
                      cake.pkDelayMs >= 60 ? 'text-amber-500' : 'text-ink'
                    }`}
                  >
                    {cake.pkDelayMs.toFixed(1)} ms
                  </span>
                </div>
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">队列丢包</span>
                  <span className="mt-0.5 block text-[14px] font-medium text-ink">
                    {cake.drops.toLocaleString()}
                  </span>
                </div>
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">当前积压</span>
                  <span className="mt-0.5 block text-[14px] font-medium text-ink">
                    {fmtBytes(cake.backlogBytes)}
                  </span>
                </div>
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">稀疏 / 大流并发</span>
                  <span className="mt-0.5 block text-[14px] font-medium text-ink">
                    {cake.spFlows} / {cake.bkFlows}
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-2 mb-0 text-[12px] text-ink-muted">
                当前网卡未启用 CAKE 队列或暂无队列指标上报。
              </p>
            )}
          </div>

          {/* Client connection quality + 3 outbound probe capsules */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-[16px] border border-hairline bg-paper p-3.5">
              <div className="text-[13px] font-medium text-ink">客户端连接实时质量</div>
              <div className="tabular-nums-mono mt-2.5 grid grid-cols-3 gap-2.5">
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">P50 RTT</span>
                  <span className="mt-0.5 block text-[15px] font-medium text-ink">
                    {lineHealth.clientRttP50Ms !== null ? `${lineHealth.clientRttP50Ms.toFixed(0)} ms` : '—'}
                  </span>
                </div>
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">P95 RTT</span>
                  <span
                    className={`mt-0.5 block text-[15px] font-medium ${
                      lineHealth.clientRttP95Ms !== null && lineHealth.clientRttP95Ms >= 250
                        ? 'text-amber-500'
                        : 'text-ink'
                    }`}
                  >
                    {lineHealth.clientRttP95Ms !== null ? `${lineHealth.clientRttP95Ms.toFixed(0)} ms` : '—'}
                  </span>
                </div>
                <div className="rounded-[12px] bg-page/70 px-3 py-2">
                  <span className="block text-[11px] text-ink-muted">重传率</span>
                  <span
                    className={`mt-0.5 block text-[15px] font-medium ${
                      lineHealth.retransRatePct >= 5
                        ? 'text-red-500'
                        : lineHealth.retransRatePct >= 2
                          ? 'text-amber-500'
                          : 'text-ink'
                    }`}
                  >
                    {lineHealth.retransRatePct.toFixed(2)}%
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-[16px] border border-hairline bg-paper p-3.5">
              <div className="text-[13px] font-medium text-ink">出站探针状态</div>
              {lineHealth.probes.length === 0 ? (
                <p className="mt-2.5 mb-0 text-[12px] text-ink-muted">暂无出站探针结果。</p>
              ) : (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {lineHealth.probes.map((probe) => (
                    <div
                      key={`${probe.name}-${probe.target}`}
                      title={probe.target}
                      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] ${
                        probe.ok
                          ? 'border-emerald-500/30 bg-emerald-500/[0.06] text-ink'
                          : 'border-red-500/40 bg-red-500/[0.08] text-red-500'
                      }`}
                    >
                      <span
                        className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                          probe.ok ? 'bg-emerald-500' : 'bg-red-500'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="font-medium">{probe.name}</span>
                      <span className="tabular-nums-mono text-[12px] text-ink-muted">
                        {probe.rttMs !== null
                          ? `${probe.rttMs.toFixed(0)} ms`
                          : probe.ok
                            ? '正常'
                            : '超时/失败'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function ProcessesCard({
  processes,
  memTotalMb,
  memUsedMb,
  swapUsedMb,
  isLive,
}: {
  processes: VpsProcessEntry[];
  memTotalMb: number;
  memUsedMb: number;
  swapUsedMb: number;
  isLive: boolean;
}) {
  const top6 = processes.slice(0, 6);
  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MemoryStick className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">Top 6 内存 / CPU 进程</h2>
          {isLive && (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
              实时同步
            </span>
          )}
        </div>
        <span className="tabular-nums-mono text-[12px] text-ink-muted">
          已用 {fmtMbText(memUsedMb)} / {fmtMbText(memTotalMb)}
          {swapUsedMb > 0 ? ` · Swap ${fmtMbText(swapUsedMb)}` : ''}
        </span>
      </div>

      {top6.length === 0 ? (
        <p className="mt-3 mb-0 text-[12.5px] text-ink-muted">
          暂无进程资源排行（需要 Agent v1.2 上报，用于 1GB 小内存 OOM 预警）。
        </p>
      ) : (
        <div className="mt-3.5 space-y-2">
          {top6.map((proc) => {
            const memRatio = memTotalMb > 0 ? Math.min(100, (proc.memMb / memTotalMb) * 100) : 0;
            const highMem = memRatio >= 30 || proc.memMb >= 250;
            return (
              <div
                key={`${proc.pid}-${proc.name}`}
                className="rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono font-medium text-ink">{proc.name}</span>
                    <span className="tabular-nums-mono rounded bg-page px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                      PID {proc.pid}
                    </span>
                  </div>
                  <div className="tabular-nums-mono flex items-center gap-3 text-[12px]">
                    <span className={highMem ? 'font-medium text-amber-500' : 'text-ink'}>
                      {fmtMbText(proc.memMb)}
                      {memTotalMb > 0 && (
                        <span className="ml-1 text-[11px] text-ink-muted">({memRatio.toFixed(0)}%)</span>
                      )}
                    </span>
                    <span
                      className={`min-w-[54px] text-right ${
                        proc.cpuPct >= 50 ? 'font-medium text-amber-500' : 'text-ink-muted'
                      }`}
                    >
                      CPU {proc.cpuPct.toFixed(1)}%
                    </span>
                  </div>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-page">
                  <div
                    className={`h-full rounded-full ${highMem ? 'bg-amber-500' : 'bg-accent'}`}
                    style={{ width: `${Math.max(2, memRatio)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function CoreServicesCard({ services, isLive }: { services: VpsServiceStat[]; isLive: boolean }) {
  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">核心服务状态</h2>
          {isLive && (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
              实时同步
            </span>
          )}
        </div>
        {services.length > 0 && (
          <span className="tabular-nums-mono text-[12px] text-ink-muted">
            {services.filter((s) => s.active).length} / {services.length} 运行中
          </span>
        )}
      </div>

      {services.length > 0 ? (
        <div className="mt-3.5 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {services.map((svc) => (
            <div
              key={svc.name}
              className="flex items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                      svc.active ? 'bg-emerald-500' : 'bg-red-500'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate font-mono text-[13px] font-medium text-ink">{svc.name}</span>
                </div>
                <div className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
                  <span className={svc.active ? undefined : 'text-red-500'}>
                    {svc.active ? '运行中' : '已停止'}
                  </span>
                  {svc.memoryMb !== undefined && <span> · {fmtMbText(svc.memoryMb)}</span>}
                </div>
              </div>
              <span
                className={`tabular-nums-mono shrink-0 rounded-full px-2 py-0.5 text-[11px] ${
                  svc.restarts > 0
                    ? 'bg-amber-500/15 font-medium text-amber-500'
                    : 'bg-page text-ink-muted'
                }`}
              >
                重启 {svc.restarts} 次
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-3 mb-0 text-[12.5px] text-ink-muted">暂无核心服务状态上报。</p>
      )}
    </section>
  );
}

function RecentErrorsCard({
  recentErrors,
  isLive,
}: {
  recentErrors: VpsErrorLogEntry[];
  isLive: boolean;
}) {
  const hasErrors = recentErrors.length > 0;
  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileWarning className="h-4 w-4 text-amber-500" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">Nginx / Xray 近期报错日志流</h2>
          {isLive && (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
              实时同步
            </span>
          )}
        </div>
        {hasErrors && (
          <span className="tabular-nums-mono rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11.5px] font-medium text-amber-500">
            近期报错 {recentErrors.length} 条
          </span>
        )}
      </div>

      <div className="mt-3.5">
        {!hasErrors ? (
          <p className="m-0 flex items-center gap-1.5 text-[12.5px] text-emerald-500">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            近 1 小时无 Nginx / Xray 错误日志
          </p>
        ) : (
          <details
            key="vps-errors-open"
            open
            className="rounded-[14px] border border-amber-500/30 bg-paper px-3.5 py-2.5"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-medium text-ink">
              <span className="inline-flex items-center gap-1.5 text-amber-500">
                <FileWarning className="h-4 w-4 shrink-0" aria-hidden="true" />
                近期错误日志（展开 / 收起）
              </span>
              <span className="tabular-nums-mono rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-500">
                {recentErrors.length} 条
              </span>
            </summary>
            <ul className="mt-2.5 mb-0 max-h-[260px] list-none space-y-1.5 overflow-y-auto p-0">
              {recentErrors.map((err, idx) => (
                <li
                  key={`${err.service}-${err.at}-${idx}`}
                  className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-[10px] bg-page px-2.5 py-1.5 text-[12px]"
                >
                  <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] font-medium text-amber-500">
                    {err.service}
                  </span>
                  <span className="tabular-nums-mono shrink-0 text-[11px] text-ink-muted">
                    {fmtShortTime(err.at)}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink" title={err.message}>
                    {err.message}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

function UpstreamLatencyBlock({ latency }: { latency: VpsUpstreamLatency | null }) {
  return (
    <div className="mt-3 rounded-[14px] border border-hairline bg-paper p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-ink">回源延迟分布（Nginx Upstream）</span>
        {latency && latency.samples > 0 ? (
          <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
            {latency.samples.toLocaleString()} 个回源样本
          </span>
        ) : (
          <span className="text-[11.5px] text-ink-muted">暂无样本</span>
        )}
      </div>
      {latency && latency.samples > 0 ? (
        <div className="tabular-nums-mono mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-[12px] bg-page/70 px-3 py-2">
            <span className="block text-[11px] text-ink-muted">P50 回源延迟</span>
            <span className="mt-0.5 block text-[15px] font-medium text-ink">
              {latency.p50Ms.toFixed(0)} ms
            </span>
          </div>
          <div className="rounded-[12px] bg-page/70 px-3 py-2">
            <span className="block text-[11px] text-ink-muted">P95 回源延迟</span>
            <span
              className={`mt-0.5 block text-[15px] font-medium ${
                latency.p95Ms >= 500 ? 'text-amber-500' : 'text-ink'
              }`}
            >
              {latency.p95Ms.toFixed(0)} ms
            </span>
          </div>
          <div className="rounded-[12px] bg-page/70 px-3 py-2">
            <span className="block text-[11px] text-ink-muted">最大回源延迟</span>
            <span
              className={`mt-0.5 block text-[15px] font-medium ${
                latency.maxMs >= 1000 ? 'text-amber-500' : 'text-ink'
              }`}
            >
              {latency.maxMs.toFixed(0)} ms
            </span>
          </div>
          <div className="rounded-[12px] bg-page/70 px-3 py-2">
            <span className="block text-[11px] text-ink-muted">慢请求占比 (&ge;500ms)</span>
            <span
              className={`mt-0.5 block text-[15px] font-medium ${
                latency.slowPct >= 15
                  ? 'text-red-500'
                  : latency.slowPct >= 5
                    ? 'text-amber-500'
                    : 'text-ink'
              }`}
            >
              {latency.slowPct.toFixed(1)}%
              <span className="ml-1.5 text-[11px] font-normal text-ink-muted">
                ({latency.slowCount})
              </span>
            </span>
          </div>
        </div>
      ) : (
        <p className="mt-2 mb-0 text-[12px] text-ink-muted">
          当前窗口暂无回源延迟样本（需要 Nginx 6 列日志格式与 Agent v1.2）。
        </p>
      )}
    </div>
  );
}

function SshAuditCard({
  sessions,
  logins,
  sshFailures,
  sshTopIps,
  geoMap,
  now,
  isLive,
}: {
  sessions: VpsSshSession[];
  logins: VpsSshLoginEntry[];
  sshFailures: number;
  sshTopIps: VpsTopEntry[];
  geoMap: Record<string, VpsIpGeoSummary>;
  now: number;
  isLive: boolean;
}) {
  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <UserCheck className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[17px] font-medium text-ink">SSH 实时会话与登录审计</h2>
          {isLive && (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
              实时同步
            </span>
          )}
        </div>
        <span
          className={`tabular-nums-mono rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${
            sessions.length > 0 ? 'bg-amber-500/15 text-amber-500' : 'bg-page text-ink-muted'
          }`}
        >
          在线会话 {sessions.length}
        </span>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-3">
        {/* Active SSH sessions */}
        <div>
          <h3 className="m-0 mb-2 text-[13px] font-medium text-ink">当前活跃 SSH 会话</h3>
          {sessions.length === 0 ? (
            <p className="m-0 rounded-[12px] border border-hairline bg-paper px-3 py-2.5 text-[12px] text-ink-muted">
              当前无在线 SSH 终端会话。
            </p>
          ) : (
            <ul className="m-0 list-none space-y-2 p-0">
              {sessions.map((s, idx) => {
                const geoText = formatGeoText(lookupGeo(geoMap, s.ip));
                return (
                  <li
                    key={`${s.user}-${s.tty}-${s.ip}-${idx}`}
                    className="rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-medium text-ink">
                        {s.user} <span className="text-ink-muted">({s.tty})</span>
                      </span>
                      <span className="tabular-nums-mono text-[11px] text-ink-muted">{s.since}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px]">
                      <span className="tabular-nums-mono text-ink">{s.ip}</span>
                      {geoText && (
                        <span className="inline-flex items-center gap-1 text-ink-muted">
                          <MapPin className="h-3 w-3 shrink-0 text-accent/80" aria-hidden="true" />
                          {geoText}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Recent successful SSH logins */}
        <div>
          <h3 className="m-0 mb-2 text-[13px] font-medium text-ink">近期成功登录记录</h3>
          {logins.length === 0 ? (
            <p className="m-0 rounded-[12px] border border-hairline bg-paper px-3 py-2.5 text-[12px] text-ink-muted">
              暂无近期 SSH 成功登录记录。
            </p>
          ) : (
            <ul className="m-0 max-h-[260px] list-none space-y-1.5 overflow-y-auto p-0">
              {logins.map((entry, idx) => {
                const geoText = formatGeoText(lookupGeo(geoMap, entry.ip));
                const isPassword = entry.method.toLowerCase().includes('pass');
                return (
                  <li
                    key={`${entry.user}-${entry.ip}-${entry.at}-${idx}`}
                    className="rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-medium text-ink">{entry.user}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] ${
                            isPassword
                              ? 'bg-amber-500/15 font-medium text-amber-500'
                              : 'bg-emerald-500/12 text-emerald-500'
                          }`}
                        >
                          {entry.method}
                        </span>
                      </div>
                      <span
                        className="tabular-nums-mono text-[11px] text-ink-muted"
                        title={fmtShortTime(entry.at)}
                      >
                        {fmtAgo(entry.at, now)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px]">
                      <span className="tabular-nums-mono text-ink">{entry.ip}</span>
                      {geoText && (
                        <span className="inline-flex items-center gap-1 text-ink-muted">
                          <MapPin className="h-3 w-3 shrink-0 text-accent/80" aria-hidden="true" />
                          {geoText}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Recent 15m SSH failed attempts */}
        <div>
          <TopList
            title={`SSH 登录失败来源（最近 15 分钟 ${sshFailures} 次）`}
            items={sshTopIps}
            geoMap={geoMap}
          />
        </div>
      </div>
    </section>
  );
}

function TrendCard({ title, value, children }: { title: string; value: string; children: ReactNode }) {
  return (
    <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] text-ink-muted">{title}</span>
        <span className="tabular-nums-mono text-[13px] font-medium text-ink">{value}</span>
      </div>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

function Stat({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
        {icon}
        {label}
      </div>
      <div className="tabular-nums-mono mt-1 text-[17px] font-medium text-ink">{value}</div>
      {sub && <div className="tabular-nums-mono text-[11.5px] text-ink-muted">{sub}</div>}
    </div>
  );
}

function Meter({ pct, tone = 'accent' }: { pct: number; tone?: 'accent' | 'warn' | 'danger' }) {
  const color = tone === 'danger' ? 'bg-red-500' : tone === 'warn' ? 'bg-amber-500' : 'bg-accent';
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-page">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}

function meterTone(pct: number): 'accent' | 'warn' | 'danger' {
  return pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'accent';
}

function TopList({
  title,
  items,
  mono = true,
  geoMap,
}: {
  title: string;
  items: VpsTopEntry[];
  mono?: boolean;
  geoMap?: Record<string, VpsIpGeoSummary>;
}) {
  return (
    <div>
      <h4 className="m-0 mb-1.5 text-[12.5px] font-medium text-ink">{title}</h4>
      {items.length === 0 ? (
        <p className="m-0 text-[12px] text-ink-muted">暂无数据</p>
      ) : (
        <ul className="m-0 list-none space-y-1 p-0">
          {items.map((item) => {
            const geoText = mono && geoMap ? formatGeoText(lookupGeo(geoMap, item.key)) : '';
            return (
              <li key={item.key} className="flex items-center justify-between gap-3 text-[12px]">
                <span className="min-w-0 flex-1 truncate text-ink" title={geoText ? `${item.key} (${geoText})` : item.key}>
                  <span className={mono ? 'tabular-nums-mono' : ''}>{item.key}</span>
                  {geoText && <span className="ml-1.5 text-[11px] text-ink-muted">{geoText}</span>}
                </span>
                <span className="tabular-nums-mono shrink-0 text-ink-muted">
                  {item.count}
                  {item.bad ? <span className="ml-1.5 text-postmark">异常 {item.bad}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-2.5">
      <div>
        <div className="text-[13.5px] font-medium text-ink">{label}</div>
        {hint && <div className="text-[12px] text-ink-muted">{hint}</div>}
      </div>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-accent"
      />
    </label>
  );
}

function NumField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
}) {
  return (
    <label className="text-[12.5px] text-ink-muted">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step ?? 1}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
        className={inputCls}
      />
      {hint && <span className="mt-0.5 block text-[11.5px] text-ink-muted/80">{hint}</span>}
    </label>
  );
}

function ListField({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <label className="text-[12.5px] text-ink-muted">
      {label}
      <textarea
        rows={3}
        value={value.join('\n')}
        onChange={(e) => onChange(e.target.value.split('\n'))}
        placeholder={placeholder}
        spellCheck={false}
        className={`${inputCls} resize-y font-mono`}
      />
      {hint && <span className="mt-0.5 block text-[11.5px] text-ink-muted/80">{hint}</span>}
    </label>
  );
}

function AlertRow({ alert }: { alert: VpsAlert }) {
  const tone =
    alert.level === 'critical'
      ? 'border-red-500/40 text-red-500'
      : alert.level === 'warn'
        ? 'border-amber-500/40 text-amber-500'
        : 'border-hairline text-ink-muted';
  return (
    <div className={`flex items-start gap-2.5 rounded-[14px] border bg-paper px-4 py-2.5 ${tone}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{alert.title}</div>
        <div className="text-[12px] text-ink-muted">{alert.detail}</div>
      </div>
    </div>
  );
}

const COMMAND_LABELS: Record<VpsCommandName, string> = {
  restart_xray: '重启代理服务',
  restart_hysteria: '重启 Hysteria2',
  restart_nginx: '重启 Nginx',
  reload_nginx: '重载 Nginx 配置',
  purge_cache: '清空边缘缓存',
  vacuum_journal: '一键瘦身系统日志 (50MB)',
  renew_cert: '检查并续期证书',
  unban: '解除封禁',
  flush_bans: '清空全部自动封禁',
};

const QUICK_COMMANDS: VpsCommandName[] = [
  'reload_nginx',
  'restart_nginx',
  'restart_xray',
  'restart_hysteria',
  'purge_cache',
  'vacuum_journal',
  'renew_cert',
  'flush_bans',
];

/* ------------------------------ main panel ------------------------------ */

export default function NetworkProxyPanel({ onStatus, onError }: Props) {
  const [data, setData] = useState<VpsStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [config, setConfig] = useState<VpsAgentConfig | null>(null);
  const [limits, setLimits] = useState<SiteSecurityLimits | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingLimits, setSavingLimits] = useState(false);
  const [savingDevice, setSavingDevice] = useState(false);
  const [busyCommand, setBusyCommand] = useState('');
  const [unbanIp, setUnbanIp] = useState('');
  const [loadError, setLoadError] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [livePhase, setLivePhase] = useState<LivePhase>('idle');
  const [liveFrame, setLiveFrame] = useState<VpsLiveFrame | null>(null);
  const [liveLastRxMs, setLiveLastRxMs] = useState(0);
  const [liveRing, setLiveRing] = useState<LiveRingPoint[]>([]);
  const [liveExpiresAtMs, setLiveExpiresAtMs] = useState<number | null>(null);
  const [liveRemainSec, setLiveRemainSec] = useState(0);
  const [liveIntervalSec, setLiveIntervalSec] = useState(1);
  const [liveNotice, setLiveNotice] = useState('');
  const [liveNoticeTone, setLiveNoticeTone] = useState<'info' | 'warn'>('info');
  const [trendView, setTrendView] = useState<TrendView>('24h');
  const [showAllDaily, setShowAllDaily] = useState(false);
  const [activeTab, setActiveTab] = useState<PanelTab>('overview');

  const dialog = useRef<HTMLDialogElement>(null);
  const lastRead = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const liveAbortRef = useRef<AbortController | null>(null);
  const liveSessionRef = useRef(0);
  const liveActiveRef = useRef(false);
  const liveUserStoppedRef = useRef(false);
  const livePausedByHiddenRef = useRef(false);
  const liveAutoRenewedExpRef = useRef<number | null>(null);
  const liveReconnectTimerRef = useRef<number | null>(null);
  const autoStartedLiveRef = useRef(false);
  const autoSwitchedLiveTrendRef = useRef(false);
  const mountedRef = useRef(true);
  const writing = savingConfig || savingLimits || savingDevice || Boolean(busyCommand);
  const liveRunning = livePhase !== 'idle';
  liveActiveRef.current = liveRunning;

  useEffect(() => {
    if (confirmation) dialog.current?.showModal();
  }, [confirmation]);

  const configDirty = useRef(false);
  const limitsDirty = useRef(false);

  const load = useCallback(async (silent: boolean) => {
    activeRead.current?.abort();
    const request = new AbortController();
    activeRead.current = request;
    const timer = window.setTimeout(() => request.abort('timeout'), 15_000);
    if (silent) setRefreshing(true);
    try {
      const res = await apiJson<VpsStatusResponse>('/api/admin/vps?watch=1', {
        cache: 'no-store',
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      setLoadError('');
      setData(res);
      lastRead.current = Date.now();
      setNow(Date.parse(res.serverTime) || Date.now());
      if (!configDirty.current) setConfig(res.config);
      if (!limitsDirty.current) setLimits(res.siteLimits);
    } catch (err) {
      if (!request.signal.aborted || request.signal.reason === 'timeout') {
        setLoadError(
          request.signal.aborted ? '状态请求超时' : err instanceof Error ? err.message : '加载网络与代理状态失败',
        );
      }
    } finally {
      window.clearTimeout(timer);
      if (activeRead.current === request) {
        activeRead.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const stopLive = useCallback(
    (
      notice = '',
      tone: 'info' | 'warn' = 'info',
      opts?: { refreshAfter?: boolean; userInitiated?: boolean; hiddenPause?: boolean },
    ) => {
      if (liveReconnectTimerRef.current !== null) {
        window.clearTimeout(liveReconnectTimerRef.current);
        liveReconnectTimerRef.current = null;
      }
      if (opts?.userInitiated) {
        liveUserStoppedRef.current = true;
        livePausedByHiddenRef.current = false;
      } else if (opts?.hiddenPause) {
        livePausedByHiddenRef.current = true;
      }
      liveSessionRef.current += 1;
      liveAbortRef.current?.abort('stop');
      liveAbortRef.current = null;
      liveActiveRef.current = false;
      if (!mountedRef.current) return;
      setLivePhase('idle');
      setLiveExpiresAtMs(null);
      setLiveRemainSec(0);
      setLiveFrame(null);
      setLiveLastRxMs(0);
      setLiveNotice(notice);
      setLiveNoticeTone(tone);
      if (opts?.refreshAfter && !document.hidden) {
        void load(true);
      }
    },
    [load],
  );

  const startLive = useCallback(
    async (isRenew = false, opts?: { silentFallback?: boolean }) => {
      if (liveReconnectTimerRef.current !== null) {
        window.clearTimeout(liveReconnectTimerRef.current);
        liveReconnectTimerRef.current = null;
      }
      if (document.hidden) {
        livePausedByHiddenRef.current = true;
        setLiveNotice(LIVE_NOTICE_HIDDEN);
        setLiveNoticeTone('info');
        return;
      }
      liveUserStoppedRef.current = false;
      livePausedByHiddenRef.current = false;
      autoStartedLiveRef.current = true;
      const sessionId = ++liveSessionRef.current;
      liveAbortRef.current?.abort('restart');
      const controller = new AbortController();
      liveAbortRef.current = controller;
      liveActiveRef.current = true;
      if (!isRenew) {
        autoSwitchedLiveTrendRef.current = false;
        setLiveRing([]);
      }
      setLivePhase(isRenew ? 'renewing' : 'connecting');
      setLiveNotice('');
      setLiveNoticeTone('info');

      let handshakeTimedOut = false;
      let receivedFrame = false;
      let cspBlocked = false;
      let tokenStageFailed = false;
      let liveHttpStatus: number | null = null;
      const silentFallback = Boolean(opts?.silentFallback);
      const scheduleAutoReconnect = (delayMs: number) => {
        if (!mountedRef.current || liveUserStoppedRef.current || document.hidden) return;
        if (liveReconnectTimerRef.current !== null) window.clearTimeout(liveReconnectTimerRef.current);
        liveReconnectTimerRef.current = window.setTimeout(() => {
          liveReconnectTimerRef.current = null;
          if (!mountedRef.current || liveUserStoppedRef.current || document.hidden || liveActiveRef.current) return;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          void startLive(false, { silentFallback: true });
        }, delayMs);
      };
      try {
        let tokenRes: VpsLiveTokenResponse;
        try {
          tokenRes = await apiJson<VpsLiveTokenResponse>('/api/admin/vps/live-token', {
            method: 'POST',
            cache: 'no-store',
            signal: controller.signal,
          });
        } catch (tokenErr) {
          tokenStageFailed = true;
          throw tokenErr;
        }
        if (!mountedRef.current || liveSessionRef.current !== sessionId || controller.signal.aborted) return;
        if (!tokenRes.streamUrl || !tokenRes.token) {
          tokenStageFailed = true;
          throw new Error('实时流令牌响应缺少必要字段');
        }
        const parsedUrl = new URL(tokenRes.streamUrl, window.location.origin);
        if (
          (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') ||
          parsedUrl.searchParams.has('token')
        ) {
          tokenStageFailed = true;
          throw new Error('实时流地址格式无效');
        }

        const parsedExp = Date.parse(tokenRes.expiresAt);
        const nowMs = Date.now();
        const validExp =
          Number.isFinite(parsedExp) && parsedExp > nowMs + 5_000 && parsedExp <= nowMs + 3_600_000
            ? parsedExp
            : nowMs + 300_000;
        const intervalSec = Math.max(1, Math.round(tokenRes.intervalSec || 1));

        const connectTimer = window.setTimeout(() => {
          handshakeTimedOut = true;
          controller.abort('connect-timeout');
        }, LIVE_CONNECT_TIMEOUT_MS);

        const targetHost = parsedUrl.host.toLowerCase();
        const onCspViolation = (ev: SecurityPolicyViolationEvent) => {
          const directive = (ev.effectiveDirective || ev.violatedDirective || '').toLowerCase();
          const blocked = (ev.blockedURI || '').toLowerCase();
          if (directive.startsWith('connect-src') && (!blocked || blocked.includes(targetHost))) {
            cspBlocked = true;
          }
        };
        window.addEventListener('securitypolicyviolation', onCspViolation);

        let response: Response;
        try {
          response = await fetch(tokenRes.streamUrl, {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store',
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${tokenRes.token}`,
              Accept: 'text/event-stream',
            },
          });
        } catch (fetchErr) {
          // SecurityPolicyViolationEvent is queued on the DOM task queue; allow one tick before unsubscribing.
          if (!cspBlocked && !handshakeTimedOut && !controller.signal.aborted) {
            await new Promise((resolve) => window.setTimeout(resolve, 25));
          }
          throw fetchErr;
        } finally {
          window.clearTimeout(connectTimer);
          window.removeEventListener('securitypolicyviolation', onCspViolation);
        }

        if (!mountedRef.current || liveSessionRef.current !== sessionId || controller.signal.aborted) return;
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (!response.ok || !response.body || (contentType && !contentType.includes('text/event-stream'))) {
          liveHttpStatus = response.status;
          throw new Error(`live stream HTTP ${response.status}`);
        }

        liveAutoRenewedExpRef.current = null;
        setLivePhase('live');
        setLiveExpiresAtMs(validExp);
        setLiveRemainSec(Math.max(1, Math.ceil((validExp - Date.now()) / 1000)));
        setLiveIntervalSec(intervalSec);
        setLiveNotice('');

        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let expiredReceived = false;

        try {
          while (!controller.signal.aborted && liveSessionRef.current === sessionId && mountedRef.current) {
            const { done, value } = await reader.read();
            if (done) {
              const tail = decoder.decode();
              if (tail) buffer += tail;
              const finalBlock = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
              if (finalBlock) {
                for (const line of finalBlock.split('\n')) {
                  if (line.startsWith('event:') && line.slice(6).trim() === 'expired') {
                    expiredReceived = true;
                  }
                }
              }
              break;
            }
            if (!value || value.byteLength === 0) continue;
            buffer += decoder.decode(value, { stream: true });
            const hasTrailingCr = buffer.endsWith('\r');
            const work = hasTrailingCr ? buffer.slice(0, -1) : buffer;
            const normalized = work.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const blocks = normalized.split('\n\n');
            buffer = (blocks.pop() ?? '') + (hasTrailingCr ? '\r' : '');

            for (const block of blocks) {
              if (!block.trim()) continue;
              let eventType = 'message';
              const dataLines: string[] = [];
              for (const line of block.split('\n')) {
                if (!line || line.startsWith(':')) continue;
                const colon = line.indexOf(':');
                const field = colon === -1 ? line : line.slice(0, colon);
                const rawVal = colon === -1 ? '' : line.slice(colon + 1);
                const val = rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal;
                if (field === 'event') eventType = val || 'message';
                else if (field === 'data') dataLines.push(val);
              }
              if (eventType === 'expired') {
                expiredReceived = true;
                break;
              }
              const payload = dataLines.join('\n').trim();
              if (!payload) continue;
              const frame = parseLiveFrame(payload);
              if (!frame) continue;
              if (!mountedRef.current || liveSessionRef.current !== sessionId) break;
              receivedFrame = true;
              const rxNow = Date.now();
              setLiveFrame(frame);
              setLiveLastRxMs(rxNow);
              setNow(rxNow);
              setLiveRing((prev) => {
                const mem =
                  frame.host.memTotalMb > 0
                    ? Math.round((frame.host.memUsedMb / frame.host.memTotalMb) * 1000) / 10
                    : 0;
                const hit = calcCacheHitPct(
                  frame.nginx.cacheHit,
                  frame.nginx.cacheMiss,
                  frame.nginx.cacheExpired,
                );
                const point: LiveRingPoint = {
                  t: frame.t,
                  cpu: frame.host.cpuPct,
                  mem,
                  rx: frame.host.netRxBps,
                  tx: frame.host.netTxBps,
                  rps: frame.nginx.rps,
                  hit: Math.round(hit * 10) / 10,
                  conn: frame.nginx.activeConns,
                  pconn: frame.proxy.established,
                };
                return prev.length >= LIVE_RING_MAX
                  ? [...prev.slice(-(LIVE_RING_MAX - 1)), point]
                  : [...prev, point];
              });
            }
            if (expiredReceived) break;
          }
        } finally {
          try {
            await reader.cancel();
          } catch {
            /* ignore stream cancel errors */
          }
        }

        if (!mountedRef.current || liveSessionRef.current !== sessionId) return;
        if (expiredReceived || Date.now() >= validExp - 1_500) {
          if (!document.hidden && !liveUserStoppedRef.current) {
            void startLive(true, { silentFallback: true });
          } else {
            stopLive(LIVE_NOTICE_EXPIRED, 'info', { refreshAfter: true });
          }
        } else if (!controller.signal.aborted) {
          const useCalmFallback = silentFallback && !receivedFrame;
          stopLive(
            useCalmFallback ? LIVE_NOTICE_AUTO_FALLBACK : LIVE_NOTICE_FALLBACK,
            useCalmFallback ? 'info' : 'warn',
            { refreshAfter: true },
          );
          if (receivedFrame) scheduleAutoReconnect(6_000);
        }
      } catch (err) {
        if (!mountedRef.current || liveSessionRef.current !== sessionId) return;
        if (controller.signal.aborted && !handshakeTimedOut) return;
        const useCalmFallback = silentFallback && !receivedFrame;
        let notice = useCalmFallback ? LIVE_NOTICE_AUTO_FALLBACK : LIVE_NOTICE_FALLBACK;
        let tone: 'info' | 'warn' = useCalmFallback ? 'info' : 'warn';
        if (cspBlocked) {
          notice = LIVE_NOTICE_CSP_BLOCKED;
          tone = 'warn';
        } else if (handshakeTimedOut) {
          notice = LIVE_NOTICE_TIMEOUT;
          tone = useCalmFallback ? 'info' : 'warn';
        } else if (liveHttpStatus !== null) {
          notice = `cn.lvtushouji.xyz 实时流返回 HTTP ${liveHttpStatus}，已自动保持 Cloudflare 60 秒轮询`;
          tone = 'warn';
        } else if (tokenStageFailed) {
          const msg = err instanceof Error && err.message ? err.message : '请求失败';
          notice = `实时流令牌申请失败（${msg}），已自动保持 Cloudflare 60 秒轮询`;
          tone = 'warn';
        }
        stopLive(notice, tone);
        if (receivedFrame) scheduleAutoReconnect(6_000);
      }
    },
    [stopLive],
  );

  const constrained = data?.latest?.nextSyncSec === 600 && data.config.syncIntervalSec < 600;
  useEffect(() => {
    mountedRef.current = true;
    void load(false);
    return () => {
      mountedRef.current = false;
      if (liveReconnectTimerRef.current !== null) {
        window.clearTimeout(liveReconnectTimerRef.current);
        liveReconnectTimerRef.current = null;
      }
      activeRead.current?.abort();
      liveSessionRef.current += 1;
      liveAbortRef.current?.abort('unmount');
      liveAbortRef.current = null;
    };
  }, [load]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        if (liveActiveRef.current) {
          stopLive(LIVE_NOTICE_HIDDEN, 'info', { hiddenPause: true });
        }
      } else if (livePausedByHiddenRef.current && !liveUserStoppedRef.current && !liveActiveRef.current) {
        livePausedByHiddenRef.current = false;
        void startLive(false, { silentFallback: true });
      }
    };
    const onOnline = () => {
      if (!document.hidden && !liveUserStoppedRef.current && !liveActiveRef.current && autoStartedLiveRef.current) {
        void startLive(false, { silentFallback: true });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [stopLive, startLive]);

  useEffect(() => {
    if (livePhase !== 'live' || liveExpiresAtMs === null) return;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((liveExpiresAtMs - Date.now()) / 1000));
      setLiveRemainSec(rem);
      if (
        rem <= 25 &&
        rem > 0 &&
        !document.hidden &&
        !liveUserStoppedRef.current &&
        liveAutoRenewedExpRef.current !== liveExpiresAtMs
      ) {
        liveAutoRenewedExpRef.current = liveExpiresAtMs;
        void startLive(true, { silentFallback: true });
        return;
      }
      if (rem <= 0) {
        stopLive(LIVE_NOTICE_EXPIRED, 'info', { refreshAfter: true });
      }
    };
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [livePhase, liveExpiresAtMs, stopLive, startLive]);

  useEffect(() => {
    if (livePhase === 'live' && liveRing.length >= 2 && !autoSwitchedLiveTrendRef.current) {
      autoSwitchedLiveTrendRef.current = true;
      setTrendView('live');
    }
  }, [livePhase, liveRing.length]);

  useEffect(() => {
    if (!liveRunning && liveRing.length < 2 && trendView === 'live') {
      setTrendView('24h');
    }
  }, [liveRunning, liveRing.length, trendView]);

  useEffect(() => {
    if (writing) {
      activeRead.current?.abort();
      return;
    }
    if (liveRunning) {
      return;
    }
    const interval = constrained ? 600_000 : POLL_MS;
    const poll = () => {
      if (!document.hidden && !activeRead.current && Date.now() - lastRead.current >= interval - 1000) void load(true);
    };
    const timer = window.setInterval(poll, interval);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [load, writing, constrained, liveRunning]);

  const report = data?.latest?.report ?? null;
  const receivedAt = data?.latest?.receivedAt ?? null;
  const isLiveStreaming = livePhase === 'live' || livePhase === 'renewing';
  const liveHealthy = Boolean(liveFrame && isLiveStreaming && now - liveLastRxMs <= 15_000);
  const online = useMemo(() => {
    if (liveHealthy) return true;
    if (!data || !receivedAt || loadError) return false;
    const limit = Math.max((data.latest?.nextSyncSec ?? data.config.syncIntervalSec) * 3, 180) * 1000;
    return now - Date.parse(receivedAt) <= limit;
  }, [data, receivedAt, now, loadError, liveHealthy]);

  useEffect(() => {
    if (
      data &&
      data.agentTokenConfigured &&
      online &&
      !document.hidden &&
      !autoStartedLiveRef.current &&
      livePhase === 'idle'
    ) {
      autoStartedLiveRef.current = true;
      void startLive(false, { silentFallback: true });
    }
  }, [data, online, livePhase, startLive]);
  const activeApplied = liveFrame?.applied ?? report?.applied ?? null;
  const localAllowed = activeApplied?.localControlAllowed === true;
  const appliedControlEnabled = activeApplied?.controlEnabled === true;
  const canControl =
    !refreshing && Boolean(online && data?.config.controlEnabled && localAllowed && appliedControlEnabled);

  // Fallback status re-check when waiting for node confirmation without liveFrame.applied (e.g. non-SSE or older agent)
  const pendingConfirmRetriesRef = useRef(0);
  const waitingControlConfirm = Boolean(
    online && data?.config.controlEnabled && localAllowed && !appliedControlEnabled && !writing,
  );
  useEffect(() => {
    if (!waitingControlConfirm || Boolean(liveFrame?.applied)) {
      pendingConfirmRetriesRef.current = 0;
      return;
    }
    if (pendingConfirmRetriesRef.current >= 4) return;
    const timer = window.setTimeout(() => {
      if (!mountedRef.current || document.hidden || activeRead.current) return;
      pendingConfirmRetriesRef.current += 1;
      void load(true);
    }, 4_500);
    return () => window.clearTimeout(timer);
  }, [waitingControlConfirm, liveFrame?.applied, load, receivedAt]);

  /* ---- Active v1.2 data (preferring 2s SSE frame when available) ---- */
  const activeClients = useMemo<VpsActiveClient[]>(
    () => liveFrame?.activeClients ?? report?.activeClients ?? [],
    [liveFrame?.activeClients, report?.activeClients],
  );
  const recentClients = useMemo<VpsActiveClient[]>(
    () => liveFrame?.recentClients ?? report?.recentClients ?? [],
    [liveFrame?.recentClients, report?.recentClients],
  );
  const activeLineHealth: VpsLineHealth | null =
    liveFrame?.lineHealth !== undefined ? liveFrame.lineHealth : (report?.lineHealth ?? null);
  const activeProcesses: VpsProcessEntry[] = liveFrame?.processes ?? report?.processes ?? [];
  const activeSshSessions = useMemo<VpsSshSession[]>(
    () => liveFrame?.sshSessions ?? report?.sshSessions ?? [],
    [liveFrame?.sshSessions, report?.sshSessions],
  );
  const activeSshLogins = useMemo<VpsSshLoginEntry[]>(
    () => liveFrame?.sshLogins ?? report?.sshLogins ?? [],
    [liveFrame?.sshLogins, report?.sshLogins],
  );
  const activeUpstreamLatency: VpsUpstreamLatency | null =
    liveFrame?.upstreamLatency !== undefined
      ? liveFrame.upstreamLatency
      : (report?.nginx.window.upstreamLatency ?? null);
  const activeRecentErrors: VpsErrorLogEntry[] = liveFrame?.recentErrors ?? report?.recentErrors ?? [];
  const deviceAliases = useMemo<VpsDeviceAlias[]>(() => data?.deviceAliases ?? [], [data?.deviceAliases]);

  /* ---- Auto-enrich unseen public IPs via POST /api/admin/vps/ip-geo ---- */
  const geoCandidateIps = useMemo(() => {
    const ips: string[] = [];
    for (const c of activeClients) ips.push(c.ip);
    for (const s of activeSshSessions) ips.push(s.ip);
    for (const l of activeSshLogins) ips.push(l.ip);
    for (const c of recentClients) ips.push(c.ip);
    for (const t of report?.nginx.window.topIps ?? []) ips.push(t.key);
    for (const t of report?.firewall.sshTopIps ?? []) ips.push(t.key);
    return ips;
  }, [
    activeClients,
    activeSshSessions,
    activeSshLogins,
    recentClients,
    report?.nginx.window.topIps,
    report?.firewall.sshTopIps,
  ]);

  const geoMap = useVpsIpGeoMap(data?.ipGeoMap, geoCandidateIps);

  const unknownProxyClients = useMemo(
    () => activeClients.filter((c) => isUnknownProxyClient(c, deviceAliases)),
    [activeClients, deviceAliases],
  );
  const unknownProxyCount = unknownProxyClients.length;
  const activeAlerts = useMemo<VpsAlert[]>(() => {
    const base = (data?.alerts ?? []).filter((a) => a.id !== 'unknown-proxy-device');
    if (unknownProxyCount > 0) {
      const ips = [...new Set(unknownProxyClients.map((c) => c.ip))];
      const sample = ips.slice(0, 3).join('、') + (ips.length > 3 ? ` 等 ${ips.length} 个` : '');
      base.push({
        id: 'unknown-proxy-device',
        level: 'warn',
        title: `发现 ${ips.length} 个未认证代理设备 IP`,
        detail: `以下公网 IP 正在使用代理通道且不在可信设备列表中：${sample}。`,
      });
    }
    return base;
  }, [data?.alerts, unknownProxyClients, unknownProxyCount]);
  const hasUnknownProxyAlert = unknownProxyCount > 0;

  const series = useMemo(() => {
    const h: VpsHistoryPoint[] = data?.history.filter((pt) => pt.t >= now - 86_400_000) ?? [];
    return {
      cpu: h.map((p) => p.cpu),
      mem: h.map((p) => p.mem),
      rx: h.map((p) => p.rx),
      tx: h.map((p) => p.tx),
      rps: h.map((p) => p.rps),
      hit: h.map((p) => p.hit),
      conn: h.map((p) => p.conn),
      pconn: h.map((p) => p.pconn),
      count: h.length,
    };
  }, [data, now]);

  const liveSeries = useMemo(
    () => ({
      cpu: liveRing.map((p) => p.cpu),
      mem: liveRing.map((p) => p.mem),
      rx: liveRing.map((p) => p.rx),
      tx: liveRing.map((p) => p.tx),
      rps: liveRing.map((p) => p.rps),
      hit: liveRing.map((p) => p.hit),
      conn: liveRing.map((p) => p.conn),
      pconn: liveRing.map((p) => p.pconn),
      count: liveRing.length,
    }),
    [liveRing],
  );

  const dailySummary = useMemo(() => {
    const points: VpsDailyPoint[] = data?.daily ?? [];
    const totalTrafficGb = points.reduce((acc, p) => acc + p.trafficGb, 0);
    const totalProxyGb = points.reduce((acc, p) => acc + p.proxyGb, 0);
    const totalRequests = points.reduce((acc, p) => acc + p.requests, 0);
    const totalE5 = points.reduce((acc, p) => acc + p.e5, 0);
    const maxPeakCpu = points.reduce((acc, p) => Math.max(acc, p.peakCpu), 0);
    const maxPeakMem = points.reduce((acc, p) => Math.max(acc, p.peakMem), 0);
    return {
      points,
      recentDesc: [...points].reverse(),
      totalTrafficGb,
      totalProxyGb,
      totalRequests,
      totalE5,
      maxPeakCpu,
      maxPeakMem,
    };
  }, [data]);

  const patchConfig = (fn: (c: VpsAgentConfig) => VpsAgentConfig) => {
    configDirty.current = true;
    setConfig((c) => (c ? fn(c) : c));
  };
  const patchLimits = (fn: (l: SiteSecurityLimits) => SiteSecurityLimits) => {
    limitsDirty.current = true;
    setLimits((l) => (l ? fn(l) : l));
  };

  const saveConfig = async (
    adminPassword: string,
    body: VpsAgentConfig,
    opts?: { preserveLocalDraft?: boolean; successMessage?: string },
  ) => {
    if (!body || savingConfig) return;
    setSavingConfig(true);
    onError('');
    onStatus('');
    try {
      const res = await apiJson<{ config: VpsAgentConfig; syncTrigger?: { syncUrl: string; token: string } }>(
        '/api/admin/vps/config',
        {
          method: 'PUT',
          json: { ...body, adminPassword },
        },
      );
      setData((d) => (d ? { ...d, config: res.config } : d));
      if (opts?.preserveLocalDraft && configDirty.current) {
        setConfig((c) =>
          c
            ? {
                ...c,
                controlEnabled: res.config.controlEnabled,
                edge: { ...c.edge, extraBlockedIps: res.config.edge.extraBlockedIps },
                proxy: res.config.proxy,
                proxyDevices: res.config.proxyDevices,
                updatedAt: res.config.updatedAt,
              }
            : res.config,
        );
      } else {
        configDirty.current = false;
        setConfig(res.config);
      }
      if (res.syncTrigger) {
        void fetch(res.syncTrigger.syncUrl, {
          method: 'POST',
          mode: 'cors',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${res.syncTrigger.token}` },
        })
          .catch(() => {
            /* Graceful fallback to regular heartbeat */
          })
          .finally(() => {
            window.setTimeout(() => {
              if (mountedRef.current) void load(true);
            }, 3200);
          });
      }
      onStatus(
        opts?.successMessage ??
          (body.controlEnabled ? '配置已保存，已触发节点即时同步。' : '配置已保存，远程控制已关闭。'),
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const saveLimits = async (adminPassword: string) => {
    if (!limits || savingLimits) return;
    setSavingLimits(true);
    onError('');
    onStatus('');
    try {
      const res = await apiJson<{ siteLimits: SiteSecurityLimits }>('/api/admin/vps/site-limits', {
        method: 'PUT',
        json: { ...limits, adminPassword },
      });
      limitsDirty.current = false;
      setLimits(res.siteLimits);
      setData((d) => (d ? { ...d, siteLimits: res.siteLimits } : d));
      onStatus('站点安全限制已生效。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingLimits(false);
    }
  };

  const sendCommand = (command: VpsCommandName, arg?: string) => {
    if (writing || !canControl) return;
    setConfirmation({
      title: COMMAND_LABELS[command] + (arg ? ' ' + arg : ''),
      detail: command.startsWith('restart')
        ? '重启会短暂中断当前连接。请确认没有正在进行的传输。'
        : command === 'vacuum_journal'
          ? '将把节点 systemd 日志瘦身至 50MB 以内，不影响当前运行中的服务。'
          : command === 'flush_bans'
            ? '节点上的自动封禁将全部解除。'
            : '节点收到指令后会执行操作，提交后无法撤回。',
      apply: async (adminPassword) => {
        setBusyCommand(command + (arg ?? ''));
        onError('');
        try {
          await apiJson('/api/admin/vps/commands', {
            method: 'POST',
            json: { adminPassword, command, ...(arg ? { arg } : {}) },
          });
          onStatus(`已下发「${COMMAND_LABELS[command]}」，请等待节点回报执行结果。`);
          if (command === 'unban') setUnbanIp('');
          await load(true);
        } catch (err) {
          onError(err instanceof Error ? err.message : '下发失败');
        } finally {
          setBusyCommand('');
        }
      },
    });
  };

  const toggleProxy = () => {
    if (!config || configDirty.current || !canControl) return;
    const next = {
      ...config,
      proxy: { ...config.proxy, enabled: !config.proxy.enabled },
    };
    setConfirmation({
      title: next.proxy.enabled ? '启用代理' : '停用代理',
      detail: next.proxy.enabled ? '节点将按已保存的访问规则开放代理。' : '操作会断开现有代理连接。',
      apply: (password) => saveConfig(password, next),
    });
  };

  const handleRequestDeviceConfirm = useCallback((conf: Confirmation) => {
    setConfirmation({
      title: conf.title,
      detail: conf.detail,
      apply: async (password) => {
        setSavingDevice(true);
        try {
          await conf.apply(password);
        } finally {
          setSavingDevice(false);
        }
      },
    });
  }, []);

  const handleAliasesChange = useCallback((aliases: VpsDeviceAlias[]) => {
    setData((d) => (d ? { ...d, deviceAliases: aliases } : d));
  }, []);

  const handleDeviceConfigUpdated = useCallback((nextConfig: VpsAgentConfig) => {
    setData((d) => (d ? { ...d, config: nextConfig } : d));
    if (!configDirty.current) {
      setConfig(nextConfig);
    } else {
      setConfig((c) =>
        c ? { ...c, proxyDevices: nextConfig.proxyDevices, updatedAt: nextConfig.updatedAt } : nextConfig,
      );
    }
  }, []);

  const handleBlockDeviceIp = (ip: string) => {
    if (!data || writing || refreshing || loadError) return;
    if (!isValidIpv4Address(ip)) {
      onError('边缘手动封禁列表目前仅支持 IPv4 地址。');
      return;
    }
    const existing = data.config.edge.extraBlockedIps;
    if (existing.some((entry) => entry.trim().toLowerCase() === ip.toLowerCase())) {
      onStatus(`${ip} 已在边缘封禁列表中。`);
      return;
    }
    const next: VpsAgentConfig = {
      ...data.config,
      edge: {
        ...data.config.edge,
        extraBlockedIps: [...existing, ip],
      },
    };
    setConfirmation({
      title: `封禁 IP ${ip}`,
      detail:
        '将把该 IP 追加至边缘封禁列表（edge.extraBlockedIps），节点同步后拦截其连接。如需撤回可在「指令与策略配置」中移除。' +
        (!canControl ? '（当前远程控制未就绪，规则将先保存，待授权控制后生效。）' : ''),
      apply: (password) =>
        saveConfig(password, next, {
          preserveLocalDraft: true,
          successMessage: `已将 ${ip} 加入边缘封禁列表，等待节点同步生效。`,
        }),
    });
  };

  const handleEnableControlFromDevices = () => {
    if (!data || writing || refreshing || loadError) return;
    const next: VpsAgentConfig = {
      ...data.config,
      controlEnabled: true,
    };
    setConfirmation({
      title: '开启后台远程控制开关',
      detail:
        '开启后节点将自动应用子设备凭据、月流量上限与防火墙策略（仍受 VPS 本机 allowControl 授权约束，随时可关闭）。',
      apply: (password) =>
        saveConfig(password, next, {
          preserveLocalDraft: true,
          successMessage: '已开启后台远程控制并触发节点即时同步，请等待几秒确认就绪状态。',
        }),
    });
  };

  const handleUpdateMainProxyQuota = (patch: {
    monthlyCapGb: number;
    dailyCapGb: number;
    autoSuspendAtCap: boolean;
  }) => {
    if (!data || writing || refreshing || loadError) return;
    const next: VpsAgentConfig = {
      ...data.config,
      proxy: {
        ...data.config.proxy,
        monthlyCapGb: patch.monthlyCapGb,
        dailyCapGb: patch.dailyCapGb,
        autoSuspendAtCap: patch.autoSuspendAtCap,
      },
    };
    setConfirmation({
      title: '更新主账号代理流量配额',
      detail: `月上限：${patch.monthlyCapGb > 0 ? `${patch.monthlyCapGb} GB` : '不限'} · 日上限：${
        patch.dailyCapGb > 0 ? `${patch.dailyCapGb} GB` : '不限'
      } · 超额自动停用：${patch.autoSuspendAtCap ? '开启' : '关闭'}。`,
      apply: (password) =>
        saveConfig(password, next, {
          preserveLocalDraft: true,
          successMessage: '已更新主账号代理流量配额并触发节点同步。',
        }),
    });
  };

  if (loadError && !data) {
    return (
      <div className={cardCls} role="alert">
        {loadError}{' '}
        <button type="button" className={ghostBtn} disabled={refreshing} onClick={() => void load(true)}>
          重新加载
        </button>
      </div>
    );
  }
  if (loading || !data || !config || !limits) {
    return (
      <div role="status" className={`${cardCls} flex items-center gap-2 text-[13.5px] text-ink-muted`}>
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在读取边缘节点状态……
      </div>
    );
  }

  const activeHost = liveFrame?.host ?? report?.host ?? null;
  const activeTraffic = liveFrame?.traffic ?? report?.traffic ?? null;
  const activeProxy = liveFrame?.proxy ?? report?.proxy ?? null;
  const activeServices = liveFrame?.services ?? report?.services ?? [];
  const activeNginxActive = liveFrame ? liveFrame.nginx.active : (report?.nginx.active ?? false);
  const activeNginxConns = liveFrame ? liveFrame.nginx.activeConns : (report?.nginx.activeConns ?? 0);
  const activeNginxCertDays = liveFrame ? liveFrame.nginx.certDaysLeft : (report?.nginx.certDaysLeft ?? null);

  const quotaPct =
    activeTraffic && data.config.vpsMonthlyQuotaGb > 0
      ? (activeTraffic.monthTotalGb / data.config.vpsMonthlyQuotaGb) * 100
      : 0;
  const proxyUsed = activeProxy ? activeProxy.monthUpGb + activeProxy.monthDownGb : 0;
  const proxyCapPct = data.config.proxy.monthlyCapGb > 0 ? (proxyUsed / data.config.proxy.monthlyCapGb) * 100 : 0;
  const win = report?.nginx.window;
  const cacheHit = liveFrame ? liveFrame.nginx.cacheHit : (win?.cacheHit ?? 0);
  const cacheMiss = liveFrame ? liveFrame.nginx.cacheMiss : (win?.cacheMiss ?? 0);
  const cacheBypass = liveFrame ? liveFrame.nginx.cacheBypass : (win?.cacheBypass ?? 0);
  const cacheExpired = liveFrame ? liveFrame.nginx.cacheExpired : (win?.cacheExpired ?? 0);
  const cacheableTotal = cacheHit + cacheMiss + cacheExpired;
  const cacheAllStatesTotal = cacheHit + cacheMiss + cacheBypass + cacheExpired;
  const hitPct = calcCacheHitPct(cacheHit, cacheMiss, cacheExpired);
  const activeRps = liveFrame
    ? liveFrame.nginx.rps
    : win
      ? win.requests / Math.max(1, win.seconds)
      : null;
  const memPct =
    activeHost && activeHost.memTotalMb > 0 ? (activeHost.memUsedMb / activeHost.memTotalMb) * 100 : 0;
  const diskPct =
    activeHost && activeHost.diskTotalGb > 0 ? (activeHost.diskUsedGb / activeHost.diskTotalGb) * 100 : 0;
  const activeTrendView: TrendView =
    trendView === 'live' && liveRing.length < 2 && !liveRunning ? '24h' : trendView;

  const hasUnsavedConfig = configDirty.current || limitsDirty.current;

  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      {/* Shared secondary admin password confirmation modal across all 4 sub-tabs */}
      <dialog
        ref={dialog}
        aria-labelledby="network-confirm-title"
        onClose={() => setConfirmation(null)}
        className="m-auto w-[min(92vw,420px)] rounded-[20px] border border-hairline bg-page p-6 text-ink backdrop:bg-black/40"
      >
        {confirmation && (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const password = new FormData(form).get('adminPassword');
              if (typeof password !== 'string' || !password || writing || refreshing || loadError) return;
              form.reset();
              dialog.current?.close();
              void confirmation.apply(password);
            }}
          >
            <h3 id="network-confirm-title" className="m-0 text-[17px]">
              {confirmation.title}
            </h3>
            <p className="text-[13px] text-ink-muted">{confirmation.detail}</p>
            <label className="block text-[13px]">
              管理员密码
              <input
                required
                type="password"
                autoComplete="current-password"
                name="adminPassword"
                className={inputCls}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className={ghostBtn} onClick={() => dialog.current?.close()}>
                取消
              </button>
              <button type="submit" className="pill-cta-primary" disabled={writing}>
                确认操作
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Pinned Top Node Status & 2s Live SSE Control Bar */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ServerCog className="h-5 w-5 text-accent" aria-hidden="true" />
            <div>
              <h2 className="m-0 text-[18px] font-medium text-ink">{data.config.nodeName}</h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-ink-muted">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    online ? 'bg-emerald-500' : receivedAt ? 'bg-red-500' : 'bg-ink-muted'
                  }`}
                />
                {loadError && !liveHealthy ? '状态未知' : online ? '在线' : receivedAt ? '离线' : '未连接'}
                {liveFrame && isLiveStreaming && (
                  <span className="tabular-nums-mono text-emerald-500">
                    · 实时帧 {fmtShortTime(new Date(liveFrame.t).toISOString())}
                  </span>
                )}
                {receivedAt && <span>· 最近心跳 {fmtAgo(receivedAt, now)}</span>}
                {report && <span>· Agent v{report.agentVersion}</span>}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {livePhase === 'idle' && (
              <button
                type="button"
                onClick={() => void startLive(false)}
                disabled={writing}
                className={ghostBtn}
              >
                <Radio className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                开启 1 秒实时监控
              </button>
            )}
            {livePhase === 'connecting' && (
              <>
                <span
                  role="status"
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 text-[12px] text-emerald-500"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  连接实时流…
                </span>
                <button
                  type="button"
                  onClick={() => stopLive('', 'info', { userInitiated: true })}
                  className={ghostBtn}
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  停止实时监控
                </button>
              </>
            )}
            {isLiveStreaming && (
              <>
                <span
                  role="status"
                  className="tabular-nums-mono inline-flex min-h-[32px] items-center gap-2 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 text-[12px] font-medium text-emerald-500"
                >
                  <span className="relative flex h-2 w-2" aria-hidden="true">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                  </span>
                  {livePhase === 'renewing'
                    ? '续期连接中…'
                    : `实时 · ${liveIntervalSec}s · 自动续期 (${fmtCountdown(liveRemainSec)})`}
                </span>
                <button
                  type="button"
                  onClick={() => void startLive(true)}
                  disabled={livePhase === 'renewing' || writing}
                  className={ghostBtn}
                >
                  <RotateCw className={`h-3.5 w-3.5 ${livePhase === 'renewing' ? 'animate-spin' : ''}`} aria-hidden="true" />
                  立即续期
                </button>
                <button
                  type="button"
                  onClick={() => stopLive('', 'info', { refreshAfter: true, userInitiated: true })}
                  className={ghostBtn}
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  停止实时监控
                </button>
              </>
            )}
            <button type="button" onClick={() => void load(true)} disabled={refreshing || writing} className={ghostBtn}>
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              刷新
            </button>
          </div>
        </div>
        {liveNotice && (
          <div
            role={liveNoticeTone === 'warn' ? 'alert' : 'status'}
            className={`mt-3 flex items-center justify-between gap-2 rounded-[12px] border bg-paper px-3.5 py-2 text-[12.5px] ${
              liveNoticeTone === 'warn'
                ? 'border-amber-500/40 text-amber-500'
                : 'border-hairline text-ink-muted'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              {liveNoticeTone === 'warn' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Radio className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              {liveNotice}
            </span>
            <button
              type="button"
              onClick={() => setLiveNotice('')}
              aria-label="关闭提示"
              className="rounded-full p-0.5 text-ink-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
        {loadError && (
          <p role="alert" className="text-postmark">
            {loadError}，当前显示上次读取的状态。请刷新后再操作。
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-muted">
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${
              canControl ? 'bg-emerald-500/12 text-emerald-500' : 'bg-page text-ink'
            }`}
          >
            {canControl ? '远程控制已启用' : '只读监控'}
          </span>
          <span>
            {!data.config.controlEnabled
              ? '后台控制开关已关闭'
              : !online
                ? '等待有效心跳'
                : !localAllowed
                  ? '节点本地未授权'
                  : !canControl
                    ? '等待节点确认'
                    : '节点已授权'}
          </span>
          <span>
            ·{' '}
            {isLiveStreaming
              ? `直连推流 ${liveIntervalSec}s（已暂停 60s 常规轮询）`
              : `同步间隔 ${data.latest?.nextSyncSec ?? data.config.syncIntervalSec} 秒`}
          </span>
          {activeApplied?.appliedAt && <span>· 最近应用配置 {fmtAgo(activeApplied.appliedAt, now)}</span>}
        </div>
        {(activeApplied?.errors ?? []).map((msg, i) => (
          <p key={i} className="text-[13px] text-postmark">
            {msg}
          </p>
        ))}
        {activeAlerts.length > 0 && (
          <div className="mt-4 space-y-2">
            {activeAlerts.map((a) => (
              <AlertRow key={a.id} alert={a} />
            ))}
          </div>
        )}
        {online && activeAlerts.length === 0 && !(activeApplied?.errors.length) && (
          <p className="mt-4 mb-0 flex items-center gap-1.5 text-[13px] text-emerald-500">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            一切正常，没有需要处理的告警。
          </p>
        )}
      </section>

      {/* 4-Pill Sub-Tab Workspace Bar */}
      <div
        role="tablist"
        aria-label="VPS 节点工作区切换"
        className="flex flex-wrap items-center gap-1.5 rounded-[20px] bg-surface p-1.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          onClick={() => setActiveTab('overview')}
          className={`inline-flex min-h-[38px] flex-1 items-center justify-center gap-2 rounded-full px-4 py-1.5 text-[13px] font-medium transition sm:flex-none ${
            activeTab === 'overview'
              ? 'bg-page text-ink shadow-xs'
              : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
          }`}
        >
          <Activity className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>总览与线路体检</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'devices'}
          onClick={() => setActiveTab('devices')}
          className={`inline-flex min-h-[38px] flex-1 items-center justify-center gap-2 rounded-full px-4 py-1.5 text-[13px] font-medium transition sm:flex-none ${
            activeTab === 'devices'
              ? 'bg-page text-ink shadow-xs'
              : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
          }`}
        >
          <MonitorSmartphone className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>在线与设备管理</span>
          <span className="tabular-nums-mono inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
            {activeClients.length}
            {hasUnknownProxyAlert && (
              <span
                className="inline-block h-2 w-2 rounded-full bg-amber-500"
                title={
                  unknownProxyCount > 0
                    ? `检测到 ${unknownProxyCount} 个陌生代理设备`
                    : '存在未认证代理设备告警'
                }
                aria-label="存在陌生代理设备"
              />
            )}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'web-security'}
          onClick={() => setActiveTab('web-security')}
          className={`inline-flex min-h-[38px] flex-1 items-center justify-center gap-2 rounded-full px-4 py-1.5 text-[13px] font-medium transition sm:flex-none ${
            activeTab === 'web-security'
              ? 'bg-page text-ink shadow-xs'
              : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
          }`}
        >
          <Globe2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>网站与安全审计</span>
          {activeRecentErrors.length > 0 && (
            <span className="tabular-nums-mono rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-500">
              {activeRecentErrors.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ops-config'}
          onClick={() => setActiveTab('ops-config')}
          className={`inline-flex min-h-[38px] flex-1 items-center justify-center gap-2 rounded-full px-4 py-1.5 text-[13px] font-medium transition sm:flex-none ${
            activeTab === 'ops-config'
              ? 'bg-page text-ink shadow-xs'
              : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>指令与策略配置</span>
          {hasUnsavedConfig && (
            <span
              className="inline-block h-2 w-2 rounded-full bg-postmark"
              title="存在未保存的配置改动"
              aria-label="存在未保存的配置改动"
            />
          )}
        </button>
      </div>

      {/* Onboarding hint if agent has never reported yet */}
      {!report && activeTab !== 'ops-config' && (
        <section className={cardCls}>
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">连接边缘节点</h2>
          </div>
          <ol className="mt-3 mb-0 space-y-1.5 pl-5 text-[13px] text-ink-muted">
            <li>
              Worker 密钥 <code className="font-mono">VPS_AGENT_TOKEN</code>：
              {data.agentTokenConfigured ? '已配置' : '未配置'}。
            </li>
            <li>
              在 VPS 上以 root 运行 <code className="font-mono">scripts/vps/install.sh</code> 安装
              lvt-agent（仅出站连接，不开放任何新端口）。
            </li>
            <li>首次同步成功后，这里会显示主机、线路体检、在线设备与安全审计状态。</li>
          </ol>
        </section>
      )}

      {/* ================================================================= */}
      {/* TAB 1: overview (总览与线路体检)                                  */}
      {/* ================================================================= */}
      {activeTab === 'overview' && report && activeHost && activeProxy && (
        <div className="space-y-6" role="tabpanel" aria-label="总览与线路体检">
          {/* Host KPIs + Monthly Traffic + 3-View Trend Waveforms */}
          <section className={cardCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Activity className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[17px] font-medium text-ink">主机状态与趋势波形</h2>
                {isLiveStreaming ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-500">
                    <span className="relative flex h-2 w-2" aria-hidden="true">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                    </span>
                    每 {liveIntervalSec} 秒实时刷新
                  </span>
                ) : livePhase === 'connecting' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11.5px] text-emerald-500">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    正在连接每 {liveIntervalSec} 秒实时刷新…
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-full bg-page px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                    当前为常规心跳（点「实时 {liveIntervalSec}s」开启秒级刷新）
                  </span>
                )}
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat
                icon={<Cpu className="h-3.5 w-3.5" />}
                label="CPU"
                value={`${activeHost.cpuPct.toFixed(0)}%`}
                sub={`负载 ${activeHost.load1.toFixed(2)}`}
              />
              <Stat
                icon={<MemoryStick className="h-3.5 w-3.5" />}
                label="内存"
                value={`${memPct.toFixed(0)}%`}
                sub={`${activeHost.memUsedMb.toFixed(0)} / ${activeHost.memTotalMb.toFixed(0)} MB`}
              />
              <Stat
                icon={<HardDrive className="h-3.5 w-3.5" />}
                label="磁盘"
                value={`${diskPct.toFixed(0)}%`}
                sub={`${activeHost.diskUsedGb.toFixed(1)} / ${activeHost.diskTotalGb.toFixed(0)} GB`}
              />
              <Stat icon={<Network className="h-3.5 w-3.5" />} label="下行" value={fmtRate(activeHost.netRxBps)} />
              <Stat icon={<Network className="h-3.5 w-3.5" />} label="上行" value={fmtRate(activeHost.netTxBps)} />
              <Stat
                icon={<Zap className="h-3.5 w-3.5" />}
                label="运行时长"
                value={fmtUptime(activeHost.uptimeSec)}
                sub={activeHost.hostname}
              />
            </div>

            {(activeHost.cacheDirMb !== undefined || activeHost.journalMb !== undefined) && (
              <div className="tabular-nums-mono mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-muted">
                <span>磁盘热点：</span>
                {activeHost.cacheDirMb !== undefined && <span>缓存目录 {fmtMbText(activeHost.cacheDirMb)}</span>}
                {activeHost.cacheDirMb !== undefined && activeHost.journalMb !== undefined && <span>·</span>}
                {activeHost.journalMb !== undefined && (
                  <span className={activeHost.journalMb >= 100 ? 'font-medium text-amber-500' : undefined}>
                    系统日志 {fmtMbText(activeHost.journalMb)}
                  </span>
                )}
                {activeHost.journalMb !== undefined && activeHost.journalMb >= 80 && canControl && (
                  <button
                    type="button"
                    disabled={writing}
                    onClick={() => sendCommand('vacuum_journal')}
                    className="ml-1 rounded-full bg-page px-2.5 py-0.5 text-[11px] font-medium text-accent hover:bg-surface-hover disabled:opacity-40"
                  >
                    一键瘦身至 50MB
                  </button>
                )}
              </div>
            )}

            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <div>
                <div className="mb-1 flex items-baseline justify-between text-[12.5px]">
                  <span className="text-ink-muted">VPS 本月流量</span>
                  <span className="tabular-nums-mono text-ink">
                    {activeTraffic
                      ? `${activeTraffic.monthTotalGb.toFixed(1)} / ${data.config.vpsMonthlyQuotaGb} GB`
                      : '—'}
                  </span>
                </div>
                <Meter pct={quotaPct} tone={meterTone(quotaPct)} />
                {activeTraffic && (
                  <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-ink-muted">
                    <span>
                      下行 {activeTraffic.monthRxGb.toFixed(1)} GB · 上行 {activeTraffic.monthTxGb.toFixed(1)} GB · 今日{' '}
                      {activeTraffic.todayTotalGb.toFixed(2)} GB
                    </span>
                    {activeTraffic.yesterdayTotalGb !== undefined && (
                      <span>· 昨日 {activeTraffic.yesterdayTotalGb.toFixed(2)} GB</span>
                    )}
                    {activeTraffic.projectedMonthGb !== undefined && (
                      <span
                        className={
                          data.config.vpsMonthlyQuotaGb > 0 &&
                          activeTraffic.projectedMonthGb > data.config.vpsMonthlyQuotaGb
                            ? 'font-medium text-amber-500'
                            : undefined
                        }
                      >
                        · 本月预估 {activeTraffic.projectedMonthGb.toFixed(1)} GB
                        {data.config.vpsMonthlyQuotaGb > 0 &&
                        activeTraffic.projectedMonthGb > data.config.vpsMonthlyQuotaGb
                          ? '（预计超额）'
                          : ''}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 flex items-baseline justify-between text-[12.5px]">
                  <span className="text-ink-muted">代理本月流量</span>
                  <span className="tabular-nums-mono text-ink">
                    {proxyUsed.toFixed(2)} GB
                    {data.config.proxy.monthlyCapGb > 0 ? ` / ${data.config.proxy.monthlyCapGb} GB` : '（未设上限）'}
                  </span>
                </div>
                <Meter pct={proxyCapPct} tone={meterTone(proxyCapPct)} />
                <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                  上传 {activeProxy.monthUpGb.toFixed(2)} GB · 下载 {activeProxy.monthDownGb.toFixed(2)} GB · 今日{' '}
                  {activeProxy.todayGb.toFixed(2)} GB
                </div>
              </div>
            </div>

            {/* Trend view switcher (3 views always visible: live 2s / 24h / 30d) */}
            <div className="mt-5 mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <p className="m-0 text-[12.5px] text-ink-muted">
                {activeTrendView === 'live'
                  ? livePhase === 'connecting'
                    ? '正在连接 cn.lvtushouji.xyz 实时推流…'
                    : isLiveStreaming
                      ? liveSeries.count < 2
                        ? `实时推流已连接，正在积累第 2 秒采样点…（${liveSeries.count} / 2）`
                        : `实时 2 分钟高频波形 · 每 ${liveIntervalSec} 秒推送 · ${liveSeries.count} / ${LIVE_RING_MAX} 个采样点`
                      : `实时 2 分钟高频波形（已暂停）· 最近 ${liveSeries.count} 个采样点`
                  : activeTrendView === '30d'
                    ? `最近 30 天（UTC 每日汇总）· ${dailySummary.points.length} 天记录${
                        dailySummary.totalE5 > 0 ? ` · 累计 5xx ${dailySummary.totalE5}` : ''
                      } · 代理流量已计入主机总量。`
                    : `最近 24 小时 · ${series.count} 个采样点 · 代理流量已计入主机总量，套餐用量以服务商为准。`}
              </p>
              <div
                role="tablist"
                aria-label="趋势时间范围"
                className="inline-flex flex-wrap items-center gap-1 rounded-full bg-page p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTrendView === 'live'}
                  disabled={writing && livePhase === 'idle' && liveSeries.count < 2}
                  onClick={() => {
                    if (liveRunning) {
                      setTrendView('live');
                      return;
                    }
                    if (liveSeries.count >= 2 && activeTrendView !== 'live') {
                      setTrendView('live');
                      return;
                    }
                    if (writing) return;
                    setTrendView('live');
                    void startLive(false);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition disabled:opacity-50 ${
                    activeTrendView === 'live'
                      ? 'bg-surface text-emerald-500 shadow-xs'
                      : isLiveStreaming
                        ? 'text-emerald-500/85 hover:text-emerald-500'
                        : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {isLiveStreaming ? (
                    <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    </span>
                  ) : livePhase === 'connecting' ? (
                    <Loader2 className="h-3 w-3 animate-spin text-emerald-500" aria-hidden="true" />
                  ) : null}
                  {liveRunning && liveSeries.count < 2
                    ? `实时 ${liveIntervalSec}s (${liveSeries.count}/2)`
                    : `实时 ${liveIntervalSec}s`}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTrendView === '24h'}
                  onClick={() => {
                    autoSwitchedLiveTrendRef.current = true;
                    setTrendView('24h');
                  }}
                  className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                    activeTrendView === '24h'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  24 小时
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTrendView === '30d'}
                  onClick={() => {
                    autoSwitchedLiveTrendRef.current = true;
                    setTrendView('30d');
                  }}
                  className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                    activeTrendView === '30d'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  30 天
                </button>
              </div>
            </div>

            {activeTrendView === '30d' ? (
              dailySummary.points.length === 0 ? (
                <div className="rounded-[14px] border border-hairline bg-paper p-4 text-[12.5px] text-ink-muted">
                  暂无 30 天日级汇总数据，节点持续上报后将按日自动积累。
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <TrendCard title="整机日流量 (GB)" value={`累计 ${dailySummary.totalTrafficGb.toFixed(1)} GB`}>
                      <DailyBarChart
                        color="#10b981"
                        items={dailySummary.points.map((d) => ({
                          day: d.day,
                          value: d.trafficGb,
                          tip: `${d.day} UTC · 整机流量 ${d.trafficGb.toFixed(2)} GB`,
                        }))}
                      />
                    </TrendCard>
                    <TrendCard title="代理日流量 (GB)" value={`累计 ${dailySummary.totalProxyGb.toFixed(2)} GB`}>
                      <DailyBarChart
                        color="#a855f7"
                        items={dailySummary.points.map((d) => ({
                          day: d.day,
                          value: d.proxyGb,
                          tip: `${d.day} UTC · 代理流量 ${d.proxyGb.toFixed(2)} GB`,
                        }))}
                      />
                    </TrendCard>
                    <TrendCard title="每日请求量" value={`累计 ${dailySummary.totalRequests.toLocaleString()}`}>
                      <DailyBarChart
                        color="#06b6d4"
                        items={dailySummary.points.map((d) => ({
                          day: d.day,
                          value: d.requests,
                          tip: `${d.day} UTC · 请求 ${d.requests.toLocaleString()} · 缓存命中 ${d.hitPct.toFixed(0)}% · 5xx ${d.e5}`,
                        }))}
                      />
                    </TrendCard>
                    <TrendCard
                      title="日峰值 CPU / 内存"
                      value={`${dailySummary.maxPeakCpu.toFixed(0)}% / ${dailySummary.maxPeakMem.toFixed(0)}%`}
                    >
                      <DualSparkline
                        primary={dailySummary.points.map((d) => d.peakCpu)}
                        secondary={dailySummary.points.map((d) => d.peakMem)}
                        days={dailySummary.points.map((d) => d.day)}
                        primaryColor="#f59e0b"
                        secondaryColor="#8b5cf6"
                        max={100}
                      />
                    </TrendCard>
                  </div>

                  <div className="rounded-[14px] border border-hairline bg-paper p-3">
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-hairline text-ink-muted">
                            <th className="py-1.5 pr-3 font-medium">日期 (UTC)</th>
                            <th className="py-1.5 pr-3 font-medium">整机流量</th>
                            <th className="py-1.5 pr-3 font-medium">代理流量</th>
                            <th className="py-1.5 pr-3 font-medium">请求量</th>
                            <th className="py-1.5 pr-3 font-medium">缓存命中</th>
                            <th className="py-1.5 pr-3 font-medium">峰值 CPU / 内存</th>
                            <th className="py-1.5 font-medium">5xx</th>
                          </tr>
                        </thead>
                        <tbody className="tabular-nums-mono">
                          {(showAllDaily ? dailySummary.recentDesc : dailySummary.recentDesc.slice(0, 7)).map((d) => (
                            <tr key={d.day} className="border-b border-hairline/50 last:border-b-0">
                              <td className="py-1.5 pr-3 text-ink">{d.day}</td>
                              <td className="py-1.5 pr-3 text-ink">{d.trafficGb.toFixed(2)} GB</td>
                              <td className="py-1.5 pr-3 text-ink-muted">{d.proxyGb.toFixed(2)} GB</td>
                              <td className="py-1.5 pr-3 text-ink">{d.requests.toLocaleString()}</td>
                              <td className="py-1.5 pr-3 text-ink-muted">{d.hitPct.toFixed(1)}%</td>
                              <td className="py-1.5 pr-3 text-ink-muted">
                                {d.peakCpu.toFixed(0)}% / {d.peakMem.toFixed(0)}%
                              </td>
                              <td className={`py-1.5 ${d.e5 > 0 ? 'font-medium text-amber-500' : 'text-ink-muted'}`}>
                                {d.e5}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {dailySummary.recentDesc.length > 7 && (
                      <div className="mt-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setShowAllDaily((v) => !v)}
                          className="text-[11.5px] font-medium text-accent hover:underline"
                        >
                          {showAllDaily ? '收起至最近 7 天' : `展开全部 ${dailySummary.recentDesc.length} 天`}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            ) : activeTrendView === 'live' && liveSeries.count < 2 ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-emerald-500/30 bg-emerald-500/[0.04] px-4 py-5 text-[13px]"
              >
                <div className="flex items-center gap-2.5 text-emerald-500">
                  {livePhase === 'connecting' ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  ) : (
                    <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                    </span>
                  )}
                  <span className="font-medium">
                    {livePhase === 'connecting'
                      ? '正在连接 cn.lvtushouji.xyz 实时推流…'
                      : '实时推流已连接，正在积累第 2 秒采样点…'}
                  </span>
                </div>
                <span className="tabular-nums-mono rounded-full bg-page px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  已采样 {liveSeries.count} / 2 · 每 {liveIntervalSec} 秒更新
                </span>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <TrendCard
                  title="CPU"
                  value={`${activeHost.cpuPct.toFixed(activeTrendView === 'live' ? 1 : 0)}%`}
                >
                  <Sparkline
                    values={activeTrendView === 'live' ? liveSeries.cpu : series.cpu}
                    color="#f59e0b"
                    max={100}
                  />
                </TrendCard>
                <TrendCard
                  title="内存"
                  value={`${memPct.toFixed(activeTrendView === 'live' ? 1 : 0)}%`}
                >
                  <Sparkline
                    values={activeTrendView === 'live' ? liveSeries.mem : series.mem}
                    color="#8b5cf6"
                    max={100}
                  />
                </TrendCard>
                <TrendCard title="下行带宽" value={fmtRate(activeHost.netRxBps)}>
                  <Sparkline values={activeTrendView === 'live' ? liveSeries.rx : series.rx} color="#10b981" />
                </TrendCard>
                <TrendCard title="上行带宽" value={fmtRate(activeHost.netTxBps)}>
                  <Sparkline values={activeTrendView === 'live' ? liveSeries.tx : series.tx} color="#3b82f6" />
                </TrendCard>
                <TrendCard title="请求 / 秒" value={activeRps !== null ? activeRps.toFixed(2) : '—'}>
                  <Sparkline values={activeTrendView === 'live' ? liveSeries.rps : series.rps} color="#06b6d4" />
                </TrendCard>
                <TrendCard title="缓存命中率" value={cacheableTotal > 0 ? `${hitPct.toFixed(0)}%` : '—'}>
                  <Sparkline
                    values={activeTrendView === 'live' ? liveSeries.hit : series.hit}
                    color="#22c55e"
                    max={100}
                  />
                </TrendCard>
                <TrendCard title="网站并发连接" value={String(activeNginxConns)}>
                  <Sparkline values={activeTrendView === 'live' ? liveSeries.conn : series.conn} color="#ec4899" />
                </TrendCard>
                <TrendCard title="代理在线连接" value={String(activeProxy.established)}>
                  <Sparkline values={activeTrendView === 'live' ? liveSeries.pconn : series.pconn} color="#a855f7" />
                </TrendCard>
              </div>
            )}
          </section>

          {/* 9929 Line Health & CAKE Queue Card */}
          <LineHealthCard lineHealth={activeLineHealth} isLive={Boolean(liveFrame && isLiveStreaming)} />

          {/* Top 6 Processes (1GB OOM Guard) + Core Services Status */}
          <ProcessesCard
            processes={activeProcesses}
            memTotalMb={activeHost.memTotalMb}
            memUsedMb={activeHost.memUsedMb}
            swapUsedMb={activeHost.swapUsedMb}
            isLive={Boolean(liveFrame && isLiveStreaming)}
          />

          <CoreServicesCard services={activeServices} isLive={Boolean(liveFrame && isLiveStreaming)} />
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: devices (在线与设备管理)                                   */}
      {/* ================================================================= */}
      {activeTab === 'devices' && (
        <div role="tabpanel" aria-label="在线与设备管理">
          <VpsDevicesTab
            activeClients={activeClients}
            recentClients={recentClients}
            activeProxy={activeProxy}
            config={data.config}
            deviceAliases={deviceAliases}
            geoMap={geoMap}
            now={now}
            isLive={Boolean(liveFrame && isLiveStreaming)}
            liveIntervalSec={liveIntervalSec}
            online={online}
            localControlAllowed={localAllowed}
            appliedControlEnabled={appliedControlEnabled}
            canControl={canControl}
            writing={writing}
            onAliasesChange={handleAliasesChange}
            onBlockIp={handleBlockDeviceIp}
            onRequestConfirm={handleRequestDeviceConfirm}
            onDeviceConfigUpdated={handleDeviceConfigUpdated}
            onEnableControl={handleEnableControlFromDevices}
            onUpdateMainProxyQuota={handleUpdateMainProxyQuota}
            onOpenOpsTab={() => setActiveTab('ops-config')}
            onRefreshAfterSync={() => {
              void load(true);
            }}
            onStatus={onStatus}
            onError={onError}
          />
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: web-security (网站与安全审计)                              */}
      {/* ================================================================= */}
      {activeTab === 'web-security' && (
        <div className="space-y-6" role="tabpanel" aria-label="网站与安全审计">
          {/* Site Performance RUM Card (fully preserved) */}
          {data.performance && (
            <section className={cardCls}>
              <h2 className="m-0 text-[17px] font-medium text-ink">网站性能</h2>
              <p className="mt-2 text-[13px] text-ink-muted">
                {data.performance.day} UTC · 首页抽样 10% · 进入后最多 15 秒的平均值。未采集到的指标显示为 —。
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {data.performance.samples.map(({ group, count, averages: a }) => (
                  <div className="rounded-xl bg-page p-4" key={group}>
                    <strong className="text-sm">
                      {group === 'mobile' ? '手机宽度' : '桌面宽度'} · {count} 次
                    </strong>
                    <dl className="mb-0 grid grid-cols-2 gap-2 text-[13px]">
                      {(
                        [
                          ['首字节', a.ttfb],
                          ['首次内容绘制', a.fcp],
                          ['最大内容绘制', a.lcp],
                          ['最长交互', a.interaction],
                          ['DNS', a.dns],
                          ['TCP', a.tcp],
                          ['TLS', a.tls],
                          ['首页摘要 API', a.api],
                          ['布局偏移', a.clsMilli === undefined ? undefined : a.clsMilli / 1000, ''],
                          ['传输量', a.transferKb, ' KiB'],
                        ] as const
                      ).map(([label, value, unit]) => (
                        <div key={label}>
                          <dt className="text-ink-muted">{label}</dt>
                          <dd className="m-0 tabular-nums">{value === undefined ? '—' : value + (unit ?? ' ms')}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
              {!data.performance.samples.length && <p className="text-sm text-ink-muted">今天还没有首页样本。</p>}
              <div className="mt-3 grid gap-2 text-[13px] sm:grid-cols-2">
                <span>
                  今日 API　{data.performance.dayCalls.toLocaleString()} / {data.performance.dayBudget.toLocaleString()}
                </span>
                <span>
                  本月 API　{data.performance.monthCalls.toLocaleString()} /{' '}
                  {data.performance.monthBudget.toLocaleString()}
                </span>
                {activeTraffic && (
                  <span>
                    整机月额度剩余　{Math.max(0, data.config.vpsMonthlyQuotaGb - activeTraffic.monthTotalGb).toFixed(2)}{' '}
                    GiB
                  </span>
                )}
                {activeProxy && (
                  <span>
                    代理月额度剩余　
                    {data.config.proxy.monthlyCapGb
                      ? Math.max(0, data.config.proxy.monthlyCapGb - proxyUsed).toFixed(2) + ' GiB'
                      : '未设限'}
                  </span>
                )}
              </div>
              <p className="mb-0 text-xs text-ink-muted">
                整机流量包含代理流量。最长交互仅反映观察窗口内的事件耗时，不等于完整会话的 INP。
              </p>
            </section>
          )}

          {report && (
            <>
              {/* Edge Web Acceleration + Cache 4-State + Upstream Latency P50/P95/Max */}
              <section className={cardCls}>
                <div className="flex flex-wrap items-center gap-2">
                  <Globe2 className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[17px] font-medium text-ink">网站加速入口</h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] ${
                      activeNginxActive ? 'bg-page text-emerald-500' : 'bg-page text-red-500'
                    }`}
                  >
                    {activeNginxActive ? 'Nginx 运行中' : 'Nginx 已停止'}
                  </span>
                  {activeNginxCertDays !== null && (
                    <span className="tabular-nums-mono text-[12px] text-ink-muted">
                      证书剩余 {activeNginxCertDays} 天
                    </span>
                  )}
                </div>
                {(win || liveFrame) && (
                  <>
                    <p className="mt-2 mb-0 text-[12px] text-ink-muted">
                      {liveFrame
                        ? `实时 ${liveFrame.intervalSec} 秒推送窗口 · 并发连接 ${activeNginxConns}`
                        : `最近 ${Math.round(win!.seconds)} 秒统计窗口`}
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                      {liveFrame ? (
                        <Stat
                          icon={null}
                          label="实时请求"
                          value={`${liveFrame.nginx.rps.toFixed(2)} /s`}
                          sub={fmtRate(liveFrame.nginx.bytesOutBps)}
                        />
                      ) : (
                        <Stat icon={null} label="请求数" value={String(win!.requests)} sub={fmtBytes(win!.bytesOut)} />
                      )}
                      <Stat
                        icon={null}
                        label="2xx / 3xx"
                        value={
                          liveFrame
                            ? `${liveFrame.nginx.s2xx} / ${liveFrame.nginx.s3xx}`
                            : `${win!.s2xx} / ${win!.s3xx}`
                        }
                      />
                      <Stat
                        icon={null}
                        label="4xx / 5xx"
                        value={
                          liveFrame
                            ? `${liveFrame.nginx.s4xx} / ${liveFrame.nginx.s5xx}`
                            : `${win!.s4xx} / ${win!.s5xx}`
                        }
                      />
                      <Stat
                        icon={null}
                        label="缓存命中率"
                        value={cacheableTotal > 0 ? `${hitPct.toFixed(1)}%` : '—'}
                        sub={`HIT ${cacheHit} · MISS ${cacheMiss}`}
                      />
                      <Stat
                        icon={null}
                        label="已拦截"
                        value={String(liveFrame ? liveFrame.nginx.blocked : win!.blocked)}
                        sub="扫描/黑名单"
                      />
                      <Stat
                        icon={null}
                        label="被限流"
                        value={String(liveFrame ? liveFrame.nginx.limited : win!.limited)}
                        sub="429"
                      />
                    </div>

                    {/* 4-state Nginx cache strip */}
                    <div className="mt-3 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <div className="tabular-nums-mono flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="inline-flex items-center gap-1.5 text-ink">
                            <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" />
                            HIT {cacheHit}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-ink">
                            <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
                            MISS {cacheMiss}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-ink-muted">
                            <span className="inline-block h-2 w-2 rounded-full bg-slate-400" />
                            BYPASS {cacheBypass}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-ink-muted">
                            <span className="inline-block h-2 w-2 rounded-full bg-sky-500" />
                            EXPIRED {cacheExpired}
                          </span>
                        </div>
                        <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                          可缓存命中率 {cacheableTotal > 0 ? `${hitPct.toFixed(1)}%` : '—'}
                        </span>
                      </div>
                      {cacheAllStatesTotal > 0 && (
                        <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-page">
                          {cacheHit > 0 && (
                            <div
                              className="h-full bg-emerald-500"
                              style={{ width: `${(cacheHit / cacheAllStatesTotal) * 100}%` }}
                              title={`HIT ${cacheHit}`}
                            />
                          )}
                          {cacheMiss > 0 && (
                            <div
                              className="h-full bg-amber-500"
                              style={{ width: `${(cacheMiss / cacheAllStatesTotal) * 100}%` }}
                              title={`MISS ${cacheMiss}`}
                            />
                          )}
                          {cacheExpired > 0 && (
                            <div
                              className="h-full bg-sky-500"
                              style={{ width: `${(cacheExpired / cacheAllStatesTotal) * 100}%` }}
                              title={`EXPIRED ${cacheExpired}`}
                            />
                          )}
                          {cacheBypass > 0 && (
                            <div
                              className="h-full bg-slate-400/70"
                              style={{ width: `${(cacheBypass / cacheAllStatesTotal) * 100}%` }}
                              title={`BYPASS ${cacheBypass}`}
                            />
                          )}
                        </div>
                      )}
                    </div>

                    {/* Upstream Latency P50 / P95 / Max & Slow % */}
                    <UpstreamLatencyBlock latency={activeUpstreamLatency} />

                    {win && (
                      <div className="mt-4 grid gap-5 md:grid-cols-2">
                        <TopList
                          title={liveFrame ? '请求最多的 IP（常规窗口）' : '请求最多的 IP'}
                          items={win.topIps}
                          geoMap={geoMap}
                        />
                        <TopList
                          title={liveFrame ? '热门分组（常规窗口）' : '热门分组'}
                          items={win.topPaths}
                          mono={false}
                        />
                      </div>
                    )}
                  </>
                )}
              </section>

              {/* Firewall & Active Bans */}
              <section className={cardCls}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Ban className="h-4 w-4 text-postmark" aria-hidden="true" />
                    <h2 className="m-0 text-[17px] font-medium text-ink">防火墙与生效封禁</h2>
                    <span className="text-[12px] text-ink-muted">
                      UFW {report.firewall.ufwActive ? '已启用' : '未启用'} · 守卫规则 {report.firewall.guardRules}{' '}
                      条 · 站点封禁记录 {data.siteBlockedIpCount} 个 IP
                    </span>
                  </div>
                </div>
                <div className="mt-4">
                  <h4 className="m-0 mb-1.5 text-[12.5px] font-medium text-ink">
                    生效中的封禁（{report.firewall.bans.length}）
                  </h4>
                  {report.firewall.bans.length === 0 ? (
                    <p className="m-0 text-[12px] text-ink-muted">当前没有被封禁的 IP。</p>
                  ) : (
                    <ul className="m-0 grid list-none gap-2 p-0 md:grid-cols-2">
                      {report.firewall.bans.map((b) => (
                        <li
                          key={b.ip}
                          className="flex items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="tabular-nums-mono text-[12.5px] text-ink">{b.ip}</div>
                            <div className="truncate text-[11.5px] text-ink-muted">
                              {b.source === 'ssh' ? 'SSH 爆破' : b.source === 'manual' ? '手动' : '自动'} · {b.reason} ·{' '}
                              {fmtUntil(b.until, now)}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={writing || !canControl}
                            onClick={() => void sendCommand('unban', b.ip)}
                            className={ghostBtn}
                          >
                            解封
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <form
                    className="mt-3 flex max-w-[420px] items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (unbanIp.trim()) sendCommand('unban', unbanIp.trim());
                    }}
                  >
                    <label className="flex-1 text-[12px] text-ink-muted">
                      按 IP 手动解封
                      <input
                        value={unbanIp}
                        onChange={(e) => setUnbanIp(e.target.value)}
                        placeholder="203.0.113.10"
                        className={inputCls}
                      />
                    </label>
                    <button type="submit" disabled={writing || !canControl || !unbanIp.trim()} className={ghostBtn}>
                      解封
                    </button>
                  </form>
                </div>
              </section>

              {/* SSH Sessions + Recent Successful Logins + 15m Failed Top IPs */}
              <SshAuditCard
                sessions={activeSshSessions}
                logins={activeSshLogins}
                sshFailures={report.firewall.sshFailures}
                sshTopIps={report.firewall.sshTopIps}
                geoMap={geoMap}
                now={now}
                isLive={Boolean(liveFrame && isLiveStreaming)}
              />

              {/* Nginx / Xray Recent Error Log Stream */}
              <RecentErrorsCard
                recentErrors={activeRecentErrors}
                isLive={Boolean(liveFrame && isLiveStreaming)}
              />
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: ops-config (指令与策略配置)                                */}
      {/* ================================================================= */}
      {activeTab === 'ops-config' && (
        <div className="space-y-6" role="tabpanel" aria-label="指令与策略配置">
          {/* Quick Operator Commands + Command Receipts */}
          <section className={cardCls}>
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2 className="m-0 text-[17px] font-medium text-ink">运维快捷指令</h2>
            </div>
            <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
              {canControl
                ? '指令提交后请等待节点回执。'
                : '仅当节点在线、后台允许控制且 VPS 本地授权后，才能执行指令。'}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {QUICK_COMMANDS.map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  disabled={writing || !canControl}
                  onClick={() => void sendCommand(cmd)}
                  className={ghostBtn}
                >
                  {busyCommand === cmd && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {COMMAND_LABELS[cmd]}
                </button>
              ))}
            </div>
            {data.commands.length > 0 && (
              <ul className="mt-4 mb-0 list-none space-y-1.5 p-0">
                {data.commands.map((cmd) => (
                  <li
                    key={cmd.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12.5px]"
                  >
                    <span className="text-ink">
                      {COMMAND_LABELS[cmd.command]}
                      {cmd.arg ? <span className="tabular-nums-mono ml-1.5 text-ink-muted">{cmd.arg}</span> : null}
                    </span>
                    <span className="text-ink-muted">
                      <span
                        className={
                          cmd.status === 'done'
                            ? 'text-emerald-500'
                            : cmd.status === 'failed'
                              ? 'text-red-500'
                              : 'text-amber-500'
                        }
                      >
                        {cmd.status === 'pending'
                          ? '等待节点'
                          : cmd.status === 'sent'
                            ? '等待回执'
                            : cmd.status === 'done'
                              ? '成功'
                              : '失败'}
                      </span>
                      {cmd.message ? ` · ${cmd.message}` : ''} · {fmtAgo(cmd.createdAt, now)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Proxy Master Switch Card */}
          {activeProxy && (
            <section className={cardCls}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[17px] font-medium text-ink">
                    代理节点总开关（Xray · 端口 {activeProxy.port}）
                  </h2>
                  <span
                    className={`rounded-full bg-page px-2 py-0.5 text-[11px] ${
                      activeProxy.suspendedByCap
                        ? 'text-amber-500'
                        : activeProxy.active
                          ? 'text-emerald-500'
                          : 'text-red-500'
                    }`}
                  >
                    {activeProxy.suspendedByCap ? '已因超额停用' : activeProxy.active ? '运行中' : '已停止'}
                  </span>
                  {activeProxy.hysteriaActive !== undefined && (
                    <span
                      className={`rounded-full bg-page px-2 py-0.5 text-[11px] ${
                        activeProxy.hysteriaActive ? 'text-emerald-500' : 'text-ink-muted'
                      }`}
                    >
                      Hysteria2 {activeProxy.hysteriaActive ? '运行中' : '未运行'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={toggleProxy}
                  disabled={writing || !canControl || configDirty.current || !activeProxy.installed}
                  className={ghostBtn}
                >
                  <Power className="h-3.5 w-3.5" aria-hidden="true" />
                  {data.config.proxy.enabled ? '停用代理' : '启用代理'}
                </button>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat
                  icon={null}
                  label="在线连接"
                  value={String(activeProxy.established)}
                  sub={`${activeProxy.uniqueIps} 个来源 IP`}
                />
                <Stat icon={null} label="本月已用" value={`${proxyUsed.toFixed(2)} GB`} />
                <Stat icon={null} label="今日已用" value={`${activeProxy.todayGb.toFixed(2)} GB`} />
                <Stat icon={null} label="BT 过滤" value={activeProxy.blockTorrent ? '已开启' : '已关闭'} />
              </div>
            </section>
          )}

          {/* Edge + AutoBan + Proxy Configuration Form (fully preserved) */}
          <fieldset disabled={writing} className={cardCls}>
            <div className="flex items-center gap-2">
              <ServerCog className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2 className="m-0 text-[17px] font-medium text-ink">边缘节点与代理配置</h2>
            </div>
            <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
              远程控制关闭时只保存规则，已生效的节点配置会保留。远程控制还需 VPS 本地授权。
            </p>

            <div className="mt-4 space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-[12.5px] text-ink-muted">
                  节点名称
                  <input
                    value={config.nodeName}
                    onChange={(e) => patchConfig((c) => ({ ...c, nodeName: e.target.value }))}
                    className={inputCls}
                  />
                </label>
                <NumField
                  label="同步间隔（秒）"
                  value={config.syncIntervalSec}
                  min={60}
                  max={600}
                  onChange={(v) => patchConfig((c) => ({ ...c, syncIntervalSec: v }))}
                  hint={`常规同步每 30 天约 ${Math.ceil(2592000 / Math.max(60, config.syncIntervalSec)).toLocaleString()} 次请求，查看面板时会加快同步。`}
                />
                <NumField
                  label="VPS 月流量额度（GB）"
                  value={config.vpsMonthlyQuotaGb}
                  min={1}
                  onChange={(v) => patchConfig((c) => ({ ...c, vpsMonthlyQuotaGb: v }))}
                />
                <label className="text-[12.5px] text-ink-muted">
                  Agent 来源 IP 绑定（可选）
                  <input
                    value={config.agentBindIp}
                    onChange={(e) => patchConfig((c) => ({ ...c, agentBindIp: e.target.value }))}
                    placeholder="38.34.4.202"
                    className={inputCls}
                  />
                  <span className="mt-0.5 block text-[11.5px] text-ink-muted/80">填写后仅接受该 IP 的上报</span>
                </label>
              </div>
              <ToggleRow
                label="允许远程控制节点"
                hint="关闭后 Agent 只上报状态，不修改 Nginx / 防火墙 / 代理"
                checked={config.controlEnabled}
                onChange={(v) => patchConfig((c) => ({ ...c, controlEnabled: v }))}
              />

              <div>
                <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">网站入口限制（Nginx）</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <NumField
                    label="单 IP 每秒请求"
                    value={config.edge.apiRatePerSec}
                    min={1}
                    max={200}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, apiRatePerSec: v },
                      }))
                    }
                  />
                  <NumField
                    label="突发缓冲"
                    value={config.edge.apiBurst}
                    min={0}
                    max={500}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, apiBurst: v },
                      }))
                    }
                  />
                  <NumField
                    label="单 IP 下载并发"
                    value={config.edge.downloadConnPerIp}
                    min={1}
                    max={64}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, downloadConnPerIp: v },
                      }))
                    }
                  />
                  <NumField
                    label="单连接下载限速（KB/s）"
                    value={config.edge.downloadRateKBps}
                    min={0}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, downloadRateKBps: v },
                      }))
                    }
                    hint="0 = 不限速"
                  />
                </div>
                <div className="mt-3 grid gap-2.5 md:grid-cols-2">
                  <ToggleRow
                    label="拦截漏洞扫描路径"
                    hint=".env、wp-login、*.php、phpmyadmin 等"
                    checked={config.edge.blockScannerPaths}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, blockScannerPaths: v },
                      }))
                    }
                  />
                  <ToggleRow
                    label="同步站点封禁到边缘"
                    hint="整理台封禁的 IP 与屏蔽的 User-Agent 在节点层直接丢弃"
                    checked={config.edge.syncSiteBlocklist}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, syncSiteBlocklist: v },
                      }))
                    }
                  />
                </div>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <ListField
                    label="自定义拦截路径（每行一条，包含即拦截）"
                    value={config.edge.extraBlockedPaths}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, extraBlockedPaths: v },
                      }))
                    }
                    placeholder={'/admin.php\n/backup'}
                  />
                  <ListField
                    label="边缘手动封禁 IP / 网段（IPv4）"
                    value={config.edge.extraBlockedIps}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        edge: { ...c.edge, extraBlockedIps: v },
                      }))
                    }
                    placeholder={'203.0.113.0/24\n198.51.100.7'}
                  />
                </div>
              </div>

              <div>
                <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">自动封禁</h3>
                <div className="grid gap-2.5 md:grid-cols-2">
                  <ToggleRow
                    label="自动封禁扫描来源"
                    hint="仅统计扫描路径的 4xx，限制网站端口 80 和 443。SSH 仅监控。"
                    checked={config.autoBan.enabled}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        autoBan: { ...c.autoBan, enabled: v },
                      }))
                    }
                  />
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <NumField
                    label="统计窗口（秒）"
                    value={config.autoBan.windowSec}
                    min={30}
                    max={3600}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        autoBan: { ...c.autoBan, windowSec: v },
                      }))
                    }
                  />
                  <NumField
                    label="异常请求阈值"
                    value={config.autoBan.threshold}
                    min={5}
                    max={1000}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        autoBan: { ...c.autoBan, threshold: v },
                      }))
                    }
                  />
                  <NumField
                    label="封禁时长（分钟）"
                    value={config.autoBan.banMinutes}
                    min={1}
                    max={10080}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        autoBan: { ...c.autoBan, banMinutes: v },
                      }))
                    }
                  />
                </div>
                <div className="mt-3">
                  <ListField
                    label="自动封禁豁免 IP / 网段（建议加入你自己的出口 IP）"
                    value={config.autoBan.ignoreCidrs}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        autoBan: { ...c.autoBan, ignoreCidrs: v },
                      }))
                    }
                    placeholder="你的家庭/办公出口 IP"
                  />
                </div>
              </div>

              <div>
                <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">代理节点（xray）</h3>
                <div className="grid gap-2.5 md:grid-cols-3">
                  <ToggleRow
                    label="代理服务开启"
                    checked={config.proxy.enabled}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, enabled: v },
                      }))
                    }
                  />
                  <ToggleRow
                    label="禁止 BT 流量"
                    hint="降低机房滥用投诉风险"
                    checked={config.proxy.blockTorrent}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, blockTorrent: v },
                      }))
                    }
                  />
                  <ToggleRow
                    label="超额自动停用代理"
                    checked={config.proxy.autoSuspendAtCap}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, autoSuspendAtCap: v },
                      }))
                    }
                  />
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <NumField
                    label="代理月流量上限（GB）"
                    value={config.proxy.monthlyCapGb}
                    min={0}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, monthlyCapGb: v },
                      }))
                    }
                    hint="0 = 不限"
                  />
                  <NumField
                    label="代理日流量上限（GB）"
                    value={config.proxy.dailyCapGb}
                    min={0}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, dailyCapGb: v },
                      }))
                    }
                    hint="0 = 不限"
                  />
                  <NumField
                    label="单 IP 并发连接上限"
                    value={config.proxy.maxConnPerIp}
                    min={0}
                    max={500}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, maxConnPerIp: v },
                      }))
                    }
                    hint="0 = 不限"
                  />
                </div>
                <div className="mt-3">
                  <ListField
                    label="代理来源白名单（留空 = 任何人可连，填写后只允许这些 IPv4 / 网段）"
                    value={config.proxy.allowedCidrs}
                    onChange={(v) =>
                      patchConfig((c) => ({
                        ...c,
                        proxy: { ...c.proxy, allowedCidrs: v },
                      }))
                    }
                    placeholder="你常用网络的出口 IP"
                    hint="填错会导致自己连不上代理，请先确认当前出口 IP。"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={
                  writing ||
                  refreshing ||
                  !!loadError ||
                  !configDirty.current ||
                  config.updatedAt !== data.config.updatedAt
                }
                onClick={() =>
                  setConfirmation({
                    title: '保存节点配置',
                    detail:
                      (config.controlEnabled
                        ? '将允许远程控制，节点应用配置后可能中断连接。'
                        : '远程控制将关闭，原有节点规则会保留。') +
                      (config.agentBindIp !== data.config.agentBindIp ? ' 修改绑定 IP 可能导致心跳中断。' : ''),
                    apply: (password) => saveConfig(password, config),
                  })
                }
                className="pill-cta-primary inline-flex items-center gap-1.5"
              >
                {savingConfig ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-4 w-4" aria-hidden="true" />
                )}
                {savingConfig ? '正在保存…' : '保存节点配置'}
              </button>
              {configDirty.current && (
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
                  {config.updatedAt !== data.config.updatedAt ? '其他管理员已更改配置，请重新载入。' : '有未保存的改动'}
                  <button
                    type="button"
                    className={ghostBtn}
                    onClick={() => {
                      configDirty.current = false;
                      setConfig(data.config);
                      void load(true);
                    }}
                  >
                    放弃改动并重新载入
                  </button>
                </div>
              )}
            </div>
          </fieldset>

          {/* Site-wide custom limits (fully preserved) */}
          <fieldset disabled={writing} className={cardCls}>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-postmark" aria-hidden="true" />
              <h2 className="m-0 text-[17px] font-medium text-ink">站点自定义安全限制</h2>
            </div>
            <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
              直接作用于 Worker：管理员会话始终豁免 User-Agent、地区与频率限制；管理后台 IP
              白名单是唯一同时约束管理员的规则，保存前会校验你当前 IP 在名单内。
            </p>
            <div className="mt-4 space-y-4">
              <div className="max-w-[320px]">
                <NumField
                  label="单访客每分钟写入请求上限（POST/PUT/PATCH/DELETE）"
                  value={limits.mutationsPerMinute}
                  min={0}
                  max={600}
                  onChange={(v) => patchLimits((l) => ({ ...l, mutationsPerMinute: v }))}
                  hint="0 = 关闭；开启后 5～600，同时覆盖登录尝试"
                />
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <ListField
                  label="屏蔽 User-Agent（每行一条，包含即拒绝）"
                  value={limits.blockedUserAgents}
                  onChange={(v) => patchLimits((l) => ({ ...l, blockedUserAgents: v }))}
                  placeholder={'sqlmap\npython-requests'}
                  hint="开启同步且允许远程控制后，边缘拦截也会影响管理员。"
                />
                <ListField
                  label="屏蔽国家/地区（两位代码，每行一个）"
                  value={limits.blockedCountries}
                  onChange={(v) => patchLimits((l) => ({ ...l, blockedCountries: v }))}
                  placeholder={'RU\nKP'}
                  hint="仅对直连流量生效；经 VPS 镜像进入的请求无法判断真实地区。"
                />
              </div>
              <ListField
                label="管理后台 IP 白名单（IPv4 / IPv6 / CIDR，留空 = 不限制）"
                value={limits.adminAllowedCidrs}
                onChange={(v) => patchLimits((l) => ({ ...l, adminAllowedCidrs: v }))}
                placeholder="203.0.113.10"
                hint="仅限制 /api/admin 等管理接口，登录与公开页面不受影响。"
              />
              <button
                type="button"
                disabled={
                  writing ||
                  refreshing ||
                  !!loadError ||
                  !limitsDirty.current ||
                  limits.updatedAt !== data.siteLimits.updatedAt
                }
                onClick={() =>
                  setConfirmation({
                    title: '保存站点限制',
                    detail: '限制将立即生效。请确认管理白名单包含当前和备用出口地址，避免无法登录。',
                    apply: saveLimits,
                  })
                }
                className="pill-cta-primary inline-flex items-center gap-1.5"
              >
                {savingLimits ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-4 w-4" aria-hidden="true" />
                )}
                {savingLimits ? '正在保存…' : '保存站点限制'}
              </button>
              {limitsDirty.current && (
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
                  {limits.updatedAt !== data.siteLimits.updatedAt ? '其他管理员已更改配置，请重新载入。' : '有未保存的改动'}
                  <button
                    type="button"
                    className={ghostBtn}
                    onClick={() => {
                      limitsDirty.current = false;
                      setLimits(data.siteLimits);
                      void load(true);
                    }}
                  >
                    放弃改动并重新载入
                  </button>
                </div>
              )}
            </div>
          </fieldset>
        </div>
      )}
    </div>
  );
}
