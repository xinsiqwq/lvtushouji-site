import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  fetchCachedJson,
  getCachedSnapshot,
  invalidateLibraryAndAuthzCaches,
} from '../../src/client/lib/data-cache';
import {
  buildOfflinePlanKey,
  clearOfflinePlansForUser,
  listOfflinePlans,
  purgeOtherUsersOfflinePlans,
  removeOfflinePlan,
  saveOfflinePlan,
  type OfflineShootPlanInput,
} from '../../src/client/lib/offline-plans-db';
import {
  clearOfflineQueueForUser,
  enqueueOfflineEdit,
  listOfflineEdits,
  purgeOtherUsersOfflineQueues,
  replayOfflineQueue,
} from '../../src/client/lib/offline-trip-queue';
import type { AppBindings } from '../../src/server/types';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
} from '../../src/shared/types';
import type { TravelPassportSummary } from '../../src/shared/v70-contracts';
import authContextSource from '../../src/client/lib/auth-context.tsx?raw';
import topNavSource from '../../src/client/components/TopNav.tsx?raw';
import passportViewSource from '../../src/client/features/atlas/TravelPassportView.tsx?raw';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const textEncoder = new TextEncoder();

function mergeCookieHeader(existing: string, setCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const part of existing.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  for (const raw of setCookies) {
    const nv = raw.split(';')[0]?.trim() || '';
    const eq = nv.indexOf('=');
    if (eq <= 0) continue;
    const name = nv.slice(0, eq);
    const val = nv.slice(eq + 1);
    if (raw.includes('Max-Age=0') || val === '') jar.delete(name);
    else jar.set(name, val);
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function solvePowSync(nonce: string, difficulty: number): string {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? 0xff << (8 - remBits) : 0;

  for (let i = 0; i < 400_000; i += 1) {
    const candidate = i.toString(36);
    const hasher = createSha256Hasher();
    hasher.update(textEncoder.encode(`${nonce}:${candidate}`));
    const hex = hasher.digestHex();
    let ok = true;
    for (let b = 0; b < fullBytes; b += 1) {
      if (hex.slice(b * 2, b * 2 + 2) !== '00') {
        ok = false;
        break;
      }
    }
    if (ok && remBits > 0) {
      const byteVal = Number.parseInt(hex.slice(fullBytes * 2, fullBytes * 2 + 2), 16);
      if ((byteVal & mask) !== 0) ok = false;
    }
    if (ok) return candidate;
  }
  throw new Error('PoW solve failed');
}

async function enableFastRegistration() {
  await env.DB.prepare(
    `INSERT INTO security_settings (key, value) VALUES ('registration_policy', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(
      JSON.stringify({
        mode: 'open',
        dailyCap: 500,
        powBits: 10,
        maxPerIp24h: 100,
        maxPerSubnet24h: 200,
        maxPerVisitor24h: 100,
        minFormMs: 0,
      }),
    )
    .run();
}

async function registerUser(username: string, password = 'StrongPassword2026!', ip = '198.51.100.88') {
  const chalRes = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`, {
    headers: { 'CF-Connecting-IP': ip },
  });
  expect(chalRes.status).toBe(200);
  const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = (await chalRes.json()) as AccountRegisterChallengeResponse;
  const regRes = await SELF.fetch(`${ORIGIN}/api/account/register`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      cookie: chalCookies,
      'CF-Connecting-IP': ip,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username,
      password,
      challengeId: chal.challengeId,
      powSolution: solvePowSync(chal.nonce, chal.difficulty),
    }),
  });
  expect(regRes.status).toBe(201);
  const body = (await regRes.json()) as AccountRegisterResponse;
  return {
    cookies: mergeCookieHeader(chalCookies, regRes.headers.getSetCookie()),
    csrfToken: body.csrfToken,
    user: body.user,
    ip,
  };
}

