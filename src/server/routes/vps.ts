import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { PERF_METRICS, type SitePerformance, type PerfSegment } from '../../shared/vps-types';
import type {
  SiteSecurityLimits,
  VpsAgentConfig,
  VpsAgentReport,
  VpsCommandRecord,
  VpsDeviceExportTokenResponse,
  VpsDirectSyncTrigger,
  VpsIpGeoSummary,
  VpsLiveTokenResponse,
  VpsStatusResponse,
} from '../../shared/vps-types';
import { writeAppLog } from '../lib/app-logger';
import { ipInCidrs, parseIp } from '../lib/ip-cidr';
import { enrichIpGeoBatch, isPublicLookupIp, type PreciseIpGeoRecord } from '../lib/ip-geo-enrich';
import {
  appendHistory,
  buildAgentView,
  buildHistoryPoint,
  computeVpsAlerts,
  isFreshAgentTimestamp,
  parseStoredDaily,
  parseStoredDeviceAliases,
  parseStoredHistory,
  parseStoredSiteLimits,
  parseStoredVpsConfig,
  parseVpsCommand,
  sanitizeAgentReport,
  sanitizeDeviceAliases,
  sanitizeSiteLimits,
  sanitizeVpsConfig,
  signVpsDeviceExportToken,
  signVpsLiveToken,
  signVpsSyncTriggerToken,
  SITE_LIMITS_SETTING,
  updateDailyHistory,
  validateProxyDeviceInput,
  VPS_COMMANDS_MAX,
  VPS_DEVICE_EXPORT_TOKEN_TTL_SEC,
  VPS_LIVE_DEVICE_URL,
  VPS_LIVE_STREAM_URL,
  VPS_LIVE_TOKEN_TTL_SEC,
  VPS_MAX_PROXY_DEVICES,
  VPS_SYNC_TRIGGER_TOKEN_TTL_SEC,
  VPS_SETTING_ALIASES,
  VPS_SETTING_COMMANDS,
  VPS_SETTING_CONFIG,
  VPS_SETTING_DAILY,
  VPS_SETTING_HISTORY,
  VPS_SETTING_LATEST,
} from '../lib/vps-agent';
import {
  countRateLimit,
  verifyPasswordRecord,
  noteSecurityEvent,
  readBoundedJson,
  requireCloudAdmin,
  timingSafeEqualText,
} from '../middleware/security';
import { COST_LIMITS, DAILY_COST_LIMITS, currentUsageDay, currentUsageMonth } from '../middleware/cost-limits';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const vpsRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

type StoredLatest = { nextSyncSec?: number; receivedAt: string; report: VpsAgentReport; alertIds?: string[] };

async function readAdminSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT data FROM admin_settings WHERE key = ?').bind(key).first<{ data: string }>();
  return row?.data ?? null;
}

function upsertAdminSetting(db: D1Database, key: string, data: string): D1PreparedStatement {
  return db
    .prepare('INSERT INTO admin_settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data')
    .bind(key, data);
}

async function readSiteLimits(db: D1Database): Promise<SiteSecurityLimits> {
  const row = await db
    .prepare('SELECT value FROM security_settings WHERE key = ?')
    .bind(SITE_LIMITS_SETTING)
    .first<{ value: string }>();
  return parseStoredSiteLimits(row?.value);
}

function parseLatest(raw: string | null): StoredLatest | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredLatest;
    return parsed && typeof parsed.receivedAt === 'string' && parsed.report ? parsed : null;
  } catch {
    return null;
  }
}

async function confirmOperator(env: AppBindings, ctx: CloudContext, password: unknown): Promise<string> {
  const account = ctx.user?.role === 'admin' && ctx.userSessionId ? ctx.user : null;
  const operator = account ? account.id : 'legacy-admin';
  if (typeof password !== 'string' || !password || password.length > 256) throw new ApiError('请确认管理员密码', 403);
  const key = `vps:confirm:${operator}`;
  if (await countRateLimit(env, key, 900_000, 5)) throw new ApiError('验证次数过多，请稍后重试', 429);
  const hash = account
    ? await env.DB.prepare("SELECT password_hash FROM users WHERE id=? AND role='admin' AND status='active'")
        .bind(account.id)
        .first<string>('password_hash')
    : await env.DB.prepare("SELECT value FROM security_settings WHERE key='password'").first<string>('value');
  if (!hash || !(await verifyPasswordRecord(password, hash, env.SESSION_SECRET))) {
    noteSecurityEvent(ctx, 'blocked', '节点管理密码验证失败');
    throw new ApiError('管理员密码错误', 403);
  }
  await env.DB.prepare('DELETE FROM security_limits WHERE key=?').bind(key).run();
  return operator;
}

const commandPrefix = VPS_SETTING_COMMANDS + ':';
const commandWhere = `key GLOB 'vps:commands:*'`;
const outstanding = `json_extract(data,'$.status') IN ('pending','sent')`;
const enabled = `EXISTS(SELECT 1 FROM admin_settings WHERE key='vps:config' AND json_extract(data,'$.controlEnabled')=1)`;
const watchKey = 'vps:watch';

