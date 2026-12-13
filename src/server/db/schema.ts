import type { Journey } from '../../shared/types';

export const CURRENT_SCHEMA_VERSION = '10';
export const LATEST_MIGRATION_NAME = '0010_v51_hardening.sql';

export const SCHEMA_STATEMENTS: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS journeys (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS journey_media (media_id TEXT NOT NULL, journey_id TEXT NOT NULL, PRIMARY KEY (media_id, journey_id))',
  'CREATE INDEX IF NOT EXISTS journey_media_journey ON journey_media(journey_id)',
  'CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, data TEXT NOT NULL, original TEXT NOT NULL, thumbnail TEXT NOT NULL, preview TEXT NOT NULL, hash TEXT)',
  'CREATE INDEX IF NOT EXISTS media_hash ON media(hash)',
  'CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, data TEXT NOT NULL)',
  "CREATE TABLE IF NOT EXISTS admin_trash (key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('journey', 'media', 'vault_file')), record_id TEXT NOT NULL, removed_at TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(kind, record_id))",
  "CREATE TABLE IF NOT EXISTS vault_files (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, r2_key TEXT NOT NULL, chunk_count INTEGER NOT NULL DEFAULT 1, visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'shared')), created_at TEXT NOT NULL, part_sizes_json TEXT NOT NULL DEFAULT '[]')",
  "CREATE TABLE IF NOT EXISTS vault_uploads (id TEXT PRIMARY KEY, file_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, total_chunks INTEGER NOT NULL, received_chunks TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'uploading', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_vault_uploads_state_updated ON vault_uploads(state, updated_at)',
  "CREATE TABLE IF NOT EXISTS vault_upload_chunks (upload_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, byte_size INTEGER NOT NULL, sha256 TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (upload_id, chunk_index))",
  'CREATE INDEX IF NOT EXISTS idx_vault_upload_chunks_upload ON vault_upload_chunks(upload_id)',
  "CREATE TABLE IF NOT EXISTS vault_shares (id TEXT PRIMARY KEY, file_id TEXT NOT NULL, passcode_hash TEXT NOT NULL, passcode_salt TEXT NOT NULL, passcode_lookup TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', max_downloads INTEGER NOT NULL, downloads INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT, prior_expires_at TEXT)",
  'CREATE INDEX IF NOT EXISTS vault_shares_lookup ON vault_shares(passcode_lookup)',
  'CREATE INDEX IF NOT EXISTS vault_shares_file ON vault_shares(file_id)',
  "CREATE TABLE IF NOT EXISTS vault_tickets (id TEXT PRIMARY KEY, share_id TEXT NOT NULL, file_id TEXT NOT NULL, expires_at TEXT NOT NULL, visitor_id TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX IF NOT EXISTS vault_tickets_share ON vault_tickets(share_id)',
  'CREATE INDEX IF NOT EXISTS vault_tickets_expires ON vault_tickets(expires_at)',
  'CREATE TABLE IF NOT EXISTS security_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS security_sessions (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, visitor_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL, address TEXT NOT NULL, device TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_security_sessions_expires ON security_sessions(expires_at, last_seen)',
  'CREATE TABLE IF NOT EXISTS security_visitors (id TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, address TEXT NOT NULL, address_source TEXT NOT NULL, device TEXT NOT NULL, authenticated INTEGER NOT NULL, client_info TEXT)',
  'CREATE INDEX IF NOT EXISTS idx_security_visitors_last_seen ON security_visitors(last_seen)',
  'CREATE TABLE IF NOT EXISTS security_events (id TEXT PRIMARY KEY, at INTEGER NOT NULL, visitor_id TEXT NOT NULL, status INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS security_events_time ON security_events(at)',
  'CREATE INDEX IF NOT EXISTS security_events_visitor ON security_events(visitor_id, at)',
  'CREATE TABLE IF NOT EXISTS security_blocks (id TEXT PRIMARY KEY, type TEXT NOT NULL, value TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(type, value))',
  'CREATE TABLE IF NOT EXISTS security_limits (key TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_security_limits_start ON security_limits(start)',
  'CREATE TABLE IF NOT EXISTS usage_limits (key TEXT PRIMARY KEY, value INTEGER NOT NULL CHECK(value >= 0))',
  'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS clipboard_drops (code TEXT PRIMARY KEY, content TEXT NOT NULL, destroy_hash TEXT NOT NULL, burn_after_read INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, max_views INTEGER NOT NULL DEFAULT 10, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT \'\')',
  'CREATE INDEX IF NOT EXISTS clipboard_drops_expires ON clipboard_drops(expires_at)',
  "CREATE TABLE IF NOT EXISTS arcade_scores (id TEXT PRIMARY KEY, game_id TEXT NOT NULL, player_name TEXT NOT NULL, score INTEGER NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, meta_json TEXT NOT NULL DEFAULT '{}', visitor_id TEXT NOT NULL, created_at TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX IF NOT EXISTS arcade_scores_desc ON arcade_scores(game_id, score DESC, created_at ASC)',
  'CREATE INDEX IF NOT EXISTS arcade_scores_asc ON arcade_scores(game_id, score ASC, created_at ASC)',
  "CREATE TABLE IF NOT EXISTS arena_lobbies (code TEXT PRIMARY KEY, name TEXT NOT NULL, host_name TEXT NOT NULL, mode TEXT NOT NULL, map_id TEXT NOT NULL DEFAULT 'dust', is_public INTEGER NOT NULL DEFAULT 1, phase TEXT NOT NULL DEFAULT 'lobby', human_count INTEGER NOT NULL DEFAULT 0, max_humans INTEGER NOT NULL DEFAULT 8, bot_count INTEGER NOT NULL DEFAULT 4, bot_difficulty TEXT NOT NULL DEFAULT 'veteran', rounds_to_win INTEGER NOT NULL DEFAULT 5, target_kills INTEGER NOT NULL DEFAULT 25, score_red INTEGER NOT NULL DEFAULT 0, score_blue INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS arena_lobbies_public ON arena_lobbies(is_public, updated_at DESC)',
  "CREATE TABLE IF NOT EXISTS arena_matches (id TEXT PRIMARY KEY, room_code TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('online', 'solo')), mode TEXT NOT NULL, map_id TEXT NOT NULL DEFAULT 'dust', winner_team TEXT NOT NULL, score_red INTEGER NOT NULL DEFAULT 0, score_blue INTEGER NOT NULL DEFAULT 0, mvp_name TEXT NOT NULL, mvp_kills INTEGER NOT NULL DEFAULT 0, mvp_deaths INTEGER NOT NULL DEFAULT 0, mvp_headshots INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0, player_count INTEGER NOT NULL DEFAULT 1, bot_count INTEGER NOT NULL DEFAULT 0, players_json TEXT NOT NULL DEFAULT '[]', visitor_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX IF NOT EXISTS arena_matches_created ON arena_matches(created_at DESC)',
  "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, username_lower TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, avatar_preset TEXT NOT NULL DEFAULT 'orbit', bio TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','banned')), ban_reason TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, recovery_codes_json TEXT NOT NULL DEFAULT '[]', registered_ip TEXT NOT NULL DEFAULT '', registered_visitor_id TEXT NOT NULL DEFAULT '', invite_code_used TEXT NOT NULL DEFAULT '', last_login_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
  'CREATE INDEX IF NOT EXISTS users_created_at ON users(created_at DESC)',
  "CREATE TABLE IF NOT EXISTS user_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, visitor_id TEXT NOT NULL, auth_method TEXT NOT NULL DEFAULT 'password', address TEXT NOT NULL, device TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL)",
  'CREATE INDEX IF NOT EXISTS user_sessions_user ON user_sessions(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at, last_seen)',
  "CREATE TABLE IF NOT EXISTS user_passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, credential_type TEXT NOT NULL DEFAULT 'public-key', device_type TEXT NOT NULL DEFAULT 'singleDevice', backed_up INTEGER NOT NULL DEFAULT 0, aaguid TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '通行密钥', transports_json TEXT NOT NULL DEFAULT '[]', counter INTEGER NOT NULL DEFAULT 0, registered_at INTEGER NOT NULL, last_used_at INTEGER)",
  'CREATE INDEX IF NOT EXISTS user_passkeys_user ON user_passkeys(user_id)',
  "CREATE TABLE IF NOT EXISTS auth_challenges (id TEXT PRIMARY KEY, kind TEXT NOT NULL, challenge TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '', visitor_id TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}', expires_at INTEGER NOT NULL, consumed_at INTEGER)",
  'CREATE INDEX IF NOT EXISTS auth_challenges_expires ON auth_challenges(expires_at)',
  "CREATE TABLE IF NOT EXISTS registration_invites (code TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, revoked_at INTEGER, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS sandstorm_profiles (user_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL DEFAULT '{}', career_total_json TEXT NOT NULL DEFAULT '{}', career_online_json TEXT NOT NULL DEFAULT '{}', online_matches INTEGER NOT NULL DEFAULT 0, online_wins INTEGER NOT NULL DEFAULT 0, online_kills INTEGER NOT NULL DEFAULT 0, online_deaths INTEGER NOT NULL DEFAULT 0, online_headshots INTEGER NOT NULL DEFAULT 0, online_mvps INTEGER NOT NULL DEFAULT 0, online_rating INTEGER NOT NULL DEFAULT 1000, total_matches INTEGER NOT NULL DEFAULT 0, total_wins INTEGER NOT NULL DEFAULT 0, total_kills INTEGER NOT NULL DEFAULT 0, total_deaths INTEGER NOT NULL DEFAULT 0, total_headshots INTEGER NOT NULL DEFAULT 0, total_mvps INTEGER NOT NULL DEFAULT 0, total_xp INTEGER NOT NULL DEFAULT 0, medals_json TEXT NOT NULL DEFAULT '[]', unlocked_items_json TEXT NOT NULL DEFAULT '{}', parkour_best_ms INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS sandstorm_profiles_online ON sandstorm_profiles(online_rating DESC, online_kills DESC)',
  'CREATE INDEX IF NOT EXISTS sandstorm_profiles_total ON sandstorm_profiles(total_xp DESC, total_kills DESC)',
  "CREATE TABLE IF NOT EXISTS sandstorm_parkour_scores (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL, map_id TEXT NOT NULL DEFAULT 'orbital', track TEXT NOT NULL DEFAULT 'hardcore' CHECK(track IN ('hardcore', 'autobhop')), time_ms INTEGER NOT NULL CHECK(time_ms > 0), checkpoints_used INTEGER NOT NULL DEFAULT 0, peak_speed REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS sandstorm_parkour_scores_board ON sandstorm_parkour_scores(map_id, track, time_ms ASC, created_at ASC)',
  'CREATE INDEX IF NOT EXISTS sandstorm_parkour_scores_user ON sandstorm_parkour_scores(user_id, map_id, track)',
  'CREATE TABLE IF NOT EXISTS arena_match_participants (match_id TEXT NOT NULL, user_id TEXT NOT NULL, source TEXT NOT NULL, won INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0, deaths INTEGER NOT NULL DEFAULT 0, headshots INTEGER NOT NULL DEFAULT 0, is_mvp INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, PRIMARY KEY (match_id, user_id))',
  'CREATE INDEX IF NOT EXISTS arena_match_participants_user ON arena_match_participants(user_id, created_at DESC)',
  'CREATE TABLE IF NOT EXISTS arcade_user_bests (user_id TEXT NOT NULL, game_id TEXT NOT NULL, best_score INTEGER NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, game_id))',
  "CREATE TABLE IF NOT EXISTS user_bookmarks (user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('journey','media')), target_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (user_id, kind, target_id))",
  'CREATE INDEX IF NOT EXISTS user_bookmarks_user ON user_bookmarks(user_id, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS user_sky_spots (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, yaw REAL NOT NULL DEFAULT 0, pitch REAL NOT NULL DEFAULT 0.35, fov REAL NOT NULL DEFAULT 60, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS user_sky_spots_user ON user_sky_spots(user_id, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS user_preferences (user_id TEXT PRIMARY KEY, prefs_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS journey_comments (id TEXT PRIMARY KEY, journey_id TEXT NOT NULL, user_id TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'visible' CHECK(status IN ('visible','hidden')), created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS journey_comments_journey ON journey_comments(journey_id, status, created_at DESC)',
];

