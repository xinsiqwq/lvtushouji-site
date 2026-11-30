import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import type { AppBindings } from '../../src/server/types';
import type {
  AdminClipboardSummary,
  AdminMaintenanceCleanupResult,
  Journey,
  SecuritySnapshot,
} from '../../src/shared/types';
import { buildJourneyGeoJson, buildJourneyGpx } from '../../src/client/features/atlas/route-export';
import { computeRealHeliocentricAngles } from '../../src/client/features/home/solar-ephemeris-lite';

const ORIGIN = 'http://127.0.0.1:5173';

async function setupAdminSession(password = 'm3a-admin-password-2026') {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password }),
  });
  expect(res.status).toBe(200);
  const cookies = res.headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
  const json = (await res.json()) as { csrfToken: string; sessionId: string };
  return { cookies, csrfToken: json.csrfToken, sessionId: json.sessionId };
}

async function loginAdminSession(password = 'm3a-admin-password-2026') {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action: 'login', password }),
  });
  expect(res.status).toBe(200);
  const cookies = res.headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
  const json = (await res.json()) as { csrfToken: string; sessionId: string };
  return { cookies, csrfToken: json.csrfToken, sessionId: json.sessionId };
}

describe('M3A Features: Maintenance Cleanup, Clipboard Governance, Security Forensics, Vault Direct Download, GPX/GeoJSON & Ephemeris', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('cleans up expired tickets, abandoned vault uploads + orphan R2 parts, and expired clipboards via POST /api/admin/maintenance/cleanup', async () => {
    const auth = await setupAdminSession();
    const pastIso = new Date(Date.now() - 48 * 3600_000).toISOString();
    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();

    await env.MEDIA.put('vault/orphan_f1/part-0', new Uint8Array([1, 2, 3, 4]));
    await env.MEDIA.put('vault/orphan_f1/part-1', new Uint8Array([5, 6, 7, 8]));
    await env.MEDIA.put('vault/live_f2/doc.txt', new TextEncoder().encode('live-vault-data'));

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO vault_tickets (id, share_id, file_id, expires_at, visitor_id) VALUES ('t_exp', 's1', 'live_f2', ?, 'v1')",
      ).bind(pastIso),
      env.DB.prepare(
        "INSERT INTO vault_tickets (id, share_id, file_id, expires_at, visitor_id) VALUES ('t_live', 's1', 'live_f2', ?, 'v1')",
      ).bind(futureIso),
      env.DB.prepare(
        `INSERT INTO vault_uploads (id, file_id, name, mime, size, sha256, total_chunks, received_chunks, state, created_at, updated_at)
         VALUES ('up_abandoned', 'orphan_f1', 'abandoned.bin', 'application/octet-stream', 8, 'deadbeef', 2, '[0,1]', 'uploading', ?, ?)`,
      ).bind(pastIso, pastIso),
      env.DB.prepare(
        `INSERT INTO vault_files (id, name, mime, size, sha256, r2_key, chunk_count, visibility, created_at)
         VALUES ('live_f2', 'doc.txt', 'text/plain', 15, 'abc123', 'vault/live_f2/doc.txt', 1, 'private', ?)`,
      ).bind(pastIso),
      env.DB.prepare(
        `INSERT INTO clipboard_drops (code, content, destroy_hash, burn_after_read, views, max_views, expires_at, created_at)
         VALUES ('EXP-1111', 'old secret', 'h1', 0, 0, 5, ?, ?)`,
      ).bind(pastIso, pastIso),
      env.DB.prepare(
        `INSERT INTO clipboard_drops (code, content, destroy_hash, burn_after_read, views, max_views, expires_at, created_at)
         VALUES ('ACT-2222', 'top-secret-plaintext-never-returned', 'h2', 1, 0, 1, ?, ?)`,
      ).bind(futureIso, pastIso),
    ]);

    const cleanRes = await SELF.fetch(`${ORIGIN}/api/admin/maintenance/cleanup`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'x-travel-csrf': auth.csrfToken,
      },
    });
    expect(cleanRes.status).toBe(200);
    const report = (await cleanRes.json()) as AdminMaintenanceCleanupResult;
    expect(report.expiredTickets).toBe(1);
    expect(report.abandonedUploads).toBe(1);
    expect(report.orphanR2Objects).toBe(2);
    expect(report.expiredClipboards).toBe(1);
    expect(report.reconciledStorageBytes).toBe(15);
    expect(report.hasMoreOrphans).toBe(false);

    // Verify orphan R2 objects were actually deleted while live file remains
    expect(await env.MEDIA.head('vault/orphan_f1/part-0')).toBeNull();
    expect(await env.MEDIA.head('vault/orphan_f1/part-1')).toBeNull();
    expect(await env.MEDIA.head('vault/live_f2/doc.txt')).not.toBeNull();

    // Verify active clipboard governance returns metadata ONLY (zero plaintext leakage!)
    const clipListRes = await SELF.fetch(`${ORIGIN}/api/admin/clipboard`, {
      headers: { cookie: auth.cookies },
    });
    expect(clipListRes.status).toBe(200);
    const clipRawText = await clipListRes.text();
    expect(clipRawText).not.toContain('top-secret-plaintext-never-returned');
    const clipPayload = JSON.parse(clipRawText) as { items: AdminClipboardSummary[] };
    expect(clipPayload.items).toHaveLength(1);
    expect(clipPayload.items[0]?.code).toBe('ACT-2222');
    expect(clipPayload.items[0]?.burnAfterRead).toBe(true);
    expect(clipPayload.items[0]?.byteSize).toBeGreaterThan(10);

    // Admin emergency destroy clipboard
    const delRes = await SELF.fetch(`${ORIGIN}/api/admin/clipboard/ACT-2222`, {
      method: 'DELETE',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'x-travel-csrf': auth.csrfToken,
      },
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { ok: boolean; deleted: boolean };
    expect(delJson.deleted).toBe(true);
  });

  it('supports GET /api/security filtering/pagination/health and DELETE /api/security/sessions?scope=others', async () => {
    const first = await setupAdminSession();
    const second = await loginAdminSession();

    // Check GET /api/security with filters and securityHealth
    const secRes = await SELF.fetch(`${ORIGIN}/api/security?type=auth&limit=5&offset=0`, {
      headers: { cookie: second.cookies },
    });
    expect(secRes.status).toBe(200);
    const snap = (await secRes.json()) as SecuritySnapshot;
    expect(snap.sessions.length).toBeGreaterThanOrEqual(2);
    expect(snap.events.every((ev) => ev.kind === 'auth')).toBe(true);
    expect(snap.eventsTotal).toBeGreaterThanOrEqual(snap.events.length);
    expect(snap.securityHealth?.activeSessions).toBe(snap.sessions.length);
    expect(typeof snap.securityHealth?.setupTokenBound).toBe('boolean');

    // Revoke all other sessions while preserving `second`
    const revokeOthersRes = await SELF.fetch(`${ORIGIN}/api/security/sessions?scope=others`, {
      method: 'DELETE',
      headers: {
        origin: ORIGIN,
        cookie: second.cookies,
        'x-travel-csrf': second.csrfToken,
      },
    });
    expect(revokeOthersRes.status).toBe(200);
    const revokeJson = (await revokeOthersRes.json()) as { ok: boolean; revoked: number };
    expect(revokeJson.revoked).toBeGreaterThanOrEqual(1);

    // First session should now be unauthorized, second still active
    const checkFirst = await SELF.fetch(`${ORIGIN}/api/security`, {
      headers: { cookie: first.cookies },
    });
    expect(checkFirst.status).toBe(401);
    const checkSecond = await SELF.fetch(`${ORIGIN}/api/security`, {
      headers: { cookie: second.cookies },
    });
    expect(checkSecond.status).toBe(200);
  });

  it('enforces admin auth on GET /api/vault/files/:id/download and streams single-part files directly', async () => {
    const auth = await setupAdminSession();
    const payload = new TextEncoder().encode('hello-vault-direct-download');
    await env.MEDIA.put('vault/vf_direct/hello.txt', payload);
    await env.DB.prepare(
      `INSERT INTO vault_files (id, name, mime, size, sha256, r2_key, chunk_count, visibility, created_at)
       VALUES ('vf_direct', 'hello.txt', 'text/plain', ?, 'deadbeef', 'vault/vf_direct/hello.txt', 1, 'private', '2026-11-29T00:00:00Z')`,
    )
      .bind(payload.byteLength)
      .run();

    // Anonymous denied
    const anonRes = await SELF.fetch(`${ORIGIN}/api/vault/files/vf_direct/download`);
    expect(anonRes.status).toBe(401);

    // Admin allowed
    const adminRes = await SELF.fetch(`${ORIGIN}/api/vault/files/vf_direct/download`, {
      headers: { cookie: auth.cookies },
    });
    expect(adminRes.status).toBe(200);
    expect(await adminRes.text()).toBe('hello-vault-direct-download');
  });

  it('generates valid GPX 1.1 and RFC 7946 GeoJSON exports and valid J2000 heliocentric longitudes', () => {
    const journey: Journey = {
      id: 'j_export',
      title: '川西 & 雪山 <测试>',
      subtitle: 'G318',
      startDate: '2026-08-01',
      endDate: '2026-08-05',
      visibility: 'public',
      coverId: null,
      createdAt: '2026-08-06T00:00:00Z',
      stops: [
        {
          id: 's1',
          name: '康定',
          region: '四川',
          lat: 30.0506,
          lng: 101.9625,
          date: '2026-08-01',
          note: '出发 & 补给',
          mediaIds: [],
        },
        {
          id: 's2',
          name: '理塘',
          region: '四川',
          lat: 29.9967,
          lng: 100.27,
          date: '2026-08-03',
          note: '高海拔星空',
          mediaIds: [],
        },
      ],
    };

    const gpx = buildJourneyGpx(journey);
    expect(gpx).toContain('<gpx version="1.1"');
    expect(gpx).toContain('川西 &amp; 雪山 &lt;测试&gt;');
    expect(gpx).toContain('<wpt lat="30.050600" lon="101.962500">');
    expect(gpx).toContain('<trkseg>');

    const geojson = JSON.parse(buildJourneyGeoJson(journey)) as {
      type: string;
      features: Array<{ geometry: { type: string; coordinates: unknown } }>;
    };
    expect(geojson.type).toBe('FeatureCollection');
    expect(geojson.features).toHaveLength(3);
    expect(geojson.features[0]?.geometry.type).toBe('Point');
    expect(geojson.features[2]?.geometry.type).toBe('LineString');

    const angles = computeRealHeliocentricAngles(new Date('2026-11-30T00:00:00Z'));
    for (const key of ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'] as const) {
      expect(Number.isFinite(angles[key])).toBe(true);
      expect(angles[key]).toBeGreaterThanOrEqual(0);
      expect(angles[key]).toBeLessThan(Math.PI * 2);
    }
  });
});
