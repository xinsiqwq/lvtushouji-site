-- V7.0 Shared Trips, AA Ledger, Optimistic Conflict Resolution, Revisit Links, Yearbooks & 3D Exhibitions

ALTER TABLE journeys ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS journey_expenses (
  id TEXT PRIMARY KEY,
  journey_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  payer_user_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other' CHECK(category IN ('transport', 'lodging', 'food', 'ticket', 'gear', 'other')),
  title TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  split_mode TEXT NOT NULL DEFAULT 'equal' CHECK(split_mode IN ('equal', 'custom', 'personal')),
  splits_json TEXT NOT NULL DEFAULT '{}',
  is_private INTEGER NOT NULL DEFAULT 0 CHECK(is_private IN (0, 1)),
  spent_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_journey_expenses_journey
  ON journey_expenses(journey_id, spent_at DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journey_expenses_creator
  ON journey_expenses(created_by, is_private);

CREATE TABLE IF NOT EXISTS journey_edit_conflicts (
  id TEXT PRIMARY KEY,
  journey_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK(entity_kind IN ('stop', 'expense')),
  entity_id TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  local_user_id TEXT NOT NULL,
  local_payload_json TEXT NOT NULL DEFAULT '{}',
  remote_payload_json TEXT NOT NULL DEFAULT '{}',
  resolved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_journey_edit_conflicts_journey
  ON journey_edit_conflicts(journey_id, resolved_at, created_at DESC);

CREATE TABLE IF NOT EXISTS media_revisit_links (
  id TEXT PRIMARY KEY,
  stop_id TEXT NOT NULL,
  journey_id TEXT NOT NULL,
  media_a_id TEXT NOT NULL,
  media_b_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_revisit_links_journey
  ON media_revisit_links(journey_id, stop_id);
CREATE INDEX IF NOT EXISTS idx_media_revisit_links_media
  ON media_revisit_links(media_a_id, media_b_id);

CREATE TABLE IF NOT EXISTS yearbooks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  year_start TEXT NOT NULL,
  year_end TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  soundtrack_preset TEXT NOT NULL DEFAULT 'silent',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')),
  share_token_hash TEXT,
  share_token_lookup TEXT UNIQUE,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_yearbooks_share_token_lookup
  ON yearbooks(share_token_lookup);
CREATE INDEX IF NOT EXISTS idx_yearbooks_user
  ON yearbooks(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS exhibitions (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  theme_preset TEXT NOT NULL DEFAULT 'darkroom' CHECK(theme_preset IN ('darkroom', 'gallery-warm', 'cosmos')),
  items_json TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'friends', 'public')),
  share_token_hash TEXT,
  share_token_lookup TEXT UNIQUE,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_exhibitions_share_token_lookup
  ON exhibitions(share_token_lookup);
CREATE INDEX IF NOT EXISTS idx_exhibitions_owner
  ON exhibitions(owner_user_id, updated_at DESC);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '15')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
