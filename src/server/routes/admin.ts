import { journeyDependents, mediaDependents } from '../db/permanent-delete';
import { createCloudBackup, validateSafeR2Key } from '../lib/cloud-backup';
import { Hono, type Context } from 'hono';
import { normalizeRoomCode } from '../../shared/arena-utils';
import { ApiError } from '../../shared/errors';
import { CLOUD_MEDIA_LIMITS } from '../../shared/media-formats';
import {
  computeEffectiveUnlockedItems,
  isValidParkourTrack,
  isValidSandstormCharm,
  isValidSandstormMap,
  isValidSandstormSkin,
  normalizeSandstormMapId,
  normalizeUnlockedItems,
  SANDSTORM_CHARM_IDS,
  SANDSTORM_HONOR_IDS,
  SANDSTORM_SKIN_IDS,
  type SandstormParkourTrack,
  type SandstormUnlockedItems,
} from '../../shared/sandstorm-catalog';
import {
  computeSandstormRank,
  isAvatarPreset,
} from '../../shared/sandstorm-ranks';
import {
  DEFAULT_SITE_SETTINGS,
  type AccountRole,
  type AccountStatus,
  type AdminClipboardSummary,
  type AdminMaintenanceCleanupResult,
  type AdminSandstormGrantResponse,
  type AdminSandstormParkourListResponse,
  type AdminSandstormRoomCloseResponse,
  type AdminSandstormUserItem,
  type AdminSandstormUsersResponse,
  type AdminSnapshot,
  type AdminUserDetailResponse,
  type AdminUserSummary,
  type AdminUsersListResponse,
  type DeviceInfo,
  type HomeShowcaseFrame,
  type Journey,
  type JourneyCommentItem,
  type Library,
  type Media,
  type RegistrationInvite,
  type SandstormParkourScoreEntry,
  type SiteSettings,
  type TrashItem,
  type TrashKind,
  type UserSessionSummary,
  type VaultFileRecord,
  type VaultVisibility,
} from '../../shared/types';
import type { QuotaPoolStatus, UserQuotaOverride } from '../../shared/v70-contracts';
import { id, object, text } from '../../shared/validators';
import { deleteArenaLobbyRow } from '../arena/ArenaRoomDO';
import {
  buildSyncJourneyMediaStatements,
  extractJourneyMediaIds,
} from '../db/schema';
import { getRegistrationPolicy, saveRegistrationPolicy } from '../lib/anti-abuse';
import { writeAppLog } from '../lib/app-logger';
import { mapPasskeyRow, type PasskeyRow } from '../lib/webauthn';
import {
  COST_LIMITS,
  currentUsageMonth,
  DEFAULT_MEMBER_QUOTA,
  getQuotaPoolStatus,
  MEMBER_SHARED_POOL_LIMITS,
  OWNER_RESERVED_MIN,
  releaseMemberNetStorage,
  usageKeyUserMonthlyApi,
  usageKeyUserMonthlyUploadBytes,
  usageKeyUserNetBytes,
} from '../middleware/cost-limits';
import {
  hashPasswordRecord,
  noteSecurityEvent,
  readBoundedJson,
  requireCloudAdmin,
  USER_SESSION_IDLE_MS,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';
import { invalidateArenaRoomsCache } from './arena';
import { listAllProjects } from './projects';
import {
  ensureSandstormProfileRow,
  mapSandstormProfileRow,
  type SandstormProfileRow,
} from './sandstorm';

export const adminRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

function getWaitUntilSafe(c: Context<{ Bindings: AppBindings; Variables: AppVariables }>):
  | ((p: Promise<unknown>) => void)
  | undefined {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      return (p) => c.executionCtx.waitUntil(p);
    }
  } catch {
    /* Unit tests without ExecutionContext */
  }
  return undefined;
}

async function readOptionalBoundedJson(
  request: Request,
  maxBytes = 16_384,
): Promise<Record<string, unknown>> {
  const ct = request.headers.get('content-type') || '';
  const rawCl = request.headers.get('content-length');
  const cl = rawCl === null || rawCl.trim() === '' ? 0 : Number(rawCl);
  if (!ct && (!request.body || cl === 0)) {
    return {};
  }
  return readBoundedJson(request, maxBytes);
}

type MediaRow = {
  id: string;
  data: string;
  original: string;
  thumbnail: string;
  preview: string;
  hash: string | null;
  owner_id?: string;
};

type JourneyRow = {
  id: string;
  data: string;
  owner_id?: string;
  version?: number;
};

type VaultFileRow = {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  r2_key: string;
  chunk_count: number;
  visibility: VaultVisibility;
  created_at: string;
  part_sizes_json?: string;
};

type TrashRow = {
  key: string;
  kind: TrashKind;
  record_id: string;
  removed_at: string;
  data: string;
};

function kindOf(value: unknown): TrashKind {
  if (value !== 'journey' && value !== 'media' && value !== 'vault_file') {
    throw new ApiError('无效的回收内容类型');
  }
  return value;
}

function guard(
  db: D1Database,
  condition: string,
  ...values: (string | number | null)[]
): D1PreparedStatement {
  return db.prepare(`SELECT CASE WHEN ${condition} THEN 1 ELSE json('conflict') END`).bind(...values);
}

async function commitBatch(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  try {
    await db.batch(statements);
  } catch (error) {
    if (String(error).includes('malformed JSON')) {
      throw new ApiError('资料已发生变化，请刷新后重试', 409);
    }
    throw error;
  }
}

function mapVaultFileRow(row: VaultFileRow): VaultFileRecord {
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: Number(row.size),
    sha256: row.sha256,
    r2Key: row.r2_key,
    chunkCount: Number(row.chunk_count),
    visibility: row.visibility,
    createdAt: row.created_at,
  };
}

function parseTrashItem(item: TrashRow): TrashItem {
  if (item.kind === 'vault_file') {
    const row = JSON.parse(item.data) as VaultFileRow;
    const record = mapVaultFileRow(row);
    return {
      key: item.key,
      kind: item.kind,
      id: item.record_id,
      label: record.name,
      removedAt: item.removed_at,
      record,
    };
  }
  const stored = JSON.parse(item.data) as { data: string };
  const record = JSON.parse(stored.data) as Journey | Media;
  return {
    key: item.key,
    kind: item.kind,
    id: item.record_id,
    label: 'title' in record ? record.title : record.name,
    removedAt: item.removed_at,
    record,
  };
}

export async function readSiteSettings(db: D1Database): Promise<SiteSettings> {
  const row = await db
    .prepare("SELECT data FROM admin_settings WHERE key='site'")
    .first<{ data: string }>();
  if (!row) return { ...DEFAULT_SITE_SETTINGS };
  try {
    return { ...DEFAULT_SITE_SETTINGS, ...(JSON.parse(row.data) as Partial<SiteSettings>) };
  } catch {
    return { ...DEFAULT_SITE_SETTINGS };
  }
}

async function readWholeLibrary(db: D1Database): Promise<Library> {
  const [journeyRows, mediaRows, settings] = await Promise.all([
    db.prepare('SELECT data FROM journeys ORDER BY rowid DESC').all<{ data: string }>(),
    db.prepare('SELECT data FROM media ORDER BY rowid DESC').all<{ data: string }>(),
    readSiteSettings(db),
  ]);
  return {
    journeys: journeyRows.results.map((r) => JSON.parse(r.data) as Journey),
    media: mediaRows.results.map((r) => JSON.parse(r.data) as Media),
    settings,
    access: { protected: true, role: 'owner' },
  };
}

function validateHomeShowcase(raw: unknown): HomeShowcaseFrame[] {
  if (!Array.isArray(raw)) {
    throw new ApiError('首页精选展台必须为数组', 400);
  }
  if (raw.length > 8) {
    throw new ApiError('首页精选展台最多包含 8 张影像', 400);
  }
  return raw.map((item, index) => {
    const entry = object(item);
    const frameId =
      entry.id !== undefined && entry.id !== null && entry.id !== ''
        ? id(entry.id)
        : `frame_${index + 1}`;
    const src = text(entry.src, '展台影像路径', 300, true);
    if (!src.startsWith('/') || src.startsWith('//') || src.includes('..') || /[\s\\]/.test(src)) {
      throw new ApiError('展台影像路径必须为站内路径（以 / 或 /api/files/ 开头）', 400);
    }
    const alt =
      entry.alt !== undefined && entry.alt !== null ? text(entry.alt, '影像替代文字', 200, false) : '';
    const place =
      entry.place !== undefined && entry.place !== null ? text(entry.place, '拍摄地点', 120, false) : '';
    const coords =
      entry.coords !== undefined && entry.coords !== null ? text(entry.coords, '坐标文案', 80, false) : '';
    const caption =
      entry.caption !== undefined && entry.caption !== null
        ? text(entry.caption, '展台说明', 300, false)
        : '';

    const frame: HomeShowcaseFrame = {
      id: frameId,
      src,
      alt,
      place,
      coords,
      caption,
    };

    if (entry.mediaId === null) {
      frame.mediaId = null;
    } else if (entry.mediaId !== undefined && entry.mediaId !== '') {
      frame.mediaId = id(entry.mediaId);
    }

    if (entry.width !== undefined && entry.width !== null) {
      if (
        typeof entry.width !== 'number' ||
        !Number.isInteger(entry.width) ||
        entry.width < 1 ||
        entry.width > 20_000
      ) {
        throw new ApiError('展台影像宽度无效', 400);
      }
      frame.width = entry.width;
    }
    if (entry.height !== undefined && entry.height !== null) {
      if (
        typeof entry.height !== 'number' ||
        !Number.isInteger(entry.height) ||
        entry.height < 1 ||
        entry.height > 20_000
      ) {
        throw new ApiError('展台影像高度无效', 400);
      }
      frame.height = entry.height;
    }

    return frame;
  });
}

adminRoutes.use('*', async (c, next) => {
  requireCloudAdmin(c.get('cloudCtx'));
  await next();
});

