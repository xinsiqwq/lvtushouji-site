-- V5.2 Field Shoot Planner, Sky Observation Logs & Curated Gallery Selection Albums

CREATE TABLE IF NOT EXISTS shoot_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  journey_id TEXT NOT NULL DEFAULT '',
  stop_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  place_name TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  tz_offset_min INTEGER NOT NULL DEFAULT 480,
  plan_date TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  terrain_mask_json TEXT NOT NULL DEFAULT '[]',
  actual_taken_at TEXT,
  deviation_note TEXT NOT NULL DEFAULT '',
  linked_media_ids_json TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'shared_card')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shoot_plans_user_updated
  ON shoot_plans(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_shoot_plans_journey
  ON shoot_plans(journey_id, stop_id);

CREATE TABLE IF NOT EXISTS sky_observation_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL DEFAULT '',
  sky_spot_id TEXT NOT NULL DEFAULT '',
  observed_at TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  yaw REAL NOT NULL DEFAULT 0,
  pitch REAL NOT NULL DEFAULT 0.35,
  fov REAL NOT NULL DEFAULT 60,
  target_name TEXT NOT NULL DEFAULT '',
  seeing_rating INTEGER NOT NULL DEFAULT 3 CHECK(seeing_rating >= 1 AND seeing_rating <= 5),
  note TEXT NOT NULL DEFAULT '',
  linked_media_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sky_observation_logs_user
  ON sky_observation_logs(user_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_sky_observation_logs_plan
  ON sky_observation_logs(plan_id);

CREATE TABLE IF NOT EXISTS gallery_selection_albums (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,
  token_salt TEXT NOT NULL DEFAULT '',
  token_lookup TEXT UNIQUE NOT NULL,
  media_ids_json TEXT NOT NULL DEFAULT '[]',
  max_picks INTEGER NOT NULL DEFAULT 30 CHECK(max_picks >= 0),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gallery_selection_albums_token_lookup
  ON gallery_selection_albums(token_lookup);
CREATE INDEX IF NOT EXISTS idx_gallery_selection_albums_owner
  ON gallery_selection_albums(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gallery_selection_albums_expires
  ON gallery_selection_albums(expires_at);

CREATE TABLE IF NOT EXISTS gallery_selection_picks (
  album_id TEXT NOT NULL,
  guest_session_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  guest_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pick' CHECK(status IN ('pick', 'maybe')),
  note TEXT NOT NULL DEFAULT '',
  submitted_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (album_id, guest_session_id, media_id)
);

CREATE INDEX IF NOT EXISTS idx_gallery_selection_picks_album
  ON gallery_selection_picks(album_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_gallery_selection_picks_media
  ON gallery_selection_picks(media_id);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '11')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
