import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema } from '../../src/server/db/schema';
import { unlockUserAchievement } from '../../src/server/lib/authz';
import { withCostLimits } from '../../src/server/middleware/cost-limits';
import {
  authorizeCloudMutation,
  beginCloudRequest,
  CloudSecurityError,
  digestHex,
  finishCloudResponse,
  hmacHex,
  USER_SESSION_COOKIE_NAME,
} from '../../src/server/middleware/security';
import { accountRoutes } from '../../src/server/routes/account';
import { adminRoutes } from '../../src/server/routes/admin';
import { capsulesRoutes } from '../../src/server/routes/capsules';
import { exhibitionsRoutes } from '../../src/server/routes/exhibitions';
import { inboxRoutes } from '../../src/server/routes/inbox';
import { p2pSignalRoutes } from '../../src/server/routes/p2p-signal';
import { socialRoutes } from '../../src/server/routes/social';
import { universeRoutes } from '../../src/server/routes/universe';
import { yearbookRoutes } from '../../src/server/routes/yearbook';
import type { AppBindings, AppVariables } from '../../src/server/types';
import { ApiError } from '../../src/shared/errors';
import type { Journey, Media } from '../../src/shared/types';
import type {
  ExhibitionRecord,
  FriendRecord,
  InboxInviteRecord,
  InboxSubmissionRecord,
  NotificationItem,
  P2PSignalRoomState,
  QuotaPoolStatus,
  TimeCapsuleRecord,
  UniverseViewPayload,
  UserAchievementItem,
  YearbookRecord,
} from '../../src/shared/v70-contracts';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';

function createTestApp() {
  const app = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

  app.use('*', async (c, next) => {
    await ensureSchema(c.env.DB);
    const costEnv = withCostLimits(c.env);
    c.set('costEnv', costEnv);
    const ctx = await beginCloudRequest(c.req.raw, costEnv);
    c.set('cloudCtx', ctx);
    await authorizeCloudMutation(c.req.raw, ctx);
    await next();
    c.res = await finishCloudResponse(c.req.raw, costEnv, ctx, c.res);
  });

  app.route('/', accountRoutes);
  app.route('/', socialRoutes);
  app.route('/', inboxRoutes);
  app.route('/', p2pSignalRoutes);
  app.route('/', universeRoutes);
  app.route('/', capsulesRoutes);
  app.route('/', yearbookRoutes);
  app.route('/', exhibitionsRoutes);
  app.route('/api/admin', adminRoutes);

  app.onError((error, c) => {
    const known = error instanceof ApiError || error instanceof CloudSecurityError;
    const status = known ? error.status : 503;
    const message = known ? error.message : String(error);
    return c.json({ error: message }, status as 400);
  });

  return app;
}

const testApp = createTestApp();
const bindings = env as unknown as AppBindings;

function appFetch(path: string, init?: RequestInit): Promise<Response> {
  return Promise.resolve(testApp.fetch(new Request(`${ORIGIN}${path}`, init), bindings));
}

interface TestUserAuth {
  id: string;
  username: string;
  displayName: string;
  cookie: string;
  csrfToken: string;
}

async function createAuthUser(
  username: string,
  displayName: string,
  opts?: { role?: 'user' | 'admin'; createdAtMs?: number },
): Promise<TestUserAuth> {
  const now = opts?.createdAtMs ?? Date.now();
  const userId = `usr_${username}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const sessionId = crypto.randomUUID();
  const rawToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const tokenHash = await digestHex(rawToken);
  const csrfToken = await hmacHex(bindings.SESSION_SECRET, `csrf:${sessionId}`);
  const role = opts?.role ?? 'user';

  await bindings.DB.batch([
    bindings.DB.prepare(
      `INSERT INTO users
         (id, username, username_lower, display_name, avatar_preset, bio, role, status,
          ban_reason, password_hash, recovery_codes_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'orbit', '', ?, 'active', '', '{}', '[]', ?, ?)`,
    ).bind(userId, username, username.toLowerCase(), displayName, role, now, now),
    bindings.DB.prepare(
      `INSERT INTO user_sessions
         (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
       VALUES (?, ?, ?, 'test_visitor', 'password', '127.0.0.1', '{}', ?, ?, ?)`,
    ).bind(sessionId, userId, tokenHash, Date.now(), Date.now(), Date.now() + 86400_000),
  ]);

  return {
    id: userId,
    username,
    displayName,
    cookie: `${USER_SESSION_COOKIE_NAME}=${rawToken}`,
    csrfToken,
  };
}

function authHeaders(user: TestUserAuth, json = true): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: user.cookie,
    'x-travel-csrf': user.csrfToken,
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

async function seedMedia(
  mediaId: string,
  ownerId: string,
  overrides?: Partial<Media>,
): Promise<Media> {
  const media: Media = {
    id: mediaId,
    name: `${mediaId}.jpg`,
    url: `/api/files/${mediaId}?variant=original`,
    thumbnail: `/api/files/${mediaId}?variant=thumbnail`,
    preview: `/api/files/${mediaId}?variant=preview`,
    width: 1600,
    height: 1066,
    kind: 'image',
    mime: 'image/jpeg',
    size: 4096,
    takenAt: '2026-08-12T10:00:00Z',
    lat: 31.2304,
    lng: 121.4737,
    confirmed: true,
    caption: `作品 ${mediaId}`,
    ...overrides,
  };
  await bindings.DB.prepare(
    `INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      mediaId,
      JSON.stringify(media),
      `users/${ownerId || 'admin'}/${mediaId}/original.jpg`,
      `users/${ownerId || 'admin'}/${mediaId}/thumb.webp`,
      `users/${ownerId || 'admin'}/${mediaId}/preview.webp`,
      `hash_${mediaId}`,
      ownerId,
    )
    .run();
  return media;
}

async function seedJourney(
  journeyId: string,
  ownerId: string,
  visibility: 'public' | 'private',
  mediaIds: string[],
  opts?: { lat?: number; lng?: number; region?: string },
): Promise<Journey> {
  const journey: Journey = {
    id: journeyId,
    title: `旅途 ${journeyId}`,
    subtitle: '星海纪行',
    startDate: '2026-08-10',
    endDate: '2026-08-15',
    visibility,
    coverId: mediaIds[0] ?? null,
    stops: [
      {
        id: `stop_${journeyId}`,
        name: '山海观景台',
        region: opts?.region ?? '青藏高原',
        lat: opts?.lat ?? 31.2304,
        lng: opts?.lng ?? 121.4737,
        date: '2026-08-12',
        note: '星空万里',
        mediaIds,
      },
    ],
    createdAt: '2026-08-15T12:00:00Z',
  };
  const stmts: D1PreparedStatement[] = [
    bindings.DB.prepare(
      'INSERT INTO journeys (id, data, owner_id, version) VALUES (?, ?, ?, 1)',
    ).bind(journeyId, JSON.stringify(journey), ownerId),
  ];
  for (const mid of mediaIds) {
    stmts.push(
      bindings.DB.prepare(
        'INSERT OR IGNORE INTO journey_media (media_id, journey_id) VALUES (?, ?)',
      ).bind(mid, journeyId),
    );
  }
  await bindings.DB.batch(stmts);
  return journey;
}

