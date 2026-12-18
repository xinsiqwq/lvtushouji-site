import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema } from '../../src/server/db/schema';
import {
  D1_IN_BATCH_SIZE,
  chunkValues,
  placeholders,
  queryInChunks,
} from '../../src/server/lib/d1-batch';
import { usageKeyUserNetBytes } from '../../src/server/middleware/cost-limits';
import { digestHex, hmacHex, USER_SESSION_COOKIE_NAME } from '../../src/server/middleware/security';
import { resetProjectsSeededCacheForTests } from '../../src/server/routes/projects';
import type { AppBindings } from '../../src/server/types';
import type { Journey } from '../../src/shared/types';
import type {
  ExpenseSettlementSummary,
  InboxInviteRecord,
  InboxSubmissionRecord,
  SelectionAlbumPublicResponse,
  SelectionAlbumSummary,
  TimeCapsuleRecord,
} from '../../src/shared/v70-contracts';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';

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
    body: JSON.stringify({ action: 'setup', password: 'api-backend-admin-pass-123' }),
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
      `INSERT INTO users
         (id, username, username_lower, display_name, avatar_preset, password_hash, role, status,
          ban_reason, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, ?, 'orbit', 'pbkdf2$100000$00$00', ?, 'active', '', ?, ?, ?)`,
    ).bind(userId, username, username.toLowerCase(), displayName, role, now, now, now),
    env.DB.prepare(
      `INSERT INTO user_sessions
         (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
       VALUES (?, ?, ?, ?, 'password', '127.0.0.1', '{}', ?, ?, ?)`,
    ).bind(sessionId, userId, tokenHash, `vis_${userId}`, now, now, now + 86_400_000),
  ]);

  return {
    userId,
    cookies: `${USER_SESSION_COOKIE_NAME}=${rawToken}`,
    csrfToken,
  };
}

function authHeaders(
  auth: { cookies: string; csrfToken: string },
  json = true,
): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

async function seedMediaRow(
  mediaId: string,
  ownerId: string,
  opts?: {
    size?: number;
    mime?: string;
    r2Bytes?: Uint8Array;
    thumbBytes?: Uint8Array;
    previewBytes?: Uint8Array;
    customMetadata?: Record<string, string>;
  },
): Promise<void> {
  const mime = opts?.mime ?? 'image/jpeg';
  const ext = mime === 'image/png' ? 'png' : 'jpg';
  const basePrefix = ownerId ? `users/${ownerId}/media/${mediaId}` : `atlas/${mediaId}`;
  const origKey = `${basePrefix}/original.${ext}`;
  const thumbKey = opts?.thumbBytes ? `${basePrefix}/thumb-600.webp` : origKey;
  const prevKey = opts?.previewBytes ? `${basePrefix}/preview-1600.webp` : origKey;
  const size = opts?.size ?? opts?.r2Bytes?.byteLength ?? 512;

  if (opts?.r2Bytes) {
    await env.MEDIA.put(origKey, opts.r2Bytes, {
      httpMetadata: { contentType: mime },
      ...(opts.customMetadata ? { customMetadata: opts.customMetadata } : {}),
    });
  }
  if (opts?.thumbBytes) {
    await env.MEDIA.put(thumbKey, opts.thumbBytes, {
      httpMetadata: { contentType: 'image/webp' },
    });
  }
  if (opts?.previewBytes) {
    await env.MEDIA.put(prevKey, opts.previewBytes, {
      httpMetadata: { contentType: 'image/webp' },
    });
  }

  await env.DB.prepare(
    'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      mediaId,
      JSON.stringify({
        id: mediaId,
        name: `${mediaId}.${ext}`,
        url: `/api/files/${mediaId}?variant=original`,
        thumbnail: `/api/files/${mediaId}?variant=thumbnail`,
        preview: `/api/files/${mediaId}?variant=preview`,
        width: 1200,
        height: 800,
        kind: 'image',
        mime,
        size,
        takenAt: '2026-08-01T12:00:00Z',
        lat: null,
        lng: null,
        confirmed: false,
        caption: mediaId,
      }),
      origKey,
      thumbKey,
      prevKey,
      `hash_${mediaId}`,
      ownerId,
    )
    .run();
}

