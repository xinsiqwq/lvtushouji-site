import { ApiError } from '../../shared/errors';
import type {
  SiteSecurityLimits,
  VpsAgentConfig,
  VpsAgentReport,
  VpsAgentView,
  VpsAlert,
  VpsBanEntry,
  VpsCommandName,
  VpsHistoryPoint,
  VpsTopEntry,
} from '../../shared/vps-types';
import { parseCidr, parseIp } from './ip-cidr';

export const VPS_SETTING_CONFIG = 'vps:config';
export const VPS_SETTING_LATEST = 'vps:latest';
export const VPS_SETTING_HISTORY = 'vps:history';
export const VPS_SETTING_COMMANDS = 'vps:commands';
export const SITE_LIMITS_SETTING = 'limits';

export const VPS_HISTORY_MAX_POINTS = 288;
export const VPS_COMMANDS_MAX = 30;
export const VPS_AGENT_MAX_SKEW_MS = 5 * 60_000;

export const VPS_COMMAND_NAMES: readonly VpsCommandName[] = [
  'restart_xray',
  'restart_nginx',
  'reload_nginx',
  'purge_cache',
  'renew_cert',
  'unban',
  'flush_bans',
];

export const DEFAULT_SITE_LIMITS: SiteSecurityLimits = {
  mutationsPerMinute: 0,
  blockedUserAgents: [],
  blockedCountries: [],
  adminAllowedCidrs: [],
  updatedAt: null,
};

export const DEFAULT_VPS_CONFIG: VpsAgentConfig = {
  controlEnabled: false,
  syncIntervalSec: 180,
  nodeName: 'us-9929-edge',
  agentBindIp: '',
  vpsMonthlyQuotaGb: 1024,
  edge: {
    apiRatePerSec: 20,
    apiBurst: 40,
    downloadConnPerIp: 8,
    downloadRateKBps: 0,
    dropUnknownHosts: true,
    blockScannerPaths: true,
    extraBlockedPaths: [],
    syncSiteBlocklist: true,
    extraBlockedIps: [],
  },
  autoBan: {
    enabled: false,
    windowSec: 60,
    threshold: 40,
    banMinutes: 60,
    sshEnabled: false,
    sshThreshold: 6,
    ignoreCidrs: [],
  },
  proxy: {
    enabled: true,
    blockTorrent: true,
    maxConnPerIp: 0,
    allowedCidrs: [],
    monthlyCapGb: 0,
    dailyCapGb: 0,
    autoSuspendAtCap: true,
  },
  updatedAt: null,
};

/* ------------------------------------------------------------------ */
/* Strict validators (admin input)                                     */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function intIn(raw: unknown, label: string, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new ApiError(`${label}需为 ${min}～${max} 的整数`);
  }
  return raw;
}

function numIn(raw: unknown, label: string, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new ApiError(`${label}需为 ${min}～${max} 的数字`);
  }
  return Math.round(raw * 100) / 100;
}

function boolOf(raw: unknown, label: string): boolean {
  if (typeof raw !== 'boolean') throw new ApiError(`${label}必须为布尔值`);
  return raw;
}

const TOKEN_RE = /^[A-Za-z0-9 ._/:-]{2,60}$/;

function tokenList(raw: unknown, label: string, maxItems: number): string[] {
  if (!Array.isArray(raw)) throw new ApiError(`${label}必须为列表`);
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new ApiError(`${label}条目必须为文本`);
    const value = item.trim();
    if (!value) continue;
    if (!TOKEN_RE.test(value)) {
      throw new ApiError(`${label}仅支持字母、数字、空格与 . _ - / : （2～60 字）：${value.slice(0, 30)}`);
    }
    if (!out.some((x) => x.toLowerCase() === value.toLowerCase())) out.push(value);
  }
  if (out.length > maxItems) throw new ApiError(`${label}最多 ${maxItems} 项`);
  return out;
}

function cidrList(raw: unknown, label: string, maxItems: number, ipv4Only: boolean): string[] {
  if (!Array.isArray(raw)) throw new ApiError(`${label}必须为列表`);
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new ApiError(`${label}条目必须为文本`);
    const value = item.trim();
    if (!value) continue;
    const parsed = parseCidr(value);
    if (!parsed) throw new ApiError(`${label}含无效的 IP / CIDR：${value.slice(0, 50)}`);
    if (ipv4Only && parsed.version !== 4) throw new ApiError(`${label}仅支持 IPv4：${value.slice(0, 50)}`);
    if (!out.includes(value)) out.push(value);
  }
  if (out.length > maxItems) throw new ApiError(`${label}最多 ${maxItems} 项`);
  return out;
}