adminRoutes.get('/', async (c) => {
  const db = c.get('costEnv').DB;
  const [library, trashRows, vaultRows, projects, sizeProbe] = await Promise.all([
    readWholeLibrary(db),
    db.prepare('SELECT * FROM admin_trash ORDER BY rowid DESC').all<TrashRow>(),
    db.prepare('SELECT * FROM vault_files ORDER BY created_at DESC, rowid DESC').all<VaultFileRow>(),
    listAllProjects(db),
    db.prepare('SELECT 1').all(),
  ]);

  const trash = trashRows.results.flatMap((row) => {
    try { return [parseTrashItem(row)]; }
    catch { return []; } // Keep unreadable records in D1 for repair.
  });
  const vaultFiles = vaultRows.results.map(mapVaultFileRow);

  const originalBytes = [
    ...library.media,
    ...trash.filter((t) => t.kind === 'media').map((t) => t.record as Media),
  ].reduce((sum, m) => sum + (Number.isFinite(m.size) ? m.size : 0), 0);

  const vaultBytes = [
    ...vaultFiles,
    ...trash.filter((t) => t.kind === 'vault_file').map((t) => t.record as VaultFileRecord),
  ].reduce((sum, f) => sum + (Number.isFinite(f.size) ? f.size : 0), 0);

  const snapshot: AdminSnapshot = {
    library,
    settings: library.settings ?? { ...DEFAULT_SITE_SETTINGS },
    trash,
    vaultFiles,
    projects,
    storage: {
      dataDirectory: 'Cloudflare D1 / R2 (Local)',
      databaseBytes: sizeProbe.meta.size_after ?? 0,
      originalBytes,
      vaultBytes,
    },
    limits: {
      maxFileBytes: CLOUD_MEDIA_LIMITS.maxFileBytes,
      maxBatchBytes: CLOUD_MEDIA_LIMITS.maxBatchBytes,
      maxChunkBytes: CLOUD_MEDIA_LIMITS.maxChunkBytes,
    },
  };
  return c.json(snapshot);
});

adminRoutes.get('/settings', async (c) => {
  return c.json(await readSiteSettings(c.get('costEnv').DB));
});

adminRoutes.patch('/settings', async (c) => {
  const db = c.get('costEnv').DB;
  const value = await readBoundedJson(c.req.raw, 65_536);
  const settings: SiteSettings = {
    title: text(value.title, '站点标题', 24, true),
    tagline: text(value.tagline ?? '', '站点引言', 180),
  };
  if (value.christmasEnabled !== undefined && typeof value.christmasEnabled !== 'boolean') {
    throw new ApiError('圣诞彩蛋开关必须为布尔值');
  }
  const existing = value.christmasEnabled === undefined || value.homeShowcase === undefined
    ? await readSiteSettings(db) : undefined;
  settings.christmasEnabled = value.christmasEnabled ?? (existing?.christmasEnabled === true);
  if (value.homeShowcase === undefined && existing) {
    if (existing.homeShowcase !== undefined) {
      settings.homeShowcase = existing.homeShowcase;
    }
  } else if (value.homeShowcase !== null) {
    settings.homeShowcase = validateHomeShowcase(value.homeShowcase);
  }
  const nextLibVersion = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  await db.batch([
    db
      .prepare(
        "INSERT INTO admin_settings (key,data) VALUES ('site',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .bind(JSON.stringify(settings)),
    db
      .prepare(
        "INSERT INTO admin_settings (key,data) VALUES ('__library_version__',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .bind(nextLibVersion),
  ]);
  return c.json(settings);
});

adminRoutes.get('/usage', async (c) => {
  const result = await c
    .get('costEnv')
    .DB.prepare('SELECT key,value FROM usage_limits ORDER BY key')
    .all<{ key: string; value: number }>();
  return c.json({
    limits: COST_LIMITS,
    month: currentUsageMonth(),
    counters: result.results,
  });
});

adminRoutes.get('/quota-status', async (c) => {
  const rawUserId = c.req.query('userId')?.trim() || '';
  const targetUserId = rawUserId ? id(rawUserId) : undefined;
  const status: QuotaPoolStatus = await getQuotaPoolStatus(c.get('costEnv'), targetUserId);
  return c.json(status);
});

adminRoutes.get('/user-quotas', async (c) => {
  const db = c.get('costEnv').DB;
  const month = currentUsageMonth();

  const [overrideRows, userRows, usageRows] = await Promise.all([
    db
      .prepare(
        `SELECT user_id, max_net_bytes, max_monthly_upload_bytes, max_monthly_api, updated_at
         FROM user_quota_overrides
         ORDER BY updated_at DESC`,
      )
      .all<{
        user_id: string;
        max_net_bytes: number;
        max_monthly_upload_bytes: number;
        max_monthly_api: number;
        updated_at: string;
      }>(),
    db
      .prepare(
        `SELECT id, username, display_name, role, status
         FROM users
         ORDER BY created_at DESC, rowid DESC
         LIMIT 200`,
      )
      .all<{
        id: string;
        username: string;
        display_name: string;
        role: AccountRole;
        status: AccountStatus;
      }>(),
    db
      .prepare("SELECT key, value FROM usage_limits WHERE key LIKE 'user:%'")
      .all<{ key: string; value: number }>(),
  ]);

  const usageMap = new Map<string, number>();
  for (const row of usageRows.results) {
    usageMap.set(row.key, Number(row.value ?? 0));
  }

  const overrides: UserQuotaOverride[] = overrideRows.results.map((row) => ({
    userId: row.user_id,
    maxNetBytes: Number(row.max_net_bytes),
    maxMonthlyUploadBytes: Number(row.max_monthly_upload_bytes),
    maxMonthlyApi: Number(row.max_monthly_api),
    updatedAt: row.updated_at,
  }));
  const overrideByUser = new Map<string, UserQuotaOverride>(
    overrides.map((item) => [item.userId, item]),
  );

  const users = userRows.results.map((u) => {
    const ov = overrideByUser.get(u.id);
    return {
      userId: u.id,
      username: u.username,
      displayName: u.display_name,
      role: u.role === 'admin' ? ('admin' as const) : ('user' as const),
      status: u.status === 'banned' ? ('banned' as const) : ('active' as const),
      hasOverride: Boolean(ov),
      maxNetBytes: ov ? ov.maxNetBytes : DEFAULT_MEMBER_QUOTA.maxNetBytes,
      maxMonthlyUploadBytes: ov
        ? ov.maxMonthlyUploadBytes
        : DEFAULT_MEMBER_QUOTA.maxMonthlyUploadBytes,
      maxMonthlyApi: ov ? ov.maxMonthlyApi : DEFAULT_MEMBER_QUOTA.maxMonthlyApi,
      netStorageUsed: usageMap.get(usageKeyUserNetBytes(u.id)) ?? 0,
      monthlyUploadUsed: usageMap.get(usageKeyUserMonthlyUploadBytes(u.id, month)) ?? 0,
      monthlyApiUsed: usageMap.get(usageKeyUserMonthlyApi(u.id, month)) ?? 0,
      overrideUpdatedAt: ov ? ov.updatedAt : null,
    };
  });

  return c.json({
    defaults: DEFAULT_MEMBER_QUOTA,
    memberSharedPoolLimits: MEMBER_SHARED_POOL_LIMITS,
    ownerReservedMin: OWNER_RESERVED_MIN,
    overrides,
    users,
  });
});

adminRoutes.put('/user-quotas/:userId', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const userId = id(c.req.param('userId'));
  const body = await readBoundedJson(c.req.raw, 16_384);

  const targetUser = await db
    .prepare('SELECT id FROM users WHERE id = ? LIMIT 1')
    .bind(userId)
    .first<{ id: string }>();
  if (!targetUser) {
    throw new ApiError('未找到该用户账号', 404);
  }

  if (body.reset === true) {
    await db.prepare('DELETE FROM user_quota_overrides WHERE user_id = ?').bind(userId).run();
    noteSecurityEvent(ctx, 'policy', '重置成员云端配额为默认值');
    return c.json({ ok: true, reset: true, override: null });
  }

  const existing = await db
    .prepare(
      'SELECT max_net_bytes, max_monthly_upload_bytes, max_monthly_api FROM user_quota_overrides WHERE user_id = ?',
    )
    .bind(userId)
    .first<{
      max_net_bytes: number;
      max_monthly_upload_bytes: number;
      max_monthly_api: number;
    }>();

  const parseLimit = (
    raw: unknown,
    fallback: number,
    maxCap: number,
    label: string,
  ): number => {
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0 || n > maxCap) {
      throw new ApiError(`${label}必须为 0～${maxCap} 之间的整数`, 400);
    }
    return n;
  };

  const maxNetBytes = parseLimit(
    body.maxNetBytes,
    existing ? Number(existing.max_net_bytes) : DEFAULT_MEMBER_QUOTA.maxNetBytes,
    MEMBER_SHARED_POOL_LIMITS.uploadBytes,
    '个人净存储上限',
  );
  const maxMonthlyUploadBytes = parseLimit(
    body.maxMonthlyUploadBytes,
    existing
      ? Number(existing.max_monthly_upload_bytes)
      : DEFAULT_MEMBER_QUOTA.maxMonthlyUploadBytes,
    MEMBER_SHARED_POOL_LIMITS.uploadBytes,
    '个人月上传流量上限',
  );
  const maxMonthlyApi = parseLimit(
    body.maxMonthlyApi,
    existing ? Number(existing.max_monthly_api) : DEFAULT_MEMBER_QUOTA.maxMonthlyApi,
    MEMBER_SHARED_POOL_LIMITS.api,
    '个人月 API 调用上限',
  );

  const updatedAt = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO user_quota_overrides
         (user_id, max_net_bytes, max_monthly_upload_bytes, max_monthly_api, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         max_net_bytes = excluded.max_net_bytes,
         max_monthly_upload_bytes = excluded.max_monthly_upload_bytes,
         max_monthly_api = excluded.max_monthly_api,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, maxNetBytes, maxMonthlyUploadBytes, maxMonthlyApi, updatedAt)
    .run();

  noteSecurityEvent(ctx, 'policy', '更新成员云端配额上限');

  const override: UserQuotaOverride = {
    userId,
    maxNetBytes,
    maxMonthlyUploadBytes,
    maxMonthlyApi,
    updatedAt,
  };
  return c.json({ ok: true, override });
});