function expireCommands(db: D1Database, now: number, cancel = false) {
  const iso = new Date(now).toISOString();
  return db
    .prepare(
      `UPDATE admin_settings SET data=json_set(data,'$.status','failed','$.doneAt',?,'$.message',?)
    WHERE ${commandWhere} AND ${outstanding} AND (?=1 OR json_extract(data,'$.expiresAt')<=?)`,
    )
    .bind(iso, cancel ? '控制已关闭' : '指令过期，未收到执行结果', Number(cancel), iso);
}

async function readCommands(db: D1Database, now: number) {
  const [, rows] = await db.batch<{ data: string }>([
    expireCommands(db, now),
    db.prepare(
      `SELECT data FROM admin_settings WHERE ${commandWhere} ORDER BY json_extract(data,'$.createdAt') DESC LIMIT 15`,
    ),
  ]);
  return rows!.results.map((row) => JSON.parse(row.data) as VpsCommandRecord);
}

async function syncDelay(db: D1Database, config: VpsAgentConfig, now: number) {
  const month = `api-requests:${currentUsageMonth()}`;
  const day = `api-requests:day:${currentUsageDay()}`;
  const rows = await db
    .prepare('SELECT key,value FROM usage_limits WHERE key IN (?,?)')
    .bind(month, day)
    .all<{ key: string; value: number }>();
  if (
    rows.results.some(
      (r) => r.value >= 0.8 * (r.key === month ? COST_LIMITS.apiRequests : DAILY_COST_LIMITS.apiRequests),
    )
  )
    return 600;
  return Number(await readAdminSetting(db, watchKey)) > now ? 60 : config.syncIntervalSec;
}

function sameAddress(a: string, b: string): boolean {
  const pa = parseIp(a);
  const pb = parseIp(b);
  return Boolean(pa && pb && pa.version === pb.version && pa.value === pb.value);
}

async function loadSiteBlockedIps(db: D1Database): Promise<string[]> {
  const rows = await db
    .prepare("SELECT value FROM security_blocks WHERE type = 'ip' ORDER BY created_at DESC LIMIT 500")
    .all<{ value: string }>();
  return rows.results.map((r) => r.value);
}

const PROXY_DEVICE_PARAM_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;

function formatIpGeoSummary(rec: PreciseIpGeoRecord): VpsIpGeoSummary {
  const parts: string[] = [];
  const rawParts =
    rec.country === 'CN' ? [rec.region, rec.city, rec.district] : [rec.country, rec.region, rec.city];
  for (const part of rawParts) {
    const text = part?.trim();
    if (!text) continue;
    if (!parts.some((existing) => existing.toLowerCase() === text.toLowerCase())) {
      parts.push(text);
    }
  }
  const label = parts.join(' ') || (rec.country === 'CN' ? '中国' : rec.country || '未知');
  const isp = (rec.ispDetail || rec.asOrganization || '').trim();
  return {
    label,
    isp,
    country: rec.country ?? null,
  };
}