function makeSamplePlan(
  id: string,
  userId: string,
  overrides: Partial<OfflineShootPlanInput> = {},
): OfflineShootPlanInput {
  const now = '2026-08-12T12:00:00.000Z';
  return {
    id,
    userId,
    journeyId: 'j_west_sichuan',
    stopId: 'stop_yala',
    title: `银河计划 ${id}`,
    placeName: '私有机位·冷湖暗夜点',
    lat: 38.7421,
    lng: 93.3412,
    tzOffsetMin: 480,
    planDate: '2026-08-12',
    config: {
      sensor: 'ff',
      focalLengthMm: 20,
      aperture: 1.8,
      iso: 3200,
      ndStops: 0,
      focusDistanceM: 12,
      target: 'milky_way',
      shareHideExactCoords: true,
    },
    terrainMask: Array.from({ length: 16 }, () => 0),
    actualTakenAt: null,
    deviationNote: '',
    linkedMediaIds: [],
    visibility: 'private',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('V7.0 Track A5: Offline Privacy Partitioning, Queue Replay & Live Server Route Mounting', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await purgeOtherUsersOfflinePlans(null);
    await purgeOtherUsersOfflineQueues(null);
    invalidateLibraryAndAuthzCaches();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await purgeOtherUsersOfflinePlans(null);
    await purgeOtherUsersOfflineQueues(null);
    invalidateLibraryAndAuthzCaches();
  });

  it('offline-plans-db enforces explicit optInOffline, strict userId partitioning, and logout purge', async () => {
    // 1. Default / optInOffline !== true MUST NEVER auto-cache private shoot locations
    const unopted = makeSamplePlan('plan_secret_1', 'user_a');
    expect(await saveOfflinePlan('user_a', unopted)).toBe(false);
    expect(await saveOfflinePlan('user_a', { ...unopted, optInOffline: false })).toBe(false);
    expect(await listOfflinePlans('user_a')).toEqual([]);

    // 2. Explicit optInOffline: true stores under plan:<userId>:<planId>
    const optedA1 = makeSamplePlan('plan_shared_id', 'user_a', { optInOffline: true });
    const optedA2 = makeSamplePlan('plan_a_only', 'user_a', { optInOffline: true });
    const optedB1 = makeSamplePlan('plan_shared_id', 'user_b', {
      optInOffline: true,
      placeName: 'User B Private Ridge',
    });

    expect(await saveOfflinePlan('user_a', optedA1)).toBe(true);
    expect(await saveOfflinePlan('user_a', optedA2)).toBe(true);
    expect(await saveOfflinePlan('user_b', optedB1)).toBe(true);

    const listA = await listOfflinePlans('user_a');
    const listB = await listOfflinePlans('user_b');
    expect(listA.map((p) => p.id).sort()).toEqual(['plan_a_only', 'plan_shared_id']);
    expect(listA.every((p) => p.storageKey === buildOfflinePlanKey('user_a', p.id))).toBe(true);
    expect(listB).toHaveLength(1);
    expect(listB[0]!.storageKey).toBe('plan:user_b:plan_shared_id');
    expect(listB[0]!.placeName).toBe('User B Private Ridge');

    // 3. Removing a plan for user_a does NOT affect user_b's plan with the same planId
    expect(await removeOfflinePlan('user_a', 'plan_shared_id')).toBe(true);
    expect((await listOfflinePlans('user_a')).map((p) => p.id)).toEqual(['plan_a_only']);
    expect((await listOfflinePlans('user_b')).map((p) => p.id)).toEqual(['plan_shared_id']);

    // 4. Switching active user to user_b purges user_a's offline plans while keeping user_b
    const purgedOnSwitch = await purgeOtherUsersOfflinePlans('user_b');
    expect(purgedOnSwitch).toBe(1);
    expect(await listOfflinePlans('user_a')).toEqual([]);
    expect((await listOfflinePlans('user_b')).map((p) => p.id)).toEqual(['plan_shared_id']);

    // 5. Logout purge (activeUserId = null) wipes ALL remaining cached plans
    await saveOfflinePlan('user_a', optedA1);
    expect(await clearOfflinePlansForUser('user_a')).toBe(1);
    expect(await listOfflinePlans('user_a')).toEqual([]);

    const purgedOnLogout = await purgeOtherUsersOfflinePlans(null);
    expect(purgedOnLogout).toBe(1);
    expect(await listOfflinePlans('user_b')).toEqual([]);
  });

  it('offline-trip-queue isolates per userId, replays 200 edits, preserves 409 conflicts without silent overwrite, and purges on logout', async () => {
    const editOk = await enqueueOfflineEdit('user_a', {
      id: 'edit_1_ok',
      journeyId: 'j_trip_1',
      entityKind: 'expense',
      entityId: 'exp_1',
      baseVersion: 2,
      payload: { title: '高原午餐', amountCents: 16800 },
    });

    const editConflict = await enqueueOfflineEdit('user_a', {
      id: 'edit_2_conflict',
      journeyId: 'j_trip_1',
      entityKind: 'stop',
      entityId: 'stop_1',
      baseVersion: 3,
      payload: { title: '离线修改后的旅程标题', stops: [] },
    });

    const editTransient = await enqueueOfflineEdit('user_a', {
      id: 'edit_3_retry',
      journeyId: 'j_trip_1',
      entityKind: 'expense',
      entityId: 'exp_2',
      baseVersion: 1,
      payload: { title: '门票', amountCents: 9000 },
    });

    // Separate user queue MUST remain isolated
    await enqueueOfflineEdit('user_b', {
      id: 'edit_b_1',
      journeyId: 'j_trip_2',
      entityKind: 'expense',
      entityId: 'exp_b',
      baseVersion: 1,
      payload: { title: 'B的私人账单', amountCents: 5000 },
    });

    expect((await listOfflineEdits('user_a')).map((e) => e.id)).toEqual([
      editOk.id,
      editConflict.id,
      editTransient.id,
    ]);
    expect((await listOfflineEdits('user_b')).map((e) => e.id)).toEqual(['edit_b_1']);

    const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetcher = vi.fn(async (url: string, init: RequestInit) => {
      const parsed = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentBodies.push({ url, body: parsed });
      if (url.includes('exp_1')) {
        return Response.json({ expense: { id: 'exp_1', version: 3 } }, { status: 200 });
      }
      if (url.includes('/api/journeys/j_trip_1')) {
        return Response.json(
          {
            error: '旅程发生并发更新，已保留双版本冲突待合并',
            currentVersion: 5,
            conflict: {
              id: 'conf_srv_123',
              journeyId: 'j_trip_1',
              entityKind: 'stop',
              entityId: 'stop_1',
              baseVersion: 3,
              localUserId: 'user_a',
              localPayload: { title: '离线修改后的旅程标题' },
              remotePayload: { title: '同伴在云端更新的标题' },
              resolvedAt: null,
              createdAt: '2026-08-12T13:00:00.000Z',
            },
          },
          { status: 409 },
        );
      }
      return Response.json({ error: 'temporary outage' }, { status: 503 });
    });

    const result = await replayOfflineQueue('user_a', mockFetcher);

    expect(result.applied).toBe(1);
    expect(result.appliedIds).toEqual(['edit_1_ok']);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]!.id).toBe('edit_2_conflict');
    expect(result.conflicts[0]!.status).toBe('conflict');
    expect(result.conflicts[0]!.conflict?.id).toBe('conf_srv_123');
    expect(result.conflicts[0]!.conflict?.remotePayload).toEqual({
      title: '同伴在云端更新的标题',
    });
    expect(result.deferred).toHaveLength(1);
    expect(result.deferred[0]!.id).toBe('edit_3_retry');
    expect(result.deferred[0]!.status).toBe('pending');

    // Verify baseVersion was transmitted on every replayed request
    expect(sentBodies[0]!.body.baseVersion).toBe(2);
    expect(sentBodies[1]!.body.baseVersion).toBe(3);
    expect(sentBodies[2]!.body.baseVersion).toBe(1);

    // Queue still holds conflict + pending edit for user_a; applied edit removed; user_b untouched
    const remainingA = await listOfflineEdits('user_a');
    expect(remainingA.map((e) => `${e.id}:${e.status}`)).toEqual([
      'edit_2_conflict:conflict',
      'edit_3_retry:pending',
    ]);
    expect(await listOfflineEdits('user_b')).toHaveLength(1);

    // User switch & logout purge
    expect(await purgeOtherUsersOfflineQueues('user_b')).toBe(2);
    expect(await listOfflineEdits('user_a')).toEqual([]);
    expect(await listOfflineEdits('user_b')).toHaveLength(1);

    expect(await clearOfflineQueueForUser('user_b')).toBe(1);
    await enqueueOfflineEdit('user_b', {
      id: 'edit_b_2',
      journeyId: 'j_trip_2',
      entityKind: 'expense',
      entityId: 'exp_b2',
      baseVersion: 1,
      payload: { title: '晚饭', amountCents: 3000 },
    });
    expect(await purgeOtherUsersOfflineQueues(null)).toBe(1);
    expect(await listOfflineEdits('user_b')).toEqual([]);
  });

  it('invalidateLibraryAndAuthzCaches aborts stale requests and auth/UI privacy invariants remain intact', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveSlow!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveSlow = resolve;
      });
    });

    const reqPromise = fetchCachedJson<{ journeys: unknown[] }>('/api/library');
    expect(capturedSignal?.aborted).toBe(false);

    invalidateLibraryAndAuthzCaches();
    expect(capturedSignal?.aborted).toBe(true);

    resolveSlow(Response.json({ journeys: [{ id: 'revoked_private' }] }));
    await reqPromise;
    expect(getCachedSnapshot('/api/library')).toBeNull();

    // Verify auth-context invokes offline purges + keeps V5.1 admin reset
    expect(authContextSource).toContain('setIsAdmin(false)');
    expect(authContextSource).toContain('purgeOtherUsersOfflinePlans');
    expect(authContextSource).toContain('purgeOtherUsersOfflineQueues');
    expect(authContextSource).toContain('invalidateLibraryAndAuthzCaches');

    // Verify TravelPassportView explicitly renders 「暂无海拔数据」 for null elevation (never fake 0m)
    expect(passportViewSource).toContain('highestElevationM === null');
    expect(passportViewSource).toContain('暂无海拔数据');

    // Verify TopNav preserves all 10 existing primary navigation links
    for (const label of [
      '首页',
      '旅图',
      '影集',
      '观星台',
      '展柜',
      '工具',
      '游乐',
      '密匣',
      '星历',
      '整理台',
    ]) {
      expect(topNavSource).toContain(`label: '${label}'`);
    }
  });

  it('SELF.fetch smoke test: all 10 newly mounted V5.2–V7.0 route modules + admin quota routes respond properly (zero 404 unmounted routes)', async () => {
    await enableFastRegistration();
    const user = await registerUser('v70_smoke_pilot', 'SmokeTestPass2026!', '198.51.100.89');
    const authHeaders = {
      origin: ORIGIN,
      cookie: user.cookies,
      'x-travel-csrf': user.csrfToken,
      'CF-Connecting-IP': user.ip,
      'content-type': 'application/json',
    };

    // 1. plannerRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/planner/plans`)).status).toBe(401);
    const plannerRes = await SELF.fetch(`${ORIGIN}/api/planner/plans`, { headers: authHeaders });
    expect(plannerRes.status).toBe(200);
    expect(await plannerRes.json()).toEqual({ plans: [] });

    // 2. selectionRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/selection/albums`)).status).toBe(401);
    const selectionRes = await SELF.fetch(`${ORIGIN}/api/selection/albums`, { headers: authHeaders });
    expect(selectionRes.status).toBe(200);
    expect(await selectionRes.json()).toEqual({ albums: [] });

    // 3. tripsRoutes (GET /api/passport is public-safe and strictly returns highestElevationM: null without elevation data)
    const passportRes = await SELF.fetch(`${ORIGIN}/api/passport`, { headers: authHeaders });
    expect(passportRes.status).toBe(200);
    const passportJson = (await passportRes.json()) as TravelPassportSummary;
    expect(passportJson.highestElevationM).toBeNull();
    expect(Array.isArray(passportJson.regions)).toBe(true);

    // 4. socialRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/social/friends`)).status).toBe(401);
    const friendsRes = await SELF.fetch(`${ORIGIN}/api/social/friends`, { headers: authHeaders });
    expect(friendsRes.status).toBe(200);
    expect(await friendsRes.json()).toEqual({ friends: [] });

    const notifRes = await SELF.fetch(`${ORIGIN}/api/social/notifications`, { headers: authHeaders });
    expect(notifRes.status).toBe(200);
    expect(await notifRes.json()).toEqual({ items: [], unreadCount: 0 });

    // 5. inboxRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/inbox/invites`)).status).toBe(401);
    const inboxRes = await SELF.fetch(`${ORIGIN}/api/inbox/invites`, { headers: authHeaders });
    expect(inboxRes.status).toBe(200);
    expect(await inboxRes.json()).toEqual({ invites: [] });

    // 6. p2pSignalRoutes
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/p2p/sessions`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(401);
    const p2pRes = await SELF.fetch(`${ORIGIN}/api/p2p/sessions`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(p2pRes.status).toBe(201);
    const p2pBody = (await p2pRes.json()) as { room?: { code?: string }; code?: string };
    expect((p2pBody.room?.code || p2pBody.code || '').length).toBeGreaterThanOrEqual(6);

    // 7. universeRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/universe/me`)).status).toBe(401);
    const uniRes = await SELF.fetch(`${ORIGIN}/api/universe/me`, { headers: authHeaders });
    expect(uniRes.status).toBe(200);
    const uniBody = (await uniRes.json()) as { planet?: { slug?: string } };
    expect(typeof uniBody.planet?.slug).toBe('string');

    // 8. capsulesRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/capsules`)).status).toBe(401);
    const capRes = await SELF.fetch(`${ORIGIN}/api/capsules`, { headers: authHeaders });
    expect(capRes.status).toBe(200);

    // 9. yearbookRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/yearbooks`)).status).toBe(401);
    const ybRes = await SELF.fetch(`${ORIGIN}/api/yearbooks`, { headers: authHeaders });
    expect(ybRes.status).toBe(200);
    expect(await ybRes.json()).toEqual({ yearbooks: [] });

    // 10. exhibitionsRoutes
    expect((await SELF.fetch(`${ORIGIN}/api/exhibitions`)).status).toBe(401);
    const exhRes = await SELF.fetch(`${ORIGIN}/api/exhibitions`, { headers: authHeaders });
    expect(exhRes.status).toBe(200);
    expect(await exhRes.json()).toEqual({ exhibitions: [] });

    // Bonus: Admin quota routes under /api/admin guard
    expect((await SELF.fetch(`${ORIGIN}/api/admin/quota-status`)).status).toBe(401);
    const setupToken = (env as unknown as AppBindings).SETUP_TOKEN!;
    const adminBoot = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.90',
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'v70_quota_admin', password: 'AdminPassword2026!' }),
    });
    expect(adminBoot.status).toBe(201);
    const adminCookies = mergeCookieHeader('', adminBoot.headers.getSetCookie());
    const quotaStatusRes = await SELF.fetch(`${ORIGIN}/api/admin/quota-status`, {
      headers: { cookie: adminCookies },
    });
    expect(quotaStatusRes.status).toBe(200);
  });
});
