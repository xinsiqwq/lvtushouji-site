import type { Journey } from '../../shared/types';

export const CURRENT_SCHEMA_VERSION = '23';
export const LATEST_MIGRATION_NAME = '0023_vault_user_upload.sql';

// Each trigger stays on one line in the SQL backup. Restoring the parent
// rows automatically rebuilds this derived index, including INSERT OR REPLACE.
const PUBLICATION_MEDIA_DDL = [
  `CREATE TABLE IF NOT EXISTS publication_media (source TEXT NOT NULL, publication_id TEXT NOT NULL, media_id TEXT NOT NULL, PRIMARY KEY(source, publication_id, media_id))`,
  `CREATE INDEX IF NOT EXISTS idx_publication_media_lookup ON publication_media(media_id, source, publication_id)`,
  `CREATE TRIGGER IF NOT EXISTS exhibitions_media_insert AFTER INSERT ON exhibitions BEGIN DELETE FROM publication_media WHERE source='exhibitions' AND publication_id=NEW.id; INSERT OR IGNORE INTO publication_media (source, publication_id, media_id) SELECT DISTINCT 'exhibitions', NEW.id, CASE WHEN item.type='object' THEN json_extract(item.value,'$.mediaId') END FROM json_each(CASE WHEN json_valid(NEW.items_json) THEN NEW.items_json ELSE '[]' END) AS item WHERE typeof(item.key)='integer' AND CASE WHEN item.type='object' THEN json_type(item.value,'$.mediaId') END='text'; END`,
  `CREATE TRIGGER IF NOT EXISTS exhibitions_media_update AFTER UPDATE OF id, items_json ON exhibitions BEGIN DELETE FROM publication_media WHERE source='exhibitions' AND publication_id=OLD.id; DELETE FROM publication_media WHERE source='exhibitions' AND publication_id=NEW.id; INSERT OR IGNORE INTO publication_media (source, publication_id, media_id) SELECT DISTINCT 'exhibitions', NEW.id, CASE WHEN item.type='object' THEN json_extract(item.value,'$.mediaId') END FROM json_each(CASE WHEN json_valid(NEW.items_json) THEN NEW.items_json ELSE '[]' END) AS item WHERE typeof(item.key)='integer' AND CASE WHEN item.type='object' THEN json_type(item.value,'$.mediaId') END='text'; END`,
  `CREATE TRIGGER IF NOT EXISTS exhibitions_media_delete AFTER DELETE ON exhibitions BEGIN DELETE FROM publication_media WHERE source='exhibitions' AND publication_id=OLD.id; END`,
  `CREATE TRIGGER IF NOT EXISTS yearbooks_media_insert AFTER INSERT ON yearbooks BEGIN DELETE FROM publication_media WHERE source='yearbooks' AND publication_id=NEW.id; INSERT OR IGNORE INTO publication_media (source, publication_id, media_id) SELECT DISTINCT 'yearbooks', NEW.id, item.value FROM json_each(CASE WHEN json_valid(NEW.config_json) THEN NEW.config_json ELSE '[]' END, '$.mediaIds') AS item WHERE typeof(item.key)='integer' AND item.type='text'; END`,
  `CREATE TRIGGER IF NOT EXISTS yearbooks_media_update AFTER UPDATE OF id, config_json ON yearbooks BEGIN DELETE FROM publication_media WHERE source='yearbooks' AND publication_id=OLD.id; DELETE FROM publication_media WHERE source='yearbooks' AND publication_id=NEW.id; INSERT OR IGNORE INTO publication_media (source, publication_id, media_id) SELECT DISTINCT 'yearbooks', NEW.id, item.value FROM json_each(CASE WHEN json_valid(NEW.config_json) THEN NEW.config_json ELSE '[]' END, '$.mediaIds') AS item WHERE typeof(item.key)='integer' AND item.type='text'; END`,
  `CREATE TRIGGER IF NOT EXISTS yearbooks_media_delete AFTER DELETE ON yearbooks BEGIN DELETE FROM publication_media WHERE source='yearbooks' AND publication_id=OLD.id; END`,
];