async function resolveIpGeoBatch(
  db: D1Database,
  ips: readonly string[],
  allowLiveLookup: boolean,
): Promise<Record<string, VpsIpGeoSummary>> {
  const uniquePublicIps: string[] = [];
  const seenLower = new Set<string>();
  for (const raw of ips) {
    const ip = raw.trim();
    const lower = ip.toLowerCase();
    if (!ip || seenLower.has(lower) || !isPublicLookupIp(ip)) continue;
    seenLower.add(lower);
    uniquePublicIps.push(ip);
    if (uniquePublicIps.length >= 40) break;
  }
  if (uniquePublicIps.length === 0) return {};

  try {
    const records = await enrichIpGeoBatch(db, uniquePublicIps, {
      skipLiveLookup: !allowLiveLookup,
      maxLiveLookups: allowLiveLookup ? 6 : 0,
    });
    const out: Record<string, VpsIpGeoSummary> = {};
    for (const ip of uniquePublicIps) {
      const rec = records.get(ip.toLowerCase());
      if (rec) {
        out[ip] = formatIpGeoSummary(rec);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function collectReportPublicIps(report: VpsAgentReport | null | undefined): string[] {
  if (!report) return [];
  const ips: string[] = [];
  for (const client of report.activeClients ?? []) ips.push(client.ip);
  for (const sess of report.sshSessions ?? []) ips.push(sess.ip);
  for (const login of report.sshLogins ?? []) ips.push(login.ip);
  for (const client of report.recentClients ?? []) ips.push(client.ip);
  for (const top of report.nginx.window.topIps ?? []) ips.push(top.key);
  for (const top of report.firewall.sshTopIps ?? []) ips.push(top.key);
  return ips;
}

/* ------------------------------------------------------------------ */
/* VPS agent → Worker (token authenticated, outbound-only from node)   */
/* ------------------------------------------------------------------ */

vpsRoutes.post('/api/vps/agent/sync', async (c) => {
  const env = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const expected = env.VPS_AGENT_TOKEN?.trim() || '';
  if (expected.length < 32) {
    throw new ApiError('边缘节点同步尚未启用', 503);
  }
  const header = c.req.header('authorization') || '';
  const supplied = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!supplied || !(await timingSafeEqualText(supplied, expected))) {
    noteSecurityEvent(ctx, 'blocked', 'VPS Agent 密钥无效');
    throw new ApiError('未授权', 401);
  }

  const db = env.DB;
  const now = Date.now();
  const config = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (config.agentBindIp && !sameAddress(config.agentBindIp, ctx.address)) {
    noteSecurityEvent(ctx, 'blocked', 'VPS Agent 来源 IP 不匹配');
    throw new ApiError('来源 IP 未被允许', 403);
  }

  const body = await readBoundedJson(c.req.raw, 131_072);
  if (!isFreshAgentTimestamp(body.ts, now)) {
    throw new ApiError('Agent 时间戳偏差过大，请校准 VPS 时间', 400);
  }
  const report = sanitizeAgentReport(body.report, now);

  if (typeof body.nonce !== 'string' || !/^[a-f0-9]{32}$/i.test(body.nonce)) throw new ApiError('请求标识无效', 400);
  // Retain nonces for twice the accepted clock skew (future timestamps included).
  const nonce = await db
    .prepare('INSERT OR IGNORE INTO admin_settings(key,data) VALUES (?,?)')
    .bind('vps:nonce:' + body.nonce.toLowerCase(), String(now))
    .run();
  if (!nonce.meta.changes) throw new ApiError('重复心跳', 409);
  const [latestRaw, historyRaw, dailyRaw, aliasesRaw, siteLimits, blockedIps, nextSyncSec] = await Promise.all([
    readAdminSetting(db, VPS_SETTING_LATEST),
    readAdminSetting(db, VPS_SETTING_HISTORY),
    readAdminSetting(db, VPS_SETTING_DAILY),
    readAdminSetting(db, VPS_SETTING_ALIASES),
    readSiteLimits(db),
    loadSiteBlockedIps(db),
    syncDelay(db, config, now),
  ]);
  const previous = parseLatest(latestRaw);
  const deviceAliases = parseStoredDeviceAliases(aliasesRaw);
  const iso = new Date(now).toISOString();
  const dispatchAllowed = config.controlEnabled && report.applied.localControlAllowed === true;
  const alerts = computeVpsAlerts({
    report,
    receivedAtMs: now,
    config,
    tokenConfigured: true,
    now,
    aliases: deviceAliases,
  });
  const alertIds = alerts.filter((a) => a.level !== 'info').map((a) => a.id);
  const fresh = alerts.filter((a) => a.level !== 'info' && !(previous?.alertIds ?? []).includes(a.id));

  const history = appendHistory(parseStoredHistory(historyRaw), buildHistoryPoint(report, now), config.syncIntervalSec);
  const daily = updateDailyHistory(parseStoredDaily(dailyRaw), report, now);
  const statements: D1PreparedStatement[] = [
    upsertAdminSetting(
      db,
      VPS_SETTING_LATEST,
      JSON.stringify({ receivedAt: iso, nextSyncSec, report, alertIds } satisfies StoredLatest),
    ),
    upsertAdminSetting(db, VPS_SETTING_HISTORY, JSON.stringify(history)),
    upsertAdminSetting(db, VPS_SETTING_DAILY, JSON.stringify(daily)),
  ];
  statements.push(
    db
      .prepare("DELETE FROM admin_settings WHERE key GLOB 'vps:nonce:*' AND CAST(data AS INTEGER)<?")
      .bind(now - 600_000),
  );
  for (const result of report.commandResults) {
    statements.push(
      db
        .prepare(
          `UPDATE admin_settings SET data=json_set(data,'$.status',?,'$.message',?,'$.doneAt',?)
      WHERE key=? AND json_extract(data,'$.status')='sent'`,
        )
        .bind(result.ok ? 'done' : 'failed', result.message, iso, commandPrefix + result.id),
    );
  }
  // D1 batches are transactional. Return at most five unacknowledged commands,
  // repeating the same IDs until the node confirms or the delivery window closes.
  statements.push(expireCommands(db, now, !dispatchAllowed));
  if (dispatchAllowed) {
    statements.push(
      db.prepare(`UPDATE admin_settings SET data=json_set(data,'$.status','sent')
      WHERE ${enabled} AND key IN (SELECT key FROM admin_settings WHERE ${commandWhere} AND ${outstanding}
        ORDER BY json_extract(data,'$.createdAt'),key LIMIT 5) RETURNING data`),
    );
  }
  const batch = await db.batch<{ data: string }>(statements);
  const dispatch = dispatchAllowed
    ? batch
        .at(-1)!
        .results.map((row) => JSON.parse(row.data) as VpsCommandRecord)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    : [];

  if (fresh.length > 0) {
    const execCtx = (() => {
      try {
        return c.executionCtx;
      } catch {
        return null;
      }
    })();
    void writeAppLog(
      env,
      {
        level: fresh.some((a) => a.level === 'critical') ? 'error' : 'warn',
        source: 'server',
        category: 'network',
        message: `边缘节点告警：${fresh.map((a) => a.title).join('、')}`,
        path: '/api/vps/agent/sync',
        method: 'POST',
        status: 200,
        meta: { node: config.nodeName, alerts: fresh.map((a) => a.id) },
      },
      execCtx ? (p) => execCtx.waitUntil(p) : undefined,
    );
  }

  const view = await buildAgentView({ ...config, syncIntervalSec: nextSyncSec }, siteLimits, blockedIps);
  return c.json({
    ok: true,
    serverTime: new Date(now).toISOString(),
    view,
    commands: dispatch.map((cmd) => ({
      id: cmd.id,
      expiresAt: cmd.expiresAt,
      command: cmd.command,
      ...(cmd.arg ? { arg: cmd.arg } : {}),
    })),
  });
});

/* ------------------------------------------------------------------ */
/* Admin console                                                       */
/* ------------------------------------------------------------------ */

// Two fixed slots per device, alternating daily to avoid a midnight overwrite race.
// Store sums and counts only. The fixed metric allow-list also bounds SQL and storage.
function perfKey(day: string, group: string) {
  return 'perf:home:' + group + ':' + ((Date.parse(day) / 86400000) % 2);
}

vpsRoutes.post('/api/performance/sample', async (c) => {
  const ctx = c.get('cloudCtx');
  if (!ctx.policy.recordingEnabled || c.req.header('dnt') === '1' || c.req.header('sec-gpc') === '1')
    return c.body(null, 204);
  const body = await readBoundedJson(c.req.raw, 1024);
  if (
    (body.group !== 'mobile' && body.group !== 'desktop') ||
    body.ttfb === undefined ||
    Object.keys(body).some((k) => k !== 'group' && !PERF_METRICS.some((metric) => metric === k))
  ) {
    throw new ApiError('无效的性能样本', 400);
  }
  const day = currentUsageDay();
  const payload: Record<string, string | number> = { day, count: 1 };
  for (const metric of PERF_METRICS) {
    const value = body[metric];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 120000)
      throw new ApiError('无效的性能指标', 400);
    payload[metric] = value;
    payload[metric + 'N'] = 1;
  }
  const env = c.get('costEnv');
  if (await countRateLimit(env, 'perf:home:' + ctx.address, 60000, 8)) return c.body(null, 204);
  const updates = Object.keys(payload)
    .filter((k) => k !== 'day')
    .map((k) => `'$.${k}',coalesce(json_extract(data,'$.${k}'),0)+json_extract(excluded.data,'$.${k}')`)
    .join(',');
  await env.DB.prepare(
    `INSERT INTO admin_settings(key,data) VALUES (?,?) ON CONFLICT(key)
    DO UPDATE SET data=CASE WHEN json_extract(data,'$.day') = json_extract(excluded.data,'$.day')
    THEN json_set(data,${updates}) ELSE excluded.data END`,
  )
    .bind(perfKey(day, body.group), JSON.stringify(payload))
    .run();
  return c.body(null, 204);
});

async function readPerformance(db: D1Database): Promise<SitePerformance> {
  const day = currentUsageDay();
  const dayKey = 'api-requests:day:' + day;
  const monthKey = 'api-requests:' + currentUsageMonth();
  const groups = ['mobile', 'desktop'] as const;
  const result = await db
    .prepare(
      `SELECT key,data FROM admin_settings WHERE key IN (?,?)
    UNION ALL SELECT key,value AS data FROM usage_limits WHERE key IN (?,?)`,
    )
    .bind(...groups.map((group) => perfKey(day, group)), dayKey, monthKey)
    .all<{ key: string; data: string }>();
  const values = new Map(result.results.map((row) => [row.key, row.data]));
  const samples: PerfSegment[] = [];
  for (const group of groups) {
    const data = JSON.parse(values.get(perfKey(day, group)) || '{}');
    if (data.day !== day) continue;
    const averages: PerfSegment['averages'] = {};
    for (const key of PERF_METRICS) {
      if (data[key + 'N']) averages[key] = Math.round(data[key] / data[key + 'N']);
    }
    samples.push({ group, count: data.count, averages });
  }
  return {
    day,
    samples,
    dayCalls: Number(values.get(dayKey) || 0),
    monthCalls: Number(values.get(monthKey) || 0),
    dayBudget: DAILY_COST_LIMITS.apiRequests,
    monthBudget: COST_LIMITS.apiRequests,
  };
}

vpsRoutes.get('/api/admin/vps', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const env = c.get('costEnv');
  const db = env.DB;
  const now = Date.now();
  const [configRaw, latestRaw, historyRaw, dailyRaw, aliasesRaw, commands, siteLimits, countRow, performance] =
    await Promise.all([
      readAdminSetting(db, VPS_SETTING_CONFIG),
      readAdminSetting(db, VPS_SETTING_LATEST),
      readAdminSetting(db, VPS_SETTING_HISTORY),
      readAdminSetting(db, VPS_SETTING_DAILY),
      readAdminSetting(db, VPS_SETTING_ALIASES),
      readCommands(db, now),
      readSiteLimits(db),
      db.prepare("SELECT COUNT(*) AS cnt FROM security_blocks WHERE type = 'ip'").first<{ cnt: number }>(),
      readPerformance(db),
    ]);
  if (c.req.query('watch') === '1') await upsertAdminSetting(db, watchKey, String(now + 210_000)).run();
  const config = parseStoredVpsConfig(configRaw);
  const latest = parseLatest(latestRaw);
  const deviceAliases = parseStoredDeviceAliases(aliasesRaw);
  const reportIps = collectReportPublicIps(latest?.report);
  const ipGeoMap = reportIps.length > 0 ? await resolveIpGeoBatch(db, reportIps, false) : {};
  const tokenConfigured = (env.VPS_AGENT_TOKEN?.trim().length ?? 0) >= 32;
  const response: VpsStatusResponse = {
    performance,
    serverTime: new Date(now).toISOString(),
    agentTokenConfigured: tokenConfigured,
    config,
    siteLimits,
    latest: latest ? { nextSyncSec: latest.nextSyncSec, receivedAt: latest.receivedAt, report: latest.report } : null,
    history: parseStoredHistory(historyRaw).filter((p) => p.t > now - 86400000),
    daily: parseStoredDaily(dailyRaw),
    alerts: computeVpsAlerts({
      report: latest?.report ?? null,
      receivedAtMs: latest ? Date.parse(latest.receivedAt) : null,
      config: { ...config, syncIntervalSec: latest?.nextSyncSec ?? config.syncIntervalSec },
      tokenConfigured,
      now,
      aliases: deviceAliases,
    }),
    commands,
    siteBlockedIpCount: Number(countRow?.cnt ?? 0),
    deviceAliases,
    ipGeoMap,
  };
  return c.json(response);
});

vpsRoutes.put('/api/admin/vps/device-aliases', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const body = await readBoundedJson(c.req.raw, 32_768);
  const aliases = sanitizeDeviceAliases(body.aliases);
  await upsertAdminSetting(db, VPS_SETTING_ALIASES, JSON.stringify(aliases)).run();
  return c.json({ aliases });
});

