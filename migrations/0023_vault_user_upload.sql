-- V7.4 File Vault Controlled User Uploads, Dual-Backend Storage (GDrive + R2) & Notifications
-- Note: Migration 0022 is reserved for parallel SANDSTORM branches.

CREATE TABLE IF NOT EXISTS vault_upload_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  desired_bytes INTEGER NOT NULL DEFAULT 0,
  desired_days INTEGER NOT NULL DEFAULT 30,
  preferred_backend TEXT NOT NULL DEFAULT 'auto' CHECK(preferred_backend IN ('auto','gdrive','r2')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
  admin_note TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_upload_requests_status ON vault_upload_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_upload_requests_user ON vault_upload_requests(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS vault_upload_grants (
  user_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
  preset_id TEXT NOT NULL DEFAULT 'standard_30d',
  storage_backend TEXT NOT NULL DEFAULT 'auto' CHECK(storage_backend IN ('auto','gdrive','r2')),
  max_file_bytes INTEGER NOT NULL CHECK(max_file_bytes >= 0),
  max_total_bytes INTEGER NOT NULL CHECK(max_total_bytes >= 0),
  max_files INTEGER NOT NULL CHECK(max_files >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes >= 0),
  used_files INTEGER NOT NULL DEFAULT 0 CHECK(used_files >= 0),
  expires_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  granted_by TEXT NOT NULL DEFAULT '',
  granted_at TEXT NOT NULL,
  revoked_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_upload_grants_status ON vault_upload_grants(status, updated_at DESC);

ALTER TABLE vault_files ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_files ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'r2';
ALTER TABLE vault_files ADD COLUMN gdrive_file_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_files ADD COLUMN gdrive_folder_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_vault_files_owner ON vault_files(owner_user_id, created_at DESC);

ALTER TABLE vault_uploads ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_uploads ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'r2';
ALTER TABLE vault_uploads ADD COLUMN gdrive_session_url TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_uploads ADD COLUMN gdrive_file_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_uploads ADD COLUMN gdrive_folder_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_uploads ADD COLUMN uploaded_offset INTEGER NOT NULL DEFAULT 0;

ALTER TABLE vault_shares ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vault_shares ADD COLUMN notify_on_redeem INTEGER NOT NULL DEFAULT 0;

CREATE TABLE user_notifications_v23 (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('selection_submitted', 'journey_invite', 'friend_request', 'inbox_submission', 'planet_note', 'game_invite', 'achievement', 'vault_upload', 'vault_share_redeemed')), dedupe_key TEXT NOT NULL, actor_user_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '', target_kind TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', read_at TEXT, muted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(user_id, dedupe_key));
INSERT INTO user_notifications_v23 (id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id, title, body, read_at, muted, created_at) SELECT id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id, title, body, read_at, muted, created_at FROM user_notifications;
DROP TABLE user_notifications;
ALTER TABLE user_notifications_v23 RENAME TO user_notifications;
CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created ON user_notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread ON user_notifications(user_id, read_at, muted);

INSERT INTO admin_settings (key, data) VALUES ('__schema_version__', '23') ON CONFLICT(key) DO UPDATE SET data = excluded.data;
