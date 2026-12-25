import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import app from '../../src/server/index';
import { clearDownloadAccelCacheForTests } from '../../src/server/lib/download-accel';
import { ipInCidrs, isValidIpOrCidr, parseCidr } from '../../src/server/lib/ip-cidr';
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
  sanitizeSiteLimits,
  sanitizeVpsConfig,
  updateDailyHistory,
  VPS_DAILY_MAX_DAYS,
  VPS_LIVE_STREAM_URL,
} from '../../src/server/lib/vps-agent';
import type { AppBindings } from '../../src/server/types';
import type {
  VpsAgentReport,
  VpsDailyPoint,
  VpsLiveTokenResponse,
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
    expect(body.intervalSec).toBe(2);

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

  it('appends https://cn.lvtushouji.xyz to connect-src CSP on /admin HTML only, keeping / clean', async () => {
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

    const getConnectSrc = (csp: string) =>
      csp
        .split(';')
        .map((d) => d.trim())
        .find((d) => d.startsWith('connect-src ')) || '';

    const adminRes = await app.fetch(new Request('https://lvtushouji.xyz/admin'), testEnv);
    expect(adminRes.status).toBe(200);
    const adminCsp = adminRes.headers.get('Content-Security-Policy') || '';
    expect(getConnectSrc(adminCsp)).toContain('https://cn.lvtushouji.xyz');

    const adminSubRes = await app.fetch(new Request('https://lvtushouji.xyz/admin/network'), testEnv);
    expect(adminSubRes.status).toBe(200);
    const adminSubCsp = adminSubRes.headers.get('Content-Security-Policy') || '';
    expect(getConnectSrc(adminSubCsp)).toContain('https://cn.lvtushouji.xyz');

    const homeRes = await app.fetch(new Request('https://lvtushouji.xyz/'), testEnv);
    expect(homeRes.status).toBe(200);
    const homeCsp = homeRes.headers.get('Content-Security-Policy') || '';
    expect(getConnectSrc(homeCsp)).not.toContain('https://cn.lvtushouji.xyz');

    const jsRes = await app.fetch(new Request('https://lvtushouji.xyz/assets/main.js'), testEnv);
    expect(jsRes.status).toBe(200);
    const jsCsp = jsRes.headers.get('Content-Security-Policy') || '';
    expect(getConnectSrc(jsCsp)).not.toContain('https://cn.lvtushouji.xyz');
  });
});
