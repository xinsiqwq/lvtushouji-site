-- V7.2: High-precision IP geolocation 7-day cache (reduces CN egress misattribution)
CREATE TABLE IF NOT EXISTS ip_geo_cache (
  ip TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '17')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
