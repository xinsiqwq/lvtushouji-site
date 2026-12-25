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
import mig0011 from '../../migrations/0011_v52_field_planner_selection.sql?raw';
import mig0012 from '../../migrations/0012_v53_multiuser_collab_social.sql?raw';
import mig0013 from '../../migrations/0013_v60_my_universe_capsules.sql?raw';
import mig0014 from '../../migrations/0014_v65_sandstorm_weekly_friends.sql?raw';
import mig0015 from '../../migrations/0015_v70_shared_trips_passport_yearbook.sql?raw';
import mig0016 from '../../migrations/0016_v71_gdrive_shares.sql?raw';
import mig0017 from '../../migrations/0017_v72_ip_geo_cache.sql?raw';
import mig0018 from '../../migrations/0018_v73_app_logs.sql?raw';
import mig0020 from '../../migrations/0020_v73_publication_media.sql?raw';
import mig0021 from '../../migrations/0021_v73_child_integrity.sql?raw';
import mig0023 from '../../migrations/0023_vault_user_upload.sql?raw';
import mig0019 from '../../migrations/0019_v73_indexes.sql?raw';
import {
  applySchema,
  CURRENT_SCHEMA_VERSION,
  ensureSchema,
  LATEST_MIGRATION_NAME,
  resetSchemaReadyForTests,
} from '../../src/server/db/schema';
import {
  areUsersFriends,
  canDeleteMedia,
  canEditJourney,
  canPublishOrDeleteJourney,
  canReadJourney,
  canViewByVisibility,
  emitUserNotification,
  getResourceMemberRole,
  getUserAuthzVersion,
  isBlockedBetween,
  isOwnerOrAdmin,
  normalizePair,
  revokeResourceMember,
  unlockUserAchievement,
  type AuthzContext,
} from '../../src/server/lib/authz';
import {
  assertMemberR2Prefix,
  COST_LIMITS,
  currentUsageMonth,
  DEFAULT_MEMBER_QUOTA,
  enforceCloudRequestLimit,
  enforceMemberApiQuota,
  getQuotaPoolStatus,
  MEMBER_SHARED_POOL_LIMITS,
  OWNER_RESERVED_MIN,
  releaseMemberNetStorage,
  reserveMemberUploadQuota,
  usageKeyMemberPoolApi,
  usageKeyMemberPoolClassA,
  usageKeyMemberPoolUploadBytes,
  usageKeyUserMonthlyApi,
  usageKeyUserMonthlyUploadBytes,
  usageKeyUserNetBytes,
  withCostLimits,
} from '../../src/server/middleware/cost-limits';
import type { AppBindings } from '../../src/server/types';
import type { AccountSessionUser, Journey } from '../../src/shared/types';
import type { QuotaPoolStatus, UserQuotaOverride } from '../../src/shared/v70-contracts';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const MIB = 1024 ** 2;

function splitSqlStatements(sql: string): string[] {
  const withoutComments = sql
    .split('\n')
    .map((line) => (line.trim().startsWith('--') ? '' : line))
    .join('\n');
  // DDL for each trigger occupies one line with internal semicolons.
  if (sql.includes('CREATE TRIGGER')) return withoutComments.split('\n').filter((line) => !!line.trim());
  return withoutComments
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
}

async function execSqlScript(db: D1Database, sql: string): Promise<void> {
  for (const stmt of splitSqlStatements(sql)) {
    await db.prepare(stmt).run();
  }
}

async function dropAllUserTables(db: D1Database): Promise<void> {
  const existing = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    )
    .all<{ name: string }>();
  for (const row of existing.results) {
    await db.prepare(`DROP TABLE IF EXISTS "${row.name}"`).run();
  }
  resetSchemaReadyForTests();
}

