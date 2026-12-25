import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';

const origin = 'http://127.0.0.1:5173';

describe('Public homepage summary', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('reports seed counts before first project read and honours an intentionally empty catalogue', async () => {
    const summary = () => SELF.fetch(origin + '/api/home').then((r) => r.json());
    expect(await summary()).toMatchObject({ publishedProjects: 2, counts: { journeys: 0, stops: 0, photos: 0 } });
    await env.DB.prepare("INSERT INTO admin_settings(key,data) VALUES('projects_seeded','1')").run();
    expect(await summary()).toMatchObject({ publishedProjects: 0 });
  });

  it('counts only distinct public images and projects without exposing links, credentials or private metadata', async () => {
    const publicFrame = { id: 'f1', src: '/api/files/cover?variant=preview', place: 'a', caption: 'b' };
    const settings = {
      title: 'Site', tagline: 'Tag', christmasEnabled: true, secret: 'hidden',
      homeShowcase: [{ ...publicFrame, extra: 'hidden' }, { ...publicFrame, src: '/api/files/cover?share=hidden' }],
    };
    await env.DB.batch([
      env.DB.prepare("INSERT INTO admin_settings(key,data) VALUES('site',?)").bind(JSON.stringify(settings)),
      ...['published', 'draft'].map((status) => env.DB.prepare(
        'INSERT INTO projects(id,data,sort_order,updated_at) VALUES(?,?,0,?)',
      ).bind(status, JSON.stringify({ status, links: ['hidden'] }), new Date().toISOString())),
      ...['cover', 'photo', 'film', 'private'].map((id) => env.DB.prepare(
        'INSERT INTO media(id,data,original,thumbnail,preview,hash) VALUES(?,?,?,?,?,?)',
      ).bind(id, JSON.stringify({ id, kind: id === 'film' ? 'video' : 'image' }), id, id, id, id)),
      ...['public', 'private'].map((visibility) => env.DB.prepare(
        'INSERT INTO journeys(id,data) VALUES(?,?)',
      ).bind(visibility, JSON.stringify({
        id: visibility, visibility, shareToken: 'hiddenToken_123456',
        coverId: visibility === 'public' ? 'cover' : 'private',
        stops: [{ mediaIds: visibility === 'public' ? ['photo', 'cover', 'film'] : ['private'] }],
      }))),
    ]);
    const response = await SELF.fetch(origin + '/api/home?share=hiddenToken_123456');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      settings: { title: 'Site', tagline: 'Tag', christmasEnabled: true, homeShowcase: [publicFrame] },
      counts: { journeys: 1, stops: 1, photos: 2 },
      publishedProjects: 1,
    });
    const cold = await SELF.fetch(origin + '/api/library');
    const revalidated = await SELF.fetch(origin + '/api/library', { headers: { 'if-none-match': '"old"' } });
    expect(await cold.json()).toEqual(await revalidated.json());
  });
});
