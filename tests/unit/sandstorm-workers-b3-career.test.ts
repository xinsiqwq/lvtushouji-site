import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  SandstormProfileResponse,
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
  throw new Error('PoW solve failed');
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

async function registerUser(username: string, displayName: string) {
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
    headers: {
      origin: ORIGIN,
      cookie: chalCookies,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username,
      displayName,
      password: 'sandstorm-b3-password-2026',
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
    'content-type': 'application/json',
    'X-Travel-CSRF': auth.csrfToken,
  };
}

describe('Batch 3 R05 & C04 — Cloud Career Achievements, Dogtag Styles & MVP Music Kit Sync', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('syncs guest V9 achievements/dogtags monotonically on login, preserves backward-compatible profile JSON, and enforces cosmetic entitlements', async () => {
    const auth = await registerUser('b3_career_user', '生涯测试员');

    // 1. 登录后首次同步（含游客期达成的成就 + 军牌统计 + 装备）
    const syncRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({
        settings: {
          fov: 96,
          dogtagStyle: 'arctic_titanium', // 已解锁 clutch_defuse，应合法保留
          mvpMusicKit: 'orchestral_valor', // 未达到 5 MVP 或 5 成就，应安全回退为 default_sandstorm
          mvpMusicMute: true,
        },
        achievementsV9: {
          v: 1,
          counts: {
            clutch_defuse: 2,
            lightning_first_blood: 1,
            unknown_fake_ach: 99,
          },
          unlockedAt: {
            clutch_defuse: '2026-12-20T10:00:00.000Z',
          },
          dogtagCounts: {
            headshot: 18,
            throughSmoke: 3,
            flashedKill: 2,
            jumpShot: 1,
          },
          dogtagStyle: 'arctic_titanium',
          mvpMusicKit: 'orchestral_valor',
          mvpMusicMute: true,
        },
        careerDelta: {
          matches: 2,
          wins: 1,
          kills: 24,
          deaths: 12,
          assists: 5,
          headshots: 10,
          damage: 2800,
          mvps: 1,
          weapons: { ak47: 15, usp: 9 },
          maps: { dust: { played: 2, wins: 1 } },
          updatedAt: '2026-12-20T10:05:00.000Z',
        },
      }),
    });
    expect(syncRes.status).toBe(200);
    const synced = (await syncRes.json()) as SandstormSyncResponse;
    expect(synced.profile.totalMatches).toBe(2);
    expect(synced.profile.totalKills).toBe(24);
    expect(synced.profile.settings.fov).toBe(96);
    expect(synced.profile.settings.dogtagStyle).toBe('arctic_titanium');
    expect(synced.profile.settings.mvpMusicKit).toBe('default_sandstorm'); // 服务端权限校验拦截未解锁音乐盒
    expect(synced.profile.settings.mvpMusicMute).toBe(true);

    const ach1 = synced.profile.settings.achievementsV9 as any;
    expect(ach1.counts.clutch_defuse).toBe(2);
    expect(ach1.counts.lightning_first_blood).toBe(1);
    expect(ach1.counts.unknown_fake_ach).toBeUndefined();
    expect(ach1.dogtagCounts.throughSmoke).toBe(3);
    expect(ach1.dogtagCounts.flashedKill).toBe(2);

    // 2. PUT /api/sandstorm/profile 增量合并新成就与已解锁音乐盒（desert_brass 需要 1 MVP 或 2 成就，此时均满足）
    const putRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(auth),
      body: JSON.stringify({
        settings: {
          dogtagStyle: 'arctic_titanium',
          mvpMusicKit: 'desert_brass',
          mvpMusicMute: false,
        },
        achievementsV9: {
          v: 1,
          counts: {
            clutch_defuse: 1, // 低于云端 2，单调合并保留 2
            art_of_death: 1,
            pentakill_5k: 1,
            team_wipe: 1,
          },
          dogtagCounts: {
            headshot: 25,
            knifeKill: 4,
            grenadeKill: 2,
          },
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const updated = (await putRes.json()) as SandstormProfileResponse;
    expect(updated.profile.settings.mvpMusicKit).toBe('desert_brass');
    expect(updated.profile.settings.mvpMusicMute).toBe(false);
    const ach2 = updated.profile.settings.achievementsV9 as any;
    expect(ach2.counts.clutch_defuse).toBe(2);
    expect(ach2.counts.art_of_death).toBe(1);
    expect(ach2.counts.pentakill_5k).toBe(1);
    expect(ach2.counts.team_wipe).toBe(1);
    expect(ach2.dogtagCounts.headshot).toBe(25);
    expect(ach2.dogtagCounts.knifeKill).toBe(4);
    expect(ach2.dogtagCounts.throughSmoke).toBe(3);

    // 3. 模拟断线重连后重新 GET /api/sandstorm/profile，验证所有数据无损恢复
    const getRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'GET',
      headers: { origin: ORIGIN, cookie: auth.cookies },
    });
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as SandstormProfileResponse;
    expect(fetched.profile.settings.dogtagStyle).toBe('arctic_titanium');
    expect(fetched.profile.settings.mvpMusicKit).toBe('desert_brass');
    expect((fetched.profile.settings.achievementsV9 as any).counts.pentakill_5k).toBe(1);
    expect((fetched.profile.settings.achievementsV9 as any).counts.team_wipe).toBe(1);
  });
});
