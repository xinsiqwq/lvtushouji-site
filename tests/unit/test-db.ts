import { applySchema, resetSchemaReadyForTests } from '../../src/server/db/schema';

const TABLES = [
  // V7.3 Site-wide diagnostic logs
  'app_logs',
  // V7.1 Google Drive controlled share proxy
  'gdrive_tickets',
  'gdrive_shares',
  // V7.0 Shared trips, passport, yearbook & 3D exhibitions
  'exhibitions',
  'yearbooks',
  'media_revisit_links',
  'journey_edit_conflicts',
  'journey_expenses',
  // V6.5 SANDSTORM weekly parkour & friend room presets
  'arena_room_presets',
  'sandstorm_weekly_rewards',
  'sandstorm_weekly_scores',
  'sandstorm_weekly_runs',
  'sandstorm_weekly_events',
  // V6.0 My Universe & time capsules
  'time_capsules',
  'planet_guestbook',
  'planet_exhibits',
  'user_planets',
  // V5.3 Multi-user collaboration, social, inbox & P2P signaling
  'p2p_signal_rooms',
  'inbox_submissions',
  'inbox_invites',
  'user_quota_overrides',
  'user_achievements',
  'user_notifications',
  'user_relationships',
  'resource_members',
  // V5.2 Field shoot planner, sky logs & gallery selection
  'gallery_selection_picks',
  'gallery_selection_albums',
  'sky_observation_logs',
  'shoot_plans',
  // V1.0–V5.1 Core tables
  'journey_comments',
  'user_preferences',
  'user_sky_spots',
  'user_bookmarks',
  'arcade_user_bests',
  'arena_match_participants',
  'sandstorm_parkour_scores',
  'sandstorm_profiles',
  'registration_invites',
  'auth_challenges',
  'user_passkeys',
  'user_sessions',
  'users',
  'arena_matches',
  'arena_lobbies',
  'arcade_scores',
  'clipboard_drops',
  'projects',
  'usage_limits',
  'security_limits',
  'security_blocks',
  'security_events',
  'security_visitors',
  'security_sessions',
  'security_settings',
  'vault_upload_grants',
  'vault_upload_requests',
  'vault_tickets',
  'vault_shares',
  'vault_upload_chunks',
  'vault_uploads',
  'vault_files',
  'admin_trash',
  'admin_settings',
  'journey_media',
  'media',
  'journeys',
];

export async function resetTestDatabase(db: D1Database): Promise<void> {
  resetSchemaReadyForTests();
  await applySchema(db);
  await db.batch(TABLES.map((table) => db.prepare(`DELETE FROM ${table}`)));
  await db.prepare('DELETE FROM sandstorm_feedback_reports').run().catch(() => {});
}