async function inspectSchemaSnapshot(db: D1Database): Promise<{
  tables: string[];
  columnsByTable: Record<string, Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>>;
  explicitIndexes: string[];
}> {
  const tableRows = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name ASC",
    )
    .all<{ name: string }>();
  const tables = tableRows.results.map((r) => r.name);

  const columnsByTable: Record<
    string,
    Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>
  > = {};
  for (const table of tables) {
    const info = await db.prepare(`PRAGMA table_info("${table}")`).all<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }>();
    columnsByTable[table] = info.results
      .map((c) => ({
        name: c.name,
        type: c.type.toUpperCase(),
        notnull: Number(c.notnull),
        dflt_value: c.dflt_value === null ? null : String(c.dflt_value),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  const idxRows = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name ASC",
    )
    .all<{ name: string }>();

  return {
    tables,
    columnsByTable,
    explicitIndexes: idxRows.results.map((r) => r.name),
  };
}

function makeUser(id: string, role: 'user' | 'admin' = 'user', status: 'active' | 'banned' = 'active'): AccountSessionUser {
  const now = new Date().toISOString();
  return {
    id,
    username: id,
    displayName: id,
    avatarPreset: 'orbit',
    bio: '',
    role,
    status,
    lastLoginAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

function makeCtx(user: AccountSessionUser | null, isAdmin = false, authenticated = isAdmin): AuthzContext {
  return { user, isAdmin, authenticated };
}

async function seedUserRow(
  db: D1Database,
  id: string,
  role: 'user' | 'admin' = 'user',
): Promise<void> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO users (id, username, username_lower, display_name, role, status, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', '{}', ?, ?)`,
    )
    .bind(id, id, id.toLowerCase(), id, role, now, now)
    .run();
}

async function setupLegacyAdmin(): Promise<{ cookies: string; csrfToken: string }> {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'v70-admin-password-123' }),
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

describe('V5.2–V7.0 Stage 1: Schema v15 Migrations, Dual-Pool Quota Isolation & Unified Authz', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('achieves 100% DDL parity between incremental migrations 0001..0023 and empty-DB applySchema(), preserving legacy owner_id defaults', async () => {
    expect(CURRENT_SCHEMA_VERSION).toBe('23');
    expect(LATEST_MIGRATION_NAME).toBe('0023_vault_user_upload.sql');

    // 1. Fresh empty DB upgraded incrementally via SQL migrations 0001..0015
    await dropAllUserTables(env.DB);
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
      mig0010,
    ]) {
      await execSqlScript(env.DB, sql);
    }

    // Seed pre-0012 legacy journey, media, and arena_lobby rows to prove ALTER TABLE defaults preserve legacy ownership
    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id, data) VALUES (?, ?)').bind(
        'legacy_j1',
        JSON.stringify({ id: 'legacy_j1', title: '旧版旅程', visibility: 'private', coverId: null, stops: [] }),
      ),
      env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(
        'legacy_m1',
        JSON.stringify({ id: 'legacy_m1', name: 'legacy.jpg', size: 42 }),
        'atlas/legacy_m1/original.jpg',
        'atlas/legacy_m1/thumb.webp',
        'atlas/legacy_m1/preview.webp',
        'h1',
      ),
      env.DB.prepare(
        "INSERT INTO arena_lobbies (code, name, host_name, mode, created_at, updated_at) VALUES ('ABC123', '旧房', 'host', 'tdm', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
      ),
    ]);

    // Apply V5.2–V7.4 migrations 0011..0023 (skipping 0022 reserved for SANDSTORM) sequentially
    for (const sql of [mig0011, mig0012, mig0013, mig0014, mig0015, mig0016, mig0017, mig0018, mig0019, mig0020, mig0021, mig0023]) {
      await execSqlScript(env.DB, sql);
    }

    // Verify legacy rows kept owner_id = '' and default columns
    const legacyJourney = await env.DB.prepare(
      'SELECT owner_id, version FROM journeys WHERE id = ?',
    )
      .bind('legacy_j1')
      .first<{ owner_id: string; version: number }>();
    expect(legacyJourney).toEqual({ owner_id: '', version: 1 });

    const legacyMedia = await env.DB.prepare('SELECT owner_id FROM media WHERE id = ?')
      .bind('legacy_m1')
      .first<{ owner_id: string }>();
    expect(legacyMedia).toEqual({ owner_id: '' });

    const legacyLobby = await env.DB.prepare(
      'SELECT is_ranked_standard, preset_id, coop_mode FROM arena_lobbies WHERE code = ?',
    )
      .bind('ABC123')
      .first<{ is_ranked_standard: number; preset_id: string; coop_mode: number }>();
    expect(legacyLobby).toEqual({ is_ranked_standard: 1, preset_id: '', coop_mode: 0 });

    const verAfterMig = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__schema_version__'",
    ).first<{ data: string }>();
    expect(verAfterMig?.data).toBe('23');

    // Verify constraints introduced by 0011..0015
    await expect(
      env.DB.prepare(
        `INSERT INTO user_relationships (user_a, user_b, requester_id, status, created_at, updated_at)
         VALUES ('user_z', 'user_a', 'user_z', 'pending', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      ).run(),
    ).rejects.toThrow();

    await expect(
      env.DB.prepare(
        `INSERT INTO journey_expenses (id, journey_id, created_by, payer_user_id, title, amount_cents, spent_at, created_at, updated_at)
         VALUES ('exp_neg', 'legacy_j1', 'u1', 'u1', 'bad', -100, '2026-12-01', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      ).run(),
    ).rejects.toThrow();

    const incrementalSnapshot = await inspectSchemaSnapshot(env.DB);
    expect(incrementalSnapshot.tables.length).toBe(68);

    // Running applySchema() on an already-migrated DB must be 100% idempotent
    resetSchemaReadyForTests();
    await applySchema(env.DB);
    const afterApplyOnMigrated = await inspectSchemaSnapshot(env.DB);
    expect(afterApplyOnMigrated).toEqual(incrementalSnapshot);

    // 2. Fresh empty DB initialized solely via applySchema()
    await dropAllUserTables(env.DB);
    await applySchema(env.DB);
    const freshSnapshot = await inspectSchemaSnapshot(env.DB);

    expect(freshSnapshot.tables).toEqual(incrementalSnapshot.tables);
    expect(freshSnapshot.columnsByTable).toEqual(incrementalSnapshot.columnsByTable);
    expect(freshSnapshot.explicitIndexes).toEqual(incrementalSnapshot.explicitIndexes);

    // 3. ensureSchema() short-circuits when d1_migrations has 0015
    await env.DB.prepare("DELETE FROM admin_settings WHERE key='__schema_version__'").run();
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)',
    ).run();
    await env.DB.prepare('INSERT INTO d1_migrations (name) VALUES (?)')
      .bind(LATEST_MIGRATION_NAME)
      .run();
    resetSchemaReadyForTests();
    await ensureSchema(env.DB);
    const stillNull = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__schema_version__'",
    ).first<{ data: string }>();
    expect(stillNull).toBeNull();
    await env.DB.prepare('DROP TABLE IF EXISTS d1_migrations').run();
  });

  it('exports all V5.2–V7.0 tables in library.sql (excluding internal metadata/authz stamps) and restores cleanly into an empty DB', async () => {
    const auth = await setupLegacyAdmin();
    await seedUserRow(env.DB, 'u_alice', 'user');
    await seedUserRow(env.DB, 'u_bob', 'user');
    const nowIso = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id, data, owner_id, version) VALUES (?, ?, ?, ?)').bind(
        'j_v70',
        JSON.stringify({
          id: 'j_v70',
          title: '帕米尔高原',
          subtitle: 'V7.0 备份验证',
          startDate: '2026-10-01',
          endDate: '2026-10-05',
          visibility: 'public',
          coverId: null,
          stops: [],
          createdAt: nowIso,
        }),
        'u_alice',
        3,
      ),
      env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        'm_alice_1',
        JSON.stringify({ id: 'm_alice_1', name: 'alice.jpg', size: 100 }),
        'users/u_alice/m_alice_1/original.jpg',
        'users/u_alice/m_alice_1/thumb.webp',
        'users/u_alice/m_alice_1/preview.webp',
        'hash-a1',
        'u_alice',
      ),
      env.DB.prepare(
        `INSERT INTO shoot_plans (id, user_id, title, lat, lng, plan_date, created_at, updated_at)
         VALUES ('sp_1', 'u_alice', '银河勘景', 37.5, 75.2, '2026-10-02', ?, ?)`,
      ).bind(nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO user_planets (user_id, slug, seed, created_at, updated_at)
         VALUES ('u_alice', 'alice-star', 42, ?, ?)`,
      ).bind(nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO journey_expenses (id, journey_id, created_by, payer_user_id, title, amount_cents, spent_at, created_at, updated_at)
         VALUES ('exp_1', 'j_v70', 'u_alice', 'u_alice', '包车', 50000, '2026-10-02', ?, ?)`,
      ).bind(nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO yearbooks (id, user_id, title, year_start, year_end, share_token_lookup, created_at, updated_at)
         VALUES ('yb_1', 'u_alice', '2026 年度回忆', '2026-01-01', '2026-12-31', 'yb-lookup-1', ?, ?)`,
      ).bind(nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO exhibitions (id, owner_user_id, title, share_token_lookup, created_at, updated_at)
         VALUES ('ex_1', 'u_alice', '暗房展馆', 'ex-lookup-1', ?, ?)`,
      ).bind(nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO user_quota_overrides (user_id, max_net_bytes, max_monthly_upload_bytes, max_monthly_api, updated_at)
         VALUES ('u_alice', 83886080, 157286400, 8000, ?)`,
      ).bind(nowIso),
    ]);

    // Trigger authz invalidation stamp to confirm __authz_* is excluded from library.sql
    await revokeResourceMember(env.DB, 'journey', 'j_v70', 'u_bob');

    const res = await SELF.fetch(`${ORIGIN}/api/admin/backup?mode=sql`, {
      headers: { cookie: auth.cookies },
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { sql: string; objectKeys: string[] };

    expect(payload.objectKeys).toContain('users/u_alice/m_alice_1/original.jpg');
    expect(payload.sql).not.toContain('__schema_version__');
    expect(payload.sql).not.toContain('__library_version__');
    expect(payload.sql).not.toContain('__authz_revoked_user__');
    expect(payload.sql).toContain('INSERT INTO shoot_plans');
    expect(payload.sql).toContain('INSERT INTO user_planets');
    expect(payload.sql).toContain('INSERT INTO journey_expenses');
    expect(payload.sql).toContain('INSERT INTO yearbooks');
    expect(payload.sql).toContain('INSERT INTO exhibitions');
    expect(payload.sql).toContain('INSERT INTO user_quota_overrides');

    // Wipe DB completely and restore solely from library.sql
    await dropAllUserTables(env.DB);
    const statements = payload.sql
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('--'));
    for (const stmt of statements) {
      await env.DB.prepare(stmt).run();
    }

    const restoredSnapshot = await inspectSchemaSnapshot(env.DB);
    expect(restoredSnapshot.tables.length).toBe(68);

    const restoredJourney = await env.DB.prepare(
      'SELECT owner_id, version FROM journeys WHERE id = ?',
    )
      .bind('j_v70')
      .first<{ owner_id: string; version: number }>();
    expect(restoredJourney).toEqual({ owner_id: 'u_alice', version: 3 });

    const restoredPlanet = await env.DB.prepare('SELECT slug FROM user_planets WHERE user_id = ?')
      .bind('u_alice')
      .first<{ slug: string }>();
    expect(restoredPlanet?.slug).toBe('alice-star');

    const restoredExpense = await env.DB.prepare(
      'SELECT amount_cents FROM journey_expenses WHERE id = ?',
    )
      .bind('exp_1')
      .first<{ amount_cents: number }>();
    expect(restoredExpense?.amount_cents).toBe(50000);
  });

  it('enforces dual-pool member quotas (50 MiB net, 100 MiB monthly, 600 MiB shared, API pool) with 507/429 while admin continues 100%', async () => {
    const testEnv = env as unknown as AppBindings;
    await seedUserRow(env.DB, 'u_admin', 'admin');
    await seedUserRow(env.DB, 'u_mem1', 'user');
    await seedUserRow(env.DB, 'u_mem2', 'user');

    // Verify exported dual-pool constants
    expect(COST_LIMITS.uploadBytes).toBe(2 * 1024 ** 3);
    expect(OWNER_RESERVED_MIN.classA + MEMBER_SHARED_POOL_LIMITS.classA).toBe(COST_LIMITS.classA);
    expect(OWNER_RESERVED_MIN.classB + MEMBER_SHARED_POOL_LIMITS.classB).toBe(COST_LIMITS.classB);
    expect(OWNER_RESERVED_MIN.api + MEMBER_SHARED_POOL_LIMITS.api).toBe(COST_LIMITS.apiRequests);
    expect(OWNER_RESERVED_MIN.uploadBytes + MEMBER_SHARED_POOL_LIMITS.uploadBytes).toBeLessThanOrEqual(
      COST_LIMITS.uploadBytes,
    );
    expect(DEFAULT_MEMBER_QUOTA.maxNetBytes).toBe(50 * MIB);
    expect(DEFAULT_MEMBER_QUOTA.maxMonthlyUploadBytes).toBe(100 * MIB);
    expect(DEFAULT_MEMBER_QUOTA.maxMonthlyApi).toBe(5_000);

    // 1. Per-user 50 MiB net storage cap
    await reserveMemberUploadQuota(testEnv, 'u_mem1', 30 * MIB, 1);
    await reserveMemberUploadQuota(testEnv, 'u_mem1', 20 * MIB, 1);
    await expect(reserveMemberUploadQuota(testEnv, 'u_mem1', 1, 1)).rejects.toMatchObject({
      status: 507,
    });

    // Verify rollback left zero leakage on failed call
    let status = await getQuotaPoolStatus(testEnv, 'u_mem1');
    expect(status.selfQuota?.netStorageUsed).toBe(50 * MIB);
    expect(status.selfQuota?.monthlyUploadUsed).toBe(50 * MIB);
    expect(status.memberSharedPool.uploadBytesUsed).toBe(50 * MIB);
    expect(status.memberSharedPool.classAUsed).toBe(2);

    // 2. Deleting releases net storage ONLY (never returns monthly upload or lifetime pool bytes)
    await releaseMemberNetStorage(testEnv, 'u_mem1', 40 * MIB);
    status = await getQuotaPoolStatus(testEnv, 'u_mem1');
    expect(status.selfQuota?.netStorageUsed).toBe(10 * MIB);
    expect(status.selfQuota?.monthlyUploadUsed).toBe(50 * MIB);
    expect(status.memberSharedPool.uploadBytesUsed).toBe(50 * MIB);

    // Upload 40 MiB more -> net=50 MiB, monthly=90 MiB -> OK; then delete 30 MiB and try 20 MiB -> monthly=110 MiB > 100 MiB -> 507!
    await reserveMemberUploadQuota(testEnv, 'u_mem1', 40 * MIB, 1);
    await releaseMemberNetStorage(testEnv, 'u_mem1', 30 * MIB);
    await expect(reserveMemberUploadQuota(testEnv, 'u_mem1', 20 * MIB, 1)).rejects.toMatchObject({
      status: 507,
    });
    // Rollback check: net stays 20 MiB, monthly stays 90 MiB
    status = await getQuotaPoolStatus(testEnv, 'u_mem1');
    expect(status.selfQuota?.netStorageUsed).toBe(20 * MIB);
    expect(status.selfQuota?.monthlyUploadUsed).toBe(90 * MIB);

    // 3. Exhaust shared 600 MiB member pool -> u_mem2 rejected with 507, while admin succeeds 100%!
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKeyMemberPoolUploadBytes(), MEMBER_SHARED_POOL_LIMITS.uploadBytes)
      .run();

    await expect(reserveMemberUploadQuota(testEnv, 'u_mem2', 1024, 1)).rejects.toMatchObject({
      status: 507,
    });
    // Zero leakage to u_mem2 net storage after shared-pool rejection
    const mem2Status = await getQuotaPoolStatus(testEnv, 'u_mem2');
    expect(mem2Status.selfQuota?.netStorageUsed).toBe(0);

    // Admin bypasses member pool and can still write directly through withCostLimits!
    await expect(reserveMemberUploadQuota(testEnv, 'u_admin', 10 * MIB, 1)).resolves.toBeUndefined();
    const limited = withCostLimits(testEnv);
    await expect(
      limited.MEDIA.put('atlas/admin_ok/test.jpg', new Uint8Array([1, 2, 3, 4])),
    ).resolves.not.toBeNull();

    // 4. Exhaust shared Class A pool (3,000) -> 429 for member, admin succeeds!
    const month = currentUsageMonth();
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKeyMemberPoolUploadBytes(), 0)
      .run();
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKeyMemberPoolClassA(month), MEMBER_SHARED_POOL_LIMITS.classA)
      .run();
    await expect(reserveMemberUploadQuota(testEnv, 'u_mem2', 1024, 1)).rejects.toMatchObject({
      status: 429,
    });
    // Net storage must stay 0 after Class A rollback
    expect(
      (
        await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
          .bind(usageKeyUserNetBytes('u_mem2'))
          .first<{ value: number }>()
      )?.value ?? 0,
    ).toBe(0);

    // 5. Per-user monthly API limit (5,000) & shared API pool (60,000) -> 429 for members, admin succeeds 100%!
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKeyUserMonthlyApi('u_mem1', month), DEFAULT_MEMBER_QUOTA.maxMonthlyApi)
      .run();
    await expect(enforceMemberApiQuota(testEnv, 'u_mem1')).rejects.toMatchObject({ status: 429 });

    // Exhaust shared member API pool (60,000) -> u_mem2 fails with 429
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKeyMemberPoolApi(month), MEMBER_SHARED_POOL_LIMITS.api)
      .run();
    await expect(enforceMemberApiQuota(testEnv, 'u_mem2')).rejects.toMatchObject({ status: 429 });

    // Site admin still succeeds both enforceMemberApiQuota and enforceCloudRequestLimit!
    await expect(enforceMemberApiQuota(testEnv, 'u_admin')).resolves.toBeUndefined();
    await expect(enforceCloudRequestLimit(testEnv)).resolves.toBeUndefined();

    // 6. Concurrent reservation race never crosses cap
    await env.DB.batch([
      env.DB.prepare('DELETE FROM usage_limits WHERE key IN (?, ?, ?, ?)').bind(
        usageKeyUserNetBytes('u_mem2'),
        usageKeyUserMonthlyUploadBytes('u_mem2', month),
        usageKeyMemberPoolUploadBytes(),
        usageKeyMemberPoolClassA(month),
      ),
    ]);
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => reserveMemberUploadQuota(testEnv, 'u_mem2', 10 * MIB, 1)),
    );
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(5); // 5 × 10 MiB = 50 MiB cap
    const postRace = await getQuotaPoolStatus(testEnv, 'u_mem2');
    expect(postRace.selfQuota?.netStorageUsed).toBe(50 * MIB);
  });

  it('enforces strict R2 prefix isolation via assertMemberR2Prefix (users/<id>/ and inbox/<inviteId>/)', () => {
    expect(assertMemberR2Prefix('u_alice', 'users/u_alice/m1/original.jpg', 'user_media')).toBe(
      'users/u_alice/m1/original.jpg',
    );
    expect(assertMemberR2Prefix('', 'inbox/inv_01/sub_01/file.zip', 'inbox', 'inv_01')).toBe(
      'inbox/inv_01/sub_01/file.zip',
    );

    // Reject privileged prefixes
    expect(() => assertMemberR2Prefix('u_alice', 'atlas/m1/original.jpg', 'user_media')).toThrow();
    expect(() => assertMemberR2Prefix('u_alice', 'vault/vf1/part-0', 'user_media')).toThrow();

    // Reject cross-user access
    expect(() =>
      assertMemberR2Prefix('u_alice', 'users/u_bob/m1/original.jpg', 'user_media'),
    ).toThrow();
    expect(() =>
      assertMemberR2Prefix('u_alice', 'inbox/inv_other/file.jpg', 'inbox', 'inv_01'),
    ).toThrow();

    // Reject traversal, leading slash, Windows reserved names, missing filename segment
    expect(() =>
      assertMemberR2Prefix('u_alice', 'users/u_alice/../atlas/m1/a.jpg', 'user_media'),
    ).toThrow();
    expect(() => assertMemberR2Prefix('u_alice', '/users/u_alice/a.jpg', 'user_media')).toThrow();
    expect(() => assertMemberR2Prefix('u_alice', 'users/u_alice/con.jpg', 'user_media')).toThrow();
    expect(() => assertMemberR2Prefix('u_alice', 'users/u_alice/', 'user_media')).toThrow();
    expect(() => assertMemberR2Prefix('u_alice', 'users/u_alice', 'user_media')).toThrow();
  });

  it('exposes admin quota management endpoints GET /quota-status, GET /user-quotas, and PUT /user-quotas/:userId', async () => {
    const auth = await setupLegacyAdmin();
    await seedUserRow(env.DB, 'u_member', 'user');

    // Unauthenticated call must fail with 401
    const unauthRes = await SELF.fetch(`${ORIGIN}/api/admin/quota-status`);
    expect(unauthRes.status).toBe(401);

    // Admin fetches quota status
    const statusRes = await SELF.fetch(`${ORIGIN}/api/admin/quota-status?userId=u_member`, {
      headers: { cookie: auth.cookies },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as QuotaPoolStatus;
    expect(statusJson.global.uploadBytesLimit).toBe(COST_LIMITS.uploadBytes);
    expect(statusJson.memberSharedPool.uploadBytesLimit).toBe(MEMBER_SHARED_POOL_LIMITS.uploadBytes);
    expect(statusJson.ownerReservedMin.uploadBytes).toBe(OWNER_RESERVED_MIN.uploadBytes);
    expect(statusJson.selfQuota?.userId).toBe('u_member');
    expect(statusJson.selfQuota?.maxNetBytes).toBe(DEFAULT_MEMBER_QUOTA.maxNetBytes);

    // Admin updates member override
    const putRes = await SELF.fetch(`${ORIGIN}/api/admin/user-quotas/u_member`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'x-travel-csrf': auth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        maxNetBytes: 120 * MIB,
        maxMonthlyUploadBytes: 200 * MIB,
        maxMonthlyApi: 10_000,
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { ok: boolean; override: UserQuotaOverride };
    expect(putJson.ok).toBe(true);
    expect(putJson.override.maxNetBytes).toBe(120 * MIB);

    // Reject override exceeding member shared pool cap (protects owner reserved pool!)
    const overCapRes = await SELF.fetch(`${ORIGIN}/api/admin/user-quotas/u_member`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'x-travel-csrf': auth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        maxNetBytes: MEMBER_SHARED_POOL_LIMITS.uploadBytes + 1,
      }),
    });
    expect(overCapRes.status).toBe(400);

    // GET /user-quotas reflects override
    const listRes = await SELF.fetch(`${ORIGIN}/api/admin/user-quotas`, {
      headers: { cookie: auth.cookies },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      overrides: UserQuotaOverride[];
      users: Array<{ userId: string; hasOverride: boolean; maxNetBytes: number }>;
    };
    expect(listJson.overrides).toHaveLength(1);
    const listedUser = listJson.users.find((u) => u.userId === 'u_member');
    expect(listedUser?.hasOverride).toBe(true);
    expect(listedUser?.maxNetBytes).toBe(120 * MIB);

    // Member can now upload 80 MiB (> default 50 MiB, <= override 120 MiB)
    await expect(
      reserveMemberUploadQuota(env as unknown as AppBindings, 'u_member', 80 * MIB, 1),
    ).resolves.toBeUndefined();

    // Admin resets override back to defaults
    const resetRes = await SELF.fetch(`${ORIGIN}/api/admin/user-quotas/u_member`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: auth.cookies,
        'x-travel-csrf': auth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reset: true }),
    });
    expect(resetRes.status).toBe(200);
    const afterResetStatus = await getQuotaPoolStatus(env as unknown as AppBindings, 'u_member');
    expect(afterResetStatus.selfQuota?.maxNetBytes).toBe(DEFAULT_MEMBER_QUOTA.maxNetBytes);
  });

  it('enforces authz invariants: legacy owner_id="" is admin-only, friends != journey access, collaborator != publish/delete, revocation bumps versions', async () => {
    const adminCtx = makeCtx(makeUser('u_admin', 'admin'), true, true);
    const legacyAdminCtx = makeCtx(null, true, true);
    const aliceCtx = makeCtx(makeUser('u_alice', 'user'), false, false);
    const bobCtx = makeCtx(makeUser('u_bob', 'user'), false, false);
    const bannedAliceCtx = makeCtx(makeUser('u_alice', 'user', 'banned'), false, false);
    const visitorCtx = makeCtx(null, false, false);

    // 1. Legacy owner_id === '' strictly belongs to admin/owner, NEVER regular users
    expect(isOwnerOrAdmin(adminCtx, '')).toBe(true);
    expect(isOwnerOrAdmin(legacyAdminCtx, '')).toBe(true);
    expect(isOwnerOrAdmin(aliceCtx, '')).toBe(false);
    expect(isOwnerOrAdmin(visitorCtx, '')).toBe(false);
    expect(canPublishOrDeleteJourney(aliceCtx, '')).toBe(false);
    expect(canDeleteMedia(aliceCtx, '')).toBe(false);
    expect(canDeleteMedia(adminCtx, '')).toBe(true);

    // Owned resource check & banned user denial
    expect(isOwnerOrAdmin(aliceCtx, 'u_alice')).toBe(true);
    expect(isOwnerOrAdmin(bobCtx, 'u_alice')).toBe(false);
    expect(isOwnerOrAdmin(bannedAliceCtx, 'u_alice')).toBe(false);
    expect(canDeleteMedia(aliceCtx, 'u_alice')).toBe(true);
    expect(canDeleteMedia(bobCtx, 'u_alice')).toBe(false);

    // 2. Canonical pairs & friendships / blocks
    expect(normalizePair('u_bob', 'u_alice')).toEqual(['u_alice', 'u_bob']);
    expect(() => normalizePair('u_alice', 'u_alice')).toThrow();

    const nowIso = new Date().toISOString();
    const [pairA, pairB] = normalizePair('u_alice', 'u_bob');
    await env.DB.prepare(
      `INSERT INTO user_relationships (user_a, user_b, requester_id, status, created_at, updated_at)
       VALUES (?, ?, 'u_alice', 'accepted', ?, ?)`,
    )
      .bind(pairA, pairB, nowIso, nowIso)
      .run();

    expect(await areUsersFriends(env.DB, 'u_bob', 'u_alice')).toBe(true);
    expect(await isBlockedBetween(env.DB, 'u_bob', 'u_alice')).toBe(false);

    // 3. Friendship NEVER grants read or edit access to private journeys!
    const privateJourney: Pick<Journey, 'id' | 'visibility' | 'shareToken'> = {
      id: 'j_priv',
      visibility: 'private',
      shareToken: 'validShareToken1234',
    };
    expect(await canReadJourney(env.DB, bobCtx, privateJourney, 'u_alice')).toBe(false);
    expect(await canEditJourney(env.DB, bobCtx, 'u_alice', 'j_priv')).toBe(false);
    // Valid share token grants read (not edit)
    expect(
      await canReadJourney(env.DB, visitorCtx, privateJourney, 'u_alice', 'validShareToken1234'),
    ).toBe(true);
    expect(
      await canReadJourney(env.DB, visitorCtx, privateJourney, 'u_alice', 'wrongShareToken1234'),
    ).toBe(false);

    // 4. Collaborator can read + edit draft, but NEVER publish/delete journey or delete owner's media
    await env.DB.prepare(
      `INSERT INTO resource_members (id, resource_kind, resource_id, user_id, role, invited_by, expires_at, revoked_at, created_at)
       VALUES ('rm_1', 'journey', 'j_priv', 'u_bob', 'collaborator', 'u_alice', NULL, NULL, ?)`,
    )
      .bind(nowIso)
      .run();

    expect(await getResourceMemberRole(env.DB, 'journey', 'j_priv', 'u_bob')).toBe('collaborator');
    expect(await canReadJourney(env.DB, bobCtx, privateJourney, 'u_alice')).toBe(true);
    expect(await canEditJourney(env.DB, bobCtx, 'u_alice', 'j_priv')).toBe(true);
    expect(canPublishOrDeleteJourney(bobCtx, 'u_alice')).toBe(false);
    expect(canDeleteMedia(bobCtx, 'u_alice')).toBe(false);

    // Expired membership must be ignored
    await env.DB.prepare(
      `INSERT INTO resource_members (id, resource_kind, resource_id, user_id, role, invited_by, expires_at, revoked_at, created_at)
       VALUES ('rm_exp', 'journey', 'j_exp', 'u_bob', 'collaborator', 'u_alice', '2020-01-01T00:00:00.000Z', NULL, ?)`,
    )
      .bind(nowIso)
      .run();
    expect(await getResourceMemberRole(env.DB, 'journey', 'j_exp', 'u_bob')).toBeNull();
    expect(await canEditJourney(env.DB, bobCtx, 'u_alice', 'j_exp')).toBe(false);

    // 5. Revocation immediately blocks access, bumps __library_version__, and records user authz stamp
    const beforeVer = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__library_version__'",
    ).first<{ data: string }>();

    const revoked = await revokeResourceMember(env.DB, 'journey', 'j_priv', 'u_bob');
    expect(revoked.revoked).toBe(true);
    expect(revoked.libraryVersion).not.toBe(beforeVer?.data);

    const afterVer = await env.DB.prepare(
      "SELECT data FROM admin_settings WHERE key='__library_version__'",
    ).first<{ data: string }>();
    expect(afterVer?.data).toBe(revoked.libraryVersion);
    expect(await getUserAuthzVersion(env.DB, 'u_bob')).toBe(revoked.authzVersion);

    expect(await getResourceMemberRole(env.DB, 'journey', 'j_priv', 'u_bob')).toBeNull();
    expect(await canReadJourney(env.DB, bobCtx, privateJourney, 'u_alice')).toBe(false);
    expect(await canEditJourney(env.DB, bobCtx, 'u_alice', 'j_priv')).toBe(false);

    // 6. Visibility helper honors friends/public and denies blocked peers
    expect(await canViewByVisibility(env.DB, bobCtx, 'u_alice', 'friends')).toBe(true);
    expect(await canViewByVisibility(env.DB, visitorCtx, 'u_alice', 'friends')).toBe(false);
    expect(await canViewByVisibility(env.DB, bobCtx, 'u_alice', 'private')).toBe(false);

    await env.DB.prepare(
      "UPDATE user_relationships SET status='blocked', blocked_by='u_alice' WHERE user_a=? AND user_b=?",
    )
      .bind(pairA, pairB)
      .run();
    expect(await isBlockedBetween(env.DB, 'u_alice', 'u_bob')).toBe(true);
    expect(await canViewByVisibility(env.DB, bobCtx, 'u_alice', 'friends')).toBe(false);
    expect(await canViewByVisibility(env.DB, bobCtx, 'u_alice', 'public')).toBe(false);
  });

  it('deduplicates notifications on (user_id, dedupe_key) and achievements on (user_id, achievement_id)', async () => {
    const n1 = await emitUserNotification(env.DB, {
      userId: 'u_alice',
      kind: 'journey_invite',
      dedupeKey: 'invite:j1:u_alice',
      actorUserId: 'u_bob',
      actorName: 'Bob',
      targetKind: 'journey',
      targetId: 'j1',
      title: '收到协作旅程邀请',
      body: 'Bob 邀请你协作编辑帕米尔高原',
    });
    expect(n1.inserted).toBe(true);

    // Duplicate emission is silently ignored
    const n2 = await emitUserNotification(env.DB, {
      userId: 'u_alice',
      kind: 'journey_invite',
      dedupeKey: 'invite:j1:u_alice',
      title: '重复通知',
    });
    expect(n2.inserted).toBe(false);

    const notifCount = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM user_notifications WHERE user_id = ?',
    )
      .bind('u_alice')
      .first<{ cnt: number }>();
    expect(Number(notifCount?.cnt)).toBe(1);

    // Idempotent achievement unlock + optional notification
    const a1 = await unlockUserAchievement(env.DB, 'u_alice', 'first_field_plan', 'plan_1', {
      notify: true,
    });
    expect(a1.unlocked).toBe(true);

    const a2 = await unlockUserAchievement(env.DB, 'u_alice', 'first_field_plan', 'plan_2', {
      notify: true,
    });
    expect(a2.unlocked).toBe(false);

    const achRows = await env.DB.prepare(
      'SELECT achievement_id, source_event_id FROM user_achievements WHERE user_id = ?',
    )
      .bind('u_alice')
      .all<{ achievement_id: string; source_event_id: string }>();
    expect(achRows.results).toEqual([
      { achievement_id: 'first_field_plan', source_event_id: 'plan_1' },
    ]);

    // Invalid achievement id rejected
    await expect(
      unlockUserAchievement(env.DB, 'u_alice', 'non_existent_badge' as never),
    ).rejects.toMatchObject({ status: 400 });
  });
});
