import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { computeMatchXp } from '../../src/shared/sandstorm-ranks';
import {
  compareSandstormMvpCandidates,
  recordSandstormMatchResults,
  resolveSandstormCanonicalMvp,
} from '../../src/server/routes/sandstorm';
import type { AccountSessionUser, ArenaMatchRecord } from '../../src/shared/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const encoder = new TextEncoder();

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

async function registerUser(
  username: string,
  displayName: string,
): Promise<{ cookies: string; csrfToken: string; user: AccountSessionUser }> {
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
  const chal = (await chalRes.json()) as { challengeId: string; nonce: string; difficulty: number };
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
      password: 'mvp-parity-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

function userHeaders(u: { cookies: string; csrfToken: string }): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: u.cookies,
    'x-travel-csrf': u.csrfToken,
    'content-type': 'application/json',
  };
}

async function getProfileXpAndMvps(userId: string): Promise<{ totalXp: number; totalMvps: number; onlineMvps: number }> {
  const row = await env.DB.prepare(
    'SELECT total_xp, total_mvps, online_mvps FROM sandstorm_profiles WHERE user_id = ?',
  )
    .bind(userId)
    .first<{ total_xp: number; total_mvps: number; online_mvps: number }>();
  return {
    totalXp: Number(row?.total_xp ?? 0),
    totalMvps: Number(row?.total_mvps ?? 0),
    onlineMvps: Number(row?.online_mvps ?? 0),
  };
}

