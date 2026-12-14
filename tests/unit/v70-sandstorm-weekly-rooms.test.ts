import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { SANDSTORM_WEEKLY_REWARDS, SANDSTORM_WEEKLY_REWARD_IDS } from '../../src/shared/sandstorm-catalog';
import type {
  AccountSessionUser,
  ArenaCreateRoomResponse,
} from '../../src/shared/types';
import type {
  ArenaRoomPresetRecord,
  WeeklyEventRecord,
  WeeklyRunStartResponse,
  WeeklyRunSubmitResponse,
  WeeklyScoreRow,
} from '../../src/shared/v70-contracts';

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

interface AuthedUser {
  cookies: string;
  csrfToken: string;
  user: AccountSessionUser;
}

async function registerUser(username: string, displayName: string): Promise<AuthedUser> {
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
      password: 'weekly-test-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

function userHeaders(auth: AuthedUser, withJson = true): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

function buildValidSplits(totalMs: number, count: number): number[] {
  const step = Math.floor(totalMs / count);
  const out: number[] = [];
  for (let i = 1; i < count; i += 1) {
    out.push(step * i);
  }
  out.push(totalMs);
  return out;
}

class WsRecorder {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  private waiters: Array<(frame: string) => void> = [];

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

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  async waitForFrame(predicate: (frame: string) => boolean, timeoutMs = 4000): Promise<string> {
    const hit = this.frames.find(predicate);
    if (hit !== undefined) return hit;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS frame`));
      }, timeoutMs);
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

  close(): void {
    try {
      this.ws.close(1000, 'test-done');
    } catch {
      /* ignore */
    }
  }
}

async function openRoomSocket(
  code: string,
  auth: AuthedUser,
  role: 'host' | 'guest' | 'spec',
  reconnectToken?: string,
): Promise<{ client: WsRecorder; welcome: Record<string, unknown> }> {
  const qs = role === 'spec' ? '&role=spec' : '';
  const wsRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${code}&proto=sandstorm${qs}`, {
    headers: {
      origin: ORIGIN,
      cookie: auth.cookies,
      upgrade: 'websocket',
    },
  });
  expect(wsRes.status).toBe(101);
  expect(wsRes.webSocket).toBeTruthy();
  const client = new WsRecorder(wsRes.webSocket!);
  client.sendRaw(
    JSON.stringify({
      t: 'hello',
      role,
      name: auth.user.displayName,
      ...(reconnectToken ? { reconnectToken } : {}),
    }),
  );
  const welcomeRaw = await client.waitForFrame((f) => f.includes('"t":"welcome"'));
  const welcome = JSON.parse(welcomeRaw.slice(welcomeRaw.indexOf('|') + 1)) as Record<
    string,
    unknown
  >;
  return { client, welcome };
}

async function makeUsersFriends(userAId: string, userBId: string): Promise<void> {
  const [left, right] = userAId < userBId ? [userAId, userBId] : [userBId, userAId];
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO user_relationships
       (user_a, user_b, requester_id, status, blocked_by, created_at, updated_at)
     VALUES (?, ?, ?, 'accepted', '', ?, ?)`,
  )
    .bind(left, right, left, nowIso, nowIso)
    .run();
}

describe('V6.5 SANDSTORM Weekly Parkour Anti-Cheat, Friend Rooms, Presets & Co-op', () => {
  const openSockets: WsRecorder[] = [];
  const createdRoomCodes: string[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(async () => {
    while (openSockets.length > 0) {
      openSockets.pop()?.close();
    }
    while (createdRoomCodes.length > 0) {
      const code = createdRoomCodes.pop();
      if (code) {
        const stub = env.ARENA_ROOM.getByName(`room:${code}`);
        await stub.fetch('https://arena.internal/destroy', { method: 'POST' }).catch(() => {});
      }
    }
  });

  it('auto-seeds deterministic ISO weekly event with cosmetic-only rewards', async () => {
    expect(SANDSTORM_WEEKLY_REWARDS.length).toBeGreaterThanOrEqual(2);
    for (const reward of SANDSTORM_WEEKLY_REWARDS) {
      expect(reward.cosmeticOnly).toBe(true);
      expect(reward.kind).toBe('honor');
      expect((reward as unknown as Record<string, unknown>).damageBonus).toBeUndefined();
      expect((reward as unknown as Record<string, unknown>).speedBonus).toBeUndefined();
    }

    const res1 = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/current`);
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      event: WeeklyEventRecord;
      leaderboard: WeeklyScoreRow[];
      myBest: WeeklyScoreRow | null;
      rewardUnlocked: boolean;
    };
    expect(body1.event.weekId).toMatch(/^\d{4}-W\d{2}$/);
    expect(['orbital', 'iwanna']).toContain(body1.event.mapId);
    expect(body1.event.ruleHash).toMatch(/^[a-f0-9]{16}$/);
    expect(SANDSTORM_WEEKLY_REWARD_IDS).toContain(body1.event.rules.rewardId);
    expect(body1.leaderboard).toEqual([]);
    expect(body1.myBest).toBeNull();
    expect(body1.rewardUnlocked).toBe(false);

    const res2 = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/current`);
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { event: WeeklyEventRecord };
    expect(body2.event.weekId).toBe(body1.event.weekId);
    expect(body2.event.mapVersion).toBe(body1.event.mapVersion);
    expect(body2.event.ruleHash).toBe(body1.event.ruleHash);
  });

  it('enforces HMAC runToken, replay rejection, speedhack rejection, split validation, single-row UPSERT, idempotent reward, and week/version isolation', async () => {
    const runnerA = await registerUser('wkrunner_a', '星环跑酷手A');
    const runnerB = await registerUser('wkrunner_b', '星环跑酷手B');

    // Unauthenticated start/submit rejected
    const unauthStart = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(unauthStart.status).toBe(401);

    const curRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/current`, {
      headers: { cookie: runnerA.cookies },
    });
    const curBody = (await curRes.json()) as { event: WeeklyEventRecord };
    const expectedCp = curBody.event.rules.expectedCheckpoints;
    const maxPeak = curBody.event.rules.maxPeakSpeed;

    // 1. Start run for runnerA
    const start1Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: '{}',
    });
    expect(start1Res.status).toBe(201);
    const run1 = (await start1Res.json()) as WeeklyRunStartResponse;
    expect(run1.runToken).toContain('.');
    expect(run1.weekId).toBe(curBody.event.weekId);

    // 2. Tampered HMAC signature -> 403
    const [rawRunId, rawSig] = run1.runToken.split('.');
    const tamperedSig = `${rawSig!.slice(0, -2)}${rawSig!.endsWith('00') ? 'ff' : '00'}`;
    const tamperedRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify({
        runToken: `${rawRunId}.${tamperedSig}`,
        reportedTimeMs: 24_000,
        splitsMs: buildValidSplits(24_000, expectedCp),
        checkpointsUsed: expectedCp,
        peakSpeed: 420,
      }),
    });
    expect(tamperedRes.status).toBe(403);

    // 3. Stolen token submitted by runnerB -> 403 (and run1 must remain unconsumed for runnerA!)
    const stolenRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerB),
      body: JSON.stringify({
        runToken: run1.runToken,
        reportedTimeMs: 24_000,
        splitsMs: buildValidSplits(24_000, expectedCp),
        checkpointsUsed: expectedCp,
        peakSpeed: 420,
      }),
    });
    expect(stolenRes.status).toBe(403);

    // 4. Speedhack / impossible elapsed claim: immediately claim 24,000ms when serverElapsedMs ~ 0ms -> 400
    const speedhackRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify({
        runToken: run1.runToken,
        reportedTimeMs: 24_000,
        splitsMs: buildValidSplits(24_000, expectedCp),
        checkpointsUsed: expectedCp,
        peakSpeed: 420,
      }),
    });
    expect(speedhackRes.status).toBe(400);

    // 5. Invalid splits / checkpoints / peakSpeed / expired run checks
    const startInvalid = async (override: Record<string, unknown>, backdateMs = 30_000) => {
      const sRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
        method: 'POST',
        headers: userHeaders(runnerA),
        body: '{}',
      });
      expect(sRes.status).toBe(201);
      const started = (await sRes.json()) as WeeklyRunStartResponse;
      await env.DB.prepare('UPDATE sandstorm_weekly_runs SET started_at_ms = ? WHERE id = ?')
        .bind(Date.now() - backdateMs, started.runId)
        .run();
      return SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
        method: 'POST',
        headers: userHeaders(runnerA),
        body: JSON.stringify({
          runToken: started.runToken,
          reportedTimeMs: 24_000,
          splitsMs: buildValidSplits(24_000, expectedCp),
          checkpointsUsed: expectedCp,
          peakSpeed: 450,
          ...override,
        }),
      });
    };

    // Non-increasing splits -> 400
    const badSplits = buildValidSplits(24_000, expectedCp);
    badSplits[3] = badSplits[2]!;
    expect((await startInvalid({ splitsMs: badSplits })).status).toBe(400);

    // Wrong split count -> 400
    expect((await startInvalid({ splitsMs: buildValidSplits(24_000, expectedCp - 1) })).status).toBe(400);

    // Final split mismatch -> 400
    const mismatchSplits = buildValidSplits(24_000, expectedCp);
    mismatchSplits[mismatchSplits.length - 1] = 23_999;
    expect((await startInvalid({ splitsMs: mismatchSplits })).status).toBe(400);

    // Wrong checkpointsUsed -> 400
    expect((await startInvalid({ checkpointsUsed: expectedCp - 1 })).status).toBe(400);

    // Peak speed above rule ceiling -> 400
    expect((await startInvalid({ peakSpeed: maxPeak + 50 })).status).toBe(400);

    // Expired run -> 403
    const expStartRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: '{}',
    });
    const expRun = (await expStartRes.json()) as WeeklyRunStartResponse;
    await env.DB.prepare(
      'UPDATE sandstorm_weekly_runs SET started_at_ms = ?, expires_at_ms = ? WHERE id = ?',
    )
      .bind(Date.now() - 40 * 60_000, Date.now() - 1_000, expRun.runId)
      .run();
    const expSubmitRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify({
        runToken: expRun.runToken,
        reportedTimeMs: 24_000,
        splitsMs: buildValidSplits(24_000, expectedCp),
        checkpointsUsed: expectedCp,
        peakSpeed: 450,
      }),
    });
    expect(expSubmitRes.status).toBe(403);

    // 6. Valid run #1 (24,500ms) -> 201 + grants reward once + unlocks achievements + does NOT write permanent parkour table
    const validStart1 = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: '{}',
    });
    const validRun1 = (await validStart1.json()) as WeeklyRunStartResponse;
    await env.DB.prepare('UPDATE sandstorm_weekly_runs SET started_at_ms = ? WHERE id = ?')
      .bind(Date.now() - 25_000, validRun1.runId)
      .run();

    const submit1Payload = {
      runToken: validRun1.runToken,
      reportedTimeMs: 24_500,
      splitsMs: buildValidSplits(24_500, expectedCp),
      checkpointsUsed: expectedCp,
      peakSpeed: 510,
    };
    const submit1Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify(submit1Payload),
    });
    expect(submit1Res.status).toBe(201);
    const submit1Body = (await submit1Res.json()) as WeeklyRunSubmitResponse;
    expect(submit1Body).toEqual({
      accepted: true,
      improved: true,
      bestTimeMs: 24_500,
      deltaFromPreviousPbMs: null,
      rank: 1,
      rewardGranted: true,
      rewardId: curBody.event.rules.rewardId,
    });

    // Replay of SAME runToken -> 403!
    const replayRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify(submit1Payload),
    });
    expect(replayRes.status).toBe(403);

    // Verify permanent parkour table was NOT polluted & achievements unlocked
    const permCount = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM sandstorm_parkour_scores WHERE user_id = ?',
    )
      .bind(runnerA.user.id)
      .first<{ cnt: number }>();
    expect(Number(permCount?.cnt ?? 0)).toBe(0);

    const achRows = await env.DB.prepare(
      'SELECT achievement_id FROM user_achievements WHERE user_id = ?',
    )
      .bind(runnerA.user.id)
      .all<{ achievement_id: string }>();
    const achIds = achRows.results.map((r) => r.achievement_id);
    expect(achIds).toContain('first_weekly_run');
    expect(achIds).toContain('first_parkour_clear');

    // 7. Slower valid run #2 (28,000ms) -> keeps 24,500ms, improved=false, rewardGranted=false
    const validStart2 = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: '{}',
    });
    const validRun2 = (await validStart2.json()) as WeeklyRunStartResponse;
    await env.DB.prepare('UPDATE sandstorm_weekly_runs SET started_at_ms = ? WHERE id = ?')
      .bind(Date.now() - 29_000, validRun2.runId)
      .run();
    const submit2Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify({
        runToken: validRun2.runToken,
        reportedTimeMs: 28_000,
        splitsMs: buildValidSplits(28_000, expectedCp),
        checkpointsUsed: expectedCp,
        peakSpeed: 480,
      }),
    });
    expect(submit2Res.status).toBe(201);
    const submit2Body = (await submit2Res.json()) as WeeklyRunSubmitResponse;
    expect(submit2Body.improved).toBe(false);
    expect(submit2Body.bestTimeMs).toBe(24_500);
    expect(submit2Body.rewardGranted).toBe(false);
    expect(submit2Body.rewardId).toBeNull();

    // 8. Faster valid run #3 (21,200ms) -> updates single row to 21,200ms, reward still granted only ONCE
    const validStart3 = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: '{}',
    });
    const validRun3 = (await validStart3.json()) as WeeklyRunStartResponse;
    await env.DB.prepare('UPDATE sandstorm_weekly_runs SET started_at_ms = ? WHERE id = ?')
      .bind(Date.now() - 22_000, validRun3.runId)
      .run();
    const submit3Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: userHeaders(runnerA),
      body: JSON.stringify({
        runToken: validRun3.runToken,
        reportedTimeMs: 21_200,
        splitsMs: buildValidSplits(21_200, expectedCp),
        checkpointsUsed: expectedCp,
        peakSpeed: 540,
      }),
    });
    expect(submit3Res.status).toBe(201);
    const submit3Body = (await submit3Res.json()) as WeeklyRunSubmitResponse;
    expect(submit3Body.improved).toBe(true);
    expect(submit3Body.bestTimeMs).toBe(21_200);
    expect(submit3Body.deltaFromPreviousPbMs).toBe(-3300);
    expect(submit3Body.rewardGranted).toBe(false);

    const scoreRowsCount = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM sandstorm_weekly_scores WHERE user_id = ?',
    )
      .bind(runnerA.user.id)
      .first<{ cnt: number }>();
    expect(Number(scoreRowsCount?.cnt ?? 0)).toBe(1);

    const rewardRowsCount = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM sandstorm_weekly_rewards WHERE user_id = ?',
    )
      .bind(runnerA.user.id)
      .first<{ cnt: number }>();
    expect(Number(rewardRowsCount?.cnt ?? 0)).toBe(1);

    // 9. Week & map_version/rule_hash isolation: seed older week + different map_version rows and confirm /current excludes them
    const isoNow = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO sandstorm_weekly_scores
         (id, week_id, map_id, map_version, rule_hash, track, user_id, username, time_ms, splits_json, checkpoints_used, peak_speed, run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        'wk_old_week',
        '2025-W01',
        curBody.event.mapId,
        curBody.event.mapVersion,
        curBody.event.ruleHash,
        curBody.event.track,
        runnerB.user.id,
        '上期冠军',
        12_000,
        JSON.stringify(buildValidSplits(12_000, expectedCp)),
        expectedCp,
        500,
        'old_run',
        isoNow,
        isoNow,
      )
      .run();

    await env.DB.prepare(
      `INSERT INTO sandstorm_weekly_scores
         (id, week_id, map_id, map_version, rule_hash, track, user_id, username, time_ms, splits_json, checkpoints_used, peak_speed, run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        'wk_diff_ver',
        curBody.event.weekId,
        curBody.event.mapId,
        'legacy-v1.0',
        'deadbeefdeadbeef',
        curBody.event.track,
        runnerB.user.id,
        '旧版地图记录',
        11_000,
        JSON.stringify(buildValidSplits(11_000, expectedCp)),
        expectedCp,
        500,
        'old_ver_run',
        isoNow,
        isoNow,
      )
      .run();

    const afterCurRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/current`, {
      headers: { cookie: runnerA.cookies },
    });
    const afterCur = (await afterCurRes.json()) as {
      leaderboard: WeeklyScoreRow[];
      myBest: WeeklyScoreRow | null;
      rewardUnlocked: boolean;
    };
    expect(afterCur.leaderboard).toHaveLength(1);
    expect(afterCur.leaderboard[0]?.userId).toBe(runnerA.user.id);
    expect(afterCur.leaderboard[0]?.timeMs).toBe(21_200);
    expect(afterCur.myBest?.timeMs).toBe(21_200);
    expect(afterCur.rewardUnlocked).toBe(true);
  });

  it('supports custom room presets CRUD with 12-preset cap and cross-user isolation', async () => {
    const owner = await registerUser('preset_owner', '预设房主');
    const other = await registerUser('preset_other', '其他玩家');

    // Create 12 presets
    const createdIds: string[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/arena/presets`, {
        method: 'POST',
        headers: userHeaders(owner),
        body: JSON.stringify({
          name: `战术预设 ${i}`,
          config: {
            mode: i % 2 === 0 ? 'parkour' : 'elimination',
            mapId: i % 2 === 0 ? 'orbital' : 'dust',
            maxHumans: 6,
            botCount: 2,
            botDifficulty: 'veteran',
            roundsToWin: 5,
            targetKills: 25,
            coopMode: i % 2 === 0,
            mutators: i === 1 ? ['hsonly'] : [],
          },
        }),
      });
      expect(res.status).toBe(201);
      const data = (await res.json()) as { preset: ArenaRoomPresetRecord };
      expect(data.preset.name).toBe(`战术预设 ${i}`);
      createdIds.push(data.preset.id);
    }

    // 13th preset exceeds cap -> 409
    const overflowRes = await SELF.fetch(`${ORIGIN}/api/arena/presets`, {
      method: 'POST',
      headers: userHeaders(owner),
      body: JSON.stringify({
        name: '超限预设 13',
        config: {
          mode: 'elimination',
          mapId: 'dust',
          maxHumans: 4,
          botCount: 2,
          botDifficulty: 'veteran',
          roundsToWin: 5,
          targetKills: 25,
          coopMode: false,
        },
      }),
    });
    expect(overflowRes.status).toBe(409);

    // List presets
    const listRes = await SELF.fetch(`${ORIGIN}/api/arena/presets`, {
      headers: { cookie: owner.cookies },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { presets: ArenaRoomPresetRecord[] };
    expect(listBody.presets).toHaveLength(12);

    // Other user cannot delete owner's preset -> 404
    const crossDelRes = await SELF.fetch(`${ORIGIN}/api/arena/presets/${createdIds[0]}`, {
      method: 'DELETE',
      headers: userHeaders(other, false),
    });
    expect(crossDelRes.status).toBe(404);

    // Owner deletes preset -> 200
    const delRes = await SELF.fetch(`${ORIGIN}/api/arena/presets/${createdIds[0]}`, {
      method: 'DELETE',
      headers: userHeaders(owner, false),
    });
    expect(delRes.status).toBe(200);

    const listAfterRes = await SELF.fetch(`${ORIGIN}/api/arena/presets`, {
      headers: { cookie: owner.cookies },
    });
    const listAfterBody = (await listAfterRes.json()) as { presets: ArenaRoomPresetRecord[] };
    expect(listAfterBody.presets).toHaveLength(11);
  });

  it('validates friend room invites, emits game_invite notification, and reports expired_or_closed after room closes', async () => {
    const host = await registerUser('invite_host', '邀请房主');
    const friend = await registerUser('invite_friend', '好友队员');
    const stranger = await registerUser('invite_stranger', '陌生人');

    await makeUsersFriends(host.user.id, friend.user.id);

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '好友协作跑酷房',
        mode: 'parkour',
        mapId: 'orbital',
        coopMode: true,
        isPublic: false,
        maxHumans: 4,
        botCount: 0,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse & {
      room: { isRankedStandard?: boolean; coopMode?: boolean };
    };
    createdRoomCodes.push(created.code);
    expect(created.room.coopMode).toBe(true);
    expect(created.room.isRankedStandard).toBe(false);

    // Non-friend invite -> 403
    const strangerRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms/${created.code}/invite`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({ targetUserId: stranger.user.id }),
    });
    expect(strangerRes.status).toBe(403);

    // Accepted friend invite -> 201 + game_invite notification emitted
    const friendRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms/${created.code}/invite`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({ targetUserId: friend.user.id }),
    });
    expect(friendRes.status).toBe(201);
    const friendBody = (await friendRes.json()) as { invited: boolean; notificationId: string };
    expect(friendBody.invited).toBe(true);

    const notifRow = await env.DB.prepare(
      "SELECT kind, target_kind, target_id, actor_user_id FROM user_notifications WHERE user_id = ? AND kind = 'game_invite' LIMIT 1",
    )
      .bind(friend.user.id)
      .first<{ kind: string; target_kind: string; target_id: string; actor_user_id: string }>();
    expect(notifRow).toEqual({
      kind: 'game_invite',
      target_kind: 'arena_room',
      target_id: created.code,
      actor_user_id: host.user.id,
    });

    // Active room invite-status -> valid: true
    const activeStatusRes = await SELF.fetch(
      `${ORIGIN}/api/arena/rooms/${created.code}/invite-status`,
    );
    expect(activeStatusRes.status).toBe(200);
    const activeStatus = (await activeStatusRes.json()) as {
      valid: boolean;
      reason: string;
      room: { code: string } | null;
    };
    expect(activeStatus.valid).toBe(true);
    expect(activeStatus.reason).toBe('active');
    expect(activeStatus.room?.code).toBe(created.code);

    // Destroy room -> invite-status returns { valid: false, reason: 'expired_or_closed' } and invite returns 404
    const stub = env.ARENA_ROOM.getByName(`room:${created.code}`);
    await stub.fetch('https://arena.internal/destroy', { method: 'POST' });

    const closedStatusRes = await SELF.fetch(
      `${ORIGIN}/api/arena/rooms/${created.code}/invite-status`,
    );
    expect(closedStatusRes.status).toBe(200);
    const closedStatus = (await closedStatusRes.json()) as {
      valid: boolean;
      reason: string;
      room: unknown;
    };
    expect(closedStatus.valid).toBe(false);
    expect(closedStatus.reason).toBe('expired_or_closed');
    expect(closedStatus.room).toBeNull();

    const closedInviteRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms/${created.code}/invite`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({ targetUserId: friend.user.id }),
    });
    expect(closedInviteRes.status).toBe(404);
  });

  it('relays co-op checkpoints across friends, isolates non-standard/co-op matches from online_rating, and keeps reconnect settlement idempotent', async () => {
    const host = await registerUser('coop_host', '协作房主');
    const guest = await registerUser('coop_guest', '协作好友');
    const spec = await registerUser('coop_spec', '只读观战');

    // Create a custom preset with coopMode=true
    const presetRes = await SELF.fetch(`${ORIGIN}/api/arena/presets`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '双人星环协作',
        config: {
          mode: 'parkour',
          mapId: 'orbital',
          maxHumans: 4,
          botCount: 0,
          botDifficulty: 'veteran',
          roundsToWin: 5,
          targetKills: 25,
          coopMode: true,
        },
      }),
    });
    expect(presetRes.status).toBe(201);
    const { preset } = (await presetRes.json()) as { preset: ArenaRoomPresetRecord };

    // Create room from presetId -> must set is_ranked_standard = 0 & coop_mode = 1
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '双人星环试炼',
        presetId: preset.id,
        isPublic: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse & {
      room: { isRankedStandard?: boolean; presetId?: string; coopMode?: boolean };
    };
    createdRoomCodes.push(created.code);
    expect(created.room.isRankedStandard).toBe(false);
    expect(created.room.presetId).toBe(preset.id);
    expect(created.room.coopMode).toBe(true);

    // Check D1 arena_lobbies row has is_ranked_standard=0, coop_mode=1, preset_id=preset.id
    const lobbyRow = await env.DB.prepare(
      'SELECT is_ranked_standard, preset_id, coop_mode FROM arena_lobbies WHERE code = ?',
    )
      .bind(created.code)
      .first<{ is_ranked_standard: number; preset_id: string; coop_mode: number }>();
    expect(lobbyRow).toEqual({
      is_ranked_standard: 0,
      preset_id: preset.id,
      coop_mode: 1,
    });

    // Connect host, guest, and spectator
    const hostConn = await openRoomSocket(created.code, host, 'host');
    openSockets.push(hostConn.client);
    const archiveToken = String(hostConn.welcome.archiveToken || '');
    expect(archiveToken.length).toBeGreaterThanOrEqual(16);
    expect(hostConn.welcome.isRankedStandard).toBe(false);
    expect(hostConn.welcome.coopMode).toBe(true);

    const guestConn = await openRoomSocket(created.code, guest, 'guest');
    openSockets.push(guestConn.client);
    const guestPid = Number(guestConn.welcome.id);
    const reconnectToken = String(guestConn.welcome.reconnectToken || '');
    expect(guestConn.welcome.coopMode).toBe(true);

    const specConn = await openRoomSocket(created.code, spec, 'spec');
    openSockets.push(specConn.client);

    // Guest sends co-op checkpoint -> Host receives relayed coop_cp
    guestConn.client.sendRaw(
      JSON.stringify({ t: 'coop_cp', cpIndex: 4, total: 15, elapsedMs: 14_250 }),
    );
    const hostCpFrame = await hostConn.client.waitForFrame((f) => f.includes('"t":"coop_cp"'));
    const cpPayload = JSON.parse(hostCpFrame.slice(hostCpFrame.indexOf('|') + 1)) as {
      t: string;
      pid: number;
      cpIndex: number;
      total: number;
      elapsedMs: number;
    };
    expect(cpPayload.t).toBe('coop_cp');
    expect(cpPayload.pid).toBe(guestPid);
    expect(cpPayload.cpIndex).toBe(4);
    expect(cpPayload.total).toBe(15);
    expect(cpPayload.elapsedMs).toBe(14_250);

    // Spectator read-only guard MUST block coop_cp injection
    specConn.client.sendRaw(
      JSON.stringify({ t: 'coop_cp', cpIndex: 9, total: 15, elapsedMs: 9_000 }),
    );
    await new Promise((r) => setTimeout(r, 60));
    expect(hostConn.client.frames.some((f) => f.includes('"cpIndex":9'))).toBe(false);

    // Guest disconnects and reconnects with reconnectToken -> receives hydrated coopCheckpoints & preserves pid
    guestConn.client.close();
    await new Promise((r) => setTimeout(r, 80));
    const rejoinedConn = await openRoomSocket(created.code, guest, 'guest', reconnectToken);
    openSockets.push(rejoinedConn.client);
    expect(rejoinedConn.welcome.rejoined).toBe(true);
    expect(rejoinedConn.welcome.id).toBe(guestPid);
    const hydratedCps = rejoinedConn.welcome.coopCheckpoints as Array<{
      pid: number;
      cpIndex: number;
    }>;
    expect(hydratedCps.some((c) => c.pid === guestPid && c.cpIndex === 4)).toBe(true);

    // Capture initial ratings (default 1000) before match archive
    const matchPayload = {
      source: 'online',
      roomCode: created.code,
      archiveToken,
      clientMatchId: 'coop_match_idempotent_01',
      mode: 'parkour',
      mapId: 'orbital',
      winnerTeam: 'blue',
      scoreRed: 0,
      scoreBlue: 1,
      mvpName: host.user.displayName,
      mvpKills: 0,
      mvpDeaths: 0,
      mvpHeadshots: 0,
      durationMs: 42_000,
      playerCount: 2,
      botCount: 0,
      players: [
        {
          id: `pid_${hostConn.welcome.id}`,
          userId: host.user.id,
          name: host.user.displayName,
          team: 'blue',
          isBot: false,
          kills: 10,
          deaths: 2,
          assists: 1,
          headshots: 4,
          damage: 900,
          score: 120,
        },
        {
          id: `pid_${guestPid}`,
          userId: guest.user.id,
          name: guest.user.displayName,
          team: 'red',
          isBot: false,
          kills: 2,
          deaths: 10,
          assists: 0,
          headshots: 0,
          damage: 250,
          score: 30,
        },
      ],
    };

    const archive1Res = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify(matchPayload),
    });
    expect(archive1Res.status).toBe(201);
    const archive1 = (await archive1Res.json()) as {
      isRankedStandard: boolean;
      coopMode: boolean;
      match: { id: string };
    };
    expect(archive1.isRankedStandard).toBe(false);
    expect(archive1.coopMode).toBe(true);

    // Verify match WAS archived in history, but online_rating & career_online_json were NEVER altered!
    const hostProf = await env.DB.prepare(
      'SELECT online_rating, career_online_json FROM sandstorm_profiles WHERE user_id = ?',
    )
      .bind(host.user.id)
      .first<{ online_rating: number; career_online_json: string }>();
    expect(Number(hostProf?.online_rating ?? 1000)).toBe(1000);
    const onlineStats = JSON.parse(hostProf?.career_online_json || '{}') as { matches?: number };
    expect(onlineStats.matches ?? 0).toBe(0);

    const participantRows = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM arena_match_participants WHERE match_id = ?',
    )
      .bind(archive1.match.id)
      .first<{ cnt: number }>();
    expect(Number(participantRows?.cnt ?? 0)).toBe(2);

    // Reconnect retry with same clientMatchId -> 200 deduplicated=true, zero duplicate rows!
    const archive2Res = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify(matchPayload),
    });
    expect(archive2Res.status).toBe(200);
    const archive2 = (await archive2Res.json()) as { deduplicated?: boolean; match: { id: string } };
    expect(archive2.deduplicated).toBe(true);
    expect(archive2.match.id).toBe(archive1.match.id);

    const totalMatches = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM arena_matches WHERE id = ?',
    )
      .bind(archive1.match.id)
      .first<{ cnt: number }>();
    expect(Number(totalMatches?.cnt ?? 0)).toBe(1);

    // Contrast: standard room without preset/mutators/coop DOES update online_rating
    const stdRoomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '标准排位爆破房',
        mode: 'elimination',
        mapId: 'dust',
        isPublic: true,
        maxHumans: 4,
        botCount: 2,
      }),
    });
    expect(stdRoomRes.status).toBe(201);
    const stdCreated = (await stdRoomRes.json()) as ArenaCreateRoomResponse & {
      room: { isRankedStandard?: boolean };
    };
    createdRoomCodes.push(stdCreated.code);
    expect(stdCreated.room.isRankedStandard).toBe(true);

    const stdHostConn = await openRoomSocket(stdCreated.code, host, 'host');
    openSockets.push(stdHostConn.client);
    const stdToken = String(stdHostConn.welcome.archiveToken || '');
    const stdArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        ...matchPayload,
        roomCode: stdCreated.code,
        archiveToken: stdToken,
        clientMatchId: 'std_ranked_match_01',
        mode: 'elimination',
        mapId: 'dust',
        players: [
          {
            id: `pid_${stdHostConn.welcome.id}`,
            userId: host.user.id,
            name: host.user.displayName,
            team: 'blue',
            isBot: false,
            kills: 15,
            deaths: 3,
            assists: 2,
            headshots: 6,
            damage: 1400,
            score: 180,
          },
        ],
      }),
    });
    expect(stdArchiveRes.status).toBe(201);
    const stdProf = await env.DB.prepare(
      'SELECT online_rating FROM sandstorm_profiles WHERE user_id = ?',
    )
      .bind(host.user.id)
      .first<{ online_rating: number }>();
    expect(Number(stdProf?.online_rating ?? 1000)).toBeGreaterThan(1000);
  });
});