adminRoutes.post('/trash', async (c) => {
  const db = c.get('costEnv').DB;
  const value = await readBoundedJson(c.req.raw, 16_384);
  const kind = kindOf(value.kind);
  const recordId = id(value.id);

  const existingTrash = await db
    .prepare('SELECT key FROM admin_trash WHERE kind=? AND record_id=?')
    .bind(kind, recordId)
    .first();
  if (existingTrash) {
    throw new ApiError('这项资料已在回收站，请先恢复后再编辑', 409);
  }

  const trashKey = crypto.randomUUID();
  const removedAt = new Date().toISOString();

  if (kind === 'vault_file') {
    const fileRow = await db
      .prepare('SELECT * FROM vault_files WHERE id=?')
      .bind(recordId)
      .first<VaultFileRow>();
    if (!fileRow) throw new ApiError('要回收的文件不存在', 404);
    const activeShare = await db
      .prepare(
        'SELECT id FROM vault_shares WHERE file_id=? AND revoked_at IS NULL AND expires_at>? AND downloads<max_downloads',
      )
      .bind(recordId, removedAt)
      .first();
    if (activeShare) {
      throw new ApiError('文件仍有有效分享口令，请先撤销分享后再移入回收站', 409);
    }

    const trashData = JSON.stringify(fileRow);
    const trashRow: TrashRow = {
      key: trashKey,
      kind,
      record_id: recordId,
      removed_at: removedAt,
      data: trashData,
    };

    await commitBatch(db, [
      guard(db, 'NOT EXISTS(SELECT 1 FROM admin_trash WHERE kind=? AND record_id=?)', kind, recordId),
      guard(
        db,
        'EXISTS(SELECT 1 FROM vault_files WHERE id=? AND r2_key=? AND sha256=?)',
        fileRow.id,
        fileRow.r2_key,
        fileRow.sha256,
      ),
      guard(
        db,
        'NOT EXISTS(SELECT 1 FROM vault_shares WHERE file_id=? AND revoked_at IS NULL AND expires_at>? AND downloads<max_downloads)',
        recordId,
        removedAt,
      ),
      db
        .prepare('INSERT INTO admin_trash (key,kind,record_id,removed_at,data) VALUES (?,?,?,?,?)')
        .bind(trashKey, kind, recordId, removedAt, trashData),
      db.prepare('DELETE FROM vault_files WHERE id=?').bind(recordId),
    ]);

    return c.json(parseTrashItem(trashRow));
  }

  const table = kind === 'journey' ? 'journeys' : 'media';
  const original =
    kind === 'media'
      ? await db.prepare('SELECT * FROM media WHERE id=?').bind(recordId).first<MediaRow>()
      : await db.prepare('SELECT * FROM journeys WHERE id=?').bind(recordId).first<{ id: string; data: string }>();

  if (!original) throw new ApiError('要回收的资料不存在', 404);

  const mediaFilePrefix = `/api/files/${recordId}`;
  if (kind === 'media') {
    const [journeysResult, siteSettings, projectRows] = await Promise.all([
      db.prepare('SELECT data FROM journeys ORDER BY rowid DESC').all<{ data: string }>(),
      readSiteSettings(db),
      db.prepare('SELECT data FROM projects ORDER BY sort_order ASC, rowid ASC').all<{ data: string }>(),
    ]);
    const linked = journeysResult.results
      .map((r) => JSON.parse(r.data) as Journey)
      .find((j) => j.coverId === recordId || j.stops.some((s) => s.mediaIds.includes(recordId)));
    if (linked) {
      throw new ApiError(
        `影像仍关联旅程「${linked.title}」，请先编辑旅程解除关联及封面后再移入回收站`,
        409,
      );
    }

    const inShowcase =
      Array.isArray(siteSettings.homeShowcase) &&
      siteSettings.homeShowcase.some(
        (frame) =>
          frame &&
          typeof frame === 'object' &&
          (frame.mediaId === recordId ||
            frame.src === mediaFilePrefix ||
            (typeof frame.src === 'string' && frame.src.startsWith(`${mediaFilePrefix}?`))),
      );
    if (inShowcase) {
      throw new ApiError(
        '影像正用于首页精选展台，请先在「展柜与首页」解除引用后再移入回收站',
        409,
      );
    }

    for (const projRow of projectRows.results) {
      try {
        const proj = JSON.parse(projRow.data) as { title?: string; coverUrl?: string | null };
        if (
          typeof proj.coverUrl === 'string' &&
          (proj.coverUrl === mediaFilePrefix || proj.coverUrl.startsWith(`${mediaFilePrefix}?`))
        ) {
          throw new ApiError(
            `影像正用于项目「${proj.title || '未命名项目'}」封面，请先更换封面后再移入回收站`,
            409,
          );
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
      }
    }
  }

  const trashData = JSON.stringify(original);
  const trashRow: TrashRow = {
    key: trashKey,
    kind,
    record_id: recordId,
    removed_at: removedAt,
    data: trashData,
  };

  const statements: D1PreparedStatement[] = [
    guard(db, 'NOT EXISTS(SELECT 1 FROM admin_trash WHERE kind=? AND record_id=?)', kind, recordId),
    guard(db, `EXISTS(SELECT 1 FROM ${table} WHERE id=? AND data=?)`, original.id, original.data),
  ];
  if (kind === 'media') {
    statements.push(
      guard(
        db,
        `NOT EXISTS(SELECT 1 FROM journeys j WHERE json_extract(j.data,'$.coverId')=? OR EXISTS(SELECT 1 FROM json_each(j.data,'$.stops') s, json_each(s.value,'$.mediaIds') m WHERE m.value=?))`,
        recordId,
        recordId,
      ),
      guard(
        db,
        `NOT EXISTS(SELECT 1 FROM admin_settings s WHERE s.key='site' AND json_valid(s.data)=1 AND json_type(s.data,'$.homeShowcase')='array' AND EXISTS(SELECT 1 FROM json_each(s.data,'$.homeShowcase') f WHERE json_extract(f.value,'$.mediaId')=? OR json_extract(f.value,'$.src')=? OR json_extract(f.value,'$.src') LIKE ?))`,
        recordId,
        mediaFilePrefix,
        `${mediaFilePrefix}?%`,
      ),
      guard(
        db,
        `NOT EXISTS(SELECT 1 FROM projects p WHERE json_valid(p.data)=1 AND (json_extract(p.data,'$.coverUrl')=? OR json_extract(p.data,'$.coverUrl') LIKE ?))`,
        mediaFilePrefix,
        `${mediaFilePrefix}?%`,
      ),
    );
  }
  statements.push(
    db
      .prepare('INSERT INTO admin_trash (key,kind,record_id,removed_at,data) VALUES (?,?,?,?,?)')
      .bind(trashKey, kind, recordId, removedAt, trashData),
    db.prepare(`DELETE FROM ${table} WHERE id=?`).bind(recordId),
  );
  if (kind === 'journey') {
    statements.push(db.prepare('DELETE FROM journey_media WHERE journey_id=?').bind(recordId));
  }
  statements.push(
    db
      .prepare(
        "INSERT INTO admin_settings (key,data) VALUES ('__library_version__',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .bind(`${Date.now()}-${crypto.randomUUID().slice(0, 8)}`),
  );

  await commitBatch(db, statements);
  return c.json(parseTrashItem(trashRow));
});

adminRoutes.post('/restore', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const db = costEnv.DB;
  const value = await readBoundedJson(c.req.raw, 16_384);
  const key = id(value.key);
  const trash = await db.prepare('SELECT * FROM admin_trash WHERE key=?').bind(key).first<TrashRow>();
  if (!trash) throw new ApiError('回收记录不存在，可能已恢复', 404);

  const kind = kindOf(trash.kind);

  if (kind === 'vault_file') {
    const existing = await db
      .prepare('SELECT id FROM vault_files WHERE id=?')
      .bind(trash.record_id)
      .first();
    if (existing) {
      throw new ApiError('当前资料已有相同标识，无法覆盖恢复，请先核对现有资料', 409);
    }
    const stored = JSON.parse(trash.data) as VaultFileRow;
    await commitBatch(db, [
      guard(db, 'EXISTS(SELECT 1 FROM admin_trash WHERE key=? AND data=?)', key, trash.data),
      guard(db, 'NOT EXISTS(SELECT 1 FROM vault_files WHERE id=?)', trash.record_id),
      db
        .prepare(
          'INSERT INTO vault_files (id,name,mime,size,sha256,r2_key,chunk_count,visibility,created_at,part_sizes_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
        )
        .bind(
          stored.id,
          stored.name,
          stored.mime,
          stored.size,
          stored.sha256,
          stored.r2_key,
          stored.chunk_count,
          stored.visibility,
          stored.created_at,
          stored.part_sizes_json ?? '[]',
        ),
      db.prepare('DELETE FROM admin_trash WHERE key=?').bind(key),
    ]);
    await writeAppLog(
      costEnv,
      {
        level: 'info',
        source: 'server',
        category: 'admin',
        message: 'Admin restored record from trash',
        path: c.req.path,
        method: c.req.method,
        status: 200,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { kind, recordId: trash.record_id, trashKey: key },
      },
      getWaitUntilSafe(c),
    );
    return c.json(mapVaultFileRow(stored));
  }

  const table = kind === 'journey' ? 'journeys' : 'media';
  const existing = await db
    .prepare(`SELECT id FROM ${table} WHERE id=?`)
    .bind(trash.record_id)
    .first();
  if (existing) {
    throw new ApiError('当前资料已有相同标识，无法覆盖恢复，请先核对现有资料', 409);
  }

  const stored = JSON.parse(trash.data) as MediaRow;
  const record = JSON.parse(stored.data) as Journey | Media;
  const statements: D1PreparedStatement[] = [
    guard(db, 'EXISTS(SELECT 1 FROM admin_trash WHERE key=? AND data=?)', key, trash.data),
    guard(db, `NOT EXISTS(SELECT 1 FROM ${table} WHERE id=?)`, trash.record_id),
  ];

  if (kind === 'journey') {
    const journey = record as Journey;
    const refs = [
      ...new Set(
        [journey.coverId, ...journey.stops.flatMap((s) => s.mediaIds)].filter(
          (x): x is string => x !== null,
        ),
      ),
    ];
    for (const ref of refs) {
      const mediaExists = await db.prepare('SELECT id FROM media WHERE id=?').bind(ref).first();
      if (!mediaExists) throw new ApiError('请先恢复旅程关联的影像，再恢复这段旅程', 409);
      statements.push(guard(db, 'EXISTS(SELECT 1 FROM media WHERE id=?)', ref));
    }
  }

  if (kind === 'media') {
    if (!stored.original || !stored.thumbnail || !stored.preview) {
      throw new ApiError('回收记录缺少媒体文件信息', 409);
    }
    statements.push(
      db
        .prepare(
          'INSERT INTO media (id,data,original,thumbnail,preview,hash,owner_id) VALUES (?,?,?,?,?,?,?)',
        )
        .bind(
          trash.record_id,
          stored.data,
          stored.original,
          stored.thumbnail,
          stored.preview,
          stored.hash ?? (record as Media).hash ?? null,
          typeof stored.owner_id === 'string' ? stored.owner_id : '',
        ),
    );
  } else {
    const journey = record as Journey;
    const storedJourney = stored as unknown as JourneyRow;
    const storedVersion =
      Number.isInteger(Number(storedJourney.version)) && Number(storedJourney.version) >= 1
        ? Number(storedJourney.version)
        : 1;
    statements.push(
      db
        .prepare('INSERT INTO journeys (id,data,owner_id,version) VALUES (?,?,?,?)')
        .bind(
          trash.record_id,
          stored.data,
          typeof storedJourney.owner_id === 'string' ? storedJourney.owner_id : '',
          storedVersion,
        ),
      ...buildSyncJourneyMediaStatements(db, trash.record_id, extractJourneyMediaIds(journey)),
    );
  }

  statements.push(
    db.prepare('DELETE FROM admin_trash WHERE key=?').bind(key),
    db
      .prepare(
        "INSERT INTO admin_settings (key,data) VALUES ('__library_version__',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .bind(`${Date.now()}-${crypto.randomUUID().slice(0, 8)}`),
  );
  await commitBatch(db, statements);
  await writeAppLog(
    costEnv,
    {
      level: 'info',
      source: 'server',
      category: 'admin',
      message: 'Admin restored record from trash',
      path: c.req.path,
      method: c.req.method,
      status: 200,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: { kind, recordId: trash.record_id, trashKey: key },
    },
    getWaitUntilSafe(c),
  );
  return c.json(record);
});

adminRoutes.post('/trash/purge', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const db = costEnv.DB;
  const value = await readBoundedJson(c.req.raw, 16_384);
  const purgeAll = value.all === true;

  let rows: TrashRow[];
  let nextBefore: number | null = null;
  const skippedKeys: string[] = [];
  if (purgeAll) {
    // A page fits a single guarded D1 batch, even when all four records are journeys.
    const before = value.before ?? Number.MAX_SAFE_INTEGER;
    if (typeof before !== 'number' || !Number.isSafeInteger(before) || before <= 0) {
      throw new ApiError('无效的回收站游标', 400);
    }
    const res = await db.prepare('SELECT rowid AS cursor, * FROM admin_trash WHERE rowid < ? ORDER BY rowid DESC LIMIT 5')
      .bind(before).all<TrashRow & { cursor: number }>();
    rows = res.results.slice(0, 4);
    if (res.results.length > 4) nextBefore = res.results[3]!.cursor;
  } else {
    if (value.key === undefined || value.key === null || value.key === '') {
      throw new ApiError('请指定要销毁的回收记录标识或设置 all: true', 400);
    }
    const key = id(value.key);
    const row = await db.prepare('SELECT * FROM admin_trash WHERE key=?').bind(key).first<TrashRow>();
    if (!row) {
      throw new ApiError('回收记录不存在，可能已清理', 404);
    }
    rows = [row];
  }

  if (rows.length === 0) {
    return c.json({ ok: true, purged: 0, deletedR2Keys: [] });
  }

  // Validate all trash records, collect R2 keys & measure member bytes BEFORE mutating DB or R2
  const preparedRows: Array<{
    row: TrashRow;
    r2Keys: string[];
    ownerId: string;
    releaseBytes: number;
  }> = [];
  for (const row of rows) {
    try {
      const snapshot = JSON.parse(row.data);
      if (!snapshot || snapshot.id !== row.record_id) throw new ApiError('回收记录标识异常', 409);
      parseTrashItem(row);
      const rowKeys: string[] = [];
      let ownerId = '';
      let releaseBytes = 0;
      if (row.kind === 'media') {
        const stored = snapshot as MediaRow;
        ownerId = typeof stored.owner_id === 'string' ? stored.owner_id : '';
        for (const candidate of [stored.original, stored.thumbnail, stored.preview]) {
          if (typeof candidate === 'string' && candidate) {
            rowKeys.push(validateSafeR2Key(candidate));
          }
        }
        if (ownerId !== '') {
          let fallbackBytes = 0;
          try {
            const parsedMedia = JSON.parse(stored.data) as { size?: unknown };
            if (
              typeof parsedMedia.size === 'number' &&
              Number.isSafeInteger(parsedMedia.size) &&
              parsedMedia.size > 0
            ) {
              fallbackBytes = parsedMedia.size;
            }
          } catch {
            fallbackBytes = 0;
          }
          const uniqueRowKeys = [...new Set(rowKeys)];
          let measuredBytes = 0;
          if (uniqueRowKeys.length > 0) {
            const heads = await Promise.all(
              uniqueRowKeys.map((k) => costEnv.MEDIA.head(k).catch(() => null)),
            );
            for (const h of heads) {
              if (h && typeof h.size === 'number' && h.size > 0) {
                measuredBytes += h.size;
              }
            }
          }
          releaseBytes = measuredBytes > 0 ? measuredBytes : fallbackBytes;
        }
      } else if (row.kind === 'vault_file') {
        const stored = snapshot as VaultFileRow;
        const chunkCount = Math.max(1, Number(stored.chunk_count ?? 1));
        if (!Number.isInteger(chunkCount) || chunkCount > 4096) {
          throw new ApiError('回收记录中的密匣分片数量无效', 409);
        }
        if (chunkCount === 1) {
          rowKeys.push(validateSafeR2Key(stored.r2_key, `vault/${stored.id}/`));
        } else {
          for (let i = 0; i < chunkCount; i += 1) {
            rowKeys.push(validateSafeR2Key(`vault/${stored.id}/part-${i}`, `vault/${stored.id}/`));
          }
        }
      }
      preparedRows.push({ row, r2Keys: rowKeys, ownerId, releaseBytes });
    } catch (err) {
      if (!(err instanceof SyntaxError || err instanceof TypeError || err instanceof ApiError)) throw err;
      if (!purgeAll) throw new ApiError('回收记录损坏，已保留原记录', 409);
      skippedKeys.push(row.key);
    }
  }

  // R02: Atomically claim/delete admin_trash rows (guarded against concurrent restore)
  // AND cascade-delete orphaned child rows BEFORE deleting any R2 objects.
  const deletedR2KeysSet = new Set<string>();
  const releasedBytesByOwner = new Map<string, number>();
  let purgedCount = 0;
  const PURGE_SLICE_SIZE = 20;

  for (let offset = 0; offset < preparedRows.length; offset += PURGE_SLICE_SIZE) {
    const slice = preparedRows.slice(offset, offset + PURGE_SLICE_SIZE);
    const dbStatements: D1PreparedStatement[] = [];
    const sliceR2Keys = new Set<string>();

    for (const { row, r2Keys } of slice) {
      dbStatements.push(
        guard(db, 'EXISTS(SELECT 1 FROM admin_trash WHERE key=? AND data=?)', row.key, row.data),
        db.prepare('DELETE FROM admin_trash WHERE key=?').bind(row.key),
      );
      if (row.kind === 'vault_file') {
        dbStatements.push(
          db.prepare('DELETE FROM vault_tickets WHERE file_id=?').bind(row.record_id),
          db.prepare('DELETE FROM vault_shares WHERE file_id=?').bind(row.record_id),
        );
      } else if (row.kind === 'journey') {
        dbStatements.push(...journeyDependents(db, row.record_id));
      } else if (row.kind === 'media') {
        dbStatements.push(...mediaDependents(db, row.record_id));
      }
      for (const key of r2Keys) sliceR2Keys.add(key);
    }

    await commitBatch(db, dbStatements);
    purgedCount += slice.length;

    const batchKeys = [...sliceR2Keys];
    for (let i = 0; i < batchKeys.length; i += 500) {
      await costEnv.MEDIA.delete(batchKeys.slice(i, i + 500));
    }
    for (const key of batchKeys) deletedR2KeysSet.add(key);

    for (const { ownerId, releaseBytes } of slice) {
      if (ownerId !== '' && releaseBytes > 0) {
        releasedBytesByOwner.set(ownerId, (releasedBytesByOwner.get(ownerId) ?? 0) + releaseBytes);
      }
    }
  }

  // P1-27: Release member net-storage quota for all purged member-owned media (including derivatives)
  let totalReleasedMemberBytes = 0;
  for (const [ownerId, bytes] of releasedBytesByOwner) {
    try {
      await releaseMemberNetStorage(costEnv, ownerId, bytes);
      totalReleasedMemberBytes += bytes;
    } catch (releaseErr) {
      await writeAppLog(
        costEnv,
        {
          level: 'error',
          source: 'server',
          category: 'admin',
          message: 'Failed to release member net storage quota during trash purge',
          path: c.req.path,
          method: c.req.method,
          status: 200,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            ownerId,
            bytes,
            error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
          },
        },
        getWaitUntilSafe(c),
      );
    }
  }

  await writeAppLog(
    costEnv,
    {
      level: 'info',
      source: 'server',
      category: 'admin',
      message: 'Admin trash purge completed',
      path: c.req.path,
      method: c.req.method,
      status: 200,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: {
        purgeAll,
        purgedCount,
        deletedR2Count: deletedR2KeysSet.size,
        releasedOwners: releasedBytesByOwner.size,
        releasedMemberBytes: totalReleasedMemberBytes,
      },
    },
    getWaitUntilSafe(c),
  );

  return c.json({
    ok: true,
    purged: purgedCount,
    ...(nextBefore ? { nextBefore } : {}),
    ...(skippedKeys.length ? { skippedKeys } : {}),
    deletedR2Keys: [...deletedR2KeysSet],
    releasedMemberBytes: totalReleasedMemberBytes,
  });
});

