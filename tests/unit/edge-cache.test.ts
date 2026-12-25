import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import app from '../../src/server/index';
import type { AppBindings } from '../../src/server/types';
import { resetTestDatabase } from './test-db';

const secret = 'test-only-verified-mirror-local-74';
const headers = {
  'X-CloudFront-Origin-Verify': secret,
  'CloudFront-Viewer-Address': '192.0.2.18:51234',
  'X-Forwarded-Host': 'cn.lvtushouji.xyz',
};
const get = (path: string, extra: Record<string, string> = {}) =>
  app.fetch(new Request('https://lvtushouji.xyz' + path, { headers: { ...headers, ...extra } }),
    { ...env, CLOUDFRONT_ORIGIN_VERIFY: secret } as unknown as AppBindings);

describe('public mirror cache boundary', () => {
  beforeEach(async () => { await resetTestDatabase(env.DB); });
  it('opts in only public, cookie-free responses, preserving API timing', async () => {
    for (const path of ['/api/home', '/api/projects']) {
      const ok = await get(path);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('X-Lvt-Public')).toBe('1');
      expect(ok.headers.get('set-cookie')).toBeNull();
      expect(ok.headers.get('cache-control')).toContain('s-maxage=20');
      expect(ok.headers.get('server-timing')).toContain('total;dur=');
    }
    for (const res of [await get('/api/library'), await get('/api/home?share=test'),
      await get('/api/projects', { authorization: 'Bearer test' }),
      await get('/api/home', { cookie: 'travel_user_session=test' }),
      await get('/api/home', { 'X-CloudFront-Origin-Verify': 'bad' })]) {
      expect(res.headers.has('X-Lvt-Public')).toBe(false);
    }
  });
  it('disables new shared entries while a site block exists', async () => {
    await env.DB.prepare("INSERT INTO security_blocks(id,type,value,reason,created_at) VALUES ('local74','ip','192.0.2.21','test',?)").bind(new Date().toISOString()).run();
    expect((await get('/api/home')).headers.has('X-Lvt-Public')).toBe(false);
  });
});
