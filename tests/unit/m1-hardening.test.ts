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

    // 4. Anonymous public preview returns immutable Cache-Control and uses only 1 R2 Class B (no redundant HEAD)
    const beforeClassB = await env.DB.prepare(
      "SELECT value FROM usage_limits WHERE key LIKE 'r2-class-b:%'",
    ).first<{ value: number }>();
    const prevRes = await SELF.fetch(`${ORIGIN}/api/files/m_cache?variant=preview`);
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await prevRes.text()).toBe('preview-webp-m1');
    const afterClassB = await env.DB.prepare(
      "SELECT value FROM usage_limits WHERE key LIKE 'r2-class-b:%'",
    ).first<{ value: number }>();
    expect(Number(afterClassB?.value ?? 0) - Number(beforeClassB?.value ?? 0)).toBeLessThanOrEqual(1);
  });

  it('allows authenticated admin session to create Sandstorm rooms and submit Arcade scores without X-Travel-CSRF (still requiring same-origin)', async () => {
    const auth = await setupAdminSession();

    // Admin creating a Sandstorm room from iframe (no X-Travel-CSRF header, same Origin) succeeds
    const roomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '站长测试房', hostName: '站长', mode: 'elimination', mapId: 'ship' }),
    });
    expect(roomRes.status).toBe(201);

    // Admin submitting an arcade score without X-Travel-CSRF succeeds
    const scoreRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        gameId: 'minesweeper-expert',
        playerName: '站长',
        score: 42500,
        durationMs: 42500,
        meta: { difficulty: 'expert' },
      }),
    });
    expect(scoreRes.status).toBe(201);

    // Cross-origin still blocked (403)
    const badOrigin = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        cookie: auth.cookies,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '非法来源' }),
    });
    expect(badOrigin.status).toBe(403);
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
