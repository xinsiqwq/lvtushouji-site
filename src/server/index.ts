import { Hono } from 'hono';
import { ApiError } from '../shared/errors';
import { ensureSchema } from './db/schema';
import { enforceCloudRequestLimit, withCostLimits } from './middleware/cost-limits';
import {
  authorizeCloudMutation,
  beginCloudRequest,
  CloudSecurityError,
  finishCloudResponse,
  isHttpsRequest,
  parseDevice,
} from './middleware/security';
import { writeAppLog } from './lib/app-logger';
import {
  applyDownloadCorsHeaders,
  getDownloadAccelConfig,
  isDownloadAccelCorsPath,
  isTrustedDownloadCorsOrigin,
} from './lib/download-accel';
import { accountRoutes } from './routes/account';
import { adminRoutes } from './routes/admin';
import { arcadeRoutes } from './routes/arcade';
import { arenaRoutes } from './routes/arena';
import { atlasRoutes } from './routes/atlas';
import { authRoutes } from './routes/auth';
import { capsulesRoutes } from './routes/capsules';
import { clipboardRoutes } from './routes/clipboard';
import { cloudflareRoutes } from './routes/cloudflare';
import { exhibitionsRoutes } from './routes/exhibitions';
import {
  canUseHotGdriveRangeFastPath,
  gdriveRoutes,
  handleHotGdriveRangeDownload,
} from './routes/gdrive';
import { inboxRoutes } from './routes/inbox';
import { logsRoutes } from './routes/logs';
import { p2pSignalRoutes } from './routes/p2p-signal';
import { plannerRoutes } from './routes/planner';
import { projectsRoutes } from './routes/projects';
import { sandstormRoutes } from './routes/sandstorm';
import { selectionRoutes } from './routes/selection';
import { socialRoutes } from './routes/social';
import { tripsRoutes } from './routes/trips';
import { universeRoutes } from './routes/universe';
import { userFeaturesRoutes } from './routes/user-features';
import { vaultRoutes } from './routes/vault';
import { yearbookRoutes } from './routes/yearbook';
import type { AppBindings, AppVariables } from './types';

export { ArenaRoomDO } from './arena/ArenaRoomDO';

const ACCEL_PING_WINDOW_MS = 60_000;
const ACCEL_PING_MAX_PER_MIN = 60;
const ACCEL_SPEED_MAX_PER_MIN = 48;
const ACCEL_SPEED_MIN_BYTES = 64 * 1024;
const ACCEL_SPEED_DEFAULT_BYTES = 4 * 1024 * 1024; // 4 MiB per stream
const ACCEL_SPEED_MAX_BYTES = 8 * 1024 * 1024; // Hard 8 MiB ceiling per request
const accelPingRateMap = new Map<string, { start: number; count: number }>();
const accelSpeedRateMap = new Map<string, { start: number; count: number }>();

// Reusable 64 KiB pseudo-random incompressible chunk (prevents gzip/brotli from faking speed)
const SPEED_PROBE_CHUNK = (() => {
  const buf = new Uint8Array(64 * 1024);
  let x = 0x9e3779b9;
  for (let i = 0; i < buf.length; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf[i] = x & 0xff;
  }
  return buf;
})();

function isInMemoryRateLimited(
  request: Request,
  bucket: Map<string, { start: number; count: number }>,
  maxPerMin: number,
): boolean {
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const now = Date.now();
  if (bucket.size > 500) {
    for (const [k, v] of bucket.entries()) {
      if (now - v.start >= ACCEL_PING_WINDOW_MS) bucket.delete(k);
    }
  }
  const entry = bucket.get(ip);
  if (!entry || now - entry.start >= ACCEL_PING_WINDOW_MS) {
    bucket.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > maxPerMin;
}

function createSpeedProbeStream(totalBytes: number): ReadableStream<Uint8Array> {
  let remaining = totalBytes;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (remaining <= 0) {
        controller.close();
        return;
      }
      if (remaining >= SPEED_PROBE_CHUNK.byteLength) {
        controller.enqueue(SPEED_PROBE_CHUNK);
        remaining -= SPEED_PROBE_CHUNK.byteLength;
      } else {
        controller.enqueue(SPEED_PROBE_CHUNK.subarray(0, remaining));
        remaining = 0;
      }
    },
  });
}

