import type { AppLogLevel, ClientLogIngestItem } from '../../shared/log-types';

export interface LocalClientLogEntry {
  at: number;
  level: AppLogLevel;
  category: string;
  message: string;
  path: string;
  method?: string;
  status?: number | null;
  durationMs?: number | null;
  host?: string;
  meta?: Record<string, unknown>;
}

const LOCAL_RING_MAX = 300;
const FLUSH_INTERVAL_MS = 3_000;
const MAX_BATCH_SIZE = 20;
const MAX_EVENTS_PER_MIN = 40;
const REMOTE_INFO_CATEGORIES = new Set(['download', 'route', 'gdrive', 'runtime', 'perf', 'auth']);

const localRing: LocalClientLogEntry[] = [];
let pendingQueue: ClientLogIngestItem[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let installed = false;
let rateWindowStart = 0;
let rateWindowCount = 0;

function shouldSendRemotely(level: AppLogLevel, category: string): boolean {
  if (level === 'error' || level === 'warn') return true;
  if (level === 'info' && REMOTE_INFO_CATEGORIES.has(category)) return true;
  return false;
}

function allowRemoteRate(): boolean {
  const now = Date.now();
  if (now - rateWindowStart >= 60_000) {
    rateWindowStart = now;
    rateWindowCount = 0;
  }
  if (rateWindowCount >= MAX_EVENTS_PER_MIN) {
    return false;
  }
  rateWindowCount += 1;
  return true;
}

function scheduleFlush(): void {
  if (typeof window === 'undefined' || flushTimer !== null || pendingQueue.length === 0) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushClientLogs(false);
  }, FLUSH_INTERVAL_MS);
}

export async function flushClientLogs(useBeacon = false): Promise<void> {
  if (typeof window === 'undefined' || pendingQueue.length === 0) return;
  const batch = pendingQueue.splice(0, MAX_BATCH_SIZE);
  const payload = JSON.stringify({ items: batch });

  if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      navigator.sendBeacon('/api/logs/ingest', blob);
      return;
    } catch {
      /* Fallback to fetch below */
    }
  }

  try {
    await fetch('/api/logs/ingest', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    });
  } catch {
    /* Never throw or loop on diagnostic log upload failure */
  }
  if (pendingQueue.length > 0) {
    scheduleFlush();
  }
}

export function logClientEvent(
  level: AppLogLevel,
  category: string,
  message: string,
  options?: {
    path?: string;
    method?: string;
    status?: number | null;
    durationMs?: number | null;
    host?: string;
    meta?: Record<string, unknown>;
    immediate?: boolean;
  },
): void {
  const now = Date.now();
  const path =
    options?.path ??
    (typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`.slice(0, 200)
      : '');
  const host =
    options?.host ?? (typeof window !== 'undefined' ? window.location.host : '');

  const entry: LocalClientLogEntry = {
    at: now,
    level,
    category,
    message: message.slice(0, 400),
    path,
    method: options?.method,
    status: options?.status ?? null,
    durationMs: options?.durationMs ?? null,
    host,
    meta: options?.meta,
  };

  localRing.push(entry);
  if (localRing.length > LOCAL_RING_MAX) {
    localRing.splice(0, localRing.length - LOCAL_RING_MAX);
  }

  if (typeof window === 'undefined') return;
  if (!shouldSendRemotely(level, category) || !allowRemoteRate()) return;

  pendingQueue.push({
    at: entry.at,
    level: entry.level,
    category: entry.category,
    message: entry.message,
    path: entry.path,
    method: entry.method,
    status: entry.status,
    durationMs: entry.durationMs,
    host: entry.host,
    meta: entry.meta,
  });
  if (pendingQueue.length > 60) {
    pendingQueue = pendingQueue.slice(-60);
  }

  if (options?.immediate || level === 'error' || pendingQueue.length >= MAX_BATCH_SIZE) {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    void flushClientLogs(false);
  } else {
    scheduleFlush();
  }
}

export function getLocalClientLogs(): readonly LocalClientLogEntry[] {
  return localRing;
}

export function installGlobalClientLogger(): void {
  if (typeof window === 'undefined' || installed) return;
  installed = true;

  window.addEventListener(
    'error',
    (event) => {
      const target = event.target as (HTMLElement & { src?: string; href?: string }) | null;
      if (target && target !== (window as unknown as HTMLElement) && (target.src || target.href)) {
        const resUrl = target.src || target.href || '';
        if (resUrl.includes('/api/logs/ingest')) return;
        logClientEvent('warn', 'runtime', `静态资源加载失败：${resUrl.slice(0, 180)}`, {
          meta: { tag: target.tagName, url: resUrl.slice(0, 260) },
        });
        return;
      }
      const errObj = event.error instanceof Error ? event.error : null;
      const msg = event.message || errObj?.message || '未捕获脚本异常';
      logClientEvent('error', 'runtime', msg, {
        meta: {
          filename: event.filename || '',
          lineno: event.lineno || 0,
          colno: event.colno || 0,
          stack: errObj?.stack ? errObj.stack.slice(0, 600) : '',
        },
      });
    },
    true,
  );

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const isAbort =
      (reason instanceof DOMException && reason.name === 'AbortError') ||
      (reason instanceof Error && reason.name === 'AbortError');
    if (isAbort) return;
    const msg =
      reason instanceof Error
        ? reason.message || reason.name
        : typeof reason === 'string'
          ? reason
          : '未处理的 Promise 拒绝';
    logClientEvent('error', 'runtime', `Promise 未捕获异常：${msg}`, {
      meta: {
        stack: reason instanceof Error && reason.stack ? reason.stack.slice(0, 600) : '',
      },
    });
  });

  window.addEventListener('pagehide', () => {
    void flushClientLogs(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushClientLogs(true);
    }
  });
}
