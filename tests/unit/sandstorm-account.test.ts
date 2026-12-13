import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  computeMatchXp,
  computeOnlineRatingDelta,
  computeSandstormRank,
  evaluateSandstormMedals,
  SANDSTORM_MEDALS,
  SANDSTORM_RANKS,
} from '../../src/shared/sandstorm-ranks';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  AccountSessionUser,
  ArenaCreateRoomResponse,
  SandstormLeaderboardResponse,
  SandstormMatchHistoryResponse,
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

async function registerSandstormUser(username: string, displayName: string) {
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
      password: 'sandstorm-user-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const body = (await regRes.json()) as AccountRegisterResponse;
  return { cookies, csrfToken: body.csrfToken, user: body.user };
}

function userHeaders(auth: { cookies: string; csrfToken: string }, withJson = true) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

class WsClient {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  private waiters: Array<(f: string) => void> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.accept();
    ws.addEventListener('message', (evt) => {
      if (typeof evt.data !== 'string') return;
      this.frames.push(evt.data);
      const pending = this.waiters;
      this.waiters = [];
      for (const fn of pending) fn(evt.data);
    });
  }

  sendRaw(payload: string) {
    this.ws.send(payload);
  }

  async waitForFrame(predicate: (f: string) => boolean, timeoutMs = 4000): Promise<string> {
    const hit = this.frames.find(predicate);
    if (hit !== undefined) return hit;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS frame timeout')), timeoutMs);
      const check = (frame: string) => {
        if (predicate(frame)) {
          clearTimeout(timer);
          resolve(frame);
        } else {
          this.waiters.push(check);
        }
      };
      this.waiters.push(check);
    });
  }

  close() {
    try {
      this.ws.close(1000, 'test-done');
    } catch {
      /* ignore */
    }
  }
}

