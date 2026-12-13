import { Hono } from 'hono';
import { isAchievementId } from '../../shared/achievements';
import { ApiError } from '../../shared/errors';
import type {
  PlanetExhibitKind,
  TimeCapsuleLinkedRef,
  TimeCapsuleRecord,
  TimeCapsuleStatus,
} from '../../shared/v70-contracts';
import { id } from '../../shared/validators';
import {
  emitUserNotification,
  isBlockedBetween,
  type AuthzContext,
} from '../lib/authz';
import { enforceMemberApiQuota } from '../middleware/cost-limits';
import { countRateLimit, readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';
import {
  isJourneyCurrentlyVisible,
  isMediaCurrentlyVisible,
  loadJourneyAccessMap,
  loadMediaAccessMap,
  randomUrlToken,
} from './exhibitions';

export const capsulesRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const MAX_LINKED_REFS = 10;
const MAX_FUTURE_MS = 20 * 365 * 86400_000;
const VALID_REF_KINDS = new Set<PlanetExhibitKind>([
  'journey',
  'media',
  'sky_log',
  'arcade_honor',
  'achievement',
]);

type TimeCapsuleJoinedRow = {
  id: string;
  sender_user_id: string;
  recipient_user_id: string;
  planet_user_id: string;
  title: string;
  body_text: string;
  linked_refs_json: string;
  unlock_at: number;
  opened_at: number | null;
  status: TimeCapsuleStatus;
  created_at: string;
  sender_name: string | null;
  recipient_name: string | null;
};

function sanitizeSingleLine(raw: unknown, label: string, minLen: number, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}格式无效`, 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < minLen || len > maxLen) {
    throw new ApiError(
      minLen === 0 ? `${label}不能超过 ${maxLen} 字` : `${label}需为 ${minLen}～${maxLen} 字`,
      400,
    );
  }
  return cleaned;
}

function sanitizeMultiline(raw: unknown, label: string, minLen: number, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}格式无效`, 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  const len = [...cleaned].length;
  if (len < minLen || len > maxLen) {
    throw new ApiError(
      minLen === 0 ? `${label}不能超过 ${maxLen} 字` : `${label}需为 ${minLen}～${maxLen} 字`,
      400,
    );
  }
  return cleaned;
}

function parseLinkedRefsInput(raw: unknown): TimeCapsuleLinkedRef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError('关联记忆引用必须是数组', 400);
  }
  if (raw.length > MAX_LINKED_REFS) {
    throw new ApiError(`单个胶囊最多附带 ${MAX_LINKED_REFS} 个关联记忆`, 400);
  }
  const out: TimeCapsuleLinkedRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError('关联记忆引用格式无效', 400);
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.kind !== 'string' || !VALID_REF_KINDS.has(obj.kind as PlanetExhibitKind)) {
      throw new ApiError('无效的关联记忆类型', 400);
    }
    const targetId = id(obj.targetId);
    const label = sanitizeSingleLine(obj.label ?? targetId, '引用标题', 1, 80);
    out.push({
      kind: obj.kind as PlanetExhibitKind,
      targetId,
      label,
    });
  }
  return out;
}

