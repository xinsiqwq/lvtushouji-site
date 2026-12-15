-- V7.3 Site-wide structured diagnostic logging (client + server)
CREATE TABLE IF NOT EXISTS app_logs (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('debug', 'info', 'warn', 'error')),
  source TEXT NOT NULL CHECK(source IN ('client', 'server')),
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  status INTEGER,
  duration_ms INTEGER,
  request_id TEXT NOT NULL DEFAULT '',
  visitor_id TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  colo TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  device_json TEXT NOT NULL DEFAULT '{}',
  meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_app_logs_at ON app_logs(at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_level_at ON app_logs(level, at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_category_at ON app_logs(category, at DESC);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '18')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
