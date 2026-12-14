import type { ClientInfo, DeviceInfo, RequestGeoInfo, RequestIspGroup, SecurityEvent } from './types';

export type CloudflareTimeRange = 'today' | '24h' | '7d';
export type CloudflarePlanTier = 'free' | 'paid';
export type CloudflareHealthLevel = 'healthy' | 'degraded' | 'down';
export type CloudflareZoneSecurityLevel =
  | 'off'
  | 'essentially_off'
  | 'low'
  | 'medium'
  | 'high'
  | 'under_attack';

export const CLOUDFLARE_PLAN_LIMITS = {
  free: {
    label: 'Cloudflare Free 免费套餐',
    workersRequests: 100_000,
    workersRequestsPeriod: 'day' as const,
    d1RowsRead: 5_000_000,
    d1RowsReadPeriod: 'day' as const,
    d1RowsWritten: 100_000,
    d1RowsWrittenPeriod: 'day' as const,
    d1StorageBytes: 5 * 1024 ** 3,
    r2StorageBytes: 10 * 1024 ** 3,
    r2ClassA: 1_000_000,
    r2ClassAPeriod: 'month' as const,
    r2ClassB: 10_000_000,
    r2ClassBPeriod: 'month' as const,
    doRequests: 100_000,
    doRequestsPeriod: 'day' as const,
    doStorageBytes: 5 * 1024 ** 3,
  },
  paid: {
    label: 'Workers Paid ($5/月)',
    workersRequests: 10_000_000,
    workersRequestsPeriod: 'month' as const,
    d1RowsRead: 25_000_000_000,
    d1RowsReadPeriod: 'month' as const,
    d1RowsWritten: 50_000_000,
    d1RowsWrittenPeriod: 'month' as const,
    d1StorageBytes: 5 * 1024 ** 3,
    r2StorageBytes: 10 * 1024 ** 3,
    r2ClassA: 1_000_000,
    r2ClassAPeriod: 'month' as const,
    r2ClassB: 10_000_000,
    r2ClassBPeriod: 'month' as const,
    doRequests: 1_000_000,
    doRequestsPeriod: 'month' as const,
    doStorageBytes: 5 * 1024 ** 3,
  },
} as const;

export type CloudflareBindingProbe = {
  ok: boolean;
  latencyMs: number;
  detail: string;
  error?: string;
};

export type CloudflareEdgeInfo = {
  environment: 'production' | 'local-dev';
  host: string;
  colo: string | null;
  country: string | null;
  city: string | null;
  region: string | null;
  asn: number | null;
  asOrganization: string | null;
  httpProtocol: string | null;
  tlsVersion: string | null;
  tlsCipher: string | null;
  clientTcpRttMs: number | null;
};

export type CloudflareRuntimeProbe = {
  probedAt: string;
  workerResponseMs: number;
  edge: CloudflareEdgeInfo;
  d1: CloudflareBindingProbe & {
    databaseBytes: number;
    tables: {
      journeys: number;
      media: number;
      vaultFiles: number;
      projects: number;
      arenaLobbies: number;
      arenaMatches: number;
      securityEvents: number;
    };
  };
  r2: CloudflareBindingProbe;
  durableObject: CloudflareBindingProbe & {
    activeLobbies: number;
    activeHumans: number;
  };
  appBudget: {
    month: string;
    apiRequests: number;
    apiRequestsCap: number;
    uploadBytes: number;
    uploadBytesCap: number;
    r2ClassA: number;
    r2ClassACap: number;
    r2ClassB: number;
    r2ClassBCap: number;
  };
  securityHealth?: {
    setupTokenStillBound: boolean;
    explicitZoneIdConfigured: boolean;
    explicitD1IdConfigured: boolean;
    explicitR2NameConfigured: boolean;
    turnConfigured: boolean;
  };
};

export type CloudflareGlobalComponent = {
  id: string;
  name: string;
  status: string;
  updatedAt: string;
};

export type CloudflareGlobalIncident = {
  id: string;
  name: string;
  status: string;
  impact: string;
  shortlink: string;
  updatedAt: string;
};

export type CloudflareGlobalStatus = {
  status: 'ok' | 'unavailable';
  fetchedAt: string;
  cached: boolean;
  cacheAgeSec: number;
  indicator: 'none' | 'minor' | 'major' | 'critical' | 'unknown';
  description: string;
  pageUrl: string;
  components: CloudflareGlobalComponent[];
  degradedCount: number;
  incidents: CloudflareGlobalIncident[];
  maintenances: CloudflareGlobalIncident[];
  error?: string;
};