export const SCHEMA_STATEMENTS: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS journeys (id TEXT PRIMARY KEY, data TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1)",
  'CREATE TABLE IF NOT EXISTS journey_media (media_id TEXT NOT NULL, journey_id TEXT NOT NULL, PRIMARY KEY (media_id, journey_id))',
  'CREATE INDEX IF NOT EXISTS journey_media_journey ON journey_media(journey_id)',
  "CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, data TEXT NOT NULL, original TEXT NOT NULL, thumbnail TEXT NOT NULL, preview TEXT NOT NULL, hash TEXT, owner_id TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX IF NOT EXISTS media_hash ON media(hash)',
  'CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, data TEXT NOT NULL)',
  "CREATE TABLE IF NOT EXISTS admin_trash (key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('journey', 'media', 'vault_file')), record_id TEXT NOT NULL, removed_at TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(kind, record_id))",
  "CREATE TABLE IF NOT EXISTS vault_files (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, r2_key TEXT NOT NULL, chunk_count INTEGER NOT NULL DEFAULT 1, visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'shared')), created_at TEXT NOT NULL, part_sizes_json TEXT NOT NULL DEFAULT '[]', owner_user_id TEXT NOT NULL DEFAULT '', storage_backend TEXT NOT NULL DEFAULT 'r2', gdrive_file_id TEXT NOT NULL DEFAULT '', gdrive_folder_id TEXT NOT NULL DEFAULT '')",
  "CREATE TABLE IF NOT EXISTS vault_uploads (id TEXT PRIMARY KEY, file_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, total_chunks INTEGER NOT NULL, received_chunks TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'uploading', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, owner_user_id TEXT NOT NULL DEFAULT '', storage_backend TEXT NOT NULL DEFAULT 'r2', gdrive_session_url TEXT NOT NULL DEFAULT '', gdrive_file_id TEXT NOT NULL DEFAULT '', gdrive_folder_id TEXT NOT NULL DEFAULT '', uploaded_offset INTEGER NOT NULL DEFAULT 0)",
  'CREATE INDEX IF NOT EXISTS idx_vault_uploads_state_updated ON vault_uploads(state, updated_at)',
  "CREATE TABLE IF NOT EXISTS vault_upload_chunks (upload_id TEXT NOT NULL REFERENCES vault_uploads(id) ON DELETE CASCADE, chunk_index INTEGER NOT NULL, byte_size INTEGER NOT NULL, sha256 TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (upload_id, chunk_index))",
  "CREATE TABLE IF NOT EXISTS vault_shares (id TEXT PRIMARY KEY, file_id TEXT NOT NULL, passcode_hash TEXT NOT NULL, passcode_salt TEXT NOT NULL, passcode_lookup TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', max_downloads INTEGER NOT NULL, downloads INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT, prior_expires_at TEXT, owner_user_id TEXT NOT NULL DEFAULT '', notify_on_redeem INTEGER NOT NULL DEFAULT 0)",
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
  'CREATE TABLE IF NOT EXISTS ip_geo_cache (ip TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS usage_limits (key TEXT PRIMARY KEY, value INTEGER NOT NULL CHECK(value >= 0))',
  'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS clipboard_drops (code TEXT PRIMARY KEY, content TEXT NOT NULL, destroy_hash TEXT NOT NULL, burn_after_read INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, max_views INTEGER NOT NULL DEFAULT 10, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT \'\')',
  'CREATE INDEX IF NOT EXISTS clipboard_drops_expires ON clipboard_drops(expires_at)',
  "CREATE TABLE IF NOT EXISTS arcade_scores (id TEXT PRIMARY KEY, game_id TEXT NOT NULL, player_name TEXT NOT NULL, score INTEGER NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, meta_json TEXT NOT NULL DEFAULT '{}', visitor_id TEXT NOT NULL, created_at TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX IF NOT EXISTS arcade_scores_desc ON arcade_scores(game_id, score DESC, created_at ASC)',
  'CREATE INDEX IF NOT EXISTS arcade_scores_asc ON arcade_scores(game_id, score ASC, created_at ASC)',
  "CREATE TABLE IF NOT EXISTS arena_lobbies (code TEXT PRIMARY KEY, name TEXT NOT NULL, host_name TEXT NOT NULL, mode TEXT NOT NULL, map_id TEXT NOT NULL DEFAULT 'dust', is_public INTEGER NOT NULL DEFAULT 1, phase TEXT NOT NULL DEFAULT 'lobby', human_count INTEGER NOT NULL DEFAULT 0, max_humans INTEGER NOT NULL DEFAULT 8, bot_count INTEGER NOT NULL DEFAULT 4, bot_difficulty TEXT NOT NULL DEFAULT 'veteran', rounds_to_win INTEGER NOT NULL DEFAULT 5, target_kills INTEGER NOT NULL DEFAULT 25, score_red INTEGER NOT NULL DEFAULT 0, score_blue INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, is_ranked_standard INTEGER NOT NULL DEFAULT 1, preset_id TEXT NOT NULL DEFAULT '', coop_mode INTEGER NOT NULL DEFAULT 0)",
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
  // V5.2 Field Shoot Planner, Sky Observation Logs & Curated Gallery Selection
  "CREATE TABLE IF NOT EXISTS shoot_plans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, journey_id TEXT NOT NULL DEFAULT '', stop_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, place_name TEXT NOT NULL DEFAULT '', lat REAL NOT NULL, lng REAL NOT NULL, tz_offset_min INTEGER NOT NULL DEFAULT 480, plan_date TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', terrain_mask_json TEXT NOT NULL DEFAULT '[]', actual_taken_at TEXT, deviation_note TEXT NOT NULL DEFAULT '', linked_media_ids_json TEXT NOT NULL DEFAULT '[]', visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'shared_card')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_shoot_plans_user_updated ON shoot_plans(user_id, updated_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_shoot_plans_journey ON shoot_plans(journey_id, stop_id)',
  "CREATE TABLE IF NOT EXISTS sky_observation_logs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan_id TEXT NOT NULL DEFAULT '', sky_spot_id TEXT NOT NULL DEFAULT '', observed_at TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, yaw REAL NOT NULL DEFAULT 0, pitch REAL NOT NULL DEFAULT 0.35, fov REAL NOT NULL DEFAULT 60, target_name TEXT NOT NULL DEFAULT '', seeing_rating INTEGER NOT NULL DEFAULT 3 CHECK(seeing_rating >= 1 AND seeing_rating <= 5), note TEXT NOT NULL DEFAULT '', linked_media_ids_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_sky_observation_logs_user ON sky_observation_logs(user_id, observed_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_sky_observation_logs_plan ON sky_observation_logs(plan_id)',
  "CREATE TABLE IF NOT EXISTS gallery_selection_albums (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', token_hash TEXT NOT NULL, token_salt TEXT NOT NULL DEFAULT '', token_lookup TEXT UNIQUE NOT NULL, media_ids_json TEXT NOT NULL DEFAULT '[]', max_picks INTEGER NOT NULL DEFAULT 30 CHECK(max_picks >= 0), expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_gallery_selection_albums_owner ON gallery_selection_albums(owner_user_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_gallery_selection_albums_expires ON gallery_selection_albums(expires_at)',
  "CREATE TABLE IF NOT EXISTS gallery_selection_picks (album_id TEXT NOT NULL REFERENCES gallery_selection_albums(id) ON DELETE CASCADE, guest_session_id TEXT NOT NULL, media_id TEXT NOT NULL, guest_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pick' CHECK(status IN ('pick', 'maybe')), note TEXT NOT NULL DEFAULT '', submitted_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (album_id, guest_session_id, media_id))",
  'CREATE INDEX IF NOT EXISTS idx_gallery_selection_picks_album ON gallery_selection_picks(album_id, updated_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_gallery_selection_picks_media ON gallery_selection_picks(media_id)',
  // V5.3 Multi-User Collaboration, Social Graph, Notifications, Achievements, Quotas, Inbox & WebRTC P2P
  "CREATE TABLE IF NOT EXISTS resource_members (id TEXT PRIMARY KEY, resource_kind TEXT NOT NULL CHECK(resource_kind IN ('journey', 'selection_album')), resource_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('collaborator', 'viewer')), invited_by TEXT NOT NULL DEFAULT '', expires_at TEXT, revoked_at TEXT, created_at TEXT NOT NULL, UNIQUE(resource_kind, resource_id, user_id))",
  'CREATE INDEX IF NOT EXISTS idx_resource_members_resource ON resource_members(resource_kind, resource_id, revoked_at)',
  'CREATE INDEX IF NOT EXISTS idx_resource_members_user ON resource_members(user_id, resource_kind, revoked_at)',
  "CREATE TABLE IF NOT EXISTS user_relationships (user_a TEXT NOT NULL, user_b TEXT NOT NULL, requester_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'declined', 'blocked')), blocked_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK(user_a < user_b), PRIMARY KEY (user_a, user_b))",
  'CREATE INDEX IF NOT EXISTS idx_user_relationships_user_a ON user_relationships(user_a, status)',
  'CREATE INDEX IF NOT EXISTS idx_user_relationships_user_b ON user_relationships(user_b, status)',
  "CREATE TABLE IF NOT EXISTS user_notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('selection_submitted', 'journey_invite', 'friend_request', 'inbox_submission', 'planet_note', 'game_invite', 'achievement', 'vault_upload', 'vault_share_redeemed')), dedupe_key TEXT NOT NULL, actor_user_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '', target_kind TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', read_at TEXT, muted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(user_id, dedupe_key))",
  'CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created ON user_notifications(user_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread ON user_notifications(user_id, read_at, muted)',
  "CREATE TABLE IF NOT EXISTS user_achievements (user_id TEXT NOT NULL, achievement_id TEXT NOT NULL, source_event_id TEXT NOT NULL DEFAULT '', unlocked_at TEXT NOT NULL, PRIMARY KEY (user_id, achievement_id))",
  'CREATE INDEX IF NOT EXISTS idx_user_achievements_user ON user_achievements(user_id, unlocked_at DESC)',
  'CREATE TABLE IF NOT EXISTS user_quota_overrides (user_id TEXT PRIMARY KEY, max_net_bytes INTEGER NOT NULL CHECK(max_net_bytes >= 0), max_monthly_upload_bytes INTEGER NOT NULL CHECK(max_monthly_upload_bytes >= 0), max_monthly_api INTEGER NOT NULL CHECK(max_monthly_api >= 0), updated_at TEXT NOT NULL)',
  "CREATE TABLE IF NOT EXISTS inbox_invites (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL DEFAULT '', target_user_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, token_hash TEXT NOT NULL, token_salt TEXT NOT NULL DEFAULT '', token_lookup TEXT UNIQUE NOT NULL, max_files INTEGER NOT NULL DEFAULT 20 CHECK(max_files >= 1), max_bytes INTEGER NOT NULL DEFAULT 104857600 CHECK(max_bytes >= 1), used_files INTEGER NOT NULL DEFAULT 0 CHECK(used_files >= 0), used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes >= 0), expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_inbox_invites_owner ON inbox_invites(owner_user_id, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS inbox_submissions (id TEXT PRIMARY KEY, invite_id TEXT NOT NULL, submitter_user_id TEXT NOT NULL DEFAULT '', submitter_label TEXT NOT NULL DEFAULT '', file_name TEXT NOT NULL, mime TEXT NOT NULL, byte_size INTEGER NOT NULL CHECK(byte_size >= 0), sha256 TEXT NOT NULL DEFAULT '', r2_key TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'accepted', 'rejected')), reviewed_at TEXT, reviewed_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_inbox_submissions_invite ON inbox_submissions(invite_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_inbox_submissions_state ON inbox_submissions(state, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS p2p_signal_rooms (code TEXT PRIMARY KEY, creator_user_id TEXT NOT NULL DEFAULT '', creator_visitor_id TEXT NOT NULL DEFAULT '', peer_user_id TEXT NOT NULL DEFAULT '', peer_visitor_id TEXT NOT NULL DEFAULT '', offer_json TEXT, answer_json TEXT, candidates_a_json TEXT NOT NULL DEFAULT '[]', candidates_b_json TEXT NOT NULL DEFAULT '[]', expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_p2p_signal_rooms_expires ON p2p_signal_rooms(expires_at)',
  // V6.0 My Universe & Time Capsules
  "CREATE TABLE IF NOT EXISTS user_planets (user_id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, seed INTEGER NOT NULL DEFAULT 1, theme_json TEXT NOT NULL DEFAULT '{}', layout_version INTEGER NOT NULL DEFAULT 1, bio TEXT NOT NULL DEFAULT '', bgm_preset TEXT NOT NULL DEFAULT 'silent', visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')), anniversary_unlocked_year INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_user_planets_visibility ON user_planets(visibility, updated_at DESC)',
  "CREATE TABLE IF NOT EXISTS planet_exhibits (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, source_kind TEXT NOT NULL CHECK(source_kind IN ('journey', 'media', 'sky_log', 'arcade_honor', 'achievement')), target_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', planet_lat REAL NOT NULL DEFAULT 0, planet_lon REAL NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')), created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_planet_exhibits_user ON planet_exhibits(user_id, sort_order ASC, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_planet_exhibits_target ON planet_exhibits(source_kind, target_id)',
  "CREATE TABLE IF NOT EXISTS planet_guestbook (id TEXT PRIMARY KEY, planet_user_id TEXT NOT NULL, author_user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'note' CHECK(kind IN ('footprint', 'note', 'stardust')), content TEXT NOT NULL DEFAULT '', planet_lat REAL NOT NULL DEFAULT 0, planet_lon REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'visible' CHECK(status IN ('visible', 'hidden', 'deleted')), created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_planet_guestbook_planet ON planet_guestbook(planet_user_id, status, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_planet_guestbook_author ON planet_guestbook(author_user_id, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS time_capsules (id TEXT PRIMARY KEY, sender_user_id TEXT NOT NULL, recipient_user_id TEXT NOT NULL, planet_user_id TEXT NOT NULL, title TEXT NOT NULL, body_text TEXT NOT NULL DEFAULT '', linked_refs_json TEXT NOT NULL DEFAULT '[]', unlock_at INTEGER NOT NULL, opened_at INTEGER, status TEXT NOT NULL DEFAULT 'sealed' CHECK(status IN ('sealed', 'opened', 'revoked')), created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_time_capsules_planet ON time_capsules(planet_user_id, status, unlock_at ASC)',
  'CREATE INDEX IF NOT EXISTS idx_time_capsules_recipient ON time_capsules(recipient_user_id, status, unlock_at ASC)',
  'CREATE INDEX IF NOT EXISTS idx_time_capsules_sender ON time_capsules(sender_user_id, created_at DESC)',
  // V6.5 SANDSTORM Weekly Parkour & Friend Room Presets
  "CREATE TABLE IF NOT EXISTS sandstorm_weekly_events (week_id TEXT PRIMARY KEY, map_id TEXT NOT NULL DEFAULT 'orbital' CHECK(map_id IN ('orbital', 'iwanna')), map_version TEXT NOT NULL DEFAULT 'v1', track TEXT NOT NULL DEFAULT 'hardcore' CHECK(track IN ('hardcore', 'autobhop')), rule_hash TEXT NOT NULL, title TEXT NOT NULL, rules_json TEXT NOT NULL DEFAULT '{}', starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_events_window ON sandstorm_weekly_events(starts_at, ends_at)',
  "CREATE TABLE IF NOT EXISTS sandstorm_weekly_runs (id TEXT PRIMARY KEY, week_id TEXT NOT NULL, user_id TEXT NOT NULL, map_id TEXT NOT NULL CHECK(map_id IN ('orbital', 'iwanna')), map_version TEXT NOT NULL DEFAULT 'v1', track TEXT NOT NULL CHECK(track IN ('hardcore', 'autobhop')), rule_hash TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, started_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, consumed_at_ms INTEGER, reported_time_ms INTEGER, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'rejected', 'expired')), created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_runs_user ON sandstorm_weekly_runs(user_id, week_id, started_at_ms DESC)',
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_runs_expires ON sandstorm_weekly_runs(expires_at_ms)',
  "CREATE TABLE IF NOT EXISTS sandstorm_weekly_scores (id TEXT PRIMARY KEY, week_id TEXT NOT NULL, map_id TEXT NOT NULL CHECK(map_id IN ('orbital', 'iwanna')), map_version TEXT NOT NULL DEFAULT 'v1', rule_hash TEXT NOT NULL, track TEXT NOT NULL CHECK(track IN ('hardcore', 'autobhop')), user_id TEXT NOT NULL, username TEXT NOT NULL, time_ms INTEGER NOT NULL CHECK(time_ms > 0), splits_json TEXT NOT NULL DEFAULT '[]', checkpoints_used INTEGER NOT NULL DEFAULT 0, peak_speed REAL NOT NULL DEFAULT 0, run_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(week_id, map_version, rule_hash, track, user_id))",
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_scores_board ON sandstorm_weekly_scores(week_id, map_version, rule_hash, track, time_ms ASC, updated_at ASC)',
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_scores_user ON sandstorm_weekly_scores(user_id, week_id)',
  "CREATE TABLE IF NOT EXISTS sandstorm_weekly_rewards (user_id TEXT NOT NULL, week_id TEXT NOT NULL, reward_id TEXT NOT NULL, run_id TEXT NOT NULL DEFAULT '', granted_at TEXT NOT NULL, PRIMARY KEY (user_id, week_id, reward_id))",
  'CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_rewards_user ON sandstorm_weekly_rewards(user_id, granted_at DESC)',
  "CREATE TABLE IF NOT EXISTS arena_room_presets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_arena_room_presets_user ON arena_room_presets(user_id, updated_at DESC)',
  // V7.0 Shared Trips, AA Ledger, Conflict Resolution, Revisit Links, Yearbooks & 3D Exhibitions
  "CREATE TABLE IF NOT EXISTS journey_expenses (id TEXT PRIMARY KEY, journey_id TEXT NOT NULL, created_by TEXT NOT NULL, payer_user_id TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'other' CHECK(category IN ('transport', 'lodging', 'food', 'ticket', 'gear', 'other')), title TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0), currency TEXT NOT NULL DEFAULT 'CNY', split_mode TEXT NOT NULL DEFAULT 'equal' CHECK(split_mode IN ('equal', 'custom', 'personal')), splits_json TEXT NOT NULL DEFAULT '{}', is_private INTEGER NOT NULL DEFAULT 0 CHECK(is_private IN (0, 1)), spent_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_journey_expenses_journey ON journey_expenses(journey_id, spent_at DESC, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_journey_expenses_creator ON journey_expenses(created_by, is_private)',
  "CREATE TABLE IF NOT EXISTS journey_edit_conflicts (id TEXT PRIMARY KEY, journey_id TEXT NOT NULL, entity_kind TEXT NOT NULL CHECK(entity_kind IN ('stop', 'expense')), entity_id TEXT NOT NULL, base_version INTEGER NOT NULL, local_user_id TEXT NOT NULL, local_payload_json TEXT NOT NULL DEFAULT '{}', remote_payload_json TEXT NOT NULL DEFAULT '{}', resolved_at TEXT, created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_journey_edit_conflicts_journey ON journey_edit_conflicts(journey_id, resolved_at, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS media_revisit_links (id TEXT PRIMARY KEY, stop_id TEXT NOT NULL, journey_id TEXT NOT NULL, media_a_id TEXT NOT NULL, media_b_id TEXT NOT NULL, owner_user_id TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_media_revisit_links_journey ON media_revisit_links(journey_id, stop_id)',
  'CREATE INDEX IF NOT EXISTS idx_media_revisit_links_media ON media_revisit_links(media_a_id, media_b_id)',
  "CREATE TABLE IF NOT EXISTS yearbooks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, year_start TEXT NOT NULL, year_end TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', soundtrack_preset TEXT NOT NULL DEFAULT 'silent', visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')), share_token_hash TEXT, share_token_lookup TEXT UNIQUE, revoked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_yearbooks_user ON yearbooks(user_id, updated_at DESC)',
  "CREATE TABLE IF NOT EXISTS exhibitions (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '', theme_preset TEXT NOT NULL DEFAULT 'darkroom' CHECK(theme_preset IN ('darkroom', 'gallery-warm', 'cosmos')), items_json TEXT NOT NULL DEFAULT '[]', visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')), share_token_hash TEXT, share_token_lookup TEXT UNIQUE, revoked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_exhibitions_owner ON exhibitions(owner_user_id, updated_at DESC)',
  // V7.1 Google Drive Controlled Share Proxy
  "CREATE TABLE IF NOT EXISTS gdrive_shares (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('file', 'folder')), drive_file_id TEXT NOT NULL, name TEXT NOT NULL, mime_type TEXT NOT NULL DEFAULT '', size_bytes INTEGER NOT NULL DEFAULT 0 CHECK(size_bytes >= 0), passcode_hash TEXT NOT NULL, passcode_salt TEXT NOT NULL, passcode_lookup TEXT UNIQUE NOT NULL, note TEXT NOT NULL DEFAULT '', max_downloads INTEGER NOT NULL DEFAULT 20 CHECK(max_downloads >= 1), downloads INTEGER NOT NULL DEFAULT 0 CHECK(downloads >= 0), expires_at TEXT NOT NULL, revoked_at TEXT, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_gdrive_shares_active ON gdrive_shares(revoked_at, expires_at)',
  "CREATE TABLE IF NOT EXISTS gdrive_tickets (id TEXT PRIMARY KEY, share_id TEXT NOT NULL, drive_file_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('file', 'folder')), expires_at TEXT NOT NULL, visitor_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_gdrive_tickets_share ON gdrive_tickets(share_id)',
  'CREATE INDEX IF NOT EXISTS idx_gdrive_tickets_expires ON gdrive_tickets(expires_at)',
  // V7.3 Site-wide diagnostic logging (client + server)
  "CREATE TABLE IF NOT EXISTS app_logs (id TEXT PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL CHECK(level IN ('debug', 'info', 'warn', 'error')), source TEXT NOT NULL CHECK(source IN ('client', 'server')), category TEXT NOT NULL, message TEXT NOT NULL, path TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', status INTEGER, duration_ms INTEGER, request_id TEXT NOT NULL DEFAULT '', visitor_id TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', colo TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', device_json TEXT NOT NULL DEFAULT '{}', meta_json TEXT NOT NULL DEFAULT '{}')",
  'CREATE INDEX IF NOT EXISTS idx_app_logs_level_at ON app_logs(level, at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_app_logs_category_at ON app_logs(category, at DESC)',
  // V7.4 Controlled Vault User Uploads & Dual-Backend Grants
  "CREATE TABLE IF NOT EXISTS vault_upload_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', desired_bytes INTEGER NOT NULL DEFAULT 0, desired_days INTEGER NOT NULL DEFAULT 30, preferred_backend TEXT NOT NULL DEFAULT 'auto' CHECK(preferred_backend IN ('auto','gdrive','r2')), status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')), admin_note TEXT NOT NULL DEFAULT '', reviewed_by TEXT NOT NULL DEFAULT '', reviewed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_vault_upload_requests_status ON vault_upload_requests(status, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_vault_upload_requests_user ON vault_upload_requests(user_id, created_at DESC)',
  "CREATE TABLE IF NOT EXISTS vault_upload_grants (user_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')), preset_id TEXT NOT NULL DEFAULT 'standard_30d', storage_backend TEXT NOT NULL DEFAULT 'auto' CHECK(storage_backend IN ('auto','gdrive','r2')), max_file_bytes INTEGER NOT NULL CHECK(max_file_bytes >= 0), max_total_bytes INTEGER NOT NULL CHECK(max_total_bytes >= 0), max_files INTEGER NOT NULL CHECK(max_files >= 0), used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes >= 0), used_files INTEGER NOT NULL DEFAULT 0 CHECK(used_files >= 0), expires_at TEXT, note TEXT NOT NULL DEFAULT '', granted_by TEXT NOT NULL DEFAULT '', granted_at TEXT NOT NULL, revoked_at TEXT, updated_at TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS idx_vault_upload_grants_status ON vault_upload_grants(status, updated_at DESC)',
  ...PUBLICATION_MEDIA_DDL,
];

