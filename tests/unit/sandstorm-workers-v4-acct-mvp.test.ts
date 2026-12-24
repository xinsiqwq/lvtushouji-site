import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { computeMatchXp } from '../../src/shared/sandstorm-ranks';
import {
  recordSandstormMatchResults,
  resolveSandstormCanonicalMvp,
} from '../../src/server/routes/sandstorm';
import type { AccountSessionUser, ArenaMatchRecord, SandstormProfile } from '../../src/shared/types';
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
      password: 'v4-acct-mvp-password-2026',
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

async function readProfileRow(userId: string) {
  const row = await env.DB.prepare(
    `SELECT total_matches, total_wins, total_kills, total_mvps, total_xp,
            online_matches, online_wins, online_kills, online_mvps, career_total_json
     FROM sandstorm_profiles WHERE user_id = ?`,
  )
    .bind(userId)
    .first<{
      total_matches: number;
      total_wins: number;
      total_kills: number;
      total_mvps: number;
      total_xp: number;
      online_matches: number;
      online_wins: number;
      online_kills: number;
      online_mvps: number;
      career_total_json: string;
    }>();
  return {
    totalMatches: Number(row?.total_matches ?? 0),
    totalWins: Number(row?.total_wins ?? 0),
    totalKills: Number(row?.total_kills ?? 0),
    totalMvps: Number(row?.total_mvps ?? 0),
    totalXp: Number(row?.total_xp ?? 0),
    onlineMatches: Number(row?.online_matches ?? 0),
    onlineWins: Number(row?.online_wins ?? 0),
    onlineKills: Number(row?.online_kills ?? 0),
    onlineMvps: Number(row?.online_mvps ?? 0),
    careerTotalJson: row?.career_total_json ?? '{}',
  };
}

