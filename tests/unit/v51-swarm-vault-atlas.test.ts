import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import mig0001 from '../../migrations/0001_init.sql?raw';
import mig0002 from '../../migrations/0002_expansion.sql?raw';
import mig0003 from '../../migrations/0003_clipboard.sql?raw';
import mig0004 from '../../migrations/0004_arcade.sql?raw';
import mig0005 from '../../migrations/0005_arena.sql?raw';
import mig0006 from '../../migrations/0006_arena_v3.sql?raw';
import mig0007 from '../../migrations/0007_perf_and_features.sql?raw';
import mig0008 from '../../migrations/0008_user_accounts.sql?raw';
import mig0009 from '../../migrations/0009_sandstorm_v5.sql?raw';
import mig0010 from '../../migrations/0010_v51_hardening.sql?raw';
import {
  CURRENT_SCHEMA_VERSION,
  ensureSchema,
  LATEST_MIGRATION_NAME,
  resetSchemaReadyForTests,
} from '../../src/server/db/schema';
import type { AppBindings } from '../../src/server/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';

function splitSqlStatements(sql: string): string[] {
  const withoutLineComments = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  return withoutLineComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function execSqlScript(db: D1Database, sql: string): Promise<void> {
  for (const stmt of splitSqlStatements(sql)) {
    await db.prepare(stmt).run();
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function setupAdmin() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'v51-admin-password-2026' }),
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

function adminHeaders(auth: { cookies: string; csrfToken: string }, withJson = true) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

async function uploadVaultFile(
  auth: { cookies: string; csrfToken: string },
  name: string,
  payload: Uint8Array<ArrayBuffer>,
  mime = 'text/plain',
): Promise<{ uploadId: string; fileId: string }> {
  const sha = await sha256Hex(payload);
  const initRes = await SELF.fetch(`${ORIGIN}/api/vault/uploads/init`, {
    method: 'POST',
    headers: adminHeaders(auth),
    body: JSON.stringify({
      name,
      mime,
      size: payload.byteLength,
      sha256: sha,
      totalChunks: 1,
    }),
  });
  expect(initRes.status).toBe(200);
  const { uploadId } = (await initRes.json()) as { uploadId: string };

  const chunkRes = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${uploadId}/chunk`, {
    method: 'PUT',
    headers: {
      ...adminHeaders(auth, false),
      'content-type': 'application/octet-stream',
      'x-chunk-index': '0',
    },
    body: payload,
  });
  expect(chunkRes.status).toBe(200);

  const completeRes = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${uploadId}/complete`, {
    method: 'POST',
    headers: adminHeaders(auth),
    body: JSON.stringify({}),
  });
  expect(completeRes.status).toBe(200);
  const { fileId } = (await completeRes.json()) as { fileId: string };
  return { uploadId, fileId };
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

function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function makeSyntheticExifJpeg(secretTag: string): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const soi = new Uint8Array([0xff, 0xd8]);
  const app0 = makeJpegSegment(0xe0, enc.encode('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00'));
  const app1 = makeJpegSegment(0xe1, enc.encode(`Exif\0\0SECRET_GPS_${secretTag}`));
  const app2Icc = makeJpegSegment(0xe2, enc.encode('ICC_PROFILE\0\x01\x01SRGB_DATA'));
  const app2Mpf = makeJpegSegment(0xe2, enc.encode(`MPF\0MPF_SECRET_${secretTag}`));
  const com = makeJpegSegment(0xfe, enc.encode(`COMMENT_${secretTag}`));
  const dqt = makeJpegSegment(0xdb, new Uint8Array([0, 16, 11, 10, 16, 24, 40, 51]));
  const sof0 = makeJpegSegment(0xc0, new Uint8Array([8, 0, 16, 0, 24, 1, 1, 0x11, 0]));
  const sosAndEoi = new Uint8Array([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0xaa, 0xbb, 0xff, 0x00, 0xcc, 0xdd, 0x11, 0x22, 0x33, 0x44,
    0xff, 0xd9,
  ]);
  const trailingPayload = enc.encode(`TRAILING_LIVEPHOTO_${secretTag}`);
  return concatBytes([soi, app0, app1, app2Icc, app2Mpf, com, dqt, sof0, sosAndEoi, trailingPayload]);
}

function makeMinimalWebp(tag: string): Uint8Array<ArrayBuffer> {
  const payload = new TextEncoder().encode(`WEBP_SAFE_${tag}`);
  const riffSize = 4 + 8 + payload.byteLength;
  const out = new Uint8Array(8 + riffSize);
  out.set(new TextEncoder().encode('RIFF'), 0);
  new DataView(out.buffer).setUint32(4, riffSize, true);
  out.set(new TextEncoder().encode('WEBP'), 8);
  out.set(new TextEncoder().encode('VP8 '), 12);
  new DataView(out.buffer).setUint32(16, payload.byteLength, true);
  out.set(payload, 20);
  return out;
}

async function clearR2(bucket: R2Bucket): Promise<void> {
  const listed = await bucket.list();
  if (listed.objects.length > 0) {
    await bucket.delete(listed.objects.map((o) => o.key));
  }
}