export type CloudflareTrafficPoint = {
  label: string;
  timestamp: string;
  requests: number;
  cachedRequests: number;
  bytes: number;
  threats: number;
};

export type CloudflareWorkerPoint = {
  label: string;
  timestamp: string;
  requests: number;
  errors: number;
};

export type CloudflareZoneControls = {
  zoneId: string;
  zoneName: string;
  zoneStatus: string;
  planName: string;
  paused: boolean;
  securityLevel: CloudflareZoneSecurityLevel | null;
  developmentMode: {
    enabled: boolean;
    timeRemainingSec: number;
  } | null;
  canManageZone: boolean;
  opsNote?: string;
};

export type CloudflarePermissionSpec = {
  scope: string;
  access: 'Read' | 'Edit' | 'Purge';
  purpose: string;
  requiredFor: 'monitoring' | 'ops';
};

export const CLOUDFLARE_REQUIRED_PERMISSIONS: CloudflarePermissionSpec[] = [
  { scope: 'Account · Account Analytics', access: 'Read', purpose: 'Workers / D1 / R2 / Durable Objects 真实用量与指标', requiredFor: 'monitoring' },
  { scope: 'Account · Workers Scripts', access: 'Read', purpose: '读取最新 Worker 部署版本信息', requiredFor: 'monitoring' },
  { scope: 'Account · Account Settings', access: 'Read', purpose: '未手填 Account ID 时自动识别账户', requiredFor: 'monitoring' },
  { scope: 'Zone · Zone', access: 'Read', purpose: '自动识别站点域名 Zone 与套餐状态', requiredFor: 'monitoring' },
  { scope: 'Zone · Analytics', access: 'Read', purpose: '读取域名流量、缓存命中率与安全拦截趋势', requiredFor: 'monitoring' },
  { scope: 'Zone · Zone Settings', access: 'Edit', purpose: '查看与切换 Under Attack 防护模式和开发模式', requiredFor: 'ops' },
  { scope: 'Zone · Cache Purge', access: 'Purge', purpose: '执行一键清理整站边缘缓存', requiredFor: 'ops' },
];

export type CloudflareAccountAnalytics = {
  configured: boolean;
  fetchedAt: string;
  cached: boolean;
  cacheAgeSec: number;
  range: CloudflareTimeRange;
  accountId: string | null;
  accountName: string | null;
  workerName: string;
  dashboardUrl: string | null;
  latestDeployment: {
    id: string;
    createdOn: string;
    source: string;
  } | null;
  workers: {
    available: boolean;
    requests: number;
    todayRequests: number;
    errors: number;
    subrequests: number;
    errorRatePct: number;
    cpuTimeP50Ms: number;
    cpuTimeP99Ms: number;
    series: CloudflareWorkerPoint[];
  };
  d1: {
    available: boolean;
    readQueries: number;
    writeQueries: number;
    rowsRead: number;
    rowsWritten: number;
    todayRowsRead: number;
    todayRowsWritten: number;
    storageBytes: number;
  };
  r2: {
    available: boolean;
    monthClassA: number;
    monthClassB: number;
    objectCount: number;
    payloadBytes: number;
    metadataBytes: number;
    totalStorageBytes: number;
  };
  durableObjects: {
    available: boolean;
    requests: number;
    todayRequests: number;
    responseBodyBytes: number;
    storedBytes: number;
  };
  zoneTraffic: {
    available: boolean;
    requests: number;
    cachedRequests: number;
    cacheHitRatePct: number;
    bytes: number;
    cachedBytes: number;
    encryptedRequests: number;
    httpsRatePct: number;
    threats: number;
    series: CloudflareTrafficPoint[];
    chinaRequests?: number;
    chinaBytes?: number;
    chinaThreats?: number;
    chinaSharePct?: number;
  };
  zoneControls: CloudflareZoneControls | null;
  warnings: string[];
  permissionsGuide: CloudflarePermissionSpec[];
};

export type ChinaIspMetric = {
  ispGroup: RequestIspGroup;
  label: string;
  requests: number;
  uniqueIps: number;
  errorCount: number;
  avgRttMs: number | null;
  topColo: string | null;
};

export type ChinaEdgePopMetric = {
  colo: string;
  label: string;
  requests: number;
  sharePct: number;
  avgRttMs: number | null;
  isLongDetour: boolean;
};

export type ChinaRegionMetric = {
  region: string;
  requests: number;
  uniqueIps: number;
};

