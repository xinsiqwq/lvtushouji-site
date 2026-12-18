import { Hono, type Context } from 'hono';
import { ACHIEVEMENT_CATALOG, isAchievementId } from '../../shared/achievements';
import { ApiError } from '../../shared/errors';
import { isAvatarPreset } from '../../shared/sandstorm-ranks';
import type {
  FriendRecord,
  NotificationItem,
  NotificationKind,
  RelationshipStatus,
  UserAchievementItem,
} from '../../shared/v70-contracts';
import { id } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  normalizePair,
  unlockUserAchievement,
} from '../lib/authz';
import { enforceMemberApiQuota } from '../middleware/cost-limits';
import { countRateLimit, readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const socialRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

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

async function upsertRefreshingNotification(
  db: D1Database,
  params: {
    userId: string;
    kind: NotificationKind;
    dedupeKey: string;
    actorUserId?: string;
    actorName?: string;
    targetKind?: string;
    targetId?: string;
    title: string;
    body?: string;
  },
): Promise<void> {
  const notifId = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO user_notifications
         (id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id,
          title, body, read_at, muted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)
       ON CONFLICT(user_id, dedupe_key) DO UPDATE SET
         actor_user_id = excluded.actor_user_id,
         actor_name = excluded.actor_name,
         target_kind = excluded.target_kind,
         target_id = excluded.target_id,
         title = excluded.title,
         body = excluded.body,
         read_at = NULL,
         created_at = excluded.created_at`,
    )
    .bind(
      notifId,
      params.userId,
      params.kind,
      params.dedupeKey.slice(0, 160),
      (params.actorUserId ?? '').slice(0, 100),
      (params.actorName ?? '').slice(0, 80),
      (params.targetKind ?? '').slice(0, 60),
      (params.targetId ?? '').slice(0, 120),
      params.title.slice(0, 160),
      (params.body ?? '').slice(0, 500),
      createdAt,
    )
    .run();
}

type RelationshipJoinedRow = {
  user_a: string;
  user_b: string;
  requester_id: string;
  status: RelationshipStatus;
  blocked_by: string;
  created_at: string;
  updated_at: string;
  peer_id: string;
  peer_username: string;
  peer_display_name: string;
  peer_avatar_preset: string;
};

type RelationshipRow = {
  user_a: string;
  user_b: string;
  requester_id: string;
  status: RelationshipStatus;
  blocked_by: string;
  created_at: string;
  updated_at: string;
};

type TargetUserRow = {
  id: string;
  username: string;
  display_name: string;
  avatar_preset: string;
  status: string;
};

type NotificationRow = {
  id: string;
  kind: NotificationKind;
  dedupe_key: string;
  actor_user_id: string;
  actor_name: string;
  target_kind: string;
  target_id: string;
  title: string;
  body: string;
  read_at: string | null;
  muted: number;
  created_at: string;
};

type UserAchievementRow = {
  achievement_id: string;
  source_event_id: string;
  unlocked_at: string;
};

function mapFriendRecord(
  currentUserId: string,
  row: {
    requester_id: string;
    status: RelationshipStatus;
    blocked_by: string;
    created_at: string;
    updated_at: string;
  },
  peer: {
    id: string;
    username: string;
    display_name: string;
    avatar_preset: string;
  },
): FriendRecord {
  return {
    peerUserId: peer.id,
    username: peer.username,
    displayName: peer.display_name,
    avatarPreset: isAvatarPreset(peer.avatar_preset) ? peer.avatar_preset : 'orbit',
    status: row.status,
    direction: row.requester_id === currentUserId ? 'outgoing' : 'incoming',
    blockedBySelf: row.status === 'blocked' && row.blocked_by === currentUserId,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapNotificationRow(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    kind: row.kind,
    dedupeKey: row.dedupe_key,
    actorUserId: row.actor_user_id || '',
    actorName: row.actor_name || '',
    targetKind: row.target_kind || '',
    targetId: row.target_id || '',
    title: row.title,
    body: row.body || '',
    readAt: row.read_at ?? null,
    muted: Number(row.muted) === 1,
    createdAt: row.created_at,
  };
}

async function enforceSocialRateLimit(
  env: Pick<AppBindings, 'DB'>,
  bucket: string,
  userId: string,
  address: string,
  userMax = 30,
  ipMax = 60,
): Promise<void> {
  const limited = await Promise.all([
    countRateLimit(env, `social:${bucket}:u:${userId}`, 15 * 60_000, userMax),
    countRateLimit(env, `social:${bucket}:ip:${address}`, 15 * 60_000, ipMax),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('社交操作过于频繁，请稍后再试', 429);
  }
}

// ---------- Friends ----------

socialRoutes.get('/api/social/friends', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const rows = await costEnv.DB.prepare(
    `SELECT r.user_a, r.user_b, r.requester_id, r.status, r.blocked_by, r.created_at, r.updated_at,
            u.id AS peer_id, u.username AS peer_username,
            u.display_name AS peer_display_name, u.avatar_preset AS peer_avatar_preset
     FROM user_relationships r
     JOIN users u ON u.id = CASE WHEN r.user_a = ? THEN r.user_b ELSE r.user_a END
     WHERE (r.user_a = ? OR r.user_b = ?)
       AND u.status = 'active'
       AND r.status != 'declined'
       AND NOT (r.status = 'blocked' AND r.blocked_by != ?)
     ORDER BY r.updated_at DESC`,
  )
    .bind(user.id, user.id, user.id, user.id)
    .all<RelationshipJoinedRow>();

  const friends: FriendRecord[] = rows.results.map((r) =>
    mapFriendRecord(user.id, r, {
      id: r.peer_id,
      username: r.peer_username,
      display_name: r.peer_display_name,
      avatar_preset: r.peer_avatar_preset,
    }),
  );

  return c.json({ friends });
});

socialRoutes.post('/api/social/friends/request', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'friend_req', user.id, ctx.address, 25, 50);
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const body = await readBoundedJson(c.req.raw);
  const rawUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
  const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
  if (!rawUserId && !rawUsername) {
    throw new ApiError('请提供目标用户名或用户标识', 400);
  }

  let target: TargetUserRow | null = null;
  if (rawUserId) {
    const validTargetId = id(rawUserId);
    target = await costEnv.DB.prepare(
      'SELECT id, username, display_name, avatar_preset, status FROM users WHERE id = ? LIMIT 1',
    )
      .bind(validTargetId)
      .first<TargetUserRow>();
  } else {
    if (!/^[A-Za-z0-9_-]{3,24}$/.test(rawUsername)) {
      throw new ApiError('用户名格式无效', 400);
    }
    target = await costEnv.DB.prepare(
      'SELECT id, username, display_name, avatar_preset, status FROM users WHERE username_lower = ? LIMIT 1',
    )
      .bind(rawUsername.toLowerCase())
      .first<TargetUserRow>();
  }

  if (!target || target.status !== 'active') {
    throw new ApiError('目标用户不存在', 404);
  }
  if (target.id === user.id) {
    throw new ApiError('不能添加自己为好友', 400);
  }

  const [userA, userB] = normalizePair(user.id, target.id);
  const existing = await costEnv.DB.prepare(
    'SELECT * FROM user_relationships WHERE user_a = ? AND user_b = ? LIMIT 1',
  )
    .bind(userA, userB)
    .first<RelationshipRow>();

  const nowIso = new Date().toISOString();

  if (existing) {
    if (existing.status === 'blocked') {
      throw new ApiError(
        existing.blocked_by === user.id
          ? '你已屏蔽该用户，请先解除屏蔽'
          : '无法向该用户发送好友申请',
        403,
      );
    }
    if (existing.status === 'accepted' || existing.status === 'pending') {
      return c.json({
        relationship: mapFriendRecord(user.id, existing, target),
        status: existing.status,
        idempotent: true,
      });
    }
    // Previously declined -> allow sending a fresh pending request
    await costEnv.DB.prepare(
      `UPDATE user_relationships
       SET requester_id = ?, status = 'pending', blocked_by = '', updated_at = ?
       WHERE user_a = ? AND user_b = ? AND status = 'declined'`,
    )
      .bind(user.id, nowIso, userA, userB)
      .run();

    // P2-9: Reset read_at = NULL & created_at on re-sent friend request
    await upsertRefreshingNotification(costEnv.DB, {
      userId: target.id,
      kind: 'friend_request',
      dedupeKey: `friend_request:${user.id}:${target.id}`,
      actorUserId: user.id,
      actorName: user.displayName,
      targetKind: 'friend',
      targetId: user.id,
      title: `${user.displayName} 请求添加你为好友`,
      body: `来自 @${user.username} 的好友邀请`,
    });

    const updated: RelationshipRow = {
      user_a: userA,
      user_b: userB,
      requester_id: user.id,
      status: 'pending',
      blocked_by: '',
      created_at: existing.created_at,
      updated_at: nowIso,
    };
    return c.json(
      {
        relationship: mapFriendRecord(user.id, updated, target),
        status: 'pending' as const,
        idempotent: false,
      },
      201,
    );
  }

  const inserted = await costEnv.DB.prepare(
    `INSERT OR IGNORE INTO user_relationships
       (user_a, user_b, requester_id, status, blocked_by, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', '', ?, ?)`,
  )
    .bind(userA, userB, user.id, nowIso, nowIso)
    .run();

  if (Number(inserted.meta.changes ?? 0) === 0) {
    const raced = await costEnv.DB.prepare(
      'SELECT * FROM user_relationships WHERE user_a = ? AND user_b = ? LIMIT 1',
    )
      .bind(userA, userB)
      .first<RelationshipRow>();
    if (!raced) {
      throw new ApiError('好友关系状态变更，请重试', 409);
    }
    if (raced.status === 'blocked') {
      throw new ApiError('无法向该用户发送好友申请', 403);
    }
    return c.json({
      relationship: mapFriendRecord(user.id, raced, target),
      status: raced.status,
      idempotent: true,
    });
  }

  await upsertRefreshingNotification(costEnv.DB, {
    userId: target.id,
    kind: 'friend_request',
    dedupeKey: `friend_request:${user.id}:${target.id}`,
    actorUserId: user.id,
    actorName: user.displayName,
    targetKind: 'friend',
    targetId: user.id,
    title: `${user.displayName} 请求添加你为好友`,
    body: `来自 @${user.username} 的好友邀请`,
  });

  const created: RelationshipRow = {
    user_a: userA,
    user_b: userB,
    requester_id: user.id,
    status: 'pending',
    blocked_by: '',
    created_at: nowIso,
    updated_at: nowIso,
  };
  return c.json(
    {
      relationship: mapFriendRecord(user.id, created, target),
      status: 'pending' as const,
      idempotent: false,
    },
    201,
  );
});

