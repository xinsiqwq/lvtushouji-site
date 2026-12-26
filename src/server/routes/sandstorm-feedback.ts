import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import {
  FEEDBACK_LIMITS,
  isValidFeedbackCategory,
  isValidFeedbackSeverity,
  isValidFeedbackStatus,
  redactSensitiveString,
  validateAndSanitizeFeedbackPayload,
  type FeedbackCategory,
  type FeedbackDetailRecord,
  type FeedbackListResponse,
  type FeedbackSeverity,
  type FeedbackStatus,
  type FeedbackStatusCounts,
  type FeedbackSubmitResponse,
  type FeedbackSummaryItem,
} from '../../shared/sandstorm-feedback';
import { writeAppLog } from '../lib/app-logger';
import { timingSafeEqualText } from '../lib/constant-time';
import {
  digestHex,
  parseDevice,
  readBoundedJson,
  requireCloudAdmin,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const sandstormFeedbackRoutes = new Hono<{
  Bindings: AppBindings;
  Variables: AppVariables;
}>();

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_LIMIT_MAX_REPORTS = 10;
// 64 KiB state + 360 KiB Data URL screenshot (368,640 chars, ~270 KiB decoded image) + metadata headroom
const MAX_REQUEST_BODY_BYTES = FEEDBACK_LIMITS.maxRequestBodyBytes;

const FEEDBACK_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS sandstorm_feedback_reports (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    user_id TEXT,
    player_name TEXT,
    category TEXT NOT NULL CHECK(category IN ('render_flicker', 'net_sync', 'gameplay_bug', 'controls_stuck', 'audio_ui', 'performance', 'other')),
    severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
    summary TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    repro_steps TEXT NOT NULL DEFAULT '',
    mode TEXT,
    map TEXT,
    is_online INTEGER NOT NULL DEFAULT 0 CHECK(is_online IN (0, 1)),
    room_code TEXT,
    client_version TEXT,
    fps REAL,
    rtt_ms REAL,
    error_count INTEGER NOT NULL DEFAULT 0,
    state_json TEXT NOT NULL,
    screenshot_data_url TEXT,
    client_ip_hash TEXT NOT NULL,
    user_agent TEXT,
    reporter_token_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'triaged', 'resolved', 'closed')),
    admin_note TEXT NOT NULL DEFAULT ''
  )`,
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_feedback_created ON sandstorm_feedback_reports(created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_feedback_status_category ON sandstorm_feedback_reports(status, category)',
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_feedback_map_mode ON sandstorm_feedback_reports(map, mode)',
];

const ensuredDbs = new WeakSet<D1Database>();

export async function ensureSandstormFeedbackTable(db: D1Database): Promise<void> {
  if (ensuredDbs.has(db)) return;
  await db.batch(FEEDBACK_DDL_STATEMENTS.map((sql) => db.prepare(sql)));
  ensuredDbs.add(db);
}

function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function randomHex(bytesLen: number): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function generateReportId(nowDate: Date): string {
  const y = nowDate.getUTCFullYear();
  const m = String(nowDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(nowDate.getUTCDate()).padStart(2, '0');
  const suffix = randomHex(3).toUpperCase();
  return `FB-${y}${m}${d}-${suffix}`;
}

function hasAdminSession(ctx: CloudContext): boolean {
  const hasAdminUser =
    ctx.isAdmin && Boolean(ctx.user && ctx.user.role === 'admin' && ctx.userSessionId);
  const hasLegacyAdmin = ctx.configured && ctx.authenticated && Boolean(ctx.sessionId);
  return hasAdminUser || hasLegacyAdmin;
}

function getWaitUntilSafe(c: {
  executionCtx: { waitUntil(promise: Promise<unknown>): void };
}): ((p: Promise<unknown>) => void) | undefined {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      return (p) => c.executionCtx.waitUntil(p);
    }
  } catch {
    /* Unit tests without ExecutionContext */
  }
  return undefined;
}

interface FeedbackSummaryRow {
  id: string;
  created_at: string;
  user_id: string | null;
  player_name: string | null;
  category: string;
  severity: string;
  summary: string;
  description: string;
  repro_steps: string;
  mode: string | null;
  map: string | null;
  is_online: number;
  room_code: string | null;
  client_version: string | null;
  fps: number | null;
  rtt_ms: number | null;
  error_count: number;
  has_screenshot: number;
  status: string;
  admin_note: string;
}

interface FeedbackDetailRow extends Omit<FeedbackSummaryRow, 'has_screenshot'> {
  state_json: string;
  screenshot_data_url: string | null;
  user_agent: string | null;
  reporter_token_hash: string;
}

function mapSummaryRow(row: FeedbackSummaryRow): FeedbackSummaryItem {
  return {
    id: row.id,
    createdAt: row.created_at,
    userId: row.user_id || null,
    playerName: row.player_name || null,
    category: (isValidFeedbackCategory(row.category) ? row.category : 'other') as FeedbackCategory,
    severity: (isValidFeedbackSeverity(row.severity) ? row.severity : 'medium') as FeedbackSeverity,
    summary: row.summary,
    description: row.description || '',
    reproSteps: row.repro_steps || '',
    mode: row.mode || null,
    map: row.map || null,
    isOnline: Number(row.is_online) === 1,
    roomCode: row.room_code || null,
    clientVersion: row.client_version || null,
    fps: row.fps !== null && row.fps !== undefined ? Number(row.fps) : null,
    rttMs: row.rtt_ms !== null && row.rtt_ms !== undefined ? Number(row.rtt_ms) : null,
    errorCount: Number(row.error_count ?? 0),
    hasScreenshot: Number(row.has_screenshot) === 1,
    status: (isValidFeedbackStatus(row.status) ? row.status : 'open') as FeedbackStatus,
    adminNote: row.admin_note || '',
  };
}

/**
 * POST /api/sandstorm/feedback
 * Accepts guest or authenticated user issue reports with real runtime state snapshots.
 */
sandstormFeedbackRoutes.post('/api/sandstorm/feedback', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');
  const db = costEnv.DB;

  await ensureSandstormFeedbackTable(db);

  const clientIpHash = await digestHex(`sandstorm-feedback-ip-v1:${ctx.address || 'unknown'}`);
  const windowCutoffIso = new Date(Date.now() - RATE_LIMIT_WINDOW_MS).toISOString();
  const rateRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
         FROM sandstorm_feedback_reports
        WHERE client_ip_hash = ? AND created_at >= ?`,
    )
    .bind(clientIpHash, windowCutoffIso)
    .first<{ cnt: number }>();

  if (Number(rateRow?.cnt ?? 0) >= RATE_LIMIT_MAX_REPORTS) {
    return c.json({ error: '反馈提交过于频繁，请 10 分钟后再试' }, 429);
  }

  let rawBody: Record<string, unknown>;
  try {
    rawBody = await readBoundedJson(c.req.raw, MAX_REQUEST_BODY_BYTES);
  } catch (err) {
    const status =
      err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 400;
    const msg =
      status === 413
        ? `反馈请求体总体积超过 512 KiB（${MAX_REQUEST_BODY_BYTES} 字节）上限，请精简描述或缩小截图后重试`
        : err instanceof Error && err.message
          ? err.message
          : '反馈 JSON 格式无效';
    throw new ApiError(msg, status === 413 ? 413 : 400);
  }

  const validated = validateAndSanitizeFeedbackPayload(rawBody);
  if (!validated.ok) {
    throw new ApiError(validated.error, 400);
  }
  const data = validated.value;

  const nowDate = new Date();
  const createdAt = nowDate.toISOString();
  const reporterToken = randomHex(16);
  const reporterTokenHash = await digestHex(`sandstorm-feedback-token-v1:${reporterToken}`);
  const userId = ctx.user?.id ?? null;
  const playerName = data.playerName || ctx.user?.displayName || null;
  const rawUa = (c.req.header('user-agent') || '').trim().slice(0, 300);
  const userAgent = rawUa ? redactSensitiveString(rawUa) : null;

  let reportId = '';
  let inserted = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    reportId = generateReportId(nowDate);
    try {
      await db
        .prepare(
          `INSERT INTO sandstorm_feedback_reports (
             id, created_at, user_id, player_name,
             category, severity, summary, description, repro_steps,
             mode, map, is_online, room_code, client_version,
             fps, rtt_ms, error_count,
             state_json, screenshot_data_url,
             client_ip_hash, user_agent, reporter_token_hash,
             status, admin_note
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '')`,
        )
        .bind(
          reportId,
          createdAt,
          userId,
          playerName,
          data.category,
          data.severity,
          data.summary,
          data.description,
          data.reproSteps,
          data.extracted.mode,
          data.extracted.map,
          data.extracted.isOnline ? 1 : 0,
          data.extracted.roomCode,
          data.clientVersion || null,
          data.extracted.fps,
          data.extracted.rttMs,
          data.extracted.errorCount,
          data.stateJson,
          data.screenshotDataUrl,
          clientIpHash,
          userAgent,
          reporterTokenHash,
        )
        .run();
      inserted = true;
      break;
    } catch (err) {
      if (!String(err).toLowerCase().includes('unique')) {
        throw err;
      }
    }
  }
  if (!inserted) {
    throw new ApiError('生成反馈单号失败，请重试', 503);
  }

  // Only critical reports emit a lightweight reminder into app_logs (non-critical reports live solely in the dedicated Feedback panel)
  if (data.severity === 'critical') {
    try {
      const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
      const device = parseDevice(c.req.raw);
      await writeAppLog(
        costEnv,
        {
          level: 'error',
          source: 'server',
          category: 'sandstorm',
          message: `[紧急问题反馈] [${reportId}] (${data.category}): ${data.summary} → 前往「问题反馈」页查看现场`,
          path: '/api/sandstorm/feedback',
          method: 'POST',
          status: 201,
          visitorId: ctx.visitorId,
          address: ctx.address,
          colo: typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
          host: new URL(c.req.url).host,
          device: { browser: device.browser, os: device.os, type: device.type },
          meta: {
            reportId,
            feedbackTabUrl: `/admin?tab=feedback&id=${encodeURIComponent(reportId)}`,
            category: data.category,
            severity: data.severity,
            mode: data.extracted.mode,
            map: data.extracted.map,
            isOnline: data.extracted.isOnline,
            fps: data.extracted.fps,
            rttMs: data.extracted.rttMs,
            errorCount: data.extracted.errorCount,
            hasScreenshot: Boolean(data.screenshotDataUrl),
            screenshotChars: data.screenshotMeta?.dataUrlChars ?? 0,
            screenshotDecodedBytes: data.screenshotMeta?.decodedBytes ?? 0,
            userId,
          },
        },
        getWaitUntilSafe(c),
      );
    } catch {
      /* Non-fatal if app_logs is unavailable in minimal environments */
    }
  }

  const resBody: FeedbackSubmitResponse = {
    ok: true,
    reportId,
    reporterToken,
    createdAt,
    errorCount: data.extracted.errorCount,
  };
  return c.json(resBody, 201);
});