adminRoutes.get('/backup', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const mode = c.req.query('mode') === 'sql' ? 'sql' : 'zip';
  await writeAppLog(
    costEnv,
    {
      level: 'info',
      source: 'server',
      category: 'admin',
      message: `Admin exported cloud backup (${mode})`,
      path: c.req.path,
      method: c.req.method,
      status: 200,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: { mode },
    },
    getWaitUntilSafe(c),
  );
  return createCloudBackup(costEnv, mode);
});

const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000;
const MAX_ABANDONED_UPLOADS_PER_CLEANUP = 20;

adminRoutes.post('/maintenance/cleanup', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const db = costEnv.DB;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleCutoffIso = new Date(nowMs - ABANDONED_UPLOAD_MS).toISOString();

  const [ticketsRes, gdriveTicketsRes, clipboardsRes, staleUploadsRes] = await Promise.all([
    db.prepare('DELETE FROM vault_tickets WHERE expires_at <= ?').bind(nowIso).run(),
    // P2-11: Also clean expired Google Drive share download tickets
    db.prepare('DELETE FROM gdrive_tickets WHERE expires_at <= ?').bind(nowIso).run(),
    db.prepare('DELETE FROM clipboard_drops WHERE expires_at <= ?').bind(nowIso).run(),
    db
      .prepare(
        `SELECT id, file_id, total_chunks, received_chunks
         FROM vault_uploads
         WHERE state != 'completed' AND updated_at < ?
         ORDER BY updated_at ASC
         LIMIT ?`,
      )
      .bind(staleCutoffIso, MAX_ABANDONED_UPLOADS_PER_CLEANUP + 1)
      .all<{
        id: string;
        file_id: string;
        total_chunks: number;
        received_chunks: string;
      }>(),
    db.prepare('DELETE FROM auth_challenges WHERE expires_at <= ?').bind(nowMs).run(),
    db
      .prepare('DELETE FROM user_sessions WHERE expires_at <= ? OR last_seen <= ?')
      .bind(nowMs, nowMs - USER_SESSION_IDLE_MS)
      .run(),
    db.prepare('DELETE FROM p2p_signal_rooms WHERE expires_at <= ?').bind(nowMs).run(),
    db
      .prepare(
        "UPDATE sandstorm_weekly_runs SET status = 'expired' WHERE status = 'active' AND expires_at_ms <= ?",
      )
      .bind(nowMs)
      .run(),
  ]);

  const staleRows = staleUploadsRes.results;
  const hasMoreOrphans = staleRows.length > MAX_ABANDONED_UPLOADS_PER_CLEANUP;
  const toClean = staleRows.slice(0, MAX_ABANDONED_UPLOADS_PER_CLEANUP);

  const chunkRowsByUpload = new Map<string, number[]>();
  if (toClean.length > 0) {
    const chunkQueryResults = await db.batch(
      toClean.map((row) =>
        db.prepare('SELECT chunk_index FROM vault_upload_chunks WHERE upload_id = ?').bind(row.id),
      ),
    );
    toClean.forEach((row, idx) => {
      const indices = ((chunkQueryResults[idx]?.results ?? []) as Array<{ chunk_index: number }>)
        .map((r) => Number(r.chunk_index))
        .filter((n) => Number.isInteger(n) && n >= 0 && n < 4096);
      chunkRowsByUpload.set(row.id, indices);
    });
  }

  const orphanKeys = new Set<string>();
  for (const row of toClean) {
    const chunkSet = new Set<number>(chunkRowsByUpload.get(row.id) ?? []);
    try {
      const parsed = JSON.parse(row.received_chunks);
      if (Array.isArray(parsed)) {
        for (const n of parsed) {
          if (Number.isInteger(n) && n >= 0 && n < 4096) chunkSet.add(n);
        }
      }
    } catch {
      /* Fallback below */
    }
    const chunks = [...chunkSet];
    const total = Math.max(1, Math.min(4096, Number(row.total_chunks) || 1));
    if (chunks.length === 0 && total <= 64) {
      for (let i = 0; i < total; i += 1) chunks.push(i);
    }
    for (const partIndex of chunks) {
      try {
        orphanKeys.add(
          validateSafeR2Key(`vault/${row.file_id}/part-${partIndex}`, `vault/${row.file_id}/`),
        );
      } catch {
        /* Skip malformed key */
      }
    }
  }

  const keysList = [...orphanKeys];
  if (keysList.length > 0) {
    for (let i = 0; i < keysList.length; i += 500) {
      await costEnv.MEDIA.delete(keysList.slice(i, i + 500));
    }
  }

  if (toClean.length > 0) {
    await db.batch(
      toClean.flatMap((row) => [
        db.prepare('DELETE FROM vault_upload_chunks WHERE upload_id = ?').bind(row.id),
        db.prepare('DELETE FROM vault_uploads WHERE id = ?').bind(row.id),
      ]),
    );
  }

  const [mediaSizeRow, vaultSizeRow, trashRows] = await Promise.all([
    db
      .prepare("SELECT COALESCE(SUM(CAST(json_extract(data, '$.size') AS INTEGER)), 0) AS total FROM media")
      .first<{ total: number }>(),
    db.prepare('SELECT COALESCE(SUM(size), 0) AS total FROM vault_files').first<{ total: number }>(),
    db
      .prepare("SELECT kind, data FROM admin_trash WHERE kind IN ('media', 'vault_file')")
      .all<{ kind: TrashKind; data: string }>(),
  ]);

  let trashBytes = 0;
  for (const row of trashRows.results) {
    try {
      const parsed = JSON.parse(row.data) as Record<string, unknown>;
      if (row.kind === 'vault_file') {
        const size = Number(parsed.size ?? 0);
        if (Number.isFinite(size) && size > 0) trashBytes += size;
      } else if (typeof parsed.data === 'string') {
        const media = JSON.parse(parsed.data) as { size?: number };
        if (typeof media.size === 'number' && Number.isFinite(media.size) && media.size > 0) {
          trashBytes += media.size;
        }
      }
    } catch {
      /* Ignore corrupted trash row */
    }
  }

  const expiredVaultTickets = Number(ticketsRes.meta.changes ?? 0);
  const expiredGdriveTickets = Number(gdriveTicketsRes.meta.changes ?? 0);
  const result: AdminMaintenanceCleanupResult & { expiredGdriveTickets: number } = {
    expiredTickets: expiredVaultTickets + expiredGdriveTickets,
    expiredGdriveTickets,
    abandonedUploads: toClean.length,
    orphanR2Objects: keysList.length,
    expiredClipboards: Number(clipboardsRes.meta.changes ?? 0),
    reconciledStorageBytes:
      Number(mediaSizeRow?.total ?? 0) + Number(vaultSizeRow?.total ?? 0) + trashBytes,
    hasMoreOrphans,
  };

  await writeAppLog(
    costEnv,
    {
      level: 'info',
      source: 'server',
      category: 'admin',
      message: 'Admin maintenance cleanup completed',
      path: c.req.path,
      method: c.req.method,
      status: 200,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: {
        expiredVaultTickets,
        expiredGdriveTickets,
        abandonedUploads: result.abandonedUploads,
        orphanR2Objects: result.orphanR2Objects,
        expiredClipboards: result.expiredClipboards,
      },
    },
    getWaitUntilSafe(c),
  );

  return c.json(result);
});

