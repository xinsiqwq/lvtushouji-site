import { env, SELF } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema } from '../../src/server/db/schema';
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
import { atlasRoutes } from '../../src/server/routes/atlas';
import { plannerRoutes } from '../../src/server/routes/planner';
import { projectsRoutes } from '../../src/server/routes/projects';
import { selectionRoutes } from '../../src/server/routes/selection';
import { tripsRoutes } from '../../src/server/routes/trips';
import { userFeaturesRoutes } from '../../src/server/routes/user-features';
import type { AppBindings, AppVariables } from '../../src/server/types';
import { ApiError } from '../../src/shared/errors';
import type {
  ExpenseSettlementSummary,
  JourneyEditConflictRecord,
  JourneyExpenseRecord,
  MediaRevisitLinkRecord,
  SelectionAlbumPublicResponse,
  SelectionAlbumSummary,
  ShootPlanRecord,
  ShootPlanReport,
  SkyObservationLogRecord,
  TravelPassportSummary,
} from '../../src/shared/v70-contracts';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';

function buildMountedTestApp() {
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

  app.route('/', plannerRoutes);
  app.route('/', selectionRoutes);
  app.route('/', tripsRoutes);
  app.route('/', atlasRoutes);
  app.route('/', userFeaturesRoutes);
  app.route('/', projectsRoutes);

  app.onError(async (error, c) => {
    const known = error instanceof ApiError || error instanceof CloudSecurityError;
    const status = known ? error.status : 500;
    const message = known ? error.message : String(error);
    return c.json({ error: message }, status as 400);
  });

  return app;
}

const mountedApp = buildMountedTestApp();

function callMounted(path: string, init?: RequestInit): Promise<Response> {
  return Promise.resolve(
    mountedApp.fetch(new Request(`${ORIGIN}${path}`, init), env as unknown as AppBindings),
  );
}

async function clearR2(bucket: R2Bucket): Promise<void> {
  const listed = await bucket.list();
  if (listed.objects.length > 0) {
    await bucket.delete(listed.objects.map((o) => o.key));
  }
}

async function setupLegacyAdmin(): Promise<{ cookies: string; csrfToken: string }> {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'v70-track-a2-admin-pass' }),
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

async function createUserSession(
  userId: string,
  username: string,
  displayName: string,
  role: 'user' | 'admin' = 'user',
): Promise<{ userId: string; cookies: string; csrfToken: string }> {
  const now = Date.now();
  const sessionId = `sess_${userId}_${Math.random().toString(16).slice(2, 10)}`;
  const rawToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const tokenHash = await digestHex(rawToken);
  const secret = (env as unknown as AppBindings).SESSION_SECRET;
  const csrfToken = await hmacHex(secret, `csrf:${sessionId}`);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (id, username, username_lower, display_name, avatar_preset, role, status, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'orbit', ?, 'active', '{}', ?, ?)`,
    ).bind(userId, username, username.toLowerCase(), displayName, role, now, now),
    env.DB.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
       VALUES (?, ?, ?, 'test-visitor', 'password', '127.0.0.1', '{}', ?, ?, ?)`,
    ).bind(sessionId, userId, tokenHash, now, now, now + 86_400_000),
  ]);

  return {
    userId,
    cookies: `${USER_SESSION_COOKIE_NAME}=${rawToken}`,
    csrfToken,
  };
}

function authHeaders(auth: { cookies: string; csrfToken: string }, withJson = true): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

