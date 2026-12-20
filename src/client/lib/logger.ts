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
const MAX_BATCH_SIZE = 8;
let backoffUntil = 0;
let lastRouteSent = 0;
const MAX_BATCH_BYTES = 14 * 1024;
const MAX_EVENTS_PER_MIN = 80;
const REMOTE_INFO_CATEGORIES = new Set([
  'auth',
  'account',
  'passkey',
  'vault',
  'gdrive',
  'download',
  'p2p',
  'arena',
  'sandstorm',
  'atlas',
  'trips',
  'gallery',
  'selection',
  'exhibitions',
  'observatory',
  'universe',
  'capsules',
  'yearbook',
  'toolkit',
  'clipboard',
  'arcade',
  'social',
  'inbox',
  'planner',
  'projects',
  'admin',
  'offline',
  'pwa',
  'route',
  'runtime',
  'perf',
  'network',
  'ui',
]);
const byteEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

const localRing: LocalClientLogEntry[] = [];
let pendingQueue: ClientLogIngestItem[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let installed = false;
let rateWindowStart = 0;
let rateWindowCount = 0;

function utf8ByteLength(str: string): number {
  if (byteEncoder) return byteEncoder.encode(str).byteLength;
  return str.length * 2;
}

function safeJsonStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, val: unknown) => {
      if (typeof val === 'bigint') return val.toString();
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    });
  } catch {
    return '';
  }
}

function takeSizedBatch(): string | null {
  if (pendingQueue.length === 0) return null;
  const serializedItems: string[] = [];
  let totalBytes = 12; // {"items":[]}

  while (pendingQueue.length > 0 && serializedItems.length < MAX_BATCH_SIZE) {
    const next = pendingQueue[0]!;
    let itemJson = safeJsonStringify(next);
    if (!itemJson) {
      pendingQueue.shift();
      continue;
    }
    let itemBytes = utf8ByteLength(itemJson) + (serializedItems.length > 0 ? 1 : 0);
    if (itemBytes > MAX_BATCH_BYTES - 12) {
      // Strip verbose meta if a single log item alone would exceed the 14 KiB batch limit
      const compact = { ...next, message: next.message.slice(0, 240), meta: undefined };
      itemJson = safeJsonStringify(compact);
      if (!itemJson) {
        pendingQueue.shift();
        continue;
      }
      itemBytes = utf8ByteLength(itemJson) + (serializedItems.length > 0 ? 1 : 0);
      if (itemBytes > MAX_BATCH_BYTES - 12) {
        pendingQueue.shift();
        continue;
      }
    }
    if (serializedItems.length > 0 && totalBytes + itemBytes > MAX_BATCH_BYTES) {
      break;
    }
    pendingQueue.shift();
    serializedItems.push(itemJson);
    totalBytes += itemBytes;
  }

  if (serializedItems.length === 0) return null;
  return `{"items":[${serializedItems.join(',')}]}`;
}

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
  }, Math.max(FLUSH_INTERVAL_MS, backoffUntil - Date.now()));
}

export async function flushClientLogs(useBeacon = false): Promise<void> {
  if (typeof window === 'undefined' || pendingQueue.length === 0) return;
  if (Date.now() < backoffUntil) return scheduleFlush();
  const payload = takeSizedBatch();
  if (!payload) return;

  if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      const queued = navigator.sendBeacon('/api/logs/ingest', blob);
      if (queued) {
        if (pendingQueue.length > 0) {
          scheduleFlush();
        }
        return;
      }
    } catch {
      /* Fallback to fetch below */
    }
  }

  try {
    const response = await fetch('/api/logs/ingest', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    });
    if (response.status === 429 || response.status === 503) {
      backoffUntil = Date.now() + 60_000;
    }
  } catch {
    /* Never throw or loop on diagnostic log upload failure */
  }
  if (pendingQueue.length > 0) {
    scheduleFlush();
  }
}

function sanitizeLogPath(rawPath: string): string {
  // Never leak share codes, tokens, or passcodes from query strings into diagnostic logs
  const trimmed = rawPath.slice(0, 200);
  const qIdx = trimmed.indexOf('?');
  if (qIdx === -1) return trimmed;
  const pathname = trimmed.slice(0, qIdx);
  try {
    const params = new URLSearchParams(trimmed.slice(qIdx + 1));
    for (const sensitive of ['code', 'c', 'g', 'token', 'tk', 'passcode', 'secret', 'password']) {
      if (params.has(sensitive)) params.set(sensitive, '***');
    }
    const cleanQs = params.toString();
    return (cleanQs ? `${pathname}?${cleanQs}` : pathname).slice(0, 200);
  } catch {
    return pathname.slice(0, 200);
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
  const rawPath =
    options?.path ??
    (typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '');
  const path = sanitizeLogPath(rawPath);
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
  if (category === 'route' && level === 'info') {
    if (now - lastRouteSent < 30_000) return;
    lastRouteSent = now;
  }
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
        if (
          resUrl.includes('/api/logs/ingest') ||
          resUrl.includes('static.cloudflareinsights.com/beacon.min.js')
        ) {
          return;
        }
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
