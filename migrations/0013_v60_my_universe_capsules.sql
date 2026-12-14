-- V6.0 My Universe: Procedural Personal Planets, Exhibits, Guestbook & Time Capsules

CREATE TABLE IF NOT EXISTS user_planets (
  user_id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  seed INTEGER NOT NULL DEFAULT 1,
  theme_json TEXT NOT NULL DEFAULT '{}',
  layout_version INTEGER NOT NULL DEFAULT 1,
  bio TEXT NOT NULL DEFAULT '',
  bgm_preset TEXT NOT NULL DEFAULT 'silent',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')),
  anniversary_unlocked_year INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_planets_slug
  ON user_planets(slug);
CREATE INDEX IF NOT EXISTS idx_user_planets_visibility
  ON user_planets(visibility, updated_at DESC);

CREATE TABLE IF NOT EXISTS planet_exhibits (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('journey', 'media', 'sky_log', 'arcade_honor', 'achievement')),
  target_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  planet_lat REAL NOT NULL DEFAULT 0,
  planet_lon REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_planet_exhibits_user
  ON planet_exhibits(user_id, sort_order ASC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_planet_exhibits_target
  ON planet_exhibits(source_kind, target_id);

CREATE TABLE IF NOT EXISTS planet_guestbook (
  id TEXT PRIMARY KEY,
  planet_user_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note' CHECK(kind IN ('footprint', 'note', 'stardust')),
  content TEXT NOT NULL DEFAULT '',
  planet_lat REAL NOT NULL DEFAULT 0,
  planet_lon REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'visible' CHECK(status IN ('visible', 'hidden', 'deleted')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_planet_guestbook_planet
  ON planet_guestbook(planet_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_planet_guestbook_author
  ON planet_guestbook(author_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS time_capsules (
  id TEXT PRIMARY KEY,
  sender_user_id TEXT NOT NULL,
  recipient_user_id TEXT NOT NULL,
  planet_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body_text TEXT NOT NULL DEFAULT '',
  linked_refs_json TEXT NOT NULL DEFAULT '[]',
  unlock_at INTEGER NOT NULL,
  opened_at INTEGER,
  status TEXT NOT NULL DEFAULT 'sealed' CHECK(status IN ('sealed', 'opened', 'revoked')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_time_capsules_planet
  ON time_capsules(planet_user_id, status, unlock_at ASC);
CREATE INDEX IF NOT EXISTS idx_time_capsules_recipient
  ON time_capsules(recipient_user_id, status, unlock_at ASC);
CREATE INDEX IF NOT EXISTS idx_time_capsules_sender
  ON time_capsules(sender_user_id, created_at DESC);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '13')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
