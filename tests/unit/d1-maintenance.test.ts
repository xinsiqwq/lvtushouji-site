import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import app from '../../src/server/index';
import { resetTestDatabase } from './test-db';

it('scheduled maintenance deletes expired events and keeps recent events', async () => {
  await resetTestDatabase(env.DB);
  await env.DB.prepare("INSERT INTO security_events VALUES ('old',0,'v',200,'access','{}'),('new',?,'v',200,'access','{}')").bind(Date.now()).run();
  await app.scheduled({} as ScheduledController, env);
  expect((await env.DB.prepare('SELECT id FROM security_events').all()).results).toEqual([{id:'new'}]);
});