function pick<T>(input: Record<string, unknown>, key: string, fallback: T, parse: (raw: unknown) => T): T {
  return input[key] === undefined ? fallback : parse(input[key]);
}

export function sanitizeSiteLimits(raw: unknown, current: SiteSecurityLimits): SiteSecurityLimits {
  if (!isRecord(raw)) throw new ApiError('请求内容必须是对象');
  const mutationsPerMinute = pick(raw, 'mutationsPerMinute', current.mutationsPerMinute, (v) => {
    const n = intIn(v, '每分钟写入请求上限', 0, 600);
    if (n !== 0 && n < 5) throw new ApiError('每分钟写入请求上限需为 0（关闭）或 5～600');
    return n;
  });
  const blockedUserAgents = pick(raw, 'blockedUserAgents', current.blockedUserAgents, (v) =>
    tokenList(v, '屏蔽 User-Agent', 30),
  );
  const blockedCountries = pick(raw, 'blockedCountries', current.blockedCountries, (v) => {
    if (!Array.isArray(v)) throw new ApiError('屏蔽国家/地区必须为列表');
    const out: string[] = [];
    for (const item of v) {
      if (typeof item !== 'string' || !/^[A-Za-z]{2}$/.test(item.trim())) {
        throw new ApiError('国家/地区需为两位 ISO 代码，例如 RU、US');
      }
      const code = item.trim().toUpperCase();
      if (!out.includes(code)) out.push(code);
    }
    if (out.length > 60) throw new ApiError('屏蔽国家/地区最多 60 项');
    return out;
  });
  const adminAllowedCidrs = pick(raw, 'adminAllowedCidrs', current.adminAllowedCidrs, (v) =>
    cidrList(v, '管理后台 IP 白名单', 20, false),
  );
  return {
    mutationsPerMinute,
    blockedUserAgents,
    blockedCountries,
    adminAllowedCidrs,
    updatedAt: new Date().toISOString(),
  };
}