adminRoutes.get('/clipboard', async (c) => {
  const db = c.get('costEnv').DB;
  const nowIso = new Date().toISOString();
  const rows = await db
    .prepare(
      `SELECT code,
              LENGTH(CAST(content AS BLOB)) AS byte_size,
              burn_after_read,
              views,
              max_views,
              expires_at,
              created_at
       FROM clipboard_drops
       WHERE expires_at > ? AND views < max_views
       ORDER BY created_at DESC
       LIMIT 100`,
    )
    .bind(nowIso)
    .all<{
      code: string;
      byte_size: number;
      burn_after_read: number;
      views: number;
      max_views: number;
      expires_at: string;
      created_at: string;
    }>();

  const items: AdminClipboardSummary[] = rows.results.map((r) => ({
    code: r.code,
    byteSize: Number(r.byte_size ?? 0),
    burnAfterRead: Number(r.burn_after_read) === 1,
    views: Number(r.views ?? 0),
    maxViews: Number(r.max_views ?? 1),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }));

  return c.json({ items });
});

adminRoutes.delete('/clipboard/:code', async (c) => {
  const rawCode = (c.req.param('code') || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,32}$/.test(rawCode)) {
    throw new ApiError('无效的剪贴板提取码', 400);
  }
  const db = c.get('costEnv').DB;
  const res = await db.prepare('DELETE FROM clipboard_drops WHERE code = ?').bind(rawCode).run();
  return c.json({ ok: true, code: rawCode, deleted: (res.meta.changes ?? 0) > 0 });
});

type AdminUserRow = {
  id: string;
  username: string;
  display_name: string;
  avatar_preset: string;
  bio: string;
  role: 'user' | 'admin';
  status: 'active' | 'banned';
  ban_reason: string;
  registered_ip: string;
  invite_code_used: string;
  last_login_at: number | null;
  created_at: number;
  updated_at: number;
  online_rating: number | null;
  total_xp: number | null;
  passkey_count: number | null;
  session_count: number | null;
};

type InviteDbRow = {
  code: string;
  note: string;
  created_by: string;
  max_uses: number;
  uses: number;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
};

type UserSessionDbRow = {
  id: string;
  user_id: string;
  auth_method: string;
  address: string;
  device: string;
  created_at: number;
  last_seen: number;
  expires_at: number;
};

type AdminSandstormUserRow = {
  id: string;
  username: string;
  display_name: string;
  avatar_preset: string;
  role: 'user' | 'admin';
  status: 'active' | 'banned';
  total_xp: number | null;
  total_kills: number | null;
  total_matches: number | null;
  online_rating: number | null;
  parkour_best_ms: number | null;
  unlocked_items_json: string | null;
  career_total_json: string | null;
  settings_json: string | null;
  sp_updated_at: string | null;
};

type AdminParkourScoreRow = {
  id: string;
  user_id: string;
  username: string;
  display_name: string | null;
  map_id: string;
  track: string;
  time_ms: number;
  checkpoints_used: number;
  peak_speed: number;
  created_at: string;
};

type AdminCommentDbRow = {
  id: string;
  journey_id: string;
  user_id: string;
  content: string;
  status: 'visible' | 'hidden';
  created_at: string;
  username: string | null;
  display_name: string | null;
  avatar_preset: string | null;
  journey_data: string | null;
};

const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function isoFromMs(ms: number): string {
  return new Date(Number(ms)).toISOString();
}

function cleanUserText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, maxLen);
}

function sanitizeAdminDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError('昵称需为 1～16 个字符', 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < 1 || len > 16) {
    throw new ApiError('昵称需为 1～16 个字符', 400);
  }
  return cleaned;
}

function generateReadableInviteCode(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < bytes.length; i += 1) {
    code += INVITE_ALPHABET[bytes[i]! % INVITE_ALPHABET.length]!;
  }
  return code;
}

function mapAdminUserRow(row: AdminUserRow): AdminUserSummary {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarPreset: isAvatarPreset(row.avatar_preset) ? row.avatar_preset : 'orbit',
    bio: row.bio || '',
    role: row.role === 'admin' ? 'admin' : 'user',
    status: row.status === 'banned' ? 'banned' : 'active',
    banReason: row.ban_reason || '',
    registeredIp: row.registered_ip || '',
    inviteCodeUsed: row.invite_code_used || '',
    passkeyCount: Number(row.passkey_count ?? 0),
    sessionCount: Number(row.session_count ?? 0),
    onlineRating: Number(row.online_rating ?? 1000),
    totalXp: Number(row.total_xp ?? 0),
    lastLoginAt: row.last_login_at ? isoFromMs(row.last_login_at) : null,
    createdAt: isoFromMs(row.created_at),
    updatedAt: isoFromMs(row.updated_at),
  };
}

function mapInviteRow(row: InviteDbRow): RegistrationInvite {
  return {
    code: row.code,
    note: row.note || '',
    createdBy: row.created_by || '',
    maxUses: Number(row.max_uses),
    uses: Number(row.uses),
    expiresAt: row.expires_at ? isoFromMs(row.expires_at) : null,
    revokedAt: row.revoked_at ? isoFromMs(row.revoked_at) : null,
    createdAt: isoFromMs(row.created_at),
  };
}

