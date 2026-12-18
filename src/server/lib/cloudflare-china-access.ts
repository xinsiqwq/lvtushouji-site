import type {
  AccessLogRange,
  AccessLogScope,
  ChinaDnsResolverProbe,
  ChinaEdgePopMetric,
  ChinaIspMetric,
  ChinaRegionMetric,
  CloudflareAccessLogItem,
  CloudflareAccessLogsResponse,
  CloudflareAccessTrailStep,
  CloudflareAccessVisitorItem,
  CloudflareAccountAnalytics,
  CloudflareChinaMonitor,
  CloudflareChinaProbeResult,
  CloudflareGlobalComponent,
  CloudflareTimeRange,
} from '../../shared/cloudflare-types';
import type { ClientInfo, RequestGeoInfo, RequestIspGroup, SecurityEvent } from '../../shared/types';
import { detectIpVersion, enrichIpGeoBatch, mergePreciseGeo } from './ip-geo-enrich';
import { formatColoLabel, isLongDetourColo, ISP_GROUP_LABELS } from './request-geo';

const DOH_TIMEOUT_MS = 5_000;

const CHINA_ISP_ORDER: RequestIspGroup[] = ['telecom', 'unicom', 'mobile', 'cernet', 'other_cn'];

// Well-known Cloudflare IPv4 CIDR prefixes (first two octets / common /16 & /20 blocks)
function isLikelyCloudflareIpv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 104 && b >= 16 && b <= 31) return true; // 104.16.0.0/12
  if (a === 172 && b >= 64 && b <= 71) return true; // 172.64.0.0/13
  if (a === 162 && (b === 158 || b === 159)) return true; // 162.158.0.0/15
  if (a === 188 && b === 114) return true; // 188.114.96.0/20
  if (a === 198 && b === 41) return true; // 198.41.128.0/17
  if (a === 173 && b === 245) return true; // 173.245.48.0/20
  if (a === 103 && (b === 21 || b === 22 || b === 31)) return true;
  if (a === 141 && b === 101) return true;
  if (a === 108 && b === 162) return true;
  if (a === 190 && b === 93) return true;
  if (a === 197 && b === 234) return true;
  if (a === 131 && b === 0) return true;
  return false;
}

function isBogonOrPrivateIpv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]!);
}

function avg(values: number[]): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((acc, v) => acc + v, 0);
  return Math.round(total / values.length);
}

function rangeCutoffMs(range: AccessLogRange, nowMs: number): number {
  if (range === 'all') return 0;
  if (range === 'today') {
    const d = new Date(nowMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0);
  }
  if (range === '24h') return nowMs - 24 * 3600_000;
  if (range === '7d') return nowMs - 7 * 86400_000;
  return nowMs - 30 * 86400_000;
}