const app = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const BASE_CSP_DIRECTIVES = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "img-src 'self' data: blob: https://*.tianditu.gov.cn",
  "media-src 'self' blob:",
  "font-src 'self'",
];

function buildCspPolicy(
  env?: Pick<AppBindings, 'TURNSTILE_SITE_KEY'>,
  extraConnectOrigins: readonly string[] = [],
): string {
  const hasTurnstile = Boolean(env?.TURNSTILE_SITE_KEY?.trim());
  const extraSuffix = extraConnectOrigins.length > 0 ? ` ${extraConnectOrigins.join(' ')}` : '';
  const baseDirectives = extraSuffix
    ? BASE_CSP_DIRECTIVES.map((d) => (d.startsWith('media-src ') ? `${d}${extraSuffix}` : d))
    : BASE_CSP_DIRECTIVES;
  const connectBase = hasTurnstile
    ? "connect-src 'self' blob: https://*.tianditu.gov.cn https://challenges.cloudflare.com"
    : "connect-src 'self' blob: https://*.tianditu.gov.cn";
  const directives = [
    ...baseDirectives,
    hasTurnstile
      ? "script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4=' https://challenges.cloudflare.com"
      : "script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4='",
    `${connectBase}${extraSuffix}`,
  ];
  if (hasTurnstile) {
    directives.push("frame-src 'self' https://challenges.cloudflare.com");
  }
  return directives.join('; ');
}