describe('Sandstorm Workers V3 #14 — Unified MVP Archive/Settlement Parity', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('0-kill multi-player draw grants NO MVP and 0 MVP XP via real POST /api/arena/matches even if legacy caller passes mvpName', async () => {
    const alice = await registerUser('mvp_draw_a', '零杀平局甲');
    const bob = await registerUser('mvp_draw_b', '零杀平局乙');

    // 1. Real HTTP POST /api/arena/matches (solo 0-kill draw where caller erroneously passes mvpName)
    const res = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(alice),
      body: JSON.stringify({
        roomCode: 'SOLO01',
        source: 'solo',
        mode: 'elimination',
        mapId: 'dust',
        winnerTeam: 'draw',
        scoreRed: 0,
        scoreBlue: 0,
        mvpName: '零杀平局甲',
        mvpKills: 0,
        mvpDeaths: 0,
        mvpHeadshots: 0,
        durationMs: 60_000,
        playerCount: 1,
        botCount: 1,
        players: [
          {
            id: 'p_1',
            userId: alice.user.id,
            name: '零杀平局甲',
            team: 'blue',
            isBot: false,
            kills: 0,
            deaths: 0,
            assists: 0,
            headshots: 0,
            damage: 0,
            score: 0,
            mvps: 0,
          },
          {
            id: 'p_2',
            name: 'BotZero',
            team: 'red',
            isBot: true,
            kills: 0,
            deaths: 0,
            assists: 0,
            headshots: 0,
            damage: 0,
            score: 0,
            mvps: 0,
          },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      match: ArenaMatchRecord;
      profile: { totalXp: number; totalMvps: number };
    };
    expect(json.match.mvpName).toBe('');
    expect(json.match.mvpActorId).toBeNull();
    expect(json.match.mvpUserId).toBeNull();
    expect(json.profile.totalMvps).toBe(0);
    // Solo non-win 0-kill base XP is 50 (base 40 + outcome 10 + 0 combat + 0 mvp); NEVER 70 (+20 solo mvp)!
    expect(json.profile.totalXp).toBe(computeMatchXp('solo', false, { kills: 0, assists: 0, headshots: 0 }, false));
    expect(json.profile.totalXp).toBe(50);

    // 2. Real D1 online 2-human 0-kill draw settlement via recordSandstormMatchResults
    const onlineDraw: ArenaMatchRecord = {
      id: 'am_draw_zero_online',
      roomCode: 'DRW001',
      source: 'online',
      mode: 'elimination',
      mapId: 'dust',
      winnerTeam: 'draw',
      scoreRed: 0,
      scoreBlue: 0,
      mvpName: alice.user.displayName, // legacy spoofed mvpName must still be excluded!
      mvpActorId: 'pid_10',
      mvpUserId: alice.user.id,
      mvpKills: 0,
      mvpDeaths: 0,
      mvpHeadshots: 0,
      durationMs: 90_000,
      playerCount: 2,
      botCount: 0,
      players: [
        {
          id: 'pid_10',
          userId: alice.user.id,
          name: alice.user.displayName,
          team: 'blue',
          isBot: false,
          kills: 0,
          deaths: 0,
          assists: 0,
          headshots: 0,
          damage: 0,
          score: 0,
          mvps: 0,
        },
        {
          id: 'pid_20',
          userId: bob.user.id,
          name: bob.user.displayName,
          team: 'red',
          isBot: false,
          kills: 0,
          deaths: 0,
          assists: 0,
          headshots: 0,
          damage: 0,
          score: 0,
          mvps: 0,
        },
      ],
      createdAt: new Date().toISOString(),
    };
    await recordSandstormMatchResults(env.DB, onlineDraw, alice.user.id);
    const aliceAfter = await getProfileXpAndMvps(alice.user.id);
    const bobAfter = await getProfileXpAndMvps(bob.user.id);
    // Online 0-kill draw XP = 80 base + 10 outcome = 90 (NO +50 MVP bonus!)
    expect(aliceAfter.totalXp).toBe(50 + 90);
    expect(aliceAfter.onlineMvps).toBe(0);
    expect(bobAfter.totalXp).toBe(90);
    expect(bobAfter.onlineMvps).toBe(0);
  });

  it('tie-breaks canonically by mvps -> kills -> damage -> -deaths and disambiguates duplicate display names via userId', async () => {
    // Two distinct authenticated users sharing IDENTICAL displayName!
    const twinA = await registerUser('mvp_twin_a', '同名特勤');
    const twinB = await registerUser('mvp_twin_b', '同名特勤');
    const spec = await registerUser('mvp_spec', '旁观席');

    // Case 1: Same kills(10) & same damage(1000); twinB has higher mvps(3 vs 1) despite more deaths(6 vs 2)
    const tieByMvps: ArenaMatchRecord = {
      id: 'am_tie_mvps_dup_name',
      roomCode: 'TIE001',
      source: 'online',
      mode: 'elimination',
      mapId: 'dust',
      winnerTeam: 'draw',
      scoreRed: 5,
      scoreBlue: 5,
      mvpName: '同名特勤',
      mvpActorId: 'pid_20',
      mvpUserId: twinB.user.id,
      mvpKills: 10,
      mvpDeaths: 6,
      mvpHeadshots: 4,
      durationMs: 180_000,
      playerCount: 2,
      botCount: 0,
      players: [
        {
          id: 'pid_10',
          userId: twinA.user.id,
          name: '同名特勤',
          team: 'blue',
          isBot: false,
          kills: 10,
          deaths: 2,
          assists: 0,
          headshots: 4,
          damage: 1000,
          score: 1120,
          mvps: 1,
        },
        {
          id: 'pid_20',
          userId: twinB.user.id,
          name: '同名特勤',
          team: 'red',
          isBot: false,
          kills: 10,
          deaths: 6,
          assists: 0,
          headshots: 4,
          damage: 1000,
          score: 1360,
          mvps: 3,
        },
      ],
      createdAt: new Date().toISOString(),
    };

    const settled1 = await recordSandstormMatchResults(env.DB, tieByMvps, twinB.user.id);
    expect(settled1.settledParticipants).toBe(2);

    const a1 = await getProfileXpAndMvps(twinA.user.id);
    const b1 = await getProfileXpAndMvps(twinB.user.id);
    const spec1 = await getProfileXpAndMvps(spec.user.id);

    // Online draw with 10 kills, 4 HS: base 80 + outcome 10 + combat(10*10 + 4*4 = 116) = 206
    // twinB (true MVP) gets +50 -> 256; twinA gets 206; spectator gets 0!
    const expectedNonMvp1 = computeMatchXp('online', false, { kills: 10, assists: 0, headshots: 4 }, false);
    const expectedMvp1 = computeMatchXp('online', false, { kills: 10, assists: 0, headshots: 4 }, true);
    expect(a1.totalXp).toBe(expectedNonMvp1);
    expect(a1.totalXp).toBe(206);
    expect(a1.onlineMvps).toBe(0);
    expect(b1.totalXp).toBe(expectedMvp1);
    expect(b1.totalXp).toBe(256);
    expect(b1.onlineMvps).toBe(1);
    expect(spec1.totalXp).toBe(0);

    // Re-settling the same matchId is strictly idempotent (0 extra XP / 0 extra MVPs)
    const dupSettle = await recordSandstormMatchResults(env.DB, tieByMvps, twinB.user.id);
    expect(dupSettle.settledParticipants).toBe(0);
    expect((await getProfileXpAndMvps(twinB.user.id)).totalXp).toBe(256);

    // Case 2: Same mvps(2), same kills(8), same damage(800) -> fewer deaths wins (twinA deaths=2 beats twinB deaths=7)
    const tieByDeaths: ArenaMatchRecord = {
      id: 'am_tie_deaths_dup_name',
      roomCode: 'TIE002',
      source: 'online',
      mode: 'elimination',
      mapId: 'dust',
      winnerTeam: 'draw',
      scoreRed: 6,
      scoreBlue: 6,
      mvpName: '同名特勤',
      mvpActorId: 'pid_10',
      mvpUserId: twinA.user.id,
      mvpKills: 8,
      mvpDeaths: 2,
      mvpHeadshots: 2,
      durationMs: 180_000,
      playerCount: 2,
      botCount: 0,
      players: [
        {
          id: 'pid_20',
          userId: twinB.user.id,
          name: '同名特勤',
          team: 'red',
          isBot: false,
          kills: 8,
          deaths: 7,
          assists: 0,
          headshots: 2,
          damage: 800,
          score: 1040,
          mvps: 2,
        },
        {
          id: 'pid_10',
          userId: twinA.user.id,
          name: '同名特勤',
          team: 'blue',
          isBot: false,
          kills: 8,
          deaths: 2,
          assists: 0,
          headshots: 2,
          damage: 800,
          score: 1040,
          mvps: 2,
        },
      ],
      createdAt: new Date().toISOString(),
    };
    await recordSandstormMatchResults(env.DB, tieByDeaths, twinA.user.id);
    const a2 = await getProfileXpAndMvps(twinA.user.id);
    const b2 = await getProfileXpAndMvps(twinB.user.id);

    // Online draw with 8 kills, 2 HS: base 80 + outcome 10 + combat(8*10 + 2*4 = 88) = 178
    // twinA wins fewer-deaths tie-break -> +50 (228); twinB gets 178!
    const expectedNonMvp2 = computeMatchXp('online', false, { kills: 8, assists: 0, headshots: 2 }, false);
    const expectedMvp2 = computeMatchXp('online', false, { kills: 8, assists: 0, headshots: 2 }, true);
    expect(a2.totalXp - a1.totalXp).toBe(expectedMvp2);
    expect(a2.totalXp - a1.totalXp).toBe(228);
    expect(a2.onlineMvps).toBe(1);
    expect(b2.totalXp - b1.totalXp).toBe(expectedNonMvp2);
    expect(b2.totalXp - b1.totalXp).toBe(178);
    expect(b2.onlineMvps).toBe(1);
  });

  it('HTTP POST /api/arena/matches respects canonical mvps tie-break and persists mvpActorId/mvpUserId cleanly', async () => {
    const hero = await registerUser('mvp_route_hero', '路线冠军');
    const res = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(hero),
      body: JSON.stringify({
        roomCode: 'SOLO01',
        source: 'solo',
        mode: 'elimination',
        mapId: 'dust',
        winnerTeam: 'blue',
        scoreRed: 3,
        scoreBlue: 5,
        mvpName: '路线冠军',
        mvpActorId: 'p_1',
        mvpUserId: hero.user.id,
        mvpKills: 6,
        mvpDeaths: 4,
        mvpHeadshots: 2,
        durationMs: 120_000,
        playerCount: 1,
        botCount: 1,
        players: [
          {
            id: 'p_2',
            name: 'BotHighDmg',
            team: 'red',
            isBot: true,
            kills: 6,
            deaths: 1,
            assists: 0,
            headshots: 2,
            damage: 700,
            score: 720,
            mvps: 1,
          },
          {
            id: 'p_1',
            userId: hero.user.id,
            name: '路线冠军',
            team: 'blue',
            isBot: false,
            kills: 6,
            deaths: 4,
            assists: 0,
            headshots: 2,
            damage: 650,
            score: 960,
            mvps: 3,
          },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      match: ArenaMatchRecord;
      profile: { totalXp: number; totalMvps: number };
    };
    expect(body.match.mvpName).toBe('路线冠军');
    expect(body.match.mvpActorId).toBe('p_1');
    expect(body.match.mvpUserId).toBe(hero.user.id);
    expect(body.profile.totalMvps).toBe(1);
    // Solo win with 6 kills, 2 HS, MVP: base 40 + outcome 30 + combat(6*5 + 2*2 = 34) + mvp 20 = 124
    expect(body.profile.totalXp).toBe(computeMatchXp('solo', true, { kills: 6, assists: 0, headshots: 2 }, true));
    expect(body.profile.totalXp).toBe(124);

    // Direct unit check on canonical comparator stability
    const sorted = [
      { id: 'b', userId: 'u_2', kills: 5, damage: 500, deaths: 2, mvps: 1 },
      { id: 'a', userId: 'u_1', kills: 5, damage: 500, deaths: 2, mvps: 1 },
    ].sort(compareSandstormMvpCandidates);
    expect(sorted[0]?.userId).toBe('u_1');
    expect(resolveSandstormCanonicalMvp(sorted, { draw: false })?.userId).toBe('u_1');
  });
});
