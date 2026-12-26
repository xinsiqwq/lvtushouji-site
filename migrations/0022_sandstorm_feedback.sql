-- Post-V8 E07: SANDSTORM Player Issue Feedback & Live State Snapshot Reports

CREATE TABLE IF NOT EXISTS sandstorm_feedback_reports (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  user_id TEXT,
  player_name TEXT,
  category TEXT NOT NULL CHECK(category IN ('render_flicker', 'net_sync', 'gameplay_bug', 'controls_stuck', 'audio_ui', 'performance', 'other')),
  severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
  summary TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  repro_steps TEXT NOT NULL DEFAULT '',
  mode TEXT,
  map TEXT,
  is_online INTEGER NOT NULL DEFAULT 0 CHECK(is_online IN (0, 1)),
  room_code TEXT,
  client_version TEXT,
  fps REAL,
  rtt_ms REAL,
  error_count INTEGER NOT NULL DEFAULT 0,
  state_json TEXT NOT NULL,
  screenshot_data_url TEXT,
  client_ip_hash TEXT NOT NULL,
  user_agent TEXT,
  reporter_token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'triaged', 'resolved', 'closed')),
  admin_note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sandstorm_feedback_created
  ON sandstorm_feedback_reports(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sandstorm_feedback_status_category
  ON sandstorm_feedback_reports(status, category);

CREATE INDEX IF NOT EXISTS idx_sandstorm_feedback_map_mode
  ON sandstorm_feedback_reports(map, mode);
