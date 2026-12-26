/**
 * Shared contracts for the VPS edge node ("agent") monitoring + control plane and
 * the site-wide custom security limits editable from /admin.
 */

export type SiteSecurityLimits = {
  /** Max write requests (POST/PUT/PATCH/DELETE) per visitor per minute. 0 disables. */
  mutationsPerMinute: number;
  /** Case-insensitive user-agent substrings that are refused (also pushed to the edge node). */
  blockedUserAgents: string[];
  /** ISO-3166 alpha-2 country codes refused on direct (non-mirror) traffic. */
  blockedCountries: string[];
  /** When non-empty, admin APIs only answer to these IPs / CIDRs. */
  adminAllowedCidrs: string[];
  updatedAt: string | null;
};

export type VpsEdgeConfig = {
  /** Sustained requests per second allowed per client IP on the website vhost. */
  apiRatePerSec: number;
  apiBurst: number;
  /** Parallel download connections per client IP. */
  downloadConnPerIp: number;
  /** Per-connection download speed cap in KB/s (0 = unlimited). */
  downloadRateKBps: number;
  /** Drop (444) requests whose Host header is not one of this node's domains. */
  dropUnknownHosts: boolean;
  /** Drop requests that look like vulnerability scanners (.env, wp-login, *.php ...). */
  blockScannerPaths: boolean;
  extraBlockedPaths: string[];
  /** Push site blocked IPs + blocked user-agents down to the firewall / nginx. */
  syncSiteBlocklist: boolean;
  /** Edge-only manual IP / CIDR block list (IPv4). */
  extraBlockedIps: string[];
};

export type VpsAutoBanConfig = {
  enabled: boolean;
  windowSec: number;
  /** Confirmed abusive requests from one IP inside the window that trigger a ban. */
  threshold: number;
  banMinutes: number;
  sshEnabled: boolean;
  sshThreshold: number;
  ignoreCidrs: string[];
};

export type VpsProxyConfig = {
  /** Desired state of the proxy service (xray). */
  enabled: boolean;
  blockTorrent: boolean;
  /** Concurrent connections per client IP on the proxy port (0 = unlimited). */
  maxConnPerIp: number;
  /** If non-empty only these IPv4 / CIDR may connect to the proxy port. */
  allowedCidrs: string[];
  /** Proxy-only traffic caps in GB (0 = off). */
  monthlyCapGb: number;
  dailyCapGb: number;
  autoSuspendAtCap: boolean;
};

export type VpsClientChannel = 'trojan' | 'xhttp' | 'reality' | 'hysteria2' | 'web' | 'ssh';
export type VpsProxyProtocol = 'trojan' | 'xhttp' | 'reality' | 'hysteria2';

export type VpsActiveClient = {
  ip: string;
  channels: VpsClientChannel[];
  conns: number;
  proxyConns: number;
  webConns: number;
  rxBps: number;
  txBps: number;
  bytesIn: number;
  bytesOut: number;
  rttMs: number | null;
  retrans: number;
  lastSeen: string;
  firstSeen?: string;
  deviceIds?: string[];
};

export type VpsDeviceAlias = {
  id: string;
  pattern: string;
  label: string;
  trusted: boolean;
  note: string;
  updatedAt: string;
};

export type VpsProxyDeviceSpec = {
  id: string;
  label: string;
  enabled: boolean;
  protocols: VpsProxyProtocol[];
  monthlyCapGb: number;
  note: string;
  createdAt: string;
  /** Optional ISO-8601 UTC expiry timestamp; VPS auto-suspends once reached. */
  expiresAt?: string | null;
  /** Monotonic credential generation counter; incrementing rotates VPS-local secrets. */
  keyVersion?: number;
};

export type VpsProxyDeviceStat = {
  id: string;
  label: string;
  isDefault: boolean;
  enabled: boolean;
  suspendedByCap: boolean;
  protocols: VpsProxyProtocol[];
  onlineConns: number;
  upBps: number;
  downBps: number;
  todayGb: number;
  monthUpGb: number;
  monthDownGb: number;
  monthlyCapGb: number;
  infoPath: string;
  expiresAt?: string | null;
  expired?: boolean;
  keyVersion?: number;
};

export type VpsCakeHealth = {
  bandwidth: string;
  avDelayMs: number;
  pkDelayMs: number;
  drops: number;
  backlogBytes: number;
  spFlows: number;
  bkFlows: number;
};

export type VpsProbeResult = {
  name: string;
  target: string;
  ok: boolean;
  rttMs: number | null;
};

export type VpsLineHealth = {
  cake: VpsCakeHealth | null;
  clientRttP50Ms: number | null;
  clientRttP95Ms: number | null;
  retransRatePct: number;
  probes: VpsProbeResult[];
};

