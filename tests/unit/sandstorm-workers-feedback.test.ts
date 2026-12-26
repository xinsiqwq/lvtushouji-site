import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  estimateDataUrlDecodedBytes,
  FEEDBACK_LIMITS,
  redactSensitiveDeep,
  validateAndSanitizeFeedbackPayload,
  type FeedbackDetailRecord,
  type FeedbackSubmitResponse,
  type FeedbackSummaryItem,
} from '../../src/shared/sandstorm-feedback';
import type { AppBindings } from '../../src/server/types';
import type { AccountSessionUser } from '../../src/shared/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const encoder = new TextEncoder();

// Minimal valid 1x1 WebP data URL
const TINY_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

function extractCookies(headers: Headers): string {
  return headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
}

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

  for (let i = 0; i < 200_000; i += 1) {
    const candidate = i.toString(36);
    const hasher = createSha256Hasher();
    hasher.update(encoder.encode(`${nonce}:${candidate}`));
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
  throw new Error('PoW solve failed within iteration bound');
}

async function setupAdmin(): Promise<{ cookies: string; csrfToken: string }> {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'feedback-admin-password-2026' }),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as { csrfToken: string };
  return { cookies: extractCookies(res.headers), csrfToken: json.csrfToken };
}

async function registerUser(
  username: string,
  displayName: string,
): Promise<{ cookies: string; csrfToken: string; user: AccountSessionUser }> {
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

  const chalRes = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`);
  expect(chalRes.status).toBe(200);
  const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = (await chalRes.json()) as { challengeId: string; nonce: string; difficulty: number };
  const powSolution = solvePowSync(chal.nonce, chal.difficulty);

  const regRes = await SELF.fetch(`${ORIGIN}/api/account/register`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      cookie: chalCookies,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username,
      displayName,
      password: 'feedback-user-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

function buildSampleRuntimeState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    match: {
      inMatch: true,
      mode: 'comp',
      map: 'dust',
      round: 4,
      phase: 'live',
      scoreCT: 2,
      scoreT: 1,
      timeLeft: 78.4,
      bombState: 'carried',
      mutators: [],
      sameLoadout: true,
      kitVersion: 1,
      isOnline: true,
      isHost: false,
      isSpectator: false,
      roomCodeMasked: 'AB**EF',
      region: 'apac',
    },
    player: {
      pid: 2,
      name: 'ScoutPlayer',
      team: 'T',
      alive: true,
      hp: 100,
      armor: 100,
      helmet: true,
      money: 3200,
      pos: { x: 1.25, y: 0, z: -4.5 },
      vel: { x: 3.1, y: 0, z: 0 },
      yaw: 0.42,
      pitch: -0.05,
      grounded: true,
      crouching: false,
      scoping: false,
      zoomLevel: 0,
      activeSlot: 'primary',
      activeWeapon: 'ak47',
      mag: 27,
      reserve: 90,
      reloading: false,
      switching: false,
      inventory: ['ak47', 'glock', 'knife'],
      contextTarget: null,
      planting: false,
      defusing: false,
      hasDefuseKit: false,
    },
    worldSync: {
      dropsCount: 2,
      dropVer: 5,
      dropSeq: 3,
      breakablesBrokenCount: 1,
      botCount: 2,
      aliveCT: 3,
      aliveT: 3,
      net: {
        connected: true,
        transport: 'p2p',
        rtt: 48,
        jitter: 7,
        loss: 1.2,
        snapSeq: 412,
        peerCount: 1,
        lastRxAgeMs: 14,
      },
    },
    client: {
      fps: 142.5,
      p95Ms: 7.4,
      drawCalls: 118,
      triangles: 48200,
      geometries: 86,
      textures: 24,
      viewport: '1920x1080',
      dpr: 1,
      webglRenderer: 'ANGLE (NVIDIA GeForce RTX 4060 Direct3D11)',
      quality: 'high',
      hudScale: 1,
      isTouch: false,
      pointerLocked: true,
      urlPath: '/sandstorm/',
      capturedAt: '2026-12-20T19:05:00.000Z',
    },
    recentEvents: [
      { t: 101.2, type: 'weapon_switch', detail: 'ak47' },
      { t: 103.5, type: 'net_reconnect', detail: 'recovered' },
    ],
    runtimeErrors: [
      { at: '2026-12-20T19:04:58.000Z', message: 'WebGL warning: sample diagnostic' },
    ],
    ...overrides,
  };
}

describe('Post-V8 E07 SANDSTORM Issue Feedback Backend', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('recursively redacts sensitive keys & token/jwt/email strings while preserving live gameplay telemetry', () => {
    const raw = buildSampleRuntimeState({
      debugLeak: {
        token: 'secret-tok-123',
        reconnectToken: 'rc-secret-999',
        password: 'my-password',
        cookie: 'travel_session=abc',
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signaturepart123',
        secretKey: 'top-secret',
        sessionId: 'sess-888',
        email: 'player@example.com',
        nestedNote:
          'Auth failed with Bearer abcdef123456 and jwt eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoiYSJ9.sig12345678 for alice@test.org',
      },
    });

    const redacted = redactSensitiveDeep(raw) as Record<string, unknown>;
    const leak = redacted.debugLeak as Record<string, unknown>;
    expect(leak.token).toBe('[REDACTED]');
    expect(leak.reconnectToken).toBe('[REDACTED]');
    expect(leak.password).toBe('[REDACTED]');
    expect(leak.cookie).toBe('[REDACTED]');
    expect(leak.authorization).toBe('[REDACTED]');
    expect(leak.secretKey).toBe('[REDACTED]');
    expect(leak.sessionId).toBe('[REDACTED]');
    expect(leak.email).toBe('[REDACTED]');
    expect(String(leak.nestedNote)).not.toContain('abcdef123456');
    expect(String(leak.nestedNote)).not.toContain('eyJhbGci');
    expect(String(leak.nestedNote)).not.toContain('alice@test.org');
    expect(String(leak.nestedNote)).toContain('[REDACTED]');
    expect(String(leak.nestedNote)).toContain('[REDACTED_JWT]');
    expect(String(leak.nestedNote)).toContain('[REDACTED_EMAIL]');

    // Gameplay telemetry remains intact
    const match = redacted.match as Record<string, unknown>;
    const player = redacted.player as Record<string, unknown>;
    expect(match.map).toBe('dust');
    expect(match.sameLoadout).toBe(true);
    expect(player.activeWeapon).toBe('ak47');
    expect(player.mag).toBe(27);
  });

  it('validates feedback payload bounds, state 64KB cap, and screenshot format/size caps', () => {
    const valid = validateAndSanitizeFeedbackPayload({
      category: 'render_flicker',
      severity: 'high',
      summary: 'A点地板偶发轻微闪烁',
      state: buildSampleRuntimeState(),
      screenshot: TINY_WEBP_DATA_URL,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.extracted).toEqual({
        mode: 'comp',
        map: 'dust',
        isOnline: true,
        roomCode: 'AB**EF',
        fps: 142.5,
        rttMs: 48,
        errorCount: 1,
      });
    }

    expect(
      validateAndSanitizeFeedbackPayload({
        category: 'invalid_cat',
        severity: 'high',
        summary: 'Bad category',
        state: buildSampleRuntimeState(),
      }).ok,
    ).toBe(false);

    expect(
      validateAndSanitizeFeedbackPayload({
        category: 'net_sync',
        severity: 'urgent',
        summary: 'Bad severity',
        state: buildSampleRuntimeState(),
      }).ok,
    ).toBe(false);

    expect(
      validateAndSanitizeFeedbackPayload({
        category: 'net_sync',
        severity: 'medium',
        summary: 'a',
        state: buildSampleRuntimeState(),
      }).ok,
    ).toBe(false);

    expect(
      validateAndSanitizeFeedbackPayload({
        category: 'net_sync',
        severity: 'medium',
        summary: 'Missing state object',
        state: null,
      }).ok,
    ).toBe(false);

    // Oversized state > 64KB rejected
    const hugeArray = Array.from({ length: 80 }, (_, idx) => ({
      idx,
      blob: 'x'.repeat(1200),
    }));
    const overState = validateAndSanitizeFeedbackPayload({
      category: 'performance',
      severity: 'low',
      summary: 'Oversized state test',
      state: { hugeArray },
    });
    expect(overState.ok).toBe(false);

    // Non-image / SVG screenshot rejected
    const svgShot = validateAndSanitizeFeedbackPayload({
      category: 'audio_ui',
      severity: 'low',
      summary: 'Invalid svg screenshot',
      state: buildSampleRuntimeState(),
      screenshot: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    expect(svgShot.ok).toBe(false);

    // Valid ~250 KiB screenshot accepted under upgraded 360 KiB cap
    const valid250kShot = validateAndSanitizeFeedbackPayload({
      category: 'render_flicker',
      severity: 'medium',
      summary: 'High-res 250KB screenshot',
      state: buildSampleRuntimeState(),
      screenshot: 'data:image/webp;base64,' + 'A'.repeat(250 * 1024),
    });
    expect(valid250kShot.ok).toBe(true);
    if (valid250kShot.ok) {
      expect(valid250kShot.value.screenshotDataUrl?.length).toBeGreaterThan(250 * 1024);
    }

    // Oversized screenshot > 360KB rejected
    const hugeShot = validateAndSanitizeFeedbackPayload({
      category: 'audio_ui',
      severity: 'low',
      summary: 'Oversized screenshot',
      state: buildSampleRuntimeState(),
      screenshot: 'data:image/png;base64,' + 'A'.repeat(361 * 1024),
    });
    expect(hugeShot.ok).toBe(false);
  });

  it('supports guest & authenticated submission, redaction, app_logs summary, token/admin detail access, admin list filtering & PATCH triage', async () => {
    // 1. Cross-origin POST rejected with 403
    const crossOriginRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'net_sync',
        severity: 'medium',
        summary: 'Cross origin blocked',
        state: buildSampleRuntimeState(),
      }),
    });
    expect(crossOriginRes.status).toBe(403);

    // 2. Guest submission with sensitive fields + screenshot -> 201
    const guestPostRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'user-agent': 'SandstormTestUA/1.0',
      },
      body: JSON.stringify({
        category: 'render_flicker',
        severity: 'high',
        summary: '轨道地图边缘高光偶发闪烁',
        description: '联系我 test.player@example.com 附带 Bearer secretToken123456',
        reproSteps: '1. 进入 orbital 地图\n2. 面向起跳平台边缘',
        playerName: 'GuestTester',
        clientVersion: 'v8.1-postv8',
        state: buildSampleRuntimeState({
          match: {
            inMatch: true,
            mode: 'parkour',
            map: 'orbital',
            isOnline: false,
            roomCodeMasked: null,
          },
          leakedSecrets: {
            token: 'should_not_persist',
            cookie: 'session=should_not_persist',
          },
        }),
        screenshot: TINY_WEBP_DATA_URL,
      }),
    });
    expect(guestPostRes.status).toBe(201);
    const guestCreated = (await guestPostRes.json()) as FeedbackSubmitResponse;
    expect(guestCreated.ok).toBe(true);
    expect(guestCreated.reportId).toMatch(/^FB-\d{8}-[A-F0-9]{6}$/);
    expect(guestCreated.reporterToken).toMatch(/^[a-f0-9]{32}$/);
    expect(guestCreated.errorCount).toBe(1);

    // Verify DB stores hashed IP & hashed token (never raw IP / raw token) and redacted state
    const rawRow = await env.DB.prepare(
      'SELECT client_ip_hash, reporter_token_hash, state_json, description, user_id FROM sandstorm_feedback_reports WHERE id = ?',
    )
      .bind(guestCreated.reportId)
      .first<{
        client_ip_hash: string;
        reporter_token_hash: string;
        state_json: string;
        description: string;
        user_id: string | null;
      }>();
    expect(rawRow).toBeTruthy();
    expect(rawRow!.user_id).toBeNull();
    expect(rawRow!.client_ip_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rawRow!.client_ip_hash).not.toContain('127.0.0.1');
    expect(rawRow!.reporter_token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rawRow!.reporter_token_hash).not.toBe(guestCreated.reporterToken);
    expect(rawRow!.state_json).not.toContain('should_not_persist');
    expect(rawRow!.description).not.toContain('test.player@example.com');
    expect(rawRow!.description).not.toContain('secretToken123456');

    // Verify non-critical (high) report is decoupled from app_logs (no noisy summary log written)
    const nonCriticalLogRow = await env.DB.prepare(
      "SELECT category, level, message FROM app_logs WHERE category = 'sandstorm' AND message LIKE ? LIMIT 1",
    )
      .bind(`%${guestCreated.reportId}%`)
      .first<{ category: string; level: string; message: string }>();
    expect(nonCriticalLogRow).toBeNull();

    // 3. Authenticated user critical submission attaches verified user_id AND writes a critical jump reminder to app_logs
    const authedUser = await registerUser('fb_user_01', 'FeedbackUser');
    const authPostRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: authedUser.cookies,
        'x-travel-csrf': authedUser.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'net_sync',
        severity: 'critical',
        summary: '断线重连后弹药短暂不同步',
        state: buildSampleRuntimeState(),
      }),
    });
    expect(authPostRes.status).toBe(201);
    const authCreated = (await authPostRes.json()) as FeedbackSubmitResponse;

    const criticalLogRow = await env.DB.prepare(
      "SELECT category, level, message, meta_json FROM app_logs WHERE category = 'sandstorm' AND message LIKE ? LIMIT 1",
    )
      .bind(`%${authCreated.reportId}%`)
      .first<{ category: string; level: string; message: string; meta_json: string }>();
    expect(criticalLogRow).toBeTruthy();
    expect(criticalLogRow!.level).toBe('error');
    const criticalMeta = JSON.parse(criticalLogRow!.meta_json) as {
      reportId?: string;
      feedbackTabUrl?: string;
    };
    expect(criticalMeta.reportId).toBe(authCreated.reportId);
    expect(criticalMeta.feedbackTabUrl).toBe(`/admin?tab=feedback&id=${authCreated.reportId}`);

    // 4. Detail endpoint auth: missing token -> 401; bad token -> 403; valid header & query token -> 200
    const noTokenDetail = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
    );
    expect(noTokenDetail.status).toBe(401);

    const badTokenDetail = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      { headers: { 'x-feedback-token': '00000000000000000000000000000000' } },
    );
    expect(badTokenDetail.status).toBe(403);

    const headerTokenDetail = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      { headers: { 'x-feedback-token': guestCreated.reporterToken } },
    );
    expect(headerTokenDetail.status).toBe(200);
    const detailBody = (await headerTokenDetail.json()) as {
      ok: boolean;
      report: FeedbackDetailRecord;
    };
    expect(detailBody.ok).toBe(true);
    expect(detailBody.report.id).toBe(guestCreated.reportId);
    expect(detailBody.report.screenshotDataUrl).toBe(TINY_WEBP_DATA_URL);
    expect((detailBody.report.state.match as Record<string, unknown>).map).toBe('orbital');
    expect((detailBody.report as unknown as Record<string, unknown>).clientIpHash).toBeUndefined();
    expect(
      (detailBody.report as unknown as Record<string, unknown>).reporterTokenHash,
    ).toBeUndefined();

    const queryTokenDetail = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}?token=${guestCreated.reporterToken}`,
    );
    expect(queryTokenDetail.status).toBe(200);

    // 5. List & PATCH endpoints require Admin (guest & normal user rejected with 401)
    expect((await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`)).status).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
          headers: { cookie: authedUser.cookies },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`, {
          method: 'PATCH',
          headers: {
            origin: ORIGIN,
            cookie: authedUser.cookies,
            'x-travel-csrf': authedUser.csrfToken,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ status: 'triaged' }),
        })
      ).status,
    ).toBe(401);

    // 6. Admin list filtering (excludes heavy screenshotDataUrl & state), admin detail, and admin PATCH
    const admin = await setupAdmin();

    const listAllRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback?limit=30&offset=0`, {
      headers: { cookie: admin.cookies },
    });
    expect(listAllRes.status).toBe(200);
    const listAll = (await listAllRes.json()) as {
      ok: boolean;
      items: FeedbackSummaryItem[];
      total: number;
      counts: {
        open: number;
        triaged: number;
        resolved: number;
        closed: number;
        total: number;
        criticalOpen: number;
        withScreenshot: number;
        withErrors: number;
      };
    };
    expect(listAll.ok).toBe(true);
    expect(listAll.total).toBe(2);
    expect(listAll.items).toHaveLength(2);
    expect(listAll.counts).toEqual({
      open: 2,
      triaged: 0,
      resolved: 0,
      closed: 0,
      total: 2,
      criticalOpen: 1,
      withScreenshot: 1,
      withErrors: 2,
    });

    // Filter by hasScreenshot=1
    const shotOnlyRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback?hasScreenshot=1`,
      { headers: { cookie: admin.cookies } },
    );
    expect(shotOnlyRes.status).toBe(200);
    const shotOnly = (await shotOnlyRes.json()) as { items: FeedbackSummaryItem[]; total: number };
    expect(shotOnly.total).toBe(1);
    expect(shotOnly.items[0]?.id).toBe(guestCreated.reportId);
    const guestItem = listAll.items.find((x) => x.id === guestCreated.reportId)!;
    expect(guestItem.hasScreenshot).toBe(true);
    expect((guestItem as unknown as Record<string, unknown>).screenshotDataUrl).toBeUndefined();
    expect((guestItem as unknown as Record<string, unknown>).state).toBeUndefined();
    const authItem = listAll.items.find((x) => x.id === authCreated.reportId)!;
    expect(authItem.userId).toBe(authedUser.user.id);
    expect(authItem.playerName).toBe('FeedbackUser');
    expect(authItem.hasScreenshot).toBe(false);

    // Filter by category + map + severity + search q
    const filteredRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback?category=net_sync&map=dust&mode=comp&severity=critical&q=弹药`,
      { headers: { cookie: admin.cookies } },
    );
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as {
      items: FeedbackSummaryItem[];
      total: number;
    };
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.id).toBe(authCreated.reportId);

    // Admin can view detail without reporterToken
    const adminDetailRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${authCreated.reportId}`,
      { headers: { cookie: admin.cookies } },
    );
    expect(adminDetailRes.status).toBe(200);

    // Admin PATCH updates status & adminNote
    const patchRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      {
        method: 'PATCH',
        headers: {
          origin: ORIGIN,
          cookie: admin.cookies,
          'x-travel-csrf': admin.csrfToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          status: 'triaged',
          adminNote: '已复现，交由渲染管线排查',
        }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      ok: boolean;
      report: { id: string; status: string; adminNote: string };
    };
    expect(patched.report).toEqual({
      id: guestCreated.reportId,
      status: 'triaged',
      adminNote: '已复现，交由渲染管线排查',
    });

    // Verify status filter reflects updated status
    const triagedRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback?status=triaged`,
      { headers: { cookie: admin.cookies } },
    );
    const triaged = (await triagedRes.json()) as { items: FeedbackSummaryItem[]; total: number };
    expect(triaged.total).toBe(1);
    expect(triaged.items[0]?.adminNote).toBe('已复现，交由渲染管线排查');

    // Invalid status -> 400; missing ID -> 404
    const badPatchRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      {
        method: 'PATCH',
        headers: {
          origin: ORIGIN,
          cookie: admin.cookies,
          'x-travel-csrf': admin.csrfToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ status: 'bogus_status' }),
      },
    );
    expect(badPatchRes.status).toBe(400);

    const missingDetailRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/FB-20990101-FFFFFF`,
      { headers: { cookie: admin.cookies } },
    );
    expect(missingDetailRes.status).toBe(404);

    // 7. Admin batch status/note update (with appendNote) + DELETE cleanup
    const unauthBatch = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback/batch`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: authedUser.cookies,
        'x-travel-csrf': authedUser.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ids: [guestCreated.reportId], status: 'resolved' }),
    });
    expect(unauthBatch.status).toBe(401);

    const batchRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback/batch`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        ids: [guestCreated.reportId, authCreated.reportId],
        status: 'resolved',
        adminNote: 'Fixed in batch commit abc1234',
        appendNote: true,
      }),
    });
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as { ok: boolean; updated: number; ids: string[] };
    expect(batchJson.updated).toBe(2);

    const afterBatchListRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback?status=resolved`, {
      headers: { cookie: admin.cookies },
    });
    const afterBatch = (await afterBatchListRes.json()) as {
      items: FeedbackSummaryItem[];
      counts: { resolved: number; open: number; criticalOpen: number };
    };
    expect(afterBatch.counts.resolved).toBe(2);
    expect(afterBatch.counts.open).toBe(0);
    expect(afterBatch.counts.criticalOpen).toBe(0);
    const updatedGuest = afterBatch.items.find((x) => x.id === guestCreated.reportId)!;
    expect(updatedGuest.adminNote).toContain('已复现，交由渲染管线排查');
    expect(updatedGuest.adminNote).toContain('Fixed in batch commit abc1234');

    // Admin DELETE removes report cleanly; non-admin rejected
    const unauthDel = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      {
        method: 'DELETE',
        headers: {
          origin: ORIGIN,
          cookie: authedUser.cookies,
          'x-travel-csrf': authedUser.csrfToken,
        },
      },
    );
    expect(unauthDel.status).toBe(401);

    const delRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      {
        method: 'DELETE',
        headers: {
          origin: ORIGIN,
          cookie: admin.cookies,
          'x-travel-csrf': admin.csrfToken,
        },
      },
    );
    expect(delRes.status).toBe(200);

    const delAgain = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${guestCreated.reportId}`,
      {
        method: 'DELETE',
        headers: {
          origin: ORIGIN,
          cookie: admin.cookies,
          'x-travel-csrf': admin.csrfToken,
        },
      },
    );
    expect(delAgain.status).toBe(404);
  });

  it('accepts ~250 KiB screenshot via POST/GET and rejects >360 KiB screenshot (400) and >512 KiB body (413)', async () => {
    const shot250k = 'data:image/webp;base64,' + 'A'.repeat(250 * 1024);
    const okRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'render_flicker',
        severity: 'high',
        summary: '250KB 实拍截图上传验收',
        state: buildSampleRuntimeState(),
        screenshot: shot250k,
      }),
    });
    expect(okRes.status).toBe(201);
    const created = (await okRes.json()) as FeedbackSubmitResponse;
    expect(created.ok).toBe(true);

    const detailRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${created.reportId}`,
      { headers: { 'x-feedback-token': created.reporterToken } },
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      ok: boolean;
      report: FeedbackDetailRecord;
    };
    expect(detail.report.screenshotDataUrl).toBe(shot250k);

    // > 360 KiB screenshot (but < 512 KiB total body) -> 400 validation error
    const overShotRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'render_flicker',
        severity: 'high',
        summary: '超过 360KB 的截图应被拒绝',
        state: buildSampleRuntimeState(),
        screenshot: 'data:image/png;base64,' + 'B'.repeat(370 * 1024),
      }),
    });
    expect(overShotRes.status).toBe(400);

    // > 512 KiB raw request body -> 413 payload too large
    const overBodyRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'render_flicker',
        severity: 'high',
        summary: '超过 512KB 请求体应返回 413',
        state: buildSampleRuntimeState(),
        screenshot: 'data:image/png;base64,' + 'C'.repeat(530 * 1024),
      }),
    });
    expect(overBodyRes.status).toBe(413);
  });

  it('enforces exact 368,640 vs 368,641 Data URL char screenshot boundary and exact 524,288 vs 524,289 raw body byte boundary', async () => {
    const prefix = 'data:image/webp;base64,';
    const exactMaxShot = prefix + 'A'.repeat(FEEDBACK_LIMITS.screenshotMaxChars - prefix.length);
    expect(exactMaxShot.length).toBe(368_640);
    const expectedDecodedBytes = estimateDataUrlDecodedBytes(exactMaxShot);
    expect(expectedDecodedBytes).toBe(Math.floor((368_640 - prefix.length) * 3 / 4));
    expect(expectedDecodedBytes).toBeLessThanOrEqual(270 * 1024);

    // 1. Exact 368,640 Data URL chars -> 201 PASS & round-trip intact
    const exactOkRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'render_flicker',
        severity: 'high',
        summary: '精确 368,640 字符 Data URL 边界通过验收',
        state: buildSampleRuntimeState(),
        screenshot: exactMaxShot,
      }),
    });
    expect(exactOkRes.status).toBe(201);
    const exactCreated = (await exactOkRes.json()) as FeedbackSubmitResponse;
    expect(exactCreated.ok).toBe(true);

    const exactDetailRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/feedback/${exactCreated.reportId}`,
      { headers: { 'x-feedback-token': exactCreated.reporterToken } },
    );
    expect(exactDetailRes.status).toBe(200);
    const exactDetail = (await exactDetailRes.json()) as {
      ok: boolean;
      report: FeedbackDetailRecord;
    };
    expect(exactDetail.report.screenshotDataUrl).toBe(exactMaxShot);
    expect(exactDetail.report.screenshotDataUrl?.length).toBe(368_640);

    // 2. Exact 368,641 Data URL chars (+1 over 360 KiB cap) -> 400 REJECT with clear Chinese hint
    const overByOneShot = prefix + 'B'.repeat(FEEDBACK_LIMITS.screenshotMaxChars + 1 - prefix.length);
    expect(overByOneShot.length).toBe(368_641);
    const overByOneRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'render_flicker',
        severity: 'high',
        summary: '精确 368,641 字符 Data URL 应被 400 拒绝',
        state: buildSampleRuntimeState(),
        screenshot: overByOneShot,
      }),
    });
    expect(overByOneRes.status).toBe(400);
    const overByOneErr = (await overByOneRes.json()) as { error?: string };
    expect(overByOneErr.error).toContain('360 KiB');
    expect(overByOneErr.error).toContain('368640');
    expect(overByOneErr.error).toContain('270 KiB');

    // 3. Raw request body exact 524,288 bytes (512 KiB) -> 201 PASS
    const baseJson = JSON.stringify({
      category: 'render_flicker',
      severity: 'medium',
      summary: '精确 512 KiB 请求体边界通过验收',
      state: buildSampleRuntimeState(),
      screenshot: exactMaxShot,
    });
    const baseBytes = encoder.encode(baseJson).byteLength;
    expect(baseBytes).toBeLessThan(FEEDBACK_LIMITS.maxRequestBodyBytes);
    const exactBody512k = baseJson + ' '.repeat(FEEDBACK_LIMITS.maxRequestBodyBytes - baseBytes);
    expect(encoder.encode(exactBody512k).byteLength).toBe(524_288);
    const exactBodyRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: exactBody512k,
    });
    expect(exactBodyRes.status).toBe(201);

    // 4. Raw request body exact 524,289 bytes (512 KiB + 1 byte) -> 413 REJECT
    const overBody512k = exactBody512k + ' ';
    expect(encoder.encode(overBody512k).byteLength).toBe(524_289);
    const overBodyRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: overBody512k,
    });
    expect(overBodyRes.status).toBe(413);
    const overBodyErr = (await overBodyRes.json()) as { error?: string };
    expect(overBodyErr.error).toContain('512 KiB');
  });

  it('enforces per-IP rate limit of 10 reports per 10 minutes via D1 count', async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          category: 'gameplay_bug',
          severity: 'low',
          summary: `限流压测反馈条目 #${i + 1}`,
          state: buildSampleRuntimeState(),
        }),
      });
      expect(res.status).toBe(201);
    }

    const eleventhRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        category: 'gameplay_bug',
        severity: 'low',
        summary: '第 11 条应触发 429 限流',
        state: buildSampleRuntimeState(),
      }),
    });
    expect(eleventhRes.status).toBe(429);
  });
});
