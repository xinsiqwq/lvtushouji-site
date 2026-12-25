import { ApiError } from '../../shared/errors';
import type { QuotaPoolStatus } from '../../shared/v70-contracts';
import type { AppBindings } from '../types';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

// Fixed conservative global hard budgets. Bytes are a lifetime upload budget, not net storage;
// failed uploads, replacements and deletions never return reserved capacity.
export const COST_LIMITS = Object.freeze({
  uploadBytes: 2 * GIB,
  classA: 10_000,
  classB: 100_000,
  apiRequests: 200_000,
  // Hard monthly Google Drive proxy egress cap (750 GiB ≈ 805 GB, staying safely under
  // AWS CloudFront's 1 TB / month permanent free tier with ~200 GB safety margin)
  gdriveMonthlyEgressBytes: 750 * GIB,
});

// Zero-billing daily hard caps: keep Workers invocations, D1 daily row writes, and
// Google Drive proxy bandwidth strictly within free-tier safety margins every single day.
export const DAILY_COST_LIMITS = Object.freeze({
  apiRequests: 20_000,
  gdriveStreams: 12_000,
  gdriveEgressBytes: 50 * GIB,
});

// V5.3 Dual-Pool Quota Isolation:
// Owner/admin always retains at least OWNER_RESERVED_MIN headroom even if regular members
// completely exhaust MEMBER_SHARED_POOL_LIMITS.
export const OWNER_RESERVED_MIN = Object.freeze({
  uploadBytes: Math.round(1.4 * GIB),
  classA: 7_000,
  classB: 70_000,
  api: 140_000,
});

export const MEMBER_SHARED_POOL_LIMITS = Object.freeze({
  uploadBytes: 600 * MIB,
  classA: 3_000,
  classB: 30_000,
  api: 60_000,
});

export const DEFAULT_MEMBER_QUOTA = Object.freeze({
  maxNetBytes: 50 * MIB,
  maxMonthlyUploadBytes: 100 * MIB,
  maxMonthlyApi: 5_000,
});

export const MAX_PUT_BYTES = 16 << 20;

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const SAFE_R2_KEY_RE = /^[A-Za-z0-9_./-]+$/;
const WINDOWS_RESERVED_PART_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

export const currentUsageMonth = (): string => new Date().toISOString().slice(0, 7);
export const currentUsageDay = (): string => new Date().toISOString().slice(0, 10);

export const usageKeyMemberPoolUploadBytes = (): string => 'member-pool:r2-upload-bytes:lifetime';
export const usageKeyMemberPoolClassA = (month = currentUsageMonth()): string =>
  `member-pool:r2-class-a:${month}`;
export const usageKeyMemberPoolClassB = (month = currentUsageMonth()): string =>
  `member-pool:r2-class-b:${month}`;
export const usageKeyMemberPoolApi = (month = currentUsageMonth()): string =>
  `member-pool:api-requests:${month}`;
export const usageKeyUserNetBytes = (userId: string): string => `user:${userId}:net-bytes`;
export const usageKeyUserMonthlyUploadBytes = (
  userId: string,
  month = currentUsageMonth(),
): string => `user:${userId}:upload-bytes:${month}`;
export const usageKeyUserMonthlyApi = (
  userId: string,
  month = currentUsageMonth(),
): string => `user:${userId}:api-requests:${month}`;

function assertValidMemberId(userId: string, label = '用户标识'): string {
  if (typeof userId !== 'string' || !SAFE_ID_RE.test(userId)) {
    throw new ApiError(`无效的${label}`, 400);
  }
  return userId;
}

function isBatchGuardConflict(error: unknown): boolean {
  return String(error).toLowerCase().includes('malformed json');
}

function quotaGuard(db: D1Database, key: string, maxAllowed: number): D1PreparedStatement {
  return db
    .prepare(
      "SELECT CASE WHEN COALESCE((SELECT value FROM usage_limits WHERE key = ?), 0) <= ? THEN 1 ELSE json('conflict') END",
    )
    .bind(key, maxAllowed);
}

function globalHeadroomGuard(
  db: D1Database,
  key: string,
  delta: number,
  maxAllowed: number,
): D1PreparedStatement {
  return db
    .prepare(
      "SELECT CASE WHEN COALESCE((SELECT value FROM usage_limits WHERE key = ?), 0) <= ? - ? THEN 1 ELSE json('conflict') END",
    )
    .bind(key, maxAllowed, delta);
}