export type VpsUpstreamLatency = {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  slowCount: number;
  slowPct: number;
};

export type VpsProcessEntry = {
  pid: number;
  name: string;
  memMb: number;
  cpuPct: number;
};

export type VpsSshSession = {
  user: string;
  tty: string;
  ip: string;
  since: string;
};

export type VpsSshLoginEntry = {
  user: string;
  ip: string;
  method: string;
  at: string;
};

export type VpsIpGeoSummary = {
  label: string;
  isp: string;
  country: string | null;
};

export type VpsAgentConfig = {
  /** When false the agent only reports; it never changes the system. */
  controlEnabled: boolean;
  syncIntervalSec: number;
  nodeName: string;
  /** Optional: only accept agent calls from this source IP. */
  agentBindIp: string;
  /** Whole-VPS monthly bandwidth allowance (for the usage meter and alerts). */
  vpsMonthlyQuotaGb: number;
  edge: VpsEdgeConfig;
  autoBan: VpsAutoBanConfig;
  proxy: VpsProxyConfig;
  proxyDevices?: VpsProxyDeviceSpec[];
  updatedAt: string | null;
};

export type VpsTopEntry = { key: string; count: number; bad?: number };

export type VpsBanEntry = {
  ip: string;
  reason: string;
  source: 'auto' | 'ssh' | 'manual';
  until: string;
};

export type VpsCommandName =
  | 'restart_xray'
  | 'restart_hysteria'
  | 'restart_nginx'
  | 'reload_nginx'
  | 'purge_cache'
  | 'vacuum_journal'
  | 'renew_cert'
  | 'unban'
  | 'flush_bans';

export type VpsCommandRecord = {
  id: string;
  command: VpsCommandName;
  arg?: string;
  createdAt: string;
  expiresAt: string;
  operator: string;
  status: 'pending' | 'sent' | 'done' | 'failed';
  message?: string;
  doneAt?: string;
};

export type VpsProxyInboundStat = {
  tag: string;
  label: string;
  port: number;
  established: number;
  upBps: number;
  downBps: number;
  todayGb: number;
  monthUpGb: number;
  monthDownGb: number;
};

export type VpsServiceStat = {
  name: string;
  active: boolean;
  restarts: number;
  memoryMb?: number;
};

export type VpsErrorLogEntry = {
  service: string;
  at: string;
  message: string;
};

export type VpsAgentReport = {
  agentVersion: string;
  nodeTime: string;
  host: {
    hostname: string;
    uptimeSec: number;
    load1: number;
    load5: number;
    load15: number;
    cpuPct: number;
    memTotalMb: number;
    memUsedMb: number;
    swapUsedMb: number;
    diskTotalGb: number;
    diskUsedGb: number;
    netRxBps: number;
    netTxBps: number;
    cacheDirMb?: number;
    journalMb?: number;
  };
  traffic: {
    monthRxGb: number;
    monthTxGb: number;
    monthTotalGb: number;
    todayTotalGb: number;
    yesterdayTotalGb?: number;
    projectedMonthGb?: number;
  } | null;
  nginx: {
    active: boolean;
    activeConns: number;
    certDaysLeft: number | null;
    window: {
      seconds: number;
      requests: number;
      s2xx: number;
      s3xx: number;
      s4xx: number;
      s5xx: number;
      blocked: number;
      limited: number;
      cacheHit: number;
      cacheMiss: number;
      cacheBypass?: number;
      cacheExpired?: number;
      upstreamLatency?: VpsUpstreamLatency | null;
      bytesOut: number;
      topIps: VpsTopEntry[];
      topPaths: VpsTopEntry[];
    };
  };
  proxy: {
    installed: boolean;
    active: boolean;
    port: number;
    established: number;
    uniqueIps: number;
    monthUpGb: number;
    monthDownGb: number;
    todayGb: number;
    suspendedByCap: boolean;
    blockTorrent: boolean;
    inbounds?: VpsProxyInboundStat[];
    hysteriaActive?: boolean;
    hysteriaPort?: number;
    devices?: VpsProxyDeviceStat[];
  };
  firewall: {
    ufwActive: boolean;
    guardRules: number;
    bans: VpsBanEntry[];
    sshFailures: number;
    sshTopIps: VpsTopEntry[];
  };
  applied: {
    localControlAllowed?: boolean;
    configHash: string;
    appliedAt: string;
    controlEnabled: boolean;
    errors: string[];
  };
  commandResults: Array<{ id: string; ok: boolean; message: string }>;
  services?: VpsServiceStat[];
  recentErrors?: VpsErrorLogEntry[];
  activeClients?: VpsActiveClient[];
  recentClients?: VpsActiveClient[];
  lineHealth?: VpsLineHealth | null;
  processes?: VpsProcessEntry[];
  sshSessions?: VpsSshSession[];
  sshLogins?: VpsSshLoginEntry[];
};