socialRoutes.post('/api/social/friends/:peerUserId/respond', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'friend_resp', user.id, ctx.address, 30, 60);
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const peerUserId = id(c.req.param('peerUserId'));
  const body = await readBoundedJson(c.req.raw);
  if (body.action !== 'accept' && body.action !== 'decline') {
    throw new ApiError('无效的操作，请传入 accept 或 decline', 400);
  }
  const action = body.action;

  const [userA, userB] = normalizePair(user.id, peerUserId);
  const [existing, peer] = await Promise.all([
    costEnv.DB.prepare(
      'SELECT * FROM user_relationships WHERE user_a = ? AND user_b = ? LIMIT 1',
    )
      .bind(userA, userB)
      .first<RelationshipRow>(),
    costEnv.DB.prepare(
      'SELECT id, username, display_name, avatar_preset, status FROM users WHERE id = ? LIMIT 1',
    )
      .bind(peerUserId)
      .first<TargetUserRow>(),
  ]);

  if (!existing || !peer || peer.status !== 'active') {
    throw new ApiError('好友申请不存在', 404);
  }
  if (existing.status === 'blocked') {
    throw new ApiError('无法处理该好友申请', 403);
  }
  if (existing.status === 'accepted' && action === 'accept') {
    return c.json({
      ok: true,
      status: 'accepted' as const,
      relationship: mapFriendRecord(user.id, existing, peer),
    });
  }
  if (existing.status !== 'pending') {
    throw new ApiError('该好友申请已处理', 409);
  }
  if (existing.requester_id === user.id) {
    throw new ApiError('不能审批自己发出的好友申请', 403);
  }

  const nextStatus: 'accepted' | 'declined' = action === 'accept' ? 'accepted' : 'declined';
  const nowIso = new Date().toISOString();

  const updateRes = await costEnv.DB.prepare(
    `UPDATE user_relationships
     SET status = ?, updated_at = ?
     WHERE user_a = ? AND user_b = ? AND status = 'pending'`,
  )
    .bind(nextStatus, nowIso, userA, userB)
    .run();

  if (Number(updateRes.meta.changes ?? 0) === 0) {
    throw new ApiError('好友申请状态已变更，请刷新后重试', 409);
  }

  if (nextStatus === 'accepted') {
    const sourceEventId = `friend:${userA}:${userB}`;
    await Promise.all([
      unlockUserAchievement(costEnv.DB, user.id, 'first_friend_connected', sourceEventId, {
        notify: true,
      }),
      unlockUserAchievement(costEnv.DB, peer.id, 'first_friend_connected', sourceEventId, {
        notify: true,
      }),
      upsertRefreshingNotification(costEnv.DB, {
        userId: peer.id,
        kind: 'friend_request',
        dedupeKey: `friend_accepted:${userA}:${userB}`,
        actorUserId: user.id,
        actorName: user.displayName,
        targetKind: 'friend',
        targetId: user.id,
        title: `${user.displayName} 已通过你的好友申请`,
        body: `你们现在已成为站内好友`,
      }),
    ]);
  }

  const updatedRow: RelationshipRow = {
    ...existing,
    status: nextStatus,
    updated_at: nowIso,
  };
  return c.json({
    ok: true,
    status: nextStatus,
    relationship: mapFriendRecord(user.id, updatedRow, peer),
  });
});