function mapUserSessionRow(row: UserSessionDbRow, currentSessionId: string | null): UserSessionSummary {
  let device: DeviceInfo = {
    browser: '未知',
    os: '未知',
    type: 'unknown',
    userAgent: '',
    language: '',
  };
  try {
    device = JSON.parse(row.device) as DeviceInfo;
  } catch {
    /* Fallback to unknown device */
  }
  return {
    id: row.id,
    authMethod: row.auth_method,
    address: row.address,
    device,
    createdAt: isoFromMs(row.created_at),
    lastSeen: isoFromMs(row.last_seen),
    expiresAt: isoFromMs(row.expires_at),
    current: Boolean(currentSessionId && row.id === currentSessionId),
  };
}

function extractWeaponKillsForAdmin(
  careerTotalJson: string | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  const ingest = (obj: unknown) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) {
        out[k] = Math.max(out[k] ?? 0, Math.floor(n));
      }
    }
  };
  if (careerTotalJson) {
    try {
      const parsed = JSON.parse(careerTotalJson) as { weapons?: unknown };
      ingest(parsed?.weapons);
    } catch {
      /* ignore */
    }
  }
  return out;
}

async function fetchAdminUserSummary(
  db: D1Database,
  userId: string,
  nowMs: number,
): Promise<AdminUserSummary | null> {
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_preset, u.bio, u.role, u.status,
              u.ban_reason, u.registered_ip, u.invite_code_used, u.last_login_at, u.created_at, u.updated_at,
              COALESCE(sp.online_rating, 1000) AS online_rating,
              COALESCE(sp.total_xp, 0) AS total_xp,
              (SELECT COUNT(*) FROM user_passkeys pk WHERE pk.user_id = u.id) AS passkey_count,
              (SELECT COUNT(*) FROM user_sessions us WHERE us.user_id = u.id AND us.expires_at > ? AND us.last_seen > ?) AS session_count
       FROM users u
       LEFT JOIN sandstorm_profiles sp ON sp.user_id = u.id
       WHERE u.id = ?
       LIMIT 1`,
    )
    .bind(nowMs, nowMs - USER_SESSION_IDLE_MS, userId)
    .first<AdminUserRow>();
  return row ? mapAdminUserRow(row) : null;
}

adminRoutes.get('/users', async (c) => {
  const costEnv = c.get('costEnv');
  const db = costEnv.DB;
  const nowMs = Date.now();

  const rawQuery = cleanUserText(c.req.query('q') || '', 64);
  const roleParam = (c.req.query('role') || 'all').trim();
  const statusParam = (c.req.query('status') || 'all').trim();
  const limitRaw = Number(c.req.query('limit'));
  const offsetRaw = Number(c.req.query('offset'));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 50;
  const offset =
    Number.isFinite(offsetRaw) && offsetRaw >= 0 ? Math.min(10_000, Math.floor(offsetRaw)) : 0;

  const whereClauses: string[] = [];
  const bindValues: (string | number)[] = [];

  if (rawQuery) {
    const escaped = rawQuery.replace(/[\\%_]/g, (m) => `\\${m}`);
    const pattern = `%${escaped}%`;
    whereClauses.push(
      "(u.username_lower LIKE ? ESCAPE '\\' OR LOWER(u.display_name) LIKE ? ESCAPE '\\')",
    );
    bindValues.push(pattern.toLowerCase(), pattern.toLowerCase());
  }
  if (roleParam === 'user' || roleParam === 'admin') {
    whereClauses.push('u.role = ?');
    bindValues.push(roleParam);
  }
  if (statusParam === 'active' || statusParam === 'banned') {
    whereClauses.push('u.status = ?');
    bindValues.push(statusParam);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const activeCutoff = nowMs - USER_SESSION_IDLE_MS;

  const [usersRes, totalRow, policy, invitesRes] = await Promise.all([
    db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_preset, u.bio, u.role, u.status,
                u.ban_reason, u.registered_ip, u.invite_code_used, u.last_login_at, u.created_at, u.updated_at,
                COALESCE(sp.online_rating, 1000) AS online_rating,
                COALESCE(sp.total_xp, 0) AS total_xp,
                (SELECT COUNT(*) FROM user_passkeys pk WHERE pk.user_id = u.id) AS passkey_count,
                (SELECT COUNT(*) FROM user_sessions us WHERE us.user_id = u.id AND us.expires_at > ? AND us.last_seen > ?) AS session_count
         FROM users u
         LEFT JOIN sandstorm_profiles sp ON sp.user_id = u.id
         ${whereSql}
         ORDER BY u.created_at DESC, u.rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(nowMs, activeCutoff, ...bindValues, limit, offset)
      .all<AdminUserRow>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM users u ${whereSql}`)
      .bind(...bindValues)
      .first<{ total: number }>(),
    getRegistrationPolicy(db),
    db
      .prepare(
        `SELECT code, note, created_by, max_uses, uses, expires_at, revoked_at, created_at
         FROM registration_invites
         ORDER BY created_at DESC, rowid DESC
         LIMIT 100`,
      )
      .all<InviteDbRow>(),
  ]);

  const turnstileConfigured = Boolean(
    costEnv.TURNSTILE_SITE_KEY?.trim() && costEnv.TURNSTILE_SECRET?.trim(),
  );

  const response: AdminUsersListResponse & { turnstileConfigured: boolean } = {
    users: usersRes.results.map(mapAdminUserRow),
    total: Number(totalRow?.total ?? 0),
    policy,
    invites: invitesRes.results.map(mapInviteRow),
    turnstileConfigured,
  };
  return c.json(response);
});

adminRoutes.patch('/users/policy', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const body = await readBoundedJson(c.req.raw, 16_384);
  const policy = await saveRegistrationPolicy(db, body);
  noteSecurityEvent(ctx, 'policy', '更新用户注册防刷策略');
  return c.json({ policy });
});

adminRoutes.post('/users/invites', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const body = await readOptionalBoundedJson(c.req.raw, 16_384);

  let code = '';
  const hasCustomCode = typeof body.code === 'string' && body.code.trim().length > 0;
  if (hasCustomCode) {
    code = String(body.code).trim().toUpperCase();
    if (!/^[A-Z0-9]{6,24}$/.test(code)) {
      throw new ApiError('自定义邀请码需为 6～24 位大写字母或数字', 400);
    }
  } else {
    code = generateReadableInviteCode();
  }

  const note = cleanUserText(body.note ?? '', 120);

  let maxUses = 1;
  if (body.maxUses !== undefined && body.maxUses !== null) {
    const n = Number(body.maxUses);
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      throw new ApiError('邀请码可用次数需为 1～1000 的整数', 400);
    }
    maxUses = n;
  }

  const nowMs = Date.now();
  let expiresAt: number | null = null;
  if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== '') {
    const days = Number(body.expiresInDays);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      throw new ApiError('邀请码有效天数需为 1～3650 天', 400);
    }
    expiresAt = nowMs + Math.round(days * 86_400_000);
  }

  const createdBy = ctx.user?.username || 'legacy-admin';

  if (hasCustomCode) {
    const existing = await db
      .prepare('SELECT code FROM registration_invites WHERE code = ?')
      .bind(code)
      .first<{ code: string }>();
    if (existing) {
      throw new ApiError('该邀请码已存在，请更换后重试', 409);
    }
  } else {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const clash = await db
        .prepare('SELECT code FROM registration_invites WHERE code = ?')
        .bind(code)
        .first<{ code: string }>();
      if (!clash) break;
      code = generateReadableInviteCode();
    }
  }

  await db
    .prepare(
      `INSERT INTO registration_invites (code, note, created_by, max_uses, uses, expires_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, 0, ?, NULL, ?)`,
    )
    .bind(code, note, createdBy, maxUses, expiresAt, nowMs)
    .run();

  noteSecurityEvent(ctx, 'policy', '创建注册邀请码');

  const invite: RegistrationInvite = {
    code,
    note,
    createdBy,
    maxUses,
    uses: 0,
    expiresAt: expiresAt ? isoFromMs(expiresAt) : null,
    revokedAt: null,
    createdAt: isoFromMs(nowMs),
  };
  return c.json({ invite }, 201);
});

adminRoutes.delete('/users/invites/:code', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const code = (c.req.param('code') || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{4,32}$/.test(code)) {
    throw new ApiError('无效的邀请码格式', 400);
  }

  const nowMs = Date.now();
  const res = await db
    .prepare('UPDATE registration_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE code = ?')
    .bind(nowMs, code)
    .run();
  if (!res.meta.changes) {
    throw new ApiError('邀请码不存在', 404);
  }
  noteSecurityEvent(ctx, 'policy', '吊销注册邀请码');
  return c.json({ ok: true });
});

adminRoutes.get('/users/:id', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const userId = id(c.req.param('id'));
  const nowMs = Date.now();

  const user = await fetchAdminUserSummary(db, userId, nowMs);
  if (!user) {
    throw new ApiError('未找到该用户账号', 404);
  }

  const [sessionsRes, passkeysRes, profileRow] = await Promise.all([
    db
      .prepare(
        `SELECT id, user_id, auth_method, address, device, created_at, last_seen, expires_at
         FROM user_sessions
         WHERE user_id = ? AND expires_at > ? AND last_seen > ?
         ORDER BY last_seen DESC, created_at DESC`,
      )
      .bind(userId, nowMs, nowMs - USER_SESSION_IDLE_MS)
      .all<UserSessionDbRow>(),
    db
      .prepare('SELECT * FROM user_passkeys WHERE user_id = ? ORDER BY registered_at DESC')
      .bind(userId)
      .all<PasskeyRow>(),
    db
      .prepare('SELECT * FROM sandstorm_profiles WHERE user_id = ?')
      .bind(userId)
      .first<SandstormProfileRow>(),
  ]);

  const response: AdminUserDetailResponse = {
    user,
    sessions: sessionsRes.results.map((r) => mapUserSessionRow(r, ctx.userSessionId)),
    passkeys: passkeysRes.results.map(mapPasskeyRow),
    sandstormProfile: profileRow
      ? mapSandstormProfileRow(profileRow, { isAdmin: user.role === 'admin' })
      : null,
  };
  return c.json(response);
});