function applySecurityHeaders(
  response: Response,
  request: Request,
  env?: Pick<AppBindings, 'TURNSTILE_SITE_KEY'>,
  extraConnectOrigins: readonly string[] = [],
  corsAllowedOrigin: string | null = null,
): Response {
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  const pathname = new URL(request.url).pathname;
  if (pathname === '/__setup' || pathname.startsWith('/api/')) {
    if (!headers.has('Cache-Control')) {
      headers.set('Cache-Control', 'no-store');
    }
    if (pathname === '/__setup') {
      headers.set('Referrer-Policy', 'no-referrer');
    }
  }
  headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)',
  );
  const isHtmlDoc = (headers.get('content-type') || '').toLowerCase().includes('text/html');
  if (!headers.has('Content-Security-Policy') || (isHtmlDoc && extraConnectOrigins.length > 0)) {
    headers.set('Content-Security-Policy', buildCspPolicy(env, extraConnectOrigins));
  }
  if (isHttpsRequest(request)) {
    headers.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  if (corsAllowedOrigin) {
    applyDownloadCorsHeaders(headers, corsAllowedOrigin);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function getWaitUntil(c: {
  executionCtx: { waitUntil(promise: Promise<unknown>): void };
}): ((p: Promise<unknown>) => void) | undefined {
  try {
    const execCtx = c.executionCtx;
    if (execCtx && typeof execCtx.waitUntil === 'function') {
      return (promise: Promise<unknown>) => execCtx.waitUntil(promise);
    }
  } catch {
    /* Direct app.fetch() in unit tests without ExecutionContext */
  }
  return undefined;
}

app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (
    url.protocol === 'http:' &&
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  ) {
    url.protocol = 'https:';
    return applySecurityHeaders(
      new Response(null, { status: 308, headers: { Location: url.toString() } }),
      c.req.raw,
      c.env,
    );
  }

  const path = url.pathname;
  const accelCfg = await getDownloadAccelConfig(c.env.DB, c.env);
  const activeAccelOrigins = accelCfg.enabled ? accelCfg.origins : [];
  const corsAllowedOrigin = isDownloadAccelCorsPath(path)
    ? isTrustedDownloadCorsOrigin(c.req.header('origin'), c.req.url, c.env, accelCfg.origins)
    : null;

  // Fast-path CORS preflight & edge latency ping for download acceleration nodes (zero D1 reads)
  if (isDownloadAccelCorsPath(path) && c.req.method === 'OPTIONS') {
    const preflightHeaders = new Headers({ 'Cache-Control': 'no-store' });
    applyDownloadCorsHeaders(preflightHeaders, corsAllowedOrigin);
    return new Response(null, { status: 204, headers: preflightHeaders });
  }
  if (path === '/api/gdrive/accel-ping' && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
    if (isInMemoryRateLimited(c.req.raw, accelPingRateMap, ACCEL_PING_MAX_PER_MIN)) {
      return applySecurityHeaders(
        Response.json({ error: '测速请求过于频繁，请稍后再试' }, { status: 429 }),
        c.req.raw,
        c.env,
        activeAccelOrigins,
        corsAllowedOrigin,
      );
    }
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string; country?: string } }).cf;
    const body =
      c.req.method === 'HEAD'
        ? null
        : JSON.stringify({
            ok: true,
            colo: typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
            ts: Date.now(),
          });
    const pingHeaders = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    return applySecurityHeaders(
      new Response(body, { status: 200, headers: pingHeaders }),
      c.req.raw,
      c.env,
      activeAccelOrigins,
      corsAllowedOrigin,
    );
  }
  if (path === '/api/gdrive/accel-speed' && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
    if (isInMemoryRateLimited(c.req.raw, accelSpeedRateMap, ACCEL_SPEED_MAX_PER_MIN)) {
      return applySecurityHeaders(
        Response.json({ error: '测速过于频繁，请稍后再试' }, { status: 429 }),
        c.req.raw,
        c.env,
        activeAccelOrigins,
        corsAllowedOrigin,
      );
    }
    const rawBytes = Number(url.searchParams.get('bytes') ?? ACCEL_SPEED_DEFAULT_BYTES);
    const totalBytes = Number.isFinite(rawBytes)
      ? Math.max(ACCEL_SPEED_MIN_BYTES, Math.min(ACCEL_SPEED_MAX_BYTES, Math.trunc(rawBytes)))
      : ACCEL_SPEED_DEFAULT_BYTES;
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
    const speedHeaders = new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(totalBytes),
      'Cache-Control': 'no-store, no-transform',
      'X-Edge-Colo': typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
    });
    return applySecurityHeaders(
      new Response(c.req.method === 'HEAD' ? null : createSpeedProbeStream(totalBytes), {
        status: 200,
        headers: speedHeaders,
      }),
      c.req.raw,
      c.env,
      activeAccelOrigins,
      corsAllowedOrigin,
    );
  }

  // Zero-D1-blocking fast path for subsequent multi-range chunks (`start > 0`) on warm verified tickets
  if (c.req.method === 'GET' && path.startsWith('/api/gdrive/tickets/') && path.endsWith('/download')) {
    const hotMatch = /^\/api\/gdrive\/tickets\/([A-Za-z0-9_-]{4,64})\/download$/.exec(path);
    if (hotMatch && canUseHotGdriveRangeFastPath(c.req.raw, hotMatch[1]!)) {
      const fastResp = await handleHotGdriveRangeDownload(
        c.req.raw,
        c.env,
        hotMatch[1]!,
        getWaitUntil(c),
      );
      if (fastResp) {
        return applySecurityHeaders(
          fastResp,
          c.req.raw,
          c.env,
          activeAccelOrigins,
          corsAllowedOrigin,
        );
      }
    }
  }

  if (path !== '/__setup' && !path.startsWith('/api/')) {
    if (c.env.ASSETS) {
      const assetRes = await c.env.ASSETS.fetch(c.req.raw);
      const res = applySecurityHeaders(assetRes, c.req.raw, c.env, activeAccelOrigins);
      if (activeAccelOrigins.includes(url.origin.toLowerCase())) {
        const noindexHeaders = new Headers(res.headers);
        noindexHeaders.set('X-Robots-Tag', 'noindex, nofollow');
        return new Response(res.body, {
          status: res.status,
          statusText: res.statusText,
          headers: noindexHeaders,
        });
      }
      return res;
    }
    return applySecurityHeaders(
      c.json({ error: 'Not Found' }, 404),
      c.req.raw,
      c.env,
      activeAccelOrigins,
    );
  }

  await ensureSchema(c.env.DB);
  const costEnv = withCostLimits(c.env);
  c.set('costEnv', costEnv);

  const isAuthBootstrapEscapePath =
    path === '/api/security/auth' ||
    path === '/api/account/me' ||
    path === '/api/account/login';
  const isAdminOnlyPath =
    !isAuthBootstrapEscapePath &&
    (path === '/api/security' ||
      (path.startsWith('/api/security/') && path !== '/api/security/visit') ||
      path === '/api/admin' ||
      path.startsWith('/api/admin/') ||
      path.startsWith('/api/gdrive/admin/') ||
      path === '/api/vault/shares' ||
      /^\/api\/vault\/shares\/[^/]+\/revoke$/.test(path));
  const isCfStatusPoll =
    c.req.method === 'GET' &&
    path === '/api/admin/cloudflare/status' &&
    url.searchParams.get('poll') === '1';

  if (!isAdminOnlyPath) {
    await enforceCloudRequestLimit(costEnv, { allowAdminOverflow: isAuthBootstrapEscapePath });
  }
  if (!costEnv.SESSION_SECRET || costEnv.SESSION_SECRET.length < 32) {
    throw new ApiError('云端安全配置尚未完成', 503);
  }

  if (path === '/__setup') {
    const setupCtx = await beginCloudRequest(c.req.raw, costEnv);
    c.set('cloudCtx', setupCtx);
    await next();
    const finishedSetup = await finishCloudResponse(
      c.req.raw,
      costEnv,
      setupCtx,
      c.res,
      getWaitUntil(c),
    );
    c.res = applySecurityHeaders(finishedSetup, c.req.raw, costEnv);
    return;
  }

  const ctx = await beginCloudRequest(c.req.raw, costEnv);
  c.set('cloudCtx', ctx);
  if (isAdminOnlyPath && !(isCfStatusPoll && ctx.isAdmin)) {
    await enforceCloudRequestLimit(costEnv, { allowAdminOverflow: ctx.isAdmin });
  }
  await authorizeCloudMutation(c.req.raw, ctx);

  const reqStartedAt = Date.now();
  await next();

  const durationMs = Date.now() - reqStartedAt;
  const resStatus = c.res.status;
  if (
    path.startsWith('/api/') &&
    path !== '/api/logs/ingest' &&
    path !== '/api/admin/logs' &&
    (resStatus >= 500 || resStatus === 429 || durationMs >= 2_500)
  ) {
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
    const device = parseDevice(c.req.raw);
    const category = path.startsWith('/api/gdrive')
      ? 'gdrive'
      : path.startsWith('/api/vault')
        ? 'vault'
        : path.startsWith('/api/account') || path.startsWith('/api/security')
          ? 'auth'
          : 'api';
    void writeAppLog(
      costEnv,
      {
        level: resStatus >= 500 ? 'error' : 'warn',
        source: 'server',
        category,
        message:
          resStatus >= 500
            ? `服务端接口错误 (${resStatus}) ${c.req.method} ${path}`
            : resStatus === 429
              ? `触发限流/熔断 (429) ${c.req.method} ${path}`
              : `接口响应较慢 (${durationMs} ms) ${c.req.method} ${path}`,
        path,
        method: c.req.method,
        status: resStatus,
        durationMs,
        visitorId: ctx.visitorId,
        address: ctx.address,
        colo: typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
        host: url.host,
        device: { browser: device.browser, os: device.os, type: device.type },
        meta: {
          range: c.req.header('range') ?? null,
          edgeCache: c.res.headers.get('x-edge-chunk-cache') ?? null,
        },
      },
      getWaitUntil(c),
    );
  }

  const finished = await finishCloudResponse(c.req.raw, costEnv, ctx, c.res, getWaitUntil(c));
  c.res = applySecurityHeaders(finished, c.req.raw, costEnv, activeAccelOrigins, corsAllowedOrigin);
});

