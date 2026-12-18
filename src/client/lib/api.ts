import { logClientEvent } from './logger';
import type {
  AccountMeResponse,
  AdminSandstormGrantRequest,
  AdminSandstormGrantResponse,
  AdminSandstormParkourListResponse,
  AdminSandstormRoomCloseResponse,
  AdminSandstormUsersResponse,
  ArenaMapId,
  AuthStatus,
  SandstormParkourLeaderboardResponse,
  SandstormParkourSubmitRequest,
  SandstormParkourSubmitResponse,
  SandstormParkourTrack,
} from '../../shared/types';

export const AUTH_REQUIRED_EVENT = 'travel:auth-required';
export const AUTH_CHANGE_EVENT = 'travel:auth-change';
export const DATA_MUTATED_EVENT = 'travel:data-mutated';

export class ApiClientError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

let cachedCsrfToken: string | null = null;
let inflightAuthPromise: Promise<AuthStatus> | null = null;
let inflightAccountMePromise: Promise<AccountMeResponse> | null = null;

export interface TimeoutSignalHandle {
  signal: AbortSignal;
  cleanup: () => void;
}

/**
 * Cross-browser timeout AbortSignal helper (works on iOS/macOS Safari < 16.4 and legacy WebViews
 * where `AbortSignal.timeout()` is unavailable). Call `cleanup()` in a `finally` block.
 */
export function createTimeoutSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal | null,
): TimeoutSignalHandle {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onParentAbort = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!controller.signal.aborted) {
      controller.abort(parentSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
    }
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
      return { signal: controller.signal, cleanup: () => {} };
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  timer = setTimeout(() => {
    timer = null;
    if (!controller.signal.aborted) {
      controller.abort(new DOMException('The operation timed out', 'TimeoutError'));
    }
  }, Math.max(1, Math.trunc(timeoutMs)));

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  return { signal: controller.signal, cleanup };
}

export function setCachedCsrfToken(token: string | null): void {
  cachedCsrfToken = token ?? null;
}

export function invalidateCsrfCache(): void {
  cachedCsrfToken = null;
}

export function notifyAuthChange(
  kind: 'setup' | 'login' | 'logout' | 'password' | 'revoke' | 'register' | 'recover' | 'profile',
  nextCsrfToken?: string | null,
): void {
  if (nextCsrfToken !== undefined) {
    cachedCsrfToken = nextCsrfToken ?? null;
  } else {
    invalidateCsrfCache();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGE_EVENT, { detail: { kind } }));
  }
}

export async function readAuthStatus(): Promise<AuthStatus> {
  if (inflightAuthPromise) return inflightAuthPromise;
  inflightAuthPromise = (async () => {
    const timeout = createTimeoutSignal(12_000);
    try {
      const res = await fetch('/api/security/auth', {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: timeout.signal,
      });
      if (!res.ok) {
        throw new ApiClientError('无法检查安全会话状态', res.status);
      }
      const status = (await res.json()) as AuthStatus;
      cachedCsrfToken = status.csrfToken ?? null;
      return status;
    } finally {
      timeout.cleanup();
    }
  })();
  try {
    return await inflightAuthPromise;
  } finally {
    inflightAuthPromise = null;
  }
}

export async function readAccountMe(): Promise<AccountMeResponse> {
  if (inflightAccountMePromise) return inflightAccountMePromise;
  inflightAccountMePromise = (async () => {
    const timeout = createTimeoutSignal(12_000);
    try {
      const res = await fetch('/api/account/me', {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: timeout.signal,
      });
      if (!res.ok) {
        throw new ApiClientError('无法读取当前账号状态', res.status);
      }
      const me = (await res.json()) as AccountMeResponse;
      cachedCsrfToken = me.csrfToken ?? null;
      return me;
    } finally {
      timeout.cleanup();
    }
  })();
  try {
    return await inflightAccountMePromise;
  } finally {
    inflightAccountMePromise = null;
  }
}

async function ensureCsrfToken(): Promise<string | null> {
  if (cachedCsrfToken) return cachedCsrfToken;
  try {
    const status = await readAuthStatus();
    return status.csrfToken ?? null;
  } catch {
    return null;
  }
}

function isBinaryOrFormBody(body: BodyInit | null | undefined): boolean {
  if (!body) return false;
  return (
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream)
  );
}

async function isCsrfErrorResponse(response: Response): Promise<boolean> {
  const csrfHeader = response.headers.get('X-Travel-Csrf-Error');
  if (csrfHeader === '1' || csrfHeader?.toLowerCase() === 'true') {
    return true;
  }
  if (response.status !== 403) {
    return false;
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return false;
  }
  try {
    const body = (await response.clone().json()) as { code?: unknown; error?: unknown } | null;
    if (!body || typeof body !== 'object') return false;
    if (body.code === 'CSRF_INVALID') return true;
    if (typeof body.error === 'string' && /csrf|安全令牌|跨站|校验令牌/i.test(body.error)) {
      return true;
    }
  } catch {
    /* ignore unreadable body */
  }
  return false;
}

