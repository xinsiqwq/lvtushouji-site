-- M1/M3 performance, privacy, vault Range optimization, and Minesweeper difficulty split

CREATE TABLE IF NOT EXISTS journey_media (
  media_id TEXT NOT NULL,
  journey_id TEXT NOT NULL,
  PRIMARY KEY (media_id, journey_id)
);

CREATE INDEX IF NOT EXISTS journey_media_journey ON journey_media(journey_id);

-- Backfill journey_media from existing journeys JSON
INSERT OR IGNORE INTO journey_media (media_id, journey_id)
SELECT json_extract(j.data, '$.coverId'), j.id
FROM journeys j
WHERE json_extract(j.data, '$.coverId') IS NOT NULL
  AND json_extract(j.data, '$.coverId') != '';

INSERT OR IGNORE INTO journey_media (media_id, journey_id)
SELECT m.value, j.id
FROM journeys j,
     json_each(j.data, '$.stops') s,
     json_each(s.value, '$.mediaIds') m
WHERE m.value IS NOT NULL AND m.value != '';

-- Persist per-chunk byte sizes on vault_files to eliminate N x R2 HEAD calls on Range downloads
ALTER TABLE vault_files ADD COLUMN part_sizes_json TEXT NOT NULL DEFAULT '[]';

-- Bind idempotent vault tickets to the visitor who redeemed them
ALTER TABLE vault_tickets ADD COLUMN visitor_id TEXT NOT NULL DEFAULT '';

-- Migrate legacy Minesweeper scores into difficulty-specific leaderboards
UPDATE arcade_scores
SET game_id = CASE
  WHEN json_extract(meta_json, '$.difficulty') = 'expert' THEN 'minesweeper-expert'
  WHEN json_extract(meta_json, '$.difficulty') = 'intermediate' THEN 'minesweeper-intermediate'
  ELSE 'minesweeper-beginner'
END
WHERE game_id = 'minesweeper';