/**
 * GET /api/sandstorm/feedback
 * Admin-only filterable summary list (excludes heavy screenshot_data_url and state_json).
 */
sandstormFeedbackRoutes.get('/api/sandstorm/feedback', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  await ensureSandstormFeedbackTable(db);

  const category = (c.req.query('category') || '').trim();
  const status = (c.req.query('status') || '').trim();
  const map = (c.req.query('map') || '').trim().slice(0, 32);
  const mode = (c.req.query('mode') || '').trim().slice(0, 32);
  const severity = (c.req.query('severity') || '').trim();
  const hasScreenshot = (c.req.query('hasScreenshot') || '').trim();
  const hasErrors = (c.req.query('hasErrors') || '').trim();
  const q = (c.req.query('q') || '').trim().slice(0, 100);

  const rawLimit = Number(c.req.query('limit') ?? 30);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 30;
  const rawOffset = Number(c.req.query('offset') ?? 0);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;

  const where: string[] = [];
  const binds: unknown[] = [];

  if (category && category !== 'all') {
    if (!isValidFeedbackCategory(category)) {
      throw new ApiError('无效的 category 筛选参数', 400);
    }
    where.push('category = ?');
    binds.push(category);
  }
  if (status && status !== 'all') {
    if (!isValidFeedbackStatus(status)) {
      throw new ApiError('无效的 status 筛选参数', 400);
    }
    where.push('status = ?');
    binds.push(status);
  }
  if (severity && severity !== 'all') {
    if (!isValidFeedbackSeverity(severity)) {
      throw new ApiError('无效的 severity 筛选参数', 400);
    }
    where.push('severity = ?');
    binds.push(severity);
  }
  if (hasScreenshot === '1' || hasScreenshot === 'true') {
    where.push("screenshot_data_url IS NOT NULL AND screenshot_data_url != ''");
  }
  if (hasErrors === '1' || hasErrors === 'true') {
    where.push('error_count > 0');
  }
  if (map) {
    where.push('map = ?');
    binds.push(map);
  }
  if (mode) {
    where.push('mode = ?');
    binds.push(mode);
  }
  if (q) {
    const pattern = `%${escapeSqlLikePattern(q)}%`;
    where.push(
      "(id LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR player_name LIKE ? ESCAPE '\\' OR map LIKE ? ESCAPE '\\' OR mode LIKE ? ESCAPE '\\')",
    );
    binds.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const [rowsRes, countRes, statsRes] = await db.batch([
    db
      .prepare(
        `SELECT id, created_at, user_id, player_name,
                category, severity, summary, description, repro_steps,
                mode, map, is_online, room_code, client_version,
                fps, rtt_ms, error_count,
                CASE WHEN screenshot_data_url IS NOT NULL AND screenshot_data_url != '' THEN 1 ELSE 0 END AS has_screenshot,
                status, admin_note
           FROM sandstorm_feedback_reports
          ${whereSql}
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...binds, limit, offset),
    db
      .prepare(`SELECT COUNT(*) AS total FROM sandstorm_feedback_reports ${whereSql}`)
      .bind(...binds),
    db.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS open_cnt,
              COALESCE(SUM(CASE WHEN status = 'triaged' THEN 1 ELSE 0 END), 0) AS triaged_cnt,
              COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0) AS resolved_cnt,
              COALESCE(SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END), 0) AS closed_cnt,
              COALESCE(SUM(CASE WHEN status = 'open' AND severity = 'critical' THEN 1 ELSE 0 END), 0) AS critical_open_cnt,
              COALESCE(SUM(CASE WHEN screenshot_data_url IS NOT NULL AND screenshot_data_url != '' THEN 1 ELSE 0 END), 0) AS with_shot_cnt,
              COALESCE(SUM(CASE WHEN error_count > 0 THEN 1 ELSE 0 END), 0) AS with_err_cnt
         FROM sandstorm_feedback_reports`,
    ),
  ]);

  const rows = (rowsRes?.results ?? []) as FeedbackSummaryRow[];
  const totalRow = (countRes?.results?.[0] ?? {}) as { total?: number };
  const statsRow = (statsRes?.results?.[0] ?? {}) as {
    total?: number;
    open_cnt?: number;
    triaged_cnt?: number;
    resolved_cnt?: number;
    closed_cnt?: number;
    critical_open_cnt?: number;
    with_shot_cnt?: number;
    with_err_cnt?: number;
  };

  const counts: FeedbackStatusCounts = {
    open: Number(statsRow.open_cnt ?? 0),
    triaged: Number(statsRow.triaged_cnt ?? 0),
    resolved: Number(statsRow.resolved_cnt ?? 0),
    closed: Number(statsRow.closed_cnt ?? 0),
    total: Number(statsRow.total ?? 0),
    criticalOpen: Number(statsRow.critical_open_cnt ?? 0),
    withScreenshot: Number(statsRow.with_shot_cnt ?? 0),
    withErrors: Number(statsRow.with_err_cnt ?? 0),
  };

  const response: FeedbackListResponse = {
    ok: true,
    items: rows.map(mapSummaryRow),
    total: Number(totalRow.total ?? 0),
    limit,
    offset,
    counts,
  };
  return c.json(response);
});