export function sanitizeVpsConfig(raw: unknown, current: VpsAgentConfig): VpsAgentConfig {
  if (!isRecord(raw)) throw new ApiError('请求内容必须是对象');
  const edgeIn = raw.edge === undefined ? {} : raw.edge;
  const banIn = raw.autoBan === undefined ? {} : raw.autoBan;
  const proxyIn = raw.proxy === undefined ? {} : raw.proxy;
  if (!isRecord(edgeIn) || !isRecord(banIn) || !isRecord(proxyIn)) {
    throw new ApiError('配置分组必须是对象');
  }
  const e = current.edge;
  const b = current.autoBan;
  const p = current.proxy;

  const nodeName = pick(raw, 'nodeName', current.nodeName, (v) => {
    if (typeof v !== 'string') throw new ApiError('节点名称必须为文本');
    const t = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!t || t.length > 40) throw new ApiError('节点名称需为 1～40 个字符');
    return t;
  });
  const agentBindIp = pick(raw, 'agentBindIp', current.agentBindIp, (v) => {
    if (typeof v !== 'string') throw new ApiError('Agent 绑定 IP 必须为文本');
    const t = v.trim();
    if (t && !parseIp(t)) throw new ApiError('Agent 绑定 IP 格式无效');
    return t;
  });

  return {
    controlEnabled: pick(raw, 'controlEnabled', current.controlEnabled, (v) => boolOf(v, '远程控制开关')),
    syncIntervalSec: pick(raw, 'syncIntervalSec', current.syncIntervalSec, (v) => intIn(v, '同步间隔（秒）', 60, 600)),
    nodeName,
    agentBindIp,
    vpsMonthlyQuotaGb: pick(raw, 'vpsMonthlyQuotaGb', current.vpsMonthlyQuotaGb, (v) =>
      numIn(v, 'VPS 月流量额度（GB）', 1, 100_000),
    ),
    edge: {
      apiRatePerSec: pick(edgeIn, 'apiRatePerSec', e.apiRatePerSec, (v) => intIn(v, '单 IP 每秒请求数', 1, 200)),
      apiBurst: pick(edgeIn, 'apiBurst', e.apiBurst, (v) => intIn(v, '突发请求缓冲', 0, 500)),
      downloadConnPerIp: pick(edgeIn, 'downloadConnPerIp', e.downloadConnPerIp, (v) =>
        intIn(v, '单 IP 下载并发', 1, 64),
      ),
      downloadRateKBps: pick(edgeIn, 'downloadRateKBps', e.downloadRateKBps, (v) => {
        const n = intIn(v, '单连接下载限速（KB/s）', 0, 1_048_576);
        if (n !== 0 && n < 64) throw new ApiError('单连接下载限速需为 0（不限）或不小于 64 KB/s');
        return n;
      }),
      dropUnknownHosts: true,
      blockScannerPaths: pick(edgeIn, 'blockScannerPaths', e.blockScannerPaths, (v) => boolOf(v, '拦截漏洞扫描路径')),
      extraBlockedPaths: pick(edgeIn, 'extraBlockedPaths', e.extraBlockedPaths, (v) =>
        tokenList(v, '自定义拦截路径', 30),
      ),
      syncSiteBlocklist: pick(edgeIn, 'syncSiteBlocklist', e.syncSiteBlocklist, (v) => boolOf(v, '同步站点封禁')),
      extraBlockedIps: pick(edgeIn, 'extraBlockedIps', e.extraBlockedIps, (v) => cidrList(v, '边缘封禁 IP', 200, true)),
    },
    autoBan: {
      enabled: pick(banIn, 'enabled', b.enabled, (v) => boolOf(v, '自动封禁开关')),
      windowSec: pick(banIn, 'windowSec', b.windowSec, (v) => intIn(v, '统计窗口（秒）', 30, 3600)),
      threshold: pick(banIn, 'threshold', b.threshold, (v) => intIn(v, '异常请求阈值', 5, 1000)),
      banMinutes: pick(banIn, 'banMinutes', b.banMinutes, (v) => intIn(v, '封禁时长（分钟）', 1, 10_080)),
      sshEnabled: pick(banIn, 'sshEnabled', b.sshEnabled, (v) => boolOf(v, 'SSH 爆破封禁开关')),
      sshThreshold: pick(banIn, 'sshThreshold', b.sshThreshold, (v) => intIn(v, 'SSH 失败次数阈值', 3, 50)),
      ignoreCidrs: pick(banIn, 'ignoreCidrs', b.ignoreCidrs, (v) => cidrList(v, '自动封禁豁免 IP', 50, true)),
    },
    proxy: {
      enabled: pick(proxyIn, 'enabled', p.enabled, (v) => boolOf(v, '代理服务开关')),
      blockTorrent: pick(proxyIn, 'blockTorrent', p.blockTorrent, (v) => boolOf(v, '禁止 BT 流量')),
      maxConnPerIp: pick(proxyIn, 'maxConnPerIp', p.maxConnPerIp, (v) => intIn(v, '代理单 IP 并发连接', 0, 500)),
      allowedCidrs: pick(proxyIn, 'allowedCidrs', p.allowedCidrs, (v) => cidrList(v, '代理来源白名单', 50, true)),
      monthlyCapGb: pick(proxyIn, 'monthlyCapGb', p.monthlyCapGb, (v) => numIn(v, '代理月流量上限（GB）', 0, 100_000)),
      dailyCapGb: pick(proxyIn, 'dailyCapGb', p.dailyCapGb, (v) => numIn(v, '代理日流量上限（GB）', 0, 100_000)),
      autoSuspendAtCap: pick(proxyIn, 'autoSuspendAtCap', p.autoSuspendAtCap, (v) => boolOf(v, '超额自动停用代理')),
    },
    updatedAt: new Date().toISOString(),
  };
}

/** Lenient parse of stored JSON — falls back to defaults on corruption. */
export function parseStoredVpsConfig(raw: string | null | undefined): VpsAgentConfig {
  if (!raw) return structuredClone(DEFAULT_VPS_CONFIG);
  try {
    const parsed = JSON.parse(raw) as unknown;
    const merged = sanitizeVpsConfig(parsed, DEFAULT_VPS_CONFIG);
    const updatedAt = isRecord(parsed) && typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;
    return { ...merged, updatedAt };
  } catch {
    return structuredClone(DEFAULT_VPS_CONFIG);
  }
}

