// Use only in the same D1 batch as a permanent deletion. Soft deletes must stay restorable.
export function journeyDependents(db: D1Database, id: string) {
  return [
    db.prepare('DELETE FROM journey_comments WHERE journey_id=?').bind(id),
    db.prepare("DELETE FROM user_bookmarks WHERE kind='journey' AND target_id=?").bind(id),
    db.prepare('DELETE FROM journey_media WHERE journey_id=?').bind(id),
    db.prepare("DELETE FROM resource_members WHERE resource_kind='journey' AND resource_id=?").bind(id),
    // Personal plans belong to their authors and may outlive a shared journey.
    db.prepare("UPDATE shoot_plans SET journey_id='', stop_id='' WHERE journey_id=?").bind(id),
    db.prepare('DELETE FROM journey_expenses WHERE journey_id=?').bind(id),
    db.prepare('DELETE FROM journey_edit_conflicts WHERE journey_id=?').bind(id),
    db.prepare('DELETE FROM media_revisit_links WHERE journey_id=?').bind(id),
  ];
}

export function mediaDependents(db: D1Database, id: string) {
  return [
    db.prepare("DELETE FROM user_bookmarks WHERE kind='media' AND target_id=?").bind(id),
    db.prepare('DELETE FROM journey_media WHERE media_id=?').bind(id),
    db.prepare('DELETE FROM gallery_selection_picks WHERE media_id=?').bind(id),
    db.prepare('DELETE FROM media_revisit_links WHERE media_a_id=? OR media_b_id=?').bind(id, id),
  ];
}
