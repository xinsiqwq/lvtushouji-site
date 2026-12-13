-- V6.5 SANDSTORM Weekly Parkour Anti-Cheat, Rewards, Friend Room Presets & Ranked Isolation

CREATE TABLE IF NOT EXISTS sandstorm_weekly_events (
  week_id TEXT PRIMARY KEY,
  map_id TEXT NOT NULL DEFAULT 'orbital' CHECK(map_id IN ('orbital', 'iwanna')),
  map_version TEXT NOT NULL DEFAULT 'v1',
  track TEXT NOT NULL DEFAULT 'hardcore' CHECK(track IN ('hardcore', 'autobhop')),
  rule_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  rules_json TEXT NOT NULL DEFAULT '{}',
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_events_window
  ON sandstorm_weekly_events(starts_at, ends_at);

CREATE TABLE IF NOT EXISTS sandstorm_weekly_runs (
  id TEXT PRIMARY KEY,
  week_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  map_id TEXT NOT NULL CHECK(map_id IN ('orbital', 'iwanna')),
  map_version TEXT NOT NULL DEFAULT 'v1',
  track TEXT NOT NULL CHECK(track IN ('hardcore', 'autobhop')),
  rule_hash TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  started_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  consumed_at_ms INTEGER,
  reported_time_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'rejected', 'expired')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_runs_user
  ON sandstorm_weekly_runs(user_id, week_id, started_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_runs_expires
  ON sandstorm_weekly_runs(expires_at_ms);

CREATE TABLE IF NOT EXISTS sandstorm_weekly_scores (
  id TEXT PRIMARY KEY,
  week_id TEXT NOT NULL,
  map_id TEXT NOT NULL CHECK(map_id IN ('orbital', 'iwanna')),
  map_version TEXT NOT NULL DEFAULT 'v1',
  rule_hash TEXT NOT NULL,
  track TEXT NOT NULL CHECK(track IN ('hardcore', 'autobhop')),
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  time_ms INTEGER NOT NULL CHECK(time_ms > 0),
  splits_json TEXT NOT NULL DEFAULT '[]',
  checkpoints_used INTEGER NOT NULL DEFAULT 0,
  peak_speed REAL NOT NULL DEFAULT 0,
  run_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(week_id, map_version, rule_hash, track, user_id)
);

CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_scores_board
  ON sandstorm_weekly_scores(week_id, map_version, rule_hash, track, time_ms ASC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_scores_user
  ON sandstorm_weekly_scores(user_id, week_id);

CREATE TABLE IF NOT EXISTS sandstorm_weekly_rewards (
  user_id TEXT NOT NULL,
  week_id TEXT NOT NULL,
  reward_id TEXT NOT NULL,
  run_id TEXT NOT NULL DEFAULT '',
  granted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, week_id, reward_id)
);

CREATE INDEX IF NOT EXISTS idx_sandstorm_weekly_rewards_user
  ON sandstorm_weekly_rewards(user_id, granted_at DESC);

CREATE TABLE IF NOT EXISTS arena_room_presets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_arena_room_presets_user
  ON arena_room_presets(user_id, updated_at DESC);

ALTER TABLE arena_lobbies ADD COLUMN is_ranked_standard INTEGER NOT NULL DEFAULT 1;
ALTER TABLE arena_lobbies ADD COLUMN preset_id TEXT NOT NULL DEFAULT '';
ALTER TABLE arena_lobbies ADD COLUMN coop_mode INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_arena_lobbies_ranked
  ON arena_lobbies(is_ranked_standard, is_public, updated_at DESC);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '14')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