export function parseStoredSiteLimits(raw: string | null | undefined): SiteSecurityLimits {
  if (!raw) return { ...DEFAULT_SITE_LIMITS };
  try {
    const parsed = JSON.parse(raw) as unknown;
    const merged = sanitizeSiteLimits(parsed, DEFAULT_SITE_LIMITS);
    const updatedAt = isRecord(parsed) && typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;
    return { ...merged, updatedAt };
  } catch {
    return { ...DEFAULT_SITE_LIMITS };
  }
}

export function parseVpsCommand(raw: unknown): { command: VpsCommandName; arg?: string } {
  if (!isRecord(raw)) throw new ApiError('请求内容必须是对象');
  const command = raw.command;
  if (typeof command !== 'string' || !(VPS_COMMAND_NAMES as readonly string[]).includes(command)) {
    throw new ApiError('不支持的运维指令');
  }
  if (command === 'unban') {
    const arg = typeof raw.arg === 'string' ? raw.arg.trim() : '';
    if (!parseIp(arg)) throw new ApiError('解除封禁需要有效的 IP 地址');
    return { command, arg };
  }
  return { command: command as VpsCommandName };
}

/* ------------------------------------------------------------------ */
/* Agent view + auth                                                   */
/* ------------------------------------------------------------------ */

const toHex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function buildAgentView(
  config: VpsAgentConfig,
  siteLimits: SiteSecurityLimits,
  siteBlockedIps: readonly string[],
): Promise<VpsAgentView> {
  const sync = config.edge.syncSiteBlocklist;
  const blockedIps = sync
    ? [...new Set(siteBlockedIps)].filter((ip) => parseCidr(ip)?.version === 4).slice(0, 500)
    : [];
  const blockedUserAgents = sync ? siteLimits.blockedUserAgents : [];
  const body = {
    controlEnabled: config.controlEnabled,
    syncIntervalSec: config.syncIntervalSec,
    edge: config.edge,
    autoBan: config.autoBan,
    proxy: config.proxy,
    blockedIps,
    blockedUserAgents,
  };
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));
  return { configHash: toHex(digest).slice(0, 16), ...body };
}

export function isFreshAgentTimestamp(ts: unknown, now: number): boolean {
  return typeof ts === 'number' && Number.isFinite(ts) && Math.abs(now - ts) <= VPS_AGENT_MAX_SKEW_MS;
}

/* ------------------------------------------------------------------ */
/* Report sanitising                                                   */
/* ------------------------------------------------------------------ */

function n(raw: unknown, min: number, max: number, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw * 100) / 100));
}

function s(raw: unknown, max: number): string {
  return typeof raw === 'string'
    ? raw
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, max)
    : '';
}

function b(raw: unknown): boolean {
  return raw === true;
}

function topList(raw: unknown, keyMax: number): VpsTopEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: VpsTopEntry[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!isRecord(item)) continue;
    const key = s(item.key, keyMax);
    if (!key) continue;
    const entry: VpsTopEntry = { key, count: n(item.count, 0, 1e9) };
    if (item.bad !== undefined) entry.bad = n(item.bad, 0, 1e9);
    out.push(entry);
  }
  return out;
}