function incrementUsageStatement(db: D1Database, key: string, amount: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO usage_limits (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = value + excluded.value`,
    )
    .bind(key, amount);
}

async function readUsageMap(
  db: D1Database,
  keys: readonly string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (keys.length === 0) return map;
  const placeholders = keys.map(() => '?').join(',');
  const rows = await db
    .prepare(`SELECT key, value FROM usage_limits WHERE key IN (${placeholders})`)
    .bind(...keys)
    .all<{ key: string; value: number }>();
  for (const row of rows.results) {
    map.set(row.key, Number(row.value ?? 0));
  }
  return map;
}

export interface EffectiveMemberQuota {
  isAdmin: boolean;
  maxNetBytes: number;
  maxMonthlyUploadBytes: number;
  maxMonthlyApi: number;
}

export async function getEffectiveMemberQuota(
  db: D1Database,
  userId: string,
): Promise<EffectiveMemberQuota> {
  assertValidMemberId(userId);
  const row = await db
    .prepare(
      `SELECT u.role AS role,
              q.max_net_bytes AS max_net_bytes,
              q.max_monthly_upload_bytes AS max_monthly_upload_bytes,
              q.max_monthly_api AS max_monthly_api
       FROM (SELECT ? AS uid) target
       LEFT JOIN users u ON u.id = target.uid
       LEFT JOIN user_quota_overrides q ON q.user_id = target.uid`,
    )
    .bind(userId)
    .first<{
      role: string | null;
      max_net_bytes: number | null;
      max_monthly_upload_bytes: number | null;
      max_monthly_api: number | null;
    }>();

  return {
    isAdmin: row?.role === 'admin',
    maxNetBytes:
      row?.max_net_bytes !== null && row?.max_net_bytes !== undefined
        ? Math.max(0, Number(row.max_net_bytes))
        : DEFAULT_MEMBER_QUOTA.maxNetBytes,
    maxMonthlyUploadBytes:
      row?.max_monthly_upload_bytes !== null && row?.max_monthly_upload_bytes !== undefined
        ? Math.max(0, Number(row.max_monthly_upload_bytes))
        : DEFAULT_MEMBER_QUOTA.maxMonthlyUploadBytes,
    maxMonthlyApi:
      row?.max_monthly_api !== null && row?.max_monthly_api !== undefined
        ? Math.max(0, Number(row.max_monthly_api))
        : DEFAULT_MEMBER_QUOTA.maxMonthlyApi,
  };
}

/**
 * Strictly validates that a non-admin R2 key stays inside the caller's dedicated
 * namespace (`users/<userId>/...` or `inbox/<inviteId>/...`), blocking path traversal
 * and privileged `atlas/` or `vault/` prefixes.
 */
export function assertMemberR2Prefix(
  userId: string,
  key: string,
  kind: 'user_media' | 'inbox',
  inviteId?: string,
): string {
  if (
    typeof key !== 'string' ||
    !key ||
    key.length > 1024 ||
    !SAFE_R2_KEY_RE.test(key) ||
    key.startsWith('/') ||
    key.endsWith('/') ||
    key.includes('..') ||
    key.startsWith('atlas/') ||
    key.startsWith('vault/')
  ) {
    throw new ApiError('非法的云端存储对象路径', 403);
  }

  const segments = key.split('/');
  if (
    segments.length < 3 ||
    segments.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.endsWith('.') ||
        WINDOWS_RESERVED_PART_RE.test(part),
    )
  ) {
    throw new ApiError('云端存储路径包含不允许的片段', 403);
  }

  if (kind === 'user_media') {
    if (typeof userId !== 'string' || !SAFE_ID_RE.test(userId)) {
      throw new ApiError('无效的用户存储命名空间', 403);
    }
    const expectedPrefix = `users/${userId}/`;
    if (!key.startsWith(expectedPrefix)) {
      throw new ApiError('普通成员无权访问他人或站点专属存储命名空间', 403);
    }
    return key;
  }

  if (kind === 'inbox') {
    if (typeof inviteId !== 'string' || !SAFE_ID_RE.test(inviteId)) {
      throw new ApiError('无效的收件箱存储命名空间', 403);
    }
    const expectedPrefix = `inbox/${inviteId}/`;
    if (!key.startsWith(expectedPrefix)) {
      throw new ApiError('收件箱文件必须保存在指定邀请命名空间内', 403);
    }
    return key;
  }

  throw new ApiError('不支持的存储命名空间类型', 403);
}

export async function reserveUsage(
  env: Pick<AppBindings, 'DB'>,
  key: string,
  amount: number,
  limit: number,
): Promise<number> {
  if (
    typeof key !== 'string' ||
    !key ||
    key.length > 200 ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 0
  ) {
    throw new ApiError('无效的额度请求', 400);
  }
  const result = await env.DB.prepare(
    `INSERT INTO usage_limits (key, value) SELECT ?, ? WHERE ? <= ?
     ON CONFLICT(key) DO UPDATE SET value = value + excluded.value
       WHERE value <= ? - excluded.value
     RETURNING value`,
  )
    .bind(key, amount, amount, limit, limit)
    .first<{ value: number }>();

  if (!result) {
    throw new ApiError(
      '云端用量额度已用尽，请稍后再试',
      key === 'r2-upload-bytes:lifetime' ? 507 : 429,
    );
  }
  return result.value;
}

/**
 * Enforces both per-user monthly API limit and the shared regular-member API pool
 * (`MEMBER_SHARED_POOL_LIMITS.api`). Site owner / admin accounts bypass the member
 * pool so exhausted members can NEVER block the site administrator.
 */
export async function enforceMemberApiQuota(
  env: Pick<AppBindings, 'DB'>,
  userId: string,
  options?: { isAdmin?: boolean; count?: number },
): Promise<void> {
  if (options?.isAdmin === true || userId === '') {
    return;
  }
  assertValidMemberId(userId);
  const count = options?.count ?? 1;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ApiError('无效的 API 额度扣减数量', 400);
  }
  if (count === 0) return;

  const quota = await getEffectiveMemberQuota(env.DB, userId);
  if (quota.isAdmin) {
    return;
  }

  const month = currentUsageMonth();
  const userApiKey = usageKeyUserMonthlyApi(userId, month);
  const poolApiKey = usageKeyMemberPoolApi(month);
  const globalApiKey = `api-requests:${month}`;

  try {
    await env.DB.batch([
      globalHeadroomGuard(env.DB, globalApiKey, 0, COST_LIMITS.apiRequests),
      incrementUsageStatement(env.DB, userApiKey, count),
      quotaGuard(env.DB, userApiKey, quota.maxMonthlyApi),
      incrementUsageStatement(env.DB, poolApiKey, count),
      quotaGuard(env.DB, poolApiKey, MEMBER_SHARED_POOL_LIMITS.api),
    ]);
  } catch (error) {
    if (!isBatchGuardConflict(error)) throw error;
    const usage = await readUsageMap(env.DB, [userApiKey, poolApiKey, globalApiKey]);
    if ((usage.get(userApiKey) ?? 0) + count > quota.maxMonthlyApi) {
      throw new ApiError('本月个人 API 调用额度已用尽，请下月再试', 429);
    }
    if ((usage.get(poolApiKey) ?? 0) + count > MEMBER_SHARED_POOL_LIMITS.api) {
      throw new ApiError('普通成员共享 API 池额度已用尽，请下月再试', 429);
    }
    throw new ApiError('云端 API 用量额度已用尽，请稍后再试', 429);
  }
}

/**
 * Atomically reserves per-user net storage + per-user monthly upload traffic +
 * member shared upload pool + member shared Class A operations BEFORE global R2 reserve.
 * If any limit is exceeded, the entire batch rolls back with zero partial leakage and
 * the owner's reserved pool (`OWNER_RESERVED_MIN`) stays 100% intact.
 */
export async function reserveMemberUploadQuota(
  env: Pick<AppBindings, 'DB'>,
  userId: string,
  bytes: number,
  classACount = 1,
  options?: { isAdmin?: boolean },
): Promise<void> {
  if (options?.isAdmin === true || userId === '') {
    return;
  }
  assertValidMemberId(userId);
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    !Number.isSafeInteger(classACount) ||
    classACount < 0
  ) {
    throw new ApiError('无效的上传额度参数', 400);
  }
  if (bytes === 0 && classACount === 0) return;

  const quota = await getEffectiveMemberQuota(env.DB, userId);
  if (quota.isAdmin) {
    return;
  }

  const month = currentUsageMonth();
  const userNetKey = usageKeyUserNetBytes(userId);
  const userMonthUploadKey = usageKeyUserMonthlyUploadBytes(userId, month);
  const poolUploadKey = usageKeyMemberPoolUploadBytes();
  const poolClassAKey = usageKeyMemberPoolClassA(month);
  const globalUploadKey = 'r2-upload-bytes:lifetime';
  const globalClassAKey = `r2-class-a:${month}`;

  const statements: D1PreparedStatement[] = [];
  if (bytes > 0) {
    statements.push(
      globalHeadroomGuard(env.DB, globalUploadKey, bytes, COST_LIMITS.uploadBytes),
      incrementUsageStatement(env.DB, userNetKey, bytes),
      quotaGuard(env.DB, userNetKey, quota.maxNetBytes),
      incrementUsageStatement(env.DB, userMonthUploadKey, bytes),
      quotaGuard(env.DB, userMonthUploadKey, quota.maxMonthlyUploadBytes),
      incrementUsageStatement(env.DB, poolUploadKey, bytes),
      quotaGuard(env.DB, poolUploadKey, MEMBER_SHARED_POOL_LIMITS.uploadBytes),
    );
  }
  if (classACount > 0) {
    statements.push(
      globalHeadroomGuard(env.DB, globalClassAKey, classACount, COST_LIMITS.classA),
      incrementUsageStatement(env.DB, poolClassAKey, classACount),
      quotaGuard(env.DB, poolClassAKey, MEMBER_SHARED_POOL_LIMITS.classA),
    );
  }

  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (!isBatchGuardConflict(error)) throw error;
    const usage = await readUsageMap(env.DB, [
      userNetKey,
      userMonthUploadKey,
      poolUploadKey,
      poolClassAKey,
      globalUploadKey,
      globalClassAKey,
    ]);
    if (bytes > 0) {
      if ((usage.get(userNetKey) ?? 0) + bytes > quota.maxNetBytes) {
        throw new ApiError('个人云端净存储额度已满，请先清理旧文件后再上传', 507);
      }
      if ((usage.get(userMonthUploadKey) ?? 0) + bytes > quota.maxMonthlyUploadBytes) {
        throw new ApiError('本月个人上传流量额度已用尽，请下月再试', 507);
      }
      if ((usage.get(poolUploadKey) ?? 0) + bytes > MEMBER_SHARED_POOL_LIMITS.uploadBytes) {
        throw new ApiError('普通成员共享存储池已达上限，请联系站主调整配额', 507);
      }
      if ((usage.get(globalUploadKey) ?? 0) + bytes > COST_LIMITS.uploadBytes) {
        throw new ApiError('云端存储总额度已用尽，请稍后再试', 507);
      }
    }
    if (classACount > 0) {
      if ((usage.get(poolClassAKey) ?? 0) + classACount > MEMBER_SHARED_POOL_LIMITS.classA) {
        throw new ApiError('普通成员共享写入操作次数已用尽，请下月再试', 429);
      }
      if ((usage.get(globalClassAKey) ?? 0) + classACount > COST_LIMITS.classA) {
        throw new ApiError('云端写入操作额度已用尽，请稍后再试', 429);
      }
    }
    throw new ApiError('成员上传额度不足，请稍后再试', bytes > 0 ? 507 : 429);
  }
}

/**
 * Reserves member shared-pool R2 Class B reads before global Class B metering.
 * Site owner / admin accounts bypass the member pool.
 */
export async function reserveMemberClassBQuota(
  env: Pick<AppBindings, 'DB'>,
  userId: string,
  count = 1,
  options?: { isAdmin?: boolean },
): Promise<void> {
  if (options?.isAdmin === true || userId === '') {
    return;
  }
  assertValidMemberId(userId);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ApiError('无效的读取额度参数', 400);
  }
  if (count === 0) return;

  const quota = await getEffectiveMemberQuota(env.DB, userId);
  if (quota.isAdmin) {
    return;
  }

  const month = currentUsageMonth();
  const poolClassBKey = usageKeyMemberPoolClassB(month);
  const globalClassBKey = `r2-class-b:${month}`;

  try {
    await env.DB.batch([
      globalHeadroomGuard(env.DB, globalClassBKey, count, COST_LIMITS.classB),
      incrementUsageStatement(env.DB, poolClassBKey, count),
      quotaGuard(env.DB, poolClassBKey, MEMBER_SHARED_POOL_LIMITS.classB),
    ]);
  } catch (error) {
    if (!isBatchGuardConflict(error)) throw error;
    throw new ApiError('普通成员共享读取额度已用尽，请稍后再试', 429);
  }
}

/**
 * Decrements a member's net storage counter when their media is deleted.
 * Intentionally NEVER returns lifetime global upload bytes or monthly upload traffic.
 */
export async function releaseMemberNetStorage(
  env: Pick<AppBindings, 'DB'>,
  userId: string,
  bytes: number,
): Promise<void> {
  if (userId === '') return;
  assertValidMemberId(userId);
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new ApiError('无效的存储释放字节数', 400);
  }
  if (bytes === 0) return;

  await env.DB.prepare(
    'UPDATE usage_limits SET value = MAX(0, value - ?) WHERE key = ?',
  )
    .bind(bytes, usageKeyUserNetBytes(userId))
    .run();
}

export async function getQuotaPoolStatus(
  env: Pick<AppBindings, 'DB'>,
  userId?: string,
): Promise<QuotaPoolStatus> {
  const month = currentUsageMonth();
  const globalUploadKey = 'r2-upload-bytes:lifetime';
  const globalClassAKey = `r2-class-a:${month}`;
  const globalClassBKey = `r2-class-b:${month}`;
  const globalApiKey = `api-requests:${month}`;
  const poolUploadKey = usageKeyMemberPoolUploadBytes();
  const poolClassAKey = usageKeyMemberPoolClassA(month);
  const poolClassBKey = usageKeyMemberPoolClassB(month);
  const poolApiKey = usageKeyMemberPoolApi(month);

  const validUserId =
    typeof userId === 'string' && userId.length > 0 && SAFE_ID_RE.test(userId) ? userId : undefined;
  const keys = [
    globalUploadKey,
    globalClassAKey,
    globalClassBKey,
    globalApiKey,
    poolUploadKey,
    poolClassAKey,
    poolClassBKey,
    poolApiKey,
  ];
  let userNetKey = '';
  let userMonthUploadKey = '';
  let userMonthApiKey = '';
  if (validUserId) {
    userNetKey = usageKeyUserNetBytes(validUserId);
    userMonthUploadKey = usageKeyUserMonthlyUploadBytes(validUserId, month);
    userMonthApiKey = usageKeyUserMonthlyApi(validUserId, month);
    keys.push(userNetKey, userMonthUploadKey, userMonthApiKey);
  }

  const [usage, effectiveQuota] = await Promise.all([
    readUsageMap(env.DB, keys),
    validUserId ? getEffectiveMemberQuota(env.DB, validUserId) : Promise.resolve(null),
  ]);

  const status: QuotaPoolStatus = {
    global: {
      uploadBytesUsed: usage.get(globalUploadKey) ?? 0,
      uploadBytesLimit: COST_LIMITS.uploadBytes,
      classAUsed: usage.get(globalClassAKey) ?? 0,
      classALimit: COST_LIMITS.classA,
      classBUsed: usage.get(globalClassBKey) ?? 0,
      classBLimit: COST_LIMITS.classB,
      apiUsed: usage.get(globalApiKey) ?? 0,
      apiLimit: COST_LIMITS.apiRequests,
    },
    memberSharedPool: {
      uploadBytesUsed: usage.get(poolUploadKey) ?? 0,
      uploadBytesLimit: MEMBER_SHARED_POOL_LIMITS.uploadBytes,
      classAUsed: usage.get(poolClassAKey) ?? 0,
      classALimit: MEMBER_SHARED_POOL_LIMITS.classA,
      classBUsed: usage.get(poolClassBKey) ?? 0,
      classBLimit: MEMBER_SHARED_POOL_LIMITS.classB,
      apiUsed: usage.get(poolApiKey) ?? 0,
      apiLimit: MEMBER_SHARED_POOL_LIMITS.api,
    },
    ownerReservedMin: {
      uploadBytes: OWNER_RESERVED_MIN.uploadBytes,
      classA: OWNER_RESERVED_MIN.classA,
      classB: OWNER_RESERVED_MIN.classB,
      api: OWNER_RESERVED_MIN.api,
    },
  };

  if (validUserId && effectiveQuota) {
    status.selfQuota = {
      userId: validUserId,
      netStorageUsed: usage.get(userNetKey) ?? 0,
      maxNetBytes: effectiveQuota.maxNetBytes,
      monthlyUploadUsed: usage.get(userMonthUploadKey) ?? 0,
      maxMonthlyUploadBytes: effectiveQuota.maxMonthlyUploadBytes,
      monthlyApiUsed: usage.get(userMonthApiKey) ?? 0,
      maxMonthlyApi: effectiveQuota.maxMonthlyApi,
    };
  }

  return status;
}

function boundedSize(value: unknown): number {
  if (typeof value === 'string') return new TextEncoder().encode(value).byteLength;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof Blob) return value.size;
  throw new ApiError('上传内容必须是大小已知的数据，不能使用流', 400);
}

export async function enforceCloudRequestLimit(
  env: Pick<AppBindings, 'DB'>,
  options?: { allowAdminOverflow?: boolean },
): Promise<void> {
  await batchWithRequestLimit(env.DB, [], options?.allowAdminOverflow);
}

/** Put the quota guards first so D1 rolls back the whole read preflight on overflow. */
export async function batchWithRequestLimit(
  db: D1Database,
  statements: D1PreparedStatement[],
  allowAdminOverflow = false,
): Promise<D1Result[]> {
  const monthKey = `api-requests:${currentUsageMonth()}`;
  const dayKey = `api-requests:day:${currentUsageDay()}`;
  try {
    const rows = await db.batch([
      incrementUsageStatement(db, monthKey, 1),
      quotaGuard(db, monthKey, COST_LIMITS.apiRequests),
      incrementUsageStatement(db, dayKey, 1),
      quotaGuard(db, dayKey, DAILY_COST_LIMITS.apiRequests),
      ...statements,
    ]);
    return rows.slice(4);
  } catch (error) {
    if (isBatchGuardConflict(error)) {
      if (allowAdminOverflow && !statements.length) return [];
      throw new ApiError('今日或本月免费云端请求配额已达安全上限，已自动熔断防超额', 429);
    }
    if (allowAdminOverflow && !statements.length && error instanceof ApiError && error.status === 429) {
      return [];
    }
    throw error;
  }
}

/**
 * Hard daily circuit-breaker for Google Drive proxy download/preview requests and
 * estimated egress bytes so leaked passcodes or automated scripts can never exhaust
 * Cloudflare free quotas or incur unexpected charges.
 */
export async function enforceGdriveDailyLimit(
  env: Pick<AppBindings, 'DB'>,
  estimatedBytes = 0,
): Promise<void> {
  const day = currentUsageDay();
  const month = currentUsageMonth();
  const streamKey = `gdrive-streams:day:${day}`;
  const bytesKey = `gdrive-egress-bytes:day:${day}`;
  const monthBytesKey = `gdrive-egress-bytes:month:${month}`;
  const safeBytes =
    Number.isFinite(estimatedBytes) && estimatedBytes > 0
      ? Math.min(Math.trunc(estimatedBytes), DAILY_COST_LIMITS.gdriveEgressBytes)
      : 0;

  const stmts: D1PreparedStatement[] = [
    incrementUsageStatement(env.DB, streamKey, 1),
    quotaGuard(env.DB, streamKey, DAILY_COST_LIMITS.gdriveStreams),
  ];
  if (safeBytes > 0) {
    stmts.push(
      incrementUsageStatement(env.DB, bytesKey, safeBytes),
      quotaGuard(env.DB, bytesKey, DAILY_COST_LIMITS.gdriveEgressBytes),
      incrementUsageStatement(env.DB, monthBytesKey, safeBytes),
      quotaGuard(env.DB, monthBytesKey, COST_LIMITS.gdriveMonthlyEgressBytes),
    );
  }
  try {
    await env.DB.batch(stmts);
  } catch (error) {
    if (isBatchGuardConflict(error)) {
      throw new ApiError('云盘免费流量/分片配额已达安全上限（防超额熔断），请次日或下月自动恢复', 429);
    }
    throw error;
  }
}

type HotQuotaSnapshot = {
  day: string;
  month: string;
  syncedAtMs: number;
  dayApi: number;
  monthApi: number;
  dayStreams: number;
  dayEgress: number;
  monthEgress: number;
};

export async function recordGdriveActualEgressBytes(
  env: Pick<AppBindings, 'DB'>,
  deltaBytes: number,
): Promise<void> {
  const safeBytes =
    Number.isFinite(deltaBytes) && deltaBytes > 0
      ? Math.min(Math.trunc(deltaBytes), DAILY_COST_LIMITS.gdriveEgressBytes)
      : 0;
  if (safeBytes <= 0) return;

  const day = currentUsageDay();
  const month = currentUsageMonth();
  const bytesKey = `gdrive-egress-bytes:day:${day}`;
  const monthBytesKey = `gdrive-egress-bytes:month:${month}`;
  try {
    await env.DB.batch([
      incrementUsageStatement(env.DB, bytesKey, safeBytes),
      quotaGuard(env.DB, bytesKey, DAILY_COST_LIMITS.gdriveEgressBytes),
      incrementUsageStatement(env.DB, monthBytesKey, safeBytes),
      quotaGuard(env.DB, monthBytesKey, COST_LIMITS.gdriveMonthlyEgressBytes),
    ]);
  } catch (error) {
    hotQuotaSnapshot = null;
    if (isBatchGuardConflict(error)) {
      throw new ApiError('云盘免费流量/分片配额已达安全上限（防超额熔断），请次日或下月自动恢复', 429);
    }
    throw error;
  }
}

const HOT_QUOTA_SYNC_TTL_MS = 5_000;
const HOT_QUOTA_SYNC_THRESHOLD_RATIO = 0.75;
let hotQuotaSnapshot: HotQuotaSnapshot | null = null;

export function clearHotQuotaSnapshotForTests(): void {
  hotQuotaSnapshot = null;
}

function incrementUsageReturningStatement(
  db: D1Database,
  key: string,
  amount: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO usage_limits (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = value + excluded.value
       RETURNING value`,
    )
    .bind(key, amount);
}