describe('Sandstorm Account Progression, Sync, Ranks/Medals, Online vs Solo Archival & Leaderboard', () => {
  const openClients: WsClient[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(async () => {
    for (const c of openClients.splice(0)) c.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it('persists and clamps GET/PUT /api/sandstorm/profile settings, binds, skins, knife, stattrak & rangeBest', async () => {
    // Unauth -> 401
    expect((await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`)).status).toBe(401);

    const player = await registerSandstormUser('ss_prof1', '配置特勤');

    // Missing CSRF on PUT -> 403
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
          method: 'PUT',
          headers: { origin: ORIGIN, cookie: player.cookies, 'content-type': 'application/json' },
          body: JSON.stringify({ settings: { sens: 2.5 } }),
        })
      ).status,
    ).toBe(403);

    // Initial GET returns default profile
    const initRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: player.cookies },
    });
    expect(initRes.status).toBe(200);
    const initProf = ((await initRes.json()) as { profile: SandstormProfile }).profile;
    expect(initProf.onlineRating).toBe(1000);
    expect(initProf.totalXp).toBe(0);
    expect(initProf.rank.rank.id).toBe('private');
    expect(initProf.medals).toEqual([]);

    // PUT clamps out-of-range settings, filters invalid skins/binds, saves knife/stattrak/rangeBest & unlocks range-ace
    const put1Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: userHeaders(player),
      body: JSON.stringify({
        settings: {
          sens: 99,
          fov: 200,
          vmFov: 30,
          crossStyle: 'static',
          crossColor: '#00FF88',
          knife: 'karambit',
          glbModels: false,
          binds: { fwd: 'KeyW', jump: 'Space', badAction: 'KeyZ' },
          skins: {
            ak47: 'asiimov',
            m4a4: 'mars_forge',
            deagle: 'nebula_carbon',
            usp: 'orbital_white',
            awp: 'hacked_skin',
            knife: 'default',
          },
          stattrak: { ak47: 42, awp: 15 },
          unknownGarbage: 'dropped',
        },
        rangeBest: { kills: 28, hsRate: 140, avgMs: 410 },
      }),
    });
    expect(put1Res.status).toBe(200);
    const prof1 = ((await put1Res.json()) as { profile: SandstormProfile }).profile;
    expect(prof1.settings.sens).toBe(8);
    expect(prof1.settings.fov).toBe(106);
    expect(prof1.settings.vmFov).toBe(54);
    expect(prof1.settings.crossStyle).toBe('static');
    expect(prof1.settings.crossColor).toBe('#00ff88');
    expect(prof1.settings.knife).toBe('karambit');
    expect(prof1.settings.glbModels).toBe(false);
    expect(prof1.settings.binds).toEqual({ fwd: 'KeyW', jump: 'Space' });
    expect(prof1.settings.skins).toEqual({
      ak47: 'asiimov',
      m4a4: 'mars_forge',
      deagle: 'nebula_carbon',
      usp: 'orbital_white',
    });
    expect(prof1.settings.stattrak).toEqual({ ak47: 42, awp: 15 });
    expect(prof1.settings.unknownGarbage).toBeUndefined();
    expect(prof1.settings.rangeBest).toEqual({ kills: 28, hsRate: 100, avgMs: 410 });
    expect(prof1.medals).toContain('range-ace');

    // Subsequent PUT with lower stattrak & worse rangeBest preserves monotonic highs (and lower positive avgMs)
    const put2Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: userHeaders(player),
      body: JSON.stringify({
        settings: { stattrak: { ak47: 10, m4a1: 7 } },
        rangeBest: { kills: 15, hsRate: 60, avgMs: 750 },
      }),
    });
    expect(put2Res.status).toBe(200);
    const prof2 = ((await put2Res.json()) as { profile: SandstormProfile }).profile;
    expect(prof2.settings.stattrak).toEqual({ ak47: 42, awp: 15, m4a1: 7 });
    expect(prof2.settings.rangeBest).toEqual({ kills: 28, hsRate: 100, avgMs: 410 });

    // Confirm persisted on fresh GET
    const getAfter = ((await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, { headers: { cookie: player.cookies } })
    ).json()) as { profile: SandstormProfile }).profile;
    expect(getAfter.settings.knife).toBe('karambit');
    expect(getAfter.medals).toContain('range-ace');
  });

  it('merges guest/legacy career unconditionally into careerTotal via POST /api/sandstorm/sync with clamping, idempotency & zero pollution of careerOnline/onlineRating', async () => {
    const player = await registerSandstormUser('ss_sync1', '归档新兵');

    // Seed an existing cloud knife skin before sync to verify cloud-precedence on settings
    await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: userHeaders(player),
      body: JSON.stringify({
        settings: { knife: 'karambit', skins: { ak47: 'asiimov' } },
      }),
    });

    const snapshotTimestamp = '2026-12-01T10:00:00.000Z';
    const sync1Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(player),
      body: JSON.stringify({
        settings: {
          knife: 'butterfly', // existing cloud 'karambit' wins
          sens: 1.85, // fills missing cloud setting
          skins: { ak47: 'dragon', deagle: 'printstream', awp: 'mars_forge', butterfly: 'nebula_carbon', m4a1s: 'orbital_white' },
          stattrak: { deagle: 12 },
        },
        careerDelta: {
          matches: 12,
          wins: 8,
          kills: 110,
          deaths: 45,
          assists: 18,
          headshots: 30,
          damage: 12400,
          mvps: 4,
          weapons: { ak47: 70, deagle: 40 },
          maps: { mars: { played: 7, wins: 5 }, dust: { played: 5, wins: 3 } },
          updatedAt: snapshotTimestamp,
        },
        rangeBest: { kills: 26, hsRate: 88, avgMs: 520 },
      }),
    });
    expect(sync1Res.status).toBe(200);
    const sync1 = (await sync1Res.json()) as SandstormSyncResponse;

    expect(sync1.profile.totalMatches).toBe(12);
    expect(sync1.profile.totalWins).toBe(8);
    expect(sync1.profile.totalKills).toBe(110);
    expect(sync1.profile.totalHeadshots).toBe(30);
    expect(sync1.profile.totalMvps).toBe(4);
    expect(sync1.profile.totalXp).toBeGreaterThan(0);
    expect(sync1.profile.rank.rank.tier).toBeGreaterThanOrEqual(2);
    // Online track MUST stay untouched by guest/legacy sync!
    expect(sync1.profile.onlineMatches).toBe(0);
    expect(sync1.profile.onlineKills).toBe(0);
    expect(sync1.profile.onlineRating).toBe(1000);
    expect(sync1.profile.careerOnline.matches).toBe(0);
    // Settings precedence & merge
    expect(sync1.profile.settings.knife).toBe('karambit');
    expect(sync1.profile.settings.sens).toBe(1.85);
    expect(sync1.profile.settings.skins).toEqual({
      ak47: 'asiimov',
      deagle: 'printstream',
      awp: 'mars_forge',
      butterfly: 'nebula_carbon',
      m4a1s: 'orbital_white',
    });
    // Medals earned from sync
    expect(sync1.newlyEarnedMedals).toEqual(
      expect.arrayContaining(['first-blood', 'sharpshooter', 'veteran-10', 'centurion', 'mvp-star', 'range-ace']),
    );

    // Idempotent repeat of exact same snapshot -> zero double-counting!
    const repeatRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(player),
      body: JSON.stringify({
        careerDelta: {
          matches: 12,
          wins: 8,
          kills: 110,
          deaths: 45,
          assists: 18,
          headshots: 30,
          damage: 12400,
          mvps: 4,
          updatedAt: snapshotTimestamp,
        },
      }),
    });
    expect(repeatRes.status).toBe(200);
    const repeat = (await repeatRes.json()) as SandstormSyncResponse;
    expect(repeat.profile.totalMatches).toBe(12);
    expect(repeat.profile.totalKills).toBe(110);
    expect(repeat.profile.totalXp).toBe(sync1.profile.totalXp);
    expect(repeat.newlyEarnedMedals).toEqual([]);

    // Cloud-owned cached snapshot (_ownerUserId set) -> ignored so re-login never double-counts!
    const ownedRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(player),
      body: JSON.stringify({
        careerDelta: {
          _ownerUserId: player.user.id,
          matches: 12,
          kills: 110,
          updatedAt: '2026-12-02T00:00:00.000Z',
        },
      }),
    });
    expect(ownedRes.status).toBe(200);
    const owned = (await ownedRes.json()) as SandstormSyncResponse;
    expect(owned.profile.totalMatches).toBe(12);

    // Clamping test on a fresh user with absurd inflated numbers
    const cheater = await registerSandstormUser('ss_clamp', '超限测试');
    const clampedRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(cheater),
      body: JSON.stringify({
        careerDelta: {
          matches: 99999,
          wins: 99999,
          kills: 999999,
          headshots: 999999,
          mvps: 99999,
          updatedAt: '2026-12-03T00:00:00.000Z',
        },
      }),
    });
    expect(clampedRes.status).toBe(200);
    const clamped = ((await clampedRes.json()) as SandstormSyncResponse).profile;
    expect(clamped.totalMatches).toBe(20);
    expect(clamped.totalWins).toBe(20);
    expect(clamped.totalKills).toBe(300);
    expect(clamped.totalHeadshots).toBe(300);
    expect(clamped.totalMvps).toBe(20);
    expect(clamped.totalXp).toBeLessThanOrEqual(2000);
    expect(clamped.onlineMatches).toBe(0);
    expect(clamped.onlineRating).toBe(1000);

    // Repeated sync with changing timestamps is bounded by daily budget (30 matches / 400 kills / 3000 XP)
    const secondClampRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(cheater),
      body: JSON.stringify({
        careerDelta: {
          matches: 999,
          wins: 999,
          kills: 9999,
          headshots: 9999,
          mvps: 999,
          updatedAt: '2026-12-03T01:00:00.000Z',
        },
      }),
    });
    expect(secondClampRes.status).toBe(200);
    const secondClamped = ((await secondClampRes.json()) as SandstormSyncResponse).profile;
    expect(secondClamped.totalMatches).toBe(30);
    expect(secondClamped.totalKills).toBe(400);
    expect(secondClamped.totalXp).toBeLessThanOrEqual(3000);

    // Third call same day gets 0 additional careerDelta XP/kills/matches
    const thirdClampRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(cheater),
      body: JSON.stringify({
        careerDelta: {
          matches: 10,
          kills: 100,
          updatedAt: '2026-12-03T02:00:00.000Z',
        },
      }),
    });
    expect(thirdClampRes.status).toBe(200);
    const thirdClamped = ((await thirdClampRes.json()) as SandstormSyncResponse).profile;
    expect(thirdClamped.totalMatches).toBe(30);
    expect(thirdClamped.totalKills).toBe(400);
    expect(thirdClamped.totalXp).toBe(secondClamped.totalXp);

    // Rate limiting: rapid sync calls exceed 10/15min per user -> 429
    const spammer = await registerSandstormUser('ss_sync_spam', '同步刷分测试');
    for (let i = 0; i < 10; i += 1) {
      const r = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
        method: 'POST',
        headers: userHeaders(spammer),
        body: JSON.stringify({ settings: { sens: 1 + i * 0.1 } }),
      });
      expect(r.status).toBe(200);
    }
    const rateLimitedRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: userHeaders(spammer),
      body: JSON.stringify({ settings: { sens: 2.5 } }),
    });
    expect(rateLimitedRes.status).toBe(429);
  });

  it('computes all 10 ranks and 12 medals accurately across XP and combat thresholds', () => {
    expect(SANDSTORM_RANKS).toHaveLength(10);
    expect(SANDSTORM_MEDALS).toHaveLength(12);

    expect(computeSandstormRank(0).rank.id).toBe('private');
    expect(computeSandstormRank(0).nextRank?.id).toBe('pfc');
    expect(computeSandstormRank(199).rank.id).toBe('private');
    expect(computeSandstormRank(200).rank.id).toBe('pfc');
    expect(computeSandstormRank(1400).rank.id).toBe('sergeant');
    expect(computeSandstormRank(35000).rank.id).toBe('mars-marshal');
    expect(computeSandstormRank(35000).nextRank).toBeNull();
    expect(computeSandstormRank(35000).progressPct).toBe(100);

    const allMedals = evaluateSandstormMedals(
      { matches: 50, wins: 20, kills: 500, headshots: 150, mvps: 3 },
      { matches: 10, wins: 10, kills: 120, headshots: 40, mvps: 2 },
      { kills: 25 },
      [],
    );
    expect(allMedals).toHaveLength(12);
    expect(allMedals).toEqual(SANDSTORM_MEDALS.map((m) => m.id));

    expect(computeMatchXp('online', true, { kills: 15, headshots: 6, assists: 2 }, true)).toBeGreaterThan(
      computeMatchXp('solo', true, { kills: 15, headshots: 6, assists: 2 }, true),
    );
    expect(computeOnlineRatingDelta(true, false, { kills: 15, deaths: 5, headshots: 6, isMvp: true })).toBeGreaterThan(0);
    expect(computeOnlineRatingDelta(false, false, { kills: 2, deaths: 14, headshots: 0, isMvp: false })).toBeLessThan(0);
  });

  it('archives verified online & solo matches separately, updates onlineRating/careerOnline/participants/medals, and serves /leaderboard & /matches/mine', async () => {
    const alice = await registerSandstormUser('lb_alice', '苍穹狙神');
    const bob = await registerSandstormUser('lb_bob', '赤沙突击');
    const charlie = await registerSandstormUser('lb_charlie', '独狼训练师');

    // 1. Create room and connect Alice (host) + Bob (guest) via WebSocket
    const createRoomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(alice),
      body: JSON.stringify({
        name: '段位认证对局房',
        mode: 'elimination',
        mapId: 'mars',
        isPublic: true,
        maxHumans: 4,
      }),
    });
    expect(createRoomRes.status).toBe(201);
    const room = (await createRoomRes.json()) as ArenaCreateRoomResponse;

    const wsAliceRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${room.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: alice.cookies },
    });
    const wsBobRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${room.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: bob.cookies },
    });
    expect(wsAliceRes.status).toBe(101);
    expect(wsBobRes.status).toBe(101);
    const wsAlice = new WsClient(wsAliceRes.webSocket!);
    const wsBob = new WsClient(wsBobRes.webSocket!);
    openClients.push(wsAlice, wsBob);

    wsAlice.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '苍穹狙神' }));
    const aliceWelcome = JSON.parse(
      (await wsAlice.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; archiveToken: string };

    wsBob.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '赤沙突击' }));
    const bobWelcome = JSON.parse(
      (await wsBob.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number };
    await wsAlice.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"join"'));

    // Non-participant Charlie cannot archive an online match for Alice & Bob's room
    const outsiderRoomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(alice),
      body: JSON.stringify({ name: '隔离测试房', mode: 'elimination', mapId: 'dust' }),
    });
    const outsiderRoom = (await outsiderRoomRes.json()) as ArenaCreateRoomResponse;
    const wsOutRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${outsiderRoom.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: alice.cookies },
    });
    const wsOut = new WsClient(wsOutRes.webSocket!);
    openClients.push(wsOut);
    wsOut.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '苍穹狙神' }));
    const outWelcome = JSON.parse(
      (await wsOut.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
    ) as { archiveToken: string };

    const charlieUnauthorized = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(charlie),
      body: JSON.stringify({
        roomCode: outsiderRoom.code,
        source: 'online',
        archiveToken: outWelcome.archiveToken,
        mode: 'elimination',
        mapId: 'dust',
        winnerTeam: 'blue',
        scoreRed: 1,
        scoreBlue: 5,
        mvpName: '苍穹狙神',
        mvpKills: 5,
        mvpDeaths: 1,
        mvpHeadshots: 2,
        durationMs: 90000,
        playerCount: 1,
        botCount: 0,
        players: [
          {
            id: 'p1',
            name: '苍穹狙神',
            team: 'blue',
            isBot: false,
            kills: 5,
            deaths: 1,
            assists: 0,
            headshots: 2,
            damage: 500,
            score: 100,
          },
        ],
      }),
    });
    expect(charlieUnauthorized.status).toBe(403);

    // 2. Host Alice submits verified online match including Alice, Bob, a bot, and an unverified spoofed Charlie entry
    const onlineArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(alice),
      body: JSON.stringify({
        roomCode: room.code,
        source: 'online',
        archiveToken: aliceWelcome.archiveToken,
        mode: 'elimination',
        mapId: 'mars',
        winnerTeam: 'blue',
        scoreRed: 3,
        scoreBlue: 6,
        mvpName: '苍穹狙神',
        mvpKills: 16,
        mvpDeaths: 4,
        mvpHeadshots: 8,
        durationMs: 210000,
        playerCount: 2,
        botCount: 1,
        players: [
          {
            id: `pid_${aliceWelcome.id}`,
            name: '伪造Alice名',
            team: 'blue',
            isBot: false,
            kills: 16,
            deaths: 4,
            assists: 2,
            headshots: 8,
            damage: 1850,
            score: 360,
          },
          {
            id: `pid_${bobWelcome.id}`,
            name: '伪造Bob名',
            team: 'red',
            isBot: false,
            kills: 5,
            deaths: 12,
            assists: 1,
            headshots: 1,
            damage: 640,
            score: 120,
          },
          {
            id: 'bot_1',
            name: '沙暴-AI',
            team: 'red',
            isBot: true,
            kills: 2,
            deaths: 6,
            assists: 0,
            headshots: 0,
            damage: 200,
            score: 40,
          },
          {
            id: 'p_spoof_charlie',
            userId: charlie.user.id,
            name: '独狼训练师',
            team: 'blue',
            isBot: false,
            kills: 30,
            deaths: 0,
            assists: 0,
            headshots: 25,
            damage: 3000,
            score: 600,
          },
        ],
      }),
    });
    expect(onlineArchiveRes.status).toBe(201);
    const onlineResult = (await onlineArchiveRes.json()) as {
      match: {
        id: string;
        players: Array<{ id: string; name: string; userId?: string; verified?: boolean }>;
      };
      profile: SandstormProfile | null;
      newlyEarnedMedals: string[];
    };

    // DO participant verification forced real names and ignored spoofed Charlie
    expect(onlineResult.match.players[0]?.name).toBe('苍穹狙神');
    expect(onlineResult.match.players[0]?.userId).toBe(alice.user.id);
    expect(onlineResult.match.players[0]?.verified).toBe(true);
    expect(onlineResult.match.players[1]?.name).toBe('赤沙突击');
    expect(onlineResult.match.players[1]?.userId).toBe(bob.user.id);
    expect(onlineResult.match.players[1]?.verified).toBe(true);
    expect(onlineResult.match.players[3]?.userId).toBeUndefined();
    expect(onlineResult.match.players[3]?.verified).toBeUndefined();

    expect(onlineResult.profile?.onlineMatches).toBe(1);
    expect(onlineResult.profile?.onlineWins).toBe(1);
    expect(onlineResult.profile?.onlineKills).toBe(16);
    expect(onlineResult.profile?.onlineMvps).toBe(1);
    expect(onlineResult.profile?.onlineRating).toBeGreaterThan(1000);
    expect(onlineResult.profile?.totalMatches).toBe(1);
    expect(onlineResult.profile?.totalXp).toBeGreaterThan(0);
    expect(onlineResult.newlyEarnedMedals).toEqual(
      expect.arrayContaining(['first-blood', 'online-debut']),
    );

    const bobProfile = ((await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, { headers: { cookie: bob.cookies } })
    ).json()) as { profile: SandstormProfile }).profile;
    expect(bobProfile.onlineMatches).toBe(1);
    expect(bobProfile.onlineWins).toBe(0);
    expect(bobProfile.onlineKills).toBe(5);
    expect(bobProfile.onlineRating).toBeLessThan(1000);

    // 3. Charlie archives a solo match -> ONLY careerTotal/totalXp updated; careerOnline/onlineRating untouched
    const soloRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(charlie),
      body: JSON.stringify({
        source: 'solo',
        mode: 'deathmatch',
        mapId: 'ship',
        winnerTeam: 'blue',
        scoreRed: 15,
        scoreBlue: 25,
        mvpName: '独狼训练师',
        mvpKills: 22,
        mvpDeaths: 3,
        mvpHeadshots: 10,
        durationMs: 130000,
        playerCount: 1,
        botCount: 5,
        players: [
          {
            id: 'h1',
            name: '独狼训练师',
            team: 'blue',
            isBot: false,
            kills: 22,
            deaths: 3,
            assists: 2,
            headshots: 10,
            damage: 2200,
            score: 440,
          },
        ],
      }),
    });
    expect(soloRes.status).toBe(201);
    const charlieProfile = ((await soloRes.json()) as { profile: SandstormProfile }).profile;
    expect(charlieProfile.totalMatches).toBe(1);
    expect(charlieProfile.totalKills).toBe(22);
    expect(charlieProfile.totalXp).toBeGreaterThan(0);
    expect(charlieProfile.onlineMatches).toBe(0);
    expect(charlieProfile.onlineRating).toBe(1000);
    expect(charlieProfile.careerOnline.matches).toBe(0);

    // 4. Public leaderboard: online track excludes solo-only Charlie; total track includes all 3 & supports all sorts
    const onlineLb = (await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/leaderboard?board=online&sort=rating`)
    ).json()) as SandstormLeaderboardResponse;
    expect(onlineLb.board).toBe('online');
    expect(onlineLb.entries.map((e) => e.userId)).toEqual([alice.user.id, bob.user.id]);

    for (const sortKey of ['xp', 'kills', 'kd', 'winrate', 'mvps'] as const) {
      const res = await SELF.fetch(`${ORIGIN}/api/sandstorm/leaderboard?board=total&sort=${sortKey}`);
      expect(res.status).toBe(200);
      const lb = (await res.json()) as SandstormLeaderboardResponse;
      expect(lb.board).toBe('total');
      expect(lb.entries).toHaveLength(3);
      if (sortKey === 'kills') {
        expect(lb.entries[0]?.userId).toBe(charlie.user.id);
      }
      if (sortKey === 'mvps') {
        expect([alice.user.id, charlie.user.id]).toContain(lb.entries[0]?.userId);
      }
    }

    // 5. GET /api/sandstorm/matches/mine requires auth and filters online/solo accurately
    expect((await SELF.fetch(`${ORIGIN}/api/sandstorm/matches/mine`)).status).toBe(401);

    const aliceMine = (await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/matches/mine?source=online`, {
        headers: { cookie: alice.cookies },
      })
    ).json()) as SandstormMatchHistoryResponse;
    expect(aliceMine.matches).toHaveLength(1);
    expect(aliceMine.matches[0]?.matchId).toBe(onlineResult.match.id);
    expect(aliceMine.matches[0]?.won).toBe(true);
    expect(aliceMine.matches[0]?.isMvp).toBe(true);

    const bobMine = (await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/matches/mine`, {
        headers: { cookie: bob.cookies },
      })
    ).json()) as SandstormMatchHistoryResponse;
    expect(bobMine.matches).toHaveLength(1);
    expect(bobMine.matches[0]?.won).toBe(false);
    expect(bobMine.matches[0]?.kills).toBe(5);

    const charlieOnlineMine = (await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/matches/mine?source=online`, {
        headers: { cookie: charlie.cookies },
      })
    ).json()) as SandstormMatchHistoryResponse;
    expect(charlieOnlineMine.matches).toHaveLength(0);

    const charlieSoloMine = (await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/matches/mine?source=solo`, {
        headers: { cookie: charlie.cookies },
      })
    ).json()) as SandstormMatchHistoryResponse;
    expect(charlieSoloMine.matches).toHaveLength(1);
    expect(charlieSoloMine.matches[0]?.mapId).toBe('ship');
  });

  it('S10-server: preserves admin exclusive cosmetics after match settlement and merges player weaponKills into career stats', async () => {
    const boss = await registerSandstormUser('s10_admin_boss', '元帅站长');
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?")
      .bind(boss.user.id)
      .run();

    // Admin equips exclusive royal_aurora skin + charm_crown charm
    const equipRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: userHeaders(boss),
      body: JSON.stringify({
        settings: {
          charm: 'charm_crown',
          skins: { ak47: 'royal_aurora', awp: 'magma' },
          weaponCharms: { ak47: 'charm_crown' },
        },
      }),
    });
    expect(equipRes.status).toBe(200);

    // Admin completes a solo match with weaponKills stats (including over-inflated count to verify capping to match kills)
    const matchRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(boss),
      body: JSON.stringify({
        source: 'solo',
        mode: 'deathmatch',
        mapId: 'dust',
        winnerTeam: 'blue',
        scoreRed: 10,
        scoreBlue: 25,
        mvpName: '元帅站长',
        mvpKills: 15,
        mvpDeaths: 4,
        mvpHeadshots: 7,
        durationMs: 110_000,
        playerCount: 1,
        botCount: 5,
        players: [
          {
            id: 'h1',
            name: '元帅站长',
            team: 'blue',
            isBot: false,
            kills: 15,
            deaths: 4,
            assists: 2,
            headshots: 7,
            damage: 1600,
            score: 340,
            weaponKills: { ak47: 11, deagle: 10, invalid_gun: 99 },
          },
        ],
      }),
    });
    expect(matchRes.status).toBe(201);
    const matchJson = (await matchRes.json()) as { profile: SandstormProfile };
    expect(matchJson.profile.isAdmin).toBe(true);
    expect(matchJson.profile.settings.charm).toBe('charm_crown');
    expect(matchJson.profile.settings.skins).toEqual({ ak47: 'royal_aurora', awp: 'magma' });
    expect(matchJson.profile.settings.weaponCharms).toEqual({ ak47: 'charm_crown' });
    expect(matchJson.profile.effectiveUnlocked?.skins).toContain('royal_aurora');
    expect(matchJson.profile.effectiveUnlocked?.charms).toContain('charm_crown');
    // weaponKills merged and capped so total <= match kills (11 + 4 = 15), invalid_gun ignored
    expect(matchJson.profile.careerTotal.weapons).toEqual({ ak47: 11, deagle: 4 });

    // Confirm persisted profile on fresh GET still retains admin cosmetics
    const afterRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: boss.cookies },
    });
    expect(afterRes.status).toBe(200);
    const afterProf = ((await afterRes.json()) as { profile: SandstormProfile }).profile;
    expect(afterProf.settings.charm).toBe('charm_crown');
    expect(afterProf.settings.skins).toEqual({ ak47: 'royal_aurora', awp: 'magma' });
    expect(afterProf.careerTotal.weapons).toEqual({ ak47: 11, deagle: 4 });
  });
});