export function sanitizeAgentReport(raw: unknown, now: number): VpsAgentReport {
  if (!isRecord(raw)) throw new ApiError('无效的 Agent 上报');
  const host = isRecord(raw.host) ? raw.host : {};
  const traffic = isRecord(raw.traffic) ? raw.traffic : null;
  const nginx = isRecord(raw.nginx) ? raw.nginx : {};
  const win = isRecord(nginx.window) ? nginx.window : {};
  const proxy = isRecord(raw.proxy) ? raw.proxy : {};
  const fw = isRecord(raw.firewall) ? raw.firewall : {};
  const applied = isRecord(raw.applied) ? raw.applied : {};

  const bans: VpsBanEntry[] = [];
  if (Array.isArray(fw.bans)) {
    for (const item of fw.bans.slice(0, 100)) {
      if (!isRecord(item)) continue;
      const ip = s(item.ip, 45);
      if (!parseIp(ip)) continue;
      const source = item.source === 'ssh' || item.source === 'manual' ? item.source : 'auto';
      const untilMs = Date.parse(s(item.until, 40));
      bans.push({
        ip,
        reason: s(item.reason, 80),
        source,
        until: Number.isFinite(untilMs) ? new Date(untilMs).toISOString() : new Date(now).toISOString(),
      });
    }
  }

  const results: VpsAgentReport['commandResults'] = [];
  if (Array.isArray(raw.commandResults)) {
    for (const item of raw.commandResults.slice(0, 20)) {
      if (!isRecord(item)) continue;
      const id = s(item.id, 64);
      if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) continue;
      results.push({ id, ok: b(item.ok), message: s(item.message, 200) });
    }
  }

  return {
    agentVersion: s(raw.agentVersion, 24) || 'unknown',
    nodeTime: new Date(now).toISOString(),
    host: {
      hostname: s(host.hostname, 64),
      uptimeSec: n(host.uptimeSec, 0, 1e9),
      load1: n(host.load1, 0, 1e4),
      load5: n(host.load5, 0, 1e4),
      load15: n(host.load15, 0, 1e4),
      cpuPct: n(host.cpuPct, 0, 100),
      memTotalMb: n(host.memTotalMb, 0, 1e7),
      memUsedMb: n(host.memUsedMb, 0, 1e7),
      swapUsedMb: n(host.swapUsedMb, 0, 1e7),
      diskTotalGb: n(host.diskTotalGb, 0, 1e6),
      diskUsedGb: n(host.diskUsedGb, 0, 1e6),
      netRxBps: n(host.netRxBps, 0, 1e12),
      netTxBps: n(host.netTxBps, 0, 1e12),
    },
    traffic: traffic
      ? {
          monthRxGb: n(traffic.monthRxGb, 0, 1e7),
          monthTxGb: n(traffic.monthTxGb, 0, 1e7),
          monthTotalGb: n(traffic.monthTotalGb, 0, 1e7),
          todayTotalGb: n(traffic.todayTotalGb, 0, 1e7),
        }
      : null,
    nginx: {
      active: b(nginx.active),
      activeConns: n(nginx.activeConns, 0, 1e7),
      certDaysLeft:
        nginx.certDaysLeft === null || nginx.certDaysLeft === undefined ? null : n(nginx.certDaysLeft, -3650, 3650),
      window: {
        seconds: n(win.seconds, 0, 86_400),
        requests: n(win.requests, 0, 1e9),
        s2xx: n(win.s2xx, 0, 1e9),
        s3xx: n(win.s3xx, 0, 1e9),
        s4xx: n(win.s4xx, 0, 1e9),
        s5xx: n(win.s5xx, 0, 1e9),
        blocked: n(win.blocked, 0, 1e9),
        limited: n(win.limited, 0, 1e9),
        cacheHit: n(win.cacheHit, 0, 1e9),
        cacheMiss: n(win.cacheMiss, 0, 1e9),
        bytesOut: n(win.bytesOut, 0, 1e15),
        topIps: topList(win.topIps, 45),
        topPaths: topList(win.topPaths, 120),
      },
    },
    proxy: {
      installed: b(proxy.installed),
      active: b(proxy.active),
      port: n(proxy.port, 1, 65535, 8443),
      established: n(proxy.established, 0, 1e6),
      uniqueIps: n(proxy.uniqueIps, 0, 1e6),
      monthUpGb: n(proxy.monthUpGb, 0, 1e7),
      monthDownGb: n(proxy.monthDownGb, 0, 1e7),
      todayGb: n(proxy.todayGb, 0, 1e7),
      suspendedByCap: b(proxy.suspendedByCap),
      blockTorrent: b(proxy.blockTorrent),
    },
    firewall: {
      ufwActive: b(fw.ufwActive),
      guardRules: n(fw.guardRules, 0, 1e5),
      bans,
      sshFailures: n(fw.sshFailures, 0, 1e7),
      sshTopIps: topList(fw.sshTopIps, 45),
    },
    applied: {
      configHash: s(applied.configHash, 32),
      appliedAt: s(applied.appliedAt, 40),
      controlEnabled: b(applied.controlEnabled),
      localControlAllowed: b(applied.localControlAllowed),
      errors: Array.isArray(applied.errors)
        ? applied.errors
            .slice(0, 6)
            .map((e) => s(e, 160))
            .filter(Boolean)
        : [],
    },
    commandResults: results,
  };
}