describe('V5.1 Hardening: Migrations 0010, Vault (B01/B02/S07/B06/B07/B11/R01), Recycle Bin (R02), and Atlas (S08/ETag)', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await env.DB.prepare('DELETE FROM vault_upload_chunks').run().catch(() => {});
    await clearR2(env.MEDIA);
  });

  it('B10 & S12-idx: applies 0001..0010 cleanly on fresh D1, deduplicates conflicts, creates all required indexes, and respects d1_migrations in ensureSchema', async () => {
    // Drop every table to simulate a completely empty D1 DB
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all<{ name: string }>();
    for (const row of tables.results) {
      await env.DB.prepare(`DROP TABLE IF EXISTS "${row.name}"`).run();
    }
    resetSchemaReadyForTests();

    // Apply 0001..0009 sequentially
    for (const sql of [
      mig0001,
      mig0002,
      mig0003,
      mig0004,
      mig0005,
      mig0006,
      mig0007,
      mig0008,
      mig0009,
    ]) {
      await execSqlScript(env.DB, sql);
    }

    // Seed pre-0010 duplicate vault_shares.passcode_lookup, duplicate parkour rows, and legacy minesweeper row
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO vault_shares (id,file_id,passcode_hash,passcode_salt,passcode_lookup,note,max_downloads,downloads,expires_at,created_at,revoked_at)
         VALUES ('vs_old','f1','h1','s1','dup_lookup','old',5,0,'2027-01-01T00:00:00Z','2026-01-01T00:00:00Z',NULL)`,
      ),
      env.DB.prepare(
        `INSERT INTO vault_shares (id,file_id,passcode_hash,passcode_salt,passcode_lookup,note,max_downloads,downloads,expires_at,created_at,revoked_at)
         VALUES ('vs_new','f2','h2','s2','dup_lookup','new',5,0,'2027-01-01T00:00:00Z','2026-02-01T00:00:00Z',NULL)`,
      ),
      env.DB.prepare(
        `INSERT INTO sandstorm_parkour_scores (id,user_id,username,map_id,track,time_ms,checkpoints_used,peak_speed,created_at)
         VALUES ('pk_slow','u1','alpha','orbital','hardcore',67000,1,12.5,'2026-01-01T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO sandstorm_parkour_scores (id,user_id,username,map_id,track,time_ms,checkpoints_used,peak_speed,created_at)
         VALUES ('pk_fast_late','u1','alpha','orbital','hardcore',65000,0,13.5,'2026-01-02T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO sandstorm_parkour_scores (id,user_id,username,map_id,track,time_ms,checkpoints_used,peak_speed,created_at)
         VALUES ('pk_fast_early','u1','alpha','orbital','hardcore',65000,0,13.5,'2026-01-01T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO arcade_scores (id,game_id,player_name,score,duration_ms,meta_json,visitor_id,created_at,user_id)
         VALUES ('ms_legacy','minesweeper','p1',45000,45000,'{"difficulty":"expert"}','v1','2026-01-01T00:00:00Z','')`,
      ),
    ]);

    // Apply 0010_v51_hardening.sql
    await execSqlScript(env.DB, mig0010);

    // 1. Verify parkour dedup kept fastest + earliest tie-breaker ('pk_fast_early')
    const parkourRows = await env.DB.prepare(
      'SELECT id, time_ms FROM sandstorm_parkour_scores',
    ).all<{ id: string; time_ms: number }>();
    expect(parkourRows.results).toEqual([{ id: 'pk_fast_early', time_ms: 65000 }]);

    // 2. Verify vault_shares disambiguated older row and kept newest row with original lookup
    const shareRows = await env.DB.prepare(
      'SELECT id, passcode_lookup FROM vault_shares ORDER BY id ASC',
    ).all<{ id: string; passcode_lookup: string }>();
    expect(shareRows.results).toEqual([
      { id: 'vs_new', passcode_lookup: 'dup_lookup' },
      { id: 'vs_old', passcode_lookup: 'dup_lookup:dup:vs_old' },
    ]);

    // 3. Verify legacy minesweeper row split to minesweeper-expert
    const msRow = await env.DB.prepare("SELECT game_id FROM arcade_scores WHERE id='ms_legacy'").first<{
      game_id: string;
    }>();
    expect(msRow?.game_id).toBe('minesweeper-expert');

    // 4. Verify all frozen DDL table & index names exist
    const indexes = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='index'",
    ).all<{ name: string }>();
    const indexNames = new Set(indexes.results.map((r) => r.name));
    expect(indexNames.has('idx_sandstorm_parkour_user_map_track')).toBe(true);
    expect(indexNames.has('idx_vault_shares_passcode_lookup_unique')).toBe(true);
    expect(indexNames.has('idx_vault_upload_chunks_upload')).toBe(true);
    expect(indexNames.has('idx_security_limits_start')).toBe(true);
    expect(indexNames.has('idx_security_sessions_expires')).toBe(true);
    expect(indexNames.has('idx_user_sessions_expires')).toBe(true);
    expect(indexNames.has('idx_security_visitors_last_seen')).toBe(true);
    expect(indexNames.has('idx_vault_uploads_state_updated')).toBe(true);

    // 5. Verify 0010 migration stamped '10' while schema.ts progressed cleanly to v23 & d1_migrations short-circuit works safely
    expect(CURRENT_SCHEMA_VERSION).toBe('23');
    const ver = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__schema_version__'",
    ).first<{ data: string }>();
    expect(ver?.data).toBe('10');

    // Simulate wrangler d1_migrations table without __schema_version__ row
    await env.DB.prepare("DELETE FROM admin_settings WHERE key='__schema_version__'").run();
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)',
    ).run();
    await env.DB.prepare('INSERT INTO d1_migrations (name) VALUES (?)')
      .bind(LATEST_MIGRATION_NAME)
      .run();
    resetSchemaReadyForTests();
    await ensureSchema(env.DB);
    // Because d1_migrations already had 0010, ensureSchema skipped applySchema (so __schema_version__ was not rewritten)
    const stillNull = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__schema_version__'",
    ).first<{ data: string }>();
    expect(stillNull).toBeNull();

    // Clean up synthetic d1_migrations table
    await env.DB.prepare('DROP TABLE IF EXISTS d1_migrations').run();
  });

  it('B01: enforces case-insensitive passcode uniqueness across active, revoked, expired, and concurrent share creations', async () => {
    const auth = await setupAdmin();
    const fileA = await uploadVaultFile(auth, 'a.txt', new TextEncoder().encode('content-A'));
    const fileB = await uploadVaultFile(auth, 'b.txt', new TextEncoder().encode('content-B'));

    // Create share for a.txt with 'Ab12Xy'
    const shareA = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ fileId: fileA.fileId, maxDownloads: 5, expiresIn: 3600, passcode: 'Ab12Xy' }),
    });
    expect(shareA.status).toBe(201);
    const shareAJson = (await shareA.json()) as { share: { id: string } };

    // Case-variant duplicate 'ab12xy' for b.txt MUST return 409
    const dupRes = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ fileId: fileB.fileId, maxDownloads: 5, expiresIn: 3600, passcode: 'ab12xy' }),
    });
    expect(dupRes.status).toBe(409);

    // Original code still resolves strictly to a.txt
    const redeemA = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'AB12XY' }),
    });
    expect(redeemA.status).toBe(200);
    expect(((await redeemA.json()) as { fileName: string }).fileName).toBe('a.txt');

    // Revoke shareA -> reusing 'AB12XY' for b.txt MUST STILL return 409 (tombstone preserved)
    const revokeRes = await SELF.fetch(`${ORIGIN}/api/vault/shares/${shareAJson.share.id}/revoke`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({}),
    });
    expect(revokeRes.status).toBe(200);

    const reuseRevoked = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ fileId: fileB.fileId, maxDownloads: 5, expiresIn: 3600, passcode: 'AB12XY' }),
    });
    expect(reuseRevoked.status).toBe(409);

    // Old link still sees share_revoked (403), never drifts to b.txt
    const oldAfterRevoke = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'Ab12Xy' }),
    });
    expect(oldAfterRevoke.status).toBe(403);

    // Expired share tombstone also blocks reuse (409)
    const expShare = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ fileId: fileA.fileId, maxDownloads: 2, expiresIn: 60, passcode: 'Ex99Yz' }),
    });
    expect(expShare.status).toBe(201);
    const expId = ((await expShare.json()) as { share: { id: string } }).share.id;
    await env.DB.prepare('UPDATE vault_shares SET expires_at=? WHERE id=?')
      .bind(new Date(Date.now() - 60_000).toISOString(), expId)
      .run();

    const reuseExpired = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ fileId: fileB.fileId, maxDownloads: 2, expiresIn: 3600, passcode: 'ex99yz' }),
    });
    expect(reuseExpired.status).toBe(409);

    // Concurrent custom create with same code -> exactly one 201 and one 409
    const [c1, c2] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/vault/shares`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ fileId: fileA.fileId, maxDownloads: 3, expiresIn: 3600, passcode: 'RaCe01' }),
      }),
      SELF.fetch(`${ORIGIN}/api/vault/shares`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ fileId: fileB.fileId, maxDownloads: 3, expiresIn: 3600, passcode: 'race01' }),
      }),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([201, 409]);
  });

  it('B02 + B11 + S07: makes redeem atomic (concurrent requestId & write failure rollback), splits ticket/share expiry, and never resets rate-limit on valid redeem', async () => {
    const auth = await setupAdmin();
    const file = await uploadVaultFile(auth, 'report.txt', new TextEncoder().encode('vault-secret-report'));

    // Create 7-day share with maxDownloads=8
    const shareRes = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        fileId: file.fileId,
        maxDownloads: 8,
        expiresIn: 7 * 86_400,
        passcode: 'AtOm01',
      }),
    });
    expect(shareRes.status).toBe(201);
    const shareId = ((await shareRes.json()) as { share: { id: string } }).share.id;

    // 1. Fault injection: reject INSERT into vault_tickets -> must fail 503 AND leave downloads === 0!
    await env.DB.prepare(
      `CREATE TRIGGER fail_ticket_insert BEFORE INSERT ON vault_tickets
       BEGIN SELECT RAISE(ABORT, 'injected_ticket_write_failure'); END`,
    ).run();

    const failedRedeem = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'AtOm01', requestId: 'fault-req-1' }),
    });
    expect(failedRedeem.status).toBe(503);
    const downloadsAfterFail = await env.DB.prepare(
      'SELECT downloads FROM vault_shares WHERE id=?',
    )
      .bind(shareId)
      .first<{ downloads: number }>();
    expect(downloadsAfterFail?.downloads).toBe(0);

    await env.DB.prepare('DROP TRIGGER fail_ticket_insert').run();

    // 2. Concurrent identical requestId from same visitor -> BOTH return 200 with SAME ticketId and downloads === 1
    const initVisitorRes = await SELF.fetch(`${ORIGIN}/api/security/auth`);
    const visitorCookie =
      initVisitorRes.headers
        .getSetCookie()
        .find((c) => c.startsWith('travel_visitor='))
        ?.split(';')[0] ?? '';
    expect(visitorCookie).toBeTruthy();

    const [r1, r2] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
        body: JSON.stringify({ code: 'AtOm01', requestId: 'concurrent-req-A' }),
      }),
      SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
        body: JSON.stringify({ code: 'AtOm01', requestId: 'concurrent-req-A' }),
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const j1 = (await r1.json()) as {
      ticketId: string;
      remainingDownloads: number;
      expiresAt: string;
      ticketExpiresAt: string;
      shareExpiresAt: string;
    };
    const j2 = (await r2.json()) as {
      ticketId: string;
      remainingDownloads: number;
    };
    expect(j1.ticketId).toBe(j2.ticketId);
    expect(j1.remainingDownloads).toBe(7);
    expect(j2.remainingDownloads).toBe(7);

    const downloadsAfterConcurrent = await env.DB.prepare(
      'SELECT downloads FROM vault_shares WHERE id=?',
    )
      .bind(shareId)
      .first<{ downloads: number }>();
    expect(downloadsAfterConcurrent?.downloads).toBe(1);

    // 3. B11: 7-day share returns ticketExpiresAt (~24h) != shareExpiresAt (~7d), with expiresAt === ticketExpiresAt
    const now = Date.now();
    const ticketExpMs = Date.parse(j1.ticketExpiresAt);
    const shareExpMs = Date.parse(j1.shareExpiresAt);
    expect(j1.expiresAt).toBe(j1.ticketExpiresAt);
    expect(ticketExpMs - now).toBeLessThanOrEqual(24 * 3600_000 + 10_000);
    expect(shareExpMs - ticketExpMs).toBeGreaterThan(5 * 86_400_000);

    // 4. B02 last-quota concurrency (maxDownloads=1)
    const lastShare = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        fileId: file.fileId,
        maxDownloads: 1,
        expiresIn: 3600,
        passcode: 'LaSt01',
      }),
    });
    expect(lastShare.status).toBe(201);
    const [last1, last2] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
        body: JSON.stringify({ code: 'LaSt01', requestId: 'last-quota-req' }),
      }),
      SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
        body: JSON.stringify({ code: 'LaSt01', requestId: 'last-quota-req' }),
      }),
    ]);
    expect(last1.status).toBe(200);
    expect(last2.status).toBe(200);
    const lj1 = (await last1.json()) as { ticketId: string; remainingDownloads: number };
    const lj2 = (await last2.json()) as { ticketId: string; remainingDownloads: number };
    expect(lj1.ticketId).toBe(lj2.ticketId);
    expect(lj1.remainingDownloads).toBe(0);
    expect(lj2.remainingDownloads).toBe(0);

    // 5. S07: 9 invalid redeems -> 1 valid public share redeem MUST NOT wipe failure counter -> 10th fail -> 11th blocked 429!
    for (let i = 0; i < 9; i += 1) {
      const bad = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
        body: JSON.stringify({ code: `BAD00${i}` }),
      });
      expect(bad.status).toBe(401);
    }

    // Valid redeem succeeds (200) but preserves security_limits failure count = 9
    const validMidway = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
      body: JSON.stringify({ code: 'AtOm01', requestId: 'midway-valid' }),
    });
    expect(validMidway.status).toBe(200);

    // 10th failed attempt hits 401 (count becomes 10), next attempt hits 429!
    const fail10 = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
      body: JSON.stringify({ code: 'BAD009' }),
    });
    expect(fail10.status).toBe(401);

    const blocked11 = await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
      body: JSON.stringify({ code: 'AtOm01', requestId: 'after-10-fails' }),
    });
    expect(blocked11.status).toBe(429);
  });

  it('B06 + B07 + R01: validates MIME/0-byte/total-size/SHA-256, handles concurrent out-of-order chunks, and makes complete-vs-abort mutually exclusive', async () => {
    const auth = await setupAdmin();

    // 1. Invalid MIME (non-ByteString Unicode & CRLF) rejected 400
    const badMimeUnicode = await SELF.fetch(`${ORIGIN}/api/vault/uploads/init`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        name: 'bad.bin',
        mime: '图片/jpeg',
        size: 10,
        sha256: 'a'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(badMimeUnicode.status).toBe(400);

    const badMimeCrlf = await SELF.fetch(`${ORIGIN}/api/vault/uploads/init`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        name: 'bad.bin',
        mime: 'text/plain\r\nX-Injected: 1',
        size: 10,
        sha256: 'a'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(badMimeCrlf.status).toBe(400);

    // 2. B06: Declared 8 bytes + zero SHA, actually upload 3 bytes -> /complete rejects 400; 0-byte chunk rejected 400
    const initMismatch = await SELF.fetch(`${ORIGIN}/api/vault/uploads/init`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        name: 'tampered.bin',
        mime: 'application/octet-stream',
        size: 8,
        sha256: '0'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(initMismatch.status).toBe(200);
    const { uploadId: badUpId } = (await initMismatch.json()) as { uploadId: string };

    // 0-byte chunk rejected 400
    const zeroChunk = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${badUpId}/chunk`, {
      method: 'PUT',
      headers: {
        ...adminHeaders(auth, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '0',
      },
      body: new Uint8Array(0),
    });
    expect(zeroChunk.status).toBe(400);

    // Upload 3 bytes instead of declared 8
    const shortChunk = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${badUpId}/chunk`, {
      method: 'PUT',
      headers: {
        ...adminHeaders(auth, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '0',
      },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(shortChunk.status).toBe(200);

    const mismatchComplete = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${badUpId}/complete`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({}),
    });
    expect(mismatchComplete.status).toBe(400);

    // Single-chunk exact size (8 bytes) with wrong SHA-256 -> /complete rejects 400
    const wrongShaChunk = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${badUpId}/chunk`, {
      method: 'PUT',
      headers: {
        ...adminHeaders(auth, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '0',
      },
      body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    expect(wrongShaChunk.status).toBe(200);
    const wrongShaComplete = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${badUpId}/complete`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({}),
    });
    expect(wrongShaComplete.status).toBe(400);

    // 3. B07: Concurrent out-of-order multi-chunk upload (chunks 2, 0, 1 simultaneously) -> all recorded in vault_upload_chunks!
    const p0 = new Uint8Array([10, 11, 12, 13]);
    const p1 = new Uint8Array([20, 21, 22]);
    const p2 = new Uint8Array([30, 31, 32, 33, 34]);
    const fullBytes = concatBytes([p0, p1, p2]);
    const fullSha = await sha256Hex(fullBytes);

    const multiInit = await SELF.fetch(`${ORIGIN}/api/vault/uploads/init`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        name: 'parallel.bin',
        mime: 'application/octet-stream',
        size: fullBytes.byteLength,
        sha256: fullSha,
        totalChunks: 3,
      }),
    });
    expect(multiInit.status).toBe(200);
    const { uploadId: multiId } = (await multiInit.json()) as { uploadId: string };

    const putChunk = (idx: number, data: Uint8Array<ArrayBuffer>) =>
      SELF.fetch(`${ORIGIN}/api/vault/uploads/${multiId}/chunk`, {
        method: 'PUT',
        headers: {
          ...adminHeaders(auth, false),
          'content-type': 'application/octet-stream',
          'x-chunk-index': String(idx),
        },
        body: data,
      });

    const [c2, c0, c1] = await Promise.all([putChunk(2, p2), putChunk(0, p0), putChunk(1, p1)]);
    expect(c2.status).toBe(200);
    expect(c0.status).toBe(200);
    expect(c1.status).toBe(200);

    // Verify all 3 chunk receipts persisted with exact server-measured byte_size
    const receipts = await env.DB.prepare(
      'SELECT chunk_index, byte_size FROM vault_upload_chunks WHERE upload_id=? ORDER BY chunk_index ASC',
    )
      .bind(multiId)
      .all<{ chunk_index: number; byte_size: number }>();
    expect(receipts.results).toEqual([
      { chunk_index: 0, byte_size: 4 },
      { chunk_index: 1, byte_size: 3 },
      { chunk_index: 2, byte_size: 5 },
    ]);

    // An in-flight replacement holds a reservation. Neither a competing
    // replacement nor completion may pass until the writer records its bytes.
    await env.DB.prepare('UPDATE vault_upload_chunks SET byte_size=0 WHERE upload_id=? AND chunk_index=0').bind(multiId).run();
    expect((await putChunk(0, p1)).status).toBe(409);
    expect((await SELF.fetch(`${ORIGIN}/api/vault/uploads/${multiId}/complete`, {
      method: 'POST', headers: adminHeaders(auth), body: '{}',
    })).status).toBe(409);
    await env.DB.prepare('UPDATE vault_upload_chunks SET byte_size=4 WHERE upload_id=? AND chunk_index=0').bind(multiId).run();

    // Complete even if client lies about partSizes — server MUST store true measured [4, 3, 5]!
    const multiDone = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${multiId}/complete`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ partSizes: [1, 1, 10] }),
    });
    expect(multiDone.status).toBe(200);
    const { fileId: multiFileId } = (await multiDone.json()) as { fileId: string };

    const storedRow = await env.DB.prepare(
      'SELECT part_sizes_json FROM vault_files WHERE id=?',
    )
      .bind(multiFileId)
      .first<{ part_sizes_json: string }>();
    expect(JSON.parse(storedRow!.part_sizes_json)).toEqual([4, 3, 5]);

    expect((await putChunk(0, p1)).status).toBe(409);
    expect(new Uint8Array(await (await env.MEDIA.get(`vault/${multiFileId}/part-0`))!.arrayBuffer())).toEqual(p0);

    // R01: Aborting an ALREADY completed upload MUST return 409 and MUST NOT delete R2 parts!
    const lateAbort = await SELF.fetch(`${ORIGIN}/api/vault/uploads/${multiId}`, {
      method: 'DELETE',
      headers: adminHeaders(auth, false),
    });
    expect(lateAbort.status).toBe(409);

    const directDl = await SELF.fetch(`${ORIGIN}/api/vault/files/${multiFileId}/download`, {
      headers: { cookie: auth.cookies },
    });
    expect(directDl.status).toBe(200);
    expect(new Uint8Array(await directDl.arrayBuffer())).toEqual(fullBytes);

    // 4. R01: Concurrent complete vs abort race -> strictly ONE wins (200) and the other gets 409!
    const racePayload = new TextEncoder().encode('race-payload-r01');
    const raceSha = await sha256Hex(racePayload);
    const raceInit = await SELF.fetch(`${ORIGIN}/api/vault/uploads/init`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        name: 'race.txt',
        mime: 'text/plain',
        size: racePayload.byteLength,
        sha256: raceSha,
        totalChunks: 1,
      }),
    });
    const { uploadId: raceUploadId, fileId: raceFileId } = (await raceInit.json()) as {
      uploadId: string;
      fileId: string;
    };
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/vault/uploads/${raceUploadId}/chunk`, {
          method: 'PUT',
          headers: {
            ...adminHeaders(auth, false),
            'content-type': 'application/octet-stream',
            'x-chunk-index': '0',
          },
          body: racePayload,
        })
      ).status,
    ).toBe(200);

    const [completeRace, abortRace] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/vault/uploads/${raceUploadId}/complete`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({}),
      }),
      SELF.fetch(`${ORIGIN}/api/vault/uploads/${raceUploadId}`, {
        method: 'DELETE',
        headers: adminHeaders(auth, false),
      }),
    ]);

    expect([completeRace.status, abortRace.status].sort()).toEqual([200, 409]);
    if (completeRace.status === 200) {
      // Completed file MUST still be intact in R2 and downloadable
      expect(await env.MEDIA.head(`vault/${raceFileId}/part-0`)).not.toBeNull();
    } else {
      // Aborted upload MUST NOT exist in vault_files and its R2 part MUST be deleted
      expect(
        await env.DB.prepare('SELECT id FROM vault_files WHERE id=?').bind(raceFileId).first(),
      ).toBeNull();
      expect(await env.MEDIA.head(`vault/${raceFileId}/part-0`)).toBeNull();
    }
  });

  it('R02: blocks trashing media used in homeShowcase/projects.coverUrl, cascades orphans on purge, and prevents restore-vs-purge R2 loss', async () => {
    const auth = await setupAdmin();

    // Seed media m_home, m_proj, m_free
    for (const mid of ['m_home', 'm_proj', 'm_free']) {
      await env.MEDIA.put(`atlas/${mid}/original.jpg`, new Uint8Array([1, 2, 3]));
      await env.MEDIA.put(`atlas/${mid}/preview-1600.webp`, new Uint8Array([4, 5, 6]));
      await env.MEDIA.put(`atlas/${mid}/thumb-600.webp`, new Uint8Array([7, 8, 9]));
      await env.DB.prepare(
        'INSERT INTO media (id,data,original,thumbnail,preview,hash) VALUES (?,?,?,?,?,?)',
      )
        .bind(
          mid,
          JSON.stringify({ id: mid, name: `${mid}.jpg`, size: 3 }),
          `atlas/${mid}/original.jpg`,
          `atlas/${mid}/thumb-600.webp`,
          `atlas/${mid}/preview-1600.webp`,
          `hash-${mid}`,
        )
        .run();
    }

    // Reference m_home in site.homeShowcase and m_proj in projects.coverUrl
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO admin_settings (key,data) VALUES ('site',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      ).bind(
        JSON.stringify({
          title: '旅途手记',
          tagline: '山海',
          homeShowcase: [
            {
              id: 'f1',
              src: '/api/files/m_home?variant=preview',
              alt: '首页',
              place: '青海',
              coords: '36N',
              caption: '',
              mediaId: 'm_home',
            },
          ],
        }),
      ),
      env.DB.prepare(
        'INSERT INTO projects (id,data,sort_order,updated_at) VALUES (?,?,0,?)',
      ).bind(
        'proj_1',
        JSON.stringify({
          id: 'proj_1',
          slug: 'proj-1',
          title: '测试展柜项目',
          status: 'published',
          coverUrl: '/api/files/m_proj?variant=preview',
        }),
        '2026-12-01T00:00:00Z',
      ),
    ]);

    // Trashing m_home -> 409; trashing m_proj -> 409
    const trashHome = await SELF.fetch(`${ORIGIN}/api/admin/trash`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ kind: 'media', id: 'm_home' }),
    });
    expect(trashHome.status).toBe(409);

    const trashProj = await SELF.fetch(`${ORIGIN}/api/admin/trash`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ kind: 'media', id: 'm_proj' }),
    });
    expect(trashProj.status).toBe(409);

    // Seed orphaned child rows for a journey, a media item, and a vault_file
    const vFile = await uploadVaultFile(auth, 'orphan-test.txt', new TextEncoder().encode('vault-orphan'));
    const vShare = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        fileId: vFile.fileId,
        maxDownloads: 3,
        expiresIn: 3600,
        passcode: 'OrPh01',
      }),
    });
    const vShareId = ((await vShare.json()) as { share: { id: string } }).share.id;
    // Create a ticket, then revoke the share so the vault_file can be trashed
    await SELF.fetch(`${ORIGIN}/api/vault/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'OrPh01' }),
    });
    await SELF.fetch(`${ORIGIN}/api/vault/shares/${vShareId}/revoke`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({}),
    });

    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id,data) VALUES (?,?)').bind(
        'j_purge',
        JSON.stringify({
          id: 'j_purge',
          title: '待销毁旅程',
          subtitle: '',
          startDate: '2026-10-01',
          endDate: '2026-10-02',
          visibility: 'public',
          coverId: null,
          stops: [],
          createdAt: '2026-10-02T00:00:00Z',
        }),
      ),
      env.DB.prepare(
        "INSERT INTO journey_comments (id,journey_id,user_id,content,status,created_at) VALUES ('c1','j_purge','u1','hello','visible','2026-10-02T00:00:00Z')",
      ),
      env.DB.prepare(
        "INSERT INTO user_bookmarks (user_id,kind,target_id,created_at) VALUES ('u1','journey','j_purge','2026-10-02T00:00:00Z')",
      ),
      env.DB.prepare(
        "INSERT INTO user_bookmarks (user_id,kind,target_id,created_at) VALUES ('u1','media','m_free','2026-10-02T00:00:00Z')",
      ),
    ]);

    // Trash all three (vault_file, journey, media)
    const [tVault, tJourney, tMedia] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/admin/trash`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ kind: 'vault_file', id: vFile.fileId }),
      }),
      SELF.fetch(`${ORIGIN}/api/admin/trash`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ kind: 'journey', id: 'j_purge' }),
      }),
      SELF.fetch(`${ORIGIN}/api/admin/trash`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ kind: 'media', id: 'm_free' }),
      }),
    ]);
    expect(tVault.status).toBe(200);
    expect(tJourney.status).toBe(200);
    expect(tMedia.status).toBe(200);

    // Purge all -> cascades vault_shares, vault_tickets, journey_comments, user_bookmarks + deletes R2
    const purgeAllRes = await SELF.fetch(`${ORIGIN}/api/admin/trash/purge`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ all: true }),
    });
    expect(purgeAllRes.status).toBe(200);

    expect(
      await env.DB.prepare('SELECT id FROM vault_shares WHERE file_id=?').bind(vFile.fileId).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare('SELECT id FROM vault_tickets WHERE file_id=?').bind(vFile.fileId).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM journey_comments WHERE journey_id='j_purge'").first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT target_id FROM user_bookmarks WHERE target_id IN ('j_purge','m_free')").first(),
    ).toBeNull();
    expect(await env.MEDIA.head(`vault/${vFile.fileId}/part-0`)).toBeNull();
    expect(await env.MEDIA.head('atlas/m_free/original.jpg')).toBeNull();

    // Concurrent restore vs purge on a trashed vault_file -> mutually exclusive!
    const raceFile = await uploadVaultFile(auth, 'restore-vs-purge.txt', new TextEncoder().encode('precious-data'));
    const trashRaceRes = await SELF.fetch(`${ORIGIN}/api/admin/trash`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ kind: 'vault_file', id: raceFile.fileId }),
    });
    expect(trashRaceRes.status).toBe(200);
    const trashRaceKey = ((await trashRaceRes.json()) as { key: string }).key;

    const [restoreAttempt, purgeAttempt] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/admin/restore`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ key: trashRaceKey }),
      }),
      SELF.fetch(`${ORIGIN}/api/admin/trash/purge`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ key: trashRaceKey }),
      }),
    ]);

    const statuses = [restoreAttempt.status, purgeAttempt.status].sort();
    expect(statuses[0]).toBe(200);
    expect([404, 409]).toContain(statuses[1]);

    if (restoreAttempt.status === 200) {
      // Restored file MUST STILL exist in both D1 AND R2 (purge MUST NOT have deleted R2!)
      expect(
        await env.DB.prepare('SELECT id FROM vault_files WHERE id=?').bind(raceFile.fileId).first(),
      ).not.toBeNull();
      expect(await env.MEDIA.head(`vault/${raceFile.fileId}/part-0`)).not.toBeNull();
    } else {
      // Purged file MUST NOT exist in D1 or R2
      expect(
        await env.DB.prepare('SELECT id FROM vault_files WHERE id=?').bind(raceFile.fileId).first(),
      ).toBeNull();
      expect(await env.MEDIA.head(`vault/${raceFile.fileId}/part-0`)).toBeNull();
    }
  });

  it('S08-server & /api/library ETag: avoids R2 orphan leaks, strips batch EXIF derivatives, blocks raw original fallback, and optimizes ETag 304', async () => {
    const auth = await setupAdmin();

    // 1. Pre-validation prevents R2 orphan leaks when derivative or 2nd file is invalid (415)
    const badBatchForm = new FormData();
    badBatchForm.append('files', new Blob([makeSyntheticExifJpeg('LEAKTEST')], { type: 'image/jpeg' }), 'good.jpg');
    badBatchForm.append('thumbnail_0', new Blob([new TextEncoder().encode('not-a-webp')], { type: 'image/webp' }), 'bad.webp');
    const badRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: adminHeaders(auth, false),
      body: badBatchForm,
    });
    expect(badRes.status).toBe(415);
    const r2AfterFail = await env.MEDIA.list();
    expect(r2AfterFail.objects).toHaveLength(0);

    // 2. Multi-file upload WITH per-file WebP derivatives (thumbnails/previews) AND without derivatives
    const batchForm = new FormData();
    batchForm.append('files', new Blob([makeSyntheticExifJpeg('BATCH1')], { type: 'image/jpeg' }), 'batch1.jpg');
    batchForm.append('files', new Blob([makeSyntheticExifJpeg('BATCH2')], { type: 'image/jpeg' }), 'batch2.jpg');
    batchForm.append('thumbnails', new Blob([makeMinimalWebp('T1')], { type: 'image/webp' }), 't1.webp');
    batchForm.append('thumbnails', new Blob([makeMinimalWebp('T2')], { type: 'image/webp' }), 't2.webp');
    batchForm.append('previews', new Blob([makeMinimalWebp('P1')], { type: 'image/webp' }), 'p1.webp');
    batchForm.append('previews', new Blob([makeMinimalWebp('P2')], { type: 'image/webp' }), 'p2.webp');

    const batchRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: adminHeaders(auth, false),
      body: batchForm,
    });
    expect(batchRes.status).toBe(201);
    const batchMedia = ((await batchRes.json()) as { media: Array<{ id: string }> }).media;
    expect(batchMedia).toHaveLength(2);

    // Upload a JPEG WITHOUT client derivatives -> server creates stripped safe JPEG derivative
    const rawJpegForm = new FormData();
    rawJpegForm.append('files', new Blob([makeSyntheticExifJpeg('NO_DERIV')], { type: 'image/jpeg' }), 'noderiv.jpg');
    const rawJpegRes = await SELF.fetch(`${ORIGIN}/api/media`, {
      method: 'POST',
      headers: adminHeaders(auth, false),
      body: rawJpegForm,
    });
    expect(rawJpegRes.status).toBe(201);
    const rawJpegId = ((await rawJpegRes.json()) as { media: Array<{ id: string }> }).media[0]!.id;

    // Seed a legacy JPEG row where preview === original === 'atlas/m_legacy_raw/original.jpg'
    // and a legacy non-JPEG row where preview === original === 'atlas/m_legacy_png/original.png'
    const legacyBytes = makeSyntheticExifJpeg('LEGACY_RAW');
    await env.MEDIA.put('atlas/m_legacy_raw/original.jpg', legacyBytes);
    await env.DB.prepare(
      'INSERT INTO media (id,data,original,thumbnail,preview,hash) VALUES (?,?,?,?,?,?)',
    )
      .bind(
        'm_legacy_raw',
        JSON.stringify({ id: 'm_legacy_raw', name: 'legacy.jpg', kind: 'image', mime: 'image/jpeg', size: legacyBytes.byteLength }),
        'atlas/m_legacy_raw/original.jpg',
        'atlas/m_legacy_raw/original.jpg',
        'atlas/m_legacy_raw/original.jpg',
        'hash-legacy-raw',
      )
      .run();

    const legacyPngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    await env.MEDIA.put('atlas/m_legacy_png/original.png', legacyPngBytes);
    await env.DB.prepare(
      'INSERT INTO media (id,data,original,thumbnail,preview,hash) VALUES (?,?,?,?,?,?)',
    )
      .bind(
        'm_legacy_png',
        JSON.stringify({ id: 'm_legacy_png', name: 'legacy.png', kind: 'image', mime: 'image/png', size: legacyPngBytes.byteLength }),
        'atlas/m_legacy_png/original.png',
        'atlas/m_legacy_png/original.png',
        'atlas/m_legacy_png/original.png',
        'hash-legacy-png',
      )
      .run();

    // Publish a public journey referencing all 5 media items
    const pubJourneyRes = await SELF.fetch(`${ORIGIN}/api/journeys`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        id: 'j_s08_pub',
        title: '公开摄影集AAA',
        subtitle: '',
        startDate: '2026-10-01',
        endDate: '2026-10-02',
        visibility: 'public',
        coverId: batchMedia[0]!.id,
        stops: [
          {
            id: 's1',
            name: '站点1',
            region: '川西',
            lat: 30.05,
            lng: 101.49,
            date: '2026-10-01',
            note: '',
            mediaIds: [batchMedia[0]!.id, batchMedia[1]!.id, rawJpegId, 'm_legacy_raw', 'm_legacy_png'],
          },
        ],
      }),
    });
    expect(pubJourneyRes.status).toBe(200);

    // Anonymous preview of batch photo 1 -> WebP, ZERO EXIF secret
    const anonBatch1 = await SELF.fetch(`${ORIGIN}/api/files/${batchMedia[0]!.id}?variant=preview`);
    expect(anonBatch1.status).toBe(200);
    expect(anonBatch1.headers.get('content-type')).toBe('image/webp');
    const anonBatch1Text = new TextDecoder('latin1').decode(await anonBatch1.arrayBuffer());
    expect(anonBatch1Text).not.toContain('SECRET_GPS_BATCH1');

    // Anonymous preview of JPEG uploaded without derivatives -> server-stripped JPEG with ZERO EXIF/MPF/COM/trailing payload!
    const anonNoDeriv = await SELF.fetch(`${ORIGIN}/api/files/${rawJpegId}?variant=preview`);
    expect(anonNoDeriv.status).toBe(200);
    const anonNoDerivText = new TextDecoder('latin1').decode(await anonNoDeriv.arrayBuffer());
    expect(anonNoDerivText).not.toContain('SECRET_GPS_NO_DERIV');
    expect(anonNoDerivText).not.toContain('MPF_SECRET_NO_DERIV');
    expect(anonNoDerivText).not.toContain('COMMENT_NO_DERIV');
    expect(anonNoDerivText).not.toContain('TRAILING_LIVEPHOTO_NO_DERIV');
    expect(anonNoDerivText).toContain('ICC_PROFILE');

    // Admin original still preserves intact original bytes
    const adminOrig = await SELF.fetch(`${ORIGIN}/api/files/${rawJpegId}?variant=original`, {
      headers: { cookie: auth.cookies },
    });
    expect(adminOrig.status).toBe(200);
    const adminOrigText = new TextDecoder('latin1').decode(await adminOrig.arrayBuffer());
    expect(adminOrigText).toContain('SECRET_GPS_NO_DERIV');

    // Legacy JPEG row whose preview === original ('original.jpg') -> stripped on the fly for anonymous (ZERO EXIF leak),
    // ?variant=original still 404 for anonymous, and intact for admin!
    const anonLegacy = await SELF.fetch(`${ORIGIN}/api/files/m_legacy_raw?variant=preview`);
    expect(anonLegacy.status).toBe(200);
    const anonLegacyText = new TextDecoder('latin1').decode(await anonLegacy.arrayBuffer());
    expect(anonLegacyText).not.toContain('SECRET_GPS_LEGACY_RAW');
    expect(anonLegacyText).not.toContain('MPF_SECRET_LEGACY_RAW');
    expect(anonLegacyText).not.toContain('COMMENT_LEGACY_RAW');
    expect(anonLegacyText).not.toContain('TRAILING_LIVEPHOTO_LEGACY_RAW');
    expect(anonLegacyText).toContain('ICC_PROFILE');
    expect((await SELF.fetch(`${ORIGIN}/api/files/m_legacy_raw?variant=original`)).status).toBe(404);

    // Legacy non-JPEG raw fallback row -> REFUSED (404) for anonymous (fail-closed), 200 for admin!
    const anonLegacyPng = await SELF.fetch(`${ORIGIN}/api/files/m_legacy_png?variant=preview`);
    expect(anonLegacyPng.status).toBe(404);
    const adminLegacyPng = await SELF.fetch(`${ORIGIN}/api/files/m_legacy_png?variant=preview`, {
      headers: { cookie: auth.cookies },
    });
    expect(adminLegacyPng.status).toBe(200);

    // 3. /api/library ETag scoping & invalidation (including same-length mutation!)
    const visitorLib = await SELF.fetch(`${ORIGIN}/api/library`);
    expect(visitorLib.status).toBe(200);
    const visitorEtag = visitorLib.headers.get('etag')!;
    expect(visitorEtag).toBeTruthy();

    const ownerLib = await SELF.fetch(`${ORIGIN}/api/library`, {
      headers: { cookie: auth.cookies },
    });
    expect(ownerLib.status).toBe(200);
    const ownerEtag = ownerLib.headers.get('etag')!;
    expect(ownerEtag).not.toBe(visitorEtag);

    const shareLib = await SELF.fetch(`${ORIGIN}/api/library?share=CompanionToken_12345`);
    expect(shareLib.status).toBe(200);
    expect(shareLib.headers.get('etag')).not.toBe(visitorEtag);

    // 304 hit with matching visitor ETag
    const hit304 = await SELF.fetch(`${ORIGIN}/api/library`, {
      headers: { 'if-none-match': visitorEtag },
    });
    expect(hit304.status).toBe(304);
    expect(await hit304.text()).toBe('');

    // Same-length title edit ('公开摄影集AAA' -> '公开摄影集BBB') MUST invalidate ETag (returns 200 + new ETag)
    const editSameLen = await SELF.fetch(`${ORIGIN}/api/journeys`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({
        id: 'j_s08_pub',
        title: '公开摄影集BBB',
        subtitle: '',
        startDate: '2026-10-01',
        endDate: '2026-10-02',
        visibility: 'public',
        coverId: batchMedia[0]!.id,
        stops: [
          {
            id: 's1',
            name: '站点1',
            region: '川西',
            lat: 30.05,
            lng: 101.49,
            date: '2026-10-01',
            note: '',
            mediaIds: [batchMedia[0]!.id, batchMedia[1]!.id, rawJpegId, 'm_legacy_raw'],
          },
        ],
      }),
    });
    expect(editSameLen.status).toBe(200);

    const afterEdit = await SELF.fetch(`${ORIGIN}/api/library`, {
      headers: { 'if-none-match': visitorEtag },
    });
    expect(afterEdit.status).toBe(200);
    expect(afterEdit.headers.get('etag')).not.toBe(visitorEtag);
    const afterEditJson = (await afterEdit.json()) as { journeys: Array<{ title: string }> };
    expect(afterEditJson.journeys[0]?.title).toBe('公开摄影集BBB');
  });
});