vpsRoutes.post('/api/admin/vps/ip-geo', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const limitKey = `vps:ip-geo:${ctx.visitorId || ctx.address}`;
  if (await countRateLimit(env, limitKey, 60_000, 30)) {
    throw new ApiError('IP 归属查询过于频繁，请稍后再试', 429);
  }
  const body = await readBoundedJson(c.req.raw, 8_192);
  if (!Array.isArray(body.ips)) {
    throw new ApiError('ips 必须为数组', 400);
  }
  if (body.ips.length > 40) {
    throw new ApiError('单次最多查询 40 个 IP', 400);
  }
  const ips = body.ips.filter((item): item is string => typeof item === 'string');
  const geo = await resolveIpGeoBatch(env.DB, ips, true);
  return c.json({ geo });
});

function parseLiveRequestOrigin(req: Request): string {
  const rawOrigin = req.headers.get('origin')?.trim() || new URL(req.url).origin;
  try {
    const parsed = new URL(rawOrigin);
    const isHttps = parsed.protocol === 'https:';
    const isLoopback =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
    if ((isHttps || isLoopback) && parsed.origin === rawOrigin.toLowerCase()) {
      return parsed.origin;
    }
  } catch {
    /* Invalid origin */
  }
  return '';
}

async function maybeBuildSyncTrigger(env: AppBindings, req: Request): Promise<VpsDirectSyncTrigger | undefined> {
  const secret = env.VPS_AGENT_TOKEN?.trim() || '';
  if (secret.length < 32) return undefined;
  const origin = parseLiveRequestOrigin(req);
  if (!origin) return undefined;
  const signed = await signVpsSyncTriggerToken(secret, origin, Date.now(), VPS_SYNC_TRIGGER_TOKEN_TTL_SEC);
  return {
    syncUrl: VPS_LIVE_DEVICE_URL,
    token: signed.token,
    expiresAt: signed.expiresAt,
  };
}

