import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  SandstormProfile,
  SandstormSyncResponse,
} from '../../src/shared/types';

const ORIGIN = 'http://127.0.0.1:5173';
const encoder = new TextEncoder();

function solvePowSync(nonce: string, difficulty: number): string {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? 0xff << (8 - remBits) : 0;

  for (let i = 0; i < 200_000; i += 1) {
    const candidate = i.toString(36);
    const hasher = createSha256Hasher();
    hasher.update(encoder.encode(`${nonce}:${candidate}`));
    const hex = hasher.digestHex();
    let ok = true;
    for (let b = 0; b < fullBytes; b += 1) {
      if (hex.slice(b * 2, b * 2 + 2) !== '00') {
        ok = false;
        break;
      }
    }
    if (ok && remBits > 0) {
      const byteVal = Number.parseInt(hex.slice(fullBytes * 2, fullBytes * 2 + 2), 16);
      if ((byteVal & mask) !== 0) ok = false;
    }
    if (ok) return candidate;
  }
  throw new Error('PoW solve failed within iteration bound');
}

function mergeCookieHeader(existing: string, setCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const part of existing.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  for (const raw of setCookies) {
    const nv = raw.split(';')[0]?.trim() || '';
    const eq = nv.indexOf('=');
    if (eq <= 0) continue;
    const name = nv.slice(0, eq);
    const val = nv.slice(eq + 1);
    if (raw.includes('Max-Age=0') || val === '') jar.delete(name);
    else jar.set(name, val);
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function registerPlayer(username: string, displayName: string) {
  await env.DB.prepare(
    `INSERT INTO security_settings (key, value) VALUES ('registration_policy', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(
      JSON.stringify({
        mode: 'open',
        dailyCap: 500,
        powBits: 10,
        maxPerIp24h: 100,
        maxPerSubnet24h: 200,
        maxPerVisitor24h: 100,
        minFormMs: 0,
      }),
    )
    .run();

  const chalRes = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`);
  expect(chalRes.status).toBe(200);
  const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = (await chalRes.json()) as AccountRegisterChallengeResponse;
  const powSolution = solvePowSync(chal.nonce, chal.difficulty);

  const regRes = await SELF.fetch(`${ORIGIN}/api/account/register`, {
    method: 'POST',
    headers: { origin: ORIGIN, cookie: chalCookies, 'content-type': 'application/json' },
    body: JSON.stringify({
      username,
      displayName,
      password: 'sandstorm-rw2-cosmetics-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const body = (await regRes.json()) as AccountRegisterResponse;
  return { cookies, csrfToken: body.csrfToken, user: body.user };
}

function authHeaders(auth: { cookies: string; csrfToken: string }) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    'content-type': 'application/json',
  };
}

describe('Sandstorm RW2 Cosmetics Delete Tombstones, Cross-Account Isolation & C06 Re-Entry (Workers)', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('#15: persists deleting the last sticker, last nameTag & loadout preset with tombstones so stale Device 2 sync NEVER resurrects them, while newer re-creation succeeds', async () => {
    const userA = await registerPlayer('rw2_user_a', '特勤甲');
    const userB = await registerPlayer('rw2_user_b', '特勤乙');

    const t1 = 1_760_000_001_000;
    const t2 = 1_760_000_002_000;
    const t3 = 1_760_000_003_000;

    // 1. Device 1 (User A) saves sticker, nameTag & CT/comp loadout at t1
    const put1 = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(userA),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {
            ak47: [{ slot: 0, stickerId: 'dragon_crest', x: -0.25, y: -0.05, scale: 1, rotDeg: 0, scrape: 1 }],
          },
          nameTags: { ak47: '烈焰龙魂' },
          gloves: { CT: { id: 'cyber_carbon', wear: 0.12 }, T: { id: 'crimson_weave', wear: 0.3 } },
          loadouts: {
            CT: {
              comp: {
                skins: { m4a4: 'reactive_plasma' },
                charms: { m4a4: 'charm_karambit' },
                gloves: { id: 'arctic_grip', wear: 0.15 },
                dogtagStyle: 'tactical_steel',
                mvpMusicKit: 'synth_overdrive',
              },
            },
          },
          _meta: {
            stickers: { ak47: t1 },
            nameTags: { ak47: t1 },
            gloves: { CT: t1, T: t1 },
            loadouts: { 'CT:comp': t1 },
          },
          _deleted: { stickers: {}, nameTags: {}, loadouts: {} },
        },
      }),
    });
    expect(put1.status).toBe(200);
    const put1Cos = ((await put1.json()) as { profile: SandstormProfile }).profile.settings.cosmeticsV9 as any;
    expect(put1Cos.stickers.ak47).toHaveLength(1);
    expect(put1Cos.nameTags.ak47).toBe('烈焰龙魂');
    expect(put1Cos.loadouts.CT.comp.skins.m4a4).toBe('reactive_plasma');

    // 2. Device 1 (User A) deletes LAST sticker, clears LAST nameTag, clears CT:comp preset at t2
    const put2 = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(userA),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {},
          nameTags: {},
          gloves: { CT: { id: 'cyber_carbon', wear: 0.12 }, T: { id: 'crimson_weave', wear: 0.3 } },
          loadouts: {},
          _meta: {
            stickers: {},
            nameTags: {},
            gloves: { CT: t1, T: t1 },
            loadouts: {},
          },
          _deleted: {
            stickers: { ak47: t2 },
            nameTags: { ak47: t2 },
            loadouts: { 'CT:comp': t2 },
          },
        },
      }),
    });
    expect(put2.status).toBe(200);
    const put2Cos = ((await put2.json()) as { profile: SandstormProfile }).profile.settings.cosmeticsV9 as any;
    expect(put2Cos.stickers).toEqual({});
    expect(put2Cos.nameTags).toEqual({});
    expect(put2Cos.loadouts.CT.comp.skins).toEqual({});
    expect(put2Cos._deleted.stickers.ak47).toBe(t2);
    expect(put2Cos._deleted.nameTags.ak47).toBe(t2);
    expect(put2Cos._deleted.loadouts['CT:comp']).toBe(t2);

    // 3. Device 2 (User A) logs in with STALE t1 cache and calls POST /api/sandstorm/sync -> MUST NOT resurrect deleted items!
    const staleSync = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {
            ak47: [{ slot: 0, stickerId: 'dragon_crest', x: -0.25, y: -0.05, scale: 1, rotDeg: 0, scrape: 1 }],
          },
          nameTags: { ak47: '烈焰龙魂' },
          loadouts: {
            CT: {
              comp: {
                skins: { m4a4: 'reactive_plasma' },
                charms: { m4a4: 'charm_karambit' },
                gloves: { id: 'arctic_grip', wear: 0.15 },
              },
            },
          },
          _meta: {
            stickers: { ak47: t1 },
            nameTags: { ak47: t1 },
            gloves: { CT: t1, T: t1 },
            loadouts: { 'CT:comp': t1 },
          },
          _deleted: { stickers: {}, nameTags: {}, loadouts: {} },
        },
      }),
    });
    expect(staleSync.status).toBe(200);
    const staleSyncCos = ((await staleSync.json()) as SandstormSyncResponse).profile.settings.cosmeticsV9 as any;
    expect(staleSyncCos.stickers).toEqual({});
    expect(staleSyncCos.nameTags).toEqual({});
    expect(staleSyncCos.loadouts.CT.comp.skins).toEqual({});
    expect(staleSyncCos._deleted.stickers.ak47).toBe(t2);

    // 4. Fresh GET confirms zero resurrection in D1
    const getAfter = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: userA.cookies },
    });
    expect(getAfter.status).toBe(200);
    const getCos = ((await getAfter.json()) as { profile: SandstormProfile }).profile.settings.cosmeticsV9 as any;
    expect(getCos.stickers).toEqual({});
    expect(getCos.nameTags).toEqual({});
    expect(getCos.loadouts.CT.comp.skins).toEqual({});

    // 5. Re-creating ak47 sticker & nameTag at newer t3 > t2 succeeds and clears tombstones
    const recreatePut = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(userA),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {
            ak47: [{ slot: 0, stickerId: 'cyber_lotus', x: -0.2, y: -0.05, scale: 1, rotDeg: 0, scrape: 0 }],
          },
          nameTags: { ak47: '重生莲华' },
          _meta: {
            stickers: { ak47: t3 },
            nameTags: { ak47: t3 },
            gloves: { CT: t1, T: t1 },
            loadouts: {},
          },
          _deleted: { stickers: {}, nameTags: {}, loadouts: { 'CT:comp': t2 } },
        },
      }),
    });
    expect(recreatePut.status).toBe(200);
    const recCos = ((await recreatePut.json()) as { profile: SandstormProfile }).profile.settings.cosmeticsV9 as any;
    expect(recCos.stickers.ak47[0].stickerId).toBe('cyber_lotus');
    expect(recCos.nameTags.ak47).toBe('重生莲华');
    expect(recCos._deleted.stickers.ak47).toBeUndefined();
    expect(recCos._deleted.nameTags.ak47).toBeUndefined();

    // 6. User B stays 100% isolated from User A
    const userBGet = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: userB.cookies },
    });
    expect(userBGet.status).toBe(200);
    const userBProf = ((await userBGet.json()) as { profile: SandstormProfile }).profile;
    expect(userBProf.settings.cosmeticsV9).toBeUndefined();
  });

  it('#15/#16: authoritative PUT with empty stickers/nameTags generates server tombstones AND cross-device re-entry preserves CT/T/Mode loadouts with locked fallback', async () => {
    const player = await registerPlayer('rw2_c06_reentry', '预设重进员');

    // 1. Save CT/comp & T/comp loadouts + stickers/nameTags (including locked skin/charm)
    const put1 = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(player),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {
            m4a4: [{ slot: 0, stickerId: 'neon_bolt', x: -0.2, y: -0.05, scale: 1, rotDeg: 0, scrape: 0 }],
          },
          nameTags: { m4a4: '霓虹卫士' },
          loadouts: {
            CT: {
              comp: {
                skins: { m4a4: 'reactive_plasma', usp: 'royal_aurora' },
                charms: { m4a4: 'charm_karambit', usp: 'charm_crown' },
                gloves: { id: 'cyber_carbon', wear: 0.1 },
                dogtagStyle: 'tactical_steel',
                mvpMusicKit: 'synth_overdrive',
              },
            },
            T: {
              comp: {
                skins: { ak47: 'reactive_ember' },
                charms: { ak47: 'charm_dice' },
                gloves: { id: 'crimson_weave', wear: 0.25 },
                dogtagStyle: 'tactical_steel',
                mvpMusicKit: 'default_sandstorm',
              },
            },
          },
        },
      }),
    });
    expect(put1.status).toBe(200);

    // 2. Authoritative PUT clearing stickers & nameTags to {} (even without client _deleted) generates server tombstones
    const putClear = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(player),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {},
          nameTags: {},
        },
      }),
    });
    expect(putClear.status).toBe(200);
    const clearedCos = ((await putClear.json()) as { profile: SandstormProfile }).profile.settings.cosmeticsV9 as any;
    expect(clearedCos.stickers).toEqual({});
    expect(clearedCos.nameTags).toEqual({});
    expect(clearedCos._deleted.stickers.m4a4).toBeGreaterThan(0);
    expect(clearedCos._deleted.nameTags.m4a4).toBeGreaterThan(0);

    // 3. Stale sync from another device with legacy payload (no timestamps) cannot resurrect m4a4 sticker/nameTag
    const syncStale = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: authHeaders(player),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {
            m4a4: [{ slot: 0, stickerId: 'neon_bolt', x: -0.2, y: -0.05, scale: 1, rotDeg: 0, scrape: 0 }],
          },
          nameTags: { m4a4: '霓虹卫士' },
        },
      }),
    });
    expect(syncStale.status).toBe(200);
    const reentered = ((await syncStale.json()) as SandstormSyncResponse).profile.settings.cosmeticsV9 as any;
    expect(reentered.stickers).toEqual({});
    expect(reentered.nameTags).toEqual({});

    // 4. CT/comp & T/comp loadouts survive intact with locked items safely fallen back
    expect(reentered.loadouts.CT.comp.skins.m4a4).toBe('reactive_plasma');
    expect(reentered.loadouts.CT.comp.skins.usp).toBe('default');
    expect(reentered.loadouts.CT.comp.charms.m4a4).toBe('charm_karambit');
    expect(reentered.loadouts.CT.comp.charms.usp).toBe('none');
    expect(reentered.loadouts.CT.comp.gloves.id).toBe('cyber_carbon');
    expect(reentered.loadouts.T.comp.skins.ak47).toBe('reactive_ember');
    expect(reentered.loadouts.T.comp.charms.ak47).toBe('charm_dice');
    expect(reentered.loadouts.T.comp.gloves.id).toBe('crimson_weave');
  });
});