/* ------------------------------------------------------------------ */
/* History + alerts                                                    */
/* ------------------------------------------------------------------ */

export function buildHistoryPoint(report: VpsAgentReport, now: number): VpsHistoryPoint {
  const w = report.nginx.window;
  const seconds = Math.max(1, w.seconds);
  const cacheTotal = w.cacheHit + w.cacheMiss;
  return {
    t: now,
    cpu: report.host.cpuPct,
    mem: report.host.memTotalMb > 0 ? Math.round((report.host.memUsedMb / report.host.memTotalMb) * 1000) / 10 : 0,
    rx: report.host.netRxBps,
    tx: report.host.netTxBps,
    rps: Math.round((w.requests / seconds) * 100) / 100,
    hit: cacheTotal > 0 ? Math.round((w.cacheHit / cacheTotal) * 1000) / 10 : 0,
    e4: w.s4xx,
    e5: w.s5xx,
    conn: report.nginx.activeConns,
    pconn: report.proxy.established,
  };
}

export function appendHistory(
  history: readonly VpsHistoryPoint[],
  point: VpsHistoryPoint,
  _intervalSec: number,
): VpsHistoryPoint[] {
  // Anchor to wall-clock buckets so jitter and interval changes do not skew the chart.
  const bucket = Math.floor(point.t / 300_000) * 300_000;
  const next = history.filter((p) => p.t > bucket - 86_400_000 && p.t <= point.t);
  const last = next[next.length - 1];
  const sample = { ...point, t: bucket, samples: 1, peakCpu: point.cpu, peakMem: point.mem };
  if (last && last.t >= bucket) {
    const count = last.samples ?? 1;
    sample.samples = count + 1;
    sample.peakCpu = Math.max(last.peakCpu ?? last.cpu, point.cpu);
    sample.peakMem = Math.max(last.peakMem ?? last.mem, point.mem);
    for (const key of ['cpu', 'mem', 'rx', 'tx', 'rps', 'hit', 'conn', 'pconn'] as const) {
      sample[key] = (last[key] * count + point[key]) / sample.samples;
    }
    sample.e4 += last.e4;
    sample.e5 += last.e5;
    next.pop();
  }
  next.push(sample);
  return next.slice(-VPS_HISTORY_MAX_POINTS);
}

export function parseStoredHistory(raw: string | null | undefined): VpsHistoryPoint[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is VpsHistoryPoint => isRecord(p) && typeof p.t === 'number' && typeof p.cpu === 'number',
    );
  } catch {
    return [];
  }
}

