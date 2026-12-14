import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Globe,
  Laptop,
  Loader2,
  MapPin,
  Network,
  RefreshCw,
  Search,
  Smartphone,
  Tablet,
  Terminal,
  Users,
} from 'lucide-react';
import type {
  AccessLogRange,
  AccessLogScope,
  CloudflareAccessLogItem,
  CloudflareAccessLogsResponse,
} from '../../../shared/cloudflare-types';
import type { DeviceInfo, RequestGeoInfo, RequestIspGroup } from '../../../shared/types';
import { apiJson } from '../../lib/api';

type Props = {
  initialScope?: AccessLogScope;
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
};

const PAGE_SIZE = 50;

const ISP_LABELS: Record<RequestIspGroup, string> = {
  telecom: '中国电信',
  unicom: '中国联通',
  mobile: '中国移动',
  cernet: '教育/科技网',
  other_cn: '大陆其他',
  overseas: '海外/港澳台',
  local: '本地/未知',
};

const KIND_LABELS: Record<CloudflareAccessLogItem['kind'], string> = {
  visit: '页面访问',
  access: '接口请求',
  auth: '认证',
  blocked: '拦截/异常',
  policy: '运维策略',
};

function formatDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString('zh-CN');
  }
}

function formatGeoLocation(geo: RequestGeoInfo | null): string {
  if (!geo || (!geo.country && !geo.region && !geo.city)) return '本地 / 未采集';
  const parts: string[] = [];
  if (geo.country) parts.push(geo.country === 'CN' ? '中国大陆' : geo.country);
  if (geo.region && !parts.includes(geo.region)) parts.push(geo.region);
  if (geo.city && !parts.includes(geo.city)) parts.push(geo.city);
  if (geo.district && !parts.includes(geo.district)) parts.push(geo.district);
  return parts.join(' · ');
}

function formatEdgeCorrectionNote(geo: RequestGeoInfo | null): string | null {
  if (!geo || !geo.geoSource || geo.geoSource === 'cloudflare') return null;
  const orig = [geo.edgeRegion, geo.edgeCity]
    .filter((x, idx, arr): x is string => Boolean(x) && arr.indexOf(x) === idx)
    .join(' · ');
  if (!orig) return null;
  const cur = [geo.region, geo.city].filter(Boolean).join(' · ');
  if (orig.toLowerCase() === cur.toLowerCase()) return null;
  return `已纠偏（CF 原始出口判定：${orig}）`;
}

function formatGeoSourceLabel(source?: RequestGeoInfo['geoSource']): string {
  if (source === 'vore') return '高精度国内库 (VORE)';
  if (source === 'ipwhois') return 'IPWhois 精确库';
  return 'Cloudflare 边缘库';
}