app.route('/', authRoutes);
app.route('/', accountRoutes);
app.route('/', projectsRoutes);
app.route('/', arcadeRoutes);
app.route('/', arenaRoutes);
app.route('/', sandstormRoutes);
app.route('/', userFeaturesRoutes);
app.route('/', plannerRoutes);
app.route('/', selectionRoutes);
app.route('/', tripsRoutes);
app.route('/', socialRoutes);
app.route('/', inboxRoutes);
app.route('/', logsRoutes);
app.route('/', p2pSignalRoutes);
app.route('/', universeRoutes);
app.route('/', capsulesRoutes);
app.route('/', yearbookRoutes);
app.route('/', exhibitionsRoutes);
app.route('/api/admin/cloudflare', cloudflareRoutes);
app.route('/api/admin', adminRoutes);
app.route('/', atlasRoutes);
app.route('/api/vault', vaultRoutes);
app.route('/api/gdrive', gdriveRoutes);
app.route('/api/clipboard', clipboardRoutes);

app.all('/api/*', (c) => {
  return c.json({ error: '未找到接口' }, 404);
});

app.onError(async (error, c) => {
  const known = error instanceof ApiError || error instanceof CloudSecurityError;
  const status = known ? error.status : 503;
  const message = known ? error.message : '云端服务暂时无法完成请求，请稍后重试';
  let response: Response = Response.json({ error: message }, { status });

  const path = new URL(c.req.url).pathname;
  if (!known) {
    const errObj = error instanceof Error ? error : null;
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'unhandled_worker_error',
        method: c.req.method,
        path,
        name: errObj?.name ?? 'UnknownError',
        message: errObj?.message ?? String(error),
        stack: errObj?.stack ?? null,
      }),
    );
  }
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  if (path.startsWith('/api/') && path !== '/api/logs/ingest') {
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
    const device = parseDevice(c.req.raw);
    const errObj = error instanceof Error ? error : null;
    const category = path.startsWith('/api/gdrive')
      ? 'gdrive'
      : path.startsWith('/api/vault')
        ? 'vault'
        : path.startsWith('/api/account') || path.startsWith('/api/security')
          ? 'auth'
          : 'api';
    void writeAppLog(
      costEnv ?? c.env,
      {
        level: status >= 500 || !known ? 'error' : 'warn',
        source: 'server',
        category,
        message: `${status} ${message}`,
        path,
        method: c.req.method,
        status,
        visitorId: ctx?.visitorId ?? '',
        address: ctx?.address ?? c.req.header('cf-connecting-ip') ?? '',
        colo: typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
        host: new URL(c.req.url).host,
        device: { browser: device.browser, os: device.os, type: device.type },
        meta: {
          known,
          errorName: errObj?.name ?? 'Error',
          ...(status >= 500 && errObj?.stack ? { stack: errObj.stack.slice(0, 600) } : {}),
        },
      },
      getWaitUntil(c),
    );
  }
  if (path.startsWith('/api/') && costEnv && ctx) {
    try {
      response = await finishCloudResponse(c.req.raw, costEnv, ctx, response, getWaitUntil(c));
    } catch {
      response = Response.json({ error: '云端服务额度或存储暂不可用，请稍后重试' }, { status: 503 });
    }
  }
  let activeAccelOrigins: readonly string[] = [];
  let corsAllowedOrigin: string | null = null;
  if (isDownloadAccelCorsPath(path)) {
    const accelCfg = await getDownloadAccelConfig((costEnv ?? c.env).DB, costEnv ?? c.env).catch(
      () => null,
    );
    if (accelCfg) {
      activeAccelOrigins = accelCfg.enabled ? accelCfg.origins : [];
      corsAllowedOrigin = isTrustedDownloadCorsOrigin(
        c.req.header('origin'),
        c.req.url,
        costEnv ?? c.env,
        accelCfg.origins,
      );
    }
  }
  return applySecurityHeaders(
    response,
    c.req.raw,
    costEnv ?? c.env,
    activeAccelOrigins,
    corsAllowedOrigin,
  );
});

export default app;