export async function apiFetch(input: string, options: RequestInit = {}): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase();
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const headers = new Headers(options.headers);
  let sentCsrfToken = headers.has('X-Travel-CSRF');

  if (isMutation && !sentCsrfToken) {
    const token = await ensureCsrfToken();
    if (token) {
      headers.set('X-Travel-CSRF', token);
      sentCsrfToken = true;
    }
  }

  const reqStartedAt = Date.now();
  const doFetch = (reqHeaders: Headers) =>
    fetch(input, {
      ...options,
      method,
      headers: reqHeaders,
      credentials: 'same-origin',
    });

  const logNetworkError = (err: unknown) => {
    const isTimeout =
      (err instanceof DOMException && err.name === 'TimeoutError') ||
      (err instanceof Error && err.name === 'TimeoutError');
    const isAbort =
      !isTimeout &&
      ((err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError'));
    if (!isAbort && !input.startsWith('/api/logs/')) {
      logClientEvent(
        'error',
        'network',
        isTimeout ? `网络请求超时：${method} ${input}` : `网络请求中断：${method} ${input}`,
        {
          path: input,
          method,
          durationMs: Date.now() - reqStartedAt,
          meta: { timeout: isTimeout, error: err instanceof Error ? err.message : String(err) },
        },
      );
    }
  };

  let response: Response;
  try {
    response = await doFetch(headers);
  } catch (err) {
    logNetworkError(err);
    throw err;
  }

  const isAuthEndpoint =
    input === '/api/security/auth' ||
    input === '/api/account/login' ||
    input === '/api/account/logout' ||
    input === '/api/account/register' ||
    input === '/api/account/recover' ||
    input === '/api/account/passkeys/login/verify';
  const streamBody =
    typeof ReadableStream !== 'undefined' && options.body instanceof ReadableStream;

  if (isMutation && !isAuthEndpoint && !streamBody && response.status === 403) {
    const shouldRetryCsrf = !sentCsrfToken || (await isCsrfErrorResponse(response));
    if (shouldRetryCsrf) {
      if (!input.startsWith('/api/logs/')) {
        logClientEvent('warn', 'auth', `检测到 CSRF 令牌失效，刷新后自动重试：${method} ${input}`, {
          path: input,
          method,
          status: 403,
        });
      }
      invalidateCsrfCache();
      const refreshed = await ensureCsrfToken();
      if (refreshed) {
        const retryHeaders = new Headers(options.headers);
        retryHeaders.set('X-Travel-CSRF', refreshed);
        try {
          response = await doFetch(retryHeaders);
        } catch (err) {
          logNetworkError(err);
          throw err;
        }
      }
    }
  }

  if (response.status === 401 && !isAuthEndpoint) {
    invalidateCsrfCache();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT));
    }
  } else if (isMutation && response.ok && typeof window !== 'undefined') {
    if (
      input.startsWith('/api/journeys') ||
      input.startsWith('/api/media') ||
      input.startsWith('/api/admin') ||
      input.startsWith('/api/projects')
    ) {
      window.dispatchEvent(new CustomEvent(DATA_MUTATED_EVENT));
    }
  }

  const reqDurationMs = Date.now() - reqStartedAt;
  const isLogPath = input.startsWith('/api/logs/') || input.startsWith('/api/admin/logs');
  const isExpectedGuestMe401 = input === '/api/account/me' && response.status === 401;
  if (!isLogPath && !isExpectedGuestMe401) {
    if (response.status >= 500) {
      logClientEvent('error', 'network', `接口服务端报错 (${response.status})：${method} ${input}`, {
        path: input,
        method,
        status: response.status,
        durationMs: reqDurationMs,
      });
    } else if (response.status === 429) {
      logClientEvent('warn', 'network', `接口触发限流 (429)：${method} ${input}`, {
        path: input,
        method,
        status: 429,
        durationMs: reqDurationMs,
      });
    } else if (response.status >= 400) {
      logClientEvent('warn', 'network', `接口请求失败 (${response.status})：${method} ${input}`, {
        path: input,
        method,
        status: response.status,
        durationMs: reqDurationMs,
      });
    } else if (reqDurationMs >= 3_000) {
      logClientEvent('warn', 'perf', `接口响应缓慢 (${reqDurationMs} ms)：${method} ${input}`, {
        path: input,
        method,
        status: response.status,
        durationMs: reqDurationMs,
      });
    }
  }

  return response;
}

