import orphanCounts from '../../scripts/check-orphans.sql?raw';
import { Hono } from 'hono';
import { ApiError } from '../shared/errors';
import { ensureSchema } from './db/schema';
import { enforceCloudRequestLimit, withCostLimits } from './middleware/cost-limits';
import {
  authorizeCloudMutation,
  allowsMirrorCache,
  beginCloudRequest,
  CloudSecurityError,
  cookieValue,
  countRateLimit,
  finishCloudResponse,
  isHttpsRequest,
  parseDevice,
  resolveClientAddress,
  USER_SESSION_COOKIE_NAME,
} from './middleware/security';
import { classifyApiLogCategory, writeAppLog } from './lib/app-logger';
import {
  applyDownloadCorsHeaders,
  getDownloadAccelConfig,
  isDownloadAccelCorsPath,
  isTrustedDownloadCorsOrigin,
  resolveTrustedMirrorOrigin,
} from './lib/download-accel';
import { VPS_LIVE_STREAM_URL } from './lib/vps-agent';
import { accountRoutes } from './routes/account';
import { adminRoutes, readSiteSettings } from './routes/admin';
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
import { sandstormFeedbackRoutes } from './routes/sandstorm-feedback';
import { selectionRoutes } from './routes/selection';
import { socialRoutes } from './routes/social';
import { tripsRoutes } from './routes/trips';
import { universeRoutes } from './routes/universe';
import { userFeaturesRoutes } from './routes/user-features';
import { vaultRoutes } from './routes/vault';
import { sweepVpsMonitor, vpsRoutes } from './routes/vps';
import { yearbookRoutes } from './routes/yearbook';
import { sweepSecurity } from './middleware/security';
import { sweepAppLogs } from './lib/app-logger';
import type { AppBindings, AppVariables } from './types';

export { ArenaRoomDO } from './arena/ArenaRoomDO';

const ACCEL_PING_WINDOW_MS = 60_000;
const ACCEL_PING_MAX_PER_MIN = 60;
const ACCEL_SPEED_MAX_PER_MIN = 20;
const ACCEL_SPEED_MIN_BYTES = 64 * 1024;
const ACCEL_SPEED_DEFAULT_BYTES = 1 * 1024 * 1024; // 1 MiB per stream
const ACCEL_SPEED_MAX_BYTES = 2 * 1024 * 1024; // Hard 2 MiB ceiling per request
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

const VPS_LIVE_STREAM_ORIGIN = new URL(VPS_LIVE_STREAM_URL).origin;

