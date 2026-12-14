-- V7.1 Google Drive Controlled Share Proxy (Least-Privilege Service Account)
-- Stores admin-approved Google Drive file/folder shares (scoped to GDRIVE_ROOT_FOLDER_ID)
-- and short-lived download/browse tickets without storing plaintext passcodes.

CREATE TABLE IF NOT EXISTS gdrive_shares (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('file', 'folder')),
  drive_file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK(size_bytes >= 0),
  passcode_hash TEXT NOT NULL,
  passcode_salt TEXT NOT NULL,
  passcode_lookup TEXT UNIQUE NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  max_downloads INTEGER NOT NULL DEFAULT 20 CHECK(max_downloads >= 1),
  downloads INTEGER NOT NULL DEFAULT 0 CHECK(downloads >= 0),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gdrive_shares_passcode_lookup ON gdrive_shares(passcode_lookup);
CREATE INDEX IF NOT EXISTS idx_gdrive_shares_active ON gdrive_shares(revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS gdrive_tickets (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  drive_file_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('file', 'folder')),
  expires_at TEXT NOT NULL,
  visitor_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gdrive_tickets_share ON gdrive_tickets(share_id);
CREATE INDEX IF NOT EXISTS idx_gdrive_tickets_expires ON gdrive_tickets(expires_at);

INSERT INTO admin_settings (key, data) VALUES ('__schema_version__', '16')
  ON CONFLICT(key) DO UPDATE SET data = excluded.data;
