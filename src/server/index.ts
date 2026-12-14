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
} from './middleware/security';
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
import { gdriveRoutes } from './routes/gdrive';
import { inboxRoutes } from './routes/inbox';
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

function buildCspPolicy(env?: Pick<AppBindings, 'TURNSTILE_SITE_KEY'>): string {
  const hasTurnstile = Boolean(env?.TURNSTILE_SITE_KEY?.trim());
  const directives = [
    ...BASE_CSP_DIRECTIVES,
    hasTurnstile
      ? "script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4=' https://challenges.cloudflare.com"
      : "script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4='",
    hasTurnstile
      ? "connect-src 'self' blob: https://*.tianditu.gov.cn https://challenges.cloudflare.com"
      : "connect-src 'self' blob: https://*.tianditu.gov.cn",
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
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', buildCspPolicy(env));
  }
  if (isHttpsRequest(request)) {
    headers.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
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
  if (path !== '/__setup' && !path.startsWith('/api/')) {
    if (c.env.ASSETS) {
      const assetRes = await c.env.ASSETS.fetch(c.req.raw);
      return applySecurityHeaders(assetRes, c.req.raw, c.env);
    }
    return applySecurityHeaders(c.json({ error: 'Not Found' }, 404), c.req.raw, c.env);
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

  await next();

  const finished = await finishCloudResponse(c.req.raw, costEnv, ctx, c.res, getWaitUntil(c));
  c.res = applySecurityHeaders(finished, c.req.raw, costEnv);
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
  if (path.startsWith('/api/') && costEnv && ctx) {
    try {
      response = await finishCloudResponse(c.req.raw, costEnv, ctx, response, getWaitUntil(c));
    } catch {
      response = Response.json({ error: '云端服务额度或存储暂不可用，请稍后重试' }, { status: 503 });
    }
  }
  return applySecurityHeaders(response, c.req.raw, costEnv ?? c.env);
});

export default app;