vpsRoutes.post('/api/admin/vps/devices', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const db = env.DB;
  const body = await readBoundedJson(c.req.raw, 8_192);
  validateProxyDeviceInput(body);
  const operator = await confirmOperator(env, ctx, body.adminPassword);
  const current = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (body.updatedAt !== undefined && current.updatedAt !== body.updatedAt) {
    throw new ApiError('配置已变更，请刷新后再试', 409);
  }
  const existing = current.proxyDevices ?? [];
  if (existing.length >= VPS_MAX_PROXY_DEVICES) {
    throw new ApiError(`代理子设备最多 ${VPS_MAX_PROXY_DEVICES} 个`, 400);
  }
  const device = validateProxyDeviceInput(
    body,
    existing.map((d) => d.id),
  );
  const devices = [...existing, device];
  const next: VpsAgentConfig = {
    ...current,
    proxyDevices: devices,
    updatedAt: new Date().toISOString(),
  };
  await upsertAdminSetting(db, VPS_SETTING_CONFIG, JSON.stringify(next)).run();
  noteSecurityEvent(
    ctx,
    'policy',
    `操作人 ${operator} 新增代理子设备 ${device.id}（${device.label}，协议：${device.protocols.join('/')}）`,
  );
  const syncTrigger = next.controlEnabled ? await maybeBuildSyncTrigger(env, c.req.raw) : undefined;
  return c.json({ device, devices, config: next, ...(syncTrigger ? { syncTrigger } : {}) });
});