/**
 * Single-batch metering for hot Google Drive multi-range download chunks (`start > 0`).
 * When the isolate has a fresh headroom snapshot safely below 85% of every free-tier hard cap
 * and `waitUntil` is available, the combined D1 write runs asynchronously in the background
 * (0 ms blocking TTFB, eliminating 4x SQLite write-lock contention per chunk). Near any cap or
 * on a cold isolate, it awaits synchronously so hard zero-billing limits remain airtight.
 */
export async function meterHotGdriveRangeChunk(
  env: Pick<AppBindings, 'DB'>,
  estimatedBytes = 0,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const nowMs = Date.now();
  const day = currentUsageDay();
  const month = currentUsageMonth();
  const safeBytes =
    Number.isFinite(estimatedBytes) && estimatedBytes > 0
      ? Math.min(Math.trunc(estimatedBytes), DAILY_COST_LIMITS.gdriveEgressBytes)
      : 0;

  const monthApiKey = `api-requests:${month}`;
  const dayApiKey = `api-requests:day:${day}`;
  const streamKey = `gdrive-streams:day:${day}`;
  const bytesKey = `gdrive-egress-bytes:day:${day}`;
  const monthBytesKey = `gdrive-egress-bytes:month:${month}`;

  const runCombinedBatch = async (): Promise<void> => {
    const stmts: D1PreparedStatement[] = [
      incrementUsageReturningStatement(env.DB, monthApiKey, 1),
      quotaGuard(env.DB, monthApiKey, COST_LIMITS.apiRequests),
      incrementUsageReturningStatement(env.DB, dayApiKey, 1),
      quotaGuard(env.DB, dayApiKey, DAILY_COST_LIMITS.apiRequests),
      incrementUsageReturningStatement(env.DB, streamKey, 1),
      quotaGuard(env.DB, streamKey, DAILY_COST_LIMITS.gdriveStreams),
    ];
    if (safeBytes > 0) {
      stmts.push(
        incrementUsageReturningStatement(env.DB, bytesKey, safeBytes),
        quotaGuard(env.DB, bytesKey, DAILY_COST_LIMITS.gdriveEgressBytes),
        incrementUsageReturningStatement(env.DB, monthBytesKey, safeBytes),
        quotaGuard(env.DB, monthBytesKey, COST_LIMITS.gdriveMonthlyEgressBytes),
      );
    }
    const results = await env.DB.batch(stmts);
    const readVal = (idx: number): number =>
      Number(((results[idx]?.results?.[0] as { value?: number } | undefined)?.value ?? 0));
    hotQuotaSnapshot = {
      day,
      month,
      syncedAtMs: Date.now(),
      monthApi: readVal(0),
      dayApi: readVal(2),
      dayStreams: readVal(4),
      dayEgress: safeBytes > 0 ? readVal(6) : (hotQuotaSnapshot?.day === day ? hotQuotaSnapshot.dayEgress : 0),
      monthEgress:
        safeBytes > 0 ? readVal(8) : (hotQuotaSnapshot?.month === month ? hotQuotaSnapshot.monthEgress : 0),
    };
  };

  const canDefer =
    Boolean(waitUntil) &&
    hotQuotaSnapshot !== null &&
    hotQuotaSnapshot.day === day &&
    hotQuotaSnapshot.month === month &&
    nowMs - hotQuotaSnapshot.syncedAtMs < HOT_QUOTA_SYNC_TTL_MS &&
    hotQuotaSnapshot.monthApi + 1 < COST_LIMITS.apiRequests * HOT_QUOTA_SYNC_THRESHOLD_RATIO &&
    hotQuotaSnapshot.dayApi + 1 < DAILY_COST_LIMITS.apiRequests * HOT_QUOTA_SYNC_THRESHOLD_RATIO &&
    hotQuotaSnapshot.dayStreams + 1 < DAILY_COST_LIMITS.gdriveStreams * HOT_QUOTA_SYNC_THRESHOLD_RATIO &&
    hotQuotaSnapshot.dayEgress + safeBytes <
      DAILY_COST_LIMITS.gdriveEgressBytes * HOT_QUOTA_SYNC_THRESHOLD_RATIO &&
    hotQuotaSnapshot.monthEgress + safeBytes <
      COST_LIMITS.gdriveMonthlyEgressBytes * HOT_QUOTA_SYNC_THRESHOLD_RATIO;

  if (canDefer && waitUntil && hotQuotaSnapshot) {
    hotQuotaSnapshot.monthApi += 1;
    hotQuotaSnapshot.dayApi += 1;
    hotQuotaSnapshot.dayStreams += 1;
    hotQuotaSnapshot.dayEgress += safeBytes;
    hotQuotaSnapshot.monthEgress += safeBytes;
    waitUntil(
      runCombinedBatch().catch(() => {
        // Invalidate snapshot immediately on any quota conflict or D1 error so next chunk blocks synchronously
        hotQuotaSnapshot = null;
      }),
    );
    return;
  }

  try {
    await runCombinedBatch();
  } catch (error) {
    hotQuotaSnapshot = null;
    if (isBatchGuardConflict(error)) {
      throw new ApiError('云盘免费流量/分片配额已达安全上限（防超额熔断），请次日或下月自动恢复', 429);
    }
    throw error;
  }
}

