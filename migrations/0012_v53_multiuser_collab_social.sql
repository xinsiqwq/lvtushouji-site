-- V5.3 Multi-User Ownership, Collaboration ACL, Social Graph, Notifications, Achievements, Quotas, Inbox & WebRTC P2P Signaling

-- Existing journeys and media retain owner_id = '' (strictly owned by site owner/admin, NEVER reassigned to new users)
ALTER TABLE journeys ADD COLUMN owner_id TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN owner_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_journeys_owner ON journeys(owner_id);
CREATE INDEX IF NOT EXISTS idx_media_owner ON media(owner_id);

CREATE TABLE IF NOT EXISTS resource_members (
  id TEXT PRIMARY KEY,
  resource_kind TEXT NOT NULL CHECK(resource_kind IN ('journey', 'selection_album')),
  resource_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('collaborator', 'viewer')),
  invited_by TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(resource_kind, resource_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_resource_members_resource
  ON resource_members(resource_kind, resource_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_resource_members_user
  ON resource_members(user_id, resource_kind, revoked_at);

CREATE TABLE IF NOT EXISTS user_relationships (
  user_a TEXT NOT NULL,
  user_b TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'declined', 'blocked')),
  blocked_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(user_a < user_b),
  PRIMARY KEY (user_a, user_b)
);

CREATE INDEX IF NOT EXISTS idx_user_relationships_user_a
  ON user_relationships(user_a, status);
CREATE INDEX IF NOT EXISTS idx_user_relationships_user_b
  ON user_relationships(user_b, status);

CREATE TABLE IF NOT EXISTS user_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('selection_submitted', 'journey_invite', 'friend_request', 'inbox_submission', 'planet_note', 'game_invite', 'achievement')),
  dedupe_key TEXT NOT NULL,
  actor_user_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  target_kind TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read_at TEXT,
  muted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created
  ON user_notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread
  ON user_notifications(user_id, read_at, muted);

CREATE TABLE IF NOT EXISTS user_achievements (
  user_id TEXT NOT NULL,
  achievement_id TEXT NOT NULL,
  source_event_id TEXT NOT NULL DEFAULT '',
  unlocked_at TEXT NOT NULL,
  PRIMARY KEY (user_id, achievement_id)
);

CREATE INDEX IF NOT EXISTS idx_user_achievements_user
  ON user_achievements(user_id, unlocked_at DESC);

CREATE TABLE IF NOT EXISTS user_quota_overrides (
  user_id TEXT PRIMARY KEY,
  max_net_bytes INTEGER NOT NULL CHECK(max_net_bytes >= 0),
  max_monthly_upload_bytes INTEGER NOT NULL CHECK(max_monthly_upload_bytes >= 0),
  max_monthly_api INTEGER NOT NULL CHECK(max_monthly_api >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inbox_invites (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT '',
  target_user_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_salt TEXT NOT NULL DEFAULT '',
  token_lookup TEXT UNIQUE NOT NULL,
  max_files INTEGER NOT NULL DEFAULT 20 CHECK(max_files >= 1),
  max_bytes INTEGER NOT NULL DEFAULT 104857600 CHECK(max_bytes >= 1),
  used_files INTEGER NOT NULL DEFAULT 0 CHECK(used_files >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes >= 0),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_invites_token_lookup
  ON inbox_invites(token_lookup);
CREATE INDEX IF NOT EXISTS idx_inbox_invites_owner
  ON inbox_invites(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS inbox_submissions (
  id TEXT PRIMARY KEY,
  invite_id TEXT NOT NULL,
  submitter_user_id TEXT NOT NULL DEFAULT '',
  submitter_label TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  sha256 TEXT NOT NULL DEFAULT '',
  r2_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'accepted', 'rejected')),
  reviewed_at TEXT,
  reviewed_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inbox_submissions_invite
  ON inbox_submissions(invite_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbox_submissions_state
  ON inbox_submissions(state, created_at DESC);

CREATE TABLE IF NOT EXISTS p2p_signal_rooms (
  code TEXT PRIMARY KEY,
  creator_user_id TEXT NOT NULL DEFAULT '',
  creator_visitor_id TEXT NOT NULL DEFAULT '',
  peer_user_id TEXT NOT NULL DEFAULT '',
  peer_visitor_id TEXT NOT NULL DEFAULT '',
  offer_json TEXT,
  answer_json TEXT,
  candidates_a_json TEXT NOT NULL DEFAULT '[]',
  candidates_b_json TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_p2p_signal_rooms_expires
  ON p2p_signal_rooms(expires_at);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '12')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