export const POST_MIGRATION_STATEMENTS: readonly string[] = [
  "CREATE INDEX IF NOT EXISTS idx_ip_geo_updated ON ip_geo_cache(updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_gdrive_ticket_share_visitor ON gdrive_tickets(share_id, visitor_id, expires_at)",
  "CREATE INDEX IF NOT EXISTS idx_journeys_visibility ON journeys(json_extract(data, '$.visibility'))",
  "CREATE INDEX IF NOT EXISTS idx_app_logs_visitor_at ON app_logs(visitor_id, at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_app_logs_source_at ON app_logs(source, at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS idx_app_logs_at_id ON app_logs(at DESC, id DESC)",
  "DROP INDEX IF EXISTS idx_vault_upload_chunks_upload",
  "DROP INDEX IF EXISTS vault_shares_lookup",
  "DROP INDEX IF EXISTS sandstorm_parkour_scores_user",
  "DROP INDEX IF EXISTS idx_gallery_selection_albums_token_lookup",
  "DROP INDEX IF EXISTS idx_inbox_invites_token_lookup",
  "DROP INDEX IF EXISTS idx_user_planets_slug",
  "DROP INDEX IF EXISTS idx_yearbooks_share_token_lookup",
  "DROP INDEX IF EXISTS idx_exhibitions_share_token_lookup",
  "DROP INDEX IF EXISTS idx_gdrive_shares_passcode_lookup",
  "DROP INDEX IF EXISTS idx_app_logs_at",
  'CREATE INDEX IF NOT EXISTS arena_matches_user ON arena_matches(user_id)',
  'CREATE INDEX IF NOT EXISTS clipboard_drops_user ON clipboard_drops(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_journeys_owner ON journeys(owner_id)',
  'CREATE INDEX IF NOT EXISTS idx_media_owner ON media(owner_id)',
  'CREATE INDEX IF NOT EXISTS idx_arena_lobbies_ranked ON arena_lobbies(is_ranked_standard, is_public, updated_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_vault_files_owner ON vault_files(owner_user_id, created_at DESC)',
];