export function withCostLimits<T extends Pick<AppBindings, 'DB' | 'MEDIA'>>(env: T): T {
  const bucket = env.MEDIA;
  const wrapped = new Proxy(bucket, {
    get(target, property) {
      if (typeof property === 'symbol') return Reflect.get(target, property, target);
      const method = Reflect.get(target, property, target);
      if (typeof method !== 'function') return method;

      if (property === 'put') {
        return async (...args: unknown[]) => {
          const bytes = boundedSize(args[1]);
          if (bytes > MAX_PUT_BYTES) {
            throw new ApiError('单个对象大小超过 16 MiB 云端上传限制', 413);
          }
          await reserveUsage(env, `r2-class-a:${currentUsageMonth()}`, 1, COST_LIMITS.classA);
          await reserveUsage(env, 'r2-upload-bytes:lifetime', bytes, COST_LIMITS.uploadBytes);
          return Reflect.apply(method, target, args);
        };
      }

      if (property === 'list' || property === 'delete') {
        return async (...args: unknown[]) => {
          const count = property === 'delete' && Array.isArray(args[0]) ? Math.max(1, args[0].length) : 1;
          await reserveUsage(env, `r2-class-a:${currentUsageMonth()}`, count, COST_LIMITS.classA);
          return Reflect.apply(method, target, args);
        };
      }

      if (property === 'get' || property === 'head') {
        return async (...args: unknown[]) => {
          await reserveUsage(env, `r2-class-b:${currentUsageMonth()}`, 1, COST_LIMITS.classB);
          return Reflect.apply(method, target, args);
        };
      }

      return () => {
        throw new ApiError('此存储操作未启用额度保护', 403);
      };
    },
  });

  return { ...env, MEDIA: wrapped };
}