function parseEventRow(raw: string): SecurityEvent | null {
  try {
    const parsed = JSON.parse(raw) as SecurityEvent;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function buildChinaMonitor(
  db: D1Database,
  range: CloudflareTimeRange,
  account: CloudflareAccountAnalytics | null,
  adjacentStatusComponents: CloudflareGlobalComponent[],
): Promise<CloudflareChinaMonitor> {
  const nowMs = Date.now();
  const cutoffMs = rangeCutoffMs(range, nowMs);

  const rowsRes = await db
    .prepare('SELECT at, data FROM security_events WHERE at >= ? ORDER BY at DESC, rowid DESC LIMIT 3000')
    .bind(cutoffMs)
    .all<{ at: number; data: string }>();

  let totalRequests = 0;
  let chinaRequests = 0;
  let overseasRequests = 0;
  let chinaErrorCount = 0;
  let chinaDetourCount = 0;
  let chinaHttp3Count = 0;
  let lastChinaHitAt: string | null = null;

  const chinaIps = new Set<string>();
  const chinaRtts: number[] = [];
  const overseasRtts: number[] = [];

  type IspBucket = {
    requests: number;
    ips: Set<string>;
    errors: number;
    rtts: number[];
    colos: Map<string, number>;
  };
  const ispMap = new Map<RequestIspGroup, IspBucket>();
  for (const key of CHINA_ISP_ORDER) {
    ispMap.set(key, { requests: 0, ips: new Set(), errors: 0, rtts: [], colos: new Map() });
  }

  type PopBucket = { requests: number; rtts: number[] };
  const popMap = new Map<string, PopBucket>();
  const regionMap = new Map<string, { requests: number; ips: Set<string> }>();

  for (const row of rowsRes.results) {
    const ev = parseEventRow(row.data);
    if (!ev) continue;
    totalRequests += 1;
    const geo = ev.geo ?? null;
    if (!geo || !geo.country) continue;

    if (geo.isMainlandChina) {
      chinaRequests += 1;
      if (ev.address) chinaIps.add(ev.address);
      if (ev.status >= 400) chinaErrorCount += 1;
      if (!lastChinaHitAt) lastChinaHitAt = ev.at;
      if (geo.clientTcpRttMs !== null && Number.isFinite(geo.clientTcpRttMs)) {
        chinaRtts.push(geo.clientTcpRttMs);
      }
      if (geo.httpProtocol && /3/.test(geo.httpProtocol)) {
        chinaHttp3Count += 1;
      }
      if (geo.colo) {
        if (isLongDetourColo(geo.colo)) chinaDetourCount += 1;
        const pop = popMap.get(geo.colo) ?? { requests: 0, rtts: [] };
        pop.requests += 1;
        if (geo.clientTcpRttMs !== null) pop.rtts.push(geo.clientTcpRttMs);
        popMap.set(geo.colo, pop);
      }
      const ispKey: RequestIspGroup = ispMap.has(geo.ispGroup) ? geo.ispGroup : 'other_cn';
      const bucket = ispMap.get(ispKey)!;
      bucket.requests += 1;
      if (ev.address) bucket.ips.add(ev.address);
      if (ev.status >= 400) bucket.errors += 1;
      if (geo.clientTcpRttMs !== null) bucket.rtts.push(geo.clientTcpRttMs);
      if (geo.colo) bucket.colos.set(geo.colo, (bucket.colos.get(geo.colo) ?? 0) + 1);

      const regionLabel = [geo.region, geo.city].filter(Boolean).join(' · ') || '中国大陆（未细分）';
      const rBucket = regionMap.get(regionLabel) ?? { requests: 0, ips: new Set<string>() };
      rBucket.requests += 1;
      if (ev.address) rBucket.ips.add(ev.address);
      regionMap.set(regionLabel, rBucket);
    } else if (geo.ispGroup === 'overseas') {
      overseasRequests += 1;
      if (geo.clientTcpRttMs !== null && Number.isFinite(geo.clientTcpRttMs)) {
        overseasRtts.push(geo.clientTcpRttMs);
      }
    }
  }

  const ispBreakdown: ChinaIspMetric[] = CHINA_ISP_ORDER.map((ispGroup) => {
    const b = ispMap.get(ispGroup)!;
    let topColo: string | null = null;
    let topCount = 0;
    for (const [colo, cnt] of b.colos.entries()) {
      if (cnt > topCount) {
        topCount = cnt;
        topColo = colo;
      }
    }
    return {
      ispGroup,
      label: ISP_GROUP_LABELS[ispGroup],
      requests: b.requests,
      uniqueIps: b.ips.size,
      errorCount: b.errors,
      avgRttMs: avg(b.rtts),
      topColo: topColo ? formatColoLabel(topColo) : null,
    };
  });

  const edgePops: ChinaEdgePopMetric[] = [...popMap.entries()]
    .sort((a, b) => b[1].requests - a[1].requests)
    .slice(0, 8)
    .map(([colo, b]) => ({
      colo,
      label: formatColoLabel(colo),
      requests: b.requests,
      sharePct: chinaRequests > 0 ? Number(((b.requests / chinaRequests) * 100).toFixed(1)) : 0,
      avgRttMs: avg(b.rtts),
      isLongDetour: isLongDetourColo(colo),
    }));

  const topRegions: ChinaRegionMetric[] = [...regionMap.entries()]
    .sort((a, b) => b[1].requests - a[1].requests)
    .slice(0, 8)
    .map(([region, b]) => ({
      region,
      requests: b.requests,
      uniqueIps: b.ips.size,
    }));

  const chinaSuccessRatePct =
    chinaRequests > 0
      ? Number((((chinaRequests - chinaErrorCount) / chinaRequests) * 100).toFixed(1))
      : null;
  const chinaAvgRttMs = avg(chinaRtts);
  const chinaP50RttMs = percentile(chinaRtts, 50);
  const chinaP95RttMs = percentile(chinaRtts, 95);
  const overseasAvgRttMs = avg(overseasRtts);
  const detourSharePct =
    chinaRequests > 0 ? Number(((chinaDetourCount / chinaRequests) * 100).toFixed(1)) : 0;
  const http3SharePct =
    chinaRequests > 0 ? Number(((chinaHttp3Count / chinaRequests) * 100).toFixed(1)) : 0;

  const cfZoneChina = {
    available: Boolean(account?.zoneTraffic.available && account.zoneTraffic.chinaRequests !== undefined),
    requests: Number(account?.zoneTraffic.chinaRequests ?? 0),
    bytes: Number(account?.zoneTraffic.chinaBytes ?? 0),
    threats: Number(account?.zoneTraffic.chinaThreats ?? 0),
    sharePct: Number(account?.zoneTraffic.chinaSharePct ?? 0),
  };

  const degradedAdjacent = adjacentStatusComponents.filter((c) => c.status !== 'operational');
  const diagnostics: string[] = [];

  if (chinaRequests === 0 && !cfZoneChina.requests) {
    diagnostics.push(
      '当前时间窗口内尚未观测到中国大陆（CN）直连请求：若你刚部署新版本，请用大陆无代理网络（如手机 5G/4G）访问首页或密匣，若持续连接超时说明运营商到 Cloudflare 免费 Anycast 节点存在丢包或阻断。',
    );
  } else {
    if (detourSharePct >= 50) {
      diagnostics.push(
        `大陆直连流量有 ${detourSharePct}% 绕行美西/欧美边缘节点（非亚太近端机房），晚高峰电信 163 / 移动出口极易出现 TCP/TLS 握手超时。`,
      );
    }
    if (chinaP95RttMs !== null && chinaP95RttMs >= 260) {
      diagnostics.push(
        `大陆实测 TCP 握手延迟偏高（P50 ${chinaP50RttMs ?? '-'}ms / P95 ${chinaP95RttMs}ms），大文件传输或首次 TLS 建连容易抖动。`,
      );
    }
    if (chinaSuccessRatePct !== null && chinaSuccessRatePct < 92) {
      diagnostics.push(`大陆请求成功率偏低（${chinaSuccessRatePct}%），建议结合下方「历史访问记录」排查具体异常状态码与路径。`);
    }
    if (http3SharePct >= 30) {
      diagnostics.push(
        `检测到 ${http3SharePct}% 大陆请求使用 HTTP/3 (QUIC UDP 443)；部分国内运营商对海外 UDP 443 限速严重，若频繁超时建议在 Cloudflare 控制台尝试关闭 HTTP/3 (with QUIC)。`,
      );
    }
  }
  if (degradedAdjacent.length > 0) {
    diagnostics.push(
      `Cloudflare 亚太/周边关键机房有 ${degradedAdjacent.length} 项非正常状态：${degradedAdjacent.map((c) => c.name).slice(0, 4).join('、')}。`,
    );
  }
  if (diagnostics.length === 0) {
    diagnostics.push('当前时间窗口内中国大陆直连延迟与成功率表现稳定，亚太周边 Cloudflare 节点状态正常。');
  }

  let status: CloudflareChinaMonitor['status'] = 'healthy';
  let statusLabel = '大陆直连正常';
  if (chinaRequests === 0 && cfZoneChina.requests === 0) {
    status = 'no_data';
    statusLabel = '暂无大陆直连样本';
  } else if (
    degradedAdjacent.length > 0 ||
    (chinaSuccessRatePct !== null && chinaSuccessRatePct < 90) ||
    (chinaP95RttMs !== null && chinaP95RttMs >= 300) ||
    detourSharePct >= 65
  ) {
    status = 'degraded';
    statusLabel = '大陆链路偏慢或绕行';
  }

  return {
    generatedAt: new Date(nowMs).toISOString(),
    range,
    status,
    statusLabel,
    summary: {
      totalRequests,
      chinaRequests,
      overseasRequests,
      chinaSharePct: totalRequests > 0 ? Number(((chinaRequests / totalRequests) * 100).toFixed(1)) : 0,
      chinaUniqueIps: chinaIps.size,
      chinaSuccessRatePct,
      chinaErrorCount,
      chinaAvgRttMs,
      chinaP50RttMs,
      chinaP95RttMs,
      overseasAvgRttMs,
      lastChinaHitAt,
      detourSharePct,
      http3SharePct,
    },
    ispBreakdown,
    edgePops,
    topRegions,
    adjacentStatusComponents,
    cfZoneChina,
    diagnostics,
  };
}

type DohAnswer = { type?: number; data?: string };
type DohJson = { Status?: number; Answer?: DohAnswer[] };

async function queryDohRecords(
  url: string,
  acceptDnsJson: boolean,
): Promise<{ ok: boolean; latencyMs: number; records: string[]; error?: string }> {
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: acceptDnsJson ? { Accept: 'application/dns-json' } : { Accept: 'application/json' },
      signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    if (!res.ok) {
      return { ok: false, latencyMs, records: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as DohJson;
    const records = (data.Answer ?? [])
      .filter((a) => (a.type === 1 || a.type === 28) && typeof a.data === 'string')
      .map((a) => a.data!.trim())
      .filter(Boolean);
    return { ok: true, latencyMs, records };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      records: [],
      error: err instanceof Error ? err.message : 'DoH 查询超时',
    };
  }
}

export async function runChinaDnsProbe(opts: {
  targetHost: string;
  fetchZoneNetworkSettings?: () => Promise<CloudflareChinaProbeResult['zoneNetworkSettings']>;
}): Promise<CloudflareChinaProbeResult> {
  const host = opts.targetHost.trim().toLowerCase().replace(/:\d+$/, '');
  const isLoopback =
    !host || host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';

  const zoneNetworkSettings = opts.fetchZoneNetworkSettings
    ? await opts.fetchZoneNetworkSettings().catch(() => ({
        available: false,
        http3: null,
        ipv6: null,
        tls13: null,
        minTlsVersion: null,
      }))
    : {
        available: false,
        http3: null,
        ipv6: null,
        tls13: null,
        minTlsVersion: null,
      };

  if (isLoopback) {
    return {
      probedAt: new Date().toISOString(),
      targetHost: host || 'localhost',
      resolvers: [],
      dnsConsistent: true,
      zoneNetworkSettings,
      verdict: 'warning',
      findings: ['当前访问地址为本地回环主机，跳过公网国内 DNS 拨测；在正式域名或配置 CF_ZONE_NAME 后可执行真实国内 DNS 检测。'],
      recommendations: ['部署到线上域名后，在「Cloudflare 状态」点击「执行国内 DNS 与网络拨测」查看阿里 DNS / 腾讯 DNSPod 与 Cloudflare 基准解析对比。'],
    };
  }

  const encoded = encodeURIComponent(host);
  const specs: Array<{
    id: ChinaDnsResolverProbe['id'];
    name: string;
    regionLabel: string;
    aUrl: string;
    aaaaUrl: string;
    acceptDnsJson: boolean;
  }> = [
    {
      id: 'alidns',
      name: '阿里公共 DNS (223.5.5.5)',
      regionLabel: '中国大陆 · 杭州/全国 DoH',
      aUrl: `https://dns.alidns.com/resolve?name=${encoded}&type=1`,
      aaaaUrl: `https://dns.alidns.com/resolve?name=${encoded}&type=28`,
      acceptDnsJson: false,
    },
    {
      id: 'dnspod',
      name: '腾讯 DNSPod (119.29.29.29)',
      regionLabel: '中国大陆 · 腾讯 DoH',
      aUrl: `https://doh.pub/dns-query?name=${encoded}&type=A`,
      aaaaUrl: `https://doh.pub/dns-query?name=${encoded}&type=AAAA`,
      acceptDnsJson: true,
    },
    {
      id: 'cloudflare',
      name: 'Cloudflare 基准 DNS (1.1.1.1)',
      regionLabel: '全球基准 DoH',
      aUrl: `https://cloudflare-dns.com/dns-query?name=${encoded}&type=A`,
      aaaaUrl: `https://cloudflare-dns.com/dns-query?name=${encoded}&type=AAAA`,
      acceptDnsJson: true,
    },
  ];

  const resolvers: ChinaDnsResolverProbe[] = await Promise.all(
    specs.map(async (spec) => {
      const [aRes, aaaaRes] = await Promise.all([
        queryDohRecords(spec.aUrl, spec.acceptDnsJson),
        queryDohRecords(spec.aaaaUrl, spec.acceptDnsJson),
      ]);
      const ok = aRes.ok || aaaaRes.ok;
      const aRecords = aRes.records;
      const aaaaRecords = aaaaRes.records;
      const hasBogon = aRecords.some(isBogonOrPrivateIpv4);
      const hasNonCf = aRecords.length > 0 && aRecords.some((ip) => !isLikelyCloudflareIpv4(ip));
      const suspicious = !ok || aRecords.length === 0 || hasBogon || hasNonCf;

      let note = '';
      if (!ok) {
        note = `解析器无响应（${aRes.error || aaaaRes.error || '超时'}）`;
      } else if (aRecords.length === 0) {
        note = '未返回 IPv4 (A) 记录';
      } else if (hasBogon) {
        note = '疑似 DNS 污染：返回了私网/保留地址';
      } else if (hasNonCf) {
        note = '返回 IP 不在常见 Cloudflare Anycast 网段内，请核对是否被劫持或为自定义 CNAME/优选 IP';
      } else {
        note = `解析正常（Cloudflare Anycast · ${aRecords.length} 条 A / ${aaaaRecords.length} 条 AAAA）`;
      }

      return {
        id: spec.id,
        name: spec.name,
        regionLabel: spec.regionLabel,
        ok,
        latencyMs: Math.max(aRes.latencyMs, aaaaRes.latencyMs),
        aRecords,
        aaaaRecords,
        suspicious,
        note,
      };
    }),
  );

  const cfBase = resolvers.find((r) => r.id === 'cloudflare');
  const cnResolvers = resolvers.filter((r) => r.id !== 'cloudflare');
  const cfSet = new Set(cfBase?.aRecords ?? []);
  const cnAllOk = cnResolvers.every((r) => r.ok && !r.suspicious);
  const dnsConsistent =
    cfSet.size > 0 &&
    cnResolvers.every((r) => r.ok && r.aRecords.length > 0 && r.aRecords.every((ip) => cfSet.has(ip)));

  const findings: string[] = [];
  const recommendations: string[] = [];

  const bogonHit = cnResolvers.find((r) => r.aRecords.some(isBogonOrPrivateIpv4));
  if (bogonHit) {
    findings.push(`高危：${bogonHit.name} 返回了私网/无效 IP（${bogonHit.aRecords.join(', ')}），域名在国内可能存在 DNS 污染。`);
  } else if (cnAllOk && dnsConsistent) {
    findings.push(
      `国内阿里 DNS 与腾讯 DNSPod 均正常解析到 Cloudflare Anycast（${cfBase?.aRecords.join(', ')}），无 DNS 污染迹象。`,
    );
    findings.push(
      '若国内直连仍出现「连接超时 (ERR_CONNECTION_TIMED_OUT)」，瓶颈在传输层而非 DNS：典型原因为 Cloudflare 免费版分配的 Anycast IP 在国内晚高峰（尤其电信 163 / 移动出口）丢包、或 UDP 443 (HTTP/3 QUIC) 遭运营商限流。',
    );
  } else if (cnAllOk) {
    findings.push('国内阿里/腾讯 DNS 均解析到有效的 Cloudflare Anycast IP（与 1.1.1.1 返回不同 Anycast 段属正常调度现象）。');
  } else {
    findings.push('部分国内 DNS 解析器返回异常或超时，请结合下方各解析器详情核查。');
  }

  if (zoneNetworkSettings.available && zoneNetworkSettings.http3 === 'on') {
    findings.push('检测到 Cloudflare Zone 当前已开启 HTTP/3 (with QUIC)：国内部分省市运营商对海外 UDP 443 丢包极高，容易导致浏览器首屏卡死或超时。');
    recommendations.push('进入 Cloudflare Dashboard → Network → 尝试关闭「HTTP/3 (with QUIC)」，强制回落至更稳定的 TCP HTTP/2 + TLS 1.3。');
  } else {
    recommendations.push('检查 Cloudflare Dashboard → Network：若开启了 HTTP/3 (QUIC)，国内电信/移动超时时建议关闭 HTTP/3 改用纯 TCP HTTP/2。');
  }

  if (zoneNetworkSettings.available && zoneNetworkSettings.ipv6 === 'on') {
    recommendations.push('保持 IPv6 兼容开启：国内手机 4G/5G 普遍具备原生 IPv6，双栈有时能避开拥堵的 IPv4 出口。');
  }
  recommendations.push('针对个人域名长期改善国内直连：可在 Cloudflare 控制台确认 SSL 为 Full (strict)，或为面向大陆的分享子域（如 dl.lvtushouji.xyz）接入支持自定义回源的国内/香港轻量反代或优选 SaaS 节点。');
  recommendations.push('如临时排查具体哪家运营商不通，可点击下方「全国多地拨测」外链对比电信 / 联通 / 移动三网 TCP 丢包率。');

  const verdict: CloudflareChinaProbeResult['verdict'] = bogonHit
    ? 'issue'
    : !cnAllOk || (zoneNetworkSettings.available && zoneNetworkSettings.http3 === 'on')
      ? 'warning'
      : 'healthy';

  return {
    probedAt: new Date().toISOString(),
    targetHost: host,
    resolvers,
    dnsConsistent,
    zoneNetworkSettings,
    verdict,
    findings,
    recommendations,
  };
}

const CN_TIMEZONES = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi']);
const GREATER_CHINA_CODES = new Set(['CN', 'HK', 'MO', 'TW']);

export function parseDeviceModel(ua: string): string | null {
  const s = (ua || '').trim();
  if (!s) return null;

  const iphone = /iPhone;\s*CPU iPhone OS (\d+[_\d]*)/i.exec(s);
  if (iphone) return `iPhone · iOS ${iphone[1]!.replace(/_/g, '.')}`;
  if (/\biPhone\b/i.test(s)) return 'iPhone';

  const ipad = /iPad;\s*CPU OS (\d+[_\d]*)/i.exec(s);
  if (ipad) return `iPad · iPadOS ${ipad[1]!.replace(/_/g, '.')}`;
  if (/\biPad\b/i.test(s)) return 'iPad';

  const androidBuild = /Android\s+([0-9.]+)\s*;\s*([^;)]+?)\s+Build\//i.exec(s);
  if (androidBuild) {
    const model = androidBuild[2]!.replace(/^(?:U|zh-cn|zh-CN|en-US)\s*;\s*/i, '').trim();
    if (model && !/^K$/i.test(model)) {
      return `Android ${androidBuild[1]} · ${model}`;
    }
    return `Android ${androidBuild[1]}`;
  }
  const androidSimple = /Android\s+([0-9.]+)(?:\s*;\s*([^;)]+))?/i.exec(s);
  if (androidSimple) {
    const raw = (androidSimple[2] || '').trim();
    if (raw && !/^(?:wv|K|Mobile|Linux|U|zh-cn|en-us)$/i.test(raw)) {
      return `Android ${androidSimple[1]} · ${raw}`;
    }
    return `Android ${androidSimple[1]}`;
  }

  const mac = /Mac OS X (\d+[_\d]*)/i.exec(s);
  if (mac) return `macOS ${mac[1]!.replace(/_/g, '.')}`;

  const win = /Windows NT (\d+\.\d+)/i.exec(s);
  if (win) return win[1] === '10.0' ? 'Windows 10/11' : `Windows NT ${win[1]}`;

  return null;
}

