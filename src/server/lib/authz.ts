import { getAchievementDef, isAchievementId } from '../../shared/achievements';
import { ApiError } from '../../shared/errors';
import type { Journey } from '../../shared/types';
import type {
  AchievementId,
  NotificationKind,
  ResourceKind,
  ResourceMemberRole,
  UniverseVisibility,
} from '../../shared/v70-contracts';
import { timingSafeEqualText } from '../middleware/security';
import type { CloudContext } from '../types';

export type AuthzContext = Pick<CloudContext, 'isAdmin' | 'authenticated' | 'user'>;

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{12,48}$/;
const VALID_NOTIFICATION_KINDS = new Set<NotificationKind>([
  'selection_submitted',
  'journey_invite',
  'friend_request',
  'inbox_submission',
  'planet_note',
  'game_invite',
  'achievement',
  'vault_upload',
  'vault_share_redeemed',
]);

function cleanText(value: string, maxLen: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

/**
 * Returns true if the caller holds site-level admin/owner authority
 * (either via an active admin user account or the legacy site owner session).
 */
export function isSiteAdmin(ctx: AuthzContext): boolean {
  if (ctx.user?.status === 'banned') return false;
  if (ctx.isAdmin) return true;
  return Boolean(ctx.authenticated && (!ctx.user || ctx.user.role === 'admin'));
}

/**
 * Ownership check for journeys, media, and other user-scoped resources.
 * CRITICAL INVARIANT: Legacy rows with `ownerId === ''` belong STRICTLY to the
 * site owner/admin and are NEVER owned by regular registered users.
 */
export function isOwnerOrAdmin(ctx: AuthzContext, ownerId: string): boolean {
  if (isSiteAdmin(ctx)) return true;
  if (!ownerId || ownerId === '') return false;
  if (!ctx.user || ctx.user.status === 'banned') return false;
  return ctx.user.id === ownerId;
}

/**
 * Produces canonical ordered pair `[userA, userB]` with `userA < userB`
 * matching the `user_relationships` table CHECK constraint.
 */
export function normalizePair(a: string, b: string): [string, string] {
  const left = typeof a === 'string' ? a.trim() : '';
  const right = typeof b === 'string' ? b.trim() : '';
  if (!left || !right) {
    throw new ApiError('用户标识不能为空', 400);
  }
  if (left === right) {
    throw new ApiError('不能对自己执行好友或屏蔽操作', 400);
  }
  return left < right ? [left, right] : [right, left];
}

export async function areUsersFriends(
  db: D1Database,
  userA: string,
  userB: string,
): Promise<boolean> {
  if (!userA || !userB || userA === userB) return false;
  const [left, right] = userA < userB ? [userA, userB] : [userB, userA];
  const row = await db
    .prepare('SELECT status FROM user_relationships WHERE user_a = ? AND user_b = ? LIMIT 1')
    .bind(left, right)
    .first<{ status: string }>();
  return row?.status === 'accepted';
}

export async function isBlockedBetween(
  db: D1Database,
  userA: string,
  userB: string,
): Promise<boolean> {
  if (!userA || !userB || userA === userB) return false;
  const [left, right] = userA < userB ? [userA, userB] : [userB, userA];
  const row = await db
    .prepare('SELECT status FROM user_relationships WHERE user_a = ? AND user_b = ? LIMIT 1')
    .bind(left, right)
    .first<{ status: string }>();
  return row?.status === 'blocked';
}

export async function getResourceMemberRole(
  db: D1Database,
  kind: ResourceKind,
  resourceId: string,
  userId: string,
): Promise<ResourceMemberRole | null> {
  if (!resourceId || !userId) return null;
  const nowIso = new Date().toISOString();
  const row = await db
    .prepare(
      `SELECT role
       FROM resource_members
       WHERE resource_kind = ?
         AND resource_id = ?
         AND user_id = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
       LIMIT 1`,
    )
    .bind(kind, resourceId, userId, nowIso)
    .first<{ role: string }>();
  if (row?.role === 'collaborator' || row?.role === 'viewer') {
    return row.role;
  }
  return null;
}

/**
 * Checks whether the caller may read a journey:
 * 1. Owner or site admin (`ownerId === ''` is admin-only)
 * 2. Public journey (`visibility === 'public'`)
 * 3. Active non-revoked, non-expired `resource_members` entry (`collaborator` or `viewer`)
 * 4. Valid constant-time share token match (`shareParam`)
 * NOTE: Friendships NEVER implicitly grant read access to private journeys.
 */
export async function canReadJourney(
  db: D1Database,
  ctx: AuthzContext,
  journey: Pick<Journey, 'id' | 'visibility' | 'shareToken'>,
  ownerId: string,
  shareParam?: string,
): Promise<boolean> {
  if (isOwnerOrAdmin(ctx, ownerId)) return true;
  if (journey.visibility === 'public') return true;

  if (ctx.user && ctx.user.status === 'active') {
    const memberRole = await getResourceMemberRole(db, 'journey', journey.id, ctx.user.id);
    if (memberRole !== null) {
      return true;
    }
  }

  if (
    typeof shareParam === 'string' &&
    SHARE_TOKEN_RE.test(shareParam) &&
    typeof journey.shareToken === 'string' &&
    SHARE_TOKEN_RE.test(journey.shareToken)
  ) {
    return timingSafeEqualText(journey.shareToken, shareParam);
  }

  return false;
}

/**
 * Checks whether the caller may edit a journey's draft/stops/notes:
 * Strictly owner/admin OR an active `collaborator` in `resource_members`.
 * Viewers and friends NEVER receive edit access.
 */
export async function canEditJourney(
  db: D1Database,
  ctx: AuthzContext,
  ownerId: string,
  journeyId: string,
): Promise<boolean> {
  if (isOwnerOrAdmin(ctx, ownerId)) return true;
  if (!ctx.user || ctx.user.status !== 'active' || !journeyId) return false;
  const role = await getResourceMemberRole(db, 'journey', journeyId, ctx.user.id);
  return role === 'collaborator';
}

/**
 * Publishing, changing visibility/share links, managing collaborators, or deleting
 * a journey is strictly restricted to the journey owner or site admin (NEVER collaborators).
 */
export function canPublishOrDeleteJourney(ctx: AuthzContext, ownerId: string): boolean {
  return isOwnerOrAdmin(ctx, ownerId);
}

/**
 * Deleting a media item is strictly restricted to its owner or site admin.
 * Legacy media (`mediaOwnerId === ''`) can only be deleted by the site owner/admin.
 */
export function canDeleteMedia(ctx: AuthzContext, mediaOwnerId: string): boolean {
  return isOwnerOrAdmin(ctx, mediaOwnerId);
}

/**
 * Visibility gate for planets, exhibits, yearbooks, and exhibitions (`private` / `friends` / `public`).
 */
export async function canViewByVisibility(
  db: D1Database,
  ctx: AuthzContext,
  ownerId: string,
  visibility: UniverseVisibility,
): Promise<boolean> {
  if (isOwnerOrAdmin(ctx, ownerId)) return true;
  if (visibility === 'private') return false;
  if (ctx.user && ownerId && (await isBlockedBetween(db, ctx.user.id, ownerId))) {
    return false;
  }
  if (visibility === 'public') return true;
  if (visibility === 'friends') {
    if (!ctx.user || ctx.user.status !== 'active' || !ownerId) return false;
    return areUsersFriends(db, ctx.user.id, ownerId);
  }
  return false;
}

export function userAuthzVersionKey(userId: string): string {
  return `__authz_revoked_user__:${userId}`;
}

export async function getUserAuthzVersion(db: D1Database, userId: string): Promise<string> {
  if (!userId) return '';
  const row = await db
    .prepare('SELECT data FROM admin_settings WHERE key = ?')
    .bind(userAuthzVersionKey(userId))
    .first<{ data: string }>();
  return row?.data ?? '';
}

export function createVersionStamp(): string {
  return `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function bumpLibraryVersion(db: D1Database): Promise<string> {
  const version = createVersionStamp();
  await db
    .prepare(
      "INSERT INTO admin_settings (key, data) VALUES ('__library_version__', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
    )
    .bind(version)
    .run();
  return version;
}

/**
 * Atomically revokes a member's access to a shared resource, bumps `__library_version__`
 * to invalidate library/ETag caches immediately, and records a per-user authz invalidation stamp.
 */
export async function revokeResourceMember(
  db: D1Database,
  kind: ResourceKind,
  resourceId: string,
  userId: string,
): Promise<{ revoked: boolean; libraryVersion: string; authzVersion: string }> {
  if (!resourceId || !userId) {
    throw new ApiError('无效的资源或用户标识', 400);
  }
  const nowIso = new Date().toISOString();
  const stamp = createVersionStamp();

  const results = await db.batch([
    db
      .prepare(
        `UPDATE resource_members
         SET revoked_at = COALESCE(revoked_at, ?)
         WHERE resource_kind = ? AND resource_id = ? AND user_id = ? AND revoked_at IS NULL`,
      )
      .bind(nowIso, kind, resourceId, userId),
    db
      .prepare(
        "INSERT INTO admin_settings (key, data) VALUES ('__library_version__', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
      )
      .bind(stamp),
    db
      .prepare(
        'INSERT INTO admin_settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data',
      )
      .bind(userAuthzVersionKey(userId), stamp),
  ]);

  const changes = Number(results[0]?.meta?.changes ?? 0);
  return {
    revoked: changes > 0,
    libraryVersion: stamp,
    authzVersion: stamp,
  };
}

export interface EmitUserNotificationParams {
  userId: string;
  kind: NotificationKind;
  dedupeKey: string;
  actorUserId?: string;
  actorName?: string;
  targetKind?: string;
  targetId?: string;
  title: string;
  body?: string;
  id?: string;
  createdAt?: string;
}

/**
 * Idempotently emits an in-app notification using `INSERT OR IGNORE` on `(user_id, dedupe_key)`.
 */
export async function emitUserNotification(
  db: D1Database,
  params: EmitUserNotificationParams,
): Promise<{ inserted: boolean; id: string }> {
  const userId = cleanText(params.userId, 100);
  const dedupeKey = cleanText(params.dedupeKey, 200);
  const title = cleanText(params.title, 160);
  if (!userId || !dedupeKey || !title) {
    throw new ApiError('通知缺少必要字段', 400);
  }
  if (!VALID_NOTIFICATION_KINDS.has(params.kind)) {
    throw new ApiError('无效的通知类型', 400);
  }

  const notificationId = params.id?.trim() || crypto.randomUUID();
  const createdAt = params.createdAt || new Date().toISOString();
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO user_notifications
         (id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id, title, body, read_at, muted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
    )
    .bind(
      notificationId,
      userId,
      params.kind,
      dedupeKey,
      cleanText(params.actorUserId ?? '', 100),
      cleanText(params.actorName ?? '', 80),
      cleanText(params.targetKind ?? '', 60),
      cleanText(params.targetId ?? '', 120),
      title,
      cleanText(params.body ?? '', 500),
      createdAt,
    )
    .run();

  return {
    inserted: Number(res.meta.changes ?? 0) > 0,
    id: notificationId,
  };
}

/**
 * Idempotently unlocks a cosmetic site-wide achievement using `INSERT OR IGNORE`
 * on `(user_id, achievement_id)`.
 */
export async function unlockUserAchievement(
  db: D1Database,
  userId: string,
  achievementId: AchievementId,
  sourceEventId = '',
  options?: { notify?: boolean },
): Promise<{ unlocked: boolean; achievementId: AchievementId; unlockedAt: string }> {
  const cleanUserId = cleanText(userId, 100);
  if (!cleanUserId) {
    throw new ApiError('无效的用户标识', 400);
  }
  if (!isAchievementId(achievementId)) {
    throw new ApiError('无效的成就标识', 400);
  }

  const unlockedAt = new Date().toISOString();
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO user_achievements (user_id, achievement_id, source_event_id, unlocked_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(cleanUserId, achievementId, cleanText(sourceEventId, 120), unlockedAt)
    .run();

  const unlocked = Number(res.meta.changes ?? 0) > 0;
  if (unlocked && options?.notify) {
    const def = getAchievementDef(achievementId);
    await emitUserNotification(db, {
      userId: cleanUserId,
      kind: 'achievement',
      dedupeKey: `achievement:${achievementId}`,
      targetKind: 'achievement',
      targetId: achievementId,
      title: `解锁成就：${def.title}`,
      body: def.description,
    });
  }

  return { unlocked, achievementId, unlockedAt };
}
