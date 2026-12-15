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
    const res = await fetch('/api/security/auth', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new ApiClientError('无法检查安全会话状态', res.status);
    }
    const status = (await res.json()) as AuthStatus;
    cachedCsrfToken = status.csrfToken ?? null;
    return status;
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
    const res = await fetch('/api/account/me', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new ApiClientError('无法读取当前账号状态', res.status);
    }
    const me = (await res.json()) as AccountMeResponse;
    cachedCsrfToken = me.csrfToken ?? null;
    return me;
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

export async function apiFetch(input: string, options: RequestInit = {}): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase();
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const headers = new Headers(options.headers);

  if (isMutation && !headers.has('X-Travel-CSRF')) {
    const token = await ensureCsrfToken();
    if (token) headers.set('X-Travel-CSRF', token);
  }

  const reqStartedAt = Date.now();
  const doFetch = (reqHeaders: Headers) =>
    fetch(input, {
      ...options,
      method,
      headers: reqHeaders,
      credentials: 'same-origin',
    });

  let response: Response;
  try {
    response = await doFetch(headers);
  } catch (err) {
    const isAbort =
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError');
    if (!isAbort && !input.startsWith('/api/logs/ingest')) {
      logClientEvent('error', 'api', `网络请求中断：${method} ${input}`, {
        path: input,
        method,
        durationMs: Date.now() - reqStartedAt,
        meta: { error: err instanceof Error ? err.message : String(err) },
      });
    }
    throw err;
  }

  const isAuthEndpoint =
    input === '/api/security/auth' ||
    input === '/api/account/login' ||
    input === '/api/account/register' ||
    input === '/api/account/recover' ||
    input === '/api/account/passkeys/login/verify';
  const streamBody =
    typeof ReadableStream !== 'undefined' && options.body instanceof ReadableStream;

  if (isMutation && !isAuthEndpoint && !streamBody && (response.status === 401 || response.status === 403)) {
    invalidateCsrfCache();
    const refreshed = await ensureCsrfToken();
    if (refreshed) {
      const retryHeaders = new Headers(options.headers);
      retryHeaders.set('X-Travel-CSRF', refreshed);
      response = await doFetch(retryHeaders);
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
  if (
    !input.startsWith('/api/logs/ingest') &&
    !input.startsWith('/api/admin/logs') &&
    (response.status >= 500 || response.status === 429 || reqDurationMs >= 4_000)
  ) {
    logClientEvent(
      response.status >= 500 ? 'error' : 'warn',
      'api',
      response.status >= 500
        ? `接口报错 (${response.status})：${method} ${input}`
        : response.status === 429
          ? `接口触发限流 (429)：${method} ${input}`
          : `接口响应缓慢 (${reqDurationMs} ms)：${method} ${input}`,
      { path: input, method, status: response.status, durationMs: reqDurationMs },
    );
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
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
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
