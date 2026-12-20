CREATE INDEX IF NOT EXISTS idx_ip_geo_updated ON ip_geo_cache(updated_at);
CREATE INDEX IF NOT EXISTS idx_gdrive_ticket_share_visitor ON gdrive_tickets(share_id, visitor_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_journeys_visibility ON journeys(json_extract(data, '$.visibility'));
CREATE INDEX IF NOT EXISTS idx_app_logs_visitor_at ON app_logs(visitor_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_source_at ON app_logs(source, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_at_id ON app_logs(at DESC, id DESC);
DROP INDEX IF EXISTS idx_vault_upload_chunks_upload;
DROP INDEX IF EXISTS vault_shares_lookup;
DROP INDEX IF EXISTS sandstorm_parkour_scores_user;
DROP INDEX IF EXISTS idx_gallery_selection_albums_token_lookup;
DROP INDEX IF EXISTS idx_inbox_invites_token_lookup;
DROP INDEX IF EXISTS idx_user_planets_slug;
DROP INDEX IF EXISTS idx_yearbooks_share_token_lookup;
DROP INDEX IF EXISTS idx_exhibitions_share_token_lookup;
DROP INDEX IF EXISTS idx_gdrive_shares_passcode_lookup;
DROP INDEX IF EXISTS idx_app_logs_at;
INSERT INTO admin_settings (key, data) VALUES ('__schema_version__', '19')
ON CONFLICT(key) DO UPDATE SET data = excluded.data;