function makeJpegSegment(markerByte: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const segLen = payload.byteLength + 2;
  const out = new Uint8Array(2 + segLen);
  out[0] = 0xff;
  out[1] = markerByte;
  out[2] = (segLen >> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(payload, 4);
  return out;
}

function makeSyntheticExifJpeg(secretTag: string): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const chunks = [
    new Uint8Array([0xff, 0xd8]),
    makeJpegSegment(0xe0, enc.encode('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00')),
    makeJpegSegment(0xe1, enc.encode(`Exif\0\0SECRET_GPS_${secretTag}`)),
    makeJpegSegment(0xdb, new Uint8Array([0, 16, 11, 10, 16, 24, 40, 51])),
    makeJpegSegment(0xc0, new Uint8Array([8, 0, 16, 0, 24, 1, 1, 0x11, 0])),
    new Uint8Array([
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
      0xaa, 0xbb, 0xff, 0x00, 0xcc, 0xdd, 0x11, 0x22, 0x33, 0x44,
      0xff, 0xd9,
    ]),
  ];
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

describe('V5.2–V7.0 Stage 2A Worker A2: Planner, Selection, Collab Atlas, Shared Trips, Passport, Sky Logs & Projects', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await clearR2(env.MEDIA);
  });

  it('V5.2 Planner: enforces auth/validation, returns explainable no-window reasons + ICS, supports CRUD, and unlocks first_field_plan', async () => {
    // Unauthenticated rejected 401
    expect((await callMounted('/api/planner/plans')).status).toBe(401);

    const alice = await createUserSession('u_alice', 'alice', '爱丽丝');
    const bob = await createUserSession('u_bob', 'bob', '鲍勃');

    // Invalid terrain mask length (!= 16) -> 400
    const badMaskRes = await callMounted('/api/planner/evaluate', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        lat: 30.05,
        lng: 101.49,
        planDate: '2026-06-15',
        tzOffsetMin: 480,
        config: { sensor: 'ff', focalLengthMm: 24, aperture: 1.8, iso: 3200, ndStops: 0, focusDistanceM: 5, target: 'milky_way' },
        terrainMask: [10, 20, 30],
      }),
    });
    expect(badMaskRes.status).toBe(400);

    // High-latitude Arctic midnight sun -> zero windows + TWILIGHT_NO_DARK reason + ICS respecting shareHideExactCoords
    const arcticRes = await callMounted('/api/planner/evaluate', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '极昼测试计划',
        placeName: '特罗姆瑟',
        lat: 69.65,
        lng: 18.95,
        planDate: '2026-06-21',
        tzOffsetMin: 120,
        config: {
          sensor: 'ff',
          focalLengthMm: 20,
          aperture: 1.8,
          iso: 3200,
          ndStops: 0,
          focusDistanceM: 4,
          target: 'milky_way',
          shareHideExactCoords: true,
        },
        terrainMask: Array(16).fill(0),
        includeIcs: true,
      }),
    });
    expect(arcticRes.status).toBe(200);
    const arcticJson = (await arcticRes.json()) as { report: ShootPlanReport; ics: string };
    expect(arcticJson.report.windows).toHaveLength(0);
    expect(arcticJson.report.blockReasons).toContain('TWILIGHT_NO_DARK');
    expect(arcticJson.ics).toContain('BEGIN:VCALENDAR');
    expect(arcticJson.ics).not.toContain('69.65');

    // Heavy terrain occlusion -> TERRAIN_BLOCKED
    const blockedRes = await callMounted('/api/planner/evaluate', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        lat: 30.05,
        lng: 101.49,
        planDate: '2026-06-15',
        tzOffsetMin: 480,
        config: { sensor: 'ff', focalLengthMm: 24, aperture: 2.0, iso: 3200, ndStops: 0, focusDistanceM: 5, target: 'milky_way' },
        terrainMask: Array(16).fill(85),
      }),
    });
    expect(blockedRes.status).toBe(200);
    const blockedJson = (await blockedRes.json()) as { report: ShootPlanReport };
    expect(blockedJson.report.windows).toHaveLength(0);
    expect(blockedJson.report.blockReasons).toContain('TERRAIN_BLOCKED');

    // Create persisted plan -> 201 + unlocks 'first_field_plan'
    const createRes = await callMounted('/api/planner/plans', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '冷噶措银河拱桥',
        placeName: '贡嘎西坡',
        lat: 29.59,
        lng: 101.72,
        tzOffsetMin: 480,
        planDate: '2026-06-15',
        config: { sensor: 'ff', focalLengthMm: 14, aperture: 1.8, iso: 3200, ndStops: 0, focusDistanceM: 3, target: 'milky_way' },
        terrainMask: Array(16).fill(5),
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      plan: ShootPlanRecord;
      report: ShootPlanReport;
      achievementUnlocked: boolean;
    };
    expect(created.plan.title).toBe('冷噶措银河拱桥');
    expect(created.report.optics.npfSec).toBeGreaterThan(0);
    expect(created.achievementUnlocked).toBe(true);

    const achRow = await env.DB.prepare(
      "SELECT achievement_id FROM user_achievements WHERE user_id = ? AND achievement_id = 'first_field_plan'",
    )
      .bind('u_alice')
      .first<{ achievement_id: string }>();
    expect(achRow?.achievement_id).toBe('first_field_plan');

    // Owner lists plan; Bob sees empty list and gets 403 on PATCH/DELETE
    const aliceList = (await (
      await callMounted('/api/planner/plans', { headers: { cookie: alice.cookies } })
    ).json()) as { plans: ShootPlanRecord[] };
    expect(aliceList.plans).toHaveLength(1);

    const bobList = (await (
      await callMounted('/api/planner/plans', { headers: { cookie: bob.cookies } })
    ).json()) as { plans: ShootPlanRecord[] };
    expect(bobList.plans).toHaveLength(0);

    const bobPatch = await callMounted(`/api/planner/plans/${created.plan.id}`, {
      method: 'PATCH',
      headers: authHeaders(bob),
      body: JSON.stringify({ deviationNote: '篡改' }),
    });
    expect(bobPatch.status).toBe(403);

    const bobDelete = await callMounted(`/api/planner/plans/${created.plan.id}`, {
      method: 'DELETE',
      headers: authHeaders(bob, false),
    });
    expect(bobDelete.status).toBe(403);

    // Seed Alice's own media before linking (P3-7 validates media ownership/readability)
    for (const mid of ['m_01', 'm_02']) {
      await env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          mid,
          JSON.stringify({ id: mid, name: `${mid}.jpg`, mime: 'image/jpeg', kind: 'image', size: 100 }),
          `users/u_alice/media/${mid}/original.jpg`,
          `users/u_alice/media/${mid}/thumb-600.webp`,
          `users/u_alice/media/${mid}/preview-1600.webp`,
          `hash-${mid}`,
          'u_alice',
        )
        .run();
    }

    // Owner patches actualTakenAt, deviationNote, linkedMediaIds, visibility
    const patchRes = await callMounted(`/api/planner/plans/${created.plan.id}`, {
      method: 'PATCH',
      headers: authHeaders(alice),
      body: JSON.stringify({
        actualTakenAt: '2026-06-15T18:30:00Z',
        deviationNote: '晚云延迟 20 分钟散开',
        linkedMediaIds: ['m_01', 'm_02'],
        visibility: 'shared_card',
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { plan: ShootPlanRecord };
    expect(patched.plan.actualTakenAt).toBe('2026-06-15T18:30:00Z');
    expect(patched.plan.deviationNote).toBe('晚云延迟 20 分钟散开');
    expect(patched.plan.linkedMediaIds).toEqual(['m_01', 'm_02']);
    expect(patched.plan.visibility).toBe('shared_card');

    // Owner deletes plan
    const delRes = await callMounted(`/api/planner/plans/${created.plan.id}`, {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(delRes.status).toBe(200);
    expect(
      (await callMounted(`/api/planner/plans/${created.plan.id}`, { headers: { cookie: alice.cookies } })).status,
    ).toBe(404);
  });

  it('V5.2 Selection Album: isolates dual-guest picks, strips GPS, serves preview via ?album= while blocking original (404), exports & unlocks achievement, and revokes instantly', async () => {
    const alice = await createUserSession('u_alice', 'alice', '爱丽丝');

    // Seed 3 album media items (with GPS coords in DB + raw EXIF JPEG) + 1 outside secret photo
    for (const [mid, name] of [
      ['m_sel1', 'DSC001.jpg'],
      ['m_sel2', 'DSC002.jpg'],
      ['m_sel3', 'DSC003.jpg'],
      ['m_outside', 'SECRET.jpg'],
    ] as const) {
      const jpegBytes = makeSyntheticExifJpeg(`ALBUM_${mid}`);
      const key = `users/u_alice/media/${mid}/original.jpg`;
      await env.MEDIA.put(key, jpegBytes);
      await env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          mid,
          JSON.stringify({
            id: mid,
            name,
            url: `/api/files/${mid}?variant=preview`,
            thumbnail: `/api/files/${mid}?variant=thumbnail`,
            preview: `/api/files/${mid}?variant=preview`,
            width: 1600,
            height: 1067,
            kind: 'image',
            mime: 'image/jpeg',
            size: jpegBytes.byteLength,
            takenAt: '2026-10-01T12:00:00Z',
            lat: 30.056789,
            lng: 101.491234,
            confirmed: true,
            caption: `样片 ${mid}`,
            exif: { make: 'Sony', model: 'A7M4', focalLength: '35mm', iso: 400 },
          }),
          key,
          key,
          key,
          `hash-${mid}`,
          'u_alice',
        )
        .run();
    }

    // Create selection album with maxPicks=2 containing m_sel1, m_sel2, m_sel3
    const createRes = await callMounted('/api/selection/albums', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '川西人像初选',
        note: '请选出最多 2 张精修',
        mediaIds: ['m_sel1', 'm_sel2', 'm_sel3'],
        maxPicks: 2,
        expiresInDays: 7,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      album: SelectionAlbumSummary;
      token: string;
      sharePath: string;
    };
    expect(created.token.length).toBeGreaterThanOrEqual(24);

    // Verify plaintext token is NEVER persisted in DB
    const rawAlbumRow = await env.DB.prepare(
      'SELECT token_hash, token_salt, token_lookup FROM gallery_selection_albums WHERE id = ?',
    )
      .bind(created.album.id)
      .first<{ token_hash: string; token_salt: string; token_lookup: string }>();
    expect(rawAlbumRow).not.toBeNull();
    expect(JSON.stringify(rawAlbumRow)).not.toContain(created.token);

    // Public Guest A loads album (NO login cookie!) -> zero GPS leak, only 3 album photos,
    // and receives server-signed visitor-bound guestSessionId (P2-10)
    const extractVisitorCookie = (res: Response): string => {
      const vc = res.headers.getSetCookie().find((c) => c.startsWith('travel_visitor='));
      return vc ? vc.split(';')[0]! : '';
    };

    const pubGetA = await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}`);
    expect(pubGetA.status).toBe(200);
    const guestACookie = extractVisitorCookie(pubGetA);
    expect(guestACookie).toContain('travel_visitor=');
    const pubTextA = await pubGetA.text();
    expect(pubTextA).not.toContain('30.056789');
    expect(pubTextA).not.toContain('101.491234');
    expect(pubTextA).not.toContain('"lat"');
    expect(pubTextA).not.toContain('"lng"');
    expect(pubTextA).not.toContain('m_outside');

    const pubJsonA = JSON.parse(pubTextA) as SelectionAlbumPublicResponse;
    const guestAId = pubJsonA.guestSessionId;
    expect(guestAId).toMatch(/^gs_[0-9a-f]{16}_[0-9a-f]{20}$/);
    expect(pubJsonA.media.map((m) => m.id)).toEqual(['m_sel1', 'm_sel2', 'm_sel3']);
    expect(pubJsonA.media[0]!.preview).toContain(`&album=${encodeURIComponent(created.token)}`);
    expect(pubJsonA.media[0]!.thumbnail).toContain(`&album=${encodeURIComponent(created.token)}`);

    // Forged unsigned guestSessionId -> rejected with 403 (P2-10)
    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: {
            origin: ORIGIN,
            'content-type': 'application/json',
            cookie: guestACookie,
            'x-guest-session-id': 'gs_forged_unsigned_id',
          },
          body: JSON.stringify({ mediaId: 'm_sel1', status: 'pick' }),
        })
      ).status,
    ).toBe(403);

    // File proxy via ?album=: preview/thumbnail succeed (and JPEG EXIF stripped!), original MUST 404, outside photo MUST 404!
    const prevRes = await SELF.fetch(
      `${ORIGIN}/api/files/m_sel1?variant=preview&album=${encodeURIComponent(created.token)}`,
    );
    expect(prevRes.status).toBe(200);
    const prevBytesText = new TextDecoder('latin1').decode(await prevRes.arrayBuffer());
    expect(prevBytesText).not.toContain('SECRET_GPS_ALBUM_m_sel1');

    expect(
      (
        await SELF.fetch(
          `${ORIGIN}/api/files/m_sel1?variant=thumbnail&album=${encodeURIComponent(created.token)}`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(
          `${ORIGIN}/api/files/m_sel1?variant=original&album=${encodeURIComponent(created.token)}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(
          `${ORIGIN}/api/files/m_outside?variant=preview&album=${encodeURIComponent(created.token)}`,
        )
      ).status,
    ).toBe(404);

    // Guest A picks m_sel1 & m_sel2; 3rd pick exceeds maxPicks=2 -> 400; non-album media -> 400; bogus token -> 404
    expect((await callMounted('/api/selection/public/invalid_token_1234567890')).status).toBe(404);

    const guestAWriteHeaders = {
      origin: ORIGIN,
      'content-type': 'application/json',
      cookie: guestACookie,
      'x-guest-session-id': guestAId,
    };

    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: guestAWriteHeaders,
          body: JSON.stringify({
            guestName: '模特A',
            picks: [
              { mediaId: 'm_sel1', status: 'pick', note: '光线最柔和' },
              { mediaId: 'm_sel2', status: 'pick', note: '构图好' },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    // Idempotent remove then re-add of m_sel2 works cleanly
    const removeRes = await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
      method: 'PUT',
      headers: guestAWriteHeaders,
      body: JSON.stringify({ mediaId: 'm_sel2', status: 'remove' }),
    });
    expect(removeRes.status).toBe(200);
    expect(((await removeRes.json()) as { myPicks: Array<{ mediaId: string }> }).myPicks.map((p) => p.mediaId)).toEqual(['m_sel1']);
    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: guestAWriteHeaders,
          body: JSON.stringify({ mediaId: 'm_sel2', status: 'pick', note: '构图好' }),
        })
      ).status,
    ).toBe(200);

    // Exceed maxPicks -> 400
    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: guestAWriteHeaders,
          body: JSON.stringify({ mediaId: 'm_sel3', status: 'pick' }),
        })
      ).status,
    ).toBe(400);

    // Non-album media -> 400
    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: guestAWriteHeaders,
          body: JSON.stringify({ mediaId: 'm_outside', status: 'maybe' }),
        })
      ).status,
    ).toBe(400);

    // Guest B (independent visitor cookie) sees ZERO of Guest A's picks and maintains independent selection
    const pubGetBRes = await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}`);
    expect(pubGetBRes.status).toBe(200);
    const guestBCookie = extractVisitorCookie(pubGetBRes);
    const pubGetB = (await pubGetBRes.json()) as SelectionAlbumPublicResponse;
    const guestBId = pubGetB.guestSessionId;
    expect(pubGetB.myPicks).toEqual([]);
    expect(guestBId).not.toBe(guestAId);

    // Cross-visitor replay: Guest B trying to use Guest A's guestSessionId -> 403 (P2-10)
    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: {
            origin: ORIGIN,
            'content-type': 'application/json',
            cookie: guestBCookie,
            'x-guest-session-id': guestAId,
          },
          body: JSON.stringify({ mediaId: 'm_sel3', status: 'pick' }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/picks`, {
          method: 'PUT',
          headers: {
            origin: ORIGIN,
            'content-type': 'application/json',
            cookie: guestBCookie,
            'x-guest-session-id': guestBId,
          },
          body: JSON.stringify({ mediaId: 'm_sel3', status: 'pick', guestName: '同行B' }),
        })
      ).status,
    ).toBe(200);

    // Guest A submits twice -> notification deduplicated (1 row) AND unlocks first_selection_completed on POST /submit (P3-8)
    const sub1 = await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/submit`, {
      method: 'POST',
      headers: guestAWriteHeaders,
      body: JSON.stringify({ guestName: '模特A' }),
    });
    expect(sub1.status).toBe(200);
    const sub1Json = (await sub1.json()) as { achievementUnlocked?: boolean };
    expect(sub1Json.achievementUnlocked).toBe(true);
    const sub2 = await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}/submit`, {
      method: 'POST',
      headers: guestAWriteHeaders,
      body: JSON.stringify({ guestName: '模特A' }),
    });
    expect(sub2.status).toBe(200);

    const notifCount = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM user_notifications WHERE user_id = 'u_alice' AND kind = 'selection_submitted'",
    ).first<{ cnt: number }>();
    expect(Number(notifCount?.cnt)).toBe(1);

    // Owner exports JSON, CSV, TXT -> read-only GET reports achievementUnlocked without DB write side effects
    const expJsonRes = await callMounted(`/api/selection/albums/${created.album.id}/export?format=json`, {
      headers: { cookie: alice.cookies },
    });
    expect(expJsonRes.status).toBe(200);
    const expJson = (await expJsonRes.json()) as {
      pickedFilenames: string[];
      guests: Array<{ guestSessionId: string; pickCount: number }>;
      achievementUnlocked: boolean;
    };
    expect(expJson.pickedFilenames.sort()).toEqual(['DSC001.jpg', 'DSC002.jpg', 'DSC003.jpg']);
    expect(expJson.guests).toHaveLength(2);
    expect(expJson.achievementUnlocked).toBe(true);

    const expCsvRes = await callMounted(`/api/selection/albums/${created.album.id}/export?format=csv`, {
      headers: { cookie: alice.cookies },
    });
    expect(expCsvRes.status).toBe(200);
    const csvText = await expCsvRes.text();
    expect(csvText).toContain('DSC001.jpg');
    expect(csvText).toContain('模特A');

    const expTxtRes = await callMounted(`/api/selection/albums/${created.album.id}/export?format=txt`, {
      headers: { cookie: alice.cookies },
    });
    expect(expTxtRes.status).toBe(200);
    const txtText = await expTxtRes.text();
    expect(txtText).toContain('DSC001.jpg');
    expect(txtText).toContain('DSC003.jpg');

    const edited = await callMounted(`/api/selection/public/${created.token}/picks`, {
      method: 'PUT', headers: guestAWriteHeaders,
      body: JSON.stringify({ mediaId: 'm_sel1', status: 'maybe' }),
    });
    expect(edited.status).toBe(200);
    const draft = await edited.json() as { myPicks: Array<{ submittedAt: string | null }> };
    expect(draft.myPicks.every((pick) => pick.submittedAt === null)).toBe(true);
    await env.DB.prepare(`CREATE TRIGGER fail_selection_notice BEFORE INSERT ON user_notifications
      WHEN NEW.kind='selection_submitted' BEGIN SELECT RAISE(ABORT, 'test notification failure'); END`).run();
    try {
      const committed = await callMounted(`/api/selection/public/${created.token}/submit`, {
        method: 'POST', headers: guestAWriteHeaders, body: '{}',
      });
      expect(committed.status).toBe(200);
      expect(await committed.json()).toMatchObject({ ok: true, notificationInserted: false });
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_selection_notice').run();
    }
    const revised = await callMounted(`/api/selection/public/${created.token}/submit`, {
      method: 'POST', headers: guestAWriteHeaders, body: '{}',
    });
    expect(revised.status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) FROM user_notifications WHERE kind='selection_submitted'").first('COUNT(*)')).toBe(2);
    const reduced = await callMounted(`/api/selection/albums/${created.album.id}`, {
      method: 'PATCH', headers: authHeaders(alice), body: JSON.stringify({ mediaIds: ['m_sel1', 'm_sel3'] }),
    });
    expect(reduced.status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM gallery_selection_picks WHERE media_id='m_sel2'").first()).toBeNull();

    // Revoke album -> public endpoints immediately return 410 and /api/files returns 404!
    const revokeRes = await callMounted(`/api/selection/albums/${created.album.id}/revoke`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({}),
    });
    expect(revokeRes.status).toBe(200);

    expect(
      (await callMounted(`/api/selection/public/${encodeURIComponent(created.token)}`)).status,
    ).toBe(410);
    expect(
      (
        await SELF.fetch(
          `${ORIGIN}/api/files/m_sel1?variant=preview&album=${encodeURIComponent(created.token)}`,
        )
      ).status,
    ).toBe(404);
  });

  it('V5.3 Atlas Collaboration Matrix: enforces owner/collaborator/friend isolation, member R2 prefix & quota, legacy owner_id="", and immediate ETag/file invalidation on revoke via SELF.fetch', async () => {
    const admin = await setupLegacyAdmin();
    const alice = await createUserSession('u_alice', 'alice', '爱丽丝');
    const bob = await createUserSession('u_bob', 'bob', '鲍勃');
    const charlie = await createUserSession('u_charlie', 'charlie', '查理');

    // Establish accepted friendship between Alice and Charlie (friendships must NEVER grant private journey access!)
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO user_relationships (user_a, user_b, requester_id, status, created_at, updated_at)
       VALUES ('u_alice', 'u_charlie', 'u_alice', 'accepted', ?, ?)`,
    )
      .bind(nowIso, nowIso)
      .run();

    // Legacy admin creates private journey & media (owner_id = '')
    const adminForm = new FormData();
    adminForm.append('files', new Blob([makeSyntheticExifJpeg('LEGACY_ADMIN')], { type: 'image/jpeg' }), 'legacy-admin.jpg');
    const adminUpload = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: authHeaders(admin, false),
      body: adminForm,
    });
    expect(adminUpload.status).toBe(201);
    const adminMediaId = ((await adminUpload.json()) as { media: Array<{ id: string }> }).media[0]!.id;
    const adminMediaRow = await env.DB.prepare('SELECT owner_id, original FROM media WHERE id = ?')
      .bind(adminMediaId)
      .first<{ owner_id: string; original: string }>();
    expect(adminMediaRow?.owner_id).toBe('');
    expect(adminMediaRow?.original.startsWith('atlas/')).toBe(true);

    const adminJourneyRes = await SELF.fetch(`${ORIGIN}/api/journeys`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        id: 'j_legacy_priv',
        title: '站主私密档案',
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        visibility: 'private',
        coverId: adminMediaId,
        stops: [],
      }),
    });
    expect(adminJourneyRes.status).toBe(200);

    // Regular user Alice cannot read/edit/delete legacy admin's private journey or media
    expect(
      (await SELF.fetch(`${ORIGIN}/api/journeys/j_legacy_priv`, { headers: { cookie: alice.cookies } })).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/media/${adminMediaId}`, {
          method: 'DELETE',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(403);

    // Alice uploads her own photo -> stored under users/u_alice/media/...
    const aliceForm = new FormData();
    aliceForm.append('files', new Blob([makeSyntheticExifJpeg('ALICE_OWN')], { type: 'image/jpeg' }), 'alice-own.jpg');
    const aliceUpRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: authHeaders(alice, false),
      body: aliceForm,
    });
    expect(aliceUpRes.status).toBe(201);
    const aliceMediaId = ((await aliceUpRes.json()) as { media: Array<{ id: string }> }).media[0]!.id;
    const aliceMediaRow = await env.DB.prepare('SELECT owner_id, original FROM media WHERE id = ?')
      .bind(aliceMediaId)
      .first<{ owner_id: string; original: string }>();
    expect(aliceMediaRow?.owner_id).toBe('u_alice');
    expect(aliceMediaRow?.original.startsWith('users/u_alice/media/')).toBe(true);

    // Alice creates private journey j_collab
    const createCollabRes = await SELF.fetch(`${ORIGIN}/api/journeys`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        id: 'j_collab',
        title: '新疆伊犁协作旅途',
        startDate: '2026-09-01',
        endDate: '2026-09-04',
        visibility: 'private',
        coverId: aliceMediaId,
        stops: [
          {
            id: 'st_1',
            name: '赛里木湖',
            region: '新疆',
            lat: 44.6,
            lng: 81.18,
            date: '2026-09-01',
            note: '初到湖畔',
            mediaIds: [aliceMediaId],
          },
        ],
      }),
    });
    expect(createCollabRes.status).toBe(200);

    // Friend Charlie MUST NOT see Alice's private journey or media
    expect(
      (await SELF.fetch(`${ORIGIN}/api/journeys/j_collab`, { headers: { cookie: charlie.cookies } })).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/files/${aliceMediaId}?variant=preview`, {
          headers: { cookie: charlie.cookies },
        })
      ).status,
    ).toBe(404);

    // Alice invites Bob as collaborator -> notification + first_collab_trip achievement
    const inviteRes = await SELF.fetch(`${ORIGIN}/api/journeys/j_collab/members`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ username: 'bob', role: 'collaborator' }),
    });
    expect(inviteRes.status).toBe(201);

    const inviteNotif = await env.DB.prepare(
      "SELECT kind FROM user_notifications WHERE user_id = 'u_bob' AND kind = 'journey_invite'",
    ).first<{ kind: string }>();
    expect(inviteNotif?.kind).toBe('journey_invite');

    const collabAch = await env.DB.prepare(
      "SELECT achievement_id FROM user_achievements WHERE user_id = 'u_alice' AND achievement_id = 'first_collab_trip'",
    ).first<{ achievement_id: string }>();
    expect(collabAch?.achievement_id).toBe('first_collab_trip');

    // Bob uploads own draft media (users/u_bob/media/...) and enforces quota cap (507)
    const bobForm = new FormData();
    bobForm.append('files', new Blob([makeSyntheticExifJpeg('BOB_DRAFT')], { type: 'image/jpeg' }), 'bob-draft.jpg');
    const bobUpRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: authHeaders(bob, false),
      body: bobForm,
    });
    expect(bobUpRes.status).toBe(201);
    const bobMediaId = ((await bobUpRes.json()) as { media: Array<{ id: string }> }).media[0]!.id;
    const bobRow = await env.DB.prepare('SELECT owner_id, original FROM media WHERE id = ?')
      .bind(bobMediaId)
      .first<{ owner_id: string; original: string }>();
    expect(bobRow?.owner_id).toBe('u_bob');
    expect(bobRow?.original.startsWith('users/u_bob/media/')).toBe(true);

    // Enforce Bob's net storage quota override -> 507 on next upload while admin still uploads 201!
    await env.DB.prepare(
      `INSERT INTO user_quota_overrides (user_id, max_net_bytes, max_monthly_upload_bytes, max_monthly_api, updated_at)
       VALUES ('u_bob', 10, 10, 5000, ?)`,
    )
      .bind(nowIso)
      .run();
    const bobOverForm = new FormData();
    bobOverForm.append('files', new Blob([makeSyntheticExifJpeg('BOB_OVER')], { type: 'image/jpeg' }), 'over.jpg');
    const bobOverRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: authHeaders(bob, false),
      body: bobOverForm,
    });
    expect(bobOverRes.status).toBe(507);

    // Bob can read j_collab in /api/library (capture ETag), view Alice's preview (200), but NOT original (404)
    const bobLib1 = await SELF.fetch(`${ORIGIN}/api/library`, { headers: { cookie: bob.cookies } });
    expect(bobLib1.status).toBe(200);
    const bobEtag1 = bobLib1.headers.get('etag')!;
    const bobLib1Json = (await bobLib1.json()) as { journeys: Array<{ id: string }> };
    expect(bobLib1Json.journeys.map((j) => j.id)).toContain('j_collab');

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/files/${aliceMediaId}?variant=preview`, {
          headers: { cookie: bob.cookies },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/files/${aliceMediaId}?variant=original`, {
          headers: { cookie: bob.cookies },
        })
      ).status,
    ).toBe(404);

    // Bob adds a stop with his own media -> 200 (version increments from 1 -> 2)
    const bobEditRes = await SELF.fetch(`${ORIGIN}/api/journeys/j_collab`, {
      method: 'PATCH',
      headers: authHeaders(bob),
      body: JSON.stringify({
        baseVersion: 1,
        stops: [
          {
            id: 'st_1',
            name: '赛里木湖',
            region: '新疆',
            lat: 44.6,
            lng: 81.18,
            date: '2026-09-01',
            note: '初到湖畔',
            mediaIds: [aliceMediaId],
          },
          {
            id: 'st_2',
            name: '果子沟大桥',
            region: '新疆',
            lat: 44.47,
            lng: 81.15,
            date: '2026-09-02',
            note: 'Bob 补充的机位',
            mediaIds: [bobMediaId],
          },
        ],
      }),
    });
    expect(bobEditRes.status).toBe(200);
    expect(((await bobEditRes.json()) as { version: number }).version).toBe(2);

    // Bob CANNOT publish journey, delete journey, or delete Alice's media -> 403
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_collab`, {
          method: 'PATCH',
          headers: authHeaders(bob),
          body: JSON.stringify({ visibility: 'public' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_collab`, {
          method: 'DELETE',
          headers: authHeaders(bob, false),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/media/${aliceMediaId}`, {
          method: 'DELETE',
          headers: authHeaders(bob, false),
        })
      ).status,
    ).toBe(403);

    // List journey members returns Bob
    const membersRes = await SELF.fetch(`${ORIGIN}/api/journeys/j_collab/members`, {
      headers: { cookie: alice.cookies },
    });
    expect(membersRes.status).toBe(200);
    expect(
      ((await membersRes.json()) as { members: Array<{ userId: string; role: string }> }).members,
    ).toMatchObject([{ userId: 'u_bob', role: 'collaborator' }]);

    // Alice revokes Bob -> immediate ETag invalidation (200 not 304) + 404 on journey & Alice's media!
    const revokeRes = await SELF.fetch(`${ORIGIN}/api/journeys/j_collab/members/u_bob`, {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(revokeRes.status).toBe(200);

    const bobLibAfter = await SELF.fetch(`${ORIGIN}/api/library`, {
      headers: { cookie: bob.cookies, 'if-none-match': bobEtag1 },
    });
    expect(bobLibAfter.status).toBe(200);
    expect(bobLibAfter.headers.get('etag')).not.toBe(bobEtag1);
    const bobLibAfterJson = (await bobLibAfter.json()) as { journeys: Array<{ id: string }> };
    expect(bobLibAfterJson.journeys.map((j) => j.id)).not.toContain('j_collab');

    expect(
      (await SELF.fetch(`${ORIGIN}/api/journeys/j_collab`, { headers: { cookie: bob.cookies } })).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/files/${aliceMediaId}?variant=preview`, {
          headers: { cookie: bob.cookies },
        })
      ).status,
    ).toBe(404);
  });

  it('V7.0 Shared Trips, AA vs Private Expense Isolation, Conflict Preservation/Resolution, Passport (null elevation), Revisits, Sky Logs & Project Visibility', async () => {
    const admin = await setupLegacyAdmin();
    const alice = await createUserSession('u_alice', 'alice', '爱丽丝');
    const bob = await createUserSession('u_bob', 'bob', '鲍勃');
    const charlie = await createUserSession('u_charlie', 'charlie', '查理');
    const nowIso = new Date().toISOString();

    // Seed two photos for Alice (no elevation metadata)
    for (const [mid, takenAt] of [
      ['m_rev_old', '2024-10-02T08:00:00Z'],
      ['m_rev_new', '2026-10-02T08:00:00Z'],
    ] as const) {
      await env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          mid,
          JSON.stringify({
            id: mid,
            name: `${mid}.jpg`,
            url: `/api/files/${mid}?variant=preview`,
            thumbnail: `/api/files/${mid}?variant=thumbnail`,
            preview: `/api/files/${mid}?variant=preview`,
            width: 1200,
            height: 800,
            kind: 'image',
            mime: 'image/jpeg',
            size: 1000,
            takenAt,
            lat: 30.05,
            lng: 101.49,
            confirmed: true,
            caption: mid,
          }),
          `users/u_alice/media/${mid}/original.jpg`,
          `users/u_alice/media/${mid}/thumb.webp`,
          `users/u_alice/media/${mid}/preview.webp`,
          `hash-${mid}`,
          'u_alice',
        )
        .run();
    }

    // Create Alice's public journey (with 2 distant stops, NO elevation metadata) + private journey
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({
            id: 'j_trip_pub',
            title: '川西双人自驾',
            startDate: '2026-10-01',
            endDate: '2026-10-03',
            visibility: 'public',
            coverId: 'm_rev_old',
            stops: [
              {
                id: 'stop_cd',
                name: '成都',
                region: '四川',
                lat: 30.57,
                lng: 104.06,
                date: '2026-10-01',
                note: '出发',
                mediaIds: ['m_rev_old'],
              },
              {
                id: 'stop_xdq',
                name: '新都桥',
                region: '甘孜',
                lat: 30.05,
                lng: 101.49,
                date: '2026-10-02',
                note: '秋日营地',
                mediaIds: ['m_rev_new'],
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({
            id: 'j_trip_priv',
            title: '私密踩点草稿',
            startDate: '2026-10-10',
            endDate: '2026-10-11',
            visibility: 'private',
            stops: [],
          }),
        })
      ).status,
    ).toBe(200);

    // Add Bob as collaborator on j_trip_pub
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_trip_pub/members`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ userId: 'u_bob', role: 'collaborator' }),
        })
      ).status,
    ).toBe(201);

    // Non-collaborator Charlie gets 403 on expenses
    expect(
      (
        await callMounted('/api/trips/j_trip_pub/expenses', {
          headers: { cookie: charlie.cookies },
        })
      ).status,
    ).toBe(403);

    // 1. Alice adds shared lodging 60000 cents (equal split Alice & Bob -> 30000 each)
    const exp1Res = await callMounted('/api/trips/j_trip_pub/expenses', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '民宿两晚',
        category: 'lodging',
        amountCents: 60000,
        currency: 'CNY',
        splitMode: 'equal',
        spentAt: '2026-10-01',
      }),
    });
    expect(exp1Res.status).toBe(201);
    const exp1 = ((await exp1Res.json()) as { expense: JourneyExpenseRecord }).expense;

    // 2. Bob adds shared food 20000 cents (custom split Alice 12000 / Bob 8000)
    const exp2Res = await callMounted('/api/trips/j_trip_pub/expenses', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({
        title: '藏餐晚餐',
        category: 'food',
        amountCents: 20000,
        currency: 'CNY',
        splitMode: 'custom',
        splits: { u_alice: 12000, u_bob: 8000 },
        spentAt: '2026-10-02',
      }),
    });
    expect(exp2Res.status).toBe(201);
    const exp2 = ((await exp2Res.json()) as { expense: JourneyExpenseRecord }).expense;

    // 3. Bob adds PRIVATE souvenir 99900 cents -> MUST be hidden from Alice AND excluded from AA!
    const privExpRes = await callMounted('/api/trips/j_trip_pub/expenses', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({
        title: '给家人的私密礼物',
        category: 'other',
        amountCents: 99900,
        isPrivate: true,
        spentAt: '2026-10-02',
      }),
    });
    expect(privExpRes.status).toBe(201);
    const privExp = ((await privExpRes.json()) as { expense: JourneyExpenseRecord }).expense;
    expect(privExp.isPrivate).toBe(true);
    expect(privExp.splitMode).toBe('personal');

    // Alice checks ledger: zero visibility of Bob's private item, exact AA settlement (Bob -> Alice 18000)
    const aliceLedger = (await (
      await callMounted('/api/trips/j_trip_pub/expenses', { headers: { cookie: alice.cookies } })
    ).json()) as { expenses: JourneyExpenseRecord[]; summary: ExpenseSettlementSummary };
    expect(aliceLedger.expenses).toHaveLength(2);
    expect(aliceLedger.expenses.some((e) => e.id === privExp.id)).toBe(false);
    expect(aliceLedger.summary.sharedTotalCents).toBe(80000);
    expect(aliceLedger.summary.personalTotalCents).toBe(0);
    expect(aliceLedger.summary.transfers).toHaveLength(1);
    expect(aliceLedger.summary.transfers[0]).toMatchObject({
      fromUserId: 'u_bob',
      toUserId: 'u_alice',
      amountCents: 18000,
    });

    // Bob checks ledger: sees his private item in personalTotalCents, shared AA unchanged!
    const bobLedger = (await (
      await callMounted('/api/trips/j_trip_pub/expenses', { headers: { cookie: bob.cookies } })
    ).json()) as { expenses: JourneyExpenseRecord[]; summary: ExpenseSettlementSummary };
    expect(bobLedger.expenses).toHaveLength(3);
    expect(bobLedger.summary.sharedTotalCents).toBe(80000);
    expect(bobLedger.summary.personalTotalCents).toBe(99900);
    expect(bobLedger.summary.transfers[0]!.amountCents).toBe(18000);

    // Alice cannot modify or delete Bob's private expense -> 404
    expect(
      (
        await callMounted(`/api/trips/j_trip_pub/expenses/${privExp.id}`, {
          method: 'DELETE',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(404);

    // P1-26: Collaborator Bob CANNOT modify Alice's expense (creator/owner/admin only -> 403),
    // and journey owner Alice CANNOT toggle isPrivate on Bob's expense (creator-only -> 403)
    expect(
      (
        await callMounted(`/api/trips/j_trip_pub/expenses/${exp1.id}`, {
          method: 'PATCH',
          headers: authHeaders(bob),
          body: JSON.stringify({ title: '越权篡改民宿账单', baseVersion: 1 }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await callMounted(`/api/trips/j_trip_pub/expenses/${exp2.id}`, {
          method: 'PATCH',
          headers: authHeaders(alice),
          body: JSON.stringify({ isPrivate: true, baseVersion: 1 }),
        })
      ).status,
    ).toBe(403);

    // Optimistic-lock conflict on expense: Owner Alice updates Bob's exp2 v1 -> v2, Creator Bob submits stale baseVersion=1 -> 409!
    const alicePatchExp = await callMounted(`/api/trips/j_trip_pub/expenses/${exp2.id}`, {
      method: 'PATCH',
      headers: authHeaders(alice),
      body: JSON.stringify({ title: '藏餐晚餐（含酥油茶）', baseVersion: 1 }),
    });
    expect(alicePatchExp.status).toBe(200);

    const bobStaleExp = await callMounted(`/api/trips/j_trip_pub/expenses/${exp2.id}`, {
      method: 'PATCH',
      headers: authHeaders(bob),
      body: JSON.stringify({ title: '藏餐晚餐（含甜茶）', amountCents: 22000, splitMode: 'equal', baseVersion: 1 }),
    });
    expect(bobStaleExp.status).toBe(409);
    const expConflictPayload = (await bobStaleExp.json()) as {
      currentVersion: number;
      conflict: JourneyEditConflictRecord;
    };
    expect(expConflictPayload.currentVersion).toBe(2);
    expect(expConflictPayload.conflict.entityKind).toBe('expense');
    expect(expConflictPayload.conflict.localPayload.title).toBe('藏餐晚餐（含甜茶）');
    expect(expConflictPayload.conflict.remotePayload.title).toBe('藏餐晚餐（含酥油茶）');

    // Optimistic-lock conflict on journey: Alice updates v1 -> v2, Bob submits stale baseVersion=1 -> 409!
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_trip_pub`, {
          method: 'PATCH',
          headers: authHeaders(alice),
          body: JSON.stringify({ subtitle: 'Alice 最新副标题', baseVersion: 1 }),
        })
      ).status,
    ).toBe(200);

    const bobStaleJourney = await SELF.fetch(`${ORIGIN}/api/journeys/j_trip_pub`, {
      method: 'PATCH',
      headers: authHeaders(bob),
      body: JSON.stringify({ subtitle: 'Bob 离线副标题', baseVersion: 1 }),
    });
    expect(bobStaleJourney.status).toBe(409);
    const journeyConflict = ((await bobStaleJourney.json()) as { conflict: JourneyEditConflictRecord }).conflict;
    expect(journeyConflict.entityKind).toBe('stop');

    // List unresolved conflicts -> 2 conflicts
    const confList = (await (
      await callMounted('/api/trips/j_trip_pub/conflicts', { headers: { cookie: alice.cookies } })
    ).json()) as { conflicts: JourneyEditConflictRecord[] };
    expect(confList.conflicts).toHaveLength(2);

    const staleOwnerEdit = await callMounted(`/api/trips/j_trip_pub/expenses/${exp1.id}`, {
      method: 'PATCH', headers: authHeaders(alice), body: JSON.stringify({ baseVersion: 0, title: '旧标题' }),
    });
    expect(staleOwnerEdit.status).toBe(409);
    const ownerConflict = (await staleOwnerEdit.json() as { conflict: JourneyEditConflictRecord }).conflict;
    const closeOwnerEdit = (headers: HeadersInit) => callMounted(
      `/api/trips/j_trip_pub/conflicts/${ownerConflict.id}/resolve`,
      { method: 'POST', headers, body: JSON.stringify({ resolution: 'remote' }) },
    );
    expect((await closeOwnerEdit(authHeaders(bob))).status).toBe(403);
    const closes = await Promise.all([closeOwnerEdit(authHeaders(alice)), closeOwnerEdit(authHeaders(alice))]);
    expect(closes.map((r) => r.status).sort()).toEqual([200, 409]);

    // Resolve expense conflict with 'merged', journey conflict with 'local'
    const resolveExp = await callMounted(
      `/api/trips/j_trip_pub/conflicts/${expConflictPayload.conflict.id}/resolve`,
      {
        method: 'POST',
        headers: authHeaders(alice),
        body: JSON.stringify({
          resolution: 'merged',
          mergedPayload: { title: '民宿两晚（含早餐与停车）', amountCents: 62000, splitMode: 'equal' },
        }),
      },
    );
    expect(resolveExp.status).toBe(200);
    expect(((await resolveExp.json()) as { conflict: JourneyEditConflictRecord }).conflict.resolvedAt).toBeTruthy();

    // Resolving same conflict twice -> 409
    expect(
      (
        await callMounted(
          `/api/trips/j_trip_pub/conflicts/${expConflictPayload.conflict.id}/resolve`,
          {
            method: 'POST',
            headers: authHeaders(alice),
            body: JSON.stringify({ resolution: 'remote' }),
          },
        )
      ).status,
    ).toBe(409);

    // Collaborator cannot escalate visibility via conflict merge -> 403
    expect(
      (
        await callMounted(`/api/trips/j_trip_pub/conflicts/${journeyConflict.id}/resolve`, {
          method: 'POST',
          headers: authHeaders(bob),
          body: JSON.stringify({
            resolution: 'merged',
            mergedPayload: { visibility: 'private' },
          }),
        })
      ).status,
    ).toBe(403);

    const resolveJourney = await callMounted(
      `/api/trips/j_trip_pub/conflicts/${journeyConflict.id}/resolve`,
      {
        method: 'POST',
        headers: authHeaders(alice),
        body: JSON.stringify({ resolution: 'local' }),
      },
    );
    expect(resolveJourney.status).toBe(200);

    const updatedJourney = (await (
      await SELF.fetch(`${ORIGIN}/api/journeys/j_trip_pub`, { headers: { cookie: alice.cookies } })
    ).json()) as { journey: { subtitle: string } };
    expect(updatedJourney.journey.subtitle).toBe('Bob 离线副标题');

    // Revisit link CRUD + Travel Passport aggregation (strictly highestElevationM === null without elevation source!)
    const badSelfRev = await callMounted('/api/trips/j_trip_pub/revisits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ stopId: 'stop_xdq', mediaAId: 'm_rev_old', mediaBId: 'm_rev_old' }),
    });
    expect(badSelfRev.status).toBe(400);

    const createRev = await callMounted('/api/trips/j_trip_pub/revisits', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        stopId: 'stop_xdq',
        mediaAId: 'm_rev_new',
        mediaBId: 'm_rev_old',
        note: '时隔两年重访新都桥',
      }),
    });
    expect(createRev.status).toBe(201);
    const createdRev = ((await createRev.json()) as { revisit: MediaRevisitLinkRecord }).revisit;

    const passportRes = await callMounted('/api/passport');
    expect(passportRes.status).toBe(200);
    const passport = (await passportRes.json()) as TravelPassportSummary;
    expect(passport.totalJourneys).toBe(1); // Only public journey for anonymous visitor
    expect(passport.totalStops).toBe(2);
    expect(passport.totalPhotos).toBe(2);
    expect(passport.totalTravelDays).toBe(3);
    expect(passport.totalDistanceKm).toBeGreaterThan(200);
    expect(passport.farthestDistanceKm).toBeGreaterThan(200);
    expect(passport.farthestStopName).toBe('新都桥');
    // CRITICAL: strictly null when no authentic elevation source exists (NEVER fabricate 0!)
    expect(passport.highestElevationM).toBeNull();
    expect(passport.highestElevationStopName).toBeNull();
    expect(passport.revisits).toHaveLength(1);
    expect(passport.revisits[0]!.beforeMediaId).toBe('m_rev_old');
    expect(passport.revisits[0]!.afterMediaId).toBe('m_rev_new');

    // When explicit authentic elevationM metadata IS recorded on a stop, Passport reflects exact meters
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_trip_pub`, {
          method: 'PATCH',
          headers: authHeaders(alice),
          body: JSON.stringify({
            stops: [
              {
                id: 'stop_cd',
                name: '成都',
                region: '四川',
                lat: 30.57,
                lng: 104.06,
                date: '2026-10-01',
                note: '出发',
                mediaIds: ['m_rev_old'],
              },
              {
                id: 'stop_xdq',
                name: '新都桥',
                region: '甘孜',
                lat: 30.05,
                lng: 101.49,
                date: '2026-10-02',
                note: '秋日营地',
                mediaIds: ['m_rev_new'],
                elevationM: 3460,
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);
    const passportWithElev = (await (await callMounted('/api/passport')).json()) as TravelPassportSummary;
    expect(passportWithElev.highestElevationM).toBe(3460);
    expect(passportWithElev.highestElevationStopName).toBe('新都桥');

    // Delete revisit link
    expect(
      (
        await callMounted(`/api/trips/j_trip_pub/revisits/${createdRev.id}`, {
          method: 'DELETE',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);

    // Sky observation logs via SELF.fetch
    expect((await SELF.fetch(`${ORIGIN}/api/user/sky-logs`)).status).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/user/sky-logs`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ lat: 30.05, lng: 101.49, seeingRating: 6 }),
        })
      ).status,
    ).toBe(400);

    const skyLogRes = await SELF.fetch(`${ORIGIN}/api/user/sky-logs`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        lat: 30.05,
        lng: 101.49,
        yaw: 185,
        pitch: 24,
        fov: 55,
        targetName: 'M31 仙女座星系',
        seeingRating: 5,
        note: '高海拔极通透',
        linkedMediaIds: ['m_rev_new'],
      }),
    });
    expect(skyLogRes.status).toBe(201);
    const skyLogJson = (await skyLogRes.json()) as {
      log: SkyObservationLogRecord;
      achievementUnlocked: boolean;
    };
    expect(skyLogJson.log.seeingRating).toBe(5);
    expect(skyLogJson.achievementUnlocked).toBe(true);

    const listSkyLogs = (await (
      await SELF.fetch(`${ORIGIN}/api/user/sky-logs`, { headers: { cookie: alice.cookies } })
    ).json()) as { logs: SkyObservationLogRecord[] };
    expect(listSkyLogs.logs).toHaveLength(1);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/user/sky-logs/${skyLogJson.log.id}`, {
          method: 'DELETE',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);

    // Projects public showcase visibility check via SELF.fetch
    await env.DB.prepare(
      `INSERT INTO exhibitions (id, owner_user_id, title, visibility, share_token_lookup, created_at, updated_at)
       VALUES ('ex_priv', '', '私密展馆', 'private', 'lookup_ex_priv', ?, ?)`,
    )
      .bind(nowIso, nowIso)
      .run();

    // Linking private journey -> 400
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/projects`, {
          method: 'POST',
          headers: authHeaders(admin),
          body: JSON.stringify({
            title: '错误关联私密旅程',
            status: 'published',
            links: [{ label: '查看私密旅程', href: '/atlas?journey=j_trip_priv', kind: 'demo' }],
          }),
        })
      ).status,
    ).toBe(400);

    // Linking private selection album -> 400
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/projects`, {
          method: 'POST',
          headers: authHeaders(admin),
          body: JSON.stringify({
            title: '错误关联选片链接',
            status: 'published',
            links: [{ label: '选片', href: '/selection/abcdef1234567890abcd', kind: 'demo' }],
          }),
        })
      ).status,
    ).toBe(400);

    // Linking private exhibition -> 400
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/projects`, {
          method: 'POST',
          headers: authHeaders(admin),
          body: JSON.stringify({
            title: '错误关联私密展馆',
            status: 'published',
            links: [{ label: '展馆', href: '/exhibition/ex_priv', kind: 'demo' }],
          }),
        })
      ).status,
    ).toBe(400);

    // Linking PUBLIC journey -> 200
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/projects`, {
          method: 'POST',
          headers: authHeaders(admin),
          body: JSON.stringify({
            title: '川西影像专题',
            status: 'published',
            links: [{ label: '查看公开旅程', href: '/atlas?journey=j_trip_pub', kind: 'demo' }],
          }),
        })
      ).status,
    ).toBe(200);
  });
});