export const POST_MIGRATION_STATEMENTS: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS arena_matches_user ON arena_matches(user_id)',
  'CREATE INDEX IF NOT EXISTS clipboard_drops_user ON clipboard_drops(user_id)',
];

export const UNIQUE_HARDENING_INDEX_STATEMENTS: readonly string[] = [
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_shares_passcode_lookup_unique ON vault_shares(passcode_lookup)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track ON sandstorm_parkour_scores(user_id, map_id, track)',
];

export const FULL_DDL_STATEMENTS: readonly string[] = [
  ...SCHEMA_STATEMENTS,
  ...POST_MIGRATION_STATEMENTS,
  ...UNIQUE_HARDENING_INDEX_STATEMENTS,
];

const COLUMN_MIGRATIONS: ReadonlyArray<{
  table:
    | 'arena_lobbies'
    | 'arena_matches'
    | 'vault_files'
    | 'vault_tickets'
    | 'arcade_scores'
    | 'clipboard_drops'
    | 'sandstorm_profiles';
  column: string;
  alterSql: string;
}> = [
  {
    table: 'arena_lobbies',
    column: 'map_id',
    alterSql: "ALTER TABLE arena_lobbies ADD COLUMN map_id TEXT NOT NULL DEFAULT 'dust'",
  },
  {
    table: 'arena_matches',
    column: 'map_id',
    alterSql: "ALTER TABLE arena_matches ADD COLUMN map_id TEXT NOT NULL DEFAULT 'dust'",
  },
  {
    table: 'vault_files',
    column: 'part_sizes_json',
    alterSql: "ALTER TABLE vault_files ADD COLUMN part_sizes_json TEXT NOT NULL DEFAULT '[]'",
  },
  {
    table: 'vault_tickets',
    column: 'visitor_id',
    alterSql: "ALTER TABLE vault_tickets ADD COLUMN visitor_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'arcade_scores',
    column: 'user_id',
    alterSql: "ALTER TABLE arcade_scores ADD COLUMN user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'arena_matches',
    column: 'user_id',
    alterSql: "ALTER TABLE arena_matches ADD COLUMN user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'clipboard_drops',
    column: 'user_id',
    alterSql: "ALTER TABLE clipboard_drops ADD COLUMN user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'sandstorm_profiles',
    column: 'unlocked_items_json',
    alterSql: "ALTER TABLE sandstorm_profiles ADD COLUMN unlocked_items_json TEXT NOT NULL DEFAULT '{}'",
  },
  {
    table: 'sandstorm_profiles',
    column: 'parkour_best_ms',
    alterSql: 'ALTER TABLE sandstorm_profiles ADD COLUMN parkour_best_ms INTEGER NOT NULL DEFAULT 0',
  },
];