vpsRoutes.patch('/api/admin/vps/devices/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const db = env.DB;
  const id = (c.req.param('id') || '').trim();
  const idLower = id.toLowerCase();
  if (idLower === 'default' || idLower === 'api') {
    throw new ApiError('主账号或保留设备不可修改', 400);
  }
  if (!PROXY_DEVICE_PARAM_RE.test(id)) {
    throw new ApiError('无效的设备 ID', 400);
  }
  const body = await readBoundedJson(c.req.raw, 8_192);
  const operator = await confirmOperator(env, ctx, body.adminPassword);
  const current = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (body.updatedAt !== undefined && current.updatedAt !== body.updatedAt) {
    throw new ApiError('配置已变更，请刷新后再试', 409);
  }
  const existing = current.proxyDevices ?? [];
  const idx = existing.findIndex((d) => d.id === id);
  if (idx < 0) {
    throw new ApiError('未找到该代理子设备', 404);
  }
  const prev = existing[idx]!;
  const device = validateProxyDeviceInput({
    id: prev.id,
    label: body.label !== undefined ? body.label : prev.label,
    enabled: body.enabled !== undefined ? body.enabled : prev.enabled,
    protocols: body.protocols !== undefined ? body.protocols : prev.protocols,
    monthlyCapGb: body.monthlyCapGb !== undefined ? body.monthlyCapGb : prev.monthlyCapGb,
    note: body.note !== undefined ? body.note : prev.note,
    createdAt: prev.createdAt,
    expiresAt: body.expiresAt !== undefined ? body.expiresAt : prev.expiresAt,
    keyVersion: prev.keyVersion,
  });
  const devices = existing.map((d, i) => (i === idx ? device : d));
  const next: VpsAgentConfig = {
    ...current,
    proxyDevices: devices,
    updatedAt: new Date().toISOString(),
  };
  await upsertAdminSetting(db, VPS_SETTING_CONFIG, JSON.stringify(next)).run();
  noteSecurityEvent(
    ctx,
    'policy',
    `操作人 ${operator} 更新代理子设备 ${device.id}（${device.enabled ? '启用' : '停用'}，上限 ${device.monthlyCapGb} GB）`,
  );
  const syncTrigger = next.controlEnabled ? await maybeBuildSyncTrigger(env, c.req.raw) : undefined;
  return c.json({ device, devices, config: next, ...(syncTrigger ? { syncTrigger } : {}) });
});

vpsRoutes.post('/api/admin/vps/devices/:id/rotate', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const db = env.DB;
  const id = (c.req.param('id') || '').trim();
  const idLower = id.toLowerCase();
  if (idLower === 'default' || idLower === 'api') {
    throw new ApiError('主账号或保留设备不支持自动轮换密码', 400);
  }
  if (!PROXY_DEVICE_PARAM_RE.test(id)) {
    throw new ApiError('无效的设备 ID', 400);
  }
  const body = await readBoundedJson(c.req.raw, 4_096);
  const operator = await confirmOperator(env, ctx, body.adminPassword);
  const current = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (body.updatedAt !== undefined && current.updatedAt !== body.updatedAt) {
    throw new ApiError('配置已变更，请刷新后再试', 409);
  }
  const existing = current.proxyDevices ?? [];
  const idx = existing.findIndex((d) => d.id === id);
  if (idx < 0) {
    throw new ApiError('未找到该代理子设备', 404);
  }
  const prev = existing[idx]!;
  const nextVer = (prev.keyVersion ?? 1) + 1;
  if (nextVer > 10_000) {
    throw new ApiError('该设备凭据轮换次数已达上限，请重建设备', 400);
  }
  const device = validateProxyDeviceInput({ ...prev, keyVersion: nextVer });
  const devices = existing.map((d, i) => (i === idx ? device : d));
  const next: VpsAgentConfig = {
    ...current,
    proxyDevices: devices,
    updatedAt: new Date().toISOString(),
  };
  await upsertAdminSetting(db, VPS_SETTING_CONFIG, JSON.stringify(next)).run();
  noteSecurityEvent(ctx, 'policy', `操作人 ${operator} 轮换代理子设备 ${device.id} 凭据至 v${nextVer}`);
  const syncTrigger = next.controlEnabled ? await maybeBuildSyncTrigger(env, c.req.raw) : undefined;
  return c.json({ device, devices, config: next, ...(syncTrigger ? { syncTrigger } : {}) });
});