describe('Sandstorm Workers V4 Wave 1a — #15 Single-Claim & guestMigrationId Idempotency + #14 FFA 0-Kill Damage XP Parity', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  it('#15(a): real D1 /api/sandstorm/sync credits guest delta ONCE across A+B switch, retry-after-timeout, PUT settings, logout & refresh', async () => {
    const userA = await registerUser('v4_mig_user_a', '迁移账号甲');
    const userB = await registerUser('v4_mig_user_b', '迁移账号乙');

    const migrationId1 = 'gm_v4_test_claim_0001';
    const guestDelta = {
      matches: 1,
      wins: 1,
      kills: 4,
      deaths: 2,
      assists: 1,
      headshots: 2,
      damage: 510,
      mvps: 1,
      weapons: { ak47: 4 },
      maps: { dust: { played: 1, wins: 1 } },
      updatedAt: '2026-12-24T10:00:00.000Z',
    };

    // 1. User A claims and submits guest delta with guestMigrationId
    const resA1 = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(userA),
      body: JSON.stringify({
        settings: { sens: 1.4 },
        careerDelta: guestDelta,
        guestMigrationId: migrationId1,
      }),
    });
    expect(resA1.status).toBe(200);
    const bodyA1 = (await resA1.json()) as { profile: SandstormProfile };
    expect(bodyA1.profile.totalMatches).toBe(1);
    expect(bodyA1.profile.totalKills).toBe(4);
    const xpAfterFirstSync = bodyA1.profile.totalXp;
    expect(xpAfterFirstSync).toBeGreaterThan(0);

    // 2. Account switch to User B: under #15 single-claim client, User B sends sync WITHOUT careerDelta
    const resB1 = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(userB),
      body: JSON.stringify({
        settings: { sens: 2.2 },
      }),
    });
    expect(resB1.status).toBe(200);
    const bodyB1 = (await resB1.json()) as { profile: SandstormProfile };
    expect(bodyB1.profile.totalMatches).toBe(0);
    expect(bodyB1.profile.totalKills).toBe(0);

    // 3. Simulate dropped-response timeout retry for User A with EXACT SAME guestMigrationId
    //    (even if updatedAt changed on client retry!) -> MUST return 200 idempotently with ZERO double-credit!
    const resARetry = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(userA),
      body: JSON.stringify({
        settings: { sens: 1.5 },
        careerDelta: { ...guestDelta, updatedAt: '2026-12-24T10:05:00.000Z' },
        guestMigrationId: migrationId1,
      }),
    });
    expect(resARetry.status).toBe(200);
    const bodyARetry = (await resARetry.json()) as { profile: SandstormProfile };
    expect(bodyARetry.profile.totalMatches).toBe(1);
    expect(bodyARetry.profile.totalKills).toBe(4);
    expect(bodyARetry.profile.totalXp).toBe(xpAfterFirstSync);

    // 4. Intervening PUT /api/sandstorm/profile MUST preserve _appliedMigrationIds in career_total_json!
    const putRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: userHeaders(userA),
      body: JSON.stringify({ settings: { fov: 100 } }),
    });
    expect(putRes.status).toBe(200);

    // Retry migrationId1 AGAIN after PUT (simulating refresh/reconnect) -> STILL idempotent!
    const resARetryAfterPut = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(userA),
      body: JSON.stringify({
        settings: { fov: 100 },
        careerDelta: { ...guestDelta, updatedAt: '2026-12-24T10:09:00.000Z' },
        guestMigrationId: migrationId1,
      }),
    });
    expect(resARetryAfterPut.status).toBe(200);
    const bodyARetryAfterPut = (await resARetryAfterPut.json()) as { profile: SandstormProfile };
    expect(bodyARetryAfterPut.profile.totalMatches).toBe(1);
    expect(bodyARetryAfterPut.profile.totalKills).toBe(4);
    expect(bodyARetryAfterPut.profile.totalXp).toBe(xpAfterFirstSync);

    // 5. Verify combined A + B in real D1 == EXACTLY 1 match, 4 kills!
    const rowA = await readProfileRow(userA.user.id);
    const rowB = await readProfileRow(userB.user.id);
    expect(rowA.totalMatches + rowB.totalMatches).toBe(1);
    expect(rowA.totalKills + rowB.totalKills).toBe(4);
    expect(rowA.totalMatches).toBe(1);
    expect(rowA.totalKills).toBe(4);
    expect(rowB.totalMatches).toBe(0);
    expect(rowB.totalKills).toBe(0);

    // 6. A genuinely NEW guest migration with a fresh guestMigrationId DOES credit cleanly
    const migrationId2 = 'gm_v4_test_claim_0002';
    const resA2 = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(userA),
      body: JSON.stringify({
        settings: { fov: 100 },
        careerDelta: {
          matches: 1,
          wins: 0,
          kills: 3,
          deaths: 4,
          assists: 0,
          headshots: 1,
          damage: 340,
          mvps: 0,
          weapons: { m4a4: 3 },
          maps: { frost: { played: 1, wins: 0 } },
          updatedAt: '2026-12-24T10:15:00.000Z',
        },
        guestMigrationId: migrationId2,
      }),
    });
    expect(resA2.status).toBe(200);
    const rowAAfter2 = await readProfileRow(userA.user.id);
    expect(rowAAfter2.totalMatches).toBe(2);
    expect(rowAAfter2.totalKills).toBe(7);

    // 7. Malformed guestMigrationId rejected cleanly with 400
    const badMigRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(userA),
      body: JSON.stringify({
        settings: {},
        guestMigrationId: 'x'.repeat(120),
      }),
    });
    expect(badMigRes.status).toBe(400);
  });

  it('#14: multi-player FFA 0-kill with damage > 0 gives identical MVP & XP (online 200 vs 90, solo 90) and 0-damage FFA draw gives NO MVP (online 90)', async () => {
    const alice = await registerUser('v4_ffa_alice', '死斗伤害甲');
    const bob = await registerUser('v4_ffa_bob', '死斗伤害乙');

    // 1. Online 2-human FFA where both have 0 kills, Alice has 120 damage, Bob has 40 damage, winnerTeam='draw'
    const ffaDmgMatch: ArenaMatchRecord = {
      id: 'am_v4_ffa_0kill_dmg',
      roomCode: 'FFA001',
      source: 'online',
      mode: 'ffa',
      mapId: 'dust',
      winnerTeam: 'draw',
      scoreRed: 0,
      scoreBlue: 0,
      mvpName: alice.user.displayName,
      mvpActorId: 'pid_1',
      mvpUserId: alice.user.id,
      mvpKills: 0,
      mvpDeaths: 0,
      mvpHeadshots: 0,
      durationMs: 90_000,
      playerCount: 2,
      botCount: 0,
      players: [
        {
          id: 'pid_1',
          userId: alice.user.id,
          name: alice.user.displayName,
          team: 'blue',
          isBot: false,
          kills: 0,
          deaths: 0,
          assists: 0,
          headshots: 0,
          damage: 120,
          score: 0,
          mvps: 0,
        },
        {
          id: 'pid_2',
          userId: bob.user.id,
          name: bob.user.displayName,
          team: 'red',
          isBot: false,
          kills: 0,
          deaths: 0,
          assists: 0,
          headshots: 0,
          damage: 40,
          score: 0,
          mvps: 0,
        },
      ],
      createdAt: new Date().toISOString(),
    };

    const resolvedMvp = resolveSandstormCanonicalMvp(ffaDmgMatch.players, {
      winnerTeam: 'draw',
      draw: true,
    });
    expect(resolvedMvp?.userId).toBe(alice.user.id);

    const settled = await recordSandstormMatchResults(env.DB, ffaDmgMatch, alice.user.id);
    expect(settled.settledParticipants).toBe(2);

    const aliceRow = await readProfileRow(alice.user.id);
    const bobRow = await readProfileRow(bob.user.id);

    // Must match client game.js computePersonalSummary / recordCareerLocal 100%!
    // Alice: won=true, isMvp=true -> 80 base + 70 outcome + 0 combat + 50 mvp = 200 XP
    expect(aliceRow.onlineWins).toBe(1);
    expect(aliceRow.onlineMvps).toBe(1);
    expect(aliceRow.totalXp).toBe(computeMatchXp('online', true, { kills: 0, assists: 0, headshots: 0 }, true));
    expect(aliceRow.totalXp).toBe(200);

    // Bob: won=false, isMvp=false -> 80 base + 10 outcome = 90 XP
    expect(bobRow.onlineWins).toBe(0);
    expect(bobRow.onlineMvps).toBe(0);
    expect(bobRow.totalXp).toBe(computeMatchXp('online', false, { kills: 0, assists: 0, headshots: 0 }, false));
    expect(bobRow.totalXp).toBe(90);

    // 2. Real HTTP POST /api/arena/matches solo multi-actor FFA 0-kill with damage > 0
    const soloHero = await registerUser('v4_ffa_solo', '单机死斗伤害');
    const soloRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(soloHero),
      body: JSON.stringify({
        roomCode: 'SOLO01',
        source: 'solo',
        mode: 'ffa',
        mapId: 'dust',
        winnerTeam: 'draw',
        scoreRed: 0,
        scoreBlue: 0,
        mvpName: soloHero.user.displayName,
        mvpActorId: 'p_1',
        mvpUserId: soloHero.user.id,
        mvpKills: 0,
        mvpDeaths: 0,
        mvpHeadshots: 0,
        durationMs: 60_000,
        playerCount: 1,
        botCount: 1,
        players: [
          {
            id: 'p_1',
            userId: soloHero.user.id,
            name: soloHero.user.displayName,
            team: 'blue',
            isBot: false,
            kills: 0,
            deaths: 0,
            assists: 0,
            headshots: 0,
            damage: 95,
            score: 0,
            mvps: 0,
          },
          {
            id: 'p_2',
            name: 'BotLowDmg',
            team: 'red',
            isBot: true,
            kills: 0,
            deaths: 0,
            assists: 0,
            headshots: 0,
            damage: 10,
            score: 0,
            mvps: 0,
          },
        ],
      }),
    });
    expect(soloRes.status).toBe(201);
    const soloJson = (await soloRes.json()) as {
      match: ArenaMatchRecord;
      profile: SandstormProfile;
    };
    expect(soloJson.match.mvpUserId).toBe(soloHero.user.id);
    expect(soloJson.profile.totalWins).toBe(1);
    expect(soloJson.profile.totalMvps).toBe(1);
    // Solo win + MVP with 0 kills = 40 base + 30 win + 20 mvp = 90 XP (exact match with game.js!)
    expect(soloJson.profile.totalXp).toBe(90);

    // 3. Online 2-human FFA all-0-kill AND all-0-damage draw -> NO MVP, NO win, 90 XP each
    const zeroFfa: ArenaMatchRecord = {
      id: 'am_v4_ffa_all_zero',
      roomCode: 'FFA002',
      source: 'online',
      mode: 'ffa',
      mapId: 'dust',
      winnerTeam: 'draw',
      scoreRed: 0,
      scoreBlue: 0,
      mvpName: '',
      mvpActorId: null,
      mvpUserId: null,
      mvpKills: 0,
      mvpDeaths: 0,
      mvpHeadshots: 0,
      durationMs: 60_000,
      playerCount: 2,
      botCount: 0,
      players: [
        {
          id: 'pid_1',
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
          id: 'pid_2',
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
    await recordSandstormMatchResults(env.DB, zeroFfa, alice.user.id);
    const aliceAfterZero = await readProfileRow(alice.user.id);
    const bobAfterZero = await readProfileRow(bob.user.id);
    expect(aliceAfterZero.onlineWins).toBe(1); // unchanged
    expect(aliceAfterZero.onlineMvps).toBe(1); // unchanged
    expect(aliceAfterZero.totalXp - aliceRow.totalXp).toBe(90);
    expect(bobAfterZero.onlineWins).toBe(0);
    expect(bobAfterZero.onlineMvps).toBe(0);
    expect(bobAfterZero.totalXp - bobRow.totalXp).toBe(90);
  });
});