async function seedJourneyRow(
  journeyId: string,
  ownerId: string,
  visibility: 'public' | 'private',
  mediaIds: string[],
  shareToken?: string,
): Promise<Journey> {
  const journey: Journey = {
    id: journeyId,
    title: `旅途 ${journeyId}`,
    subtitle: '测试旅程',
    startDate: '2026-08-01',
    endDate: '2026-08-05',
    visibility,
    ...(shareToken ? { shareToken } : {}),
    coverId: mediaIds[0] ?? null,
    stops: [
      {
        id: `stop_${journeyId}`,
        name: '营地',
        region: '川西',
        lat: 30.1,
        lng: 101.5,
        date: '2026-08-02',
        note: '星空',
        mediaIds,
      },
    ],
    createdAt: '2026-08-05T12:00:00Z',
  };
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare('INSERT INTO journeys (id, data, owner_id, version) VALUES (?, ?, ?, 1)').bind(
      journeyId,
      JSON.stringify(journey),
      ownerId,
    ),
  ];
  for (const mid of mediaIds) {
    stmts.push(
      env.DB.prepare('INSERT OR IGNORE INTO journey_media (media_id, journey_id) VALUES (?, ?)').bind(
        mid,
        journeyId,
      ),
    );
  }
  await env.DB.batch(stmts);
  return journey;
}

/** Builds a valid minimal PNG with an ancillary tEXt chunk (to verify server-side metadata stripping). */
function makePngWithTextChunk(secretText: string): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.byteLength);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    // Stub CRC (0)
    return out;
  };
  const ihdr = makeChunk('IHDR', new Uint8Array(13));
  const textChunk = makeChunk('tEXt', new TextEncoder().encode(`Comment\0${secretText}`));
  const iend = makeChunk('IEND', new Uint8Array(0));
  const full = new Uint8Array(sig.byteLength + ihdr.byteLength + textChunk.byteLength + iend.byteLength);
  let pos = 0;
  for (const part of [sig, ihdr, textChunk, iend]) {
    full.set(part, pos);
    pos += part.byteLength;
  }
  return full;
}

