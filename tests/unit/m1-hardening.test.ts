import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import type { AppBindings } from '../../src/server/types';
import { qrToStyledSvg } from '../../src/client/lib/qr-svg';
import {
  createMd5Hasher,
  createSha1Hasher,
  createSha256Hasher,
  hashFileStreaming,
} from '../../src/client/features/toolkit/shared/streaming-hash';

const ORIGIN = 'http://127.0.0.1:5173';

function solvePowSync(nonce: string, difficulty: number): string {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? 0xff << (8 - remBits) : 0;
  const encoder = new TextEncoder();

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

async function setupUserSession(username = 'm1_player', displayName = 'M1玩家') {
  await env.DB.prepare(
    `INSERT INTO security_settings (key, value) VALUES ('registration_policy', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(
      JSON.stringify({
        mode: 'open',
        dailyCap: 100,
        powBits: 10,
        maxPerIp24h: 50,
        maxPerSubnet24h: 100,
        maxPerVisitor24h: 50,
        minFormMs: 0,
      }),
    )
    .run();

  const chalRes = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`);
  expect(chalRes.status).toBe(200);
  const cookiesAfterChal = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = (await chalRes.json()) as { challengeId: string; nonce: string; difficulty: number };
  const powSolution = solvePowSync(chal.nonce, chal.difficulty);

  const regRes = await SELF.fetch(`${ORIGIN}/api/account/register`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      cookie: cookiesAfterChal,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username,
      displayName,
      password: 'm1-user-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(cookiesAfterChal, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: { id: string; displayName: string } };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

async function setupAdminSession() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'm1-hardening-password-2026' }),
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

describe('M1 Hardening: Cache-Control, F2.7 privacy, admin gameplay CSRF, backup SQL mode, QR & streaming hash', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('preserves route Cache-Control on /api/library and /api/files, blocks anonymous variant=original, and charges 1 R2 Class B per full GET', async () => {
    const auth = await setupAdminSession();
    const previewBytes = new TextEncoder().encode('preview-webp-m1');
    const origBytes = new TextEncoder().encode('original-raw-exif-gps');

    await env.MEDIA.put('atlas/m_cache/thumb-600.webp', previewBytes);
    await env.MEDIA.put('atlas/m_cache/preview-1600.webp', previewBytes);
    await env.MEDIA.put('atlas/m_cache/original.jpg', origBytes);

    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id, data) VALUES (?, ?)').bind(
        'j_pub_m1',
        JSON.stringify({
          id: 'j_pub_m1',
          title: '公开旅途',
          subtitle: '',
          startDate: '2026-10-01',
          endDate: '2026-10-02',
          visibility: 'public',
          coverId: 'm_cache',
          stops: [],
          createdAt: '2026-10-02T00:00:00Z',
        }),
      ),
      env.DB.prepare('INSERT INTO journey_media (media_id, journey_id) VALUES (?, ?)').bind(
        'm_cache',
        'j_pub_m1',
      ),
      env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(
        'm_cache',
        JSON.stringify({ id: 'm_cache', name: 'pic.jpg', mime: 'image/jpeg', size: origBytes.byteLength }),
        'atlas/m_cache/original.jpg',
        'atlas/m_cache/thumb-600.webp',
        'atlas/m_cache/preview-1600.webp',
        'hash-m1-cache-unique',
      ),
    ]);

    // 1. /api/library sends private, no-cache (not no-store) so ETag 304 works
    const libRes = await SELF.fetch(`${ORIGIN}/api/library`);
    expect(libRes.status).toBe(200);
    expect(libRes.headers.get('cache-control')).toBe('private, no-cache');

    // 2. F2.7: anonymous visitor CANNOT fetch variant=original
    const anonOrig = await SELF.fetch(`${ORIGIN}/api/files/m_cache?variant=original`);
    expect(anonOrig.status).toBe(404);

    // 3. Authenticated admin CAN fetch variant=original
    const adminOrig = await SELF.fetch(`${ORIGIN}/api/files/m_cache?variant=original`, {
      headers: { cookie: auth.cookies },
    });
    expect(adminOrig.status).toBe(200);
    expect(await adminOrig.text()).toBe('original-raw-exif-gps');

    // 4. P1-27: Anonymous public preview returns short revalidatable Cache-Control + ETag (supports 304)
    //    and uses at most 1 R2 Class B (no redundant HEAD)
    const beforeClassB = await env.DB.prepare(
      "SELECT value FROM usage_limits WHERE key LIKE 'r2-class-b:%'",
    ).first<{ value: number }>();
    const prevRes = await SELF.fetch(`${ORIGIN}/api/files/m_cache?variant=preview`);
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');
    const etag = prevRes.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(await prevRes.text()).toBe('preview-webp-m1');
    const afterClassB = await env.DB.prepare(
      "SELECT value FROM usage_limits WHERE key LIKE 'r2-class-b:%'",
    ).first<{ value: number }>();
    expect(Number(afterClassB?.value ?? 0) - Number(beforeClassB?.value ?? 0)).toBeLessThanOrEqual(1);

    // Conditional revalidation with matching ETag returns 304 without extra R2 read
    const revalRes = await SELF.fetch(`${ORIGIN}/api/files/m_cache?variant=preview`, {
      headers: { 'if-none-match': etag! },
    });
    expect(revalRes.status).toBe(304);
    expect(revalRes.headers.get('etag')).toBe(etag);
    expect(revalRes.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');
    const afterRevalClassB = await env.DB.prepare(
      "SELECT value FROM usage_limits WHERE key LIKE 'r2-class-b:%'",
    ).first<{ value: number }>();
    expect(Number(afterRevalClassB?.value ?? 0)).toBe(Number(afterClassB?.value ?? 0));
  });

  it('enforces authenticated user session, X-Travel-CSRF, and same-origin on Sandstorm rooms/matches and Arcade scores', async () => {
    const soloMatchBody = {
      roomCode: 'SOLO01',
      source: 'solo',
      mode: 'elimination',
      winnerTeam: 'blue',
      scoreRed: 2,
      scoreBlue: 5,
      mvpName: '伪造名字',
      mvpKills: 8,
      mvpDeaths: 2,
      mvpHeadshots: 4,
      durationMs: 120000,
      playerCount: 1,
      botCount: 4,
      players: [
        {
          id: 'p1',
          name: '伪造名字',
          team: 'blue',
          isBot: false,
          kills: 8,
          deaths: 2,
          assists: 1,
          headshots: 4,
          damage: 900,
          score: 180,
        },
      ],
    };
    const scoreBody = {
      gameId: 'minesweeper-expert',
      playerName: '伪造榜首',
      score: 42500,
      durationMs: 42500,
      meta: { difficulty: 'expert' },
    };

    // (a) Unauthenticated same-origin requests must get 401
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ name: '未登录测试房', mode: 'elimination', mapId: 'ship' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(soloMatchBody),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(scoreBody),
        })
      ).status,
    ).toBe(401);

    // Legacy single-password admin session (without user account) is blocked by CSRF if header omitted (403)
    // and rejected by requireCloudUser even with X-Travel-CSRF (401)
    const legacyAdmin = await setupAdminSession();
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: legacyAdmin.cookies,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: '无CSRF测试', mode: 'elimination', mapId: 'ship' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: legacyAdmin.cookies,
            'x-travel-csrf': legacyAdmin.csrfToken,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: '仅旧管理员', mode: 'elimination', mapId: 'ship' }),
        })
      ).status,
    ).toBe(401);

    // (b) Logged-in user WITHOUT X-Travel-CSRF must get 403 on all 3 gameplay mutation endpoints
    const userAuth = await setupUserSession('m1_csrf_user', 'M1特勤');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: userAuth.cookies,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: '缺CSRF房', mode: 'elimination', mapId: 'ship' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: userAuth.cookies,
            'content-type': 'application/json',
          },
          body: JSON.stringify(soloMatchBody),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: userAuth.cookies,
            'content-type': 'application/json',
          },
          body: JSON.stringify(scoreBody),
        })
      ).status,
    ).toBe(403);

    // (c) Logged-in user WITH X-Travel-CSRF & same-origin succeeds (201)
    const roomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: userAuth.cookies,
        'x-travel-csrf': userAuth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '站长测试房', hostName: '伪造房主', mode: 'elimination', mapId: 'ship' }),
    });
    expect(roomRes.status).toBe(201);
    const roomJson = (await roomRes.json()) as { room: { hostName: string } };
    expect(roomJson.room.hostName).toBe('M1特勤');

    const matchRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: userAuth.cookies,
        'x-travel-csrf': userAuth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify(soloMatchBody),
    });
    expect(matchRes.status).toBe(201);
    const matchJson = (await matchRes.json()) as {
      match: { mvpName: string; players: Array<{ name: string }> };
    };
    expect(matchJson.match.mvpName).toBe('M1特勤');
    expect(matchJson.match.players[0]?.name).toBe('M1特勤');

    const scoreRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: userAuth.cookies,
        'x-travel-csrf': userAuth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify(scoreBody),
    });
    expect(scoreRes.status).toBe(201);
    const scoreJson = (await scoreRes.json()) as { entry: { playerName: string; verified?: boolean } };
    expect(scoreJson.entry.playerName).toBe('M1特勤');
    expect(scoreJson.entry.verified).toBe(true);

    // Cross-origin still blocked (403) even with valid user cookie + CSRF token
    const badOriginRoom = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        cookie: userAuth.cookies,
        'x-travel-csrf': userAuth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '非法来源' }),
    });
    expect(badOriginRoom.status).toBe(403);

    const badOriginScore = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        cookie: userAuth.cookies,
        'x-travel-csrf': userAuth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify(scoreBody),
    });
    expect(badOriginScore.status).toBe(403);
  });

  it('supports lightweight SQL backup mode (?mode=sql) with zero R2 subrequests and includes map_id & security_blocks', async () => {
    const auth = await setupAdminSession();
    await env.DB.prepare(
      "INSERT INTO security_blocks (id, type, value, reason, created_at) VALUES ('blk1', 'ip', '198.51.100.5', 'abuse', 1700000000000)",
    ).run();

    const res = await SELF.fetch(`${ORIGIN}/api/admin/backup?mode=sql`, {
      headers: { cookie: auth.cookies },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      version: string;
      sql: string;
      sqlSha256: string;
      objectKeys: string[];
    };
    expect(json.version).toBe('cloudflare-2');
    expect(json.sqlSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(json.sql).toContain('CREATE TABLE IF NOT EXISTS security_blocks');
    expect(json.sql).toContain('INSERT INTO security_blocks');
    expect(json.sql).toContain('map_id');
    // Text columns in SQL dump are safely hex-encoded via CAST(X'...' AS TEXT)
    const ipHex = Array.from(new TextEncoder().encode('198.51.100.5'))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(json.sql).toContain(ipHex);
  });

  it('produces structured evenodd QR paths for rounded/dots styles and matches RFC test vectors for streaming SHA-256, SHA-1, and MD5', async () => {
    const rounded = qrToStyledSvg('https://lvtushouji.xyz', { dotStyle: 'rounded' });
    expect(rounded.paths).toHaveLength(2);
    expect(rounded.paths[0]?.fillRule).toBe('evenodd');
    expect(rounded.paths[0]?.d.length).toBeGreaterThan(20);
    expect(rounded.paths[1]?.fillRule).toBeUndefined();

    // Standard RFC / FIPS test vector for "abc"
    const abc = new TextEncoder().encode('abc');
    const s256 = createSha256Hasher();
    s256.update(abc.subarray(0, 1));
    s256.update(abc.subarray(1));
    expect(s256.digestHex()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

    const s1 = createSha1Hasher();
    s1.update(abc);
    expect(s1.digestHex()).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');

    const m5 = createMd5Hasher();
    m5.update(abc);
    expect(m5.digestHex()).toBe('900150983cd24fb0d6963f7d28e17f72');

    const blob = new Blob(['The quick brown fox jumps over the lazy dog']);
    const streamed = await hashFileStreaming(blob, {
      chunkBytes: 7,
      algorithms: ['sha256', 'sha1', 'md5'],
    });
    expect(streamed.sha256).toBe('d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
    expect(streamed.sha1).toBe('2fd4e1c67a2d28fced849ee1bb76e7391b93eb12');
    expect(streamed.md5).toBe('9e107d9d372bb6826bd81d3542a419d6');
  });
});