adminRoutes.patch('/users/:id', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const userId = id(c.req.param('id'));
  const body = await readBoundedJson(c.req.raw, 16_384);

  const target = await db
    .prepare('SELECT id, role, status, ban_reason, display_name FROM users WHERE id = ? LIMIT 1')
    .bind(userId)
    .first<{
      id: string;
      role: AccountRole;
      status: AccountStatus;
      ban_reason: string;
      display_name: string;
    }>();
  if (!target) {
    throw new ApiError('未找到该用户账号', 404);
  }

  let nextStatus: AccountStatus = target.status === 'banned' ? 'banned' : 'active';
  if (body.status !== undefined) {
    if (body.status !== 'active' && body.status !== 'banned') {
      throw new ApiError('账号状态必须为 active 或 banned', 400);
    }
    nextStatus = body.status;
  }

  let nextRole: AccountRole = target.role === 'admin' ? 'admin' : 'user';
  if (body.role !== undefined) {
    if (body.role !== 'user' && body.role !== 'admin') {
      throw new ApiError('账号角色必须为 user 或 admin', 400);
    }
    nextRole = body.role;
  }

  let nextBanReason = target.ban_reason || '';
  if (body.banReason !== undefined) {
    if (typeof body.banReason !== 'string') {
      throw new ApiError('封禁原因格式无效', 400);
    }
    nextBanReason = cleanUserText(body.banReason, 200);
  } else if (nextStatus === 'active' && target.status === 'banned') {
    nextBanReason = '';
  }

  const nextDisplayName =
    body.displayName !== undefined
      ? sanitizeAdminDisplayName(body.displayName)
      : target.display_name;

  if (nextStatus === 'banned' && ctx.user && target.id === ctx.user.id) {
    throw new ApiError('不能封禁当前登录的管理员账号', 409);
  }

  const removingActiveAdmin =
    target.role === 'admin' &&
    target.status === 'active' &&
    (nextStatus === 'banned' || nextRole === 'user');

  if (removingActiveAdmin) {
    const adminCountRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'active'")
      .first<{ cnt: number }>();
    if (Number(adminCountRow?.cnt ?? 0) <= 1) {
      throw new ApiError('不能封禁或降级最后一位管理员', 409);
    }
  }

  const nowMs = Date.now();
  const statements: D1PreparedStatement[] = [];
  if (removingActiveAdmin) {
    statements.push(
      guard(
        db,
        "(SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active' AND id != ?) >= 1",
        target.id,
      ),
    );
  }
  statements.push(
    db
      .prepare(
        'UPDATE users SET status = ?, ban_reason = ?, role = ?, display_name = ?, updated_at = ? WHERE id = ?',
      )
      .bind(nextStatus, nextBanReason, nextRole, nextDisplayName, nowMs, target.id),
  );
  if (nextStatus === 'banned') {
    statements.push(db.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(target.id));
  }

  await commitBatch(db, statements);
  noteSecurityEvent(ctx, 'policy', '更新用户账号状态或角色');

  const updated = await fetchAdminUserSummary(db, target.id, nowMs);
  return c.json({ user: updated });
});

adminRoutes.post('/users/:id/reset-password', async (c) => {
  const costEnv = c.get('costEnv');
  const db = costEnv.DB;
  const ctx = c.get('cloudCtx');
  const userId = id(c.req.param('id'));
  const body = await readBoundedJson(c.req.raw, 16_384);

  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
  if (newPassword.length < 8 || newPassword.length > 256) {
    throw new ApiError('新密码长度需为 8～256 个字符', 400);
  }

  const existing = await db
    .prepare('SELECT id FROM users WHERE id = ? LIMIT 1')
    .bind(userId)
    .first<{ id: string }>();
  if (!existing) {
    throw new ApiError('未找到该用户账号', 404);
  }

  const passwordHash = await hashPasswordRecord(newPassword, costEnv.SESSION_SECRET);
  const nowMs = Date.now();

  await db.batch([
    db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(passwordHash, nowMs, userId),
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(userId),
  ]);

  noteSecurityEvent(ctx, 'policy', '管理员重置用户密码');
  return c.json({ ok: true });
});

adminRoutes.delete('/users/:id/sessions/:sessionId', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const userId = id(c.req.param('id'));
  const sessionId = (c.req.param('sessionId') || '').trim();
  if (!/^[a-f0-9-]{36}$/i.test(sessionId)) {
    throw new ApiError('无效的会话标识', 400);
  }
  if (ctx.userSessionId && sessionId === ctx.userSessionId) {
    throw new ApiError('不能在此下线当前正在使用的管理员会话', 409);
  }
  const res = await db
    .prepare('DELETE FROM user_sessions WHERE id = ? AND user_id = ?')
    .bind(sessionId, userId)
    .run();
  if (!res.meta.changes) {
    throw new ApiError('未找到该用户会话', 404);
  }
  noteSecurityEvent(ctx, 'policy', '下线指定用户会话');
  return c.json({ ok: true });
});

adminRoutes.delete('/users/:id/sessions', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const userId = id(c.req.param('id'));
  const keepSessionId = ctx.user?.id === userId && ctx.userSessionId ? ctx.userSessionId : '';
  const res = await db
    .prepare('DELETE FROM user_sessions WHERE user_id = ? AND id != ?')
    .bind(userId, keepSessionId)
    .run();
  noteSecurityEvent(ctx, 'policy', '清空用户全部其他会话');
  return c.json({ ok: true, revoked: Number(res.meta.changes ?? 0) });
});

adminRoutes.get('/comments', async (c) => {
  const db = c.get('costEnv').DB;
  const statusParam = (c.req.query('status') || 'all').trim();
  const limitRaw = Number(c.req.query('limit'));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 100;

  const whereSql =
    statusParam === 'visible' || statusParam === 'hidden' ? 'WHERE c.status = ?' : '';
  const bindArgs =
    statusParam === 'visible' || statusParam === 'hidden' ? [statusParam, limit] : [limit];

  const rows = await db
    .prepare(
      `SELECT c.id, c.journey_id, c.user_id, c.content, c.status, c.created_at,
              u.username, u.display_name, u.avatar_preset,
              j.data AS journey_data
       FROM journey_comments c
       LEFT JOIN users u ON u.id = c.user_id
       LEFT JOIN journeys j ON j.id = c.journey_id
       ${whereSql}
       ORDER BY c.created_at DESC, c.rowid DESC
       LIMIT ?`,
    )
    .bind(...bindArgs)
    .all<AdminCommentDbRow>();

  const comments: Array<JourneyCommentItem & { journeyTitle: string }> = rows.results.map((row) => {
    let journeyTitle = row.journey_id;
    if (row.journey_data) {
      try {
        const parsed = JSON.parse(row.journey_data) as Partial<Journey>;
        if (typeof parsed.title === 'string' && parsed.title.trim()) {
          journeyTitle = parsed.title;
        }
      } catch {
        /* fallback to journey_id */
      }
    }
    return {
      id: row.id,
      journeyId: row.journey_id,
      journeyTitle,
      userId: row.user_id,
      username: row.username || 'unknown',
      displayName: row.display_name || '已注销用户',
      avatarPreset: isAvatarPreset(row.avatar_preset) ? row.avatar_preset : 'orbit',
      content: row.content,
      status: row.status === 'hidden' ? 'hidden' : 'visible',
      createdAt: row.created_at,
    };
  });

  return c.json({ comments });
});

adminRoutes.patch('/comments/:id', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const commentId = id(c.req.param('id'));
  const body = await readBoundedJson(c.req.raw, 16_384);
  if (body.status !== 'visible' && body.status !== 'hidden') {
    throw new ApiError('留言状态必须为 visible 或 hidden', 400);
  }
  const res = await db
    .prepare('UPDATE journey_comments SET status = ? WHERE id = ?')
    .bind(body.status, commentId)
    .run();
  if (!res.meta.changes) {
    throw new ApiError('未找到该旅程留言', 404);
  }
  noteSecurityEvent(ctx, 'policy', body.status === 'hidden' ? '隐藏旅程留言' : '恢复旅程留言');
  return c.json({ ok: true, id: commentId, status: body.status });
});

adminRoutes.delete('/comments/:id', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const commentId = id(c.req.param('id'));
  const res = await db.prepare('DELETE FROM journey_comments WHERE id = ?').bind(commentId).run();
  if (!res.meta.changes) {
    throw new ApiError('未找到该旅程留言', 404);
  }
  noteSecurityEvent(ctx, 'policy', '删除旅程留言');
  return c.json({ ok: true, id: commentId });
});

// ============================================================================
// SANDSTORM v5.0 — Admin Cosmetic Granting, Parkour Moderation & Room Control
// ============================================================================

const SAFE_HONOR_ID_RE = /^[a-z0-9_-]{1,32}$/i;

function parseValidatedIdList(
  raw: unknown,
  label: string,
  validator: (value: string) => boolean,
): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError(`${label}必须为字符串数组`, 400);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new ApiError(`${label}包含无效项`, 400);
    }
    const clean = item.trim().toLowerCase();
    if (!validator(clean)) {
      throw new ApiError(`${label}包含未知标识：${clean}`, 400);
    }
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function addUnique(base: readonly string[], additions: readonly string[]): string[] {
  const set = new Set(base);
  for (const item of additions) set.add(item);
  return [...set];
}

function removeItems(base: readonly string[], removals: readonly string[]): string[] {
  const drop = new Set(removals);
  return base.filter((item) => !drop.has(item));
}

adminRoutes.get('/sandstorm/users', async (c) => {
  const db = c.get('costEnv').DB;
  const rawQuery = cleanUserText(c.req.query('q') || '', 64);
  const limitRaw = Number(c.req.query('limit'));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 30;

  const whereClauses: string[] = [];
  const bindValues: (string | number)[] = [];
  if (rawQuery) {
    const escaped = rawQuery.replace(/[\\%_]/g, (m) => `\\${m}`);
    const pattern = `%${escaped.toLowerCase()}%`;
    whereClauses.push(
      "(u.username_lower LIKE ? ESCAPE '\\' OR LOWER(u.display_name) LIKE ? ESCAPE '\\')",
    );
    bindValues.push(pattern, pattern);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const [rowsRes, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_preset, u.role, u.status,
                sp.total_xp, sp.total_kills, sp.total_matches, sp.online_rating,
                sp.parkour_best_ms, sp.unlocked_items_json, sp.career_total_json,
                sp.settings_json, sp.updated_at AS sp_updated_at
         FROM users u
         LEFT JOIN sandstorm_profiles sp ON sp.user_id = u.id
         ${whereSql}
         ORDER BY COALESCE(sp.total_xp, 0) DESC, u.created_at DESC
         LIMIT ?`,
      )
      .bind(...bindValues, limit)
      .all<AdminSandstormUserRow>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM users u ${whereSql}`)
      .bind(...bindValues)
      .first<{ total: number }>(),
  ]);

  const users: AdminSandstormUserItem[] = rowsRes.results.map((r) => {
    const totalXp = Math.max(0, Number(r.total_xp ?? 0));
    const totalKills = Math.max(0, Number(r.total_kills ?? 0));
    const totalMatches = Math.max(0, Number(r.total_matches ?? 0));
    const onlineRating = Number(r.online_rating ?? 1000);
    const parkourBestMs = Math.max(0, Math.round(Number(r.parkour_best_ms ?? 0)));
    const unlockedItems = normalizeUnlockedItems(r.unlocked_items_json ?? '{}');
    const isAdmin = r.role === 'admin';
    const effectiveUnlocked = computeEffectiveUnlockedItems({
      isAdmin,
      unlockedItems,
      totalXp,
      totalKills,
      parkourBestMs,
      weaponKills: extractWeaponKillsForAdmin(r.career_total_json),
    });

    return {
      userId: r.id,
      username: r.username,
      displayName: r.display_name,
      avatarPreset: isAvatarPreset(r.avatar_preset) ? r.avatar_preset : 'orbit',
      role: isAdmin ? 'admin' : 'user',
      status: r.status === 'banned' ? 'banned' : 'active',
      totalXp,
      rank: computeSandstormRank(totalXp).rank,
      totalKills,
      totalMatches,
      onlineRating,
      parkourBestMs,
      unlockedItems,
      effectiveUnlocked,
      updatedAt: r.sp_updated_at ?? null,
    };
  });

  const response: AdminSandstormUsersResponse = {
    users,
    total: Number(countRow?.total ?? users.length),
  };
  return c.json(response);
});