vpsRoutes.post('/api/admin/vps/devices/:id/export-token', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const db = env.DB;
  const id = (c.req.param('id') || '').trim();
  const idLower = id.toLowerCase();
  if (idLower === 'api' || (idLower !== 'default' && !PROXY_DEVICE_PARAM_RE.test(id))) {
    throw new ApiError('无效的设备 ID', 400);
  }
  const limitKey = `vps:dev-export:${ctx.visitorId || ctx.address}`;
  if (await countRateLimit(env, limitKey, 900_000, 15)) {
    throw new ApiError('凭据导出申请过于频繁，请稍后再试', 429);
  }
  const expected = env.VPS_AGENT_TOKEN?.trim() || '';
  if (expected.length < 32) {
    throw new ApiError('边缘节点同步密钥未配置，无法签发直连导出票据', 503);
  }
  const origin = parseLiveRequestOrigin(c.req.raw);
  if (!origin) {
    throw new ApiError('无效的请求来源', 400);
  }
  const body = await readBoundedJson(c.req.raw, 4_096);
  const operator = await confirmOperator(env, ctx, body.adminPassword);
  const current = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (idLower !== 'default') {
    const exists = (current.proxyDevices ?? []).some((d) => d.id === id);
    if (!exists) {
      throw new ApiError('未找到该代理子设备', 404);
    }
  }
  const signed = await signVpsDeviceExportToken(expected, origin, id, Date.now(), VPS_DEVICE_EXPORT_TOKEN_TTL_SEC);
  noteSecurityEvent(ctx, 'policy', `操作人 ${operator} 申请设备 ${id} 直连扫码/配置导出票据（60 秒一次性）`);
  return c.json({
    exportUrl: `${VPS_LIVE_DEVICE_URL}?id=${encodeURIComponent(id)}`,
    deviceId: id,
    token: signed.token,
    expiresAt: signed.expiresAt,
  } satisfies VpsDeviceExportTokenResponse);
});

vpsRoutes.post('/api/admin/vps/sync-now', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const limitKey = `vps:sync-now:${ctx.visitorId || ctx.address}`;
  if (await countRateLimit(env, limitKey, 900_000, 20)) {
    throw new ApiError('即时同步触发过于频繁，请稍后再试', 429);
  }
  const expected = env.VPS_AGENT_TOKEN?.trim() || '';
  if (expected.length < 32) {
    throw new ApiError('边缘节点同步密钥未配置', 503);
  }
  const origin = parseLiveRequestOrigin(c.req.raw);
  if (!origin) {
    throw new ApiError('无效的请求来源', 400);
  }
  const signed = await signVpsSyncTriggerToken(expected, origin, Date.now(), VPS_SYNC_TRIGGER_TOKEN_TTL_SEC);
  return c.json({
    syncUrl: VPS_LIVE_DEVICE_URL,
    token: signed.token,
    expiresAt: signed.expiresAt,
  } satisfies VpsDirectSyncTrigger);
});

vpsRoutes.delete('/api/admin/vps/devices/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const db = env.DB;
  const id = (c.req.param('id') || '').trim();
  const idLower = id.toLowerCase();
  if (idLower === 'default' || idLower === 'api') {
    throw new ApiError('主账号或保留设备不可删除', 400);
  }
  if (!PROXY_DEVICE_PARAM_RE.test(id)) {
    throw new ApiError('无效的设备 ID', 400);
  }
  const body = await readBoundedJson(c.req.raw, 4_096).catch(() => ({}) as Record<string, unknown>);
  const operator = await confirmOperator(env, ctx, body.adminPassword);
  const current = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (body.updatedAt !== undefined && current.updatedAt !== body.updatedAt) {
    throw new ApiError('配置已变更，请刷新后再试', 409);
  }
  const existing = current.proxyDevices ?? [];
  const removed = existing.find((d) => d.id === id);
  if (!removed) {
    throw new ApiError('未找到该代理子设备', 404);
  }
  const devices = existing.filter((d) => d.id !== id);
  const next: VpsAgentConfig = {
    ...current,
    proxyDevices: devices,
    updatedAt: new Date().toISOString(),
  };
  await upsertAdminSetting(db, VPS_SETTING_CONFIG, JSON.stringify(next)).run();
  noteSecurityEvent(ctx, 'policy', `操作人 ${operator} 删除代理子设备 ${removed.id}（${removed.label}）`);
  const syncTrigger = next.controlEnabled ? await maybeBuildSyncTrigger(env, c.req.raw) : undefined;
  return c.json({ ok: true, id: removed.id, devices, config: next, ...(syncTrigger ? { syncTrigger } : {}) });
});

vpsRoutes.post('/api/admin/vps/live-token', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const limitKey = `vps:live-token:${ctx.visitorId || ctx.address}`;
  if (await countRateLimit(env, limitKey, 900_000, 30)) {
    throw new ApiError('实时流令牌请求过于频繁，请稍后再试', 429);
  }
  const expected = env.VPS_AGENT_TOKEN?.trim() || '';
  if (expected.length < 32) {
    throw new ApiError('边缘节点同步密钥未配置，无法开启实时流', 503);
  }
  const origin = parseLiveRequestOrigin(c.req.raw);
  if (!origin) {
    throw new ApiError('无效的请求来源', 400);
  }
  const { token, expiresAt } = await signVpsLiveToken(expected, origin, Date.now(), VPS_LIVE_TOKEN_TTL_SEC);
  return c.json({
    streamUrl: VPS_LIVE_STREAM_URL,
    token,
    expiresAt,
    intervalSec: 1,
  } satisfies VpsLiveTokenResponse);
});

