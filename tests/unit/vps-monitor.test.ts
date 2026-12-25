import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ipInCidrs, isValidIpOrCidr, parseCidr } from '../../src/server/lib/ip-cidr';
import {
  appendHistory,
  buildAgentView,
  buildHistoryPoint,
  computeVpsAlerts,
  DEFAULT_SITE_LIMITS,
  DEFAULT_VPS_CONFIG,
  parseVpsCommand,
  sanitizeAgentReport,
  sanitizeSiteLimits,
  sanitizeVpsConfig,
} from '../../src/server/lib/vps-agent';
import type { AppBindings } from '../../src/server/types';
import type { VpsAgentReport, VpsStatusResponse } from '../../src/shared/vps-types';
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
