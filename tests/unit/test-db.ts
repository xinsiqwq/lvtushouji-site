import { applySchema, resetSchemaReadyForTests } from '../../src/server/db/schema';

const TABLES = [
  'journeys',
  'journey_media',
  'media',
  'admin_settings',
  'admin_trash',
  'vault_upload_chunks',
  'vault_files',
  'vault_uploads',
  'vault_shares',
  'vault_tickets',
  'security_settings',
  'security_sessions',
  'security_visitors',
  'security_events',
  'security_blocks',
  'security_limits',
  'usage_limits',
  'projects',
  'clipboard_drops',
  'arcade_scores',
  'arena_lobbies',
  'arena_matches',
  'users',
  'user_sessions',
  'user_passkeys',
  'auth_challenges',
  'registration_invites',
  'sandstorm_profiles',
  'sandstorm_parkour_scores',
  'arena_match_participants',
  'arcade_user_bests',
  'user_bookmarks',
  'user_sky_spots',
  'user_preferences',
  'journey_comments',
];

export async function resetTestDatabase(db: D1Database): Promise<void> {
  resetSchemaReadyForTests();
  await applySchema(db);
  await db.batch(TABLES.map((table) => db.prepare(`DELETE FROM ${table}`)));
}