socialRoutes.delete('/api/social/friends/:peerUserId', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'friend_del', user.id, ctx.address, 30, 60);
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const peerUserId = id(c.req.param('peerUserId'));
  const [userA, userB] = normalizePair(user.id, peerUserId);

  const res = await costEnv.DB.prepare(
    `DELETE FROM user_relationships
     WHERE user_a = ? AND user_b = ?
       AND (status != 'blocked' OR blocked_by = ?)`,
  )
    .bind(userA, userB, user.id)
    .run();

  return c.json({ ok: true, removed: Number(res.meta.changes ?? 0) > 0 });
});

socialRoutes.post('/api/social/friends/:peerUserId/block', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'friend_block', user.id, ctx.address, 25, 50);
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const peerUserId = id(c.req.param('peerUserId'));
  const [userA, userB] = normalizePair(user.id, peerUserId);

  const peer = await costEnv.DB.prepare('SELECT id FROM users WHERE id = ? LIMIT 1')
    .bind(peerUserId)
    .first<{ id: string }>();
  if (!peer) {
    throw new ApiError('目标用户不存在', 404);
  }

  const existing = await costEnv.DB.prepare(
    'SELECT status, blocked_by FROM user_relationships WHERE user_a = ? AND user_b = ? LIMIT 1',
  )
    .bind(userA, userB)
    .first<{ status: RelationshipStatus; blocked_by: string }>();

  // Never let a blocked user overwrite peer's block ownership so they cannot later unblock themselves
  if (existing && existing.status === 'blocked' && existing.blocked_by !== user.id) {
    await writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'social',
        message: 'Preserved existing peer block ownership on reverse block request',
        path: c.req.path,
        method: c.req.method,
        status: 200,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { actorUserId: user.id, peerUserId },
      },
      getWaitUntilSafe(c),
    );
    return c.json({ ok: true, status: 'blocked' as const, peerUserId });
  }

  // P2-9: Atomic conditional upsert guard prevents concurrent mutual blocks from overwriting blocked_by
  const nowIso = new Date().toISOString();
  const blockRes = await costEnv.DB.prepare(
    `INSERT INTO user_relationships
       (user_a, user_b, requester_id, status, blocked_by, created_at, updated_at)
     VALUES (?, ?, ?, 'blocked', ?, ?, ?)
     ON CONFLICT(user_a, user_b) DO UPDATE SET
       requester_id = excluded.requester_id,
       status = 'blocked',
       blocked_by = excluded.blocked_by,
       updated_at = excluded.updated_at
     WHERE user_relationships.status != 'blocked'
        OR user_relationships.blocked_by = excluded.blocked_by`,
  )
    .bind(userA, userB, user.id, user.id, nowIso, nowIso)
    .run();

  if (Number(blockRes.meta.changes ?? 0) === 0) {
    await writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'social',
        message: 'Atomic block upsert prevented concurrent overwrite of peer blocked_by',
        path: c.req.path,
        method: c.req.method,
        status: 200,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { actorUserId: user.id, peerUserId },
      },
      getWaitUntilSafe(c),
    );
  }

  return c.json({ ok: true, status: 'blocked' as const, peerUserId });
});