vpsRoutes.put('/api/admin/vps/config', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const env = c.get('costEnv');
  const db = env.DB;
  const body = await readBoundedJson(c.req.raw, 32_768);
  const operator = await confirmOperator(env, ctx, body.adminPassword);
  const current = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  const next: VpsAgentConfig = sanitizeVpsConfig(body, current);
  if (ipInCidrs(ctx.address, next.edge.extraBlockedIps)) throw new ApiError('边缘封禁列表包含当前管理 IP', 400);
  if (body.updatedAt !== undefined && current.updatedAt !== body.updatedAt)
    throw new ApiError('配置已变更，请刷新后再试', 409);
  const save = upsertAdminSetting(db, VPS_SETTING_CONFIG, JSON.stringify(next));
  await db.batch(next.controlEnabled ? [save] : [save, expireCommands(db, Date.now(), true)]);
  noteSecurityEvent(
    ctx,
    'policy',
    `操作人 ${operator} 更新节点配置，控制${next.controlEnabled ? '开启' : '关闭'}，代理${next.proxy.enabled ? '开启' : '关闭'}`,
  );
  const syncTrigger = await maybeBuildSyncTrigger(env, c.req.raw);
  return c.json({ config: next, ...(syncTrigger ? { syncTrigger } : {}) });
});

vpsRoutes.put('/api/admin/vps/site-limits', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const db = c.get('costEnv').DB;
  const body = await readBoundedJson(c.req.raw, 16_384);
  const operator = await confirmOperator(c.get('costEnv'), ctx, body.adminPassword);
  const current = await readSiteLimits(db);
  const next = sanitizeSiteLimits(body, current);
  if (body.updatedAt !== undefined && current.updatedAt !== body.updatedAt)
    throw new ApiError('限制已变更，请刷新后再试', 409);
  if (next.adminAllowedCidrs.length > 0 && ctx.isSharedMirrorEgress)
    throw new ApiError('请使用主站设置管理白名单', 400);
  if (next.adminAllowedCidrs.length > 0 && !ipInCidrs(ctx.address, next.adminAllowedCidrs)) {
    throw new ApiError(`当前 IP（${ctx.address}）不在白名单内，保存会把你自己锁在后台之外`, 400);
  }
  await db
    .prepare(
      'INSERT INTO security_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    .bind(SITE_LIMITS_SETTING, JSON.stringify(next))
    .run();
  noteSecurityEvent(ctx, 'policy', `操作人 ${operator} 更新站点自定义安全限制`);
  return c.json({ siteLimits: next });
});

vpsRoutes.post('/api/admin/vps/commands', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const db = c.get('costEnv').DB;
  const body = await readBoundedJson(c.req.raw, 4_096);
  const parsed = parseVpsCommand(body);
  const config = parseStoredVpsConfig(await readAdminSetting(db, VPS_SETTING_CONFIG));
  if (!config.controlEnabled) throw new ApiError('远程控制未启用', 403);
  const operator = await confirmOperator(c.get('costEnv'), ctx, body.adminPassword);
  const now = Date.now();
  const record: VpsCommandRecord = {
    id: `cmd_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    command: parsed.command,
    ...(parsed.arg ? { arg: parsed.arg } : {}),
    createdAt: new Date(now).toISOString(),
    operator,
    expiresAt: new Date(now + Math.max(600_000, config.syncIntervalSec * 3000)).toISOString(),
    status: 'pending',
  };
  const [, queued] = await db.batch([
    expireCommands(db, now),
    db
      .prepare(
        `INSERT INTO admin_settings(key,data) SELECT ?,? WHERE ${enabled}
      AND (SELECT count(*) FROM admin_settings WHERE ${commandWhere} AND ${outstanding})<10`,
      )
      .bind(commandPrefix + record.id, JSON.stringify(record)),
    db
      .prepare(
        `DELETE FROM admin_settings WHERE key IN (SELECT key FROM admin_settings WHERE ${commandWhere} AND NOT (${outstanding})
      ORDER BY json_extract(data,'$.createdAt') DESC LIMIT -1 OFFSET ?)`,
      )
      .bind(VPS_COMMANDS_MAX),
  ]);
  if (!queued?.meta.changes) throw new ApiError('控制已关闭或待执行指令过多', 429);
  noteSecurityEvent(ctx, 'policy', `操作人 ${operator} 下发指令 ${record.command} ${record.id}`);
  return c.json({ command: record });
});

/** Cron hook: surfaces a persistent offline node in the system log. */
export async function sweepVpsMonitor(env: AppBindings, now: number): Promise<void> {
  const latest = parseLatest(await readAdminSetting(env.DB, VPS_SETTING_LATEST));
  if (!latest) return;
  const config = parseStoredVpsConfig(await readAdminSetting(env.DB, VPS_SETTING_CONFIG));
  const staleLimit = Math.max((latest.nextSyncSec ?? config.syncIntervalSec) * 3, 180) * 1000;
  const age = now - Date.parse(latest.receivedAt);
  if (age > staleLimit) {
    await writeAppLog(env, {
      level: 'error',
      source: 'server',
      category: 'network',
      message: `边缘节点 ${config.nodeName} 已离线 ${Math.round(age / 60_000)} 分钟`,
      path: '/cron/vps-monitor',
      method: 'CRON',
      status: 0,
      meta: { lastSeen: latest.receivedAt },
    });
  }
}