/**
 * POST /api/sandstorm/feedback/batch
 * Admin-only batch status and/or adminNote update (ideal after an Agent resolves a batch of issues).
 */
sandstormFeedbackRoutes.post('/api/sandstorm/feedback/batch', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  await ensureSandstormFeedbackTable(db);

  let body: Record<string, unknown>;
  try {
    body = await readBoundedJson(c.req.raw, 32 * 1024);
  } catch {
    throw new ApiError('请求体必须为有效的 JSON 对象', 400);
  }

  if (!Array.isArray(body.ids)) {
    throw new ApiError('ids 必须为反馈单号数组', 400);
  }
  const uniqueIds = Array.from(
    new Set(
      body.ids
        .filter((item): item is string => typeof item === 'string')
        .map((id) => id.trim().slice(0, 64))
        .filter(Boolean),
    ),
  );
  if (uniqueIds.length === 0 || uniqueIds.length > 50) {
    throw new ApiError('单次批量操作需选择 1～50 条反馈记录', 400);
  }

  let nextStatus: FeedbackStatus | undefined;
  if (body.status !== undefined) {
    if (!isValidFeedbackStatus(body.status)) {
      throw new ApiError('status 必须为 open、triaged、resolved 或 closed', 400);
    }
    nextStatus = body.status;
  }

  let nextNote: string | undefined;
  if (body.adminNote !== undefined) {
    if (typeof body.adminNote !== 'string') {
      throw new ApiError('adminNote 必须为字符串', 400);
    }
    const trimmed = body.adminNote
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
      .trim();
    if (trimmed.length > FEEDBACK_LIMITS.adminNoteMaxLen) {
      throw new ApiError(`adminNote 不能超过 ${FEEDBACK_LIMITS.adminNoteMaxLen} 个字符`, 400);
    }
    nextNote = trimmed;
  }

  if (nextStatus === undefined && nextNote === undefined) {
    throw new ApiError('请至少提供 status 或 adminNote 字段', 400);
  }

  const appendNote = Boolean(body.appendNote);
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const existingRes = await db
    .prepare(`SELECT id, status, admin_note FROM sandstorm_feedback_reports WHERE id IN (${placeholders})`)
    .bind(...uniqueIds)
    .all<{ id: string; status: string; admin_note: string }>();

  const existingRows = existingRes.results ?? [];
  if (existingRows.length === 0) {
    throw new ApiError('未找到匹配的反馈记录', 404);
  }

  const statements = existingRows.map((row) => {
    const finalStatus = nextStatus ?? row.status;
    let finalNote = row.admin_note || '';
    if (nextNote !== undefined) {
      if (appendNote && finalNote && nextNote) {
        finalNote = `${finalNote}\n${nextNote}`.slice(0, FEEDBACK_LIMITS.adminNoteMaxLen);
      } else {
        finalNote = nextNote;
      }
    }
    return db
      .prepare('UPDATE sandstorm_feedback_reports SET status = ?, admin_note = ? WHERE id = ?')
      .bind(finalStatus, finalNote, row.id);
  });

  await db.batch(statements);

  return c.json({
    ok: true,
    updated: existingRows.length,
    ids: existingRows.map((row) => row.id),
  });
});