export const UNIQUE_HARDENING_INDEX_STATEMENTS: readonly string[] = [
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_shares_passcode_lookup_unique ON vault_shares(passcode_lookup)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track ON sandstorm_parkour_scores(user_id, map_id, track)',
];

export const FULL_DDL_STATEMENTS: readonly string[] = [
  ...SCHEMA_STATEMENTS,
  ...POST_MIGRATION_STATEMENTS.filter((statement) => !statement.startsWith('DROP INDEX ')),
  ...UNIQUE_HARDENING_INDEX_STATEMENTS,
];

const COLUMN_MIGRATIONS: ReadonlyArray<{
  table:
    | 'journeys'
    | 'media'
    | 'arena_lobbies'
    | 'arena_matches'
    | 'vault_files'
    | 'vault_uploads'
    | 'vault_shares'
    | 'vault_tickets'
    | 'arcade_scores'
    | 'clipboard_drops'
    | 'sandstorm_profiles';
  column: string;
  alterSql: string;
}> = [
  {
    table: 'journeys',
    column: 'owner_id',
    alterSql: "ALTER TABLE journeys ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'journeys',
    column: 'version',
    alterSql: 'ALTER TABLE journeys ADD COLUMN version INTEGER NOT NULL DEFAULT 1',
  },
  {
    table: 'media',
    column: 'owner_id',
    alterSql: "ALTER TABLE media ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'arena_lobbies',
    column: 'map_id',
    alterSql: "ALTER TABLE arena_lobbies ADD COLUMN map_id TEXT NOT NULL DEFAULT 'dust'",
  },
  {
    table: 'arena_lobbies',
    column: 'is_ranked_standard',
    alterSql: 'ALTER TABLE arena_lobbies ADD COLUMN is_ranked_standard INTEGER NOT NULL DEFAULT 1',
  },
  {
    table: 'arena_lobbies',
    column: 'preset_id',
    alterSql: "ALTER TABLE arena_lobbies ADD COLUMN preset_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'arena_lobbies',
    column: 'coop_mode',
    alterSql: 'ALTER TABLE arena_lobbies ADD COLUMN coop_mode INTEGER NOT NULL DEFAULT 0',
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
    table: 'vault_files',
    column: 'owner_user_id',
    alterSql: "ALTER TABLE vault_files ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_files',
    column: 'storage_backend',
    alterSql: "ALTER TABLE vault_files ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'r2'",
  },
  {
    table: 'vault_files',
    column: 'gdrive_file_id',
    alterSql: "ALTER TABLE vault_files ADD COLUMN gdrive_file_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_files',
    column: 'gdrive_folder_id',
    alterSql: "ALTER TABLE vault_files ADD COLUMN gdrive_folder_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_uploads',
    column: 'owner_user_id',
    alterSql: "ALTER TABLE vault_uploads ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_uploads',
    column: 'storage_backend',
    alterSql: "ALTER TABLE vault_uploads ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'r2'",
  },
  {
    table: 'vault_uploads',
    column: 'gdrive_session_url',
    alterSql: "ALTER TABLE vault_uploads ADD COLUMN gdrive_session_url TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_uploads',
    column: 'gdrive_file_id',
    alterSql: "ALTER TABLE vault_uploads ADD COLUMN gdrive_file_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_uploads',
    column: 'gdrive_folder_id',
    alterSql: "ALTER TABLE vault_uploads ADD COLUMN gdrive_folder_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_uploads',
    column: 'uploaded_offset',
    alterSql: 'ALTER TABLE vault_uploads ADD COLUMN uploaded_offset INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'vault_shares',
    column: 'owner_user_id',
    alterSql: "ALTER TABLE vault_shares ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'vault_shares',
    column: 'notify_on_redeem',
    alterSql: 'ALTER TABLE vault_shares ADD COLUMN notify_on_redeem INTEGER NOT NULL DEFAULT 0',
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
let schemaInitPromise: Promise<void> | null = null;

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

  // Fresh schemas already have both constraints. Upgrade only legacy child tables.
  for (const table of ['gallery_selection_picks', 'vault_upload_chunks']) {
    const fk = await db.prepare(`PRAGMA foreign_key_list(${table})`).first();
    if (fk) continue;
    const definition = SCHEMA_STATEMENTS.find(sql => sql.startsWith('CREATE TABLE IF NOT EXISTS ' + table + ' '))!;
    const indexes = SCHEMA_STATEMENTS.filter(sql => sql.includes(' ON ' + table + '('));
    await db.batch([
      db.prepare(definition.replace('IF NOT EXISTS ' + table, table + '_v21')),
      db.prepare(`INSERT INTO ${table}_v21 SELECT * FROM ${table}`),
      db.prepare(`DROP TABLE ${table}`),
      db.prepare(`ALTER TABLE ${table}_v21 RENAME TO ${table}`),
      ...indexes.map(sql => db.prepare(sql)),
    ]);
  }

  // Safely upgrade legacy user_notifications CHECK constraint to allow vault_upload & vault_share_redeemed
  const notifMaster = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='user_notifications'")
    .first<{ sql?: string }>();
  if (
    notifMaster?.sql &&
    (!notifMaster.sql.includes("'vault_upload'") ||
      !notifMaster.sql.includes("'vault_share_redeemed'"))
  ) {
    const notifDef = SCHEMA_STATEMENTS.find((sql) =>
      sql.startsWith('CREATE TABLE IF NOT EXISTS user_notifications '),
    )!;
    const notifIndexes = SCHEMA_STATEMENTS.filter((sql) =>
      sql.includes(' ON user_notifications('),
    );
    await db.batch([
      db.prepare(notifDef.replace('IF NOT EXISTS user_notifications', 'user_notifications_v23')),
      db.prepare(
        `INSERT INTO user_notifications_v23 (id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id, title, body, read_at, muted, created_at)
         SELECT id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id, title, body, read_at, muted, created_at FROM user_notifications`,
      ),
      db.prepare('DROP TABLE user_notifications'),
      db.prepare('ALTER TABLE user_notifications_v23 RENAME TO user_notifications'),
      ...notifIndexes.map((sql) => db.prepare(sql)),
    ]);
  }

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
    db.prepare(`INSERT OR IGNORE INTO publication_media (source, publication_id, media_id) SELECT DISTINCT 'exhibitions', doc.id, CASE WHEN item.type='object' THEN json_extract(item.value,'$.mediaId') END FROM exhibitions AS doc, json_each(CASE WHEN json_valid(doc.items_json) THEN doc.items_json ELSE '[]' END) AS item WHERE typeof(item.key)='integer' AND CASE WHEN item.type='object' THEN json_type(item.value,'$.mediaId') END='text'`),
    db.prepare(`INSERT OR IGNORE INTO publication_media (source, publication_id, media_id) SELECT DISTINCT 'yearbooks', doc.id, item.value FROM yearbooks AS doc, json_each(CASE WHEN json_valid(doc.config_json) THEN doc.config_json ELSE '[]' END, '$.mediaIds') AS item WHERE typeof(item.key)='integer' AND item.type='text'`),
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
  if (schemaInitPromise) {
    return schemaInitPromise;
  }
  const initPromise = (async () => {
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
  })();
  schemaInitPromise = initPromise;
  try {
    await initPromise;
  } finally {
    if (schemaInitPromise === initPromise) {
      schemaInitPromise = null;
    }
  }
}

export function resetSchemaReadyForTests(): void {
  schemaReady = false;
  schemaInitPromise = null;
}