export function computeVpsAlerts(input: {
  report: VpsAgentReport | null;
  receivedAtMs: number | null;
  config: VpsAgentConfig;
  tokenConfigured: boolean;
  now: number;
}): VpsAlert[] {
  const { report, receivedAtMs, config, tokenConfigured, now } = input;
  const alerts: VpsAlert[] = [];
  if (!tokenConfigured) {
    alerts.push({
      id: 'no-token',
      level: 'info',
      title: '尚未配置 Agent 密钥',
      detail: '生产 Worker 缺少 VPS_AGENT_TOKEN，边缘节点无法上报。',
    });
  }
  if (!report || receivedAtMs === null) {
    alerts.push({
      id: 'no-report',
      level: 'info',
      title: '尚未收到边缘节点心跳',
      detail: '在 VPS 上安装并启动 lvt-agent 后，这里会显示实时状态。',
    });
    return alerts;
  }
  const staleLimit = Math.max(config.syncIntervalSec * 3, 180) * 1000;
  if (now - receivedAtMs > staleLimit) {
    alerts.push({
      id: 'offline',
      level: 'critical',
      title: '边缘节点已离线',
      detail: `超过 ${Math.round((now - receivedAtMs) / 60_000)} 分钟没有收到心跳，请检查 VPS 与 lvt-agent 服务。`,
    });
  }
  const h = report.host;
  const diskPct = h.diskTotalGb > 0 ? (h.diskUsedGb / h.diskTotalGb) * 100 : 0;
  if (diskPct >= 90) {
    alerts.push({
      id: 'disk',
      level: 'critical',
      title: '磁盘即将写满',
      detail: `已使用 ${diskPct.toFixed(0)}%，请清理缓存或日志。`,
    });
  } else if (diskPct >= 80) {
    alerts.push({ id: 'disk', level: 'warn', title: '磁盘占用偏高', detail: `已使用 ${diskPct.toFixed(0)}%。` });
  }
  const memPct = h.memTotalMb > 0 ? (h.memUsedMb / h.memTotalMb) * 100 : 0;
  if (memPct >= 92) {
    alerts.push({
      id: 'mem',
      level: 'warn',
      title: '内存紧张',
      detail: `可用内存不足，已使用 ${memPct.toFixed(0)}%。`,
    });
  }
  if (h.cpuPct >= 90) {
    alerts.push({ id: 'cpu', level: 'warn', title: 'CPU 负载偏高', detail: `当前 ${h.cpuPct.toFixed(0)}%。` });
  }
  if (report.traffic && config.vpsMonthlyQuotaGb > 0) {
    const pct = (report.traffic.monthTotalGb / config.vpsMonthlyQuotaGb) * 100;
    if (pct >= 95) {
      alerts.push({
        id: 'quota',
        level: 'critical',
        title: 'VPS 月流量即将耗尽',
        detail: `已用 ${pct.toFixed(1)}%（${report.traffic.monthTotalGb} GB）。`,
      });
    } else if (pct >= 80) {
      alerts.push({
        id: 'quota',
        level: 'warn',
        title: 'VPS 月流量已超过 80%',
        detail: `已用 ${pct.toFixed(1)}%（${report.traffic.monthTotalGb} GB）。`,
      });
    }
  }
  if (!report.nginx.active) {
    alerts.push({ id: 'nginx-down', level: 'critical', title: 'Nginx 未运行', detail: '网站加速入口不可用。' });
  }
  const days = report.nginx.certDaysLeft;
  if (days !== null) {
    if (days <= 7)
      alerts.push({ id: 'cert', level: 'critical', title: 'HTTPS 证书即将过期', detail: `剩余 ${days} 天。` });
    else if (days <= 14)
      alerts.push({
        id: 'cert',
        level: 'warn',
        title: 'HTTPS 证书临近过期',
        detail: `剩余 ${days} 天，请确认自动续期。`,
      });
  }
  const w = report.nginx.window;
  if (w.requests >= 20 && w.s5xx / w.requests >= 0.2) {
    alerts.push({
      id: 'errors',
      level: 'warn',
      title: '5xx 错误率偏高',
      detail: `最近窗口 ${w.s5xx}/${w.requests} 个请求返回 5xx。`,
    });
  }
  const p = report.proxy;
  if (p.installed && config.proxy.enabled && !p.active && !p.suspendedByCap) {
    alerts.push({
      id: 'proxy-down',
      level: 'critical',
      title: '代理服务未运行',
      detail: '期望开启，但 xray 当前不在运行。',
    });
  }
  if (p.suspendedByCap) {
    alerts.push({
      id: 'proxy-cap',
      level: 'warn',
      title: '代理已因流量上限自动停用',
      detail: '提高上限或次月/次日将自动恢复。',
    });
  } else if (config.proxy.monthlyCapGb > 0) {
    const used = p.monthUpGb + p.monthDownGb;
    if (used >= config.proxy.monthlyCapGb * 0.9) {
      alerts.push({
        id: 'proxy-cap-near',
        level: 'warn',
        title: '代理月流量接近上限',
        detail: `已用 ${used.toFixed(1)} / ${config.proxy.monthlyCapGb} GB。`,
      });
    }
  }
  if (!report.firewall.ufwActive) {
    alerts.push({ id: 'ufw', level: 'warn', title: '防火墙 UFW 未启用', detail: '建议立即启用。' });
  }
  if (report.firewall.sshFailures >= 30) {
    alerts.push({
      id: 'ssh',
      level: 'warn',
      title: 'SSH 暴力破解尝试频繁',
      detail: `最近 15 分钟出现 ${report.firewall.sshFailures} 次登录失败。`,
    });
  }
  if (report.applied.errors.length > 0) {
    alerts.push({ id: 'apply', level: 'warn', title: '边缘配置应用出现错误', detail: report.applied.errors[0]! });
  }
  return alerts;
}