describe('API Backend Security, Scalability & Quota Regression Suite (P1/P2/P3)', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await ensureSchema(env.DB);
    await clearR2(env.MEDIA);
    resetProjectsSeededCacheForTests();
  });

  it('P1-22: chunks >100 IN-clause bindings via d1-batch across selection albums, journeys, and trips passport', async () => {
    expect(D1_IN_BATCH_SIZE).toBeLessThanOrEqual(80);
    expect(chunkValues(Array.from({ length: 205 }, (_, i) => i))).toHaveLength(3);
    expect(placeholders(3)).toBe('?, ?, ?');

    const alice = await createUserSession('u_batch_alice', 'batch_alice', '大相册主人');

    // Seed 120 media items (> D1 100-parameter hard limit!)
    const mediaIds: string[] = [];
    const mediaInsertStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 120; i += 1) {
      const mid = `m_b_${String(i).padStart(3, '0')}`;
      mediaIds.push(mid);
      const key = `users/${alice.userId}/media/${mid}/original.jpg`;
      mediaInsertStmts.push(
        env.DB.prepare(
          'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).bind(
          mid,
          JSON.stringify({ id: mid, name: `${mid}.jpg`, kind: 'image', mime: 'image/jpeg', size: 100 }),
          key,
          key,
          key,
          `h_${mid}`,
          alice.userId,
        ),
      );
    }
    await env.DB.batch(mediaInsertStmts);

    // Direct queryInChunks verification with 120 IDs
    const directRows = await queryInChunks<{ id: string }>(env.DB, mediaIds, (chunk, ph) =>
      env.DB.prepare(`SELECT id FROM media WHERE id IN (${ph})`).bind(...chunk),
    );
    expect(directRows).toHaveLength(120);

    // Selection album with 120 photos -> POST, public GET, and owner GET /export must all succeed (no 503!)
    const albumRes = await SELF.fetch(`${ORIGIN}/api/selection/albums`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '120 张大选片相册',
        mediaIds,
        maxPicks: 50,
      }),
    });
    expect(albumRes.status).toBe(201);
    const createdAlbum = (await albumRes.json()) as { album: SelectionAlbumSummary; token: string };

    const pubRes = await SELF.fetch(
      `${ORIGIN}/api/selection/public/${encodeURIComponent(createdAlbum.token)}`,
    );
    expect(pubRes.status).toBe(200);
    const pubJson = (await pubRes.json()) as SelectionAlbumPublicResponse;
    expect(pubJson.media).toHaveLength(120);

    const expRes = await SELF.fetch(
      `${ORIGIN}/api/selection/albums/${createdAlbum.album.id}/export?format=json`,
      { headers: { cookie: alice.cookies } },
    );
    expect(expRes.status).toBe(200);

    // Seed 105 journeys (>100) and verify GET /api/trips/passport does not crash on media_revisit_links IN (...)
    const journeyStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 105; i += 1) {
      const jid = `j_pass_${String(i).padStart(3, '0')}`;
      journeyStmts.push(
        env.DB.prepare('INSERT INTO journeys (id, data, owner_id, version) VALUES (?, ?, ?, 1)').bind(
          jid,
          JSON.stringify({
            id: jid,
            title: `旅程 ${i}`,
            subtitle: '',
            startDate: '2026-01-01',
            endDate: '2026-01-02',
            visibility: 'private',
            coverId: null,
            stops: [],
            createdAt: '2026-01-02T00:00:00Z',
          }),
          alice.userId,
        ),
      );
    }
    await env.DB.batch(journeyStmts);

    const passportRes = await SELF.fetch(`${ORIGIN}/api/passport`, {
      headers: { cookie: alice.cookies },
    });
    expect(passportRes.status).toBe(200);
    const passportJson = (await passportRes.json()) as { totalJourneys: number };
    expect(passportJson.totalJourneys).toBe(105);
  });

  it('P1-21: rejects oversized multipart Content-Length with 413 on /api/media and /api/inbox/public/:token/upload before formData()', async () => {
    const alice = await createUserSession('u_oom_alice', 'oom_alice', '防爆内存用户');

    const oversizedMediaRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: alice.cookies,
        'x-travel-csrf': alice.csrfToken,
        'content-type': 'multipart/form-data; boundary=----test',
        'content-length': String(32 * 1024 * 1024),
      },
      body: '------test--',
    });
    expect(oversizedMediaRes.status).toBe(413);

    // Create inbox invite and send oversized Content-Length
    const invRes = await SELF.fetch(`${ORIGIN}/api/inbox/invites`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ title: '测试收件箱', maxFiles: 5, maxBytes: 10_000_000 }),
    });
    expect(invRes.status).toBe(201);
    const inv = (await invRes.json()) as { invite: InboxInviteRecord; token: string };

    const oversizedInboxRes = await SELF.fetch(
      `${ORIGIN}/api/inbox/public/${encodeURIComponent(inv.token)}/upload`,
      {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'multipart/form-data; boundary=----test',
          'content-length': String(32 * 1024 * 1024),
        },
        body: '------test--',
      },
    );
    expect(oversizedInboxRes.status).toBe(413);

    // Verify 413 rejection diagnostic logs were recorded
    const logRows = await env.DB.prepare(
      "SELECT category, status FROM app_logs WHERE category IN ('atlas', 'inbox') AND status = 413",
    ).all<{ category: string; status: number }>();
    expect(logRows.results.length).toBeGreaterThanOrEqual(2);
  });

  it('P1-26: prevents non-member user enumeration and separates multi-currency settlements in trips ledger', async () => {
    const alice = await createUserSession('u_tr_alice', 'tr_alice', '旅程主人');
    const bob = await createUserSession('u_tr_bob', 'tr_bob', '旅程协作者');
    const outsider = await createUserSession('u_tr_outsider', 'tr_outsider', '站内陌生人密名');

    await seedJourneyRow('j_mc', alice.userId, 'private', []);
    await env.DB.prepare(
      `INSERT INTO resource_members (id, resource_kind, resource_id, user_id, role, invited_by, created_at)
       VALUES ('rm_mc_bob', 'journey', 'j_mc', ?, 'collaborator', ?, ?)`,
    )
      .bind(bob.userId, alice.userId, new Date().toISOString())
      .run();

    // Reject non-member payerUserId (prevents user enumeration via resolveDisplayNames)
    const badPayerRes = await SELF.fetch(`${ORIGIN}/api/trips/j_mc/expenses`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '枚举测试',
        category: 'food',
        amountCents: 1000,
        currency: 'CNY',
        payerUserId: outsider.userId,
      }),
    });
    expect(badPayerRes.status).toBe(400);

    // Reject non-member split key
    const badSplitRes = await SELF.fetch(`${ORIGIN}/api/trips/j_mc/expenses`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '分摊枚举测试',
        category: 'food',
        amountCents: 1000,
        currency: 'CNY',
        splitMode: 'custom',
        splits: { [alice.userId]: 500, [outsider.userId]: 500 },
      }),
    });
    expect(badSplitRes.status).toBe(400);

    // Add CNY expense (Alice pays 10000 cents, equal split 5000/5000) and USD expense (Bob pays 4000 cents, equal split 2000/2000)
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/trips/j_mc/expenses`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({
            title: '国内机票',
            category: 'transport',
            amountCents: 10000,
            currency: 'CNY',
            splitMode: 'equal',
          }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/trips/j_mc/expenses`, {
          method: 'POST',
          headers: authHeaders(bob),
          body: JSON.stringify({
            title: '纽约酒店',
            category: 'lodging',
            amountCents: 4000,
            currency: 'USD',
            splitMode: 'equal',
          }),
        })
      ).status,
    ).toBe(201);

    const ledgerRes = await SELF.fetch(`${ORIGIN}/api/trips/j_mc/expenses`, {
      headers: { cookie: alice.cookies },
    });
    expect(ledgerRes.status).toBe(200);
    const ledger = (await ledgerRes.json()) as {
      summary: ExpenseSettlementSummary & {
        multiCurrency: boolean;
        currencies: string[];
        byCurrency: Record<string, ExpenseSettlementSummary>;
      };
    };

    // Multi-currency MUST NOT mix USD and CNY cents together!
    expect(ledger.summary.multiCurrency).toBe(true);
    expect(ledger.summary.currencies.sort()).toEqual(['CNY', 'USD']);
    expect(ledger.summary.byCurrency.CNY?.sharedTotalCents).toBe(10000);
    expect(ledger.summary.byCurrency.USD?.sharedTotalCents).toBe(4000);
    expect(ledger.summary.sharedTotalCents).not.toBe(14000);
    expect(ledger.summary.byCurrency.CNY?.transfers[0]).toMatchObject({
      fromUserId: bob.userId,
      toUserId: alice.userId,
      amountCents: 5000,
    });
    expect(ledger.summary.byCurrency.USD?.transfers[0]).toMatchObject({
      fromUserId: alice.userId,
      toUserId: bob.userId,
      amountCents: 2000,
    });
  });

  it('P1-27 & P2-10: blocks universe exhibit visibility escalation, hides sealed capsule linkedRefs, validates planetUserId, and serves accepted inbox PNG + standalone public exhibition media', async () => {
    const alice = await createUserSession('u_p27_alice', 'p27_alice', '爱丽丝');
    const bob = await createUserSession('u_p27_bob', 'p27_bob', '鲍勃');
    const admin = await createUserSession('u_p27_admin', 'p27_admin', '管理员', 'admin');

    // Alice has a private photo inside a private journey where Bob is a collaborator
    await seedMediaRow('m_priv_a', alice.userId);
    await seedJourneyRow('j_priv_a', alice.userId, 'private', ['m_priv_a']);
    await env.DB.prepare(
      `INSERT INTO resource_members (id, resource_kind, resource_id, user_id, role, invited_by, created_at)
       VALUES ('rm_p27_bob', 'journey', 'j_priv_a', ?, 'collaborator', ?, ?)`,
    )
      .bind(bob.userId, alice.userId, new Date().toISOString())
      .run();

    // Bob creates a PRIVATE exhibit referencing Alice's private media (allowed for private draft)
    const createExh = await SELF.fetch(`${ORIGIN}/api/universe/me/exhibits`, {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({
        sourceKind: 'media',
        targetId: 'm_priv_a',
        label: '私密草稿引用',
        visibility: 'private',
      }),
    });
    expect(createExh.status).toBe(201);
    const createdExh = (await createExh.json()) as { exhibit: { id: string } };

    // Bob tries to escalate exhibit visibility to 'public' or 'friends' via PATCH -> MUST 403!
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/universe/me/exhibits/${createdExh.exhibit.id}`, {
          method: 'PATCH',
          headers: authHeaders(bob),
          body: JSON.stringify({ visibility: 'public' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/universe/me/exhibits/${createdExh.exhibit.id}`, {
          method: 'PATCH',
          headers: authHeaders(bob),
          body: JSON.stringify({ visibility: 'friends' }),
        })
      ).status,
    ).toBe(403);

    // P2-10: Sealed time capsule hides linkedRefs before unlock_at & rejects nonexistent planetUserId
    const badPlanetCap = await SELF.fetch(`${ORIGIN}/api/capsules`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        recipientUserId: bob.userId,
        planetUserId: 'u_does_not_exist',
        unlockAt: Date.now() + 600_000,
        title: '无效星球胶囊',
        bodyText: '内容',
      }),
    });
    expect(badPlanetCap.status).toBe(404);

    const sealedCapRes = await SELF.fetch(`${ORIGIN}/api/capsules`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        recipientUserId: bob.userId,
        unlockAt: Date.now() + 600_000,
        title: '隐藏引用胶囊',
        bodyText: '秘密正文',
        linkedRefs: [{ kind: 'media', targetId: 'm_priv_a', label: '秘密照片标题' }],
      }),
    });
    expect(sealedCapRes.status).toBe(201);
    const sealedCap = ((await sealedCapRes.json()) as { capsule: TimeCapsuleRecord }).capsule;
    expect(sealedCap.linkedRefs).toEqual([]);

    const listCaps = (await (
      await SELF.fetch(`${ORIGIN}/api/capsules`, { headers: { cookie: bob.cookies } })
    ).json()) as { capsules: TimeCapsuleRecord[] };
    expect(listCaps.capsules[0]!.linkedRefs).toEqual([]);

    // P1-27: Standalone media referenced by a PUBLIC exhibition loads via /api/files/:mediaId for anonymous viewer
    await seedMediaRow('m_standalone_exh', alice.userId, {
      r2Bytes: new Uint8Array([1, 2, 3, 4]),
      thumbBytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      previewBytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
    });
    // Before exhibition is published, anonymous viewer gets 404
    expect((await SELF.fetch(`${ORIGIN}/api/files/m_standalone_exh?variant=preview`)).status).toBe(404);

    const exhPubRes = await SELF.fetch(`${ORIGIN}/api/exhibitions`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        title: '独立作品展',
        visibility: 'public',
        items: [{ mediaId: 'm_standalone_exh', wallIndex: 0 }],
      }),
    });
    expect(exhPubRes.status).toBe(201);
    // Now anonymous viewer can load preview (200) but STILL cannot load original (404)!
    expect((await SELF.fetch(`${ORIGIN}/api/files/m_standalone_exh?variant=preview`)).status).toBe(200);
    expect((await SELF.fetch(`${ORIGIN}/api/files/m_standalone_exh?variant=original`)).status).toBe(404);

    // P1-27: Accepted inbox PNG serves safely (with PNG tEXt chunk stripped) AND releases member submitter net-bytes
    const admInvRes = await SELF.fetch(`${ORIGIN}/api/inbox/invites`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ title: '站长 PNG 投稿箱', maxFiles: 5, maxBytes: 500_000 }),
    });
    expect(admInvRes.status).toBe(201);
    const admInv = (await admInvRes.json()) as { invite: InboxInviteRecord; token: string };

    const pngWithSecret = makePngWithTextChunk('PRIVATE_CAMERA_NOTE_XYZ');
    const inboxForm = new FormData();
    inboxForm.append('file', new File([new Uint8Array(pngWithSecret)], 'star.png', { type: 'image/png' }));
    const upRes = await SELF.fetch(
      `${ORIGIN}/api/inbox/public/${encodeURIComponent(admInv.token)}/upload`,
      {
        method: 'POST',
        headers: { origin: ORIGIN, cookie: alice.cookies, 'x-travel-csrf': alice.csrfToken },
        body: inboxForm,
      },
    );
    expect(upRes.status).toBe(201);
    const sub = ((await upRes.json()) as { submission: InboxSubmissionRecord }).submission;

    // Submitter Alice was charged net-bytes while pending
    const netBeforeAccept = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKeyUserNetBytes(alice.userId))
      .first<{ value: number }>();
    expect(Number(netBeforeAccept?.value ?? 0)).toBe(pngWithSecret.byteLength);

    // Admin accepts into admin library -> Alice's net-bytes MUST be released!
    const accRes = await SELF.fetch(`${ORIGIN}/api/inbox/submissions/${sub.id}/review`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ decision: 'accept' }),
    });
    expect(accRes.status).toBe(200);
    const accJson = (await accRes.json()) as { mediaId: string };

    const netAfterAccept = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKeyUserNetBytes(alice.userId))
      .first<{ value: number }>();
    expect(Number(netAfterAccept?.value ?? 0)).toBe(0);

    // Attach accepted inbox PNG to a public journey and fetch as anonymous -> 200 with tEXt chunk stripped!
    await seedJourneyRow('j_inbox_pub', admin.userId, 'public', [accJson.mediaId]);
    const servedPng = await SELF.fetch(`${ORIGIN}/api/files/${accJson.mediaId}?variant=preview`);
    expect(servedPng.status).toBe(200);
    const servedText = new TextDecoder('latin1').decode(await servedPng.arrayBuffer());
    expect(servedText).not.toContain('PRIVATE_CAMERA_NOTE_XYZ');
  });

  it('P1-27 & P2-11 & P2-12: releases derivative bytes on media delete & admin trash purge, cleans expired gdrive_tickets, and bounds admin/atlas/projects JSON', async () => {
    const legacyAdmin = await setupLegacyAdmin();
    const alice = await createUserSession('u_q_alice', 'q_alice', '配额用户');

    // Seed member media with original (1000B) + thumb (300B) + preview (500B) = 1800B total
    await seedMediaRow('m_del_deriv', alice.userId, {
      r2Bytes: new Uint8Array(1000),
      thumbBytes: new Uint8Array(300),
      previewBytes: new Uint8Array(500),
    });
    await seedMediaRow('m_purge_deriv', alice.userId, {
      r2Bytes: new Uint8Array(1200),
      thumbBytes: new Uint8Array(200),
      previewBytes: new Uint8Array(400),
    });
    await env.DB.prepare('INSERT INTO usage_limits (key, value) VALUES (?, ?)')
      .bind(usageKeyUserNetBytes(alice.userId), 3600)
      .run();

    // 1. DELETE /api/media/:id releases all 1800 bytes (original + derivatives)
    const delRes = await SELF.fetch(`${ORIGIN}/api/media/m_del_deriv`, {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(delRes.status).toBe(200);
    const netAfterDel = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKeyUserNetBytes(alice.userId))
      .first<{ value: number }>();
    expect(Number(netAfterDel?.value ?? 0)).toBe(1800);

    // 2. Move m_purge_deriv to admin trash and purge -> releases remaining 1800 bytes -> 0!
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/trash`, {
          method: 'POST',
          headers: authHeaders(legacyAdmin),
          body: JSON.stringify({ kind: 'media', id: 'm_purge_deriv' }),
        })
      ).status,
    ).toBe(200);

    const purgeRes = await SELF.fetch(`${ORIGIN}/api/admin/trash/purge`, {
      method: 'POST',
      headers: authHeaders(legacyAdmin),
      body: JSON.stringify({ all: true }),
    });
    expect(purgeRes.status).toBe(200);
    const netAfterPurge = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKeyUserNetBytes(alice.userId))
      .first<{ value: number }>();
    expect(Number(netAfterPurge?.value ?? 0)).toBe(0);

    // 3. P2-11: Maintenance cleanup deletes expired gdrive_tickets
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 600_000).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO gdrive_tickets (id, share_id, drive_file_id, kind, expires_at, visitor_id, created_at)
         VALUES ('gdt_exp', 'sh1', 'df1', 'file', ?, 'v1', ?)`,
      ).bind(pastIso, pastIso),
      env.DB.prepare(
        `INSERT INTO gdrive_tickets (id, share_id, drive_file_id, kind, expires_at, visitor_id, created_at)
         VALUES ('gdt_live', 'sh1', 'df1', 'file', ?, 'v1', ?)`,
      ).bind(futureIso, pastIso),
    ]);
    const cleanRes = await SELF.fetch(`${ORIGIN}/api/admin/maintenance/cleanup`, {
      method: 'POST',
      headers: authHeaders(legacyAdmin, false),
    });
    expect(cleanRes.status).toBe(200);
    const cleanJson = (await cleanRes.json()) as {
      expiredTickets: number;
      expiredGdriveTickets: number;
    };
    expect(cleanJson.expiredGdriveTickets).toBe(1);
    expect(cleanJson.expiredTickets).toBeGreaterThanOrEqual(1);
    expect(
      await env.DB.prepare("SELECT id FROM gdrive_tickets WHERE id = 'gdt_exp'").first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM gdrive_tickets WHERE id = 'gdt_live'").first(),
    ).not.toBeNull();

    // 4. P2-12: Bounded JSON enforcement on admin, projects, and atlas PATCH /api/media (still allowing JSON arrays!)
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/settings`, {
          method: 'PATCH',
          headers: authHeaders(legacyAdmin),
          body: JSON.stringify({ title: 'x', padding: 'a'.repeat(80_000) }),
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/projects`, {
          method: 'POST',
          headers: authHeaders(legacyAdmin),
          body: JSON.stringify({ title: 'x', padding: 'a'.repeat(80_000) }),
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/media`, {
          method: 'PATCH',
          headers: authHeaders(legacyAdmin),
          body: JSON.stringify([{ id: 'm1', caption: 'a'.repeat(270_000) }]),
        })
      ).status,
    ).toBe(413);

    // PATCH /api/media still accepts valid top-level array payloads!
    await seedMediaRow('m_arr_patch', '');
    const arrPatchRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'PATCH',
      headers: authHeaders(legacyAdmin),
      body: JSON.stringify([{ id: 'm_arr_patch', caption: '数组批量更新成功' }]),
    });
    expect(arrPatchRes.status).toBe(200);
  });

  it('P2-9 & P3-7 & P3-8 & P3-9: covers social block/notification refresh, legacy admin comment delete, private journey comments, planner/sky-logs ref authz, selection read-only export, and arcade merge rate limit', async () => {
    const legacyAdmin = await setupLegacyAdmin();
    const alice = await createUserSession('u_p29_alice', 'p29_alice', '爱丽丝');
    const bob = await createUserSession('u_p29_bob', 'p29_bob', '鲍勃');
    const stranger = await createUserSession('u_p29_stranger', 'p29_stranger', '路人');

    // P2-9: Friend request declined -> read notification -> re-send refreshes read_at = NULL
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/social/friends/request`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ userId: bob.userId }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/social/notifications/read-all`, {
          method: 'POST',
          headers: authHeaders(bob, false),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/social/friends/${alice.userId}/respond`, {
          method: 'POST',
          headers: authHeaders(bob),
          body: JSON.stringify({ action: 'decline' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/social/friends/request`, {
          method: 'POST',
          headers: authHeaders(alice),
          body: JSON.stringify({ userId: bob.userId }),
        })
      ).status,
    ).toBe(201);

    const bobNotifs = (await (
      await SELF.fetch(`${ORIGIN}/api/social/notifications`, { headers: { cookie: bob.cookies } })
    ).json()) as { unreadCount: number; items: Array<{ readAt: string | null }> };
    expect(bobNotifs.unreadCount).toBe(1);
    expect(bobNotifs.items[0]!.readAt).toBeNull();

    // P2-9: Alice blocks Bob; Bob attempts reverse block -> blocked_by stays Alice (cannot overwrite & self-unblock)
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/social/friends/${bob.userId}/block`, {
          method: 'POST',
          headers: authHeaders(alice, false),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/social/friends/${alice.userId}/block`, {
          method: 'POST',
          headers: authHeaders(bob, false),
        })
      ).status,
    ).toBe(200);
    const relRow = await env.DB.prepare(
      'SELECT status, blocked_by FROM user_relationships WHERE user_a = ? AND user_b = ?',
    )
      .bind(alice.userId < bob.userId ? alice.userId : bob.userId, alice.userId < bob.userId ? bob.userId : alice.userId)
      .first<{ status: string; blocked_by: string }>();
    expect(relRow).toEqual({ status: 'blocked', blocked_by: alice.userId });

    // P3-9 & P2-9: Private journey comments readable by owner, collaborator, and valid share link; legacy admin can delete comments
    const shareTok = 'priv_share_token_123456';
    await seedJourneyRow('j_priv_cmt', alice.userId, 'private', [], shareTok);
    await env.DB.prepare(
      `INSERT INTO resource_members (id, resource_kind, resource_id, user_id, role, invited_by, created_at)
       VALUES ('rm_cmt_bob', 'journey', 'j_priv_cmt', ?, 'viewer', ?, ?)`,
    )
      .bind(bob.userId, alice.userId, new Date().toISOString())
      .run();
    await env.DB.prepare(
      `INSERT INTO journey_comments (id, journey_id, user_id, content, status, created_at)
       VALUES ('cmt_p39', 'j_priv_cmt', ?, '私密旅程留言', 'visible', ?)`,
    )
      .bind(alice.userId, new Date().toISOString())
      .run();

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_priv_cmt/comments`, {
          headers: { cookie: alice.cookies },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_priv_cmt/comments`, {
          headers: { cookie: bob.cookies },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_priv_cmt/comments?share=${shareTok}`)
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_priv_cmt/comments`, {
          headers: { cookie: stranger.cookies },
        })
      ).status,
    ).toBe(404);

    // Legacy security_sessions admin (no ctx.user!) can DELETE comment
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_priv_cmt/comments/cmt_p39`, {
          method: 'DELETE',
          headers: authHeaders(legacyAdmin, false),
        })
      ).status,
    ).toBe(200);

    // P3-7: planner & sky-logs reject unauthorized foreign journeyId / planId / linkedMediaIds
    await seedMediaRow('m_alice_only', alice.userId);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/planner/plans`, {
          method: 'POST',
          headers: authHeaders(stranger),
          body: JSON.stringify({
            title: '越权计划',
            journeyId: 'j_priv_cmt',
            lat: 30,
            lng: 101,
            planDate: '2026-08-01',
            config: { sensor: 'ff', focalLengthMm: 24, aperture: 2.8, iso: 3200, ndStops: 0, focusDistanceM: 5, target: 'milky_way' },
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/user/sky-logs`, {
          method: 'POST',
          headers: authHeaders(stranger),
          body: JSON.stringify({
            lat: 30,
            lng: 101,
            linkedMediaIds: ['m_alice_only'],
          }),
        })
      ).status,
    ).toBe(403);

    // P3-8: selection GET /export performs ZERO DB writes (does not unlock achievement before POST /submit)
    const selRes = await SELF.fetch(`${ORIGIN}/api/selection/albums`, {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ title: '只读导出验证', mediaIds: ['m_alice_only'], maxPicks: 1 }),
    });
    expect(selRes.status).toBe(201);
    const selData = (await selRes.json()) as { album: SelectionAlbumSummary };
    const roExpRes = await SELF.fetch(
      `${ORIGIN}/api/selection/albums/${selData.album.id}/export?format=json`,
      { headers: { cookie: alice.cookies } },
    );
    expect(roExpRes.status).toBe(200);
    const roExpJson = (await roExpRes.json()) as { achievementUnlocked: boolean };
    expect(roExpJson.achievementUnlocked).toBe(false);

    // P3-8: arcade /api/arcade/bests/merge enforces user-level rate limit (30/15m -> 31st is 429)
    for (let i = 0; i < 30; i += 1) {
      const r = await SELF.fetch(`${ORIGIN}/api/arcade/bests/merge`, {
        method: 'POST',
        headers: authHeaders(stranger),
        body: JSON.stringify({ bests: { dino: 100 + i } }),
      });
      expect(r.status).toBe(200);
    }
    const blockedMerge = await SELF.fetch(`${ORIGIN}/api/arcade/bests/merge`, {
      method: 'POST',
      headers: authHeaders(stranger),
      body: JSON.stringify({ bests: { dino: 999 } }),
    });
    expect(blockedMerge.status).toBe(429);
  });
});