/**
 * GET /api/sandstorm/feedback/:id
 * Accessible by Admin OR by reporter presenting matching X-Feedback-Token header / ?token= query param.
 */
sandstormFeedbackRoutes.get('/api/sandstorm/feedback/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  const db = c.get('costEnv').DB;
  await ensureSandstormFeedbackTable(db);

  const reportId = (c.req.param('id') || '').trim().slice(0, 64);
  if (!reportId) {
    throw new ApiError('缺少反馈单号', 400);
  }

  const isAdmin = hasAdminSession(ctx);
  const suppliedToken = (
    c.req.header('x-feedback-token') ||
    c.req.query('token') ||
    ''
  ).trim();

  if (!isAdmin && !suppliedToken) {
    throw new ApiError('需要管理员权限或有效的反馈凭证 (X-Feedback-Token)', 401);
  }

  const row = await db
    .prepare(
      `SELECT id, created_at, user_id, player_name,
              category, severity, summary, description, repro_steps,
              mode, map, is_online, room_code, client_version,
              fps, rtt_ms, error_count,
              state_json, screenshot_data_url, user_agent,
              reporter_token_hash, status, admin_note
         FROM sandstorm_feedback_reports
        WHERE id = ?
        LIMIT 1`,
    )
    .bind(reportId)
    .first<FeedbackDetailRow>();

  if (!row) {
    throw new ApiError(isAdmin ? '未找到对应的反馈记录' : '无权查看该反馈记录', isAdmin ? 404 : 403);
  }

  if (!isAdmin) {
    const suppliedHash = await digestHex(`sandstorm-feedback-token-v1:${suppliedToken}`);
    const ok = await timingSafeEqualText(suppliedHash, row.reporter_token_hash);
    if (!ok) {
      throw new ApiError('反馈凭证无效', 403);
    }
  }

  let parsedState: Record<string, unknown> = {};
  try {
    const decoded = JSON.parse(row.state_json) as unknown;
    if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
      parsedState = decoded as Record<string, unknown>;
    }
  } catch {
    parsedState = {};
  }

  const report: FeedbackDetailRecord = {
    id: row.id,
    createdAt: row.created_at,
    userId: row.user_id || null,
    playerName: row.player_name || null,
    category: (isValidFeedbackCategory(row.category) ? row.category : 'other') as FeedbackCategory,
    severity: (isValidFeedbackSeverity(row.severity) ? row.severity : 'medium') as FeedbackSeverity,
    summary: row.summary,
    description: row.description || '',
    reproSteps: row.repro_steps || '',
    mode: row.mode || null,
    map: row.map || null,
    isOnline: Number(row.is_online) === 1,
    roomCode: row.room_code || null,
    clientVersion: row.client_version || null,
    fps: row.fps !== null && row.fps !== undefined ? Number(row.fps) : null,
    rttMs: row.rtt_ms !== null && row.rtt_ms !== undefined ? Number(row.rtt_ms) : null,
    errorCount: Number(row.error_count ?? 0),
    state: parsedState,
    screenshotDataUrl: row.screenshot_data_url || null,
    userAgent: row.user_agent || null,
    status: (isValidFeedbackStatus(row.status) ? row.status : 'open') as FeedbackStatus,
    adminNote: row.admin_note || '',
  };

  return c.json({ ok: true, report });
});