function detectProxySuspected(
  geo: RequestGeoInfo | null,
  clientInfo: ClientInfo | null,
  device: SecurityEvent['device'],
): boolean {
  if (!geo?.country || GREATER_CHINA_CODES.has(geo.country.toUpperCase())) return false;
  if (clientInfo?.timezone && CN_TIMEZONES.has(clientInfo.timezone)) return true;
  if (!clientInfo?.timezone && /^zh-cn\b/i.test(device.language || '')) return true;
  return false;
}

function formatCompactLocation(geo: RequestGeoInfo | null): string {
  if (!geo) return '未知归属';
  const parts: string[] = [];
  if (geo.region) parts.push(geo.region);
  if (geo.city && geo.city !== geo.region) parts.push(geo.city);
  if (geo.district && geo.district !== geo.city && geo.district !== geo.region) {
    parts.push(geo.district);
  }
  if (parts.length > 0) return parts.join('·');
  return geo.country === 'CN' ? '中国大陆' : geo.country || '未知归属';
}

function buildNetworkRoute(ip: string, geo: RequestGeoInfo | null): string {
  const ipTag = detectIpVersion(ip) === 'ipv6' ? 'IPv6' : 'IPv4';
  const loc = formatCompactLocation(geo);
  const isp =
    geo?.ispDetail ||
    (geo?.ispGroup && geo.ispGroup !== 'local' ? ISP_GROUP_LABELS[geo.ispGroup] : '') ||
    geo?.asOrganization ||
    '';
  const clientPart = [loc, isp, ipTag].filter(Boolean).join(' · ');
  const edgePart = geo?.colo ? formatColoLabel(geo.colo) : '边缘节点';
  const linkBits = [
    geo?.clientTcpRttMs !== null && geo?.clientTcpRttMs !== undefined
      ? `${geo.clientTcpRttMs}ms`
      : '',
    geo?.httpProtocol || '',
  ].filter(Boolean);
  const hop = linkBits.length > 0 ? `──(${linkBits.join(' · ')})──▶` : '──▶';
  return `客户机 (${clientPart}) ${hop} ${edgePart} ──▶ 本站`;
}

