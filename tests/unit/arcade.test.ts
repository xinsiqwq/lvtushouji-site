import { env, SELF } from 'cloudflare:test';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import type { AppBindings } from '../../src/server/types';
import type {
  AccountSessionUser,
  ArcadeAdminScoresResponse,
  ArcadeGameId,
  ArcadeLeaderboardResponse,
  ArcadeScoreEntry,
  ArcadeSubmitResponse,
} from '../../src/shared/types';

const ORIGIN = 'http://127.0.0.1:5173';

function solvePowSync(nonce: string, difficulty: number): string {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? 0xff << (8 - remBits) : 0;
  const encoder = new TextEncoder();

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

async function registerArcadeUser(username: string, displayName: string) {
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
      password: 'arcade-user-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

function userHeaders(auth: { cookies: string; csrfToken: string }, withJson = true) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

async function clearArcade() {
  await resetTestDatabase(env.DB);
  await env.DB.prepare('DELETE FROM arcade_scores').run();
}

async function setupAdmin() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'arcade-admin-password-2026' }),
  });
  expect(res.status).toBe(200);
  const cookies = res.headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
  const json = (await res.json()) as { csrfToken: string };
  return { cookies, csrfToken: json.csrfToken };
}

function adminHeaders(auth: { cookies: string; csrfToken: string }, withJson = true) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