/**
 * PATCH /api/sandstorm/feedback/:id
 * Admin-only status and adminNote update.
 */
sandstormFeedbackRoutes.patch('/api/sandstorm/feedback/:id', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  await ensureSandstormFeedbackTable(db);

  const reportId = (c.req.param('id') || '').trim().slice(0, 64);
  if (!reportId) {
    throw new ApiError('缺少反馈单号', 400);
  }

  let body: Record<string, unknown>;
  try {
    body = await readBoundedJson(c.req.raw, 8 * 1024);
  } catch {
    throw new ApiError('请求体必须为有效的 JSON 对象', 400);
  }

  const existing = await db
    .prepare('SELECT id, status, admin_note FROM sandstorm_feedback_reports WHERE id = ? LIMIT 1')
    .bind(reportId)
    .first<{ id: string; status: string; admin_note: string }>();
  if (!existing) {
    throw new ApiError('未找到对应的反馈记录', 404);
  }

  let nextStatus = existing.status;
  let nextAdminNote = existing.admin_note;
  let changed = false;

  if (body.status !== undefined) {
    if (!isValidFeedbackStatus(body.status)) {
      throw new ApiError('status 必须为 open、triaged、resolved 或 closed', 400);
    }
    nextStatus = body.status;
    changed = true;
  }

  if (body.adminNote !== undefined) {
    if (typeof body.adminNote !== 'string') {
      throw new ApiError('adminNote 必须为字符串', 400);
    }
    const trimmed = body.adminNote
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
      .trim();
    if (trimmed.length > FEEDBACK_LIMITS.adminNoteMaxLen) {
      throw new ApiError(`adminNote 不能超过 ${FEEDBACK_LIMITS.adminNoteMaxLen} 个字符`, 400);
    }
    nextAdminNote = trimmed;
    changed = true;
  }

  if (!changed) {
    throw new ApiError('请至少提供 status 或 adminNote 字段', 400);
  }

  await db
    .prepare('UPDATE sandstorm_feedback_reports SET status = ?, admin_note = ? WHERE id = ?')
    .bind(nextStatus, nextAdminNote, reportId)
    .run();

  return c.json({
    ok: true,
    report: {
      id: reportId,
      status: nextStatus as FeedbackStatus,
      adminNote: nextAdminNote,
    },
  });
});

/**
 * DELETE /api/sandstorm/feedback/:id
 * Admin-only deletion for spam, duplicate, or test reports.
 */
sandstormFeedbackRoutes.delete('/api/sandstorm/feedback/:id', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  await ensureSandstormFeedbackTable(db);

  const reportId = (c.req.param('id') || '').trim().slice(0, 64);
  if (!reportId) {
    throw new ApiError('缺少反馈单号', 400);
  }

  const existing = await db
    .prepare('SELECT id FROM sandstorm_feedback_reports WHERE id = ? LIMIT 1')
    .bind(reportId)
    .first<{ id: string }>();
  if (!existing) {
    throw new ApiError('未找到对应的反馈记录', 404);
  }

  await db.prepare('DELETE FROM sandstorm_feedback_reports WHERE id = ?').bind(reportId).run();

  return c.json({ ok: true, deletedId: reportId });
});
