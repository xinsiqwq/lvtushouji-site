WITH valid_journeys AS (
  SELECT id FROM journeys UNION SELECT record_id FROM admin_trash WHERE kind='journey'
), valid_media AS (
  SELECT id FROM media UNION SELECT record_id FROM admin_trash WHERE kind='media'
)
SELECT
  (SELECT COUNT(*) FROM journey_comments WHERE journey_id NOT IN (SELECT id FROM valid_journeys)) AS journey_comments_journey_id_valid_journeys,
  (SELECT COUNT(*) FROM journey_expenses WHERE journey_id NOT IN (SELECT id FROM valid_journeys)) AS journey_expenses_journey_id_valid_journeys,
  (SELECT COUNT(*) FROM journey_edit_conflicts WHERE journey_id NOT IN (SELECT id FROM valid_journeys)) AS journey_edit_conflicts_journey_id_valid_journeys,
  (SELECT COUNT(*) FROM media_revisit_links WHERE journey_id NOT IN (SELECT id FROM valid_journeys)) AS media_revisit_links_journey_id_valid_journeys,
  (SELECT COUNT(*) FROM resource_members WHERE resource_kind='journey' AND resource_id NOT IN (SELECT id FROM valid_journeys)) AS resource_members_resource_id_valid_journeys,
  (SELECT COUNT(*) FROM shoot_plans WHERE journey_id<>'' AND journey_id NOT IN (SELECT id FROM valid_journeys)) AS shoot_plans_journey_id_valid_journeys,
  (SELECT COUNT(*) FROM user_bookmarks WHERE kind='journey' AND target_id NOT IN (SELECT id FROM valid_journeys)) AS user_bookmarks_target_id_valid_journeys,
  (SELECT COUNT(*) FROM user_bookmarks WHERE kind='media' AND target_id NOT IN (SELECT id FROM valid_media)) AS user_bookmarks_target_id_valid_media,
  (SELECT COUNT(*) FROM gallery_selection_picks WHERE media_id NOT IN (SELECT id FROM valid_media)) AS gallery_selection_picks_media_id_valid_media,
  (SELECT COUNT(*) FROM media_revisit_links WHERE media_a_id NOT IN (SELECT id FROM valid_media)) AS media_revisit_links_media_a_id_valid_media,
  (SELECT COUNT(*) FROM media_revisit_links WHERE media_b_id NOT IN (SELECT id FROM valid_media)) AS media_revisit_links_media_b_id_valid_media,
  (SELECT COUNT(*) FROM gallery_selection_picks WHERE album_id NOT IN (SELECT id FROM gallery_selection_albums)) AS gallery_selection_picks_album_id_gallery_selection_albums,
  (SELECT COUNT(*) FROM vault_upload_chunks WHERE upload_id NOT IN (SELECT id FROM vault_uploads)) AS vault_upload_chunks_upload_id_vault_uploads;
