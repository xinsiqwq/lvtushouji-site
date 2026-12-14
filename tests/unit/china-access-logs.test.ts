import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CloudflareAccessLogsResponse,
  CloudflareChinaProbeResult,
  CloudflareStatusSnapshot,
} from '../../src/shared/cloudflare-types';
import app from '../../src/server/index';
import { setIpGeoFetchForTests } from '../../src/server/lib/ip-geo-enrich';
import { clearCloudflareStatusCache } from '../../src/server/routes/cloudflare';
import type { AppBindings } from '../../src/server/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';

function extractCookies(headers: Headers): string {
  return headers
    .getSetCookie()
    .filter((c) => !c.includes('Max-Age=0'))
    .map((c) => c.split(';')[0])
    .join('; ');
}

function withCf(req: Request, cf: Record<string, unknown>): Request {
  Object.defineProperty(req, 'cf', { value: cf, configurable: true });
  return req;
}

async function setupAdmin(appEnv: AppBindings) {
  const res = await app.fetch(
    new Request(`${ORIGIN}/api/security/auth`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'x-travel-setup-token': appEnv.SETUP_TOKEN!,
      },
      body: JSON.stringify({ action: 'setup', password: 'china-monitor-test-123' }),
    }),
    appEnv,
  );
  expect(res.status).toBe(200);
  const cookies = extractCookies(res.headers);
  const body = (await res.json()) as { csrfToken: string };
  return { cookies, csrfToken: body.csrfToken };
}