describe('V5.3–V7.0 Stage 2A A3: Social, Inbox, P2P, Universe, Capsules, Yearbook & Exhibitions', () => {
  beforeEach(async () => {
    await resetTestDatabase(bindings.DB);
    await ensureSchema(bindings.DB);
  });

  it('enforces canonical friend request dedup, accept/decline/block privacy, notification dedup & achievement idempotency', async () => {
    const alice = await createAuthUser('alice_s', '爱丽丝');
    const bob = await createAuthUser('bob_s', '鲍勃');

    // Unauthenticated access rejected
    expect((await appFetch('/api/social/friends')).status).toBe(401);

    // Self request rejected
    const selfRes = await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ username: alice.username }),
    });
    expect(selfRes.status).toBe(400);

    // Alice requests Bob by username
    const req1 = await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ username: bob.username }),
    });
    expect(req1.status).toBe(201);
    const req1Json = (await req1.json()) as { status: string; idempotent: boolean };
    expect(req1Json.status).toBe('pending');
    expect(req1Json.idempotent).toBe(false);

    // Repeat request from Alice is idempotent (no duplicate row or notification)
    const req2 = await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ userId: bob.id }),
    });
    expect(req2.status).toBe(200);
    expect(((await req2.json()) as { idempotent: boolean }).idempotent).toBe(true);

    // Reverse request from Bob while pending does NOT create duplicate bidirectional row
    const reqRev = await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ userId: alice.id }),
    });
    expect(reqRev.status).toBe(200);
    const relCount = await bindings.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM user_relationships',
    ).first<{ cnt: number }>();
    expect(Number(relCount?.cnt)).toBe(1);

    // Bob has exactly 1 deduplicated friend_request notification
    const bobNotifs1 = (await (
      await appFetch('/api/social/notifications', { headers: { cookie: bob.cookie } })
    ).json()) as { items: NotificationItem[]; unreadCount: number };
    expect(bobNotifs1.items.filter((n) => n.kind === 'friend_request')).toHaveLength(1);
    expect(bobNotifs1.unreadCount).toBe(1);

    // Alice cannot accept her own outgoing request
    const selfAccept = await appFetch(`/api/social/friends/${bob.id}/respond`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ action: 'accept' }),
    });
    expect(selfAccept.status).toBe(403);

    // Bob declines, then Alice re-requests, then Bob accepts
    const declineRes = await appFetch(`/api/social/friends/${alice.id}/respond`, {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ action: 'decline' }),
    });
    expect(declineRes.status).toBe(200);

    const reReq = await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ userId: bob.id }),
    });
    expect(reReq.status).toBe(201);

    const acceptRes = await appFetch(`/api/social/friends/${alice.id}/respond`, {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ action: 'accept' }),
    });
    expect(acceptRes.status).toBe(200);

    // Both Alice and Bob unlocked 'first_friend_connected' achievement; repeated unlock stays idempotent
    await unlockUserAchievement(bindings.DB, alice.id, 'first_friend_connected', 'dup-event');
    const [aliceAch, bobAch] = await Promise.all([
      appFetch('/api/social/achievements', { headers: { cookie: alice.cookie } }).then(
        (r) => r.json() as Promise<{ catalog: unknown[]; unlocked: UserAchievementItem[] }>,
      ),
      appFetch('/api/social/achievements', { headers: { cookie: bob.cookie } }).then(
        (r) => r.json() as Promise<{ catalog: unknown[]; unlocked: UserAchievementItem[] }>,
      ),
    ]);
    expect(aliceAch.catalog.length).toBe(8);
    expect(aliceAch.unlocked.filter((u) => u.achievementId === 'first_friend_connected')).toHaveLength(1);
    expect(bobAch.unlocked.filter((u) => u.achievementId === 'first_friend_connected')).toHaveLength(1);

    // Notifications: read, mute, read-all, clear read & clear all
    const aliceNotifs = (await (
      await appFetch('/api/social/notifications', { headers: { cookie: alice.cookie } })
    ).json()) as { items: NotificationItem[]; unreadCount: number };
    expect(aliceNotifs.items.length).toBeGreaterThanOrEqual(2);
    const firstNotifId = aliceNotifs.items[0]!.id;
    const secondNotifId = aliceNotifs.items[1]!.id;

    expect(
      (
        await appFetch(`/api/social/notifications/${firstNotifId}/read`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await appFetch(`/api/social/notifications/${secondNotifId}/mute`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ muted: true }),
        })
      ).status,
    ).toBe(200);

    const afterMute = (await (
      await appFetch('/api/social/notifications', { headers: { cookie: alice.cookie } })
    ).json()) as { items: NotificationItem[]; unreadCount: number };
    expect(afterMute.unreadCount).toBe(0);

    const clearReadRes = await appFetch('/api/social/notifications?scope=read', {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(clearReadRes.status).toBe(200);
    expect(((await clearReadRes.json()) as { deleted: number }).deleted).toBe(1);

    await appFetch('/api/social/notifications/read-all', {
      method: 'POST',
      headers: authHeaders(alice, false),
    });
    const clearAllRes = await appFetch('/api/social/notifications?scope=all', {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(clearAllRes.status).toBe(200);
    const emptyNotifs = (await (
      await appFetch('/api/social/notifications', { headers: { cookie: alice.cookie } })
    ).json()) as { items: NotificationItem[]; unreadCount: number };
    expect(emptyNotifs.items).toHaveLength(0);

    // Block hides blocked-by-peer details from Bob, prevents Bob from requesting or unblocking
    const blockRes = await appFetch(`/api/social/friends/${bob.id}/block`, {
      method: 'POST',
      headers: authHeaders(alice, false),
    });
    expect(blockRes.status).toBe(200);

    const bobFriends = (await (
      await appFetch('/api/social/friends', { headers: { cookie: bob.cookie } })
    ).json()) as { friends: FriendRecord[] };
    expect(bobFriends.friends).toHaveLength(0);

    const aliceFriends = (await (
      await appFetch('/api/social/friends', { headers: { cookie: alice.cookie } })
    ).json()) as { friends: FriendRecord[] };
    expect(aliceFriends.friends).toHaveLength(1);
    expect(aliceFriends.friends[0]!.blockedBySelf).toBe(true);

    // Bob cannot request Alice or remove Alice's block
    const blockedReq = await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ userId: alice.id }),
    });
    expect(blockedReq.status).toBe(403);

    const bobUnblockAttempt = await appFetch(`/api/social/friends/${alice.id}/block`, {
      method: 'DELETE',
      headers: authHeaders(bob, false),
    });
    expect(((await bobUnblockAttempt.json()) as { unblocked: boolean }).unblocked).toBe(false);

    // Alice unblocks Bob
    const aliceUnblock = await appFetch(`/api/social/friends/${bob.id}/block`, {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(((await aliceUnblock.json()) as { unblocked: boolean }).unblocked).toBe(true);
  });

  it('enforces inbox submitter isolation, file/byte/member quotas, accept vs reject lifecycle, and instant revoke', async () => {
    const alice = await createAuthUser('alice_inb', '收件主人');
    const bob = await createAuthUser('bob_inb', '投稿访客');

    // Enforce maxFiles <= 20 and maxBytes <= 80 MiB
    expect(
      (
        await appFetch('/api/inbox/invites', {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ title: '超量测试', maxFiles: 21 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await appFetch('/api/inbox/invites', {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ title: '超容测试', maxBytes: 81 * 1024 * 1024 }),
        })
      ).status,
    ).toBe(400);

    // Create invite with cap = 2 files, 2000 bytes
    const createRes = await appFetch('/api/inbox/invites', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ title: '川西同行原片收集', maxFiles: 2, maxBytes: 2000 }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { invite: InboxInviteRecord; token: string };
    expect(created.token.length).toBeGreaterThanOrEqual(32);

    // Token is NEVER stored in plaintext in D1
    const rawDbRow = await bindings.DB.prepare(
      'SELECT token_hash, token_lookup FROM inbox_invites WHERE id = ?',
    )
      .bind(created.invite.id)
      .first<{ token_hash: string; token_lookup: string }>();
    expect(rawDbRow?.token_hash).not.toBe(created.token);
    expect(rawDbRow?.token_lookup).not.toBe(created.token);

    // Public metadata returns safe fields ONLY — zero submissions
    const pubRes1 = await appFetch(`/api/inbox/public/${created.token}`);
    expect(pubRes1.status).toBe(200);
    const pubJson1 = (await pubRes1.json()) as Record<string, unknown>;
    expect(pubJson1.submissions).toBeUndefined();
    expect((pubJson1.invite as { remainingFiles: number }).remainingFiles).toBe(2);

    for (const type of ['text/html', 'image/svg+xml', 'image/jpeg']) {
      const unsupported = new FormData();
      unsupported.append('file', new File(['not a photo'], 'invalid.jpg', { type }));
      const res = await appFetch(`/api/inbox/public/${created.token}/upload`, {
        method: 'POST', headers: { origin: ORIGIN }, body: unsupported,
      });
      expect(res.status).toBe(415);
    }

    // Submitter 1 (anonymous) uploads 600 bytes
    const form1 = new FormData();
    form1.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, ...new Uint8Array(600 - 3).fill(0x41)])], 'shot1.jpg', { type: 'image/jpeg' }));
    form1.append('submitterLabel', '匿名旅友');
    const up1 = await appFetch(`/api/inbox/public/${created.token}/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: form1,
    });
    expect(up1.status).toBe(201);
    const sub1 = ((await up1.json()) as { submission: InboxSubmissionRecord }).submission;
    expect(sub1.state).toBe('pending');
    expect(sub1.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Pending submission MUST NOT be visible in `media` table!
    const mediaPendingCount = await bindings.DB.prepare('SELECT COUNT(*) AS cnt FROM media').first<{
      cnt: number;
    }>();
    expect(Number(mediaPendingCount?.cnt)).toBe(0);

    // Submitter 2 (Bob) CANNOT view Alice's submissions list
    const bobListAttempt = await appFetch(`/api/inbox/invites/${created.invite.id}/submissions`, {
      headers: { cookie: bob.cookie },
    });
    expect(bobListAttempt.status).toBe(403);

    // Public endpoint still exposes ZERO details about Submitter 1's file
    const pubAfter1 = (await (await appFetch(`/api/inbox/public/${created.token}`)).json()) as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(pubAfter1)).not.toContain('shot1.jpg');
    expect(JSON.stringify(pubAfter1)).not.toContain('匿名旅友');

    // Submitter 2 uploads 700 bytes (total 1300 / 2000, 2 / 2 files)
    const form2 = new FormData();
    form2.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, ...new Uint8Array(700 - 3).fill(0x42)])], 'shot2.jpg', { type: 'image/jpeg' }));
    const up2 = await appFetch(`/api/inbox/public/${created.token}/upload`, {
      method: 'POST',
      headers: authHeaders(bob, false),
      body: form2,
    });
    expect(up2.status).toBe(201);
    const sub2 = ((await up2.json()) as { submission: InboxSubmissionRecord }).submission;

    // 3rd file hits max_files cap -> 409
    const form3 = new FormData();
    form3.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, ...new Uint8Array(100 - 3).fill(0x43)])], 'shot3.jpg', { type: 'image/jpeg' }));
    const up3 = await appFetch(`/api/inbox/public/${created.token}/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: form3,
    });
    expect(up3.status).toBe(409);

    // Member net storage quota cap test: set Alice's max_net_bytes to 1500 (currently 1300 used)
    await bindings.DB.prepare(
      `INSERT INTO user_quota_overrides (user_id, max_net_bytes, max_monthly_upload_bytes, max_monthly_api, updated_at)
       VALUES (?, 1500, 1000000, 5000, ?)`,
    )
      .bind(alice.id, new Date().toISOString())
      .run();

    const inv2Res = await appFetch('/api/inbox/invites', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ title: '第二批收件', maxFiles: 5, maxBytes: 10_000 }),
    });
    const inv2 = (await inv2Res.json()) as { invite: InboxInviteRecord; token: string };

    const overQuotaForm = new FormData();
    overQuotaForm.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, ...new Uint8Array(400 - 3).fill(0x44)])], 'big.jpg', { type: 'image/jpeg' }));
    const overQuotaRes = await appFetch(`/api/inbox/public/${inv2.token}/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: overQuotaForm,
    });
    expect(overQuotaRes.status).toBe(507);

    // Alice lists submissions, rejects sub1 (deletes R2 + releases 600 net bytes), accepts sub2 (registers into `media`)
    const listRes = await appFetch(`/api/inbox/invites/${created.invite.id}/submissions`, {
      headers: { cookie: alice.cookie },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { submissions: InboxSubmissionRecord[] };
    expect(listJson.submissions).toHaveLength(2);

    const sub1Key = `inbox/${created.invite.id}/${sub1.id}`;
    expect(await bindings.MEDIA.get(sub1Key)).not.toBeNull();

    const rejectRes = await appFetch(`/api/inbox/submissions/${sub1.id}/review`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ decision: 'reject' }),
    });
    expect(rejectRes.status).toBe(200);
    expect(await bindings.MEDIA.get(sub1Key)).toBeNull();

    // After releasing 600 net bytes (1300 -> 700), uploading 400 bytes to inv2 now succeeds!
    const retryForm = new FormData();
    retryForm.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, ...new Uint8Array(400 - 3).fill(0x45)])], 'ok.jpg', { type: 'image/jpeg' }));
    expect(
      (
        await appFetch(`/api/inbox/public/${inv2.token}/upload`, {
          method: 'POST',
          headers: { origin: ORIGIN },
          body: retryForm,
        })
      ).status,
    ).toBe(201);

    // Accept sub2 -> creates row in `media` owned by Alice
    const acceptRes = await appFetch(`/api/inbox/submissions/${sub2.id}/review`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ decision: 'accept' }),
    });
    expect(acceptRes.status).toBe(200);
    const acceptJson = (await acceptRes.json()) as { mediaId: string };
    expect(acceptJson.mediaId).toBeTruthy();

    const mediaRow = await bindings.DB.prepare('SELECT id, owner_id FROM media WHERE id = ?')
      .bind(acceptJson.mediaId)
      .first<{ id: string; owner_id: string }>();
    expect(mediaRow).toEqual({ id: acceptJson.mediaId, owner_id: alice.id });

    // Double review blocked with 409
    expect(
      (
        await appFetch(`/api/inbox/submissions/${sub2.id}/review`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ decision: 'reject' }),
        })
      ).status,
    ).toBe(409);

    // Revoke immediately blocks public metadata and upload
    expect(
      (
        await appFetch(`/api/inbox/invites/${inv2.invite.id}/revoke`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);
    expect((await appFetch(`/api/inbox/public/${inv2.token}`)).status).toBe(410);

    const revokedForm = new FormData();
    revokedForm.append('file', new File([new Uint8Array(50)], 'late.jpg', { type: 'image/jpeg' }));
    expect(
      (
        await appFetch(`/api/inbox/public/${inv2.token}/upload`, {
          method: 'POST',
          headers: { origin: ORIGIN },
          body: revokedForm,
        })
      ).status,
    ).toBe(410);
  });

  it('promotes accepted inbox media into owner R2 namespaces, guards missing staging objects, and succeeds on GET /api/admin/backup?mode=sql', async () => {
    const adminUser = await createAuthUser('admin_inb_bak', '站主', { role: 'admin' });
    const member = await createAuthUser('member_inb_bak', '成员小星');

    // 1. Member invite -> upload -> accept promotes object into users/<memberId>/media/<mediaId>/original.jpg
    const memInviteRes = await appFetch('/api/inbox/invites', {
      method: 'POST',
      headers: authHeaders(member),
      body: JSON.stringify({ title: '成员备份回归收件箱', maxFiles: 5, maxBytes: 100_000 }),
    });
    expect(memInviteRes.status).toBe(201);
    const memInvite = (await memInviteRes.json()) as { invite: InboxInviteRecord; token: string };

    const memberPayload = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]);
    const memForm = new FormData();
    memForm.append('file', new File([memberPayload], 'mountain.JPG', { type: 'image/jpeg' }));
    const memUp = await appFetch(`/api/inbox/public/${memInvite.token}/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: memForm,
    });
    expect(memUp.status).toBe(201);
    const memSub = ((await memUp.json()) as { submission: InboxSubmissionRecord }).submission;
    const memStagingKey = `inbox/${memInvite.invite.id}/${memSub.id}`;
    expect(await bindings.MEDIA.get(memStagingKey)).not.toBeNull();

    const memAcceptRes = await appFetch(`/api/inbox/submissions/${memSub.id}/review`, {
      method: 'POST',
      headers: authHeaders(member),
      body: JSON.stringify({ decision: 'accept' }),
    });
    expect(memAcceptRes.status).toBe(200);
    const memAcceptJson = (await memAcceptRes.json()) as { mediaId: string };
    const memMediaRow = await bindings.DB.prepare(
      'SELECT id, owner_id, original, thumbnail, preview FROM media WHERE id = ?',
    )
      .bind(memAcceptJson.mediaId)
      .first<{ id: string; owner_id: string; original: string; thumbnail: string; preview: string }>();

    const expectedMemberKey = `users/${member.id}/media/${memAcceptJson.mediaId}/original.jpg`;
    expect(memMediaRow).toEqual({
      id: memAcceptJson.mediaId,
      owner_id: member.id,
      original: expectedMemberKey,
      thumbnail: expectedMemberKey,
      preview: expectedMemberKey,
    });
    const promotedMemberObj = await bindings.MEDIA.get(expectedMemberKey);
    expect(promotedMemberObj).not.toBeNull();
    expect(new Uint8Array(await promotedMemberObj!.arrayBuffer())).toEqual(memberPayload);
    expect(await bindings.MEDIA.get(memStagingKey)).toBeNull();

    // 2. Admin invite -> upload -> accept promotes object into atlas/<mediaId>/original.png
    const admInviteRes = await appFetch('/api/inbox/invites', {
      method: 'POST',
      headers: authHeaders(adminUser),
      body: JSON.stringify({ title: '站主备份回归收件箱', maxFiles: 5, maxBytes: 100_000 }),
    });
    expect(admInviteRes.status).toBe(201);
    const admInvite = (await admInviteRes.json()) as { invite: InboxInviteRecord; token: string };

    const adminPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const admForm = new FormData();
    admForm.append('file', new File([adminPayload], 'nebula.png', { type: 'image/png' }));
    const admUp = await appFetch(`/api/inbox/public/${admInvite.token}/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: admForm,
    });
    expect(admUp.status).toBe(201);
    const admSub = ((await admUp.json()) as { submission: InboxSubmissionRecord }).submission;
    const admStagingKey = `inbox/${admInvite.invite.id}/${admSub.id}`;

    const admAcceptRes = await appFetch(`/api/inbox/submissions/${admSub.id}/review`, {
      method: 'POST',
      headers: authHeaders(adminUser),
      body: JSON.stringify({ decision: 'accept' }),
    });
    expect(admAcceptRes.status).toBe(200);
    const admAcceptJson = (await admAcceptRes.json()) as { mediaId: string };
    const expectedAdminKey = `atlas/${admAcceptJson.mediaId}/original.png`;
    const admMediaRow = await bindings.DB.prepare(
      'SELECT original, thumbnail, preview FROM media WHERE id = ?',
    )
      .bind(admAcceptJson.mediaId)
      .first<{ original: string; thumbnail: string; preview: string }>();
    expect(admMediaRow).toEqual({
      original: expectedAdminKey,
      thumbnail: expectedAdminKey,
      preview: expectedAdminKey,
    });
    expect(await bindings.MEDIA.get(expectedAdminKey)).not.toBeNull();
    expect(await bindings.MEDIA.get(admStagingKey)).toBeNull();

    // 3. Missing staging R2 object blocks acceptance with 404 and leaves state = 'pending'
    const missingForm = new FormData();
    missingForm.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'vanished.jpg', { type: 'image/jpeg' }));
    const missingUp = await appFetch(`/api/inbox/public/${memInvite.token}/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: missingForm,
    });
    expect(missingUp.status).toBe(201);
    const missingSub = ((await missingUp.json()) as { submission: InboxSubmissionRecord }).submission;
    const missingKey = `inbox/${memInvite.invite.id}/${missingSub.id}`;
    await bindings.MEDIA.delete(missingKey);

    const missingAcceptRes = await appFetch(`/api/inbox/submissions/${missingSub.id}/review`, {
      method: 'POST',
      headers: authHeaders(member),
      body: JSON.stringify({ decision: 'accept' }),
    });
    expect(missingAcceptRes.status).toBe(404);
    const stillPending = await bindings.DB.prepare('SELECT state FROM inbox_submissions WHERE id = ?')
      .bind(missingSub.id)
      .first<{ state: string }>();
    expect(stillPending?.state).toBe('pending');

    // Clean up pending vanished submission via reject so backup object list stays accurate
    await appFetch(`/api/inbox/submissions/${missingSub.id}/review`, {
      method: 'POST',
      headers: authHeaders(member),
      body: JSON.stringify({ decision: 'reject' }),
    });

    // 4. GET /api/admin/backup?mode=sql returns 200 with both promoted keys and NO deleted staging keys
    const backupRes = await appFetch('/api/admin/backup?mode=sql', {
      headers: { cookie: adminUser.cookie },
    });
    expect(backupRes.status).toBe(200);
    const backupPayload = (await backupRes.json()) as { objectKeys: string[]; sql: string };
    expect(backupPayload.objectKeys).toContain(expectedMemberKey);
    expect(backupPayload.objectKeys).toContain(expectedAdminKey);
    expect(backupPayload.objectKeys).not.toContain(memStagingKey);
    expect(backupPayload.objectKeys).not.toContain(admStagingKey);

    // 5. Defense-in-depth: historical/migrated accepted inbox media row still referencing inbox/... does not break backup
    const legacyKey = `inbox/${memInvite.invite.id}/sub_legacy_hist`;
    const nowIso = new Date().toISOString();
    await bindings.DB.batch([
      bindings.DB.prepare(
        `INSERT INTO inbox_submissions
           (id, invite_id, submitter_user_id, submitter_label, file_name, mime, byte_size,
            sha256, r2_key, state, reviewed_at, reviewed_by, created_at)
         VALUES ('sub_legacy_hist', ?, '', '历史投稿', 'legacy.jpg', 'image/jpeg', 16,
                 'abc', ?, 'accepted', ?, ?, ?)`,
      ).bind(memInvite.invite.id, legacyKey, nowIso, member.id, nowIso),
      bindings.DB.prepare(
        `INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id)
         VALUES ('med_legacy_hist', ?, ?, ?, ?, 'abc', ?)`,
      ).bind(
        JSON.stringify({ id: 'med_legacy_hist', name: 'legacy.jpg' }),
        legacyKey,
        legacyKey,
        legacyKey,
        member.id,
      ),
    ]);

    const legacyBackupRes = await appFetch('/api/admin/backup?mode=sql', {
      headers: { cookie: adminUser.cookie },
    });
    expect(legacyBackupRes.status).toBe(200);
    const legacyPayload = (await legacyBackupRes.json()) as { objectKeys: string[] };
    expect(legacyPayload.objectKeys).toContain(legacyKey);
    expect(legacyPayload.objectKeys).toContain(expectedMemberKey);
    expect(legacyPayload.objectKeys).toContain(expectedAdminKey);
  });

  it('relays 15-min WebRTC P2P SDP/ICE signaling JSON strictly bounded <= 32 KiB and purges expired rooms', async () => {
    const alice = await createAuthUser('alice_p2p', '发送方');
    const bob = await createAuthUser('bob_p2p', '接收方');
    const charlie = await createAuthUser('charlie_p2p', '旁观者');

    // Unauthenticated create rejected
    expect(
      (
        await appFetch('/api/p2p/sessions', {
          method: 'POST',
          headers: { origin: ORIGIN },
        })
      ).status,
    ).toBe(401);

    // Alice creates room
    const createRes = await appFetch('/api/p2p/sessions', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(201);
    const room = (await createRes.json()) as P2PSignalRoomState;
    expect(room.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(room.role).toBe('sender');
    expect(room.expiresAt).toBeGreaterThan(Date.now() + 14 * 60_000);

    // Reject binary/non-JSON payloads & oversized (>32 KiB) signaling JSON
    expect(
      (
        await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
          method: 'POST',
          headers: {
            ...authHeaders(alice, false),
            'content-type': 'application/octet-stream',
          },
          body: new Uint8Array(64),
        })
      ).status,
    ).toBe(415);

    expect(
      (
        await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ offer: 'x'.repeat(34_000) }),
        })
      ).status,
    ).toBe(413);

    // Alice pushes offer + candidate
    const offerRes = await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        offer: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1',
        candidate: 'candidate:1 1 udp 2122260223 192.168.1.2 54321 typ host',
      }),
    });
    expect(offerRes.status).toBe(200);

    // Bob joins room
    const joinRes = await appFetch(`/api/p2p/sessions/${room.code}/join`, {
      method: 'POST',
      headers: authHeaders(bob, false),
    });
    expect(joinRes.status).toBe(200);
    const bobView = (await joinRes.json()) as P2PSignalRoomState;
    expect(bobView.role).toBe('receiver');
    expect(bobView.offer).toContain('v=0');
    expect(bobView.candidatesA).toHaveLength(1);

    // Charlie cannot join occupied room (409) or read signal (403)
    expect(
      (
        await appFetch(`/api/p2p/sessions/${room.code}/join`, {
          method: 'POST',
          headers: authHeaders(charlie, false),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
          headers: { cookie: charlie.cookie },
        })
      ).status,
    ).toBe(403);

    // Receiver cannot overwrite offer; sender cannot overwrite answer
    expect(
      (
        await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
          method: 'POST',
          headers: authHeaders(bob),
          body: JSON.stringify({ offer: 'hijack' }),
        })
      ).status,
    ).toBe(403);

    // Bob posts answer + candidate
    const ansRes = await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({
        answer: 'v=0\r\no=- 9 2 IN IP4 127.0.0.1',
        candidates: ['candidate:2 1 udp 2122260223 10.0.0.2 55555 typ host'],
      }),
    });
    expect(ansRes.status).toBe(200);

    // Alice polls and receives Bob's answer + candidate
    const alicePoll = (await (
      await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
        headers: { cookie: alice.cookie },
      })
    ).json()) as P2PSignalRoomState;
    expect(alicePoll.answer).toContain('o=- 9 2');
    expect(alicePoll.candidatesB).toHaveLength(1);

    // Expire room -> 404 + opportunistic purge
    await bindings.DB.prepare('UPDATE p2p_signal_rooms SET expires_at = ? WHERE code = ?')
      .bind(Date.now() - 1000, room.code)
      .run();
    expect(
      (
        await appFetch(`/api/p2p/sessions/${room.code}/signal`, {
          headers: { cookie: alice.cookie },
        })
      ).status,
    ).toBe(404);
    const purged = await bindings.DB.prepare(
      'SELECT code FROM p2p_signal_rooms WHERE code = ?',
    )
      .bind(room.code)
      .first();
    expect(purged).toBeNull();
  });

  it('enriches /api/account/me and enforces Universe ?as=visitor filtering, coord stripping, anniversary & guestbook hide/block', async () => {
    const twoYearsAgo = Date.now() - 2 * 365 * 86400_000 - 86400_000;
    const alice = await createAuthUser('alice_uni', '星主爱丽丝', { createdAtMs: twoYearsAgo });
    const bob = await createAuthUser('bob_uni', '好友鲍勃');
    const charlie = await createAuthUser('charlie_uni', '路人查理');

    // Make Alice & Bob friends
    await appFetch('/api/social/friends/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ userId: bob.id }),
    });
    await appFetch(`/api/social/friends/${alice.id}/respond`, {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ action: 'accept' }),
    });

    // /api/account/me before planet exists
    const meBefore = (await (
      await appFetch('/api/account/me', { headers: { cookie: alice.cookie } })
    ).json()) as {
      quotaSummary: QuotaPoolStatus['selfQuota'] | null;
      planetSlug: string | null;
    };
    expect(meBefore.quotaSummary?.userId).toBe(alice.id);
    expect(meBefore.planetSlug).toBeNull();

    // GET /api/universe/me auto-creates private planet and unlocks 2-year anniversary banner
    const uniMe1 = (await (
      await appFetch('/api/universe/me', { headers: { cookie: alice.cookie } })
    ).json()) as UniverseViewPayload;
    expect(uniMe1.planet.visibility).toBe('private');
    expect(uniMe1.anniversaryBanner?.years).toBe(2);

    // Subsequent call does not re-trigger the already unlocked anniversary year
    const uniMe2 = (await (
      await appFetch('/api/universe/me', { headers: { cookie: alice.cookie } })
    ).json()) as UniverseViewPayload;
    expect(uniMe2.anniversaryBanner).toBeNull();

    // /api/account/me now includes planetSlug
    const meAfter = (await (
      await appFetch('/api/account/me', { headers: { cookie: alice.cookie } })
    ).json()) as { planetSlug: string | null };
    expect(meAfter.planetSlug).toBe(uniMe1.planet.slug);

    // Update planet to public with custom slug
    const putRes = await appFetch('/api/universe/me', {
      method: 'PUT',
      headers: authHeaders(alice),
      body: JSON.stringify({
        slug: 'alice-cosmos',
        visibility: 'public',
        bio: '深空旅人',
        theme: { hasRings: true, backdrop: 'aurora-cool' },
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { planet: UniverseViewPayload['planet'] };
    expect(putJson.planet.slug).toBe('alice-cosmos');
    expect(putJson.planet.layoutVersion).toBe(2);

    // Seed public journey with exact stop coords + standalone media
    await seedMedia('m_pub_1', alice.id);
    await seedMedia('m_frd_1', alice.id);
    await seedMedia('m_prv_1', alice.id);
    await seedJourney('j_pub_coord', alice.id, 'public', ['m_pub_1'], {
      lat: 29.56301,
      lng: 106.55155,
      region: '川渝山海',
    });

    // Add 3 exhibits: public journey, friends media, private media
    await appFetch('/api/universe/me/exhibits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        sourceKind: 'journey',
        targetId: 'j_pub_coord',
        label: '山海公开旅途',
        visibility: 'public',
        planetLat: 12,
        planetLon: 34,
      }),
    });
    await appFetch('/api/universe/me/exhibits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        sourceKind: 'media',
        targetId: 'm_frd_1',
        label: '好友限定影像',
        visibility: 'friends',
        planetLat: -10,
        planetLon: 60,
      }),
    });
    await appFetch('/api/universe/me/exhibits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        sourceKind: 'media',
        targetId: 'm_prv_1',
        label: '绝密私藏照片',
        visibility: 'private',
        planetLat: 45,
        planetLon: -90,
      }),
    });

    // Owner ?as=visitor preview strictly filters private & friends exhibits AND strips exact stop coords
    const visitorPreviewRes = await appFetch('/api/universe/public/alice-cosmos?as=visitor', {
      headers: { cookie: alice.cookie },
    });
    expect(visitorPreviewRes.status).toBe(200);
    const visitorPreviewText = await visitorPreviewRes.text();
    const visitorPreview = JSON.parse(visitorPreviewText) as UniverseViewPayload;
    expect(visitorPreview.viewerRole).toBe('visitor');
    expect(visitorPreview.previewMode).toBe('visitor');
    expect(visitorPreview.exhibits.map((e) => e.targetId)).toEqual(['j_pub_coord']);
    expect(visitorPreviewText).not.toContain('绝密私藏照片');
    expect(visitorPreviewText).not.toContain('好友限定影像');
    expect(visitorPreviewText).not.toContain('29.56301');
    expect(visitorPreviewText).not.toContain('106.55155');

    // Owner ?as=friend preview includes public + friends exhibits, NEVER private
    const friendPreview = (await (
      await appFetch('/api/universe/public/alice-cosmos?as=friend', {
        headers: { cookie: alice.cookie },
      })
    ).json()) as UniverseViewPayload;
    expect(friendPreview.exhibits.map((e) => e.targetId).sort()).toEqual(['j_pub_coord', 'm_frd_1']);

    // Non-owner stranger (Charlie) CANNOT spoof ?as=friend
    const charlieView = (await (
      await appFetch('/api/universe/public/alice-cosmos?as=friend', {
        headers: { cookie: charlie.cookie },
      })
    ).json()) as UniverseViewPayload;
    expect(charlieView.viewerRole).toBe('visitor');
    expect(charlieView.previewMode).toBeNull();
    expect(charlieView.exhibits.map((e) => e.targetId)).toEqual(['j_pub_coord']);

    // Guestbook: Bob leaves a note -> Alice hides it -> disappears from public view
    const gbPost = await appFetch('/api/universe/public/alice-cosmos/guestbook', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ kind: 'note', content: '来你的星球踩一脚！', planetLat: 5, planetLon: 10 }),
    });
    expect(gbPost.status).toBe(201);
    const gbEntry = ((await gbPost.json()) as { entry: { id: string } }).entry;

    expect(
      (
        await appFetch(`/api/universe/me/guestbook/${gbEntry.id}`, {
          method: 'PATCH',
          headers: authHeaders(alice),
          body: JSON.stringify({ status: 'hidden' }),
        })
      ).status,
    ).toBe(200);

    const bobAfterHide = (await (
      await appFetch('/api/universe/public/alice-cosmos', { headers: { cookie: bob.cookie } })
    ).json()) as UniverseViewPayload;
    expect(bobAfterHide.guestbook).toHaveLength(0);

    // Block Charlie -> Charlie cannot view planet or post to guestbook
    await appFetch(`/api/social/friends/${charlie.id}/block`, {
      method: 'POST',
      headers: authHeaders(alice, false),
    });
    expect(
      (await appFetch('/api/universe/public/alice-cosmos', { headers: { cookie: charlie.cookie } }))
        .status,
    ).toBe(404);
    expect(
      (
        await appFetch('/api/universe/public/alice-cosmos/guestbook', {
          method: 'POST',
          headers: authHeaders(charlie),
          body: JSON.stringify({ kind: 'note', content: '被屏蔽还想留言' }),
        })
      ).status,
    ).toBe(403);
  });

  it('enforces server-clock time capsule 403 before unlock_at, reveals after unlock_at, and marks deleted refs unavailable', async () => {
    const alice = await createAuthUser('alice_cap', '发件人');
    const bob = await createAuthUser('bob_cap', '收件人');

    await seedMedia('m_cap_ok', alice.id);
    await seedMedia('m_cap_del', alice.id);
    await seedJourney('j_cap_ok', alice.id, 'public', ['m_cap_ok']);

    // Past unlockAt rejected
    expect(
      (
        await appFetch('/api/capsules', {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({
            recipientUserId: bob.id,
            unlockAt: Date.now() - 10_000,
            title: '过去的时间',
            bodyText: '不应该成功',
          }),
        })
      ).status,
    ).toBe(400);

    // Create sealed future capsule
    const futureUnlockAt = Date.now() + 3600_000;
    const createRes = await appFetch('/api/capsules', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        recipientUserId: bob.id,
        unlockAt: futureUnlockAt,
        title: '写给明年的你',
        bodyText: '秘密正文：记得再去看一次银河。',
        linkedRefs: [
          { kind: 'journey', targetId: 'j_cap_ok', label: '银河旅途' },
          { kind: 'media', targetId: 'm_cap_del', label: '稍后删除的照片' },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { capsule: TimeCapsuleRecord }).capsule;
    expect(created.bodyText).toBeNull();
    expect(created.status).toBe('sealed');

    // GET /api/capsules ALWAYS hides bodyText while sealed
    const bobCaps = (await (
      await appFetch('/api/capsules', { headers: { cookie: bob.cookie } })
    ).json()) as { capsules: TimeCapsuleRecord[] };
    expect(bobCaps.capsules).toHaveLength(1);
    expect(bobCaps.capsules[0]!.bodyText).toBeNull();
    expect(bobCaps.capsules[0]!.canOpenNow).toBe(false);

    // Early open strictly returns 403 { error: '尚未到达开启时间', unlockAt }
    const earlyOpenRes = await appFetch(`/api/capsules/${created.id}/open`, {
      method: 'POST',
      headers: authHeaders(bob, false),
    });
    expect(earlyOpenRes.status).toBe(403);
    const earlyJson = (await earlyOpenRes.json()) as { error: string; unlockAt: number };
    expect(earlyJson.error).toBe('尚未到达开启时间');
    expect(earlyJson.unlockAt).toBe(futureUnlockAt);

    // Sender cannot open recipient's capsule
    expect(
      (
        await appFetch(`/api/capsules/${created.id}/open`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(403);

    // Delete linked media & simulate server clock passing unlock_at
    await bindings.DB.prepare('DELETE FROM media WHERE id = ?').bind('m_cap_del').run();
    const pastUnlock = Date.now() - 5000;
    await bindings.DB.prepare('UPDATE time_capsules SET unlock_at = ? WHERE id = ?')
      .bind(pastUnlock, created.id)
      .run();

    // Now Bob opens successfully -> bodyText revealed, deleted ref marked { available: false, href: null }
    const openRes = await appFetch(`/api/capsules/${created.id}/open`, {
      method: 'POST',
      headers: authHeaders(bob, false),
    });
    expect(openRes.status).toBe(200);
    const opened = ((await openRes.json()) as { capsule: TimeCapsuleRecord }).capsule;
    expect(opened.status).toBe('opened');
    expect(opened.openedAt).toBeGreaterThan(0);
    expect(opened.bodyText).toBe('秘密正文：记得再去看一次银河。');

    const journeyRef = opened.linkedRefs.find((r) => r.targetId === 'j_cap_ok');
    const deletedRef = opened.linkedRefs.find((r) => r.targetId === 'm_cap_del');
    expect(journeyRef?.available).toBe(true);
    expect(journeyRef?.href).toBe('/atlas?journey=j_cap_ok');
    expect(deletedRef?.available).toBe(false);
    expect(deletedRef?.href).toBeNull();

    // Sender can revoke another sealed capsule; Bob gets 410 trying to open it
    const cap2Res = await appFetch('/api/capsules', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        recipientUserId: bob.id,
        unlockAt: Date.now() + 600_000,
        title: '可撤回胶囊',
        bodyText: '撤回测试',
      }),
    });
    const cap2 = ((await cap2Res.json()) as { capsule: TimeCapsuleRecord }).capsule;
    expect(
      (
        await appFetch(`/api/capsules/${cap2.id}/revoke`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await appFetch(`/api/capsules/${cap2.id}/open`, {
          method: 'POST',
          headers: authHeaders(bob, false),
        })
      ).status,
    ).toBe(410);
  });

  it('enforces exhibition publish privacy check and synchronizes photo revocation simultaneously across Exhibition, Universe, and Yearbook', async () => {
    const alice = await createAuthUser('alice_sync', '策展人爱丽丝');
    const bob = await createAuthUser('bob_sync', '其他摄影师');

    // Bob has a private photo in a private journey
    await seedMedia('m_bob_priv', bob.id);
    await seedJourney('j_bob_priv', bob.id, 'private', ['m_bob_priv']);

    // Alice has two public journeys with two photos
    await seedMedia('m_star', alice.id);
    await seedMedia('m_keep', alice.id);
    await seedJourney('j_star', alice.id, 'public', ['m_star'], { region: '稻城亚丁' });
    await seedJourney('j_keep', alice.id, 'public', ['m_keep'], { region: '赛里木湖' });

    // Publish privacy check: Alice CANNOT publish Bob's private photo or nonexistent photo in public exhibition
    const badExh1 = await appFetch('/api/exhibitions', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '越权展馆',
        visibility: 'public',
        items: [{ mediaId: 'm_bob_priv', dominantHex: '#112233', wallIndex: 0, story: '', showLocation: false }],
      }),
    });
    expect(badExh1.status).toBe(400);

    const badExh2 = await appFetch('/api/exhibitions', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '缺失展馆',
        visibility: 'public',
        items: [{ mediaId: 'm_nonexistent', dominantHex: '#112233', wallIndex: 0, story: '', showLocation: false }],
      }),
    });
    expect(badExh2.status).toBe(400);

    // 1. Publish public Exhibition containing m_star & m_keep
    const exhCreate = await appFetch('/api/exhibitions', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '星海暗房展',
        subtitle: 'V7.0 联动验证',
        themePreset: 'cosmos',
        visibility: 'public',
        items: [
          { mediaId: 'm_star', dominantHex: '#1e3a5f', wallIndex: 0, story: '银河', showLocation: true },
          { mediaId: 'm_keep', dominantHex: '#2f5d62', wallIndex: 1, story: '蓝冰', showLocation: false },
        ],
      }),
    });
    expect(exhCreate.status).toBe(201);
    const exhData = (await exhCreate.json()) as { exhibition: ExhibitionRecord; shareToken: string };

    // 2. Publish public Universe planet with m_star & m_keep exhibits
    await appFetch('/api/universe/me', { headers: { cookie: alice.cookie } });
    await appFetch('/api/universe/me', {
      method: 'PUT',
      headers: authHeaders(alice),
      body: JSON.stringify({ slug: 'alice-sync-planet', visibility: 'public' }),
    });
    await appFetch('/api/universe/me/exhibits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        sourceKind: 'media',
        targetId: 'm_star',
        label: '星球银河展品',
        visibility: 'public',
      }),
    });
    await appFetch('/api/universe/me/exhibits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        sourceKind: 'media',
        targetId: 'm_keep',
        label: '星球蓝冰展品',
        visibility: 'public',
      }),
    });

    // 3. Publish public Yearbook referencing j_star, j_keep, m_star, m_keep
    const ybCreate = await appFetch('/api/yearbooks', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '2026 年度旅行回忆',
        yearStart: '2026-01-01',
        yearEnd: '2026-12-31',
        visibility: 'public',
        config: {
          journeyIds: ['j_star', 'j_keep'],
          mediaIds: ['m_star', 'm_keep'],
          transportSegments: [{ fromStop: '成都', toStop: '稻城', mode: 'drive' }],
          captions: { m_star: '星河璀璨', m_keep: '冰湖如镜' },
          themeTone: 'deep-cosmos',
        },
      }),
    });
    expect(ybCreate.status).toBe(201);
    const ybData = (await ybCreate.json()) as { yearbook: YearbookRecord; shareToken: string };

    // BEFORE revocation: ALL 3 public endpoints expose both m_star and m_keep
    const [exhBefore, uniBefore, ybBefore] = await Promise.all([
      appFetch(`/api/exhibitions/public/${exhData.shareToken}`).then(
        (r) => r.json() as Promise<{ exhibition: ExhibitionRecord }>,
      ),
      appFetch('/api/universe/public/alice-sync-planet').then(
        (r) => r.json() as Promise<UniverseViewPayload>,
      ),
      appFetch(`/api/yearbooks/public/${ybData.shareToken}`).then(
        (r) => r.json() as Promise<{ yearbook: YearbookRecord; media: Array<{ id: string }> }>,
      ),
    ]);
    expect(exhBefore.exhibition.items.map((i) => i.mediaId)).toEqual(['m_star', 'm_keep']);
    expect(exhBefore.exhibition.items[0]!.locationLabel).toBe('稻城亚丁');
    expect(exhBefore.exhibition.items[1]!.locationLabel).toBeNull(); // showLocation = false
    expect(uniBefore.exhibits.map((e) => e.targetId).sort()).toEqual(['m_keep', 'm_star']);
    expect(ybBefore.yearbook.config.mediaIds).toEqual(['m_star', 'm_keep']);
    expect(ybBefore.yearbook.config.journeyIds).toEqual(['j_star', 'j_keep']);

    // PRIVATIZE j_star -> m_star MUST immediately vanish across Exhibition, Universe, AND Yearbook!
    const jStarRow = await bindings.DB.prepare('SELECT data FROM journeys WHERE id = ?')
      .bind('j_star')
      .first<{ data: string }>();
    const jStarParsed = JSON.parse(jStarRow!.data) as Journey;
    jStarParsed.visibility = 'private';
    await bindings.DB.prepare('UPDATE journeys SET data = ? WHERE id = ?')
      .bind(JSON.stringify(jStarParsed), 'j_star')
      .run();

    const [exhAfterPriv, uniAfterPriv, ybAfterPriv] = await Promise.all([
      appFetch(`/api/exhibitions/public/${exhData.shareToken}`).then(
        (r) => r.json() as Promise<{ exhibition: ExhibitionRecord }>,
      ),
      appFetch('/api/universe/public/alice-sync-planet').then(
        (r) => r.json() as Promise<UniverseViewPayload>,
      ),
      appFetch(`/api/yearbooks/public/${ybData.shareToken}`).then(
        (r) => r.json() as Promise<{ yearbook: YearbookRecord; media: Array<{ id: string }> }>,
      ),
    ]);

    expect(exhAfterPriv.exhibition.items.map((i) => i.mediaId)).toEqual(['m_keep']);
    expect(uniAfterPriv.exhibits.map((e) => e.targetId)).toEqual(['m_keep']);
    expect(ybAfterPriv.yearbook.config.mediaIds).toEqual(['m_keep']);
    expect(ybAfterPriv.yearbook.config.journeyIds).toEqual(['j_keep']);
    expect(ybAfterPriv.yearbook.config.captions['m_star']).toBeUndefined();

    // TRASH m_keep -> m_keep also vanishes simultaneously across all 3 public endpoints!
    await bindings.DB.prepare(
      `INSERT INTO admin_trash (key, kind, record_id, removed_at, data)
       VALUES ('media:m_keep', 'media', 'm_keep', ?, '{}')`,
    )
      .bind(new Date().toISOString())
      .run();

    const [exhAfterTrash, uniAfterTrash, ybAfterTrash] = await Promise.all([
      appFetch(`/api/exhibitions/public/${exhData.shareToken}`).then(
        (r) => r.json() as Promise<{ exhibition: ExhibitionRecord }>,
      ),
      appFetch('/api/universe/public/alice-sync-planet').then(
        (r) => r.json() as Promise<UniverseViewPayload>,
      ),
      appFetch(`/api/yearbooks/public/${ybData.shareToken}`).then(
        (r) => r.json() as Promise<{ yearbook: YearbookRecord }>,
      ),
    ]);
    expect(exhAfterTrash.exhibition.items).toHaveLength(0);
    expect(uniAfterTrash.exhibits).toHaveLength(0);
    expect(ybAfterTrash.yearbook.config.mediaIds).toHaveLength(0);

    // Revoking exhibition & yearbook shares returns 410 immediately
    expect(
      (
        await appFetch(`/api/exhibitions/${exhData.exhibition.id}/revoke`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await appFetch(`/api/yearbooks/${ybData.yearbook.id}/revoke`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);

    expect((await appFetch(`/api/exhibitions/public/${exhData.shareToken}`)).status).toBe(410);
    expect((await appFetch(`/api/yearbooks/public/${ybData.shareToken}`)).status).toBe(410);
  });
});
