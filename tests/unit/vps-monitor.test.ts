import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import app from '../../src/server/index';
import { clearDownloadAccelCacheForTests } from '../../src/server/lib/download-accel';
import { ipInCidrs, isValidIpOrCidr, parseCidr } from '../../src/server/lib/ip-cidr';
import { setIpGeoFetchForTests } from '../../src/server/lib/ip-geo-enrich';
import {
  appendHistory,
  buildAgentView,
  buildHistoryPoint,
  computeVpsAlerts,
  DEFAULT_SITE_LIMITS,
  DEFAULT_VPS_CONFIG,
  parseStoredDaily,
  parseVpsCommand,
  sanitizeAgentReport,
  sanitizeDeviceAliases,
  sanitizeProxyDevices,
  sanitizeSiteLimits,
  sanitizeVpsConfig,
  updateDailyHistory,
  validateProxyDeviceInput,
  VPS_DAILY_MAX_DAYS,
  VPS_LIVE_DEVICE_URL,
  VPS_LIVE_STREAM_URL,
} from '../../src/server/lib/vps-agent';
import type { AppBindings } from '../../src/server/types';
import type {
  VpsAgentConfig,
  VpsAgentReport,
  VpsDailyPoint,
  VpsDeviceAlias,
  VpsDeviceExportTokenResponse,
  VpsDirectSyncTrigger,
  VpsIpGeoSummary,
  VpsLiveTokenResponse,
  VpsProxyDeviceSpec,
  VpsStatusResponse,
} from '../../src/shared/vps-types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const adminPassword = 'vps-monitor-admin-password-2026';
const AGENT_TOKEN = 'agent-token-0123456789abcdef0123456789abcdef';

async function setupAdmin() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'vps-monitor-admin-password-2026' }),
  });
  expect(res.status).toBe(200);
  const cookies = res.headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
  const json = (await res.json()) as { csrfToken: string };
  return { cookies, csrfToken: json.csrfToken };
}

function adminHeaders(auth: { cookies: string; csrfToken: string }) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    'content-type': 'application/json',
  };
}

function sampleReport(overrides: Partial<VpsAgentReport> = {}): Record<string, unknown> {
  return {
    agentVersion: '1.0.0',
    host: {
      hostname: 'edge-1',
      uptimeSec: 86_400,
      load1: 0.2,
      load5: 0.1,
      load15: 0.1,
      cpuPct: 12,
      memTotalMb: 961,
      memUsedMb: 300,
      swapUsedMb: 0,
      diskTotalGb: 20,
      diskUsedGb: 4,
      netRxBps: 1000,
      netTxBps: 2000,
    },
    traffic: { monthRxGb: 1, monthTxGb: 2, monthTotalGb: 3, todayTotalGb: 0.5 },
    nginx: {
      active: true,
      activeConns: 4,
      certDaysLeft: 80,
      window: {
        seconds: 60,
        requests: 120,
        s2xx: 100,
        s3xx: 5,
        s4xx: 10,
        s5xx: 5,
        blocked: 3,
        limited: 1,
        cacheHit: 60,
        cacheMiss: 20,
        bytesOut: 1_000_000,
        topIps: [{ key: '203.0.113.9', count: 50, bad: 2 }],
        topPaths: [{ key: '/assets/a.js', count: 40 }],
      },
    },
    proxy: {
      installed: true,
      active: true,
      port: 8443,
      established: 2,
      uniqueIps: 1,
      monthUpGb: 0.1,
      monthDownGb: 0.4,
      todayGb: 0.05,
      suspendedByCap: false,
      blockTorrent: true,
    },
    firewall: {
      ufwActive: true,
      guardRules: 2,
      bans: [
        { ip: '198.51.100.7', reason: 'auto', source: 'auto', until: new Date(Date.now() + 60_000).toISOString() },
      ],
      sshFailures: 3,
      sshTopIps: [],
    },
    applied: {
      configHash: 'abc',
      appliedAt: new Date().toISOString(),
      controlEnabled: true,
      localControlAllowed: true,
      errors: [],
    },
    commandResults: [],
    ...overrides,
  };
}

async function agentSync(
  report: Record<string, unknown>,
  token = AGENT_TOKEN,
  ts = Date.now(),
  nonce = crypto.randomUUID().replaceAll('-', ''),
) {
  return SELF.fetch(`${ORIGIN}/api/vps/agent/sync`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'cf-connecting-ip': '38.34.4.202',
    },
    body: JSON.stringify({ ts, nonce, report }),
  });
}

describe('IP / CIDR helpers', () => {
  it('parses and matches IPv4, IPv6 and mapped addresses', () => {
    expect(parseCidr('10.0.0.0/8')).toMatchObject({ version: 4, bits: 8 });
    expect(parseCidr('1.2.3.4')).toMatchObject({ version: 4, bits: 32 });
    expect(parseCidr('2001:db8::/32')).toMatchObject({ version: 6, bits: 32 });
    expect(isValidIpOrCidr('300.1.1.1')).toBe(false);
    expect(isValidIpOrCidr('1.2.3.4/33')).toBe(false);
    expect(isValidIpOrCidr('not-an-ip')).toBe(false);
    expect(ipInCidrs('192.168.1.77', ['192.168.1.0/24'])).toBe(true);
    expect(ipInCidrs('192.168.2.77', ['192.168.1.0/24'])).toBe(false);
    expect(ipInCidrs('::ffff:192.168.1.5', ['192.168.1.0/24'])).toBe(true);
    expect(ipInCidrs('2001:db8:1::1', ['2001:db8::/32'])).toBe(true);
    expect(ipInCidrs('2001:db9::1', ['2001:db8::/32'])).toBe(false);
    expect(ipInCidrs('8.8.8.8', [])).toBe(false);
  });
});

describe('VPS config / limits validation', () => {
  it('merges partial updates and rejects out-of-range or unsafe values', () => {
    const next = sanitizeVpsConfig({ edge: { apiRatePerSec: 50 }, proxy: { monthlyCapGb: 800 } }, DEFAULT_VPS_CONFIG);
    expect(next.edge.apiRatePerSec).toBe(50);
    expect(next.edge.apiBurst).toBe(DEFAULT_VPS_CONFIG.edge.apiBurst);
    expect(next.proxy.monthlyCapGb).toBe(800);

    expect(() => sanitizeVpsConfig({ syncIntervalSec: 5 }, DEFAULT_VPS_CONFIG)).toThrow();
    expect(() => sanitizeVpsConfig({ edge: { apiRatePerSec: 0 } }, DEFAULT_VPS_CONFIG)).toThrow();
    expect(() => sanitizeVpsConfig({ edge: { downloadRateKBps: 10 } }, DEFAULT_VPS_CONFIG)).toThrow();
    expect(() => sanitizeVpsConfig({ edge: { extraBlockedIps: ['2001:db8::1'] } }, DEFAULT_VPS_CONFIG)).toThrow();
    expect(() => sanitizeVpsConfig({ proxy: { allowedCidrs: ['bogus'] } }, DEFAULT_VPS_CONFIG)).toThrow();
    // Anything that could break out of an nginx string is refused.
    expect(() =>
      sanitizeVpsConfig({ edge: { extraBlockedPaths: ['x"; return 200; #'] } }, DEFAULT_VPS_CONFIG),
    ).toThrow();
    expect(() => sanitizeVpsConfig({ proxy: { enabled: 'yes' } }, DEFAULT_VPS_CONFIG)).toThrow();
  });

  it('validates site limits and deduplicates entries', () => {
    const next = sanitizeSiteLimits(
      {
        mutationsPerMinute: 30,
        blockedUserAgents: ['sqlmap', 'SQLMAP', 'python-requests'],
        blockedCountries: ['ru', 'RU', 'kp'],
        adminAllowedCidrs: ['203.0.113.0/24'],
      },
      DEFAULT_SITE_LIMITS,
    );
    expect(next.blockedUserAgents).toEqual(['sqlmap', 'python-requests']);
    expect(next.blockedCountries).toEqual(['RU', 'KP']);
    expect(() => sanitizeSiteLimits({ mutationsPerMinute: 2 }, DEFAULT_SITE_LIMITS)).toThrow();
    expect(() => sanitizeSiteLimits({ blockedCountries: ['USA'] }, DEFAULT_SITE_LIMITS)).toThrow();
    expect(() => sanitizeSiteLimits({ adminAllowedCidrs: ['nope'] }, DEFAULT_SITE_LIMITS)).toThrow();
  });

  it('only accepts whitelisted operator commands', () => {
    expect(parseVpsCommand({ command: 'purge_cache' })).toEqual({ command: 'purge_cache' });
    expect(parseVpsCommand({ command: 'vacuum_journal' })).toEqual({ command: 'vacuum_journal' });
    expect(parseVpsCommand({ command: 'restart_hysteria' })).toEqual({ command: 'restart_hysteria' });
    expect(parseVpsCommand({ command: 'unban', arg: '198.51.100.7' })).toEqual({
      command: 'unban',
      arg: '198.51.100.7',
    });
    expect(() => parseVpsCommand({ command: 'unban', arg: 'rm -rf /' })).toThrow();
    expect(() => parseVpsCommand({ command: 'reboot' })).toThrow();
    expect(() => parseVpsCommand({ command: 'bash -c id' })).toThrow();
  });

  it('only pushes IPv4 site blocks to the agent and honours the sync toggle', async () => {
    const limits = { ...DEFAULT_SITE_LIMITS, blockedUserAgents: ['sqlmap'] };
    const view = await buildAgentView(DEFAULT_VPS_CONFIG, limits, ['198.51.100.1', '2001:db8::1', '203.0.113.0/24']);
    expect(view.blockedIps).toEqual(['198.51.100.1', '203.0.113.0/24']);
    expect(view.blockedUserAgents).toEqual(['sqlmap']);
    expect(view.configHash).toMatch(/^[a-f0-9]{16}$/);

    const off = structuredClone(DEFAULT_VPS_CONFIG);
    off.edge.syncSiteBlocklist = false;
    const offView = await buildAgentView(off, limits, ['198.51.100.1']);
    expect(offView.blockedIps).toEqual([]);
    expect(offView.blockedUserAgents).toEqual([]);
    expect(offView.configHash).not.toBe(view.configHash);
  });
});