function formatTrailLabel(displayPath: string, method: string, kind: SecurityEvent['kind']): string {
  const path = displayPath || '/';
  if (kind === 'visit') {
    if (path === '/' || path.startsWith('/?')) return '首页';
    if (path.startsWith('/vault?tab=gdrive')) return '文件密匣·云盘';
    if (path.startsWith('/vault')) return '文件密匣';
    if (path.startsWith('/atlas')) return '旅图';
    if (path.startsWith('/gallery')) return '影集';
    if (path.startsWith('/observatory')) return '观星台';
    if (path.startsWith('/projects')) return '展柜';
    if (path.startsWith('/toolkit')) return '工具台';
    if (path.startsWith('/arcade') || path.startsWith('/arena')) return '游乐场';
    if (path.startsWith('/universe')) return '星历';
    if (path.startsWith('/admin')) return '整理台';
    return path;
  }
  if (path === '/api/gdrive/redeem') return '提取云盘口令';
  if (/^\/api\/gdrive\/tickets\/[^/]+\/list/.test(path)) return '浏览云盘目录';
  if (/^\/api\/gdrive\/tickets\/[^/]+\/download/.test(path)) return '下载/播放云盘文件';
  if (path === '/api/vault/redeem') return '提取密匣口令';
  if (/^\/api\/vault\/tickets\/[^/]+\/download/.test(path)) return '下载密匣文件';
  if (path.startsWith('/api/gdrive/admin')) return '云盘后台操作';
  if (path.startsWith('/api/admin')) return '整理台接口';
  return `${method} ${path}`;
}

