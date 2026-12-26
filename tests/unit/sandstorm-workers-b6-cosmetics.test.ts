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
      password: 'sandstorm-cosmetics-2026',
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

describe('Sandstorm Batch 6 Cosmetics Cloud Sync, Migration & Safe Fallback (Workers)', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('C06: syncs per-CT/T/Mode cosmetic loadouts, stickers, Chinese name tags, gloves & reactive skins across devices via PUT/GET /api/sandstorm/profile & POST /api/sandstorm/sync', async () => {
    const player = await registerPlayer('ss_cos_sync', '工坊特勤');

    const putRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(player),
      body: JSON.stringify({
        settings: {
          skins: { ak47: 'reactive_ember', m4a4: 'asiimov' },
        },
        cosmeticsV9: {
          schemaVersion: 1,
          stickers: {
            ak47: [
              { slot: 0, stickerId: 'dragon_crest', x: 0.0, y: 0.56, scale: 1.2, rotDeg: 15, scrape: 2 },
            ],
          },
          nameTags: {
            ak47: '烈焰龙纹 AK',
            m4a4: '控制符\u0000过滤测试',
          },
          gloves: {
            CT: { id: 'cyber_carbon', wear: 0.12 },
            T: { id: 'crimson_weave', wear: 0.45 },
          },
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
            T: {
              tdm: {
                skins: { ak47: 'reactive_prism' },
                charms: { ak47: 'charm_dice' },
                gloves: { id: 'obsidian_leather', wear: 0.22 },
                dogtagStyle: 'tactical_steel',
                mvpMusicKit: 'default_sandstorm',
              },
            },
          },
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { profile: SandstormProfile };
    const cos = putJson.profile.settings.cosmeticsV9 as any;

    expect(putJson.profile.settings.skins).toEqual({ m4a4: 'asiimov', ak47: 'reactive_ember' });
    expect(cos.schemaVersion).toBe(1);
    expect(cos.stickers.ak47).toHaveLength(1);
    expect(cos.stickers.ak47[0].y).toBeLessThan(0.34); // optic safe zone enforced server-side too!
    expect(cos.nameTags.ak47).toBe('烈焰龙纹 AK');
    expect(cos.nameTags.m4a4).toBe('控制符过滤测试');
    expect(cos.gloves.CT).toEqual({ id: 'cyber_carbon', wear: 0.12 });
    expect(cos.gloves.T).toEqual({ id: 'crimson_weave', wear: 0.45 });
    expect(cos.loadouts.CT.comp.skins.m4a4).toBe('reactive_plasma');
    expect(cos.loadouts.CT.comp.gloves.id).toBe('arctic_grip');
    expect(cos.loadouts.T.tdm.skins.ak47).toBe('reactive_prism');
    expect(cos.loadouts.T.tdm.gloves.id).toBe('obsidian_leather');

    // Cross-device sync: second device logs in with stale/different local loadout -> cloud takes precedence while filling missing presets
    const syncRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: authHeaders(player),
      body: JSON.stringify({
        cosmeticsV9: {
          schemaVersion: 1,
          nameTags: { awp: '沙暴之眼' },
          loadouts: {
            CT: {
              comp: { skins: { m4a4: 'fade' }, gloves: { id: 'desert_nomad', wear: 0.3 } },
              fun: { skins: { p90: 'cyber' }, gloves: { id: 'desert_nomad', wear: 0.2 } },
            },
          },
        },
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as SandstormSyncResponse;
    const syncedCos = syncJson.profile.settings.cosmeticsV9 as any;
    expect(syncedCos.loadouts.CT.comp.skins.m4a4).toBe('reactive_plasma'); // cloud wins!
    expect(syncedCos.loadouts.CT.fun.skins.p90).toBe('cyber'); // missing mode filled in!
    expect(syncedCos.nameTags.ak47).toBe('烈焰龙纹 AK');
    expect(syncedCos.nameTags.awp).toBe('沙暴之眼');

    // Fresh GET confirms full persistence
    const getRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: player.cookies },
    });
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { profile: SandstormProfile };
    expect((getJson.profile.settings.cosmeticsV9 as any).loadouts.T.tdm.skins.ak47).toBe('reactive_prism');
  });

  it('C06/C01: migrates v0 legacy cosmetics payload and transparently falls back locked/removed skins, charms, gloves, dogtagStyle & mvpMusicKit', async () => {
    const player = await registerPlayer('ss_cos_fallback', '回退校验员');

    const putRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(player),
      body: JSON.stringify({
        cosmeticsV9: {
          // v0 legacy format (no schemaVersion)
          weaponStickers: {
            ak47: [
              { id: 'neon_bolt', posX: -0.2, posY: 0.0, rot: 45, wear: 0.5 },
              { id: 'removed_sticker_99', posX: 0.2, posY: 0.0 },
            ],
          },
          tags: {
            ak47: '老版迁移铭牌',
            deagle: '超长非法测试铭牌超过二十个汉字长度会被拒绝丢弃',
          },
          gloveCT: 'removed_glove_xyz',
          gloveT: 'obsidian_leather',
          loadouts: {
            CT: {
              comp: {
                skins: {
                  m4a4: 'royal_aurora', // admin-locked!
                  awp: 'deleted_catalog_skin', // removed!
                  usp: 'reactive_ember', // free reactive -> kept!
                },
                charms: {
                  m4a4: 'charm_crown', // admin-locked!
                  usp: 'charm_mars', // free -> kept!
                },
                gloves: { id: 'nonexistent_glove', wear: 9.9 },
                dogtagStyle: 'neon_pulse', // locked achievement style!
                mvpMusicKit: 'orchestral_valor', // locked music kit!
              },
            },
          },
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const prof = ((await putRes.json()) as { profile: SandstormProfile }).profile;
    const cos = prof.settings.cosmeticsV9 as any;

    expect(cos.schemaVersion).toBe(1);
    expect(cos.stickers.ak47).toHaveLength(1);
    expect(cos.stickers.ak47[0].stickerId).toBe('neon_bolt');
    expect(cos.stickers.ak47[0].scrape).toBe(2);
    expect(cos.nameTags.ak47).toBe('老版迁移铭牌');
    expect(cos.nameTags.deagle).toBeUndefined();
    expect(cos.gloves.CT.id).toBe('tactical_black'); // removed glove -> safe fallback
    expect(cos.gloves.T.id).toBe('obsidian_leather');

    const comp = cos.loadouts.CT.comp;
    expect(comp.skins.m4a4).toBe('default'); // locked -> fallback
    expect(comp.skins.awp).toBe('default'); // removed -> fallback
    expect(comp.skins.usp).toBe('reactive_ember'); // unlocked -> kept
    expect(comp.charms.m4a4).toBe('none'); // locked -> fallback
    expect(comp.charms.usp).toBe('charm_mars'); // unlocked -> kept
    expect(comp.gloves.id).toBe('tactical_black'); // invalid -> fallback
    expect(comp.dogtagStyle).toBe('tactical_steel'); // locked -> fallback
    expect(comp.mvpMusicKit).toBe('default_sandstorm'); // locked -> fallback

    // Confirm room rule presets endpoint stays completely separate from personal cosmetics loadouts
    const roomPresetsRes = await SELF.fetch(`${ORIGIN}/api/arena/presets`, {
      headers: { cookie: player.cookies },
    });
    expect(roomPresetsRes.status).toBe(200);
    const roomPresetsJson = (await roomPresetsRes.json()) as { presets: unknown[] };
    expect(roomPresetsJson.presets).toEqual([]);
  });
});