describe('report sanitising, history and alerts', () => {
  it('clamps hostile numbers and drops invalid ban entries', () => {
    const now = Date.now();
    const raw = sampleReport();
    (raw.host as Record<string, unknown>).cpuPct = 9_999;
    (raw.host as Record<string, unknown>).memUsedMb = -5;
    (raw.firewall as Record<string, unknown>).bans = [
      { ip: 'not-an-ip', reason: 'x', source: 'auto', until: new Date().toISOString() },
      { ip: '198.51.100.7', reason: 'y'.repeat(500), source: 'weird', until: 'nonsense' },
    ];
    const report = sanitizeAgentReport(raw, now);
    expect(report.host.cpuPct).toBe(100);
    expect(report.host.memUsedMb).toBe(0);
    expect(report.firewall.bans).toHaveLength(1);
    expect(report.firewall.bans[0]!.source).toBe('auto');
    expect(report.firewall.bans[0]!.reason.length).toBe(80);
    expect(() => sanitizeAgentReport('oops', now)).toThrow();
  });

  it('downsamples history to one point per interval and caps its length', () => {
    const report = sanitizeAgentReport(sampleReport(), 1_000_000);
    const p1 = buildHistoryPoint(report, 1_000_000);
    expect(p1.hit).toBe(75);
    expect(p1.rps).toBe(2);

    // cacheExpired counts toward cacheable requests (60 / (60 + 20 + 20) = 60%)
    const expiredRaw = sampleReport();
    ((expiredRaw.nginx as Record<string, unknown>).window as Record<string, unknown>).cacheExpired = 20;
    const pExp = buildHistoryPoint(sanitizeAgentReport(expiredRaw, 1_000_000), 1_000_000);
    expect(pExp.hit).toBe(60);
    let history = appendHistory([], p1, 60);
    history = appendHistory(history, { ...p1, t: p1.t + 30_000 }, 60);
    expect(history).toHaveLength(1);
    history = appendHistory(history, { ...p1, t: p1.t + 60_000 }, 60);
    expect(history).toHaveLength(1);
    expect(history[0]?.samples).toBe(3);
    history = appendHistory(history, { ...p1, t: p1.t + 300_000 }, 60);
    expect(history).toHaveLength(2);
    let big = history;
    for (let i = 0; i < 400; i += 1) big = appendHistory(big, { ...p1, t: p1.t + (i + 2) * 300_000 }, 600);
    expect(big.length).toBe(288);
  });

  it('raises offline, disk, quota, proxy-down and cert alerts', () => {
    const now = Date.now();
    const base = sanitizeAgentReport(sampleReport(), now);
    const ok = computeVpsAlerts({
      report: base,
      receivedAtMs: now,
      config: DEFAULT_VPS_CONFIG,
      tokenConfigured: true,
      now,
    });
    expect(ok.filter((a) => a.level !== 'info')).toEqual([]);

    const stale = computeVpsAlerts({
      report: base,
      receivedAtMs: now - 20 * 60_000,
      config: DEFAULT_VPS_CONFIG,
      tokenConfigured: true,
      now,
    });
    expect(stale.map((a) => a.id)).toContain('offline');

    const bad = structuredClone(base);
    bad.host.diskUsedGb = 19;
    bad.traffic = { monthRxGb: 500, monthTxGb: 500, monthTotalGb: 1000, todayTotalGb: 1 };
    bad.proxy.active = false;
    bad.nginx.certDaysLeft = 5;
    bad.firewall.ufwActive = false;
    const ids = computeVpsAlerts({
      report: bad,
      receivedAtMs: now,
      config: DEFAULT_VPS_CONFIG,
      tokenConfigured: true,
      now,
    }).map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(['disk', 'quota', 'proxy-down', 'cert', 'ufw']));

    const none = computeVpsAlerts({
      report: null,
      receivedAtMs: null,
      config: DEFAULT_VPS_CONFIG,
      tokenConfigured: false,
      now,
    });
    expect(none.map((a) => a.id)).toEqual(['no-token', 'no-report']);
  });
});

describe('VPS agent + admin routes', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('aggregates sampled navigation timings by device, without URL fields or missing-value bias', async () => {
    const auth = await setupAdmin();
    const submit = (sample: Record<string, unknown>, headers = {}) =>
      SELF.fetch(ORIGIN + '/api/performance/sample', {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ group: 'mobile', ttfb: 100, ...sample }),
      });
    expect((await submit({ url: '/private' })).status).toBe(400);
    expect((await submit({ fcp: -1 })).status).toBe(400);
    expect((await submit({}, { origin: 'https://example.com' })).status).toBe(403);
    expect((await submit({}, { dnt: '1' })).status).toBe(204);
    expect((await submit({ api: 500 })).status).toBe(204);
    expect((await submit({ ttfb: 200 })).status).toBe(204);
    expect((await submit({ group: 'desktop', ttfb: 20 })).status).toBe(204);
    const response = await SELF.fetch(ORIGIN + '/api/admin/vps', { headers: adminHeaders(auth) });
    expect(response.status).toBe(200);
    const data = (await response.json()) as VpsStatusResponse;
    expect(data.performance?.samples).toEqual([
      { group: 'mobile', count: 2, averages: { ttfb: 150, api: 500 } },
      { group: 'desktop', count: 1, averages: { ttfb: 20 } },
    ]);
    expect(data.performance?.dayCalls).toBeGreaterThan(0);
  });

  it('authenticates the agent, stores reports and serves them to the admin console', async () => {
    const unauth = await SELF.fetch(`${ORIGIN}/api/vps/agent/sync`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ ts: Date.now(), report: sampleReport() }),
    });
    expect(unauth.status).toBe(401);
    expect((await agentSync(sampleReport(), 'wrong-token-0123456789abcdef0123456789abcdef')).status).toBe(401);
    expect((await agentSync(sampleReport(), AGENT_TOKEN, Date.now() - 3_600_000)).status).toBe(400);

    const good = await agentSync(sampleReport());
    expect(good.status).toBe(200);
    const payload = (await good.json()) as {
      ok: boolean;
      view: { configHash: string; syncIntervalSec: number; edge: { apiRatePerSec: number } };
      commands: unknown[];
    };
    expect(payload.ok).toBe(true);
    expect(payload.view.syncIntervalSec).toBe(180);
    expect(payload.view.edge.apiRatePerSec).toBe(20);
    expect(payload.commands).toEqual([]);

    // Heartbeats must never pollute visitor / audit tables.
    const events = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM security_events WHERE data LIKE '%/api/vps/agent/sync%' AND status=200",
    ).first<{ c: number }>();
    expect(events?.c).toBe(0);
    const rejected = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM security_events WHERE data LIKE '%/api/vps/agent/sync%' AND status=401",
    ).first<{ c: number }>();
    expect(rejected?.c).toBeGreaterThan(0);

    expect((await SELF.fetch(`${ORIGIN}/api/admin/vps`)).status).toBe(401);
    const auth = await setupAdmin();
    const statusRes = await SELF.fetch(`${ORIGIN}/api/admin/vps`, { headers: adminHeaders(auth) });
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as VpsStatusResponse;
    expect(status.agentTokenConfigured).toBe(true);
    expect(status.latest?.report.host.hostname).toBe('edge-1');
    expect(status.latest?.report.firewall.bans[0]!.ip).toBe('198.51.100.7');
    expect(status.history).toHaveLength(1);
    expect(status.alerts.filter((a) => a.level !== 'info')).toEqual([]);
  });

  it('rejects replayed heartbeats and adjusts sync for active admins and quota pressure', async () => {
    const nonce = 'a'.repeat(32);
    const sync = () => agentSync(sampleReport(), AGENT_TOKEN, Date.now(), nonce);
    expect((await sync()).status).toBe(200);
    expect((await sync()).status).toBe(409);
    const auth = await setupAdmin();
    await SELF.fetch(ORIGIN + '/api/admin/vps?watch=1', { headers: adminHeaders(auth) });
    expect(await (await agentSync(sampleReport())).json()).toMatchObject({
      view: { controlEnabled: false, syncIntervalSec: 60 },
    });
    await env.DB.prepare('UPDATE usage_limits SET value=16500 WHERE key=?')
      .bind('api-requests:day:' + new Date().toISOString().slice(0, 10))
      .run();
    expect(await (await agentSync(sampleReport())).json()).toMatchObject({ view: { syncIntervalSec: 600 } });
  });

  it('pins the agent to a bind IP when configured', async () => {
    const auth = await setupAdmin();
    const put = await SELF.fetch(`${ORIGIN}/api/admin/vps/config`, {
      method: 'PUT',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, agentBindIp: '203.0.113.50', edge: { apiRatePerSec: 33 } }),
    });
    expect(put.status).toBe(200);
    expect((await agentSync(sampleReport())).status).toBe(403);

    await SELF.fetch(`${ORIGIN}/api/admin/vps/config`, {
      method: 'PUT',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, agentBindIp: '38.34.4.202' }),
    });
    const ok = await agentSync(sampleReport());
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { view: { edge: { apiRatePerSec: number } } };
    expect(body.view.edge.apiRatePerSec).toBe(33);
  });

  it('rejects invalid config over the API', async () => {
    const auth = await setupAdmin();
    const res = await SELF.fetch(`${ORIGIN}/api/admin/vps/config`, {
      method: 'PUT',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, proxy: { allowedCidrs: ['evil; rm'] } }),
    });
    expect(res.status).toBe(400);
  });

  it('queues operator commands, retries until acknowledged and records the result', async () => {
    const auth = await setupAdmin();
    const bad = await SELF.fetch(`${ORIGIN}/api/admin/vps/commands`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, command: 'reboot' }),
    });
    expect(bad.status).toBe(400);

    const send = (path: string, payload: Record<string, unknown>) =>
      SELF.fetch(ORIGIN + '/api/admin/vps/' + path, {
        method: path === 'config' ? 'PUT' : 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify(payload),
      });
    expect((await send('commands', { adminPassword, command: 'unban', arg: '198.51.100.7' })).status).toBe(403);
    expect((await send('config', { adminPassword: 'bad', controlEnabled: true })).status).toBe(403);
    expect((await send('config', { adminPassword, controlEnabled: true })).status).toBe(200);
    const queued = await SELF.fetch(`${ORIGIN}/api/admin/vps/commands`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, command: 'unban', arg: '198.51.100.7' }),
    });
    expect(queued.status).toBe(200);
    const { command } = (await queued.json()) as { command: { id: string } };

    const first = (await (await agentSync(sampleReport())).json()) as {
      commands: Array<{ id: string; command: string; arg?: string }>;
    };
    expect(first.commands).toEqual([
      { expiresAt: expect.any(String), id: command.id, command: 'unban', arg: '198.51.100.7' },
    ]);
    const second = (await (await agentSync(sampleReport())).json()) as { commands: unknown[] };
    expect(second.commands).toEqual(first.commands);

    await agentSync(sampleReport({ commandResults: [{ id: command.id, ok: true, message: '已解除' }] }));
    const status = (await (
      await SELF.fetch(`${ORIGIN}/api/admin/vps`, { headers: adminHeaders(auth) })
    ).json()) as VpsStatusResponse;
    expect(status.commands[0]).toMatchObject({ id: command.id, status: 'done', message: '已解除' });
  });

  it('keeps concurrent commands independent and cancels expired or disabled work', async () => {
    const auth = await setupAdmin();
    const control = (controlEnabled: boolean) =>
      SELF.fetch(ORIGIN + '/api/admin/vps/config', {
        method: 'PUT',
        headers: adminHeaders(auth),
        body: JSON.stringify({ adminPassword, controlEnabled }),
      });
    expect((await control(true)).status).toBe(200);
    const submit = async (command: string) => {
      const res = await SELF.fetch(ORIGIN + '/api/admin/vps/commands', {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ adminPassword, command }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { command: { id: string } }).command.id;
    };
    const [old, live] = await Promise.all([submit('restart_nginx'), submit('renew_cert')]);
    await env.DB.prepare(
      "UPDATE admin_settings SET data=json_set(data,'$.expiresAt','2000-01-01T00:00:00Z') WHERE key=?",
    )
      .bind('vps:commands:' + old)
      .run();
    expect(await (await agentSync(sampleReport())).json()).toMatchObject({ commands: [{ id: live }] });
    expect((await control(false)).status).toBe(200);
    expect((await control(true)).status).toBe(200);
    expect(await (await agentSync(sampleReport())).json()).toMatchObject({ commands: [] });
    const status = (await (
      await SELF.fetch(ORIGIN + '/api/admin/vps', { headers: adminHeaders(auth) })
    ).json()) as VpsStatusResponse;
    expect(status.commands.map((r) => r.status)).toEqual(['failed', 'failed']);
    expect(JSON.stringify(status)).not.toContain(adminPassword);
  });

  it('pushes site-blocked IPs and user agents to the agent view', async () => {
    const auth = await setupAdmin();
    await env.DB.prepare(
      "INSERT INTO security_blocks(id,type,value,reason,created_at) VALUES ('b1','ip','198.51.100.99','test',?)",
    )
      .bind(Date.now())
      .run();
    await SELF.fetch(`${ORIGIN}/api/admin/vps/site-limits`, {
      method: 'PUT',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, blockedUserAgents: ['sqlmap'] }),
    });
    const body = (await (await agentSync(sampleReport())).json()) as {
      view: { blockedIps: string[]; blockedUserAgents: string[] };
    };
    expect(body.view.blockedIps).toEqual(['198.51.100.99']);
    expect(body.view.blockedUserAgents).toEqual(['sqlmap']);
  });
});