socialRoutes.delete('/api/social/friends/:peerUserId/block', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'friend_unblock', user.id, ctx.address, 25, 50);
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const peerUserId = id(c.req.param('peerUserId'));
  const [userA, userB] = normalizePair(user.id, peerUserId);

  const res = await costEnv.DB.prepare(
    `DELETE FROM user_relationships
     WHERE user_a = ? AND user_b = ? AND status = 'blocked' AND blocked_by = ?`,
  )
    .bind(userA, userB, user.id)
    .run();

  return c.json({ ok: true, unblocked: Number(res.meta.changes ?? 0) > 0 });
});

// ---------- Notifications ----------

socialRoutes.get('/api/social/notifications', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const rawLimit = Number(c.req.query('limit') ?? 50);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.trunc(rawLimit))) : 50;
  const unreadOnly = c.req.query('unreadOnly') === '1';

  const listQuery = unreadOnly
    ? `SELECT id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id,
              title, body, read_at, muted, created_at
       FROM user_notifications
       WHERE user_id = ? AND read_at IS NULL
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    : `SELECT id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id,
              title, body, read_at, muted, created_at
       FROM user_notifications
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`;

  const [listRes, countRes] = await costEnv.DB.batch([
    costEnv.DB.prepare(listQuery).bind(user.id, limit),
    costEnv.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM user_notifications WHERE user_id = ? AND read_at IS NULL AND muted = 0',
    ).bind(user.id),
  ]);

  const items: NotificationItem[] = ((listRes?.results ?? []) as NotificationRow[]).map(
    mapNotificationRow,
  );
  const unreadCount = Number(
    ((countRes?.results ?? [])[0] as { cnt?: number } | undefined)?.cnt ?? 0,
  );

  return c.json({ items, unreadCount });
});

socialRoutes.post('/api/social/notifications/read-all', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'notif_read_all', user.id, ctx.address, 40, 80);

  const nowIso = new Date().toISOString();
  const res = await costEnv.DB.prepare(
    'UPDATE user_notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL',
  )
    .bind(nowIso, user.id)
    .run();

  return c.json({ ok: true, updated: Number(res.meta.changes ?? 0) });
});

socialRoutes.post('/api/social/notifications/:id/read', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'notif_read', user.id, ctx.address, 60, 120);

  const notifId = id(c.req.param('id'));
  const nowIso = new Date().toISOString();

  const existing = await costEnv.DB.prepare(
    'SELECT id, read_at FROM user_notifications WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(notifId, user.id)
    .first<{ id: string; read_at: string | null }>();
  if (!existing) {
    throw new ApiError('通知不存在', 404);
  }

  const readAt = existing.read_at ?? nowIso;
  if (!existing.read_at) {
    await costEnv.DB.prepare(
      'UPDATE user_notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?',
    )
      .bind(nowIso, notifId, user.id)
      .run();
  }

  return c.json({ ok: true, id: notifId, readAt });
});

socialRoutes.post('/api/social/notifications/:id/mute', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'notif_mute', user.id, ctx.address, 60, 120);

  const notifId = id(c.req.param('id'));
  let nextMuted = true;
  const contentType = c.req.header('content-type') || '';
  if (contentType.toLowerCase().startsWith('application/json')) {
    const body = await readBoundedJson(c.req.raw);
    if (body.muted !== undefined) {
      if (typeof body.muted !== 'boolean') {
        throw new ApiError('muted 参数必须是布尔值', 400);
      }
      nextMuted = body.muted;
    }
  }

  const res = await costEnv.DB.prepare(
    'UPDATE user_notifications SET muted = ? WHERE id = ? AND user_id = ?',
  )
    .bind(nextMuted ? 1 : 0, notifId, user.id)
    .run();

  if (Number(res.meta.changes ?? 0) === 0) {
    throw new ApiError('通知不存在', 404);
  }

  return c.json({ ok: true, id: notifId, muted: nextMuted });
});

socialRoutes.delete('/api/social/notifications', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceSocialRateLimit(costEnv, 'notif_clear', user.id, ctx.address, 20, 40);

  const rawScope = (c.req.query('scope') || 'read').trim().toLowerCase();
  if (rawScope !== 'read' && rawScope !== 'all') {
    throw new ApiError('清理范围仅支持 read 或 all', 400);
  }

  const res =
    rawScope === 'all'
      ? await costEnv.DB.prepare('DELETE FROM user_notifications WHERE user_id = ?')
          .bind(user.id)
          .run()
      : await costEnv.DB.prepare(
          'DELETE FROM user_notifications WHERE user_id = ? AND read_at IS NOT NULL',
        )
          .bind(user.id)
          .run();

  return c.json({
    ok: true,
    scope: rawScope,
    deleted: Number(res.meta.changes ?? 0),
  });
});

// ---------- Achievements ----------

socialRoutes.get('/api/social/achievements', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const rows = await costEnv.DB.prepare(
    `SELECT achievement_id, source_event_id, unlocked_at
     FROM user_achievements
     WHERE user_id = ?
     ORDER BY unlocked_at DESC`,
  )
    .bind(user.id)
    .all<UserAchievementRow>();

  const unlocked: UserAchievementItem[] = [];
  for (const row of rows.results) {
    if (!isAchievementId(row.achievement_id)) continue;
    unlocked.push({
      achievementId: row.achievement_id,
      sourceEventId: row.source_event_id || '',
      unlockedAt: row.unlocked_at,
    });
  }

  return c.json({
    catalog: ACHIEVEMENT_CATALOG,
    unlocked,
  });
});