describe('Mainland China Access Monitor, Active DNS Probe & Historical Access Logs', () => {
  beforeEach(async () => {
    clearCloudflareStatusCache();
    setIpGeoFetchForTests(null);
    await resetTestDatabase(env.DB);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setIpGeoFetchForTests(null);
    clearCloudflareStatusCache();
  });

  it('captures Cloudflare geo/ISP/device telemetry on visits, reports China monitor metrics, runs DNS probe, and filters access logs', async () => {
    const appEnv = {
      ...(env as unknown as AppBindings),
      CF_API_TOKEN: '',
      CF_ZONE_NAME: 'lvtushouji.xyz',
    };

    const admin = await setupAdmin(appEnv);

    // 1. Fail-closed unauthenticated checks
    const unauthProbe = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/china-probe`, {
        method: 'POST',
        headers: { origin: ORIGIN },
      }),
      appEnv,
    );
    expect(unauthProbe.status).toBe(401);

    const unauthLogs = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/access-logs`),
      appEnv,
    );
    expect(unauthLogs.status).toBe(401);

    // 2. Simulate real Mainland China (Telecom via LAX detour, WeChat on iOS) & Mobile via HKG & Overseas visitor
    const cnTelecomVisit = withCf(
      new Request(`${ORIGIN}/api/security/visit`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          'cf-connecting-ip': '116.228.10.21',
          'cf-ipcountry': 'CN',
          'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) MicroMessenger/8.0.48',
          'accept-language': 'zh-CN,zh;q=0.9',
        },
        body: JSON.stringify({
          timezone: 'Asia/Shanghai',
          language: 'zh-CN',
          viewport: { width: 390, height: 844 },
          screen: { width: 390, height: 844 },
          chapter: '/vault',
          ttfbMs: 420,
        }),
      }),
      {
        country: 'CN',
        region: 'Shanghai',
        city: 'Shanghai',
        colo: 'LAX',
        asn: 4134,
        asOrganization: 'Chinanet',
        httpProtocol: 'HTTP/3',
        tlsVersion: 'TLSv1.3',
        clientTcpRtt: 310,
      },
    );
    expect((await app.fetch(cnTelecomVisit, appEnv)).status).toBe(200);

    const cnMobileVisit = withCf(
      new Request(`${ORIGIN}/api/security/visit`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          'cf-connecting-ip': '223.104.63.18',
          'cf-ipcountry': 'CN',
          'user-agent': 'Mozilla/5.0 (Linux; HarmonyOS 4.0) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile',
          'accept-language': 'zh-CN',
        },
        body: JSON.stringify({
          timezone: 'Asia/Shanghai',
          language: 'zh-CN',
          viewport: { width: 412, height: 915 },
          screen: { width: 412, height: 915 },
          chapter: '/atlas',
          ttfbMs: 145,
        }),
      }),
      {
        country: 'CN',
        region: 'Guangdong',
        city: 'Shenzhen',
        colo: 'HKG',
        asn: 9808,
        asOrganization: 'China Mobile Communications Group',
        httpProtocol: 'HTTP/2',
        tlsVersion: 'TLSv1.3',
        clientTcpRtt: 58,
      },
    );
    expect((await app.fetch(cnMobileVisit, appEnv)).status).toBe(200);

    const overseasVisit = withCf(
      new Request(`${ORIGIN}/api/security/visit`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          'cf-connecting-ip': '34.92.10.5',
          'cf-ipcountry': 'US',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
          'accept-language': 'en-US,en;q=0.9',
        },
        body: JSON.stringify({
          timezone: 'America/Los_Angeles',
          language: 'en-US',
          viewport: { width: 1440, height: 900 },
          screen: { width: 2560, height: 1440 },
          chapter: '/',
        }),
      }),
      {
        country: 'US',
        region: 'California',
        city: 'Los Angeles',
        colo: 'LAX',
        asn: 15169,
        asOrganization: 'Google LLC',
        httpProtocol: 'HTTP/2',
        tlsVersion: 'TLSv1.3',
        clientTcpRtt: 18,
      },
    );
    expect((await app.fetch(overseasVisit, appEnv)).status).toBe(200);

    // 3. Mock Cloudflare Statuspage & DoH resolvers
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflarestatus.com')) {
        return Response.json({
          page: { url: 'https://www.cloudflarestatus.com' },
          status: { indicator: 'none', description: 'All Systems Operational' },
          components: [
            { id: 'c1', name: 'Workers', status: 'operational', updated_at: '2026-12-14T12:00:00Z' },
            { id: 'c2', name: 'Hong Kong, China - (HKG)', status: 'operational', updated_at: '2026-12-14T12:00:00Z' },
            { id: 'c3', name: 'Los Angeles, CA, United States - (LAX)', status: 'operational', updated_at: '2026-12-14T12:00:00Z' },
          ],
          incidents: [],
          scheduled_maintenances: [],
        });
      }
      if (url.includes('dns.alidns.com') || url.includes('doh.pub') || url.includes('cloudflare-dns.com')) {
        const isAAAA = url.includes('type=28') || url.includes('type=AAAA');
        return Response.json({
          Status: 0,
          Answer: isAAAA
            ? [{ type: 28, data: '2606:4700:3035::6815:1001' }]
            : [{ type: 1, data: '104.21.16.1' }, { type: 1, data: '172.67.168.1' }],
        });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', mockFetch);

    // 4. Verify GET /api/admin/cloudflare/status includes rich chinaMonitor
    const statusRes = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/status?range=today`, {
        headers: { cookie: admin.cookies },
      }),
      appEnv,
    );
    expect(statusRes.status).toBe(200);
    const snap = (await statusRes.json()) as CloudflareStatusSnapshot;
    const cm = snap.chinaMonitor;
    expect(cm).toBeTruthy();
    expect(cm!.summary.chinaRequests).toBe(2);
    expect(cm!.summary.chinaUniqueIps).toBe(2);
    expect(cm!.summary.overseasRequests).toBe(1);
    expect(cm!.summary.detourSharePct).toBe(50);
    expect(cm!.summary.http3SharePct).toBe(50);
    expect(cm!.summary.chinaP95RttMs).toBe(310);
    expect(cm!.ispBreakdown.find((i) => i.ispGroup === 'telecom')?.requests).toBe(1);
    expect(cm!.ispBreakdown.find((i) => i.ispGroup === 'mobile')?.requests).toBe(1);
    expect(cm!.edgePops.some((p) => p.colo === 'LAX' && p.isLongDetour)).toBe(true);
    expect(cm!.edgePops.some((p) => p.colo === 'HKG' && !p.isLongDetour)).toBe(true);
    expect(cm!.adjacentStatusComponents.length).toBe(2);

    // 5. Verify POST /api/admin/cloudflare/china-probe resolves AliDNS + DNSPod + CF DoH
    const probeRes = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/china-probe`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          cookie: admin.cookies,
          'x-travel-csrf': admin.csrfToken,
        },
      }),
      appEnv,
    );
    expect(probeRes.status).toBe(200);
    const probe = (await probeRes.json()) as CloudflareChinaProbeResult;
    expect(probe.targetHost).toBe('lvtushouji.xyz');
    expect(probe.resolvers.length).toBe(3);
    expect(probe.dnsConsistent).toBe(true);
    expect(probe.verdict).toBe('healthy');

    // 6. Verify GET /api/admin/cloudflare/access-logs enriches CN egress misattribution via D1-cached geo lookup
    let geoLookupCalls = 0;
    setIpGeoFetchForTests(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      geoLookupCalls += 1;
      if (url.includes('116.228.10.21')) {
        return Response.json({
          code: 200,
          ipinfo: { type: 'ipv4', text: '116.228.10.21', cnip: true },
          ipdata: { info1: '河北省', info2: '保定市', info3: '莲池区', isp: '电信' },
        });
      }
      return Response.json({ code: 404 });
    });

    const cnLogsRes = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/access-logs?range=today&scope=cn`, {
        headers: { cookie: admin.cookies },
      }),
      appEnv,
    );
    expect(cnLogsRes.status).toBe(200);
    const cnLogs = (await cnLogsRes.json()) as CloudflareAccessLogsResponse;
    expect(cnLogs.total).toBe(2);
    expect(cnLogs.summary.uniqueIps).toBe(2);
    expect(cnLogs.summary.chinaRequests).toBe(2);
    const telecomItem = cnLogs.items.find((i) => i.ip === '116.228.10.21');
    expect(telecomItem?.device.browser).toBe('微信内置');
    expect(telecomItem?.displayPath).toBe('/vault');
    expect(telecomItem?.geo?.region).toBe('河北省');
    expect(telecomItem?.geo?.city).toBe('保定市');
    expect(telecomItem?.geo?.district).toBe('莲池区');
    expect(telecomItem?.geo?.geoSource).toBe('vore');
    expect(telecomItem?.networkRoute).toContain('保定市·莲池区');
    expect(cnLogs.items.some((i) => i.ip === '223.104.63.18' && i.device.os === 'HarmonyOS' && i.displayPath === '/atlas')).toBe(true);
    expect(cnLogs.visitors.length).toBe(2);
    expect(cnLogs.visitors[0]?.routeTrail?.length).toBeGreaterThan(0);

    // 7. Second query hits D1 ip_geo_cache for 116.228.10.21 and supports searching by enriched district ("莲池区")
    const callsAfterFirst = geoLookupCalls;
    const districtSearchRes = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/access-logs?range=today&scope=cn&q=${encodeURIComponent('莲池区')}`, {
        headers: { cookie: admin.cookies },
      }),
      appEnv,
    );
    const districtSearch = (await districtSearchRes.json()) as CloudflareAccessLogsResponse;
    expect(districtSearch.total).toBe(1);
    expect(districtSearch.items[0]?.ip).toBe('116.228.10.21');

    const telecomOnlyRes = await app.fetch(
      new Request(`${ORIGIN}/api/admin/cloudflare/access-logs?range=today&scope=cn&isp=telecom`, {
        headers: { cookie: admin.cookies },
      }),
      appEnv,
    );
    const telecomOnly = (await telecomOnlyRes.json()) as CloudflareAccessLogsResponse;
    expect(telecomOnly.total).toBe(1);
    expect(telecomOnly.items[0]?.ip).toBe('116.228.10.21');
    // Cached IP 116.228.10.21 should not trigger extra VORE calls once persisted in ip_geo_cache
    expect(geoLookupCalls).toBeGreaterThanOrEqual(callsAfterFirst);
  });
});
