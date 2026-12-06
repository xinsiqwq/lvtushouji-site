-- User accounts, passkeys, anti-abuse challenges, registration invites,
-- Sandstorm cloud profiles & ranks, Arcade user bests, bookmarks, sky spots, preferences, and journey comments

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_lower TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  avatar_preset TEXT NOT NULL DEFAULT 'orbit',
  bio TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'banned')),
  ban_reason TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  recovery_codes_json TEXT NOT NULL DEFAULT '[]',
  registered_ip TEXT NOT NULL DEFAULT '',
  registered_visitor_id TEXT NOT NULL DEFAULT '',
  invite_code_used TEXT NOT NULL DEFAULT '',
  last_login_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS users_created_at ON users(created_at DESC);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  visitor_id TEXT NOT NULL,
  auth_method TEXT NOT NULL DEFAULT 'password',
  address TEXT NOT NULL,
  device TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS user_sessions_user ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS user_passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  credential_type TEXT NOT NULL DEFAULT 'public-key',
  device_type TEXT NOT NULL DEFAULT 'singleDevice',
  backed_up INTEGER NOT NULL DEFAULT 0,
  aaguid TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '通行密钥',
  transports_json TEXT NOT NULL DEFAULT '[]',
  counter INTEGER NOT NULL DEFAULT 0,
  registered_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX IF NOT EXISTS user_passkeys_user ON user_passkeys(user_id);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  challenge TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  visitor_id TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX IF NOT EXISTS auth_challenges_expires ON auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS registration_invites (
  code TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sandstorm_profiles (
  user_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL DEFAULT '{}',
  career_total_json TEXT NOT NULL DEFAULT '{}',
  career_online_json TEXT NOT NULL DEFAULT '{}',
  online_matches INTEGER NOT NULL DEFAULT 0,
  online_wins INTEGER NOT NULL DEFAULT 0,
  online_kills INTEGER NOT NULL DEFAULT 0,
  online_deaths INTEGER NOT NULL DEFAULT 0,
  online_headshots INTEGER NOT NULL DEFAULT 0,
  online_mvps INTEGER NOT NULL DEFAULT 0,
  online_rating INTEGER NOT NULL DEFAULT 1000,
  total_matches INTEGER NOT NULL DEFAULT 0,
  total_wins INTEGER NOT NULL DEFAULT 0,
  total_kills INTEGER NOT NULL DEFAULT 0,
  total_deaths INTEGER NOT NULL DEFAULT 0,
  total_headshots INTEGER NOT NULL DEFAULT 0,
  total_mvps INTEGER NOT NULL DEFAULT 0,
  total_xp INTEGER NOT NULL DEFAULT 0,
  medals_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sandstorm_profiles_online ON sandstorm_profiles(online_rating DESC, online_kills DESC);
CREATE INDEX IF NOT EXISTS sandstorm_profiles_total ON sandstorm_profiles(total_xp DESC, total_kills DESC);

CREATE TABLE IF NOT EXISTS arena_match_participants (
  match_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  won INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  headshots INTEGER NOT NULL DEFAULT 0,
  is_mvp INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (match_id, user_id)
);

CREATE INDEX IF NOT EXISTS arena_match_participants_user ON arena_match_participants(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS arcade_user_bests (
  user_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  best_score INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, game_id)
);

CREATE TABLE IF NOT EXISTS user_bookmarks (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('journey', 'media')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind, target_id)
);

CREATE INDEX IF NOT EXISTS user_bookmarks_user ON user_bookmarks(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_sky_spots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  yaw REAL NOT NULL DEFAULT 0,
  pitch REAL NOT NULL DEFAULT 0.35,
  fov REAL NOT NULL DEFAULT 60,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS user_sky_spots_user ON user_sky_spots(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY,
  prefs_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journey_comments (
  id TEXT PRIMARY KEY,
  journey_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible' CHECK(status IN ('visible', 'hidden')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS journey_comments_journey ON journey_comments(journey_id, status, created_at DESC);

ALTER TABLE arcade_scores ADD COLUMN user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE arena_matches ADD COLUMN user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE clipboard_drops ADD COLUMN user_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS arena_matches_user ON arena_matches(user_id);
CREATE INDEX IF NOT EXISTS clipboard_drops_user ON clipboard_drops(user_id);
