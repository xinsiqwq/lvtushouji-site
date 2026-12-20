import { Hono } from 'hono';
import {
  clientAddress,
  countRateLimit,
  formatCookie,
  handleCloudSecurity,
  hmacHex,
  isHttpsRequest,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const authRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const SETUP_IP_LIMIT = 10;
const SETUP_WINDOW_MS = 15 * 60_000;

authRoutes.on(['GET', 'POST'], '/__setup', async (c) => {
  const ip = clientAddress(c.req.raw);
  const db = c.get('costEnv')?.DB ?? c.env.DB;
  if (await countRateLimit({ DB: db }, `setup:ip:${ip}`, SETUP_WINDOW_MS, SETUP_IP_LIMIT)) {
    return c.json(
      { error: '初始化请求过于频繁，请 15 分钟后重试' },
      429,
      { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    );
  }

  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (new URL(c.req.url).search) return c.json({ error: '请直接访问 /__setup' }, 403, headers);
  if (c.req.method === 'GET') {
    return c.html(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>管理员初始化</title><h1>管理员初始化</h1>
      <form method="post" action="/__setup" autocomplete="off">
      <label>初始化令牌或临时码 <input name="token" type="password" required maxlength="512" autocomplete="off"></label>
      <button type="submit">继续</button></form></html>`, 200, headers);
  }
  if (c.req.header('Origin') !== new URL(c.req.url).origin ||
      c.req.header('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    return c.json({ error: '请使用本站初始化表单' }, 403, headers);
  }
  const token = new URLSearchParams(await c.req.text()).get('token') || '';
  const expected = c.env.SETUP_TOKEN || '';
  const [expiry, signature] = token.split('.');
  const ttl = Number(expiry) - Date.now();
  const matches = expected.length >= 32 && (
    await timingSafeEqualText(token, expected) ||
    (/^\d{13}\.[a-f0-9]{64}$/.test(token) && ttl > 0 && ttl <= 180_000 &&
      await timingSafeEqualText(signature, await hmacHex(expected, `setup-code:${expiry}`)))
  );
  const existingPassword = await db.prepare(
    "SELECT value FROM security_settings WHERE key='password'",
  ).first();

  if (!matches || existingPassword) {
    return c.json(
      { error: '初始化链接无效或已使用' },
      403,
      { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    );
  }

  const expires = Date.now() + 600_000;
  const grant = await hmacHex(expected, `setup-cookie:${c.get('cloudCtx').visitorId}:${expires}`);
  c.get('cloudCtx').cookies.push(formatCookie('travel_setup', `${expires}.${grant}`, 600, isHttpsRequest(c.req.raw)));
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/admin',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
});

authRoutes.all('/api/security', async (c) => {
  const response = await handleCloudSecurity(c.req.raw, c.get('costEnv'), c.get('cloudCtx'));
  return response ?? c.json({ error: '未找到接口' }, 404);
});

authRoutes.all('/api/security/*', async (c) => {
  const response = await handleCloudSecurity(c.req.raw, c.get('costEnv'), c.get('cloudCtx'));
  return response ?? c.json({ error: '未找到接口' }, 404);
});