describe('Phase 3 Mars Arcade Leaderboard API (/api/arcade & /api/admin/arcade)', () => {
  beforeEach(async () => {
    await clearArcade();
  });

  afterEach(async () => {
    await env.DB.prepare('DELETE FROM arcade_scores').run();
  });

  it('requires user auth + CSRF, ignores spoofed playerName in favor of verified displayName, ranks Top 10 cleanly, and never leaks visitor_id publicly', async () => {
    // Unauthenticated POST /api/arcade/scores must return 401
    const unauthRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ gameId: 'dino', playerName: '匿名路人', score: 300, durationMs: 25000 }),
    });
    expect(unauthRes.status).toBe(401);

    const pilot = await registerArcadeUser('arcade_pilot', 'MarsPilot');
    const rover = await registerArcadeUser('arcade_rover', '星际漫游者');

    // Missing X-Travel-CSRF -> 403
    const noCsrfRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: pilot.cookies, 'content-type': 'application/json' },
      body: JSON.stringify({ gameId: 'dino', playerName: 'MarsPilot', score: 300, durationMs: 25000 }),
    });
    expect(noCsrfRes.status).toBe(403);

    // Client-supplied spoofed playerName is ignored; server stamps verified account displayName & userId
    const submit1 = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(pilot),
      body: JSON.stringify({
        gameId: 'dino',
        playerName: '  <Fake>Spoofer  ',
        score: 420,
        durationMs: 32500,
        meta: { maxSpeed: 12.5 },
      }),
    });
    expect(submit1.status).toBe(201);
    const body1 = (await submit1.json()) as ArcadeSubmitResponse;
    expect(body1.entry.playerName).toBe('MarsPilot');
    expect(body1.entry.userId).toBe(pilot.user.id);
    expect(body1.entry.verified).toBe(true);
    expect(body1.rank).toBe(1);
    expect(body1.madeTop10).toBe(true);
    expect(body1.entry.visitorPrefix).toBeUndefined();
    expect(JSON.stringify(body1)).not.toContain('visitor_id');
    expect(JSON.stringify(body1)).not.toContain('visitorPrefix');

    const submit2 = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(rover),
      body: JSON.stringify({
        gameId: 'dino',
        playerName: '冒充榜首',
        score: 1280,
        durationMs: 91000,
        meta: { maxSpeed: 18 },
      }),
    });
    expect(submit2.status).toBe(201);
    const body2 = (await submit2.json()) as ArcadeSubmitResponse;
    expect(body2.entry.playerName).toBe('星际漫游者');
    expect(body2.entry.userId).toBe(rover.user.id);
    expect(body2.entry.verified).toBe(true);
    expect(body2.rank).toBe(1);
    expect(body2.leaderboard.map((e) => e.score)).toEqual([1280, 420]);

    // Public single-game GET
    const getSingle = await SELF.fetch(`${ORIGIN}/api/arcade/scores?gameId=dino`);
    expect(getSingle.status).toBe(200);
    const rawSingle = await getSingle.text();
    expect(rawSingle).not.toContain('visitorPrefix');
    expect(rawSingle).not.toContain('visitor_id');
    const single = JSON.parse(rawSingle) as ArcadeLeaderboardResponse;
    expect(single.gameId).toBe('dino');
    expect(single.sortDirection).toBe('desc');
    expect(single.entries.map((e) => e.playerName)).toEqual(['星际漫游者', 'MarsPilot']);

    // Public all-games GET
    const getAll = await SELF.fetch(`${ORIGIN}/api/arcade/scores`);
    expect(getAll.status).toBe(200);
    const allJson = (await getAll.json()) as { leaderboards: Record<ArcadeGameId, ArcadeScoreEntry[]> };
    expect(allJson.leaderboards.dino).toHaveLength(2);
    expect(allJson.leaderboards.tetris).toEqual([]);
    expect(allJson.leaderboards.minesweeper).toEqual([]);
  });

  it('ranks minesweeper scores ASC by completion milliseconds (lower time is better)', async () => {
    const steadyUser = await registerArcadeUser('ms_steady', 'Steady');
    const swiftUser = await registerArcadeUser('ms_swift', 'Swift');

    const slow = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(steadyUser),
      body: JSON.stringify({
        gameId: 'minesweeper',
        playerName: 'Steady',
        score: 48200,
        durationMs: 48200,
        meta: { difficulty: 'beginner', mines: 10 },
      }),
    });
    expect(slow.status).toBe(201);
    expect(((await slow.json()) as ArcadeSubmitResponse).rank).toBe(1);

    const fast = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(swiftUser),
      body: JSON.stringify({
        gameId: 'minesweeper',
        playerName: 'Swift',
        score: 14320,
        durationMs: 14320,
        meta: { difficulty: 'beginner', mines: 10 },
      }),
    });
    expect(fast.status).toBe(201);
    const fastBody = (await fast.json()) as ArcadeSubmitResponse;
    expect(fastBody.rank).toBe(1);
    expect(fastBody.leaderboard.map((e) => [e.playerName, e.score])).toEqual([
      ['Swift', 14320],
      ['Steady', 48200],
    ]);

    const getMine = await SELF.fetch(`${ORIGIN}/api/arcade/scores?gameId=minesweeper`);
    const mineJson = (await getMine.json()) as ArcadeLeaderboardResponse;
    expect(mineJson.sortDirection).toBe('asc');
    expect(mineJson.entries.map((e) => e.score)).toEqual([14320, 48200]);
  });

  it('rejects out-of-bounds scores, invalid gameId/meta, and missing Origin while ignoring invalid client playerName', async () => {
    const userAuth = await registerArcadeUser('arcade_val', '校验特勤');

    // Missing Origin -> 403
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
          method: 'POST',
          headers: {
            cookie: userAuth.cookies,
            'x-travel-csrf': userAuth.csrfToken,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ gameId: 'dino', playerName: 'A', score: 100 }),
        })
      ).status,
    ).toBe(403);

    // Invalid/spoofed client playerName is ignored cleanly and replaced by account displayName
    const spoofedRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(userAuth),
      body: JSON.stringify({ gameId: 'dino', playerName: '   <>  ', score: 100, durationMs: 5000 }),
    });
    expect(spoofedRes.status).toBe(201);
    expect(((await spoofedRes.json()) as ArcadeSubmitResponse).entry.playerName).toBe('校验特勤');

    const invalidCases = [
      { gameId: 'invalid', playerName: 'A', score: 100, durationMs: 5000 },
      { gameId: 'dino', playerName: 'A', score: 0, durationMs: 5000 },
      { gameId: 'dino', playerName: 'A', score: 1_000_000, durationMs: 5000 },
      { gameId: 'dino', playerName: 'A', score: 12.5, durationMs: 5000 },
      { gameId: 'dino', playerName: 'A', score: 100 }, // missing durationMs rejected
      { gameId: 'dino', playerName: 'A', score: 100, durationMs: 0 }, // 0 durationMs rejected
      { gameId: 'dino', playerName: 'A', score: 9000, durationMs: 200 }, // high score with <1s duration rejected
      { gameId: 'snake', playerName: 'A', score: 50_001, durationMs: 5000 },
      { gameId: '2048', playerName: 'A', score: 2, durationMs: 5000 },
      { gameId: 'minesweeper', playerName: 'A', score: 999, durationMs: 999 },
      { gameId: 'minesweeper', playerName: 'A', score: 3_600_001, durationMs: 3_600_001 },
      { gameId: 'minesweeper', playerName: 'A', score: 14_320 }, // missing durationMs rejected on asc too
      { gameId: 'minesweeper', playerName: 'A', score: 14_320, durationMs: 50_000 }, // inconsistent durationMs vs score
      { gameId: 'breakout', playerName: 'A', score: 500_001, durationMs: 5000 },
      { gameId: 'tetris', playerName: 'A', score: 100, durationMs: -1 },
      { gameId: 'tetris', playerName: 'A', score: 100, durationMs: 5000, meta: { nested: { bad: true } } },
      {
        gameId: 'tetris',
        playerName: 'A',
        score: 100,
        durationMs: 5000,
        meta: {
          k1: 'x'.repeat(120),
          k2: 'x'.repeat(120),
          k3: 'x'.repeat(120),
          k4: 'x'.repeat(120),
          k5: 'x'.repeat(120),
        },
      },
    ];

    for (const payload of invalidCases) {
      const res = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
        method: 'POST',
        headers: userHeaders(userAuth),
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
    }
  });

  it('prunes scores beyond Top 50 per game while keeping exact ranking and Top 10 intact', async () => {
    const champUser = await registerArcadeUser('snake_champ', 'Champion');
    const rookieUser = await registerArcadeUser('snake_rookie', 'Rookie');

    // Seed 50 snake scores: 100, 200, ..., 5000
    const stmts = Array.from({ length: 50 }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO arcade_scores (id, game_id, player_name, score, duration_ms, meta_json, visitor_id, created_at)
         VALUES (?, 'snake', ?, ?, 10000, '{}', 'seedvisitor123456', ?)`,
      ).bind(
        `seed_${i}`,
        `P${i + 1}`,
        (i + 1) * 100,
        new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      ),
    );
    await env.DB.batch(stmts);

    // Submit a new #1 score (9999) -> rank 1, madeTop10=true, total rows stays 50 (score 100 pruned)
    const topRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(champUser),
      body: JSON.stringify({ gameId: 'snake', playerName: 'Champion', score: 9999, durationMs: 60000 }),
    });
    expect(topRes.status).toBe(201);
    const topBody = (await topRes.json()) as ArcadeSubmitResponse;
    expect(topBody.rank).toBe(1);
    expect(topBody.madeTop10).toBe(true);
    expect(topBody.leaderboard).toHaveLength(10);
    expect(topBody.leaderboard[0]!.score).toBe(9999);

    const count1 = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt, MIN(score) AS minScore FROM arcade_scores WHERE game_id='snake'",
    ).first<{ cnt: number; minScore: number }>();
    expect(Number(count1?.cnt)).toBe(50);
    expect(Number(count1?.minScore)).toBe(200);

    // Submit a low score (50) -> rank 51, madeTop10=false, pruned immediately so count stays 50
    const lowRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(rookieUser),
      body: JSON.stringify({ gameId: 'snake', playerName: 'Rookie', score: 50, durationMs: 2000 }),
    });
    expect(lowRes.status).toBe(201);
    const lowBody = (await lowRes.json()) as ArcadeSubmitResponse;
    expect(lowBody.rank).toBe(51);
    expect(lowBody.madeTop10).toBe(false);

    const count2 = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM arcade_scores WHERE game_id='snake'",
    ).first<{ cnt: number }>();
    expect(Number(count2?.cnt)).toBe(50);
  });

  it('enforces per-visitor submit rate limit (20 per 15 min -> 429)', async () => {
    const rateUser = await registerArcadeUser('arcade_ratelimit', '速通测试员');

    for (let i = 0; i < 20; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
        method: 'POST',
        headers: userHeaders(rateUser),
        body: JSON.stringify({
          gameId: 'breakout',
          playerName: `R${i}`,
          score: 100 + i,
          durationMs: 5000 + i * 100,
        }),
      });
      expect(res.status).toBe(201);
    }

    const blocked = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(rateUser),
      body: JSON.stringify({ gameId: 'breakout', playerName: 'Over', score: 500, durationMs: 8000 }),
    });
    expect(blocked.status).toBe(429);
  });

  it('S11-server: enforces readBoundedJson, keeps only one best score per (game_id, user_id), and recalculates arcade_user_bests on admin delete/reset', async () => {
    const flooder = await registerArcadeUser('arcade_flood', '单榜刷屏王');
    const rival = await registerArcadeUser('arcade_rival', '对手特勤');

    // Oversized JSON payload rejected with 413
    const hugeRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(flooder),
      body: JSON.stringify({
        gameId: 'dino',
        score: 500,
        durationMs: 10_000,
        extra: 'x'.repeat(6000),
      }),
    });
    expect(hugeRes.status).toBe(413);

    // Submit 3 scores for the same user (500 -> 1200 -> 800): must keep ONLY 1 row (1200)
    for (const [score, durationMs] of [
      [500, 12_000],
      [1200, 35_000],
      [800, 20_000],
    ] as const) {
      const r = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
        method: 'POST',
        headers: userHeaders(flooder),
        body: JSON.stringify({ gameId: 'dino', score, durationMs }),
      });
      expect(r.status).toBe(201);
    }
    const rivalRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(rival),
      body: JSON.stringify({ gameId: 'dino', score: 900, durationMs: 25_000 }),
    });
    expect(rivalRes.status).toBe(201);

    const boardRes = await SELF.fetch(`${ORIGIN}/api/arcade/scores?gameId=dino`);
    const board = (await boardRes.json()) as ArcadeLeaderboardResponse;
    expect(board.entries).toHaveLength(2);
    expect(board.entries.map((e) => [e.userId, e.score])).toEqual([
      [flooder.user.id, 1200],
      [rival.user.id, 900],
    ]);

    // Admin DELETE removes flooder's entry AND removes/recomputes flooder's arcade_user_bests
    const auth = await setupAdmin();
    const flooderEntryId = board.entries[0]!.id;
    const delRes = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores/${flooderEntryId}`, {
      method: 'DELETE',
      headers: adminHeaders(auth, false),
    });
    expect(delRes.status).toBe(200);

    const flooderBestsRes = await SELF.fetch(`${ORIGIN}/api/arcade/bests`, {
      headers: { cookie: flooder.cookies },
    });
    const flooderBests = (await flooderBestsRes.json()) as {
      bests: Partial<Record<ArcadeGameId, { bestScore: number }>>;
    };
    expect(flooderBests.bests.dino).toBeUndefined();

    // Rival still has their best until admin resets 'dino'
    const rivalBestsBefore = (await (
      await SELF.fetch(`${ORIGIN}/api/arcade/bests`, { headers: { cookie: rival.cookies } })
    ).json()) as { bests: Partial<Record<ArcadeGameId, { bestScore: number }>> };
    expect(rivalBestsBefore.bests.dino?.bestScore).toBe(900);

    const resetDinoRes = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores/reset`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ gameId: 'dino' }),
    });
    expect(resetDinoRes.status).toBe(200);

    const rivalBestsAfter = (await (
      await SELF.fetch(`${ORIGIN}/api/arcade/bests`, { headers: { cookie: rival.cookies } })
    ).json()) as { bests: Partial<Record<ArcadeGameId, { bestScore: number }>> };
    expect(rivalBestsAfter.bests.dino).toBeUndefined();
  });

  it('protects admin moderation endpoints, exposes only 8-char visitorPrefix, supports delete/reset, and backs up arcade_scores', async () => {
    expect((await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores`)).status).toBe(401);

    const tetrisUser = await registerArcadeUser('mod_tetris', 'TetMaster');
    const g2048User = await registerArcadeUser('mod_2048', 'Supernova');
    const dinoUser = await registerArcadeUser('mod_dino', 'Runner');

    const s1 = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(tetrisUser),
      body: JSON.stringify({ gameId: 'tetris', playerName: 'TetMaster', score: 15000, durationMs: 120000 }),
    });
    expect(s1.status).toBe(201);
    const entry1 = ((await s1.json()) as ArcadeSubmitResponse).entry;

    const s2 = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(g2048User),
      body: JSON.stringify({ gameId: '2048', playerName: 'Supernova', score: 20480, durationMs: 180000 }),
    });
    expect(s2.status).toBe(201);

    const s3 = await SELF.fetch(`${ORIGIN}/api/arcade/scores`, {
      method: 'POST',
      headers: userHeaders(dinoUser),
      body: JSON.stringify({ gameId: 'dino', playerName: 'Runner', score: 888, durationMs: 45000 }),
    });
    expect(s3.status).toBe(201);

    const auth = await setupAdmin();

    // Admin list returns counts + visitorPrefix (8 chars)
    const adminListRes = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores`, {
      headers: { cookie: auth.cookies },
    });
    expect(adminListRes.status).toBe(200);
    const adminList = (await adminListRes.json()) as ArcadeAdminScoresResponse;
    expect(adminList.entries).toHaveLength(3);
    expect(adminList.counts.tetris).toBe(1);
    expect(adminList.counts['2048']).toBe(1);
    expect(adminList.counts.dino).toBe(1);
    expect(adminList.counts.snake).toBe(0);
    for (const item of adminList.entries) {
      expect(item.visitorPrefix).toMatch(/^[a-f0-9]{8}$/);
    }

    // Backup includes arcade_scores table & rows
    const backupRes = await SELF.fetch(`${ORIGIN}/api/admin/backup`, {
      headers: { cookie: auth.cookies },
    });
    expect(backupRes.status).toBe(200);
    const files = unzipSync(new Uint8Array(await backupRes.arrayBuffer()));
    const sqlText = new TextDecoder().decode(files['library.sql']);
    expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS arcade_scores');
    expect(sqlText).toContain('INSERT INTO arcade_scores');

    // Delete single entry
    const delRes = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores/${entry1.id}`, {
      method: 'DELETE',
      headers: adminHeaders(auth, false),
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, id: entry1.id });

    // Deleting missing entry -> 404
    const missingDel = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores/${entry1.id}`, {
      method: 'DELETE',
      headers: adminHeaders(auth, false),
    });
    expect(missingDel.status).toBe(404);

    // Reset single game ('2048') -> leaves 'dino' intact
    const resetOne = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores/reset`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ gameId: '2048' }),
    });
    expect(resetOne.status).toBe(200);
    expect(await resetOne.json()).toEqual({ ok: true, deleted: 1 });

    // Reset all -> removes remaining 'dino'
    const resetAll = await SELF.fetch(`${ORIGIN}/api/admin/arcade/scores/reset`, {
      method: 'POST',
      headers: adminHeaders(auth),
      body: JSON.stringify({ all: true }),
    });
    expect(resetAll.status).toBe(200);
    expect(await resetAll.json()).toEqual({ ok: true, deleted: 1 });
  });
});
