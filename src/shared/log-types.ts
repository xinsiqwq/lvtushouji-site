export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type AppLogSource = 'client' | 'server';

export interface AppLogDevice {
  browser?: string;
  os?: string;
  type?: string;
  userAgent?: string;
}

export interface AppLogEntry {
  id: string;
  at: number;
  level: AppLogLevel;
  source: AppLogSource;
  category: string;
  message: string;
  path: string;
  method: string;
  status: number | null;
  durationMs: number | null;
  requestId: string;
  visitorId: string;
  address: string;
  colo: string;
  host: string;
  device: AppLogDevice;
  meta: Record<string, unknown>;
}

export interface ClientLogIngestItem {
  at?: number;
  level: AppLogLevel;
  category: string;
  message: string;
  path?: string;
  method?: string;
  status?: number | null;
  durationMs?: number | null;
  host?: string;
  meta?: Record<string, unknown>;
}

export interface AdminLogsSummary {
  total: number;
  errors24h: number;
  warns24h: number;
  client24h: number;
  server24h: number;
  categories: string[];
}

export interface AdminLogsResponse {
  items: AppLogEntry[];
  summary: AdminLogsSummary;
  hasMore: boolean;
  nextBefore: number | null;
  nextBeforeId?: string | null;
}