function DeviceTypeIcon({ type }: { type: DeviceInfo['type'] }) {
  if (type === 'mobile') return <Smartphone className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />;
  if (type === 'tablet') return <Tablet className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />;
  if (type === 'script') return <Terminal className="h-3.5 w-3.5 shrink-0 text-postmark" aria-hidden="true" />;
  return <Laptop className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />;
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export default function AccessLogsPanel({ initialScope = 'all', onStatus, onError }: Props) {
  const [range, setRange] = useState<AccessLogRange>('7d');
  const [scope, setScope] = useState<AccessLogScope>(initialScope);
  const [isp, setIsp] = useState<string>('all');
  const [device, setDevice] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [viewMode, setViewMode] = useState<'events' | 'visitors'>('events');
  const [offset, setOffset] = useState(0);

  const [data, setData] = useState<CloudflareAccessLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);

  useEffect(() => {
    setScope(initialScope);
    setOffset(0);
  }, [initialScope]);

  const fetchLogs = useCallback(
    async (opts?: {
      nextRange?: AccessLogRange;
      nextScope?: AccessLogScope;
      nextIsp?: string;
      nextDevice?: string;
      nextQuery?: string;
      nextOffset?: number;
      refreshGeo?: boolean;
    }) => {
      const targetRange = opts?.nextRange ?? range;
      const targetScope = opts?.nextScope ?? scope;
      const targetIsp = opts?.nextIsp ?? isp;
      const targetDevice = opts?.nextDevice ?? device;
      const targetQuery = opts?.nextQuery ?? appliedQuery;
      const targetOffset = opts?.nextOffset ?? offset;

      setLoading(true);
      onError?.('');
      try {
        const params = new URLSearchParams({
          range: targetRange,
          scope: targetScope,
          isp: targetIsp,
          device: targetDevice,
          limit: String(PAGE_SIZE),
          offset: String(targetOffset),
        });
        if (targetQuery.trim()) params.set('q', targetQuery.trim());
        if (opts?.refreshGeo) params.set('refreshGeo', '1');
        const res = await apiJson<CloudflareAccessLogsResponse>(
          `/api/admin/cloudflare/access-logs?${params.toString()}`,
          { cache: 'no-store' },
        );
        setData(res);
        if (opts?.refreshGeo) {
          onStatus?.('已使用高精度国内/全球 IP 库重新校准归属地与网络路径');
        }
      } catch (err) {
        onError?.(err instanceof Error ? err.message : '加载历史访问记录失败');
      } finally {
        setLoading(false);
      }
    },
    [appliedQuery, device, isp, offset, onError, onStatus, range, scope],
  );

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setOffset(0);
    setAppliedQuery(searchInput.trim());
  };

  const handleFilterByIp = (ip: string) => {
    setSearchInput(ip);
    setAppliedQuery(ip);
    setViewMode('events');
    setOffset(0);
  };

  const handleCopyIp = async (ip: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(ip);
      window.setTimeout(() => setCopiedIp((prev) => (prev === ip ? null : prev)), 1800);
    } catch {
      /* ignore */
    }
  };

  const handleExportCsv = () => {
    if (!data || data.items.length === 0) return;
    const headers = [
      '时间',
      'IP',
      'IP版本',
      '国家/地区',
      '省份',
      '城市',
      '区/县',
      '定位来源',
      '运营商分类',
      '精准运营商',
      'ASN',
      '边缘节点',
      'TCP延迟(ms)',
      '协议',
      '网络路径',
      '方法',
      '路径',
      '状态码',
      '类型',
      '浏览器',
      '操作系统',
      '客户机型号',
      '疑似代理',
      '设备类型',
      '语言',
      '分辨率',
      '时区',
      '来源Referer',
      'User-Agent',
    ];
    const rows = data.items.map((item) =>
      [
        item.at,
        item.ip,
        item.geo?.ipVersion ?? '',
        item.geo?.country ?? '',
        item.geo?.region ?? '',
        item.geo?.city ?? '',
        item.geo?.district ?? '',
        formatGeoSourceLabel(item.geo?.geoSource),
        item.geo ? ISP_LABELS[item.geo.ispGroup] : '',
        item.geo?.ispDetail ?? item.geo?.asOrganization ?? '',
        item.geo?.asn ? `AS${item.geo.asn}` : '',
        item.geo?.colo ?? '',
        item.geo?.clientTcpRttMs ?? '',
        item.geo?.httpProtocol ?? '',
        item.networkRoute ?? '',
        item.method,
        item.displayPath,
        item.status,
        KIND_LABELS[item.kind],
        item.device.browser,
        item.device.os,
        item.deviceModel ?? '',
        item.proxySuspected ? '是' : '否',
        item.device.type,
        item.device.language,
        item.clientInfo?.screen?.width
          ? `${item.clientInfo.screen.width}x${item.clientInfo.screen.height}`
          : '',
        item.clientInfo?.timezone ?? '',
        item.referrer,
        item.device.userAgent,
      ]
        .map(csvCell)
        .join(','),
    );
    const bom = '\uFEFF';
    const blob = new Blob([bom + [headers.map(csvCell).join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `access-logs-${range}-${scope}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onStatus?.(`已导出当前页 ${data.items.length} 条历史访问记录 CSV`);
  };

  const summary = data?.summary;
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  return (
    <div className="space-y-5">
      {/* Header & Summary */}
      <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
              <Users className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
              <span>历史访问记录（客户机精确归属 · 网络链路 · 访问路径）</span>
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-ink-muted">
              自动结合国内高精度 IPv4/IPv6 区县归属地库与 Cloudflare 边缘遥测，纠偏大陆国际出口误判，完整还原客户机网络路径与站内访问轨迹。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchLogs({ refreshGeo: true })}
              disabled={loading}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-accent/40 bg-accent/10 px-3.5 text-[12.5px] font-medium text-accent transition-colors hover:bg-accent/15 disabled:opacity-45"
            >
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              <span>校准精确定位</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!data || data.items.length === 0}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>导出 CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchLogs()}
              disabled={loading}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">匹配访问记录</div>
            <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
              {summary ? summary.totalRequests.toLocaleString('en-US') : '—'}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">
              独立访客 {summary?.uniqueVisitors ?? 0} 位
            </div>
          </div>
          <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">独立公网 IP</div>
            <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
              {summary ? summary.uniqueIps.toLocaleString('en-US') : '—'}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">来自 Cloudflare 真实源 IP</div>
          </div>
          <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">中国大陆 (CN)</div>
            <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-accent">
              {summary ? summary.chinaRequests.toLocaleString('en-US') : '—'}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">
              海外/港澳台 {summary?.overseasRequests ?? 0} 条
            </div>
          </div>
          <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">设备终端分布</div>
            <div className="tabular-nums-mono mt-1 text-[16px] font-semibold text-ink">
              桌面 {summary?.desktopRequests ?? 0} · 移动 {summary?.mobileRequests ?? 0}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">含微信 / iOS / 鸿蒙识别</div>
          </div>
          <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">异常 / 拦截 (4xx/5xx)</div>
            <div
              className={`tabular-nums-mono mt-1 text-[20px] font-semibold ${
                (summary?.errorRequests ?? 0) > 0 ? 'text-postmark' : 'text-ink'
              }`}
            >
              {summary ? summary.errorRequests.toLocaleString('en-US') : '—'}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">支持一键筛选排查</div>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {/* Range */}
          <div className="inline-flex rounded-full border border-hairline bg-paper p-0.5">
            {(
              [
                ['today', '今日'],
                ['24h', '24h'],
                ['7d', '7 天'],
                ['30d', '30 天'],
                ['all', '全部'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setRange(val);
                  setOffset(0);
                }}
                className={`min-h-[30px] rounded-full px-3 text-[12px] transition-colors ${
                  range === val
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Scope */}
          <div className="inline-flex rounded-full border border-hairline bg-paper p-0.5">
            {(
              [
                ['all', '全部地区'],
                ['cn', '仅中国大陆'],
                ['overseas', '海外/港澳台'],
                ['errors', '仅异常'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setScope(val);
                  setOffset(0);
                }}
                className={`min-h-[30px] rounded-full px-3 text-[12px] transition-colors ${
                  scope === val
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* ISP Select */}
          <select
            aria-label="按运营商筛选"
            value={isp}
            onChange={(e) => {
              setIsp(e.target.value);
              setOffset(0);
            }}
            className="min-h-[34px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink outline-none focus:border-accent"
          >
            <option value="all">全部运营商</option>
            <option value="telecom">中国电信</option>
            <option value="unicom">中国联通</option>
            <option value="mobile">中国移动</option>
            <option value="cernet">教育/科技网</option>
            <option value="other_cn">大陆其他网络</option>
            <option value="overseas">海外/港澳台</option>
          </select>

          {/* Device Select */}
          <select
            aria-label="按设备类型筛选"
            value={device}
            onChange={(e) => {
              setDevice(e.target.value);
              setOffset(0);
            }}
            className="min-h-[34px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink outline-none focus:border-accent"
          >
            <option value="all">全部设备</option>
            <option value="desktop">桌面端</option>
            <option value="mobile">手机端</option>
            <option value="tablet">平板端</option>
            <option value="script">自动化/脚本</option>
          </select>

          {/* View mode toggle */}
          <div className="ml-auto inline-flex rounded-full border border-hairline bg-paper p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('events')}
              className={`min-h-[30px] rounded-full px-3 text-[12px] transition-colors ${
                viewMode === 'events'
                  ? 'bg-cta-bg font-medium text-cta-text'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              访问流水
            </button>
            <button
              type="button"
              onClick={() => setViewMode('visitors')}
              className={`min-h-[30px] rounded-full px-3 text-[12px] transition-colors ${
                viewMode === 'visitors'
                  ? 'bg-cta-bg font-medium text-cta-text'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              按 IP/访客聚合 ({data?.visitors.length ?? 0})
            </button>
          </div>
        </div>

        {/* Search box */}
        <form onSubmit={handleSearchSubmit} className="mt-3 flex flex-wrap items-center gap-2">
          <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-full border border-hairline bg-paper px-3.5 py-1.5 focus-within:border-accent">
            <Search className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索 IP、省份/城市、边缘节点 (LAX/HKG)、运营商/ASN、路径或浏览器…"
              className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted"
            />
          </div>
          <button
            type="submit"
            className="min-h-[36px] rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text hover:opacity-90"
          >
            筛选
          </button>
          {(appliedQuery || scope !== 'all' || isp !== 'all' || device !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setAppliedQuery('');
                setScope('all');
                setIsp('all');
                setDevice('all');
                setOffset(0);
              }}
              className="min-h-[36px] rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink-muted hover:text-ink"
            >
              重置条件
            </button>
          )}
        </form>
      </section>

      {/* Main List */}
      <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[13.5px] text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
            <span>正在加载历史访问记录…</span>
          </div>
        ) : viewMode === 'events' ? (
          <>
            {!data || data.items.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-hairline bg-paper px-5 py-10 text-center text-[13.5px] text-ink-muted">
                当前筛选条件下暂无访问记录。
              </div>
            ) : (
              <div className="space-y-2">
                {data.items.map((item) => {
                  const isOpen = expandedId === item.id;
                  const statusTone =
                    item.status >= 500
                      ? 'cf-tone-err'
                      : item.status >= 400
                        ? 'cf-tone-warn'
                        : 'cf-tone-ok';
                  return (
                    <div
                      key={item.id}
                      className="rounded-[14px] border border-hairline bg-paper transition-colors hover:border-hairline-strong"
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 text-[12.5px]">
                        {/* Timestamp */}
                        <span className="tabular-nums-mono shrink-0 text-[11.5px] text-ink-muted">
                          {formatDateTime(item.at)}
                        </span>

                        {/* Status & Kind */}
                        <span className={`tabular-nums-mono shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${statusTone}`}>
                          {item.status}
                        </span>
                        <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                          {KIND_LABELS[item.kind]}
                        </span>

                        {/* IP + version badge + copy + filter */}
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleFilterByIp(item.ip)}
                            title="按此 IP 筛选"
                            className="tabular-nums-mono font-medium text-ink hover:text-accent hover:underline"
                          >
                            {item.ip}
                          </button>
                          {item.geo?.ipVersion && (
                            <span
                              title={
                                item.geo.ipVersion === 'ipv6'
                                  ? 'IPv6 终端直连地址（精确到客户机）'
                                  : 'IPv4 公网出口地址（可能经过运营商 NAT）'
                              }
                              className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium text-ink-muted"
                            >
                              {item.geo.ipVersion === 'ipv6' ? 'IPv6 终端' : 'IPv4 出口'}
                            </span>
                          )}
                          {item.proxySuspected && (
                            <span
                              title="公网 IP 位于海外，但客户机时区/语言为中国大陆，疑似通过 VPN 或代理出口访问"
                              className="cf-tone-warn rounded px-1.5 py-0.5 text-[10px] font-medium"
                            >
                              疑似代理
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleCopyIp(item.ip)}
                            aria-label={`复制 IP ${item.ip}`}
                            className="rounded p-0.5 text-ink-muted hover:text-ink"
                          >
                            {copiedIp === item.ip ? (
                              <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                        </div>

                        {/* Geo & ISP */}
                        <span className="inline-flex flex-wrap items-center gap-1 text-ink-muted">
                          <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className={item.geo?.isMainlandChina ? 'font-medium text-accent' : ''}>
                            {formatGeoLocation(item.geo)}
                          </span>
                          {(item.geo?.ispDetail || (item.geo?.ispGroup && item.geo.ispGroup !== 'local')) && (
                            <span className="rounded bg-surface px-1.5 py-0.5 text-[10.5px]">
                              {item.geo?.ispDetail || ISP_LABELS[item.geo!.ispGroup]}
                            </span>
                          )}
                        </span>

                        {/* Edge Colo & RTT */}
                        {item.geo?.colo && (
                          <span className="tabular-nums-mono rounded bg-surface px-1.5 py-0.5 text-[11px] text-ink-muted">
                            → {item.geo.colo}
                            {item.geo.clientTcpRttMs !== null ? ` · ${item.geo.clientTcpRttMs}ms` : ''}
                            {item.geo.httpProtocol ? ` · ${item.geo.httpProtocol}` : ''}
                          </span>
                        )}

                        {/* Device */}
                        <span className="inline-flex items-center gap-1 text-ink">
                          <DeviceTypeIcon type={item.device.type} />
                          <span>
                            {item.device.browser} · {item.deviceModel || item.device.os}
                          </span>
                        </span>

                        {/* Path */}
                        <span
                          className="tabular-nums-mono min-w-0 flex-1 truncate text-right text-[12px] text-ink-muted"
                          title={`${item.method} ${item.displayPath}`}
                        >
                          {item.method} {item.displayPath}
                        </span>

                        {/* Expand details */}
                        <button
                          type="button"
                          onClick={() => setExpandedId(isOpen ? null : item.id)}
                          aria-expanded={isOpen}
                          aria-label="展开访问详情"
                          className="rounded-full p-1 text-ink-muted hover:bg-surface hover:text-ink"
                        >
                          {isOpen ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>

                      {isOpen && (
                        <div className="space-y-2 border-t border-hairline bg-surface/60 px-4 py-3 text-[12px] text-ink-muted">
                          {item.networkRoute && (
                            <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[11.5px] text-ink">
                              <Network className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                              <span className="font-medium">网络路径：</span>
                              <span className="tabular-nums-mono break-all">{item.networkRoute}</span>
                            </div>
                          )}
                          <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                            <div>
                              <span className="text-ink">完整请求路径：</span>
                              <span className="tabular-nums-mono break-all">
                                {item.method} {item.path}
                                {item.displayPath !== item.path ? ` (页面: ${item.displayPath})` : ''}
                              </span>
                            </div>
                            <div>
                              <span className="text-ink">精确定位来源：</span>
                              <span>
                                {formatGeoSourceLabel(item.geo?.geoSource)}
                                {formatEdgeCorrectionNote(item.geo)
                                  ? ` · ${formatEdgeCorrectionNote(item.geo)}`
                                  : ''}
                              </span>
                            </div>
                            <div>
                              <span className="text-ink">ASN / 运营商：</span>
                              <span className="tabular-nums-mono">
                                {item.geo?.asn ? `AS${item.geo.asn} ` : ''}
                                {item.geo?.ispDetail || item.geo?.asOrganization || '—'}
                              </span>
                            </div>
                            <div>
                              <span className="text-ink">TLS / 协议：</span>
                              <span className="tabular-nums-mono">
                                {[item.geo?.httpProtocol, item.geo?.tlsVersion].filter(Boolean).join(' · ') || '—'}
                              </span>
                            </div>
                            <div>
                              <span className="text-ink">访客 ID：</span>
                              <span className="tabular-nums-mono">{item.visitorId.slice(0, 16)}…</span>
                              {item.authenticated && (
                                <span className="ml-1.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10.5px] text-accent">
                                  已登录管理
                                </span>
                              )}
                            </div>
                            <div>
                              <span className="text-ink">屏幕 / 视口 / 时区：</span>
                              <span className="tabular-nums-mono">
                                {item.clientInfo?.screen?.width
                                  ? `${item.clientInfo.screen.width}×${item.clientInfo.screen.height}`
                                  : '—'}
                                {item.clientInfo?.viewport?.width
                                  ? ` (视口 ${item.clientInfo.viewport.width}×${item.clientInfo.viewport.height})`
                                  : ''}
                                {item.clientInfo?.timezone ? ` · ${item.clientInfo.timezone}` : ''}
                                {item.clientInfo?.ttfbMs != null ? ` · TTFB ${item.clientInfo.ttfbMs}ms` : ''}
                              </span>
                            </div>
                            <div>
                              <span className="text-ink">语言 / Referer：</span>
                              <span className="break-all">
                                {item.device.language || '—'}
                                {item.referrer ? ` · ${item.referrer}` : ''}
                              </span>
                            </div>
                          </div>
                          <div>
                            <span className="text-ink">User-Agent：</span>
                            <span className="tabular-nums-mono break-all text-[11.5px]">
                              {item.device.userAgent || '—'}
                            </span>
                          </div>
                          {item.reasons.length > 0 && (
                            <div>
                              <span className="text-ink">审计备注：</span>
                              <span>{item.reasons.join('；')}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pagination */}
            {data && data.total > PAGE_SIZE && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-muted">
                <span className="tabular-nums-mono">
                  第 {currentPage} / {totalPages} 页 · 共 {data.total.toLocaleString('en-US')} 条记录
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={offset <= 0 || loading}
                    onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-ink hover:bg-surface-hover disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>上一页</span>
                  </button>
                  <button
                    type="button"
                    disabled={offset + PAGE_SIZE >= data.total || loading}
                    onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-ink hover:bg-surface-hover disabled:opacity-40"
                  >
                    <span>下一页</span>
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </>
        ) : !data || data.visitors.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-hairline bg-paper px-5 py-10 text-center text-[13.5px] text-ink-muted">
            当前筛选条件下暂无访客聚合数据。
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {data.visitors.map((v) => (
              <div
                key={v.visitorId}
                className="flex flex-col justify-between gap-3 rounded-[16px] border border-hairline bg-paper p-4"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="tabular-nums-mono break-all text-[13.5px] font-semibold text-ink">
                        {v.ip}
                      </span>
                      {v.geo?.ipVersion && (
                        <span className="rounded-full bg-surface px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                          {v.geo.ipVersion === 'ipv6' ? 'IPv6 终端' : 'IPv4 出口'}
                        </span>
                      )}
                      {v.ips.length > 1 && (
                        <span
                          title={`该客户机关联 IP：${v.ips.join(', ')}`}
                          className="rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted"
                        >
                          +{v.ips.length - 1} IP
                        </span>
                      )}
                      {v.proxySuspected && (
                        <span className="cf-tone-warn rounded-full px-2 py-0.5 text-[10px] font-medium">
                          疑似代理/VPN
                        </span>
                      )}
                      {v.authenticated && (
                        <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10.5px] text-accent">
                          站主
                        </span>
                      )}
                      {v.blocked && (
                        <span className="cf-tone-err rounded-full px-2 py-0.5 text-[10.5px]">
                          已封禁
                        </span>
                      )}
                    </div>
                    <span className="tabular-nums-mono text-[12px] text-ink-muted">
                      {v.requests} 次请求{v.denied > 0 ? ` · ${v.denied} 异常` : ''}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-muted">
                    <span className={v.geo?.isMainlandChina ? 'font-medium text-accent' : ''}>
                      {formatGeoLocation(v.geo)}
                    </span>
                    {(v.geo?.ispDetail || (v.geo?.ispGroup && v.geo.ispGroup !== 'local')) && (
                      <span className="rounded bg-surface px-1.5 py-0.5 text-[11px]">
                        {v.geo?.ispDetail || ISP_LABELS[v.geo!.ispGroup]}
                        {v.geo?.asn ? ` AS${v.geo.asn}` : ''}
                      </span>
                    )}
                    {formatEdgeCorrectionNote(v.geo) && (
                      <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10.5px] text-accent">
                        {formatEdgeCorrectionNote(v.geo)}
                      </span>
                    )}
                  </div>

                  {v.networkRoute && (
                    <div className="flex items-start gap-1.5 rounded-[10px] border border-hairline bg-surface/70 px-2.5 py-1.5 text-[11px] text-ink-muted">
                      <Network className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                      <span className="tabular-nums-mono break-all leading-relaxed">{v.networkRoute}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink">
                    <DeviceTypeIcon type={v.device.type} />
                    <span>
                      {v.device.browser} · {v.deviceModel || v.device.os}
                    </span>
                    {v.clientInfo?.screen?.width ? (
                      <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                        {v.clientInfo.screen.width}×{v.clientInfo.screen.height}
                      </span>
                    ) : null}
                    {v.clientInfo?.timezone ? (
                      <span className="text-[11.5px] text-ink-muted">{v.clientInfo.timezone}</span>
                    ) : null}
                  </div>

                  <p className="tabular-nums-mono m-0 truncate text-[11px] text-ink-muted" title={v.device.userAgent}>
                    UA: {v.device.userAgent || '—'}
                  </p>

                  {v.routeTrail && v.routeTrail.length > 0 ? (
                    <div className="space-y-1 pt-0.5">
                      <div className="text-[10.5px] font-medium text-ink-muted">
                        客户机访问路径轨迹（按时间先后）：
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {v.routeTrail.map((step, idx) => (
                          <span key={`${step.at}-${idx}`} className="inline-flex items-center gap-1">
                            {idx > 0 && (
                              <ArrowRight className="h-3 w-3 shrink-0 text-ink-muted/70" aria-hidden="true" />
                            )}
                            <span
                              title={`${formatDateTime(step.at)} · ${step.method} ${step.path} (${step.status})`}
                              className={`tabular-nums-mono max-w-[180px] truncate rounded px-1.5 py-0.5 text-[10.5px] ${
                                step.status >= 400
                                  ? 'cf-tone-warn'
                                  : step.kind === 'visit'
                                    ? 'bg-accent/12 text-accent'
                                    : 'bg-surface text-ink-muted'
                              }`}
                            >
                              {step.label}
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : v.topPaths.length > 0 ? (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {v.topPaths.map((p) => (
                        <span
                          key={p}
                          className="tabular-nums-mono max-w-[200px] truncate rounded bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-muted"
                        >
                          {p}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2.5 text-[11.5px] text-ink-muted">
                  <span className="tabular-nums-mono">
                    最近访问：{formatDateTime(v.lastSeen)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleFilterByIp(v.visitorId)}
                      className="rounded-full border border-hairline bg-surface px-2.5 py-1 text-[11px] text-ink hover:bg-surface-hover"
                    >
                      按客户机明细
                    </button>
                    <button
                      type="button"
                      onClick={() => handleFilterByIp(v.ip)}
                      className="rounded-full border border-hairline bg-surface px-2.5 py-1 text-[11px] text-ink hover:bg-surface-hover"
                    >
                      按 IP 明细
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
