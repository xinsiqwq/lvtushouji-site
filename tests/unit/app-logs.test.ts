import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AdminLogsResponse } from '../../src/shared/log-types';
import { sanitizeLogMeta } from '../../src/server/lib/app-logger';
import { clearLogIngestRatesForTests } from '../../src/server/routes/logs';
import type { AppBindings } from '../../src/server/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';

function extractCookies(headers: Headers): string {
  return headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
}

async function setupAdmin(): Promise<{ cookies: string; csrfToken: string }> {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'logs-admin-password-123' }),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as { csrfToken: string };
  return { cookies: extractCookies(res.headers), csrfToken: json.csrfToken };
}

describe('Site-wide diagnostic logging (app_logs)', () => {
  beforeEach(async () => {
    clearLogIngestRatesForTests();
    await resetTestDatabase(env.DB);
  });

  it('redacts sensitive fields deeply in sanitizeLogMeta and bounds depth/length', () => {
    const cleaned = sanitizeLogMeta({
      host: 'dl1.lvtushouji.dpdns.org',
      password: 'super-secret-password',
      passcode: 'GVSW7M',
      csrfToken: 'tok_123',
      nested: {
        authorization: 'Bearer xyz',
        cookie: 'sid=abc',
        private_key: '-----BEGIN PRIVATE KEY-----',
        recoveryCode: 'RC-9999',
        speedKBps: 14,
        tooDeep: { level3: { level4: 'should-truncate' } },
      },
      longText: 'x'.repeat(800),
    });

    expect(cleaned.host).toBe('dl1.lvtushouji.dpdns.org');
    expect(cleaned.password).toBe('[redacted]');
    expect(cleaned.passcode).toBe('[redacted]');
    expect(cleaned.csrfToken).toBe('[redacted]');
    const nested = cleaned.nested as Record<string, unknown>;
    expect(nested.authorization).toBe('[redacted]');
    expect(nested.cookie).toBe('[redacted]');
    expect(nested.private_key).toBe('[redacted]');
    expect(nested.recoveryCode).toBe('[redacted]');
    expect(nested.speedKBps).toBe(14);
    expect((nested.tooDeep as Record<string, unknown>).level3).toBe('[truncated]');
    expect((cleaned.longText as string).length).toBe(500);
  });

  it('ingests public same-origin client logs, rejects cross-origin calls, and enforces rate limits', async () => {
    // Cross-origin POST must be blocked by authorizeCloudMutation
    const crossOriginRes = await SELF.fetch(`${ORIGIN}/api/logs/ingest`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        items: [{ level: 'warn', category: 'download', message: 'cross origin attempt' }],
      }),
    });
    expect(crossOriginRes.status).toBe(403);

    // Same-origin ingest succeeds without admin session or CSRF header
    const ingestRes = await SELF.fetch(`${ORIGIN}/api/logs/ingest`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/134.0.0.0 Mobile Safari/537.36',
      },
      body: JSON.stringify({
        items: [
          {
            level: 'warn',
            category: 'download',
            message: 'dl1 节点掉速触发切换',
            path: '/vault?tab=gdrive',
            host: 'dl1.lvtushouji.dpdns.org',
            durationMs: 4200,
            meta: {
              speedBps: 18400,
              passcode: 'SHOULD_BE_REDACTED',
              colo: 'HKG',
            },
          },
          {
            level: 'error',
            category: 'runtime',
            message: 'Uncaught TypeError: demo failure',
            path: '/atlas',
          },
          {
            level: 'info',
            category: 'general',
            message: '   ', // blank message skipped
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);
    const ingestJson = (await ingestRes.json()) as { ok: boolean; accepted: number };
    expect(ingestJson).toEqual({ ok: true, accepted: 2 });

    // Unauthenticated admin log read must return 401
    const unauthAdmin = await SELF.fetch(`${ORIGIN}/api/admin/logs`);
    expect(unauthAdmin.status).toBe(401);

    // Setup admin and query logs with filters
    const admin = await setupAdmin();
    const listRes = await SELF.fetch(`${ORIGIN}/api/admin/logs?source=client&limit=50`, {
      headers: { cookie: admin.cookies },
    });
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as AdminLogsResponse;
    expect(listData.items.length).toBe(2);
    expect(listData.summary.client24h).toBeGreaterThanOrEqual(2);
    expect(listData.summary.errors24h).toBeGreaterThanOrEqual(1);
    expect(listData.summary.warns24h).toBeGreaterThanOrEqual(1);

    const downloadEntry = listData.items.find((item) => item.category === 'download');
    expect(downloadEntry).toBeDefined();
    expect(downloadEntry?.host).toBe(new URL(ORIGIN).host);
    expect(downloadEntry?.meta.reportedHost).toBe('dl1.lvtushouji.dpdns.org');
    expect(downloadEntry?.meta.passcode).toBe('[redacted]');
    expect(downloadEntry?.meta.colo).toBe('HKG');
    expect(downloadEntry?.durationMs).toBe(4200);

    // Filter by keyword q
    const searchRes = await SELF.fetch(
      `${ORIGIN}/api/admin/logs?q=${encodeURIComponent('dl1.lvtushouji.dpdns.org')}`,
      { headers: { cookie: admin.cookies } },
    );
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as AdminLogsResponse;
    expect(searchData.items.length).toBe(1);
    expect(searchData.items[0]?.category).toBe('download');

    // Rate limit enforcement after 10 anonymous batches/min
    for (let i = 0; i < 9; i += 1) {
      const okRes = await SELF.fetch(`${ORIGIN}/api/logs/ingest`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ items: [] }),
      });
      expect(okRes.status).toBe(200);
    }
    const limitedRes = await SELF.fetch(`${ORIGIN}/api/logs/ingest`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    expect(limitedRes.status).toBe(429);
  });

  it('supports JSON export, server-side error auto-logging, and admin log deletion', async () => {
    const admin = await setupAdmin();

    // Trigger an expected API error (e.g. invalid share redeem) which app.onError records automatically
    const badRedeem = await SELF.fetch(`${ORIGIN}/api/gdrive/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: 'NOPE99' }),
    });
    expect(badRedeem.status).toBeGreaterThanOrEqual(400);

    // Wait briefly for waitUntil/async persistence and verify server-side log landed
    const serverLogsRes = await SELF.fetch(`${ORIGIN}/api/admin/logs?source=server&category=gdrive`, {
      headers: { cookie: admin.cookies },
    });
    expect(serverLogsRes.status).toBe(200);
    const serverLogs = (await serverLogsRes.json()) as AdminLogsResponse;
    expect(serverLogs.items.length).toBeGreaterThanOrEqual(1);
    expect(serverLogs.items[0]?.path).toBe('/api/gdrive/redeem');

    // Export JSON bundle
    const exportRes = await SELF.fetch(`${ORIGIN}/api/admin/logs/export`, {
      headers: { cookie: admin.cookies },
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-disposition')).toContain('lvtushouji-logs-');
    const exported = (await exportRes.json()) as { count: number; logs: unknown[] };
    expect(exported.count).toBeGreaterThanOrEqual(1);
    expect(exported.logs.length).toBe(exported.count);

    // Clear all logs
    const clearRes = await SELF.fetch(`${ORIGIN}/api/admin/logs`, {
      method: 'DELETE',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
      },
    });
    expect(clearRes.status).toBe(200);
    const clearJson = (await clearRes.json()) as { ok: boolean; deleted: number };
    expect(clearJson.ok).toBe(true);
    expect(clearJson.deleted).toBeGreaterThanOrEqual(1);

    const afterClear = await SELF.fetch(`${ORIGIN}/api/admin/logs`, {
      headers: { cookie: admin.cookies },
    });
    const afterData = (await afterClear.json()) as AdminLogsResponse;
    expect(afterData.items.length).toBe(0);
    expect(afterData.summary.total).toBe(0);
  });

  it('accepts trusted CloudFront full-site mirror origin (cn.lvtushouji.dpdns.org)', async () => {
    const mirrorRes = await SELF.fetch(`${ORIGIN}/api/logs/ingest`, {
      method: 'POST',
      headers: {
        origin: 'https://cn.lvtushouji.dpdns.org',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        items: [{ level: 'info', category: 'general', message: 'mirror origin check' }],
      }),
    });
    expect(mirrorRes.status).toBe(200);
    expect(await mirrorRes.json()).toEqual({ ok: true, accepted: 1 });
  });
});