export type CloudflareChinaMonitor = {
  generatedAt: string;
  range: CloudflareTimeRange;
  status: 'healthy' | 'degraded' | 'no_data';
  statusLabel: string;
  summary: {
    totalRequests: number;
    chinaRequests: number;
    overseasRequests: number;
    chinaSharePct: number;
    chinaUniqueIps: number;
    chinaSuccessRatePct: number | null;
    chinaErrorCount: number;
    chinaAvgRttMs: number | null;
    chinaP50RttMs: number | null;
    chinaP95RttMs: number | null;
    overseasAvgRttMs: number | null;
    lastChinaHitAt: string | null;
    detourSharePct: number;
    http3SharePct: number;
  };
  ispBreakdown: ChinaIspMetric[];
  edgePops: ChinaEdgePopMetric[];
  topRegions: ChinaRegionMetric[];
  adjacentStatusComponents: CloudflareGlobalComponent[];
  cfZoneChina: {
    available: boolean;
    requests: number;
    bytes: number;
    threats: number;
    sharePct: number;
  };
  diagnostics: string[];
};

export type ChinaDnsResolverProbe = {
  id: 'alidns' | 'dnspod' | 'cloudflare';
  name: string;
  regionLabel: string;
  ok: boolean;
  latencyMs: number;
  aRecords: string[];
  aaaaRecords: string[];
  suspicious: boolean;
  note: string;
};

export type CloudflareChinaProbeResult = {
  probedAt: string;
  targetHost: string;
  resolvers: ChinaDnsResolverProbe[];
  dnsConsistent: boolean;
  zoneNetworkSettings: {
    available: boolean;
    http3: string | null;
    ipv6: string | null;
    tls13: string | null;
    minTlsVersion: string | null;
  };
  verdict: 'healthy' | 'warning' | 'issue';
  findings: string[];
  recommendations: string[];
};

export type AccessLogRange = 'today' | '24h' | '7d' | '30d' | 'all';
export type AccessLogScope = 'all' | 'cn' | 'overseas' | 'errors';

export type CloudflareAccessTrailStep = {
  at: string;
  path: string;
  label: string;
  method: string;
  status: number;
  kind: SecurityEvent['kind'];
};

export type CloudflareAccessLogItem = {
  id: string;
  at: string;
  visitorId: string;
  ip: string;
  authenticated: boolean;
  method: string;
  path: string;
  displayPath: string;
  status: number;
  kind: SecurityEvent['kind'];
  referrer: string;
  reasons: string[];
  device: DeviceInfo;
  deviceModel?: string | null;
  proxySuspected?: boolean;
  networkRoute?: string;
  geo: RequestGeoInfo | null;
  clientInfo: ClientInfo | null;
};

export type CloudflareAccessVisitorItem = {
  visitorId: string;
  ip: string;
  ips: string[];
  firstSeen: string;
  lastSeen: string;
  requests: number;
  denied: number;
  authenticated: boolean;
  blocked: boolean;
  device: DeviceInfo;
  deviceModel?: string | null;
  proxySuspected?: boolean;
  networkRoute?: string;
  geo: RequestGeoInfo | null;
  clientInfo: ClientInfo | null;
  avgRttMs: number | null;
  topPaths: string[];
  routeTrail?: CloudflareAccessTrailStep[];
};

export type CloudflareAccessLogsResponse = {
  generatedAt: string;
  range: AccessLogRange;
  scope: AccessLogScope;
  total: number;
  limit: number;
  offset: number;
  summary: {
    totalRequests: number;
    uniqueIps: number;
    uniqueVisitors: number;
    chinaRequests: number;
    overseasRequests: number;
    errorRequests: number;
    mobileRequests: number;
    desktopRequests: number;
  };
  items: CloudflareAccessLogItem[];
  visitors: CloudflareAccessVisitorItem[];
};

export type CloudflareStatusSnapshot = {
  overall: CloudflareHealthLevel;
  generatedAt: string;
  mode: 'lite' | 'full';
  range: CloudflareTimeRange;
  runtime: CloudflareRuntimeProbe;
  globalStatus: CloudflareGlobalStatus | null;
  account: CloudflareAccountAnalytics | null;
  chinaMonitor?: CloudflareChinaMonitor | null;
};

export type CloudflareOpsActionRequest =
  | { action: 'purge_cache' }
  | { action: 'security_level'; value: CloudflareZoneSecurityLevel }
  | { action: 'development_mode'; enabled: boolean };

export type CloudflareOpsActionResponse = {
  ok: true;
  action: CloudflareOpsActionRequest['action'];
  message: string;
  executedAt: string;
  zoneControls: CloudflareZoneControls | null;
};