adminRoutes.post('/sandstorm/grant', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const body = await readBoundedJson(c.req.raw, 16_384);

  const userId = id(body.userId);
  const action = body.action;
  if (
    action !== 'grant' &&
    action !== 'revoke' &&
    action !== 'grant_all' &&
    action !== 'revoke_all'
  ) {
    throw new ApiError('action 必须为 grant、revoke、grant_all 或 revoke_all', 400);
  }

  const targetUser = await db
    .prepare('SELECT id, role FROM users WHERE id = ? LIMIT 1')
    .bind(userId)
    .first<{ id: string; role: AccountRole }>();
  if (!targetUser) {
    throw new ApiError('未找到该用户账号', 404);
  }

  const reqSkins = parseValidatedIdList(body.skins, '皮肤列表', isValidSandstormSkin);
  const reqCharms = parseValidatedIdList(body.charms, '挂件列表', (v) =>
    isValidSandstormCharm(v, false),
  );
  const reqHonors = parseValidatedIdList(body.honors, '荣耀列表', (v) => SAFE_HONOR_ID_RE.test(v));

  if (
    (action === 'grant' || action === 'revoke') &&
    reqSkins.length === 0 &&
    reqCharms.length === 0 &&
    reqHonors.length === 0
  ) {
    throw new ApiError('请至少选择一项要授予或撤回的皮肤、挂件或荣耀', 400);
  }

  const profileRow = await ensureSandstormProfileRow(db, userId);
  const current = normalizeUnlockedItems(profileRow.unlocked_items_json ?? '{}');
  const prevAdminSkins = current.adminGranted?.skins ?? [];
  const prevAdminCharms = current.adminGranted?.charms ?? [];
  const prevAdminHonors = current.adminGranted?.honors ?? [];

  let nextUnlocked: SandstormUnlockedItems;
  if (action === 'grant') {
    nextUnlocked = {
      skins: addUnique(current.skins, reqSkins),
      charms: addUnique(current.charms, reqCharms),
      honors: addUnique(current.honors, reqHonors),
      adminGranted: {
        skins: addUnique(prevAdminSkins, reqSkins),
        charms: addUnique(prevAdminCharms, reqCharms),
        honors: addUnique(prevAdminHonors, reqHonors),
      },
    };
  } else if (action === 'revoke') {
    nextUnlocked = {
      skins: removeItems(current.skins, reqSkins),
      charms: removeItems(current.charms, reqCharms),
      honors: removeItems(current.honors, reqHonors),
      adminGranted: {
        skins: removeItems(prevAdminSkins, reqSkins),
        charms: removeItems(prevAdminCharms, reqCharms),
        honors: removeItems(prevAdminHonors, reqHonors),
      },
    };
  } else if (action === 'grant_all') {
    nextUnlocked = {
      skins: addUnique(current.skins, SANDSTORM_SKIN_IDS),
      charms: addUnique(current.charms, SANDSTORM_CHARM_IDS),
      honors: addUnique(current.honors, SANDSTORM_HONOR_IDS),
      adminGranted: {
        skins: [...SANDSTORM_SKIN_IDS],
        charms: [...SANDSTORM_CHARM_IDS],
        honors: addUnique(prevAdminHonors, SANDSTORM_HONOR_IDS),
      },
    };
  } else {
    nextUnlocked = {
      skins: removeItems(current.skins, prevAdminSkins),
      charms: removeItems(current.charms, prevAdminCharms),
      honors: removeItems(current.honors, prevAdminHonors),
      adminGranted: {
        skins: [],
        charms: [],
        honors: [],
      },
    };
  }

  const nowIso = new Date().toISOString();
  await db
    .prepare('UPDATE sandstorm_profiles SET unlocked_items_json = ?, updated_at = ? WHERE user_id = ?')
    .bind(JSON.stringify(nextUnlocked), nowIso, userId)
    .run();

  const effectiveUnlocked = computeEffectiveUnlockedItems({
    isAdmin: targetUser.role === 'admin',
    unlockedItems: nextUnlocked,
    totalXp: Math.max(0, Number(profileRow.total_xp) || 0),
    totalKills: Math.max(0, Number(profileRow.total_kills) || 0),
    parkourBestMs: Math.max(0, Math.round(Number(profileRow.parkour_best_ms) || 0)),
    weaponKills: extractWeaponKillsForAdmin(profileRow.career_total_json),
  });

  noteSecurityEvent(ctx, 'policy', `沙暴军械授权变更 (${action})`);

  const response: AdminSandstormGrantResponse = {
    ok: true,
    userId,
    unlockedItems: nextUnlocked,
    effectiveUnlocked,
  };
  return c.json(response);
});

adminRoutes.get('/sandstorm/parkour', async (c) => {
  const db = c.get('costEnv').DB;
  const rawMap = (c.req.query('map') || 'all').trim().toLowerCase();
  const rawTrack = (c.req.query('track') || 'all').trim().toLowerCase();
  const limitRaw = Number(c.req.query('limit'));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 50;

  const whereClauses: string[] = [];
  const bindValues: (string | number)[] = [];

  if (rawMap && rawMap !== 'all') {
    if (!isValidSandstormMap(rawMap)) {
      throw new ApiError('无效的跑酷地图筛选参数', 400);
    }
    whereClauses.push('s.map_id = ?');
    bindValues.push(rawMap);
  }
  if (rawTrack && rawTrack !== 'all') {
    if (!isValidParkourTrack(rawTrack)) {
      throw new ApiError('赛道筛选参数必须为 hardcore 或 autobhop', 400);
    }
    whereClauses.push('s.track = ?');
    bindValues.push(rawTrack);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const [rowsRes, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT s.id, s.user_id, s.username, u.display_name, s.map_id, s.track,
                s.time_ms, s.checkpoints_used, s.peak_speed, s.created_at
         FROM sandstorm_parkour_scores s
         LEFT JOIN users u ON u.id = s.user_id
         ${whereSql}
         ORDER BY s.time_ms ASC, s.created_at DESC
         LIMIT ?`,
      )
      .bind(...bindValues, limit)
      .all<AdminParkourScoreRow>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM sandstorm_parkour_scores s ${whereSql}`)
      .bind(...bindValues)
      .first<{ total: number }>(),
  ]);

  const entries: SandstormParkourScoreEntry[] = rowsRes.results.map((row) => {
    const track: SandstormParkourTrack = row.track === 'autobhop' ? 'autobhop' : 'hardcore';
    return {
      id: row.id,
      userId: row.user_id,
      username: row.username,
      ...(row.display_name ? { displayName: row.display_name } : {}),
      mapId: normalizeSandstormMapId(row.map_id, 'orbital'),
      track,
      timeMs: Math.max(1, Math.round(Number(row.time_ms) || 1)),
      checkpointsUsed: Math.max(0, Math.round(Number(row.checkpoints_used) || 0)),
      peakSpeed: Math.max(0, Math.round((Number(row.peak_speed) || 0) * 10) / 10),
      createdAt: row.created_at,
    };
  });

  const response: AdminSandstormParkourListResponse = {
    entries,
    total: Number(countRow?.total ?? entries.length),
  };
  return c.json(response);
});

adminRoutes.delete('/sandstorm/parkour/:id', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const scoreId = id(c.req.param('id'));

  const existing = await db
    .prepare('SELECT id, user_id FROM sandstorm_parkour_scores WHERE id = ? LIMIT 1')
    .bind(scoreId)
    .first<{ id: string; user_id: string }>();
  if (!existing) {
    throw new ApiError('跑酷成绩记录不存在', 404);
  }

  await db.prepare('DELETE FROM sandstorm_parkour_scores WHERE id = ?').bind(scoreId).run();

  const bestRow = await db
    .prepare('SELECT MIN(time_ms) AS best_ms FROM sandstorm_parkour_scores WHERE user_id = ?')
    .bind(existing.user_id)
    .first<{ best_ms: number | null }>();
  const nextBest = bestRow?.best_ms ? Math.max(0, Math.round(Number(bestRow.best_ms))) : 0;
  await db
    .prepare('UPDATE sandstorm_profiles SET parkour_best_ms = ?, updated_at = ? WHERE user_id = ?')
    .bind(nextBest, new Date().toISOString(), existing.user_id)
    .run();

  noteSecurityEvent(ctx, 'policy', '删除跑酷竞速榜成绩');
  return c.json({ ok: true, id: scoreId });
});

adminRoutes.post('/sandstorm/rooms/:code/close', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const code = normalizeRoomCode(c.req.param('code'));
  if (!code) {
    throw new ApiError('无效的 6 位房间码', 400);
  }

  let reason = '管理员已强制关闭房间';
  const raw = await readOptionalBoundedJson(c.req.raw, 16_384);
  if (typeof raw.reason === 'string' && raw.reason.trim()) {
    const cleaned = cleanUserText(raw.reason, 80);
    if (cleaned) reason = cleaned;
  }

  const stub = costEnv.ARENA_ROOM.getByName(`room:${code}`);
  await stub.fetch('https://arena.internal/close', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  await deleteArenaLobbyRow(costEnv.DB, code);
  invalidateArenaRoomsCache(costEnv.DB);

  noteSecurityEvent(ctx, 'policy', `强制关闭沙暴联机房间 (${code})`);
  const response: AdminSandstormRoomCloseResponse = { ok: true, code };
  return c.json(response);
});