let schemaReady = false;

export function extractJourneyMediaIds(journey: Pick<Journey, 'coverId' | 'stops'>): string[] {
  const ids = new Set<string>();
  if (journey.coverId) ids.add(journey.coverId);
  for (const stop of journey.stops ?? []) {
    for (const mid of stop.mediaIds ?? []) {
      if (mid) ids.add(mid);
    }
  }
  return [...ids];
}

export function buildSyncJourneyMediaStatements(
  db: D1Database,
  journeyId: string,
  mediaIds: readonly string[],
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [
    db.prepare('DELETE FROM journey_media WHERE journey_id = ?').bind(journeyId),
  ];
  for (const mediaId of mediaIds) {
    stmts.push(
      db
        .prepare('INSERT OR IGNORE INTO journey_media (media_id, journey_id) VALUES (?, ?)')
        .bind(mediaId, journeyId),
    );
  }
  return stmts;
}

export async function applySchema(db: D1Database): Promise<void> {
  await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));

  // Safely upgrade existing local/prod D1 tables created prior to newer schema revisions
  const pragmaResults = await db.batch(
    COLUMN_MIGRATIONS.map((m) => db.prepare(`PRAGMA table_info(${m.table})`)),
  );
  for (let i = 0; i < COLUMN_MIGRATIONS.length; i += 1) {
    const migration = COLUMN_MIGRATIONS[i]!;
    const cols = (pragmaResults[i]?.results ?? []) as Array<{ name?: string }>;
    const hasColumn = cols.some((col) => col.name === migration.column);
    if (!hasColumn) {
      try {
        await db.prepare(migration.alterSql).run();
      } catch (err) {
        if (!String(err).toLowerCase().includes('duplicate column')) {
          throw err;
        }
      }
    }
  }

  // Deduplicate historical conflicts before creating V5.1 unique indexes,
  // create post-migration indexes, backfill journey_media & legacy Minesweeper split idempotently
  await db.batch([
    db.prepare(
      `UPDATE vault_shares
       SET passcode_lookup = passcode_lookup || ':dup:' || id
       WHERE EXISTS (
         SELECT 1
         FROM vault_shares AS winner
         WHERE winner.passcode_lookup = vault_shares.passcode_lookup
           AND (
             (winner.revoked_at IS NULL AND vault_shares.revoked_at IS NOT NULL)
             OR (
               (winner.revoked_at IS NULL) = (vault_shares.revoked_at IS NULL)
               AND (
                 winner.created_at > vault_shares.created_at
                 OR (winner.created_at = vault_shares.created_at AND winner.rowid > vault_shares.rowid)
               )
             )
           )
       )`,
    ),
    db.prepare(
      `DELETE FROM sandstorm_parkour_scores
       WHERE EXISTS (
         SELECT 1
         FROM sandstorm_parkour_scores AS better
         WHERE better.user_id = sandstorm_parkour_scores.user_id
           AND better.map_id = sandstorm_parkour_scores.map_id
           AND better.track = sandstorm_parkour_scores.track
           AND (
             better.time_ms < sandstorm_parkour_scores.time_ms
             OR (
               better.time_ms = sandstorm_parkour_scores.time_ms
               AND (
                 better.created_at < sandstorm_parkour_scores.created_at
                 OR (better.created_at = sandstorm_parkour_scores.created_at AND better.rowid < sandstorm_parkour_scores.rowid)
               )
             )
           )
       )`,
    ),
    ...POST_MIGRATION_STATEMENTS.map((sql) => db.prepare(sql)),
    ...UNIQUE_HARDENING_INDEX_STATEMENTS.map((sql) => db.prepare(sql)),
    db.prepare(
      `INSERT OR IGNORE INTO journey_media (media_id, journey_id)
       SELECT json_extract(j.data, '$.coverId'), j.id
       FROM journeys j
       WHERE json_extract(j.data, '$.coverId') IS NOT NULL
         AND json_extract(j.data, '$.coverId') != ''`,
    ),
    db.prepare(
      `INSERT OR IGNORE INTO journey_media (media_id, journey_id)
       SELECT m.value, j.id
       FROM journeys j,
            json_each(j.data, '$.stops') s,
            json_each(s.value, '$.mediaIds') m
       WHERE m.value IS NOT NULL AND m.value != ''`,
    ),
    db.prepare(
      `UPDATE arcade_scores
       SET game_id = CASE
         WHEN json_extract(meta_json, '$.difficulty') = 'expert' THEN 'minesweeper-expert'
         WHEN json_extract(meta_json, '$.difficulty') = 'intermediate' THEN 'minesweeper-intermediate'
         ELSE 'minesweeper-beginner'
       END
       WHERE game_id = 'minesweeper'`,
    ),
    db
      .prepare(
        "INSERT INTO admin_settings (key, data) VALUES ('__schema_version__', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
      )
      .bind(CURRENT_SCHEMA_VERSION),
  ]);

  schemaReady = true;
}

export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  try {
    const versionRow = await db
      .prepare("SELECT data FROM admin_settings WHERE key = '__schema_version__'")
      .first<{ data: string }>();
    if (versionRow?.data === CURRENT_SCHEMA_VERSION) {
      schemaReady = true;
      return;
    }
  } catch {
    /* Table may not exist yet on fresh D1 */
  }
  try {
    const migrated = await db
      .prepare('SELECT 1 AS applied FROM d1_migrations WHERE name = ? LIMIT 1')
      .bind(LATEST_MIGRATION_NAME)
      .first<{ applied: number }>();
    if (migrated?.applied === 1) {
      schemaReady = true;
      return;
    }
  } catch {
    /* d1_migrations does not exist in unit tests or unmigrated local D1 */
  }
  await applySchema(db);
}

export function resetSchemaReadyForTests(): void {
  schemaReady = false;
}
