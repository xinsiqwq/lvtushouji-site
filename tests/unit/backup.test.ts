import { env, SELF } from 'cloudflare:test';
import { unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { resetSchemaReadyForTests } from '../../src/server/db/schema';
import { createCloudBackup } from '../../src/server/lib/cloud-backup';
import {
  saveEncryptedVaultSecrets,
  VAULT_GDRIVE_SECRETS_KEY,
} from '../../src/server/lib/vault-secrets';
import { withCostLimits } from '../../src/server/middleware/cost-limits';
import type { AppBindings } from '../../src/server/types';

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function loginAsAdmin() {
  const res = await SELF.fetch('http://127.0.0.1:5173/api/security/auth', {
    method: 'POST',
    headers: {
      origin: 'http://127.0.0.1:5173',
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'admin-backup-password-123' }),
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

describe('GET /api/admin/backup', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('exports cloudflare-1 ZIP covering Atlas + Vault D1/R2 data with SHA-256 manifest and excludes secrets/sessions', async () => {
    const auth = await loginAsAdmin();
    const limited = withCostLimits(env as unknown as AppBindings);

    const thumbBytes = new TextEncoder().encode('thumb-webp-data');
    const previewBytes = new TextEncoder().encode('preview-webp-data');
    const origBytes = new TextEncoder().encode('original-jpg-data');
    const vaultPart0 = new Uint8Array([1, 2, 3, 4, 5]);
    const vaultPart1 = new Uint8Array([6, 7, 8]);

    await limited.MEDIA.put('atlas/m1/thumb-600.webp', thumbBytes);
    await limited.MEDIA.put('atlas/m1/preview-1600.webp', previewBytes);
    await limited.MEDIA.put('atlas/m1/original.jpg', origBytes);
    await limited.MEDIA.put('vault/vf1/part-0', vaultPart0);
    await limited.MEDIA.put('vault/vf1/part-1', vaultPart1);

    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id,data) VALUES (?,?)').bind(
        'j1',
        JSON.stringify({
          id: 'j1',
          title: '川西秋色',
          subtitle: '稻城亚丁',
          startDate: '2026-10-01',
          endDate: '2026-10-05',
          visibility: 'public',
          coverId: 'm1',
          stops: [],
          createdAt: '2026-10-05T12:00:00Z',
        }),
      ),
      env.DB.prepare(
        'INSERT INTO media (id,data,original,thumbnail,preview,hash) VALUES (?,?,?,?,?,?)',
      ).bind(
        'm1',
        JSON.stringify({ id: 'm1', name: 'm1.jpg', size: origBytes.byteLength }),
        'atlas/m1/original.jpg',
        'atlas/m1/thumb-600.webp',
        'atlas/m1/preview-1600.webp',
        'hash-m1',
      ),
      env.DB.prepare(
        'INSERT INTO vault_files (id,name,mime,size,sha256,r2_key,chunk_count,visibility,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      ).bind(
        'vf1',
        'archive.zip',
        'application/zip',
        8,
        'sha-vf1',
        'vault/vf1/part-0',
        2,
        'shared',
        '2026-11-20T00:00:00Z',
      ),
      env.DB.prepare(
        'INSERT INTO vault_shares (id,file_id,passcode_hash,passcode_salt,passcode_lookup,note,max_downloads,downloads,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ).bind(
        'vs1',
        'vf1',
        'phash',
        'psalt',
        'plookup',
        '小心保管',
        3,
        0,
        '2026-12-01T00:00:00Z',
        '2026-11-20T00:00:00Z',
      ),
    ]);

    const res = await SELF.fetch('http://127.0.0.1:5173/api/admin/backup', {
      headers: { cookie: auth.cookies },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');

    const zipBytes = new Uint8Array(await res.arrayBuffer());
    const files = unzipSync(zipBytes);

    expect(files['library.sql']).toBeDefined();
    expect(files['README.txt']).toBeDefined();
    expect(files['manifest.json']).toBeDefined();

    const sqlText = new TextDecoder().decode(files['library.sql']);
    expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS security_sessions');
    expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS usage_limits');
    expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS vault_upload_chunks');
    expect(sqlText).toContain('CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_shares_passcode_lookup_unique');
    expect(sqlText).toContain('CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track');
    expect(sqlText).toContain('INSERT INTO journeys');
    expect(sqlText).toContain('INSERT INTO media');
    expect(sqlText).toContain('INSERT INTO vault_files');
    expect(sqlText).toContain('INSERT INTO vault_shares');
    expect(sqlText).not.toContain('INSERT INTO security_sessions');
    expect(sqlText).not.toContain('INSERT INTO usage_limits');
    expect(sqlText).not.toContain('INSERT INTO user_sessions');
    expect(sqlText).not.toContain('INSERT INTO auth_challenges');
    expect(sqlText).not.toContain('__schema_version__');
    expect(sqlText).not.toContain((env as unknown as AppBindings).SESSION_SECRET);

    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json'])) as {
      version: string;
      files: Array<{ path: string; size: number; sha256: string }>;
    };
    expect(manifest.version).toBe('cloudflare-1');

    const expectedObjects: Record<string, Uint8Array> = {
      'media/atlas/m1/thumb-600.webp': thumbBytes,
      'media/atlas/m1/preview-1600.webp': previewBytes,
      'media/atlas/m1/original.jpg': origBytes,
      'media/vault/vf1/part-0': vaultPart0,
      'media/vault/vf1/part-1': vaultPart1,
    };

    for (const [archivePath, expected] of Object.entries(expectedObjects)) {
      expect(files[archivePath]).toEqual(expected);
      const entry = manifest.files.find((f) => f.path === archivePath);
      expect(entry).toEqual({
        path: archivePath,
        size: expected.byteLength,
        sha256: await sha256(expected),
      });
    }
  });

  it('S03: restores exported library.sql into a completely empty D1 DB and serves /api/library and /api/security/auth with 200 on first request', async () => {
    const auth = await loginAsAdmin();

    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id,data) VALUES (?,?)').bind(
        'j_restore_1',
        JSON.stringify({
          id: 'j_restore_1',
          title: '灾备恢复验证',
          subtitle: '空库直导',
          startDate: '2026-10-01',
          endDate: '2026-10-03',
          visibility: 'public',
          coverId: 'm_restore_1',
          stops: [],
          createdAt: '2026-10-03T00:00:00Z',
        }),
      ),
      env.DB.prepare(
        'INSERT INTO media (id,data,original,thumbnail,preview,hash) VALUES (?,?,?,?,?,?)',
      ).bind(
        'm_restore_1',
        JSON.stringify({ id: 'm_restore_1', name: 'restore.jpg', size: 123 }),
        'atlas/m_restore_1/original.jpg',
        'atlas/m_restore_1/thumb-600.webp',
        'atlas/m_restore_1/preview-1600.webp',
        'hash-restore-1',
      ),
      env.DB.prepare(
        "INSERT INTO admin_settings (key,data) VALUES ('site',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      ).bind(JSON.stringify({ title: '恢复后站点', tagline: '山海可复原' })),
    ]);

    const exportRes = await SELF.fetch('http://127.0.0.1:5173/api/admin/backup?mode=sql', {
      headers: { cookie: auth.cookies },
    });
    expect(exportRes.status).toBe(200);
    const { sql } = (await exportRes.json()) as { sql: string };

    // Must NOT dump __schema_version__ or __library_version__
    const schemaVerHex = Array.from(new TextEncoder().encode('__schema_version__'))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(sql).not.toContain('__schema_version__');
    expect(sql.toLowerCase()).not.toContain(schemaVerHex);

    // Wipe EVERY user table from D1 to simulate a brand-new empty D1 database
    const existingTables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all<{ name: string }>();
    for (const row of existingTables.results) {
      await env.DB.prepare(`DROP TABLE IF EXISTS "${row.name}"`).run();
    }
    resetSchemaReadyForTests();

    // Execute every statement from exported library.sql into the fresh empty D1 DB
    const statements = sql
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('--'));
    expect(statements.length).toBeGreaterThan(40);
    for (const stmt of statements) {
      await env.DB.prepare(stmt).run();
    }

    // Confirm all 68 tables (V1..V7.4 schema v23) were created by library.sql itself before any Worker request
    const restoredTables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all<{ name: string }>();
    expect(restoredTables.results.length).toBe(68);

    // Confirm __schema_version__ is absent right after SQL import
    const verAfterImport = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__schema_version__'",
    ).first<{ data: string }>();
    expect(verAfterImport).toBeNull();

    // First API requests against the freshly restored DB must succeed with 200 (never 503!)
    const libRes = await SELF.fetch('http://127.0.0.1:5173/api/library');
    expect(libRes.status).toBe(200);
    const libJson = (await libRes.json()) as {
      journeys: Array<{ id: string; title: string }>;
      media: Array<{ id: string }>;
      settings: { title: string };
    };
    expect(libJson.journeys.map((j) => j.id)).toEqual(['j_restore_1']);
    expect(libJson.media.map((m) => m.id)).toEqual(['m_restore_1']);
    expect(libJson.settings.title).toBe('恢复后站点');

    const authRes = await SELF.fetch('http://127.0.0.1:5173/api/security/auth');
    expect(authRes.status).toBe(200);
  });

  it('never leaks vault_gdrive_oauth_secrets (key, plaintext, or ciphertext) into SQL or ZIP cloud backups', async () => {
    const bindings = env as unknown as AppBindings;
    const toHex = (str: string) =>
      Array.from(new TextEncoder().encode(str), (b) => b.toString(16).padStart(2, '0')).join('');

    const rawClientId = 'backup-leak-guard-client-9999.apps.googleusercontent.com';
    const rawClientSecret = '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k-12345';
    const rawRefreshToken = '1//0gBackupRefreshTokenMustNeverAppearInSqlDump';

    // Persist an encrypted vault_gdrive_oauth_secrets row AND a normal admin_settings row
    await saveEncryptedVaultSecrets(bindings, {
      clientId: rawClientId,
      clientSecret: rawClientSecret,
      refreshToken: rawRefreshToken,
      writeMode: 'oauth2',
    });

    await env.DB.prepare(
      "INSERT INTO admin_settings (key, data) VALUES ('site', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
    )
      .bind(JSON.stringify({ title: '安全备份站点', tagline: '凭据不入库备份' }))
      .run();

    const storedRow = await env.DB.prepare('SELECT data FROM admin_settings WHERE key = ?')
      .bind(VAULT_GDRIVE_SECRETS_KEY)
      .first<{ data: string }>();
    expect(storedRow).not.toBeNull();
    const storedEnvelope = JSON.parse(storedRow!.data) as { iv: string; ct: string };
    expect(storedEnvelope.ct.length).toBeGreaterThan(20);

    // 1. Direct createCloudBackup(..., 'sql') check
    const sqlRes = await createCloudBackup(bindings, 'sql');
    expect(sqlRes.status).toBe(200);
    const { sql } = (await sqlRes.json()) as { sql: string };
    const sqlLower = sql.toLowerCase();

    // Positive control: ordinary admin_settings row ('site') IS exported (hex-encoded by sqlLiteral)
    expect(sqlLower).toContain(toHex('site'));
    expect(sqlLower).toContain(toHex('安全备份站点'));

    // Negative assertions: neither key name nor encrypted value nor raw secrets appear (plain OR hex)
    const forbiddenTokens = [
      VAULT_GDRIVE_SECRETS_KEY,
      storedRow!.data,
      storedEnvelope.iv,
      storedEnvelope.ct,
      rawClientId,
      rawClientSecret,
      rawRefreshToken,
    ];
    for (const token of forbiddenTokens) {
      expect(sql).not.toContain(token);
      expect(sqlLower).not.toContain(toHex(token));
    }

    // 2. Direct createCloudBackup(..., 'zip') check -> library.sql inside ZIP also excludes it
    const zipRes = await createCloudBackup(bindings, 'zip');
    expect(zipRes.status).toBe(200);
    const zipFiles = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
    const zipSql = new TextDecoder().decode(zipFiles['library.sql']);
    const zipSqlLower = zipSql.toLowerCase();
    expect(zipSqlLower).toContain(toHex('site'));
    for (const token of forbiddenTokens) {
      expect(zipSql).not.toContain(token);
      expect(zipSqlLower).not.toContain(toHex(token));
    }
  });
});
