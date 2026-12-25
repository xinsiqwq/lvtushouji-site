import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { PERF_METRICS, type SitePerformance, type PerfSegment } from '../../shared/vps-types';
import type {
  SiteSecurityLimits,
  VpsAgentConfig,
  VpsAgentReport,
  VpsCommandRecord,
  VpsLiveTokenResponse,
  VpsStatusResponse,
} from '../../shared/vps-types';
import { writeAppLog } from '../lib/app-logger';
import { ipInCidrs, parseIp } from '../lib/ip-cidr';
import {
  appendHistory,
  buildAgentView,
  buildHistoryPoint,
  computeVpsAlerts,
  isFreshAgentTimestamp,
  parseStoredDaily,
  parseStoredHistory,
  parseStoredSiteLimits,
  parseStoredVpsConfig,
  parseVpsCommand,
  sanitizeAgentReport,
  sanitizeSiteLimits,
  sanitizeVpsConfig,
  signVpsLiveToken,
  SITE_LIMITS_SETTING,
  updateDailyHistory,
  VPS_COMMANDS_MAX,
  VPS_LIVE_STREAM_URL,
  VPS_LIVE_TOKEN_TTL_SEC,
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

  const body = await readBoundedJson(c.req.raw, 65_536);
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
  const [latestRaw, historyRaw, dailyRaw, siteLimits, blockedIps, nextSyncSec] = await Promise.all([
    readAdminSetting(db, VPS_SETTING_LATEST),
    readAdminSetting(db, VPS_SETTING_HISTORY),
    readAdminSetting(db, VPS_SETTING_DAILY),
    readSiteLimits(db),
    loadSiteBlockedIps(db),
    syncDelay(db, config, now),
  ]);
  const previous = parseLatest(latestRaw);
  const iso = new Date(now).toISOString();
  const dispatchAllowed = config.controlEnabled && report.applied.localControlAllowed === true;
  const alerts = computeVpsAlerts({ report, receivedAtMs: now, config, tokenConfigured: true, now });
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
  const [configRaw, latestRaw, historyRaw, dailyRaw, commands, siteLimits, countRow, performance] = await Promise.all([
    readAdminSetting(db, VPS_SETTING_CONFIG),
    readAdminSetting(db, VPS_SETTING_LATEST),
    readAdminSetting(db, VPS_SETTING_HISTORY),
    readAdminSetting(db, VPS_SETTING_DAILY),
    readCommands(db, now),
    readSiteLimits(db),
    db.prepare("SELECT COUNT(*) AS cnt FROM security_blocks WHERE type = 'ip'").first<{ cnt: number }>(),
    readPerformance(db),
  ]);
  if (c.req.query('watch') === '1') await upsertAdminSetting(db, watchKey, String(now + 210_000)).run();
  const config = parseStoredVpsConfig(configRaw);
  const latest = parseLatest(latestRaw);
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
    }),
    commands,
    siteBlockedIpCount: Number(countRow?.cnt ?? 0),
  };
  return c.json(response);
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
  const rawOrigin = c.req.header('origin')?.trim() || new URL(c.req.url).origin;
  let origin = '';
  try {
    const parsed = new URL(rawOrigin);
    const isHttps = parsed.protocol === 'https:';
    const isLoopback =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
    if ((isHttps || isLoopback) && parsed.origin === rawOrigin.toLowerCase()) {
      origin = parsed.origin;
    }
  } catch {
    /* Invalid origin */
  }
  if (!origin) {
    throw new ApiError('无效的请求来源', 400);
  }
  const { token, expiresAt } = await signVpsLiveToken(expected, origin, Date.now(), VPS_LIVE_TOKEN_TTL_SEC);
  return c.json({
    streamUrl: VPS_LIVE_STREAM_URL,
    token,
    expiresAt,
    intervalSec: 2,
  } satisfies VpsLiveTokenResponse);
});

vpsRoutes.put('/api/admin/vps/config', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const db = c.get('costEnv').DB;
  const body = await readBoundedJson(c.req.raw, 32_768);
  const operator = await confirmOperator(c.get('costEnv'), ctx, body.adminPassword);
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
  return c.json({ config: next });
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