export type VpsDailyPoint = {
  day: string;
  trafficGb: number;
  proxyGb: number;
  requests: number;
  hitPct: number;
  peakCpu: number;
  peakMem: number;
  e5: number;
  samples: number;
};

export type VpsHistoryPoint = {
  samples?: number;
  peakCpu?: number;
  peakMem?: number;
  t: number;
  cpu: number;
  mem: number;
  rx: number;
  tx: number;
  rps: number;
  hit: number;
  e4: number;
  e5: number;
  conn: number;
  pconn: number;
};

export type VpsAlert = {
  id: string;
  level: 'info' | 'warn' | 'critical';
  title: string;
  detail: string;
};

export const PERF_METRICS = [
  'ttfb',
  'fcp',
  'lcp',
  'clsMilli',
  'interaction',
  'dns',
  'tcp',
  'tls',
  'api',
  'transferKb',
] as const;
export type PerfMetric = (typeof PERF_METRICS)[number];
export type PerfSegment = {
  group: 'mobile' | 'desktop';
  count: number;
  averages: Partial<Record<PerfMetric, number>>;
};
export type SitePerformance = {
  day: string;
  samples: PerfSegment[];
  dayCalls: number;
  monthCalls: number;
  dayBudget: number;
  monthBudget: number;
};

export type VpsStatusResponse = {
  performance?: SitePerformance;
  serverTime: string;
  agentTokenConfigured: boolean;
  config: VpsAgentConfig;
  siteLimits: SiteSecurityLimits;
  latest: { nextSyncSec?: number; receivedAt: string; report: VpsAgentReport } | null;
  history: VpsHistoryPoint[];
  daily?: VpsDailyPoint[];
  alerts: VpsAlert[];
  commands: VpsCommandRecord[];
  siteBlockedIpCount: number;
  deviceAliases?: VpsDeviceAlias[];
  ipGeoMap?: Record<string, VpsIpGeoSummary>;
};

export type VpsLiveTokenResponse = {
  streamUrl: string;
  token: string;
  expiresAt: string;
  intervalSec: number;
};

export type VpsDeviceExportTokenResponse = {
  exportUrl: string;
  deviceId: string;
  token: string;
  expiresAt: string;
};

export type VpsDirectSyncTrigger = {
  syncUrl: string;
  token: string;
  expiresAt: string;
};

export type VpsDirectDeviceProtocolLink = {
  protocol: VpsProxyProtocol;
  label: string;
  port: number;
  transport: string;
  uri: string;
  earlyDataUri?: string;
};

export type VpsDirectDeviceExportPayload = {
  deviceId: string;
  label: string;
  isDefault: boolean;
  status: 'ACTIVE' | 'DISABLED' | 'CAPPED' | 'EXPIRED';
  updatedAt: string;
  keyVersion: number;
  protocols: VpsDirectDeviceProtocolLink[];
  clashYaml: string;
  rawText: string;
};

export type VpsLiveFrame = {
  t: number;
  intervalSec: number;
  host: VpsAgentReport['host'];
  traffic: VpsAgentReport['traffic'];
  nginx: {
    active: boolean;
    activeConns: number;
    certDaysLeft: number | null;
    rps: number;
    bytesOutBps: number;
    s2xx: number;
    s3xx: number;
    s4xx: number;
    s5xx: number;
    blocked: number;
    limited: number;
    cacheHit: number;
    cacheMiss: number;
    cacheBypass: number;
    cacheExpired: number;
  };
  proxy: VpsAgentReport['proxy'];
  services: VpsServiceStat[];
  recentErrors: VpsErrorLogEntry[];
  upstreamLatency?: VpsUpstreamLatency | null;
  activeClients?: VpsActiveClient[];
  recentClients?: VpsActiveClient[];
  lineHealth?: VpsLineHealth | null;
  processes?: VpsProcessEntry[];
  sshSessions?: VpsSshSession[];
  sshLogins?: VpsSshLoginEntry[];
  applied?: VpsAgentReport['applied'];
};

/** Config view handed to the agent in every sync response. */
export type VpsAgentView = {
  configHash: string;
  controlEnabled: boolean;
  syncIntervalSec: number;
  edge: VpsEdgeConfig;
  autoBan: VpsAutoBanConfig;
  proxy: VpsProxyConfig;
  proxyDevices?: VpsProxyDeviceSpec[];
  blockedIps: string[];
  blockedUserAgents: string[];
};