function parseStoredLinkedRefs(raw: string): TimeCapsuleLinkedRef[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: TimeCapsuleLinkedRef[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      if (
        typeof obj.kind === 'string' &&
        VALID_REF_KINDS.has(obj.kind as PlanetExhibitKind) &&
        typeof obj.targetId === 'string' &&
        obj.targetId
      ) {
        out.push({
          kind: obj.kind as PlanetExhibitKind,
          targetId: obj.targetId,
          label: typeof obj.label === 'string' && obj.label ? obj.label : obj.targetId,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function resolveLinkedRefsPermissions(
  db: D1Database,
  viewerCtx: AuthzContext,
  senderUserId: string,
  recipientUserId: string,
  refs: TimeCapsuleLinkedRef[],
): Promise<TimeCapsuleLinkedRef[]> {
  if (refs.length === 0) return [];

  const journeyIds = refs.filter((r) => r.kind === 'journey').map((r) => r.targetId);
  const mediaIds = refs.filter((r) => r.kind === 'media').map((r) => r.targetId);
  const skyLogIds = refs.filter((r) => r.kind === 'sky_log').map((r) => r.targetId);
  const achievementIds = refs.filter((r) => r.kind === 'achievement').map((r) => r.targetId);

  const [journeyMap, mediaMap] = await Promise.all([
    loadJourneyAccessMap(db, journeyIds),
    loadMediaAccessMap(db, mediaIds),
  ]);

  const skyLogOwners = new Map<string, string>();
  if (skyLogIds.length > 0) {
    const uniqueSky = [...new Set(skyLogIds)];
    const placeholders = uniqueSky.map(() => '?').join(',');
    const rows = await db
      .prepare(`SELECT id, user_id FROM sky_observation_logs WHERE id IN (${placeholders})`)
      .bind(...uniqueSky)
      .all<{ id: string; user_id: string }>();
    for (const r of rows.results) {
      skyLogOwners.set(r.id, r.user_id);
    }
  }

  const unlockedAchievements = new Set<string>();
  if (achievementIds.length > 0) {
    const rows = await db
      .prepare('SELECT achievement_id FROM user_achievements WHERE user_id IN (?, ?)')
      .bind(senderUserId, recipientUserId)
      .all<{ achievement_id: string }>();
    for (const r of rows.results) {
      unlockedAchievements.add(r.achievement_id);
    }
  }

  const resolved: TimeCapsuleLinkedRef[] = [];
  for (const ref of refs) {
    if (ref.kind === 'journey') {
      const entry = journeyMap.get(ref.targetId);
      const visible = await isJourneyCurrentlyVisible(db, entry, {
        viewerCtx,
        allowOwnerBypass: true,
        allowMemberJourneys: true,
      });
      resolved.push({
        ...ref,
        available: visible,
        href: visible ? `/atlas?journey=${ref.targetId}` : null,
      });
      continue;
    }

    if (ref.kind === 'media') {
      const entry = mediaMap.get(ref.targetId);
      const visible = await isMediaCurrentlyVisible(db, entry, senderUserId, {
        viewerCtx,
        allowOwnerBypass: true,
        allowMemberJourneys: true,
      });
      resolved.push({
        ...ref,
        available: visible,
        href: visible ? `/gallery?media=${ref.targetId}` : null,
      });
      continue;
    }

    if (ref.kind === 'sky_log') {
      const owner = skyLogOwners.get(ref.targetId);
      const visible = Boolean(owner && (owner === senderUserId || owner === recipientUserId));
      resolved.push({
        ...ref,
        available: visible,
        href: visible ? '/observatory' : null,
      });
      continue;
    }

    if (ref.kind === 'achievement') {
      const visible = isAchievementId(ref.targetId) && unlockedAchievements.has(ref.targetId);
      resolved.push({
        ...ref,
        available: visible,
        href: visible ? '/account' : null,
      });
      continue;
    }

    // arcade_honor
    resolved.push({
      ...ref,
      available: Boolean(ref.targetId),
      href: ref.targetId ? '/arcade' : null,
    });
  }

  return resolved;
}

async function mapCapsuleRow(
  db: D1Database,
  viewerCtx: AuthzContext,
  row: TimeCapsuleJoinedRow,
  nowMs: number,
  resolveRefs: boolean,
): Promise<TimeCapsuleRecord> {
  const unlockAt = Number(row.unlock_at);
  const viewerUserId = viewerCtx.user?.id ?? '';
  const isParticipant =
    Boolean(viewerUserId) &&
    (viewerUserId === row.sender_user_id || viewerUserId === row.recipient_user_id);

  // STRICT SERVER-CLOCK INVARIANT:
  // bodyText is ALWAYS null while sealed, revoked, before server unlock_at, or unauthorized
  const canRevealBody = isParticipant && row.status === 'opened' && nowMs >= unlockAt;
  const rawRefs = parseStoredLinkedRefs(row.linked_refs_json);
  const linkedRefs =
    canRevealBody && resolveRefs
      ? await resolveLinkedRefsPermissions(
          db,
          viewerCtx,
          row.sender_user_id,
          row.recipient_user_id,
          rawRefs,
        )
      : rawRefs.map((ref) => ({
          kind: ref.kind,
          targetId: ref.targetId,
          label: ref.label,
          href: null,
        }));

  return {
    id: row.id,
    senderUserId: row.sender_user_id,
    senderName: row.sender_name || row.sender_user_id,
    recipientUserId: row.recipient_user_id,
    recipientName: row.recipient_name || row.recipient_user_id,
    planetUserId: row.planet_user_id,
    title: row.title,
    bodyText: canRevealBody ? row.body_text : null,
    linkedRefs,
    unlockAt,
    openedAt: row.opened_at !== null && row.opened_at !== undefined ? Number(row.opened_at) : null,
    status: row.status,
    canOpenNow:
      Boolean(viewerUserId) &&
      viewerUserId === row.recipient_user_id &&
      row.status === 'sealed' &&
      nowMs >= unlockAt,
    createdAt: row.created_at,
  };
}

/**
 * Shared helper for `universe.ts` to list non-sensitive capsule satellites orbiting a planet.
 */
export async function loadCapsulesForPlanet(
  db: D1Database,
  viewerCtx: AuthzContext,
  planetUserId: string,
  options: { viewerRole: 'owner' | 'friend' | 'visitor'; isPreview: boolean },
): Promise<TimeCapsuleRecord[]> {
  if (options.isPreview || !viewerCtx.user || options.viewerRole === 'visitor') {
    return [];
  }
  const viewerUserId = viewerCtx.user.id;
  const nowMs = Date.now();
  const rows = await db
    .prepare(
      `SELECT tc.*,
              us.display_name AS sender_name,
              ur.display_name AS recipient_name
       FROM time_capsules tc
       LEFT JOIN users us ON us.id = tc.sender_user_id
       LEFT JOIN users ur ON ur.id = tc.recipient_user_id
       WHERE tc.planet_user_id = ?
         AND tc.status != 'revoked'
         AND (tc.sender_user_id = ? OR tc.recipient_user_id = ?)
       ORDER BY tc.unlock_at ASC, tc.created_at DESC
       LIMIT 50`,
    )
    .bind(planetUserId, viewerUserId, viewerUserId)
    .all<TimeCapsuleJoinedRow>();

  const out: TimeCapsuleRecord[] = [];
  for (const row of rows.results) {
    out.push(await mapCapsuleRow(db, viewerCtx, row, nowMs, true));
  }
  return out;
}

// ---------- Routes ----------

capsulesRoutes.get('/api/capsules', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const nowMs = Date.now();
  const rows = await costEnv.DB.prepare(
    `SELECT tc.*,
            us.display_name AS sender_name,
            ur.display_name AS recipient_name
     FROM time_capsules tc
     LEFT JOIN users us ON us.id = tc.sender_user_id
     LEFT JOIN users ur ON ur.id = tc.recipient_user_id
     WHERE tc.sender_user_id = ? OR tc.recipient_user_id = ?
     ORDER BY tc.unlock_at ASC, tc.created_at DESC
     LIMIT 100`,
  )
    .bind(user.id, user.id)
    .all<TimeCapsuleJoinedRow>();

  const capsules: TimeCapsuleRecord[] = [];
  for (const row of rows.results) {
    capsules.push(await mapCapsuleRow(costEnv.DB, ctx, row, nowMs, true));
  }

  return c.json({
    capsules,
    sent: capsules.filter((item) => item.senderUserId === user.id),
    received: capsules.filter((item) => item.recipientUserId === user.id),
  });
});

capsulesRoutes.post('/api/capsules', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `cap:create:u:${user.id}`, 15 * 60_000, 15),
    countRateLimit(costEnv, `cap:create:ip:${ctx.address}`, 15 * 60_000, 30),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('封存时光胶囊过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const body = await readBoundedJson(c.req.raw, 32_768);
  const recipientUserId = id(body.recipientUserId);

  const recipient = await costEnv.DB.prepare(
    "SELECT id, display_name FROM users WHERE id = ? AND status = 'active' LIMIT 1",
  )
    .bind(recipientUserId)
    .first<{ id: string; display_name: string }>();
  if (!recipient) {
    throw new ApiError('收件人用户不存在', 404);
  }

  if (recipient.id !== user.id && (await isBlockedBetween(costEnv.DB, user.id, recipient.id))) {
    throw new ApiError('无法向该用户发送时光胶囊', 403);
  }

  const nowMs = Date.now();
  let unlockAtMs = Number.NaN;
  if (typeof body.unlockAt === 'number') {
    unlockAtMs = Math.trunc(body.unlockAt);
  } else if (typeof body.unlockAt === 'string' && body.unlockAt.trim()) {
    const asNum = Number(body.unlockAt);
    unlockAtMs = Number.isFinite(asNum) ? Math.trunc(asNum) : Date.parse(body.unlockAt);
  }

  if (!Number.isSafeInteger(unlockAtMs) || unlockAtMs <= nowMs) {
    throw new ApiError('开启时间必须晚于当前服务器时间', 400);
  }
  if (unlockAtMs > nowMs + MAX_FUTURE_MS) {
    throw new ApiError('开启时间不能超过未来 20 年', 400);
  }

  const title = sanitizeSingleLine(body.title, '胶囊标题', 1, 80);
  const bodyText = sanitizeMultiline(body.bodyText, '胶囊正文', 1, 4000);
  const linkedRefs = parseLinkedRefsInput(body.linkedRefs);
  const planetUserId =
    body.planetUserId !== undefined && body.planetUserId !== null && body.planetUserId !== ''
      ? id(body.planetUserId)
      : recipient.id;

  const capsuleId = `cap_${randomUrlToken(10)}`;
  const createdAt = new Date(nowMs).toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO time_capsules
       (id, sender_user_id, recipient_user_id, planet_user_id, title, body_text,
        linked_refs_json, unlock_at, opened_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'sealed', ?)`,
  )
    .bind(
      capsuleId,
      user.id,
      recipient.id,
      planetUserId,
      title,
      bodyText,
      JSON.stringify(linkedRefs),
      unlockAtMs,
      createdAt,
    )
    .run();

  if (recipient.id !== user.id) {
    await emitUserNotification(costEnv.DB, {
      userId: recipient.id,
      kind: 'planet_note',
      dedupeKey: `capsule:${capsuleId}`,
      actorUserId: user.id,
      actorName: user.displayName,
      targetKind: 'capsule',
      targetId: capsuleId,
      title: `${user.displayName} 为你封存了一枚时光胶囊`,
      body: `「${title}」将在 ${new Date(unlockAtMs).toISOString().slice(0, 10)} 后可开启`,
    });
  }

  const capsule: TimeCapsuleRecord = {
    id: capsuleId,
    senderUserId: user.id,
    senderName: user.displayName,
    recipientUserId: recipient.id,
    recipientName: recipient.display_name,
    planetUserId,
    title,
    bodyText: null, // ALWAYS null while sealed
    linkedRefs: linkedRefs.map((ref) => ({
      kind: ref.kind,
      targetId: ref.targetId,
      label: ref.label,
      href: null,
    })),
    unlockAt: unlockAtMs,
    openedAt: null,
    status: 'sealed',
    canOpenNow: false,
    createdAt,
  };

  return c.json({ capsule }, 201);
});

capsulesRoutes.post('/api/capsules/:id/open', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `cap:open:u:${user.id}`, 10 * 60_000, 30),
    countRateLimit(costEnv, `cap:open:ip:${ctx.address}`, 10 * 60_000, 60),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('开启操作过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const capsuleId = id(c.req.param('id'));
  const row = await costEnv.DB.prepare(
    `SELECT tc.*,
            us.display_name AS sender_name,
            ur.display_name AS recipient_name
     FROM time_capsules tc
     LEFT JOIN users us ON us.id = tc.sender_user_id
     LEFT JOIN users ur ON ur.id = tc.recipient_user_id
     WHERE tc.id = ?
     LIMIT 1`,
  )
    .bind(capsuleId)
    .first<TimeCapsuleJoinedRow>();

  if (!row) {
    throw new ApiError('时光胶囊不存在', 404);
  }
  if (row.recipient_user_id !== user.id) {
    throw new ApiError('仅收件人可开启此时光胶囊', 403);
  }
  if (row.status === 'revoked') {
    throw new ApiError('该时光胶囊已被发件人撤回', 410);
  }

  // STRICT SERVER CLOCK CHECK — NEVER trust client time!
  const nowMs = Date.now();
  const unlockAt = Number(row.unlock_at);
  if (nowMs < unlockAt) {
    return c.json({ error: '尚未到达开启时间', unlockAt }, 403);
  }

  let openedAt = row.opened_at !== null && row.opened_at !== undefined ? Number(row.opened_at) : nowMs;
  if (row.status === 'sealed') {
    const updateRes = await costEnv.DB.prepare(
      `UPDATE time_capsules
       SET status = 'opened', opened_at = ?
       WHERE id = ? AND recipient_user_id = ? AND status = 'sealed' AND unlock_at <= ?`,
    )
      .bind(nowMs, capsuleId, user.id, nowMs)
      .run();

    if (Number(updateRes.meta.changes ?? 0) === 0) {
      const latest = await costEnv.DB.prepare(
        'SELECT status, opened_at FROM time_capsules WHERE id = ? LIMIT 1',
      )
        .bind(capsuleId)
        .first<{ status: TimeCapsuleStatus; opened_at: number | null }>();
      if (!latest || latest.status === 'revoked') {
        throw new ApiError('该时光胶囊已被发件人撤回', 410);
      }
      if (latest.status !== 'opened') {
        return c.json({ error: '尚未到达开启时间', unlockAt }, 403);
      }
      openedAt = Number(latest.opened_at ?? nowMs);
    } else {
      openedAt = nowMs;
    }
  }

  const openedRow: TimeCapsuleJoinedRow = {
    ...row,
    status: 'opened',
    opened_at: openedAt,
  };
  const capsule = await mapCapsuleRow(costEnv.DB, ctx, openedRow, nowMs, true);
  return c.json({ capsule });
});

capsulesRoutes.post('/api/capsules/:id/revoke', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const capsuleId = id(c.req.param('id'));
  const row = await costEnv.DB.prepare(
    'SELECT id, sender_user_id, status FROM time_capsules WHERE id = ? LIMIT 1',
  )
    .bind(capsuleId)
    .first<{ id: string; sender_user_id: string; status: TimeCapsuleStatus }>();

  if (!row) {
    throw new ApiError('时光胶囊不存在', 404);
  }
  if (row.sender_user_id !== user.id) {
    throw new ApiError('仅发件人可撤回时光胶囊', 403);
  }
  if (row.status === 'revoked') {
    return c.json({ ok: true, id: capsuleId, status: 'revoked' as const });
  }
  if (row.status !== 'sealed') {
    throw new ApiError('已开启的时光胶囊无法撤回', 409);
  }

  const res = await costEnv.DB.prepare(
    `UPDATE time_capsules
     SET status = 'revoked'
     WHERE id = ? AND sender_user_id = ? AND status = 'sealed'`,
  )
    .bind(capsuleId, user.id)
    .run();

  if (Number(res.meta.changes ?? 0) === 0) {
    throw new ApiError('胶囊状态已变更，无法撤回', 409);
  }

  return c.json({ ok: true, id: capsuleId, status: 'revoked' as const });
});
