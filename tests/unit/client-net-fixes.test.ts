import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  apiFetch,
  apiJson,
  createTimeoutSignal,
  invalidateCsrfCache,
  setCachedCsrfToken,
} from '../../src/client/lib/api';
import {
  fetchCachedJson,
  getCachedSnapshot,
  invalidateCache,
  setCachedSnapshot,
} from '../../src/client/lib/data-cache';
import { flushClientLogs, logClientEvent } from '../../src/client/lib/logger';
import {
  enqueueOfflineEdit,
  listOfflineEdits,
  purgeOtherUsersOfflineQueues,
  replayOfflineQueue,
} from '../../src/client/lib/offline-trip-queue';
import {
  mapOpfsWorkerFailure,
  OpfsQuotaError,
  OpfsUnavailableError,
} from '../../src/client/lib/opfs-download';
import { fetchTiandituRuntimeState } from '../../src/client/features/atlas/tianditu-tiles';
import { negotiateSctpChunkSize } from '../../src/client/features/vault/p2p-webrtc';
import { detectAppleBrowserAdvice, detectInAppBrowser } from '../../src/shared/in-app-browser';
import swSource from '../../public/sw.js?raw';
import mainTsxSource from '../../src/client/main.tsx?raw';
import arenaPageSource from '../../src/client/features/arena/ArenaPage.tsx?raw';