export async function apiJson<T>(
  input: string,
  options: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  let body = options.body;

  if (options.json !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json; charset=utf-8');
    }
    body = JSON.stringify(options.json);
  } else if (body && isBinaryOrFormBody(body)) {
    // Preserve multipart boundary or binary payload content-type
  }

  const response = await apiFetch(input, { ...options, headers, body });

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  let jsonParseFailed = false;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
      jsonParseFailed = true;
    }
  }

  if (!response.ok) {
    const errObj =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const message =
      (errObj && typeof errObj.error === 'string' && errObj.error) ||
      (typeof parsed === 'string' && parsed) ||
      `请求失败 (${response.status})`;
    const code = errObj && typeof errObj.code === 'string' ? errObj.code : undefined;
    throw new ApiClientError(message, response.status, code, parsed);
  }

  if (jsonParseFailed) {
    if (!input.startsWith('/api/logs/')) {
      logClientEvent('error', 'network', `接口返回非 JSON 响应 (INVALID_JSON)：${input}`, {
        path: input,
        method: (options.method || 'GET').toUpperCase(),
        status: response.status,
        meta: { contentType: response.headers.get('content-type') || '' },
      });
    }
    throw new ApiClientError(
      '服务器返回了非 JSON 响应，可能遇到网络劫持或临时网关异常',
      response.status,
      'INVALID_JSON',
      text.slice(0, 200),
    );
  }

  return parsed as T;
}

// ============================================================================
// SANDSTORM v5.0 — Parkour Leaderboard & Admin Governance API Helpers
// ============================================================================

export async function fetchSandstormParkourLeaderboard(params?: {
  map?: ArenaMapId;
  track?: SandstormParkourTrack;
  limit?: number;
}): Promise<SandstormParkourLeaderboardResponse> {
  const qs = new URLSearchParams();
  if (params?.map) qs.set('map', params.map);
  if (params?.track) qs.set('track', params.track);
  if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
    qs.set('limit', String(Math.max(1, Math.min(50, Math.floor(params.limit)))));
  }
  const query = qs.toString();
  return apiJson<SandstormParkourLeaderboardResponse>(
    query ? `/api/sandstorm/parkour?${query}` : '/api/sandstorm/parkour',
    { cache: 'no-store' },
  );
}

export async function submitSandstormParkourScore(
  payload: SandstormParkourSubmitRequest,
): Promise<SandstormParkourSubmitResponse> {
  return apiJson<SandstormParkourSubmitResponse>('/api/sandstorm/parkour', {
    method: 'POST',
    json: payload,
  });
}

export async function fetchAdminSandstormUsers(params?: {
  q?: string;
  limit?: number;
}): Promise<AdminSandstormUsersResponse> {
  const qs = new URLSearchParams();
  if (params?.q && params.q.trim()) qs.set('q', params.q.trim());
  if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
    qs.set('limit', String(Math.max(1, Math.min(100, Math.floor(params.limit)))));
  }
  const query = qs.toString();
  return apiJson<AdminSandstormUsersResponse>(
    query ? `/api/admin/sandstorm/users?${query}` : '/api/admin/sandstorm/users',
    { cache: 'no-store' },
  );
}

export async function grantAdminSandstormItems(
  payload: AdminSandstormGrantRequest,
): Promise<AdminSandstormGrantResponse> {
  return apiJson<AdminSandstormGrantResponse>('/api/admin/sandstorm/grant', {
    method: 'POST',
    json: payload,
  });
}

export async function fetchAdminSandstormParkour(params?: {
  map?: ArenaMapId | 'all';
  track?: SandstormParkourTrack | 'all';
  limit?: number;
}): Promise<AdminSandstormParkourListResponse> {
  const qs = new URLSearchParams();
  if (params?.map && params.map !== 'all') qs.set('map', params.map);
  if (params?.track && params.track !== 'all') qs.set('track', params.track);
  if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
    qs.set('limit', String(Math.max(1, Math.min(100, Math.floor(params.limit)))));
  }
  const query = qs.toString();
  return apiJson<AdminSandstormParkourListResponse>(
    query ? `/api/admin/sandstorm/parkour?${query}` : '/api/admin/sandstorm/parkour',
    { cache: 'no-store' },
  );
}

export async function deleteAdminSandstormParkourScore(
  scoreId: string,
): Promise<{ ok: true; id: string }> {
  return apiJson<{ ok: true; id: string }>(
    `/api/admin/sandstorm/parkour/${encodeURIComponent(scoreId)}`,
    { method: 'DELETE' },
  );
}

export async function closeAdminSandstormRoom(
  code: string,
  reason?: string,
): Promise<AdminSandstormRoomCloseResponse> {
  return apiJson<AdminSandstormRoomCloseResponse>(
    `/api/admin/sandstorm/rooms/${encodeURIComponent(code.trim().toUpperCase())}/close`,
    {
      method: 'POST',
      json: reason ? { reason } : {},
    },
  );
}