function buildCspPolicy(
  env?: Pick<AppBindings, 'TURNSTILE_SITE_KEY'>,
  extraConnectOrigins: readonly string[] = [],
  allowLocalWs = false,
  extraConnectOnlyOrigins: readonly string[] = [],
): string {
  const hasTurnstile = Boolean(env?.TURNSTILE_SITE_KEY?.trim());
  const mediaSuffix = extraConnectOrigins.length > 0 ? ` ${extraConnectOrigins.join(' ')}` : '';
  const mergedConnectOrigins =
    extraConnectOnlyOrigins.length > 0
      ? [...new Set([...extraConnectOrigins, ...extraConnectOnlyOrigins])]
      : extraConnectOrigins;
  const connectSuffix =
    mergedConnectOrigins.length > 0 ? ` ${mergedConnectOrigins.join(' ')}` : '';
  const baseDirectives = mediaSuffix
    ? BASE_CSP_DIRECTIVES.map((d) => (d.startsWith('media-src ') ? `${d}${mediaSuffix}` : d))
    : BASE_CSP_DIRECTIVES;
  // Explicitly allow wss: (and ws: on loopback dev) so Safari/WebKit never blocks Sandstorm WS upgrades,
  // placed after challenges.cloudflare.com to preserve V5.1 CSP directive prefix contracts.
  const wsDirectives = allowLocalWs ? ' wss: ws:' : ' wss:';
  const connectBase = hasTurnstile
    ? `connect-src 'self' blob: https://*.tianditu.gov.cn https://challenges.cloudflare.com${wsDirectives}`
    : `connect-src 'self' blob: https://*.tianditu.gov.cn${wsDirectives}`;
  const directives = [
    ...baseDirectives,
    hasTurnstile
      ? "script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4=' https://challenges.cloudflare.com"
      : "script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4='",
    `${connectBase}${connectSuffix}`,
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
  extraConnectOnlyOrigins: readonly string[] = [],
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
  const parsedReqUrl = new URL(request.url);
  const pathname = parsedReqUrl.pathname;
  const allowLocalWs =
    parsedReqUrl.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(parsedReqUrl.hostname);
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
    'camera=(), microphone=(self), payment=(), usb=(), geolocation=(self)',
  );
  const isHtmlDoc = (headers.get('content-type') || '').toLowerCase().includes('text/html');
  if (!headers.has('Content-Security-Policy') || isHtmlDoc) {
    headers.set(
      'Content-Security-Policy',
      buildCspPolicy(env, extraConnectOrigins, allowLocalWs, extraConnectOnlyOrigins),
    );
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
  const startedAt = Date.now();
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
  const isApiOrSetup = path === '/__setup' || path.startsWith('/api/');
  const isAccelCors = isDownloadAccelCorsPath(path);
  let activeAccelOrigins: readonly string[] = [];
  let corsAllowedOrigin: string | null = null;

  // Only read download-accel config on accel CORS paths or non-API HTML routes (never pre-schema on unrelated API calls)
  if (isAccelCors) {
    const accelCfg = await getDownloadAccelConfig(c.env.DB, c.env);
    activeAccelOrigins = accelCfg.enabled ? accelCfg.origins : [];
    corsAllowedOrigin = isTrustedDownloadCorsOrigin(
      c.req.header('origin'),
      c.req.url,
      c.env,
      accelCfg.origins,
    );
  }

  // Fast-path CORS preflight & edge latency ping for download acceleration nodes (zero D1 reads)
  if (isAccelCors && c.req.method === 'OPTIONS') {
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
    await ensureSchema(c.env.DB);
    await enforceCloudRequestLimit(c.env);
    const resolvedAddr = await resolveClientAddress(c.req.raw, c.env).catch(() => ({
      address: '127.0.0.1',
      addressSource: 'signed-proxy' as const,
      isSharedMirrorEgress: false,
    }));
    if (!resolvedAddr.isSharedMirrorEgress) {
      const blocked = await c.env.DB.prepare(
        "SELECT id FROM security_blocks WHERE type='ip' AND value=? LIMIT 1",
      )
        .bind(resolvedAddr.address)
        .first<{ id: string }>();
      if (blocked) {
        return applySecurityHeaders(
          Response.json({ error: '此访问已被限制' }, { status: 403 }),
          c.req.raw,
          c.env,
          activeAccelOrigins,
          corsAllowedOrigin,
        );
      }
    }
    const hasSessionOrTicket = Boolean(
      cookieValue(c.req.raw, USER_SESSION_COOKIE_NAME) ||
        cookieValue(c.req.raw, 'travel_session') ||
        (url.searchParams.get('ticket') || '').trim().length >= 8,
    );
    const d1SpeedLimit = hasSessionOrTicket ? 24 : 12;
    const speedLimitKey = resolvedAddr.isSharedMirrorEgress
      ? `accel:speed:mirror:${cookieValue(c.req.raw, 'travel_visitor').slice(0, 32) || resolvedAddr.address}`
      : `accel:speed:ip:${resolvedAddr.address}`;
    const d1Exceeded = await countRateLimit(c.env, speedLimitKey, 60_000, d1SpeedLimit);
    if (d1Exceeded || isInMemoryRateLimited(c.req.raw, accelSpeedRateMap, ACCEL_SPEED_MAX_PER_MIN)) {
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

  // Fast path for subsequent multi-range chunks (`start > 0`) on warm verified tickets
  // (still executes 0-lock read-only D1 revocation & blocklist verification before Edge Cache / upstream)
  if (c.req.method === 'GET' && path.startsWith('/api/gdrive/tickets/') && path.endsWith('/download')) {
    const hotMatch = /^\/api\/gdrive\/tickets\/([A-Za-z0-9_-]{4,64})\/download$/.exec(path);
    if (hotMatch && canUseHotGdriveRangeFastPath(c.req.raw, hotMatch[1]!)) {
      await ensureSchema(c.env.DB);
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

  if (path === '/christmas' || path.startsWith('/christmas/')) {
    await ensureSchema(c.env.DB);
    const settings = await readSiteSettings(c.env.DB);
    if (settings.christmasEnabled !== true) {
      return new Response(null, { status: 302, headers: { Location: '/', 'Cache-Control': 'no-store' } });
    }
  }

  if (!isApiOrSetup) {
    if (c.env.ASSETS) {
      const assetRes = await c.env.ASSETS.fetch(c.req.raw);
      let extraConnectOnlyOrigins: readonly string[] = [];
      if (assetRes.headers.get('content-type')?.toLowerCase().includes('text/html')) {
        const config = await getDownloadAccelConfig(c.env.DB, c.env);
        activeAccelOrigins = config.enabled ? config.origins : [];
        const hasVpsLiveToken = (c.env.VPS_AGENT_TOKEN?.trim().length ?? 0) >= 32;
        const isAdminHtml = path === '/admin' || path.startsWith('/admin/');
        const isStandaloneSubApp =
          path === '/sandstorm' ||
          path.startsWith('/sandstorm/') ||
          path === '/stellarium' ||
          path.startsWith('/stellarium/');
        // React Router SPA navigation (and the SW-cached `/` shell) retains the initial document CSP
        // when navigating to `/admin`, so allow VPS live SSE in connect-src on SPA HTML routes.
        if (isAdminHtml || (hasVpsLiveToken && !isStandaloneSubApp)) {
          extraConnectOnlyOrigins = [VPS_LIVE_STREAM_ORIGIN];
        }
      }
      const res = applySecurityHeaders(
        assetRes,
        c.req.raw,
        c.env,
        activeAccelOrigins,
        null,
        extraConnectOnlyOrigins,
      );
      const isAccelOrMirrorHost =
        activeAccelOrigins.includes(url.origin.toLowerCase()) ||
        Boolean(await resolveTrustedMirrorOrigin(c.req.raw, c.env));
      if (isAccelOrMirrorHost) {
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

  const batchQuota = c.req.method === 'GET' && ['/api/projects', '/api/library', '/api/home'].includes(path);
  const quotaStart = Date.now();
  if (!isAdminOnlyPath && !batchQuota) {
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

  const securityStart = Date.now();
  const ctx = await beginCloudRequest(c.req.raw, costEnv, batchQuota);
  c.set('cloudCtx', ctx);
  if (isAdminOnlyPath && !(isCfStatusPoll && ctx.isAdmin)) {
    await enforceCloudRequestLimit(costEnv, { allowAdminOverflow: ctx.isAdmin });
  }
  await authorizeCloudMutation(c.req.raw, ctx);

  const reqStartedAt = Date.now();
  const requestId = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  await next();

  const durationMs = Date.now() - reqStartedAt;
  const resStatus = c.res.status;
  const methodUpper = c.req.method.toUpperCase();
  const isLogSelfPath =
    path === '/api/logs/ingest' ||
    (path === '/api/performance/sample' && resStatus < 400) ||
    path === '/api/vps/agent/sync' ||
    path.startsWith('/api/admin/logs');
  const isNoisyAnonProbe =
    (resStatus === 401 && (path === '/api/account/me' || path === '/api/security/auth')) ||
    (methodUpper === 'POST' && path === '/api/security/visit' && resStatus < 400);
  const isWriteSuccess =
    resStatus >= 200 &&
    resStatus < 300 &&
    (methodUpper === 'POST' ||
      methodUpper === 'PUT' ||
      methodUpper === 'PATCH' ||
      methodUpper === 'DELETE');
  const shouldAuditLog =
    path.startsWith('/api/') &&
    !isLogSelfPath &&
    !isNoisyAnonProbe &&
    (resStatus >= 400 || durationMs >= 2_500 || isWriteSuccess);

  if (shouldAuditLog) {
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
    const device = parseDevice(c.req.raw);
    const category = classifyApiLogCategory(path);
    const level =
      resStatus >= 500
        ? 'error'
        : resStatus >= 400 || durationMs >= 2_500
          ? 'warn'
          : 'info';
    const message =
      resStatus >= 500
        ? `服务端接口错误 (${resStatus}) ${methodUpper} ${path}`
        : resStatus === 429
          ? `触发限流/熔断 (429) ${methodUpper} ${path}`
          : resStatus >= 400
            ? `接口请求被拒 (${resStatus}) ${methodUpper} ${path}`
            : durationMs >= 2_500
              ? `接口响应较慢 (${durationMs} ms) ${methodUpper} ${path}`
              : `业务写操作成功 (${resStatus}) ${methodUpper} ${path}`;
    void writeAppLog(
      costEnv,
      {
        level,
        source: 'server',
        category,
        message,
        path,
        method: methodUpper,
        status: resStatus,
        durationMs,
        requestId,
        visitorId: ctx.visitorId,
        address: ctx.address,
        colo: typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
        host: url.host,
        device: { browser: device.browser, os: device.os, type: device.type },
        meta: {
          userId: ctx.user?.id ?? null,
          isAdmin: ctx.isAdmin,
          range: c.req.header('range') ?? null,
          edgeCache: c.res.headers.get('x-edge-chunk-cache') ?? null,
        },
      },
      getWaitUntil(c),
    );
  }

  const finished = await finishCloudResponse(c.req.raw, costEnv, ctx, c.res, getWaitUntil(c));
  if (finished.status !== 101) {
    const total = Date.now() - startedAt;
    finished.headers.set('Server-Timing', [
      batchQuota ? 'quota;desc="included in security"' : `quota;dur=${securityStart - quotaStart}`,
      `security;dur=${reqStartedAt - securityStart}`, `handler;dur=${durationMs}`, `total;dur=${total}`,
    ].join(', '));
    if (allowsMirrorCache(ctx) && finished.status === 200 && !ctx.authenticated && !ctx.user &&
        finished.headers.get('content-type')?.includes('application/json') &&
        !c.res.headers.has('set-cookie') && ctx.cookies.every(value => value.startsWith('travel_visitor='))) {
      // Hono merges the original response headers when assigning c.res.
      c.res.headers.delete('Cache-Control');
      finished.headers.delete('set-cookie');
      finished.headers.set('X-Lvt-Public', '1');
      finished.headers.set('Cache-Control', 'public, max-age=0, s-maxage=20, must-revalidate');
    }
  }
  c.res = applySecurityHeaders(finished, c.req.raw, costEnv, activeAccelOrigins, corsAllowedOrigin);
});

app.route('/', authRoutes);
app.route('/', accountRoutes);
app.route('/', projectsRoutes);
app.route('/', arcadeRoutes);
app.route('/', arenaRoutes);
app.route('/', sandstormRoutes);
app.route('/', sandstormFeedbackRoutes);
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
app.route('/', vpsRoutes);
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
  const errorCode = error instanceof CloudSecurityError ? error.code : undefined;
  const extraHeaders = error instanceof CloudSecurityError ? error.headers : undefined;
  let response: Response = Response.json(
    errorCode ? { error: message, code: errorCode } : { error: message },
    { status, ...(extraHeaders ? { headers: extraHeaders } : {}) },
  );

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
  const isNoisyAnon401 =
    status === 401 && (path === '/api/account/me' || path === '/api/security/auth');
  if (
    path.startsWith('/api/') &&
    path !== '/api/logs/ingest' &&
    !path.startsWith('/api/admin/logs') &&
    !isNoisyAnon401
  ) {
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
    const device = parseDevice(c.req.raw);
    const errObj = error instanceof Error ? error : null;
    const category = classifyApiLogCategory(path);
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
          ...(errorCode ? { code: errorCode } : {}),
          userId: ctx?.user?.id ?? null,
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


export default Object.assign(app, {
  async scheduled(_event: ScheduledController, env: AppBindings) {
    await ensureSchema(env.DB);
    const now = Date.now();
    await sweepSecurity(env, now);
    await sweepAppLogs(env.DB, now);
    await sweepVpsMonitor(env, now).catch(() => {
      /* Monitoring must never break the maintenance cron */
    });
    const counts = await env.DB.prepare(orphanCounts).first<Record<string, number>>();
    if (counts && Object.values(counts).some(count => count > 0)) {
      console.warn('Orphaned records detected', counts);
    }
  },
});
