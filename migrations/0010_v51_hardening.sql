-- V5.1 Hardening: vault chunk receipts, case-insensitive unique share passcodes,
-- unique per-user parkour bests, hot sweep indexes, and Minesweeper legacy split parity.

-- 1. B06 / B07: Per-chunk upload receipts (eliminates received_chunks JSON lost updates & tracks exact byte sizes)
CREATE TABLE IF NOT EXISTS vault_upload_chunks (
  upload_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (upload_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_vault_upload_chunks_upload
  ON vault_upload_chunks(upload_id);

-- 2. B01: Disambiguate any historical duplicate passcode_lookup rows (keep newest active row, preserve tombstones)
--    before enforcing global uniqueness so old links never drift to a different file.
UPDATE vault_shares
SET passcode_lookup = passcode_lookup || ':dup:' || id
WHERE EXISTS (
  SELECT 1
  FROM vault_shares AS winner
  WHERE winner.passcode_lookup = vault_shares.passcode_lookup
    AND (
      (winner.revoked_at IS NULL AND vault_shares.revoked_at IS NOT NULL)
      OR (
        (winner.revoked_at IS NULL) = (vault_shares.revoked_at IS NULL)
        AND (
          winner.created_at > vault_shares.created_at
          OR (winner.created_at = vault_shares.created_at AND winner.rowid > vault_shares.rowid)
        )
      )
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_shares_passcode_lookup_unique
  ON vault_shares(passcode_lookup);

-- 3. B08: Deduplicate sandstorm_parkour_scores per (user_id, map_id, track) keeping fastest time_ms
--    (tie-break oldest created_at, then lowest rowid) before creating UNIQUE index for atomic UPSERT.
DELETE FROM sandstorm_parkour_scores
WHERE EXISTS (
  SELECT 1
  FROM sandstorm_parkour_scores AS better
  WHERE better.user_id = sandstorm_parkour_scores.user_id
    AND better.map_id = sandstorm_parkour_scores.map_id
    AND better.track = sandstorm_parkour_scores.track
    AND (
      better.time_ms < sandstorm_parkour_scores.time_ms
      OR (
        better.time_ms = sandstorm_parkour_scores.time_ms
        AND (
          better.created_at < sandstorm_parkour_scores.created_at
          OR (better.created_at = sandstorm_parkour_scores.created_at AND better.rowid < sandstorm_parkour_scores.rowid)
        )
      )
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track
  ON sandstorm_parkour_scores(user_id, map_id, track);

-- 4. S12: Hot-table cleanup / sweep indexes
CREATE INDEX IF NOT EXISTS idx_security_limits_start
  ON security_limits(start);
CREATE INDEX IF NOT EXISTS idx_security_sessions_expires
  ON security_sessions(expires_at, last_seen);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
  ON user_sessions(expires_at, last_seen);
CREATE INDEX IF NOT EXISTS idx_security_visitors_last_seen
  ON security_visitors(last_seen);
CREATE INDEX IF NOT EXISTS idx_vault_uploads_state_updated
  ON vault_uploads(state, updated_at);

-- 5. B10: Ensure legacy Minesweeper split is applied idempotently
UPDATE arcade_scores
SET game_id = CASE
  WHEN json_extract(meta_json, '$.difficulty') = 'expert' THEN 'minesweeper-expert'
  WHEN json_extract(meta_json, '$.difficulty') = 'intermediate' THEN 'minesweeper-intermediate'
  ELSE 'minesweeper-beginner'
END
WHERE game_id = 'minesweeper';

-- 6. Sync runtime schema version marker
INSERT INTO admin_settings (key, data)
VALUES ('__schema_version__', '10')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
