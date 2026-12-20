import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { journeyDependents, mediaDependents } from '../../src/server/db/permanent-delete';
import { resetTestDatabase } from './test-db';

it('clears permanent references while retaining the author’s shooting plan and unrelated bookmarks', async () => {
  const db = env.DB;
  await resetTestDatabase(db);
  await db.batch([
    db.prepare("INSERT INTO user_bookmarks VALUES ('u','journey','j','now'),('u','media','m','now'),('u','media','other','now')"),
    db.prepare("INSERT INTO journey_comments VALUES ('c','j','u','comment','visible','now')"),
    db.prepare("INSERT INTO shoot_plans(id,user_id,journey_id,stop_id,title,lat,lng,plan_date,created_at,updated_at) VALUES ('p','u','j','s','plan',1,2,'2026-12-20','now','now')"),
    db.prepare("INSERT INTO gallery_selection_albums(id,title,token_hash,token_lookup,expires_at,created_at,updated_at) VALUES ('a','album','hash','lookup','later','now','now')"),
    db.prepare("INSERT INTO gallery_selection_picks(album_id,guest_session_id,media_id,updated_at) VALUES ('a','g','m','now')"),
  ]);
  await expect(db.prepare("INSERT INTO gallery_selection_picks(album_id,guest_session_id,media_id,updated_at) VALUES ('absent','g','m','now')").run()).rejects.toThrow(/FOREIGN KEY/i);
  await db.batch([...journeyDependents(db, 'j'), ...mediaDependents(db, 'm')]);
  expect(await db.prepare("SELECT journey_id,stop_id FROM shoot_plans WHERE id='p'").first()).toEqual({ journey_id: '', stop_id: '' });
  expect((await db.prepare('SELECT target_id FROM user_bookmarks').all()).results).toEqual([{ target_id: 'other' }]);
  expect(await db.prepare('SELECT 1 FROM journey_comments').first()).toBeNull();
  expect(await db.prepare('SELECT 1 FROM gallery_selection_picks').first()).toBeNull();
});