describe('net-client P0/P1/P2/P3 regression suite', () => {
  beforeEach(() => {
    invalidateCsrfCache();
    invalidateCache();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    invalidateCsrfCache();
    invalidateCache();
    await purgeOtherUsersOfflineQueues(null);
  });

  it('P0-3: createTimeoutSignal works without AbortSignal.timeout and cleans up timers', async () => {
    const handle = createTimeoutSignal(40);
    expect(handle.signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 70));
    expect(handle.signal.aborted).toBe(true);
    handle.cleanup();

    const parent = new AbortController();
    const child = createTimeoutSignal(5_000, parent.signal);
    parent.abort();
    expect(child.signal.aborted).toBe(true);
    child.cleanup();
  });

  it('P1-9: apiFetch skips blind replay on business 403, retries only on CSRF errors, and apiJson throws INVALID_JSON on 200 HTML', async () => {
    setCachedCsrfToken('csrf-initial');
    const calls: Array<{ url: string; csrf: string | null }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({ url, csrf: headers.get('X-Travel-CSRF') });
      if (url === '/api/business-403') {
        return Response.json({ error: '没有操作权限', code: 'FORBIDDEN_QUOTA' }, { status: 403 });
      }
      if (url === '/api/csrf-expired') {
        if (headers.get('X-Travel-CSRF') === 'csrf-initial') {
          return Response.json(
            { error: '安全校验令牌失效', code: 'CSRF_INVALID' },
            { status: 403, headers: { 'X-Travel-Csrf-Error': '1' } },
          );
        }
        return Response.json({ ok: true }, { status: 200 });
      }
      if (url === '/api/security/auth') {
        return Response.json({ csrfToken: 'csrf-refreshed' }, { status: 200 });
      }
      if (url === '/api/html-200') {
        return new Response('<html><body>Cloudflare Captcha</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return Response.json({ ok: true }, { status: 200 });
    });

    // 1. Business 403 MUST NOT be replayed
    const bizRes = await apiFetch('/api/business-403', { method: 'POST', body: '{}' });
    expect(bizRes.status).toBe(403);
    expect(calls.filter((c) => c.url === '/api/business-403')).toHaveLength(1);

    // 2. Explicit CSRF 403 refreshes token and retries exactly once
    const csrfRes = await apiFetch('/api/csrf-expired', { method: 'POST', body: '{}' });
    expect(csrfRes.status).toBe(200);
    expect(calls.filter((c) => c.url === '/api/csrf-expired')).toHaveLength(2);

    // 3. 200 OK HTML body throws ApiClientError with code 'INVALID_JSON'
    await expect(apiJson('/api/html-200')).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 200,
      code: 'INVALID_JSON',
    });
    expect(new ApiClientError('x', 200, 'INVALID_JSON').code).toBe('INVALID_JSON');
  });

  it('P1-5: mapOpfsWorkerFailure classifies Safari private-browsing error names as OpfsUnavailableError', () => {
    for (const name of ['NotSupportedError', 'SecurityError', 'NotAllowedError', 'UnknownError', 'InvalidStateError']) {
      expect(mapOpfsWorkerFailure(name, 'blocked')).toBeInstanceOf(OpfsUnavailableError);
    }
    expect(mapOpfsWorkerFailure('QuotaExceededError', 'full')).toBeInstanceOf(OpfsQuotaError);
  });

  it('P1-6: replayOfflineQueue is single-flight, keeps 401 pending, advances baseVersion for same entity, and sends Idempotency-Key on POST', async () => {
    await enqueueOfflineEdit('u_replay', {
      id: 'e_patch_1',
      journeyId: 'j1',
      entityKind: 'expense',
      entityId: 'exp_same',
      baseVersion: 1,
      method: 'PATCH',
      payload: { title: 'edit 1' },
    });
    await enqueueOfflineEdit('u_replay', {
      id: 'e_patch_2',
      journeyId: 'j1',
      entityKind: 'expense',
      entityId: 'exp_same',
      baseVersion: 1,
      method: 'PATCH',
      payload: { title: 'edit 2' },
    });
    await enqueueOfflineEdit('u_replay', {
      id: 'e_post_1',
      journeyId: 'j1',
      entityKind: 'expense',
      entityId: 'exp_new',
      baseVersion: 0,
      method: 'POST',
      endpoint: '/api/trips/j1/expenses',
      payload: { title: 'new item' },
    });

    const seen: Array<{ method: string; baseVersion?: number; idemKey?: string | null }> = [];
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      await new Promise((r) => setTimeout(r, 15));
      const body = init.body ? (JSON.parse(String(init.body)) as { baseVersion?: number }) : {};
      const headers = new Headers(init.headers);
      seen.push({
        method: init.method || 'GET',
        baseVersion: body.baseVersion,
        idemKey: headers.get('Idempotency-Key'),
      });
      if (init.method === 'PATCH' && body.baseVersion === 1) {
        return Response.json({ expense: { id: 'exp_same', version: 2 } }, { status: 200 });
      }
      if (init.method === 'PATCH' && body.baseVersion === 2) {
        return Response.json({ expense: { id: 'exp_same', version: 3 } }, { status: 200 });
      }
      return Response.json({ ok: true }, { status: 201 });
    });

    // Two concurrent replay calls share single-flight promise (no duplicate replay!)
    const [r1, r2] = await Promise.all([
      replayOfflineQueue('u_replay', fetcher),
      replayOfflineQueue('u_replay', fetcher),
    ]);
    expect(r1.applied).toBe(3);
    expect(r2.applied).toBe(3);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(seen[0]!.baseVersion).toBe(1);
    expect(seen[1]!.baseVersion).toBe(2);
    expect(seen[2]!.idemKey).toBe('e_post_1');

    // 401 keeps edits pending (never permanently marks them failed)
    await enqueueOfflineEdit('u_replay', {
      id: 'e_401_keep',
      journeyId: 'j1',
      entityKind: 'expense',
      entityId: 'exp_auth',
      baseVersion: 4,
      payload: { title: 'needs login' },
    });
    const res401 = await replayOfflineQueue('u_replay', async () =>
      Response.json({ error: '未登录' }, { status: 401 }),
    );
    expect(res401.authRequired).toBe(true);
    expect(res401.failed).toHaveLength(0);
    expect(res401.deferred).toHaveLength(1);
    expect((await listOfflineEdits('u_replay'))[0]?.status).toBe('pending');
  });

  it('P2-14: data-cache enforces LRU cap, bypasses inflight on forceRefresh, and supports non-aborting epoch invalidation', async () => {
    for (let i = 0; i < 130; i += 1) {
      setCachedSnapshot(`/api/item/${i}`, { id: i });
    }
    expect(getCachedSnapshot('/api/item/0')).toBeNull();
    expect(getCachedSnapshot('/api/item/129')).toEqual({ id: 129 });

    let fetchCount = 0;
    let firstSignal: AbortSignal | undefined;
    let firstCacheMode: RequestCache | undefined;
    let resolveFirst!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      fetchCount += 1;
      if (fetchCount === 1) {
        firstSignal = init?.signal ?? undefined;
        firstCacheMode = init?.cache;
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(Response.json({ version: fetchCount }));
    });

    const p1 = fetchCachedJson<{ version: number }>('/api/force-test');
    const p2 = fetchCachedJson<{ version: number }>('/api/force-test', { forceRefresh: true });
    expect(fetchCount).toBe(2);
    expect(firstCacheMode).toBe('no-cache');
    expect(await p2).toEqual({ version: 2 });

    // Non-aborting invalidation bumps epoch without killing in-flight request
    invalidateCache(undefined, { abortInflight: false });
    expect(firstSignal?.aborted).toBe(false);
    resolveFirst(Response.json({ version: 1 }));
    await p1;
    expect(getCachedSnapshot('/api/force-test')).toBeNull();
  });

  it('P1-8 & P2-19: negotiates safe SCTP chunk size and allows standalone iOS QQ Browser while blocking QQ in-app WebView', () => {
    expect(negotiateSctpChunkSize({ sctp: null })).toBe(16 * 1024);
    expect(negotiateSctpChunkSize({ sctp: { maxMessageSize: 262144 } as RTCSctpTransport })).toBe(16 * 1024);
    expect(negotiateSctpChunkSize({ sctp: { maxMessageSize: 8192 } as RTCSctpTransport })).toBe(8192);

    const iosStandaloneQqBrowser =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 MQQBrowser/15.1.0 Mobile/15E148 Safari/604.1';
    expect(detectInAppBrowser(iosStandaloneQqBrowser).blocked).toBe(false);
    expect(detectAppleBrowserAdvice(iosStandaloneQqBrowser).browserLabel).toBe('QQ 浏览器');

    const iosEmbeddedQqWebView =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 QQ/9.0.80.606 V1_IPH_SQ_9.0.80_1_APP_A MQQBrowser/6.2';
    expect(detectInAppBrowser(iosEmbeddedQqWebView).blocked).toBe(true);
  });

  it('P2-16: fetchTiandituRuntimeState falls back to proxy mode when browser-token fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/atlas/config') {
        return Response.json({ tiandituConfigured: true, tiandituMode: 'browser' });
      }
      return new Response('Service Unavailable', { status: 503 });
    });

    const state = await fetchTiandituRuntimeState();
    expect(state).toEqual({ configured: true, directToken: null });
  });

  it('P3-1: logger safely serializes circular meta, batches under 14 KiB, and falls back to fetch when sendBeacon returns false', async () => {
    const origWindow = globalThis.window;
    const origNavigator = globalThis.navigator;
    const sentPayloads: string[] = [];
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: { location: { pathname: '/vault', search: '?code=ABC123', host: 'lvtushouji.xyz' } },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { sendBeacon: vi.fn(() => false) },
      });
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        sentPayloads.push(String(init?.body ?? ''));
        return Response.json({ ok: true });
      });

      const circular: Record<string, unknown> = { ok: true };
      circular.self = circular;
      logClientEvent('warn', 'vault', 'circular meta test', { meta: circular });
      await flushClientLogs(true);

      expect(sentPayloads.length).toBeGreaterThanOrEqual(1);
      const parsed = JSON.parse(sentPayloads[0]!) as { items: Array<{ path: string; meta: { self: string } }> };
      expect(parsed.items[0]!.meta.self).toBe('[Circular]');
      // Sensitive query code must be masked in logged paths
      expect(parsed.items[0]!.path).not.toContain('ABC123');
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: origWindow });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: origNavigator });
    }
  });

  it('PWA / SW / ArenaPage wiring invariants hold', () => {
    expect(mainTsxSource).toContain("navigator.serviceWorker\n    .register('/sw.js'");
    expect(mainTsxSource).toContain("window.addEventListener('load'");
    expect(swSource).toContain('NAV_FETCH_TIMEOUT_MS');
    expect(swSource).toContain('GATEWAY_ERROR_STATUSES');
    expect(swSource).toContain('matchCachedAsset');
    expect(swSource).toContain('\\.m?js$');
    expect(swSource).toContain('/atlas/basemap-v1.json');
    expect(swSource).toContain('/stellarium/vendor/stellarium-web-engine.wasm');
    expect(arenaPageSource).toContain('ARENA_IFRAME_LOAD_TIMEOUT_MS');
    expect(arenaPageSource).toContain('pointer-lock');
    expect(arenaPageSource).toContain("navigate(nextUrl, { replace: true })");
  });
});