export async function queryAccessLogs(
  db: D1Database,
  params: {
    range: AccessLogRange;
    scope: AccessLogScope;
    isp: string;
    device: string;
    q: string;
    limit: number;
    offset: number;
    refreshGeo?: boolean;
    thirdPartyEnabled?: boolean;
  },
): Promise<CloudflareAccessLogsResponse> {
  const nowMs = Date.now();
  const cutoffMs = rangeCutoffMs(params.range, nowMs);

  const [eventsRes, visitorsRes, blocksRes] = await Promise.all([
    db
      .prepare('SELECT at, data FROM security_events WHERE at >= ? ORDER BY at DESC, rowid DESC LIMIT 3000')
      .bind(cutoffMs)
      .all<{ at: number; data: string }>(),
    db
      .prepare('SELECT id, first_seen, last_seen, address, device, authenticated, client_info FROM security_visitors ORDER BY last_seen DESC LIMIT 500')
      .all<{
        id: string;
        first_seen: number;
        last_seen: number;
        address: string;
        device: string;
        authenticated: number;
        client_info: string | null;
      }>(),
    db.prepare('SELECT type, value FROM security_blocks').all<{ type: string; value: string }>(),
  ]);

  const parsedRows: Array<{ atMs: number; ev: SecurityEvent }> = [];
  const candidateIps: string[] = [];
  for (const row of eventsRes.results) {
    const ev = parseEventRow(row.data);
    if (!ev) continue;
    const atMs = Number(row.at) || Date.parse(ev.at) || nowMs;
    parsedRows.push({ atMs, ev });
    if (ev.address) candidateIps.push(ev.address);
  }

  // Enrich visitor IPs via D1 7-day cache + bounded live precision geo (20-min negative cache, <=3 live lookups by default).
  const preciseGeoMap = await enrichIpGeoBatch(db, candidateIps, {
    maxLiveLookups: params.refreshGeo ? 6 : 3,
    forceRefresh: Boolean(params.refreshGeo),
    thirdPartyEnabled: params.thirdPartyEnabled,
  });

  const visitorMetaMap = new Map<
    string,
    { authenticated: boolean; clientInfo: ClientInfo | null; firstSeen: number; lastSeen: number }
  >();
  for (const v of visitorsRes.results) {
    let clientInfo: ClientInfo | null = null;
    if (v.client_info) {
      try {
        clientInfo = JSON.parse(v.client_info) as ClientInfo;
      } catch {
        clientInfo = null;
      }
    }
    visitorMetaMap.set(v.id, {
      authenticated: Boolean(v.authenticated),
      clientInfo,
      firstSeen: Number(v.first_seen),
      lastSeen: Number(v.last_seen),
    });
  }

  const blockSet = new Set(blocksRes.results.map((b) => `${b.type}:${b.value}`));
  const qLower = params.q.trim().toLowerCase();
  const ispFilter = params.isp.trim();
  const deviceFilter = params.device.trim();

  const matchedItems: CloudflareAccessLogItem[] = [];
  const uniqueIps = new Set<string>();
  const uniqueVisitors = new Set<string>();
  let chinaRequests = 0;
  let overseasRequests = 0;
  let errorRequests = 0;
  let mobileRequests = 0;
  let desktopRequests = 0;

  type VisitorAgg = {
    visitorId: string;
    ip: string;
    ips: Set<string>;
    firstSeenMs: number;
    lastSeenMs: number;
    requests: number;
    denied: number;
    authenticated: boolean;
    blocked: boolean;
    device: SecurityEvent['device'];
    deviceModel: string | null;
    proxySuspected: boolean;
    networkRoute: string;
    geo: RequestGeoInfo | null;
    clientInfo: ClientInfo | null;
    rtts: number[];
    pathCounts: Map<string, number>;
    rawSteps: Array<{ atMs: number; step: CloudflareAccessTrailStep }>;
  };
  const visitorAggMap = new Map<string, VisitorAgg>();

  for (const { atMs, ev } of parsedRows) {
    const meta = visitorMetaMap.get(ev.visitorId);
    const geo = mergePreciseGeo(
      ev.address,
      ev.geo ?? null,
      preciseGeoMap.get((ev.address || '').trim().toLowerCase()),
    );
    const displayPath =
      ev.kind === 'visit' && (ev.pagePath || meta?.clientInfo?.chapter)
        ? ev.pagePath || meta?.clientInfo?.chapter || ev.path
        : ev.path;
    const deviceModel = parseDeviceModel(ev.device.userAgent);
    const proxySuspected = detectProxySuspected(geo, meta?.clientInfo ?? null, ev.device);
    const networkRoute = buildNetworkRoute(ev.address, geo);

    // Scope filter
    if (params.scope === 'cn' && !geo?.isMainlandChina) continue;
    if (params.scope === 'overseas' && (!geo?.country || geo.isMainlandChina)) continue;
    if (params.scope === 'errors' && ev.status < 400) continue;

    // ISP filter
    if (ispFilter && ispFilter !== 'all') {
      if ((geo?.ispGroup ?? 'local') !== ispFilter) continue;
    }

    // Device filter
    if (deviceFilter && deviceFilter !== 'all') {
      if (ev.device.type !== deviceFilter) continue;
    }

    // Free-text query filter (runs AFTER high-precision geo merge so province/city/district searches hit!)
    if (qLower) {
      const hay = [
        ev.address,
        ev.visitorId,
        ev.path,
        displayPath,
        ev.method,
        String(ev.status),
        ev.device.browser,
        ev.device.os,
        deviceModel || '',
        ev.device.userAgent,
        ev.referrer,
        geo?.country || '',
        geo?.region || '',
        geo?.city || '',
        geo?.district || '',
        geo?.edgeRegion || '',
        geo?.edgeCity || '',
        geo?.colo || '',
        geo?.asOrganization || '',
        geo?.ispDetail || '',
        geo?.asn ? `AS${geo.asn}` : '',
        geo?.ispGroup ? ISP_GROUP_LABELS[geo.ispGroup] : '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(qLower)) continue;
    }

    const item: CloudflareAccessLogItem = {
      id: ev.id,
      at: ev.at,
      visitorId: ev.visitorId,
      ip: ev.address,
      authenticated: Boolean(meta?.authenticated || ev.sessionId),
      method: ev.method,
      path: ev.path,
      displayPath,
      status: ev.status,
      kind: ev.kind,
      referrer: ev.referrer,
      reasons: ev.reasons,
      device: ev.device,
      deviceModel,
      proxySuspected,
      networkRoute,
      geo,
      clientInfo: meta?.clientInfo ?? null,
    };

    matchedItems.push(item);
    if (item.ip) uniqueIps.add(item.ip);
    uniqueVisitors.add(item.visitorId);
    if (geo?.isMainlandChina) chinaRequests += 1;
    else if (geo?.country) overseasRequests += 1;
    if (item.status >= 400) errorRequests += 1;
    if (item.device.type === 'mobile' || item.device.type === 'tablet') mobileRequests += 1;
    else if (item.device.type === 'desktop') desktopRequests += 1;

    const trailStep: CloudflareAccessTrailStep = {
      at: ev.at,
      path: displayPath,
      label: formatTrailLabel(displayPath, ev.method, ev.kind),
      method: ev.method,
      status: ev.status,
      kind: ev.kind,
    };

    const existing = visitorAggMap.get(ev.visitorId);
    if (!existing) {
      const pathCounts = new Map<string, number>();
      pathCounts.set(displayPath, 1);
      visitorAggMap.set(ev.visitorId, {
        visitorId: ev.visitorId,
        ip: ev.address,
        ips: new Set(ev.address ? [ev.address] : []),
        firstSeenMs: atMs,
        lastSeenMs: atMs,
        requests: 1,
        denied: ev.status >= 400 ? 1 : 0,
        authenticated: item.authenticated,
        blocked:
          blockSet.has(`visitor:${ev.visitorId}`) || blockSet.has(`ip:${ev.address}`),
        device: ev.device,
        deviceModel,
        proxySuspected,
        networkRoute,
        geo,
        clientInfo: item.clientInfo,
        rtts: geo?.clientTcpRttMs !== null && geo?.clientTcpRttMs !== undefined ? [geo.clientTcpRttMs] : [],
        pathCounts,
        rawSteps: [{ atMs, step: trailStep }],
      });
    } else {
      existing.requests += 1;
      if (ev.status >= 400) existing.denied += 1;
      if (ev.address) existing.ips.add(ev.address);
      if (atMs < existing.firstSeenMs) existing.firstSeenMs = atMs;
      if (atMs > existing.lastSeenMs) existing.lastSeenMs = atMs;
      if (!existing.geo && geo) existing.geo = geo;
      if (!existing.deviceModel && deviceModel) existing.deviceModel = deviceModel;
      if (proxySuspected) existing.proxySuspected = true;
      if (geo?.clientTcpRttMs !== null && geo?.clientTcpRttMs !== undefined) {
        existing.rtts.push(geo.clientTcpRttMs);
      }
      existing.pathCounts.set(displayPath, (existing.pathCounts.get(displayPath) ?? 0) + 1);
      if (existing.rawSteps.length < 80) {
        existing.rawSteps.push({ atMs, step: trailStep });
      }
    }
  }

  const visitors: CloudflareAccessVisitorItem[] = [...visitorAggMap.values()]
    .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
    .slice(0, 120)
    .map((v) => {
      // Chronological route trail (oldest -> newest), collapsing immediate duplicates
      const ordered = v.rawSteps.slice().sort((a, b) => a.atMs - b.atMs);
      const compactTrail: CloudflareAccessTrailStep[] = [];
      for (const entry of ordered) {
        const prev = compactTrail[compactTrail.length - 1];
        if (
          prev &&
          prev.path === entry.step.path &&
          prev.method === entry.step.method &&
          prev.status === entry.step.status
        ) {
          prev.at = entry.step.at;
          continue;
        }
        compactTrail.push({ ...entry.step });
      }
      return {
        visitorId: v.visitorId,
        ip: v.ip,
        ips: [...v.ips],
        firstSeen: new Date(v.firstSeenMs).toISOString(),
        lastSeen: new Date(v.lastSeenMs).toISOString(),
        requests: v.requests,
        denied: v.denied,
        authenticated: v.authenticated,
        blocked: v.blocked,
        device: v.device,
        deviceModel: v.deviceModel,
        proxySuspected: v.proxySuspected,
        networkRoute: v.networkRoute,
        geo: v.geo,
        clientInfo: v.clientInfo,
        avgRttMs: avg(v.rtts),
        topPaths: [...v.pathCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([p]) => p),
        routeTrail: compactTrail.slice(-16),
      };
    });

  const pagedItems = matchedItems.slice(params.offset, params.offset + params.limit);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    range: params.range,
    scope: params.scope,
    total: matchedItems.length,
    limit: params.limit,
    offset: params.offset,
    summary: {
      totalRequests: matchedItems.length,
      uniqueIps: uniqueIps.size,
      uniqueVisitors: uniqueVisitors.size,
      chinaRequests,
      overseasRequests,
      errorRequests,
      mobileRequests,
      desktopRequests,
    },
    items: pagedItems,
    visitors,
  };
}