describe('site custom security limits enforcement', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  async function saveLimits(
    auth: { cookies: string; csrfToken: string },
    limits: Record<string, unknown>,
    ip?: string,
  ) {
    return SELF.fetch(`${ORIGIN}/api/admin/vps/site-limits`, {
      method: 'PUT',
      headers: { ...adminHeaders(auth), ...(ip ? { 'cf-connecting-ip': ip } : {}) },
      body: JSON.stringify({ ...limits, adminPassword }),
    });
  }

  it('refuses to save an admin allow-list that would lock the current admin out', async () => {
    const auth = await setupAdmin();
    const res = await saveLimits(auth, { adminAllowedCidrs: ['203.0.113.0/24'] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('锁');
  });

  it('restricts admin APIs to the allow-list but keeps login endpoints reachable', async () => {
    const auth = await setupAdmin();
    const saved = await saveLimits(auth, { adminAllowedCidrs: ['127.0.0.1'] }, '127.0.0.1');
    expect(saved.status).toBe(200);

    const allowed = await SELF.fetch(`${ORIGIN}/api/admin/vps`, {
      headers: { ...adminHeaders(auth), 'cf-connecting-ip': '127.0.0.1' },
    });
    expect(allowed.status).toBe(200);

    const denied = await SELF.fetch(`${ORIGIN}/api/admin/vps`, {
      headers: { ...adminHeaders(auth), 'cf-connecting-ip': '198.51.100.20' },
    });
    expect(denied.status).toBe(403);

    // Visitors on other IPs can still reach public pages and the auth bootstrap probe.
    const me = await SELF.fetch(`${ORIGIN}/api/account/me`, { headers: { 'cf-connecting-ip': '198.51.100.20' } });
    expect(me.status).not.toBe(403);
    const lib = await SELF.fetch(`${ORIGIN}/api/library`, { headers: { 'cf-connecting-ip': '198.51.100.20' } });
    expect(lib.status).toBe(200);
  });

  it('blocks configured user agents for visitors but never for the admin', async () => {
    const auth = await setupAdmin();
    await saveLimits(auth, { blockedUserAgents: ['badbot'] });

    const blocked = await SELF.fetch(`${ORIGIN}/api/library`, { headers: { 'user-agent': 'Mozilla/5.0 BadBot/2.1' } });
    expect(blocked.status).toBe(403);
    const normal = await SELF.fetch(`${ORIGIN}/api/library`, { headers: { 'user-agent': 'Mozilla/5.0 Chrome/130' } });
    expect(normal.status).toBe(200);
    const adminWithBadUa = await SELF.fetch(`${ORIGIN}/api/admin/vps`, {
      headers: { ...adminHeaders(auth), 'user-agent': 'BadBot' },
    });
    expect(adminWithBadUa.status).toBe(200);
  });

  it('rate limits write requests per visitor', async () => {
    const auth = await setupAdmin();
    await saveLimits(auth, { mutationsPerMinute: 5 });
    let cookie = '';
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/account/login`, {
        method: 'POST',
        headers: { cookie, origin: ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.31' },
        body: JSON.stringify({ username: 'nobody', password: 'wrong-password-123' }),
      });
      if (!i) {
        cookie =
          res.headers
            .getSetCookie()
            .find((c: string) => c.startsWith('travel_visitor='))
            ?.split(';')[0] ?? '';
        expect(cookie).toBeTruthy();
      }
      if (i >= 5) expect(await res.text()).toContain('写入请求过于频繁');
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });
});

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const buf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Plan C telemetry sanitization, daily rollups, live token & Admin CSP', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    clearDownloadAccelCacheForTests();
  });

  it('sanitizes Plan C optional report fields with clamping/filtering and preserves backward compatibility', () => {
    const now = Date.UTC(2026, 11, 25, 10, 0, 0);

    // 1) Backward compatibility: omitted Plan C fields stay omitted
    const legacy = sanitizeAgentReport(sampleReport(), now);
    expect('cacheDirMb' in legacy.host).toBe(false);
    expect('journalMb' in legacy.host).toBe(false);
    expect(legacy.traffic && 'yesterdayTotalGb' in legacy.traffic).toBe(false);
    expect(legacy.traffic && 'projectedMonthGb' in legacy.traffic).toBe(false);
    expect('cacheBypass' in legacy.nginx.window).toBe(false);
    expect('cacheExpired' in legacy.nginx.window).toBe(false);
    expect('inbounds' in legacy.proxy).toBe(false);
    expect('services' in legacy).toBe(false);
    expect('recentErrors' in legacy).toBe(false);

    // 2) Full Plan C payload with hostile / edge values
    const raw = sampleReport();
    Object.assign(raw.host as Record<string, unknown>, {
      cacheDirMb: -42,
      journalMb: 999_999_999,
    });
    Object.assign(raw.traffic as Record<string, unknown>, {
      yesterdayTotalGb: 12.3456,
      projectedMonthGb: 99_999_999,
    });
    Object.assign((raw.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      cacheBypass: -3,
      cacheExpired: 45,
    });
    Object.assign(raw.proxy as Record<string, unknown>, {
      inbounds: [
        {
          tag: 'trojan-ws-443',
          label: 'Trojan WS · 443',
          port: 443,
          established: 3,
          upBps: -10,
          downBps: 500_000,
          todayGb: 0.42,
          monthUpGb: 1.5,
          monthDownGb: 8.25,
        },
        {
          tag: 'vless-reality-8443',
          label: '',
          port: 99999,
          established: 2,
          upBps: 2e15,
          downBps: 1000,
          todayGb: 0.1,
          monthUpGb: 0.2,
          monthDownGb: 0.3,
        },
        { tag: '', label: 'missing-tag', port: 443 },
        ...Array.from({ length: 10 }, (_, i) => ({
          tag: `extra-${i}`,
          label: `Extra ${i}`,
          port: 1000 + i,
          established: 0,
          upBps: 0,
          downBps: 0,
          todayGb: 0,
          monthUpGb: 0,
          monthDownGb: 0,
        })),
      ],
    });
    raw.services = [
      { name: 'nginx', active: true, restarts: 0, memoryMb: 42.567 },
      { name: 'lvt-agent', active: true, restarts: 2.9, memoryMb: -10 },
      { name: 'bad service; rm -rf /', active: true, restarts: 0 },
      { name: '../etc/passwd', active: true, restarts: 0 },
      { name: 'svc@invalid!', active: true, restarts: 0 },
      { name: '', active: true, restarts: 0 },
      { name: 'vnstat', active: false, restarts: -5 },
    ];
    raw.recentErrors = [
      {
        service: 'nginx',
        at: '2026-12-25T09:50:00Z',
        message: `err\u0007\n${'x'.repeat(300)}`,
      },
      { service: '', at: '2026-12-25T09:51:00Z', message: 'missing service' },
      { service: 'xray', at: '2026-12-25T09:52:00Z', message: '   ' },
      ...Array.from({ length: 15 }, (_, i) => ({
        service: 'xray',
        at: '2026-12-25T09:55:00Z',
        message: `msg-${i}`,
      })),
    ];

    const enriched = sanitizeAgentReport(raw, now);
    expect(enriched.host.cacheDirMb).toBe(0);
    expect(enriched.host.journalMb).toBe(1e7);
    expect(enriched.traffic?.yesterdayTotalGb).toBe(12.35);
    expect(enriched.traffic?.projectedMonthGb).toBe(1e7);
    expect(enriched.nginx.window.cacheBypass).toBe(0);
    expect(enriched.nginx.window.cacheExpired).toBe(45);

    // inbounds: capped to 8 raw items (one empty tag dropped -> 7 valid), clamped fields, label fallback
    expect(enriched.proxy.inbounds).toHaveLength(7);
    expect(enriched.proxy.inbounds?.[0]).toEqual({
      tag: 'trojan-ws-443',
      label: 'Trojan WS · 443',
      port: 443,
      established: 3,
      upBps: 0,
      downBps: 500_000,
      todayGb: 0.42,
      monthUpGb: 1.5,
      monthDownGb: 8.25,
    });
    expect(enriched.proxy.inbounds?.[1]).toMatchObject({
      tag: 'vless-reality-8443',
      label: 'vless-reality-8443',
      port: 65535,
      upBps: 1e12,
    });

    // services: invalid names dropped, restarts truncated/clamped, optional memoryMb preserved
    expect(enriched.services).toEqual([
      { name: 'nginx', active: true, restarts: 0, memoryMb: 42.57 },
      { name: 'lvt-agent', active: true, restarts: 2, memoryMb: 0 },
      { name: 'vnstat', active: false, restarts: 0 },
    ]);

    // recentErrors: slice(0, 12) with 2 invalid dropped -> 10 valid; message <= 180 chars without control chars
    expect(enriched.recentErrors).toHaveLength(10);
    expect(enriched.recentErrors?.[0]?.service).toBe('nginx');
    expect(enriched.recentErrors?.[0]?.at).toBe('2026-12-25T09:50:00.000Z');
    expect(enriched.recentErrors?.[0]?.message.length).toBe(180);
    expect(enriched.recentErrors?.[0]?.message).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  it('accumulates same-day metrics and enforces the 30-day cap in updateDailyHistory & parseStoredDaily', () => {
    const day1 = Date.UTC(2026, 11, 1, 8, 0, 0);
    const r1Raw = sampleReport();
    Object.assign(r1Raw.host as Record<string, unknown>, { cpuPct: 22, memTotalMb: 1000, memUsedMb: 400 });
    Object.assign(r1Raw.traffic as Record<string, unknown>, { todayTotalGb: 1.2 });
    Object.assign(r1Raw.proxy as Record<string, unknown>, { todayGb: 0.3 });
    Object.assign((r1Raw.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      requests: 100,
      s5xx: 2,
      cacheHit: 80,
      cacheMiss: 20, // 80%
    });
    const r1 = sanitizeAgentReport(r1Raw, day1);

    let daily = updateDailyHistory([], r1, day1);
    expect(daily).toEqual([
      {
        day: '2026-12-01',
        trafficGb: 1.2,
        proxyGb: 0.3,
        requests: 100,
        hitPct: 80,
        peakCpu: 22,
        peakMem: 40,
        e5: 2,
        samples: 1,
      },
    ]);

    // Second sample same day: lower trafficGb, higher proxyGb/cpu/mem, 300 reqs with 40% hit -> weighted (80*100+40*300)/400 = 50%
    const r2Raw = sampleReport();
    Object.assign(r2Raw.host as Record<string, unknown>, { cpuPct: 68, memTotalMb: 1000, memUsedMb: 750 });
    Object.assign(r2Raw.traffic as Record<string, unknown>, { todayTotalGb: 0.9 });
    Object.assign(r2Raw.proxy as Record<string, unknown>, { todayGb: 0.85 });
    Object.assign((r2Raw.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      requests: 300,
      s5xx: 5,
      cacheHit: 40,
      cacheMiss: 60, // 40%
    });
    const r2 = sanitizeAgentReport(r2Raw, day1 + 3_600_000);
    daily = updateDailyHistory(daily, r2, day1 + 3_600_000);
    expect(daily).toEqual([
      {
        day: '2026-12-01',
        trafficGb: 1.2,
        proxyGb: 0.85,
        requests: 400,
        hitPct: 50,
        peakCpu: 68,
        peakMem: 75,
        e5: 7,
        samples: 2,
      },
    ]);

    // Third sample same day with zero cache traffic preserves hitPct
    const r3Raw = sampleReport();
    Object.assign((r3Raw.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      requests: 50,
      s5xx: 0,
      cacheHit: 0,
      cacheMiss: 0,
    });
    daily = updateDailyHistory(daily, sanitizeAgentReport(r3Raw, day1 + 7_200_000), day1 + 7_200_000);
    expect(daily[0]?.hitPct).toBe(50);
    expect(daily[0]?.requests).toBe(450);
    expect(daily[0]?.samples).toBe(3);

    // Rolling across 35 distinct UTC days trims cleanly to the latest 30 days
    let rolling: VpsDailyPoint[] = [];
    const baseMs = Date.UTC(2026, 10, 1, 12, 0, 0);
    for (let i = 0; i < 35; i += 1) {
      const ts = baseMs + i * 86_400_000;
      rolling = updateDailyHistory(rolling, sanitizeAgentReport(sampleReport(), ts), ts);
    }
    expect(rolling).toHaveLength(VPS_DAILY_MAX_DAYS);
    expect(rolling[0]?.day).toBe('2026-11-06');
    expect(rolling[rolling.length - 1]?.day).toBe('2026-12-05');

    // parseStoredDaily drops corrupt entries, clamps fields, sorts ascending, and caps to 30
    expect(parseStoredDaily(null)).toEqual([]);
    expect(parseStoredDaily('not-json')).toEqual([]);
    const parsed = parseStoredDaily(
      JSON.stringify([
        { day: 'bad-day', trafficGb: 1, proxyGb: 1, requests: 1, hitPct: 50, peakCpu: 10, peakMem: 20, e5: 0, samples: 1 },
        { day: '2026-12-02', trafficGb: -1, proxyGb: 0.5, requests: 10, hitPct: 120, peakCpu: 150, peakMem: 50, e5: 1, samples: 2 },
        { day: '2026-12-01', trafficGb: 2, proxyGb: 0.2, requests: 5, hitPct: 80, peakCpu: 30, peakMem: 40, e5: 0, samples: -1 },
        ...rolling,
      ]),
    );
    expect(parsed).toHaveLength(VPS_DAILY_MAX_DAYS);
    expect(parsed.find((p) => p.day === '2026-12-02')?.hitPct).toBe(100);
    expect(parsed.find((p) => p.day === '2026-12-02')?.peakCpu).toBe(100);
    expect(parsed.find((p) => p.day === '2026-12-02')?.trafficGb).toBe(0);
    expect(parsed.every((p, idx) => idx === 0 || parsed[idx - 1]!.day <= p.day)).toBe(true);
  });

  it('persists and returns daily trends alongside history and enriched Plan C report via sync + admin GET', async () => {
    const auth = await setupAdmin();
    const r1 = sampleReport({ agentVersion: '1.1.0' });
    Object.assign(r1.host as Record<string, unknown>, {
      cpuPct: 18,
      cacheDirMb: 128.5,
      journalMb: 44.2,
    });
    Object.assign(r1.traffic as Record<string, unknown>, {
      todayTotalGb: 2.4,
      yesterdayTotalGb: 3.1,
      projectedMonthGb: 88.5,
    });
    Object.assign((r1.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      requests: 120,
      cacheHit: 90,
      cacheMiss: 10,
      cacheBypass: 15,
      cacheExpired: 5,
    });
    Object.assign(r1.proxy as Record<string, unknown>, {
      todayGb: 0.4,
      inbounds: [
        {
          tag: 'trojan-ws-443',
          label: 'Trojan WS · 443',
          port: 443,
          established: 2,
          upBps: 12_000,
          downBps: 95_000,
          todayGb: 0.25,
          monthUpGb: 1.1,
          monthDownGb: 4.2,
        },
        {
          tag: 'vless-reality-8443',
          label: 'VLESS Reality · 8443',
          port: 8443,
          established: 1,
          upBps: 4_000,
          downBps: 30_000,
          todayGb: 0.15,
          monthUpGb: 0.5,
          monthDownGb: 2.0,
        },
      ],
    });
    r1.services = [
      { name: 'nginx', active: true, restarts: 0, memoryMb: 38.4 },
      { name: 'xray', active: true, restarts: 1, memoryMb: 52.1 },
    ];
    r1.recentErrors = [
      { service: 'nginx', at: '2026-12-25T09:00:00Z', message: 'upstream timed out' },
    ];

    expect((await agentSync(r1)).status).toBe(200);

    // Second heartbeat on the same day advances peak CPU, traffic, and cumulative requests
    const r2 = structuredClone(r1);
    Object.assign(r2.host as Record<string, unknown>, { cpuPct: 45 });
    Object.assign(r2.traffic as Record<string, unknown>, { todayTotalGb: 3.6 });
    Object.assign((r2.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      requests: 80,
      s5xx: 1,
    });
    expect((await agentSync(r2)).status).toBe(200);

    const statusRes = await SELF.fetch(`${ORIGIN}/api/admin/vps`, { headers: adminHeaders(auth) });
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as VpsStatusResponse;

    expect(status.history).toHaveLength(1);
    expect(status.daily).toHaveLength(1);
    expect(status.daily?.[0]).toMatchObject({
      day: new Date().toISOString().slice(0, 10),
      trafficGb: 3.6,
      proxyGb: 0.4,
      requests: 200,
      peakCpu: 45,
      e5: 6,
      samples: 2,
    });
    expect(status.latest?.report.host.cacheDirMb).toBe(128.5);
    expect(status.latest?.report.host.journalMb).toBe(44.2);
    expect(status.latest?.report.traffic?.yesterdayTotalGb).toBe(3.1);
    expect(status.latest?.report.traffic?.projectedMonthGb).toBe(88.5);
    expect(status.latest?.report.nginx.window.cacheBypass).toBe(15);
    expect(status.latest?.report.nginx.window.cacheExpired).toBe(5);
    expect(status.latest?.report.proxy.inbounds?.map((i) => i.tag)).toEqual([
      'trojan-ws-443',
      'vless-reality-8443',
    ]);
    expect(status.latest?.report.services).toEqual([
      { name: 'nginx', active: true, restarts: 0, memoryMb: 38.4 },
      { name: 'xray', active: true, restarts: 1, memoryMb: 52.1 },
    ]);
    expect(status.latest?.report.recentErrors).toHaveLength(1);
  });

  it('mints verifiable HMAC live tokens and enforces auth, config, origin, and rate limits', async () => {
    const PROD_ORIGIN = 'https://lvtushouji.xyz';
    const LIVE_URL = `${PROD_ORIGIN}/api/admin/vps/live-token`;

    // 1) Unauthenticated -> 401
    const unauth = await SELF.fetch(LIVE_URL, {
      method: 'POST',
      headers: { origin: PROD_ORIGIN },
    });
    expect(unauth.status).toBe(401);

    const auth = await setupAdmin();
    const prodAdminHeaders = {
      origin: PROD_ORIGIN,
      cookie: auth.cookies,
      'x-travel-csrf': auth.csrfToken,
      'content-type': 'application/json',
    };

    // 2) Missing or short VPS_AGENT_TOKEN -> 503
    const baseEnv = env as unknown as AppBindings;
    for (const badToken of ['', 'short-secret-123']) {
      const res503 = await app.fetch(
        new Request(LIVE_URL, { method: 'POST', headers: prodAdminHeaders }),
        { ...baseEnv, VPS_AGENT_TOKEN: badToken },
      );
      expect(res503.status).toBe(503);
    }

    // 3) Invalid origins rejected: untrusted cross-origin (403) and malformed origin with trailing slash (400)
    const crossOriginRes = await SELF.fetch(LIVE_URL, {
      method: 'POST',
      headers: { ...prodAdminHeaders, origin: 'https://evil.example' },
    });
    expect(crossOriginRes.status).toBe(403);

    const malformedOriginRes = await SELF.fetch(LIVE_URL, {
      method: 'POST',
      headers: { ...prodAdminHeaders, origin: `${PROD_ORIGIN}/` },
    });
    expect(malformedOriginRes.status).toBe(400);

    // 4) Valid admin + Origin: https://lvtushouji.xyz -> 200 + independent HMAC-SHA256 verification
    const beforeMs = Date.now();
    const okRes = await SELF.fetch(LIVE_URL, {
      method: 'POST',
      headers: prodAdminHeaders,
    });
    const afterMs = Date.now();
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as VpsLiveTokenResponse;
    expect(body.streamUrl).toBe(VPS_LIVE_STREAM_URL);
    expect(body.intervalSec).toBe(1);

    const parts = body.token.split('.');
    expect(parts).toHaveLength(4);
    const [version, expMsStr, nonce, sigHex] = parts;
    expect(version).toBe('v1');
    expect(expMsStr).toMatch(/^\d{13,}$/);
    expect(nonce).toMatch(/^[a-f0-9]{32}$/);
    expect(sigHex).toMatch(/^[a-f0-9]{64}$/);

    const expMs = Number(expMsStr);
    expect(new Date(expMs).toISOString()).toBe(body.expiresAt);
    expect(expMs).toBeGreaterThanOrEqual(beforeMs + 299_000);
    expect(expMs).toBeLessThanOrEqual(afterMs + 301_000);

    const expectedSig = await computeHmacSha256Hex(
      AGENT_TOKEN,
      `vps-live-v1:${expMsStr}:${nonce}:${PROD_ORIGIN}`,
    );
    expect(sigHex).toBe(expectedSig);

    // 5) Rate limit: 30 requests per 15 min per visitor; 31st is rejected with 429
    // (1 successful request + 2 previous 503s + 1 previous 400 already consumed 4 slots for this visitor)
    let hit429 = false;
    for (let i = 0; i < 32; i += 1) {
      const r = await SELF.fetch(LIVE_URL, {
        method: 'POST',
        headers: prodAdminHeaders,
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
      expect(r.status).toBe(200);
    }
    expect(hit429).toBe(true);
  });

  it('appends https://cn.lvtushouji.xyz to connect-src CSP on SPA HTML routes when configured, keeping media-src, sub-apps, and static assets clean', async () => {
    const mockAssets = {
      fetch: async (req: Request) => {
        const pathname = new URL(req.url).pathname;
        if (pathname.endsWith('.js')) {
          return new Response('console.log("ok");', {
            status: 200,
            headers: { 'content-type': 'application/javascript; charset=utf-8' },
          });
        }
        return new Response('<!doctype html><html><body>ok</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    } as unknown as Fetcher;

    const testEnv: AppBindings = {
      ...(env as unknown as AppBindings),
      ASSETS: mockAssets,
      DOWNLOAD_ACCEL_ORIGINS: '',
    };

    const getDirective = (csp: string, name: string) =>
      csp
        .split(';')
        .map((d) => d.trim())
        .find((d) => d.startsWith(`${name} `)) || '';

    const adminRes = await app.fetch(new Request('https://lvtushouji.xyz/admin'), testEnv);
    expect(adminRes.status).toBe(200);
    const adminCsp = adminRes.headers.get('Content-Security-Policy') || '';
    expect(getDirective(adminCsp, 'connect-src')).toContain('https://cn.lvtushouji.xyz');
    expect(getDirective(adminCsp, 'media-src')).not.toContain('https://cn.lvtushouji.xyz');

    const adminSubRes = await app.fetch(new Request('https://lvtushouji.xyz/admin/network'), testEnv);
    expect(adminSubRes.status).toBe(200);
    const adminSubCsp = adminSubRes.headers.get('Content-Security-Policy') || '';
    expect(getDirective(adminSubCsp, 'connect-src')).toContain('https://cn.lvtushouji.xyz');

    // SPA shell `/` must also include cn.lvtushouji.xyz in connect-src when VPS_AGENT_TOKEN is active,
    // so client-side navigation from `/` -> `/admin` (or SW cached `/` shell) is never blocked by CSP.
    const homeRes = await app.fetch(new Request('https://lvtushouji.xyz/'), testEnv);
    expect(homeRes.status).toBe(200);
    const homeCsp = homeRes.headers.get('Content-Security-Policy') || '';
    expect(getDirective(homeCsp, 'connect-src')).toContain('https://cn.lvtushouji.xyz');
    expect(getDirective(homeCsp, 'media-src')).not.toContain('https://cn.lvtushouji.xyz');

    // Standalone sub-apps (/sandstorm/, /stellarium/) and static JS assets stay clean.
    const sandstormRes = await app.fetch(new Request('https://lvtushouji.xyz/sandstorm/'), testEnv);
    expect(sandstormRes.status).toBe(200);
    expect(
      getDirective(sandstormRes.headers.get('Content-Security-Policy') || '', 'connect-src'),
    ).not.toContain('https://cn.lvtushouji.xyz');

    const jsRes = await app.fetch(new Request('https://lvtushouji.xyz/assets/main.js'), testEnv);
    expect(jsRes.status).toBe(200);
    const jsCsp = jsRes.headers.get('Content-Security-Policy') || '';
    expect(getDirective(jsCsp, 'connect-src')).not.toContain('https://cn.lvtushouji.xyz');

    // When VPS_AGENT_TOKEN is unset, `/` stays clean while `/admin` still permits live SSE.
    const noTokenEnv: AppBindings = { ...testEnv, VPS_AGENT_TOKEN: '' };
    const homeNoTokenRes = await app.fetch(new Request('https://lvtushouji.xyz/'), noTokenEnv);
    expect(homeNoTokenRes.status).toBe(200);
    expect(
      getDirective(homeNoTokenRes.headers.get('Content-Security-Policy') || '', 'connect-src'),
    ).not.toContain('https://cn.lvtushouji.xyz');

    const adminNoTokenRes = await app.fetch(new Request('https://lvtushouji.xyz/admin'), noTokenEnv);
    expect(adminNoTokenRes.status).toBe(200);
    expect(
      getDirective(adminNoTokenRes.headers.get('Content-Security-Policy') || '', 'connect-src'),
    ).toContain('https://cn.lvtushouji.xyz');
  });
});

describe('VPS v1.2 telemetry, device aliases, sub-device CRUD & IP geo', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await env.DB.prepare('DELETE FROM ip_geo_cache').run();
    clearDownloadAccelCacheForTests();
    setIpGeoFetchForTests(null);
  });

  afterEach(() => {
    setIpGeoFetchForTests(null);
  });

  it('sanitizes v1.2 report fields with clamping/filtering and omits them when absent', () => {
    const now = Date.UTC(2026, 11, 25, 11, 0, 0);

    // 1) Absent v1.2 fields remain omitted for backward compatibility
    const legacy = sanitizeAgentReport(sampleReport(), now);
    expect('upstreamLatency' in legacy.nginx.window).toBe(false);
    expect('hysteriaActive' in legacy.proxy).toBe(false);
    expect('hysteriaPort' in legacy.proxy).toBe(false);
    expect('devices' in legacy.proxy).toBe(false);
    expect('activeClients' in legacy).toBe(false);
    expect('recentClients' in legacy).toBe(false);
    expect('lineHealth' in legacy).toBe(false);
    expect('processes' in legacy).toBe(false);
    expect('sshSessions' in legacy).toBe(false);
    expect('sshLogins' in legacy).toBe(false);

    // 2) Full v1.2 report with hostile / out-of-range / malformed entries
    const raw = sampleReport({ agentVersion: '1.2.0' });
    Object.assign((raw.nginx as Record<string, unknown>).window as Record<string, unknown>, {
      upstreamLatency: {
        samples: 42.9,
        p50Ms: -5,
        p95Ms: 999_999,
        maxMs: 250.556,
        slowCount: -3,
        slowPct: 145,
      },
    });
    Object.assign(raw.proxy as Record<string, unknown>, {
      hysteriaActive: true,
      hysteriaPort: 99_999,
      devices: [
        {
          id: 'default',
          label: '主设备\u0007',
          isDefault: true,
          enabled: true,
          suspendedByCap: false,
          protocols: ['trojan', 'xhttp', 'reality', 'hysteria2', 'bad-proto', 'trojan'],
          onlineConns: 4.8,
          upBps: -10,
          downBps: 2e15,
          todayGb: 1.234,
          monthUpGb: -1,
          monthDownGb: 15.678,
          monthlyCapGb: 0,
          infoPath: '/root/xray-devices/default.txt\n',
        },
        {
          id: 'phone_1',
          label: '',
          isDefault: false,
          enabled: true,
          suspendedByCap: true,
          protocols: ['reality'],
          onlineConns: 0,
          upBps: 100,
          downBps: 200,
          todayGb: 0.5,
          monthUpGb: 10,
          monthDownGb: 40,
          monthlyCapGb: 50,
          infoPath: '/root/xray-devices/phone_1.txt',
        },
        { id: '../evil', label: 'Bad', protocols: ['trojan'] },
        { id: 'UPPER_CASE', label: 'Bad2', protocols: ['trojan'] },
      ],
    });
    raw.activeClients = [
      {
        ip: '203.0.113.10',
        channels: ['trojan', 'xhttp', 'bogus', 'trojan'],
        conns: 5.9,
        proxyConns: -2,
        webConns: 1.2,
        rxBps: -5,
        txBps: 2e15,
        bytesIn: 1024,
        bytesOut: 2048,
        rttMs: 99_999,
        retrans: 3.7,
        lastSeen: 'invalid-date',
        firstSeen: '2026-12-25T10:00:00Z',
        deviceIds: ['default', '../bad', 'default', 'phone_1'],
      },
      {
        ip: '2001:db8::42',
        channels: ['hysteria2', 'web'],
        conns: 2,
        proxyConns: 1,
        webConns: 1,
        rxBps: 100,
        txBps: 200,
        bytesIn: 50,
        bytesOut: 80,
        rttMs: null,
        retrans: 0,
        lastSeen: '2026-12-25T10:59:00Z',
      },
      { ip: 'not-an-ip', channels: ['trojan'], conns: 1 },
    ];
    raw.recentClients = [
      {
        ip: '198.51.100.22',
        channels: ['reality'],
        conns: 0,
        proxyConns: 0,
        webConns: 0,
        rxBps: 0,
        txBps: 0,
        bytesIn: 4096,
        bytesOut: 8192,
        rttMs: 148.234,
        retrans: 1,
        lastSeen: '2026-12-25T09:30:00Z',
      },
      { ip: '999.999.999.999', channels: ['web'], conns: 1 },
    ];
    raw.lineHealth = {
      cake: {
        bandwidth: '250Mbit\u0007',
        avDelayMs: -1,
        pkDelayMs: 99_999,
        drops: 12.8,
        backlogBytes: -50,
        spFlows: 3.9,
        bkFlows: 2e9,
      },
      clientRttP50Ms: 142.456,
      clientRttP95Ms: null,
      retransRatePct: 250,
      probes: [
        { name: 'Cloudflare', target: '1.1.1.1:443', ok: true, rttMs: 12.345 },
        { name: 'CN-CT', target: '202.97.0.1:443', ok: false, rttMs: null },
        { name: '', target: '8.8.8.8:443', ok: true, rttMs: 5 },
        { name: 'NoTarget', target: '', ok: true, rttMs: 5 },
      ],
    };
    raw.processes = [
      { pid: 123.7, name: 'xray\u0000', memMb: 55.126, cpuPct: 12.345 },
      { pid: 0, name: 'zero-pid', memMb: 10, cpuPct: 1 },
      { pid: 456, name: '   ', memMb: 10, cpuPct: 1 },
      { pid: 789, name: 'hysteria', memMb: -5, cpuPct: 20_000 },
    ];
    raw.sshSessions = [
      { user: 'root', tty: 'pts/0', ip: '203.0.113.5', since: '2026-12-25 10:00' },
      { user: '', tty: 'pts/1', ip: '203.0.113.6', since: '2026-12-25 10:01' },
      { user: 'ops', tty: '', ip: '203.0.113.7', since: '2026-12-25 10:02' },
    ];
    raw.sshLogins = [
      { user: 'root', ip: '203.0.113.5', method: 'publickey', at: '2026-12-25T09:00:00Z' },
      { user: 'admin', ip: '198.51.100.9', method: '', at: '2026-12-25T09:15:00Z' },
      { user: 'root', ip: 'bad-ip', method: 'password', at: '2026-12-25T09:20:00Z' },
      { user: '', ip: '203.0.113.8', method: 'publickey', at: '2026-12-25T09:25:00Z' },
    ];

    const sanitized = sanitizeAgentReport(raw, now);
    expect(sanitized.nginx.window.upstreamLatency).toEqual({
      samples: 42,
      p50Ms: 0,
      p95Ms: 120_000,
      maxMs: 250.56,
      slowCount: 0,
      slowPct: 100,
    });
    expect(sanitized.proxy.hysteriaActive).toBe(true);
    expect(sanitized.proxy.hysteriaPort).toBe(65_535);
    expect(sanitized.proxy.devices).toEqual([
      {
        id: 'default',
        label: '主设备',
        isDefault: true,
        enabled: true,
        suspendedByCap: false,
        protocols: ['trojan', 'xhttp', 'reality', 'hysteria2'],
        onlineConns: 4,
        upBps: 0,
        downBps: 1e12,
        todayGb: 1.23,
        monthUpGb: 0,
        monthDownGb: 15.68,
        monthlyCapGb: 0,
        infoPath: '/root/xray-devices/default.txt',
      },
      {
        id: 'phone_1',
        label: 'phone_1',
        isDefault: false,
        enabled: true,
        suspendedByCap: true,
        protocols: ['reality'],
        onlineConns: 0,
        upBps: 100,
        downBps: 200,
        todayGb: 0.5,
        monthUpGb: 10,
        monthDownGb: 40,
        monthlyCapGb: 50,
        infoPath: '/root/xray-devices/phone_1.txt',
      },
    ]);
    expect(sanitized.activeClients).toEqual([
      {
        ip: '203.0.113.10',
        channels: ['trojan', 'xhttp'],
        conns: 5,
        proxyConns: 0,
        webConns: 1,
        rxBps: 0,
        txBps: 1e12,
        bytesIn: 1024,
        bytesOut: 2048,
        rttMs: 60_000,
        retrans: 3,
        lastSeen: new Date(now).toISOString(),
        firstSeen: '2026-12-25T10:00:00.000Z',
        deviceIds: ['default', 'phone_1'],
      },
      {
        ip: '2001:db8::42',
        channels: ['hysteria2', 'web'],
        conns: 2,
        proxyConns: 1,
        webConns: 1,
        rxBps: 100,
        txBps: 200,
        bytesIn: 50,
        bytesOut: 80,
        rttMs: null,
        retrans: 0,
        lastSeen: '2026-12-25T10:59:00.000Z',
      },
    ]);
    expect(sanitized.recentClients).toHaveLength(1);
    expect(sanitized.recentClients?.[0]?.rttMs).toBe(148.23);
    expect(sanitized.lineHealth).toEqual({
      cake: {
        bandwidth: '250Mbit',
        avDelayMs: 0,
        pkDelayMs: 60_000,
        drops: 12,
        backlogBytes: 0,
        spFlows: 3,
        bkFlows: 1e7,
      },
      clientRttP50Ms: 142.46,
      clientRttP95Ms: null,
      retransRatePct: 100,
      probes: [
        { name: 'Cloudflare', target: '1.1.1.1:443', ok: true, rttMs: 12.35 },
        { name: 'CN-CT', target: '202.97.0.1:443', ok: false, rttMs: null },
      ],
    });
    expect(sanitized.processes).toEqual([
      { pid: 123, name: 'xray', memMb: 55.13, cpuPct: 12.35 },
      { pid: 789, name: 'hysteria', memMb: 0, cpuPct: 10_000 },
    ]);
    expect(sanitized.sshSessions).toEqual([
      { user: 'root', tty: 'pts/0', ip: '203.0.113.5', since: '2026-12-25 10:00' },
    ]);
    expect(sanitized.sshLogins).toEqual([
      { user: 'root', ip: '203.0.113.5', method: 'publickey', at: '2026-12-25T09:00:00.000Z' },
      { user: 'admin', ip: '198.51.100.9', method: 'unknown', at: '2026-12-25T09:15:00.000Z' },
    ]);
  });

  it('persists device aliases via PUT and surfaces deviceAliases plus unknown-proxy-device, cake-delay & line-probe alerts', async () => {
    const unauth = await SELF.fetch(`${ORIGIN}/api/admin/vps/device-aliases`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ aliases: [] }),
    });
    expect(unauth.status).toBe(401);

    const auth = await setupAdmin();

    // Invalid IP/CIDR rejected with 400
    const badRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/device-aliases`, {
      method: 'PUT',
      headers: adminHeaders(auth),
      body: JSON.stringify({ aliases: [{ pattern: 'not-a-cidr', label: 'Bad', trusted: true }] }),
    });
    expect(badRes.status).toBe(400);

    // Valid aliases saved WITHOUT requiring secondary adminPassword
    const putRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/device-aliases`, {
      method: 'PUT',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        aliases: [
          { id: 'home_wifi', pattern: '198.51.100.0/24', label: '家用宽带', trusted: true, note: '主力' },
          { id: 'dup_pattern', pattern: '198.51.100.0/24', label: '重复段', trusted: false },
          { pattern: '203.0.113.5', label: '办公室', trusted: false, note: '仅备注' },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { aliases: VpsDeviceAlias[] };
    expect(putJson.aliases).toHaveLength(2);
    expect(putJson.aliases[0]).toMatchObject({
      id: 'home_wifi',
      pattern: '198.51.100.0/24',
      label: '家用宽带',
      trusted: true,
      note: '主力',
    });

    // Agent reports a trusted proxy IP, private proxy IP, public web-only IP, and one UNKNOWN public proxy IP
    // plus high CAKE delay (>= 30ms) and a failing probe
    const report = sampleReport({ agentVersion: '1.2.0' });
    report.activeClients = [
      {
        ip: '198.51.100.42',
        channels: ['trojan'],
        conns: 2,
        proxyConns: 2,
        webConns: 0,
        rxBps: 1000,
        txBps: 2000,
        bytesIn: 100,
        bytesOut: 200,
        rttMs: 140,
        retrans: 0,
        lastSeen: new Date().toISOString(),
      },
      {
        ip: '10.0.0.5',
        channels: ['xhttp'],
        conns: 1,
        proxyConns: 1,
        webConns: 0,
        rxBps: 0,
        txBps: 0,
        bytesIn: 10,
        bytesOut: 20,
        rttMs: 5,
        retrans: 0,
        lastSeen: new Date().toISOString(),
      },
      {
        ip: '1.1.1.1',
        channels: ['web'],
        conns: 1,
        proxyConns: 0,
        webConns: 1,
        rxBps: 0,
        txBps: 0,
        bytesIn: 10,
        bytesOut: 20,
        rttMs: 20,
        retrans: 0,
        lastSeen: new Date().toISOString(),
      },
      {
        ip: '198.51.101.88',
        channels: ['reality'],
        conns: 3,
        proxyConns: 3,
        webConns: 0,
        rxBps: 500,
        txBps: 1500,
        bytesIn: 500,
        bytesOut: 1500,
        rttMs: 180,
        retrans: 1,
        lastSeen: new Date().toISOString(),
      },
    ];
    report.lineHealth = {
      cake: {
        bandwidth: '250Mbit',
        avDelayMs: 36.4,
        pkDelayMs: 88.2,
        drops: 4,
        backlogBytes: 12_000,
        spFlows: 2,
        bkFlows: 1,
      },
      clientRttP50Ms: 150,
      clientRttP95Ms: 190,
      retransRatePct: 0.4,
      probes: [
        { name: 'Cloudflare', target: '1.1.1.1:443', ok: true, rttMs: 3.2 },
        { name: 'CU-9929', target: '219.158.1.1:443', ok: false, rttMs: null },
      ],
    };

    expect((await agentSync(report)).status).toBe(200);

    const statusRes = await SELF.fetch(`${ORIGIN}/api/admin/vps`, { headers: adminHeaders(auth) });
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as VpsStatusResponse;
    expect(status.deviceAliases).toHaveLength(2);
    expect(status.deviceAliases?.[0]?.pattern).toBe('198.51.100.0/24');

    const alertById = new Map(status.alerts.map((a) => [a.id, a]));
    expect(alertById.get('unknown-proxy-device')).toMatchObject({
      level: 'warn',
      detail: expect.stringContaining('198.51.101.88'),
    });
    expect(alertById.get('unknown-proxy-device')?.detail).not.toContain('198.51.100.42');
    expect(alertById.get('unknown-proxy-device')?.detail).not.toContain('1.1.1.1');
    expect(alertById.get('cake-delay')).toMatchObject({ level: 'warn' });
    expect(alertById.get('line-probe')).toMatchObject({
      level: 'warn',
      detail: expect.stringContaining('CU-9929'),
    });

    // Healthy report with trusted alias & low CAKE delay triggers none of the 3 alerts
    const healthyNow = Date.now();
    const healthy = sanitizeAgentReport(report, healthyNow);
    healthy.activeClients = [healthy.activeClients![0]!];
    healthy.lineHealth!.cake!.avDelayMs = 8.5;
    healthy.lineHealth!.probes = [{ name: 'Cloudflare', target: '1.1.1.1:443', ok: true, rttMs: 3.2 }];
    const healthyIds = computeVpsAlerts({
      report: healthy,
      receivedAtMs: healthyNow,
      config: DEFAULT_VPS_CONFIG,
      tokenConfigured: true,
      now: healthyNow,
      aliases: sanitizeDeviceAliases([{ pattern: '198.51.100.0/24', label: '家', trusted: true }]),
    }).map((a) => a.id);
    expect(healthyIds).not.toContain('unknown-proxy-device');
    expect(healthyIds).not.toContain('cake-delay');
    expect(healthyIds).not.toContain('line-probe');
  });

  it('manages proxy sub-devices with strict zero-secret metadata, password checks, reserved IDs, and agent view propagation', async () => {
    // Direct unit checks on validators
    expect(() => validateProxyDeviceInput({ id: 'default', label: '主', protocols: ['trojan'] })).toThrow();
    expect(() => validateProxyDeviceInput({ id: 'API', label: 'API', protocols: ['trojan'] })).toThrow();
    expect(() => sanitizeProxyDevices([{ id: 'dev-1', label: 'A', protocols: [] }])).toThrow();

    const unauth = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'ipad', label: 'iPad', protocols: ['trojan'] }),
    });
    expect(unauth.status).toBe(401);

    const auth = await setupAdmin();

    // Baseline sync to capture initial configHash without proxyDevices
    const baseSync = (await (await agentSync(sampleReport())).json()) as {
      view: { configHash: string; proxyDevices?: VpsProxyDeviceSpec[] };
    };
    expect(baseSync.view.proxyDevices).toEqual([]);

    // Secondary admin password required (missing or wrong -> 403)
    const noPass = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ id: 'ipad-pro', label: 'iPad Pro', protocols: ['trojan'] }),
    });
    expect(noPass.status).toBe(403);

    const wrongPass = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        adminPassword: 'wrong-password',
        id: 'ipad-pro',
        label: 'iPad Pro',
        protocols: ['trojan'],
      }),
    });
    expect(wrongPass.status).toBe(403);

    // Reserved IDs 'default' and 'api' forbidden (400) across POST / PATCH / DELETE
    for (const reserved of ['default', 'Default', 'api', 'API']) {
      const postRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ adminPassword, id: reserved, label: 'Reserved', protocols: ['trojan'] }),
      });
      expect(postRes.status).toBe(400);

      const patchRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/${reserved}`, {
        method: 'PATCH',
        headers: adminHeaders(auth),
        body: JSON.stringify({ adminPassword, label: 'Nope' }),
      });
      expect(patchRes.status).toBe(400);

      const delRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/${reserved}`, {
        method: 'DELETE',
        headers: adminHeaders(auth),
        body: JSON.stringify({ adminPassword }),
      });
      expect(delRes.status).toBe(400);
    }

    // Create sub-device with unexpected secret keys -> strictly stripped!
    const createRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        adminPassword,
        id: 'ipad-pro',
        label: '我的 iPad',
        enabled: true,
        protocols: ['trojan', 'xhttp', 'reality', 'hysteria2'],
        monthlyCapGb: 120.5,
        note: '随身平板',
        password: 'leak-password-123',
        uuid: '00000000-1111-2222-3333-444444444444',
        privateKey: 'super-secret-private-key',
        uri: 'trojan://leak@example.com:443',
      }),
    });
    expect(createRes.status).toBe(200);
    const createdText = await createRes.text();
    expect(createdText).not.toContain('leak-password-123');
    expect(createdText).not.toContain('00000000-1111-2222-3333-444444444444');
    expect(createdText).not.toContain('super-secret-private-key');
    expect(createdText).not.toContain('trojan://leak');
    const created = JSON.parse(createdText) as {
      device: VpsProxyDeviceSpec;
      devices: VpsProxyDeviceSpec[];
      config: VpsAgentConfig;
    };
    expect(Object.keys(created.device).sort()).toEqual([
      'createdAt',
      'enabled',
      'id',
      'label',
      'monthlyCapGb',
      'note',
      'protocols',
    ]);
    expect(created.device).toMatchObject({
      id: 'ipad-pro',
      label: '我的 iPad',
      enabled: true,
      protocols: ['trojan', 'xhttp', 'reality', 'hysteria2'],
      monthlyCapGb: 120.5,
      note: '随身平板',
    });

    // Duplicate ID rejected with 409
    const dupRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        adminPassword,
        id: 'ipad-pro',
        label: '重复设备',
        protocols: ['trojan'],
      }),
    });
    expect(dupRes.status).toBe(409);

    // buildAgentView configHash changes and /api/vps/agent/sync propagates proxyDevices
    const viewBefore = await buildAgentView(DEFAULT_VPS_CONFIG, DEFAULT_SITE_LIMITS, []);
    const viewAfter = await buildAgentView(created.config, DEFAULT_SITE_LIMITS, []);
    expect(viewAfter.configHash).not.toBe(viewBefore.configHash);
    expect(viewAfter.proxyDevices).toEqual([created.device]);

    const syncAfterCreate = (await (await agentSync(sampleReport())).json()) as {
      view: { configHash: string; proxyDevices?: VpsProxyDeviceSpec[] };
    };
    expect(syncAfterCreate.view.configHash).not.toBe(baseSync.view.configHash);
    expect(syncAfterCreate.view.proxyDevices).toEqual([created.device]);

    // Partial config update preserves existing proxyDevices
    const preserved = sanitizeVpsConfig({ nodeName: 'edge-renamed' }, created.config);
    expect(preserved.proxyDevices).toEqual([created.device]);

    // PATCH requires password (403 without) and updates cleanly
    const patchNoPass = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/ipad-pro`, {
      method: 'PATCH',
      headers: adminHeaders(auth),
      body: JSON.stringify({ enabled: false }),
    });
    expect(patchNoPass.status).toBe(403);

    const patchMissing = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/missing-dev`, {
      method: 'PATCH',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword, enabled: false }),
    });
    expect(patchMissing.status).toBe(404);

    const patchRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/ipad-pro`, {
      method: 'PATCH',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        adminPassword,
        label: '客厅 iPad',
        enabled: false,
        protocols: ['xhttp', 'hysteria2'],
        monthlyCapGb: 60,
        note: '暂停中',
        password: 'never-stored',
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchedText = await patchRes.text();
    expect(patchedText).not.toContain('never-stored');
    const patched = JSON.parse(patchedText) as { device: VpsProxyDeviceSpec; devices: VpsProxyDeviceSpec[] };
    expect(patched.device).toMatchObject({
      id: 'ipad-pro',
      label: '客厅 iPad',
      enabled: false,
      protocols: ['xhttp', 'hysteria2'],
      monthlyCapGb: 60,
      note: '暂停中',
      createdAt: created.device.createdAt,
    });

    const syncAfterPatch = (await (await agentSync(sampleReport())).json()) as {
      view: { configHash: string; proxyDevices?: VpsProxyDeviceSpec[] };
    };
    expect(syncAfterPatch.view.configHash).not.toBe(syncAfterCreate.view.configHash);
    expect(syncAfterPatch.view.proxyDevices).toEqual([patched.device]);

    // DELETE requires password (403 without) and removes device cleanly
    const delNoPass = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/ipad-pro`, {
      method: 'DELETE',
      headers: adminHeaders(auth),
      body: JSON.stringify({}),
    });
    expect(delNoPass.status).toBe(403);

    const delRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/ipad-pro`, {
      method: 'DELETE',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword }),
    });
    expect(delRes.status).toBe(200);
    const deleted = (await delRes.json()) as { ok: boolean; id: string; devices: VpsProxyDeviceSpec[] };
    expect(deleted).toMatchObject({ ok: true, id: 'ipad-pro', devices: [] });

    // Second delete returns 404
    const delAgain = await SELF.fetch(`${ORIGIN}/api/admin/vps/devices/ipad-pro`, {
      method: 'DELETE',
      headers: adminHeaders(auth),
      body: JSON.stringify({ adminPassword }),
    });
    expect(delAgain.status).toBe(404);

    // Agent sync reflects empty proxyDevices again
    const syncAfterDelete = (await (await agentSync(sampleReport())).json()) as {
      view: { configHash: string; proxyDevices?: VpsProxyDeviceSpec[] };
    };
    expect(syncAfterDelete.view.proxyDevices).toEqual([]);
  });

  it('serves cached IP geo entries via POST /api/admin/vps/ip-geo and GET /api/admin/vps while handling private/invalid IPs and auth', async () => {
    // 1) Unauthenticated -> 401
    const unauth = await SELF.fetch(`${ORIGIN}/api/admin/vps/ip-geo`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ ips: ['114.114.114.114'] }),
    });
    expect(unauth.status).toBe(401);

    // Block outbound fetches so live lookups fail deterministically without external network
    setIpGeoFetchForTests(async () => new Response('', { status: 503 }));

    const auth = await setupAdmin();

    // Validation: non-array or >40 IPs -> 400
    const nonArray = await SELF.fetch(`${ORIGIN}/api/admin/vps/ip-geo`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ ips: '114.114.114.114' }),
    });
    expect(nonArray.status).toBe(400);

    const tooMany = await SELF.fetch(`${ORIGIN}/api/admin/vps/ip-geo`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ ips: Array.from({ length: 41 }, (_, i) => `203.0.113.${i + 1}`) }),
    });
    expect(tooMany.status).toBe(400);

    // Seed D1 ip_geo_cache with CN and non-CN records
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO ip_geo_cache (ip, payload, updated_at) VALUES (?, ?, ?)').bind(
        '114.114.114.114',
        JSON.stringify({
          country: 'CN',
          region: '江苏省',
          city: '南京市',
          district: '玄武区',
          ispDetail: '中国电信',
          asn: 4134,
          asOrganization: 'Chinanet',
          latitude: 32.06,
          longitude: 118.79,
          source: 'vore',
        }),
        now,
      ),
      env.DB.prepare('INSERT INTO ip_geo_cache (ip, payload, updated_at) VALUES (?, ?, ?)').bind(
        '8.8.8.8',
        JSON.stringify({
          country: 'US',
          region: 'California',
          city: 'Mountain View',
          district: null,
          ispDetail: 'Google LLC',
          asn: 15169,
          asOrganization: 'Google LLC',
          latitude: 37.38,
          longitude: -122.08,
          source: 'ipwhois',
        }),
        now,
      ),
    ]);

    const geoRes = await SELF.fetch(`${ORIGIN}/api/admin/vps/ip-geo`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        ips: ['114.114.114.114', '8.8.8.8', '127.0.0.1', '10.0.0.1', '192.168.1.10', 'not-an-ip', '203.0.113.55'],
      }),
    });
    expect(geoRes.status).toBe(200);
    const geoJson = (await geoRes.json()) as { geo: Record<string, VpsIpGeoSummary> };
    expect(geoJson.geo).toEqual({
      '114.114.114.114': {
        label: '江苏省 南京市 玄武区',
        isp: '中国电信',
        country: 'CN',
      },
      '8.8.8.8': {
        label: 'US California Mountain View',
        isp: 'Google LLC',
        country: 'US',
      },
    });

    // GET /api/admin/vps also hydrates ipGeoMap from cache for activeClients, sshLogins, topIps & sshTopIps
    const report = sampleReport({ agentVersion: '1.2.0' });
    report.activeClients = [
      {
        ip: '114.114.114.114',
        channels: ['trojan'],
        conns: 1,
        proxyConns: 1,
        webConns: 0,
        rxBps: 0,
        txBps: 0,
        bytesIn: 0,
        bytesOut: 0,
        rttMs: 120,
        retrans: 0,
        lastSeen: new Date().toISOString(),
      },
    ];
    report.sshLogins = [{ user: 'root', ip: '8.8.8.8', method: 'publickey', at: new Date().toISOString() }];
    await env.DB.prepare('INSERT INTO ip_geo_cache (ip, payload, updated_at) VALUES (?, ?, ?)')
      .bind(
        '1.1.1.1',
        JSON.stringify({
          country: 'AU',
          region: 'Queensland',
          city: 'Brisbane',
          district: null,
          ispDetail: 'Cloudflare',
          asn: 13335,
          asOrganization: 'Cloudflare',
          latitude: null,
          longitude: null,
          source: 'ipwhois',
        }),
        now,
      )
      .run();
    ((report.nginx as Record<string, unknown>).window as Record<string, unknown>).topIps = [
      { key: '1.1.1.1', count: 12 },
    ];
    expect((await agentSync(report)).status).toBe(200);

    const statusRes = await SELF.fetch(`${ORIGIN}/api/admin/vps`, { headers: adminHeaders(auth) });
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as VpsStatusResponse;
    expect(status.ipGeoMap).toEqual({
      '114.114.114.114': { label: '江苏省 南京市 玄武区', isp: '中国电信', country: 'CN' },
      '8.8.8.8': { label: 'US California Mountain View', isp: 'Google LLC', country: 'US' },
      '1.1.1.1': { label: 'AU Queensland Brisbane', isp: 'Cloudflare', country: 'AU' },
    });
  });

  it('supports sub-device expiry, key rotation, verifiable direct export tokens, and instant sync triggers', async () => {
    const auth = await setupAdmin();
    const PROD_ORIGIN = 'https://lvtushouji.xyz';
    const prodHeaders = {
      origin: PROD_ORIGIN,
      cookie: auth.cookies,
      'x-travel-csrf': auth.csrfToken,
      'content-type': 'application/json',
    };

    // Enable remote control so mutations emit syncTrigger
    const enableRes = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/config`, {
      method: 'PUT',
      headers: prodHeaders,
      body: JSON.stringify({ adminPassword, controlEnabled: true }),
    });
    expect(enableRes.status).toBe(200);
    const enableJson = (await enableRes.json()) as { config: VpsAgentConfig; syncTrigger?: VpsDirectSyncTrigger };
    expect(enableJson.syncTrigger?.syncUrl).toBe(VPS_LIVE_DEVICE_URL);

    // Create sub-device with expiresAt
    const expiryIso = '2027-06-01T12:00:00.000Z';
    const createRes = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/devices`, {
      method: 'POST',
      headers: prodHeaders,
      body: JSON.stringify({
        adminPassword,
        id: 'friend-a',
        label: '朋友 A',
        protocols: ['reality', 'hysteria2'],
        monthlyCapGb: 50,
        note: '临时 7 天',
        expiresAt: expiryIso,
        updatedAt: enableJson.config.updatedAt,
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      device: VpsProxyDeviceSpec;
      config: VpsAgentConfig;
      syncTrigger?: VpsDirectSyncTrigger;
    };
    expect(created.device.expiresAt).toBe(expiryIso);
    expect(created.syncTrigger?.token).toMatch(/^sync1\.\d+\.[a-f0-9]{32}\.[a-f0-9]{64}$/);

    // Rotate credentials on default is rejected (400), on friend-a succeeds and increments keyVersion -> 2
    const rotDefault = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/devices/default/rotate`, {
      method: 'POST',
      headers: prodHeaders,
      body: JSON.stringify({ adminPassword }),
    });
    expect(rotDefault.status).toBe(400);

    const rotRes = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/devices/friend-a/rotate`, {
      method: 'POST',
      headers: prodHeaders,
      body: JSON.stringify({ adminPassword, updatedAt: created.config.updatedAt }),
    });
    expect(rotRes.status).toBe(200);
    const rotated = (await rotRes.json()) as {
      device: VpsProxyDeviceSpec;
      config: VpsAgentConfig;
      syncTrigger?: VpsDirectSyncTrigger;
    };
    expect(rotated.device.keyVersion).toBe(2);
    expect(rotated.device.expiresAt).toBe(expiryIso);
    expect(rotated.syncTrigger?.token).toMatch(/^sync1\./);

    // Direct export token: wrong password -> 403, missing sub-device -> 404, default & friend-a -> 200 verifiable HMAC
    const badPw = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/devices/default/export-token`, {
      method: 'POST',
      headers: prodHeaders,
      body: JSON.stringify({ adminPassword: 'wrong-password' }),
    });
    expect(badPw.status).toBe(403);

    const missingDev = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/devices/nope-dev/export-token`, {
      method: 'POST',
      headers: prodHeaders,
      body: JSON.stringify({ adminPassword }),
    });
    expect(missingDev.status).toBe(404);

    const expRes = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/devices/friend-a/export-token`, {
      method: 'POST',
      headers: prodHeaders,
      body: JSON.stringify({ adminPassword }),
    });
    expect(expRes.status).toBe(200);
    const expBody = (await expRes.json()) as VpsDeviceExportTokenResponse;
    expect(expBody.deviceId).toBe('friend-a');
    expect(expBody.exportUrl).toBe(`${VPS_LIVE_DEVICE_URL}?id=friend-a`);
    const [prefix, expMsStr, nonce, sigHex] = expBody.token.split('.');
    expect(prefix).toBe('dev1');
    const expectedSig = await computeHmacSha256Hex(
      AGENT_TOKEN,
      `vps-dev-export-v1:${expMsStr}:${nonce}:${PROD_ORIGIN}:friend-a`,
    );
    expect(sigHex).toBe(expectedSig);

    // Instant sync trigger endpoint returns verifiable sync1 token
    const syncRes = await SELF.fetch(`${PROD_ORIGIN}/api/admin/vps/sync-now`, {
      method: 'POST',
      headers: prodHeaders,
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as VpsDirectSyncTrigger;
    const [sp, sExp, sNonce, sSig] = syncBody.token.split('.');
    expect(sp).toBe('sync1');
    expect(sSig).toBe(
      await computeHmacSha256Hex(AGENT_TOKEN, `vps-sync-v1:${sExp}:${sNonce}:${PROD_ORIGIN}`),
    );
  });
});
