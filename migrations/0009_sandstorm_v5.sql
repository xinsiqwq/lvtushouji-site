-- SANDSTORM v5.0: unlocked cosmetics/honors, personal parkour best, and cloud parkour leaderboard

ALTER TABLE sandstorm_profiles ADD COLUMN unlocked_items_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE sandstorm_profiles ADD COLUMN parkour_best_ms INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS sandstorm_parkour_scores (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  map_id TEXT NOT NULL DEFAULT 'orbital',
  track TEXT NOT NULL DEFAULT 'hardcore' CHECK(track IN ('hardcore', 'autobhop')),
  time_ms INTEGER NOT NULL CHECK(time_ms > 0),
  checkpoints_used INTEGER NOT NULL DEFAULT 0,
  peak_speed REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sandstorm_parkour_scores_board
  ON sandstorm_parkour_scores(map_id, track, time_ms ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS sandstorm_parkour_scores_user
  ON sandstorm_parkour_scores(user_id, map_id, track);
