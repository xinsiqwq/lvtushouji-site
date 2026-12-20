import { digestHex } from '../../src/server/middleware/security';
import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { applySchema, resetSchemaReadyForTests } from '../../src/server/db/schema';
import type { AppBindings } from '../../src/server/types';
import {
  SANDSTORM_CHARM_NONE,
  SANDSTORM_CHARMS,
  SANDSTORM_HONORS,
  SANDSTORM_KNIVES,
  SANDSTORM_MAPS,
  SANDSTORM_MODES,
  SANDSTORM_MUTATORS,
  SANDSTORM_ONLINE_MODES,
  SANDSTORM_SKINS,
  SANDSTORM_WEAPONS,
  clientModeToOnlineMode,
  computeEffectiveUnlockedItems,
  getWeaponMasteryTier,
  isItemUnlockedForUser,
  isValidOnlineMode,
  isValidParkourTrack,
  isValidSandstormCharm,
  isValidSandstormClientMode,
  isValidSandstormKnife,
  isValidSandstormMap,
  isValidSandstormMutator,
  isValidSandstormSkin,
  isValidSandstormWeapon,
  onlineModeToClientMode,
  sanitizeSandstormMutators,
} from '../../src/shared/sandstorm-catalog';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  AdminSandstormGrantResponse,
  AdminSandstormParkourListResponse,
  AdminSandstormRoomCloseResponse,
  AdminSandstormUsersResponse,
  ArenaCreateRoomResponse,
  ArenaRoomsListResponse,
  SandstormParkourLeaderboardResponse,
  SandstormParkourSubmitResponse,
  SandstormProfileResponse,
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
      password: 'sandstorm-v5-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const body = (await regRes.json()) as AccountRegisterResponse;
  return { cookies, csrfToken: body.csrfToken, user: body.user };
}

async function setupAdmin() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'sandstorm-v5-admin-password-2026' }),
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

async function regularScore(
  auth: { cookies: string; csrfToken: string },
  score: { mapId: string; track: string; timeMs: number; checkpointsUsed: number; peakSpeed: number },
  advance = true,
) {
  const { mapId, track, timeMs } = score;
  const start = await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour/start`, {
    method: 'POST', headers: authHeaders(auth), body: JSON.stringify({ mapId, track }),
  });
  expect(start.status).toBe(201);
  const { runToken } = await start.json() as { runToken: string };
  if (advance) {
    await env.DB.prepare("UPDATE sandstorm_weekly_runs SET started_at_ms = ? WHERE week_id = 'regular-v1' AND token_hash = ?")
      .bind(Date.now() - timeMs, await digestHex(runToken)).run();
  }
  const count = mapId === 'iwanna' ? 14 : 15;
  return { ...score, runToken, splitsMs: Array.from({ length: count }, (_, i) => Math.round((i + 1) * timeMs / count)) };
}

function authHeaders(auth: { cookies: string; csrfToken: string }, withJson = true) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

class WsRecorder {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  closed = false;
  private waiters: Array<(frame: string) => void> = [];
  private closeWaiters: Array<() => void> = [];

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
    ws.addEventListener('close', () => {
      this.closed = true;
      const pending = this.closeWaiters;
      this.closeWaiters = [];
      for (const fn of pending) fn();
    });
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  async waitForFrame(predicate: (frame: string) => boolean, timeoutMs = 5000): Promise<string> {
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

  async waitForClose(timeoutMs = 5000): Promise<void> {
    if (this.closed) return;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS close`));
      }, timeoutMs);
      this.closeWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  close(): void {
    try {
      this.ws.close(1000, 'v5-test-done');
    } catch {
      /* ignore */
    }
  }
}

/**
 * Pure reference evaluator matching SANDSTORM v5.0 HE Grenade capsule specification:
 * - Vertical capsule segment [pos.y + 0.1, pos.y + hullH - 0.1]
 * - Core d <= 1.6m: base 122, armorPen 0.88 (instant lethal vs 100HP/100AP)
 * - Outer 1.6m < d <= 8.0m: base = 110 * (1 - (d - 1.6) / 6.4), armorPen 0.75
 * - d > 8.0m: 0 damage
 */
function computeV5HeArmoredDamage(
  detonation: { x: number; y: number; z: number },
  targetPos: { x: number; y: number; z: number },
  hullH = 1.75,
  armor = 100,
): { dist: number; hpDamage: number } {
  const segMinY = targetPos.y + 0.1;
  const segMaxY = targetPos.y + hullH - 0.1;
  const clampedY = Math.min(segMaxY, Math.max(segMinY, detonation.y));
  const dist = Math.hypot(
    detonation.x - targetPos.x,
    detonation.y - clampedY,
    detonation.z - targetPos.z,
  );
  if (dist > 8.0) return { dist, hpDamage: 0 };
  const inCore = dist <= 1.6;
  const raw = inCore ? 122 : 110 * (1 - (dist - 1.6) / 6.4);
  const armorPen = inCore ? 0.88 : 0.75;
  const hpDamage = armor > 0 ? raw * armorPen : raw;
  return { dist, hpDamage };
}

describe('SANDSTORM v5.0 Shared Catalog & HE Curve Specification', () => {
  it('exports complete v5.0 canonical catalog counts, IDs, mode mappings, mutator sanitizer, mastery tiers, and unlock logic', () => {
    expect(SANDSTORM_WEAPONS).toHaveLength(32);
    expect(SANDSTORM_KNIVES).toHaveLength(6);
    expect(SANDSTORM_SKINS).toHaveLength(21);
    expect(SANDSTORM_CHARMS).toHaveLength(6);
    expect(SANDSTORM_CHARM_NONE).toBe('none');
    expect(SANDSTORM_MAPS).toHaveLength(10);
    expect(SANDSTORM_MODES).toHaveLength(10);
    expect(SANDSTORM_ONLINE_MODES).toHaveLength(9);
    expect(SANDSTORM_MUTATORS).toHaveLength(8);
    expect(SANDSTORM_HONORS.length).toBeGreaterThanOrEqual(6);

    // All 11 new weapons exist in canonical catalog
    for (const wid of [
      'm249',
      'negev',
      'vector',
      'aa12',
      'scar20',
      'barrett',
      'elite',
      'revolver',
      'm9',
      'katana',
      'tomahawk',
    ]) {
      expect(isValidSandstormWeapon(wid), `weapon ${wid}`).toBe(true);
    }
    expect(SANDSTORM_WEAPONS.find((w) => w.id === 'm4a4')?.price).toBe(3000);

    // All 6 equippable knives
    for (const kid of ['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk']) {
      expect(isValidSandstormKnife(kid), `knife ${kid}`).toBe(true);
    }

    // All 10 maps (5 existing + 4 flagship v5 maps + iwanna 3D troll parkour)
    for (const mid of ['dust', 'frost', 'harbor', 'mars', 'ship', 'skyline', 'biolab', 'orbital', 'citadel', 'iwanna']) {
      expect(isValidSandstormMap(mid), `map ${mid}`).toBe(true);
    }
    expect(isValidSandstormMap('pluto')).toBe(false);

    // All 10 client modes & 9 online modes + bidirectional mapping
    for (const cm of ['comp', 'wingman', 'tdm', 'ffa', 'armsrace', 'retake', 'range', 'zombie', 'parkour', 'knife_arena']) {
      expect(isValidSandstormClientMode(cm), `client mode ${cm}`).toBe(true);
    }
    for (const om of ['elimination', 'deathmatch', 'armsrace', 'retake', 'wingman', 'ffa', 'zombie', 'parkour', 'knife_arena']) {
      expect(isValidOnlineMode(om), `online mode ${om}`).toBe(true);
    }
    expect(clientModeToOnlineMode('comp')).toBe('elimination');
    expect(clientModeToOnlineMode('tdm')).toBe('deathmatch');
    expect(clientModeToOnlineMode('range')).toBeNull();
    expect(onlineModeToClientMode('elimination')).toBe('comp');
    expect(onlineModeToClientMode('deathmatch')).toBe('tdm');
    expect(onlineModeToClientMode('zombie')).toBe('zombie');
    expect(onlineModeToClientMode('parkour')).toBe('parkour');
    expect(onlineModeToClientMode('knife_arena')).toBe('knife_arena');

    // All 8 mutators + exclusive weapon group enforcement
    for (const mut of ['pistol', 'sniper', 'scout', 'hsonly', 'nadefest', 'vampire', 'bighead', 'randomgun']) {
      expect(isValidSandstormMutator(mut), `mutator ${mut}`).toBe(true);
    }
    expect(
      sanitizeSandstormMutators(['pistol', 'sniper', 'nadefest', 'vampire', 'bighead', 'randomgun', 'bogus', 'nadefest']),
    ).toEqual(['pistol', 'nadefest', 'vampire', 'bighead', 'randomgun']);

    // All 21 skins (9 legacy free + 5 carved PBR free + 3 honor animated + 1 admin animated + 3 AI PBR sci-fi free)
    for (const sid of [
      'default',
      'asiimov',
      'fade',
      'dragon',
      'doppler',
      'printstream',
      'cyber',
      'arctic',
      'gold',
      'case_hardened',
      'damascus',
      'oni_crimson',
      'desert_strike',
      'prismatic',
      'magma',
      'singularity',
      'biovenom',
      'royal_aurora',
      'mars_forge',
      'nebula_carbon',
      'orbital_white',
    ]) {
      expect(isValidSandstormSkin(sid), `skin ${sid}`).toBe(true);
    }
    expect(SANDSTORM_SKINS.filter((s) => s.unlockType === 'free')).toHaveLength(17);
    expect(SANDSTORM_SKINS.filter((s) => s.unlockType === 'honor')).toHaveLength(3);
    expect(SANDSTORM_SKINS.filter((s) => s.unlockType === 'admin')).toHaveLength(1);

    // All 6 charms + 'none'
    for (const cid of ['none', 'charm_karambit', 'charm_mars', 'charm_he', 'charm_dice', 'charm_virus', 'charm_crown']) {
      expect(isValidSandstormCharm(cid, true), `charm ${cid}`).toBe(true);
    }
    expect(isValidSandstormCharm('none', false)).toBe(false);
    expect(isValidParkourTrack('hardcore')).toBe(true);
    expect(isValidParkourTrack('autobhop')).toBe(true);
    expect(isValidParkourTrack('tas')).toBe(false);

    // Unlock rules: fresh user vs progression vs admin auto-unlock
    const freshUnlocks = computeEffectiveUnlockedItems({});
    expect(freshUnlocks.skins).toHaveLength(17);
    expect(freshUnlocks.skins).not.toContain('magma');
    expect(freshUnlocks.skins).not.toContain('royal_aurora');
    expect(freshUnlocks.charms).toHaveLength(4);
    expect(freshUnlocks.charms).not.toContain('charm_crown');

    expect(isItemUnlockedForUser('skin', 'singularity', { parkourBestMs: 42_500 })).toBe(true);
    expect(isItemUnlockedForUser('skin', 'magma', { weaponKills: { ak47: 300 } })).toBe(true);
    expect(isItemUnlockedForUser('skin', 'biovenom', { totalKills: 150 })).toBe(true);
    expect(isItemUnlockedForUser('charm', 'charm_virus', { totalKills: 100 })).toBe(true);
    expect(isItemUnlockedForUser('skin', 'royal_aurora', { totalXp: 35_000 })).toBe(true);

    const adminUnlocks = computeEffectiveUnlockedItems({ isAdmin: true });
    expect(adminUnlocks.skins).toHaveLength(21);
    expect(adminUnlocks.charms).toHaveLength(6);

    // Mastery tiers
    expect(getWeaponMasteryTier(0).id).toBe('none');
    expect(getWeaponMasteryTier(15).id).toBe('bronze');
    expect(getWeaponMasteryTier(50).id).toBe('silver');
    expect(getWeaponMasteryTier(150).id).toBe('gold');
    expect(getWeaponMasteryTier(300).id).toBe('master');
  });

  it('satisfies v5.0 HE grenade capsule damage curve (<=1.6m lethal vs full armor, 3m ~65, 5m ~38, >8m = 0)', () => {
    const target = { x: 0, y: 0, z: 0 };

    // At feet (0m horizontal, y=0.05) -> capsule distance <= 0.1m -> full-armor instant lethal >= 100
    const atFeet = computeV5HeArmoredDamage({ x: 0, y: 0.05, z: 0 }, target);
    expect(atFeet.dist).toBeLessThanOrEqual(0.1);
    expect(atFeet.hpDamage).toBeGreaterThanOrEqual(100);
    expect(atFeet.hpDamage).toBeCloseTo(107.36, 1);

    // Edge of lethal core (1.6m) -> still instant lethal >= 100
    const atCoreEdge = computeV5HeArmoredDamage({ x: 1.6, y: 0.5, z: 0 }, target);
    expect(atCoreEdge.dist).toBeCloseTo(1.6, 5);
    expect(atCoreEdge.hpDamage).toBeGreaterThanOrEqual(100);

    // 3.0m -> ~64.45 HP armored
    const at3m = computeV5HeArmoredDamage({ x: 3.0, y: 0.5, z: 0 }, target);
    expect(at3m.hpDamage).toBeGreaterThan(60);
    expect(at3m.hpDamage).toBeLessThan(70);

    // 5.0m -> ~38.67 HP armored
    const at5m = computeV5HeArmoredDamage({ x: 5.0, y: 0.5, z: 0 }, target);
    expect(at5m.hpDamage).toBeGreaterThan(34);
    expect(at5m.hpDamage).toBeLessThan(43);

    // > 8.0m -> 0 HP
    const at8_1m = computeV5HeArmoredDamage({ x: 8.1, y: 0.5, z: 0 }, target);
    expect(at8_1m.hpDamage).toBe(0);
  });
});

describe('SANDSTORM v5.0 D1 Migration 0009, Parkour API, Admin Governance & ArenaRoomDO v5 Sync', () => {
  const openSockets: WsRecorder[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await env.DB.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track ON sandstorm_parkour_scores(user_id, map_id, track)',
    ).run();
  });

  afterEach(async () => {
    for (const sock of openSockets.splice(0)) sock.close();
    await new Promise((r) => setTimeout(r, 60));
  });

  it('auto-migrates legacy sandstorm_profiles to schema v9 (0009), runs /api/sandstorm/parkour GET & POST leaderboard, and separates hardcore vs autobhop tracks', async () => {
    // 1. Simulate pre-v5 legacy DB missing unlocked_items_json, parkour_best_ms & sandstorm_parkour_scores
    await env.DB.batch([
      env.DB.prepare('DROP TABLE IF EXISTS sandstorm_parkour_scores'),
      env.DB.prepare('DROP TABLE IF EXISTS sandstorm_profiles'),
      env.DB.prepare(
        `CREATE TABLE sandstorm_profiles (
           user_id TEXT PRIMARY KEY,
           settings_json TEXT NOT NULL DEFAULT '{}',
           career_total_json TEXT NOT NULL DEFAULT '{}',
           career_online_json TEXT NOT NULL DEFAULT '{}',
           online_matches INTEGER NOT NULL DEFAULT 0,
           online_wins INTEGER NOT NULL DEFAULT 0,
           online_kills INTEGER NOT NULL DEFAULT 0,
           online_deaths INTEGER NOT NULL DEFAULT 0,
           online_headshots INTEGER NOT NULL DEFAULT 0,
           online_mvps INTEGER NOT NULL DEFAULT 0,
           online_rating INTEGER NOT NULL DEFAULT 1000,
           total_matches INTEGER NOT NULL DEFAULT 0,
           total_wins INTEGER NOT NULL DEFAULT 0,
           total_kills INTEGER NOT NULL DEFAULT 0,
           total_deaths INTEGER NOT NULL DEFAULT 0,
           total_headshots INTEGER NOT NULL DEFAULT 0,
           total_mvps INTEGER NOT NULL DEFAULT 0,
           total_xp INTEGER NOT NULL DEFAULT 0,
           medals_json TEXT NOT NULL DEFAULT '[]',
           updated_at TEXT NOT NULL
         )`,
      ),
    ]);
    resetSchemaReadyForTests();
    await applySchema(env.DB);
    await env.DB.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track ON sandstorm_parkour_scores(user_id, map_id, track)',
    ).run();

    const [profCols, parkourCols] = await env.DB.batch([
      env.DB.prepare('PRAGMA table_info(sandstorm_profiles)'),
      env.DB.prepare('PRAGMA table_info(sandstorm_parkour_scores)'),
    ]);
    const profColNames = (profCols.results as Array<{ name: string }>).map((c) => c.name);
    const pkColNames = (parkourCols.results as Array<{ name: string }>).map((c) => c.name);
    expect(profColNames).toContain('unlocked_items_json');
    expect(profColNames).toContain('parkour_best_ms');
    expect(pkColNames).toEqual(
      expect.arrayContaining([
        'id',
        'user_id',
        'username',
        'map_id',
        'track',
        'time_ms',
        'checkpoints_used',
        'peak_speed',
        'created_at',
      ]),
    );

    // 2. Unauth POST /api/sandstorm/parkour -> 401
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ mapId: 'orbital', track: 'hardcore', timeMs: 45_000 }),
        })
      ).status,
    ).toBe(401);

    const runnerA = await registerUser('pk_alice', '星环疾风');
    const runnerB = await registerUser('pk_bob', '滑翔宗师');

    // Invalid map / track / timeMs rejected with 400
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
          method: 'POST',
          headers: authHeaders(runnerA),
          body: JSON.stringify({ mapId: 'unknown_map', track: 'hardcore', timeMs: 45_000 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
          method: 'POST',
          headers: authHeaders(runnerA),
          body: JSON.stringify({ mapId: 'orbital', track: 'cheats', timeMs: 45_000 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
          method: 'POST',
          headers: authHeaders(runnerA),
          body: JSON.stringify({ mapId: 'orbital', track: 'hardcore', timeMs: 500 }),
        })
      ).status,
    ).toBe(400);

    const sample = { mapId: 'orbital', track: 'hardcore', timeMs: 54_320, checkpointsUsed: 2, peakSpeed: 742.5 };
    const post = (body: unknown, auth = runnerA) => SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
      method: 'POST', headers: authHeaders(auth), body: JSON.stringify(body),
    });
    expect((await post(sample)).status).toBe(403);
    const early = await regularScore(runnerA, sample, false);
    expect((await post(early)).status).toBe(409);
    const timed = await regularScore(runnerA, sample);
    expect((await post({ ...timed, splitsMs: [1, 2] })).status).toBe(400);
    expect((await post({ ...timed, splitsMs: timed.splitsMs.map(() => timed.timeMs) })).status).toBe(400);
    expect((await post(timed, runnerB)).status).toBe(409);
    expect((await post({ ...timed, track: 'autobhop' })).status).toBe(409);
    expect((await post({ ...timed, runToken: 'wrun_1234567890.' + 'a'.repeat(64) })).status).toBe(403);

    // 3. Runner A posts initial hardcore run -> 201, improved=true, rank=1, updates profile.parkourBestMs
    const sub1Res = await post(timed);
    expect(sub1Res.status).toBe(201);
    expect((await post(timed)).status).toBe(409);
    const sub1 = (await sub1Res.json()) as SandstormParkourSubmitResponse;
    expect(sub1.improved).toBe(true);
    expect(sub1.personalBestMs).toBe(54_320);
    expect(sub1.rank).toBe(1);
    expect(sub1.entry.mapId).toBe('orbital');
    expect(sub1.entry.track).toBe('hardcore');

    // Slower run does not overwrite PB (improved=false)
    const subSlowerRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
      method: 'POST',
      headers: authHeaders(runnerA),
      body: JSON.stringify(await regularScore(runnerA, {
        mapId: 'orbital',
        track: 'hardcore',
        timeMs: 61_000,
        checkpointsUsed: 5,
        peakSpeed: 650,
      })),
    });
    expect(subSlowerRes.status).toBe(201);
    const subSlower = (await subSlowerRes.json()) as SandstormParkourSubmitResponse;
    expect(subSlower.improved).toBe(false);
    expect(subSlower.personalBestMs).toBe(54_320);

    // Runner B beats Runner A on hardcore -> rank 1; Runner A also posts faster autobhop run
    const subBRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
      method: 'POST',
      headers: authHeaders(runnerB),
      body: JSON.stringify(await regularScore(runnerB, {
        mapId: 'orbital',
        track: 'hardcore',
        timeMs: 41_850,
        checkpointsUsed: 0,
        peakSpeed: 912.3,
      })),
    });
    expect(subBRes.status).toBe(201);
    const subB = (await subBRes.json()) as SandstormParkourSubmitResponse;
    expect(subB.improved).toBe(true);
    expect(subB.rank).toBe(1);

    const subAutoRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
      method: 'POST',
      headers: authHeaders(runnerA),
      body: JSON.stringify(await regularScore(runnerA, {
        mapId: 'orbital',
        track: 'autobhop',
        timeMs: 36_400,
        checkpointsUsed: 0,
        peakSpeed: 1088.4,
      })),
    });
    expect(subAutoRes.status).toBe(201);
    const subAuto = (await subAutoRes.json()) as SandstormParkourSubmitResponse;
    expect(subAuto.improved).toBe(true);
    expect(subAuto.personalBestMs).toBe(36_400);

    // 4. Public GET /api/sandstorm/parkour returns sorted entries per track
    const hcBoardRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/parkour?map=orbital&track=hardcore&limit=20`,
    );
    expect(hcBoardRes.status).toBe(200);
    const hcBoard = (await hcBoardRes.json()) as SandstormParkourLeaderboardResponse;
    expect(hcBoard.mapId).toBe('orbital');
    expect(hcBoard.track).toBe('hardcore');
    expect(hcBoard.entries.map((e) => e.userId)).toEqual([runnerB.user.id, runnerA.user.id]);
    expect(hcBoard.entries[0]?.timeMs).toBe(41_850);

    const autoBoardRes = await SELF.fetch(
      `${ORIGIN}/api/sandstorm/parkour?map=orbital&track=autobhop&limit=20`,
    );
    expect(autoBoardRes.status).toBe(200);
    const autoBoard = (await autoBoardRes.json()) as SandstormParkourLeaderboardResponse;
    expect(autoBoard.entries).toHaveLength(1);
    expect(autoBoard.entries[0]?.userId).toBe(runnerA.user.id);

    // Runner A's profile reflects parkourBestMs AND singularity honor skin unlock!
    const profARes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: runnerA.cookies },
    });
    expect(profARes.status).toBe(200);
    const profABody = (await profARes.json()) as SandstormProfileResponse;
    expect(profABody.profile.parkourBestMs).toBe(36_400);
    expect(profABody.effectiveUnlocked.skins).toContain('singularity');
  });

  it('supports /api/admin/sandstorm/users, /grant (grant/revoke/grant_all/revoke_all), admin auto-unlock, /parkour moderation, and /rooms/:code/close', async () => {
    // 0. Admin routes reject unauthenticated calls with 401
    expect((await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/users`)).status).toBe(401);
    expect((await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/parkour`)).status).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ userId: 'u_none', action: 'grant_all' }),
        })
      ).status,
    ).toBe(401);

    const admin = await setupAdmin();
    const player = await registerUser('ss_v5_target', '星际特勤甲');
    const adminAccount = await registerUser('ss_v5_boss', '最高指挥官');

    // Promote adminAccount to role='admin' to test admin auto-unlock
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?")
      .bind(adminAccount.user.id)
      .run();

    // 1. Admin account automatically unlocks ALL 21 skins + ALL 6 charms via GET /api/sandstorm/profile
    const bossProfileRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: adminAccount.cookies },
    });
    expect(bossProfileRes.status).toBe(200);
    const bossProfile = (await bossProfileRes.json()) as SandstormProfileResponse;
    expect(bossProfile.isAdmin).toBe(true);
    expect(bossProfile.effectiveUnlocked.skins).toHaveLength(21);
    expect(bossProfile.effectiveUnlocked.charms).toHaveLength(6);
    expect(bossProfile.effectiveUnlocked.skins).toContain('royal_aurora');
    expect(bossProfile.effectiveUnlocked.charms).toContain('charm_crown');
    // Raw unlockedItems remains clean
    expect(bossProfile.profile.unlockedItems?.skins).toEqual([]);

    // 2. Regular player initially does NOT have admin-exclusive cosmetics
    const initPlayerRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: player.cookies },
    });
    expect(initPlayerRes.status).toBe(200);
    const initPlayer = (await initPlayerRes.json()) as SandstormProfileResponse;
    expect(initPlayer.isAdmin).toBe(false);
    expect(initPlayer.effectiveUnlocked.skins).not.toContain('royal_aurora');
    expect(initPlayer.effectiveUnlocked.charms).not.toContain('charm_crown');

    // 3. GET /api/admin/sandstorm/users?q= finds registered user
    const searchRes = await SELF.fetch(
      `${ORIGIN}/api/admin/sandstorm/users?q=${encodeURIComponent('ss_v5_target')}&limit=10`,
      { headers: authHeaders(admin, false) },
    );
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as AdminSandstormUsersResponse;
    expect(searchBody.total).toBe(1);
    expect(searchBody.users[0]?.userId).toBe(player.user.id);

    // 4. POST /api/admin/sandstorm/grant -> grant specific skin/charm/honor
    const grantRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        userId: player.user.id,
        action: 'grant',
        skins: ['royal_aurora', 'magma'],
        charms: ['charm_crown'],
        honors: ['founder_vanguard'],
      }),
    });
    expect(grantRes.status).toBe(200);
    const granted = (await grantRes.json()) as AdminSandstormGrantResponse;
    expect(granted.ok).toBe(true);
    expect(granted.unlockedItems.skins).toEqual(expect.arrayContaining(['royal_aurora', 'magma']));
    expect(granted.unlockedItems.charms).toContain('charm_crown');
    expect(granted.unlockedItems.honors).toContain('founder_vanguard');
    expect(granted.effectiveUnlocked.skins).toEqual(
      expect.arrayContaining(['royal_aurora', 'magma']),
    );
    expect(granted.effectiveUnlocked.charms).toContain('charm_crown');

    // Confirm player profile reflects grant immediately & accepts v5 settings (wear, charm, weaponCharms, loadout)
    const putV5Res = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(player),
      body: JSON.stringify({
        settings: {
          knife: 'katana',
          charm: 'charm_crown',
          wear: 0.22,
          weaponWear: { barrett: 0.05, ak47: 0.99 },
          weaponCharms: { barrett: 'charm_crown', ak47: 'charm_he' },
          skins: { barrett: 'royal_aurora', katana: 'oni_crimson' },
          loadout: { CT: { primary: 'scar20', secondary: 'revolver' } },
          parkourTrack: 'autobhop',
          autoFullscreen: true,
          killcamEnabled: true,
          mutators: ['nadefest', 'vampire', 'bighead', 'randomgun'],
        },
      }),
    });
    expect(putV5Res.status).toBe(200);
    const profAfterV5 = (await putV5Res.json()) as SandstormProfileResponse;
    expect(profAfterV5.effectiveUnlocked.skins).toContain('royal_aurora');
    expect(profAfterV5.profile.settings.knife).toBe('katana');
    expect(profAfterV5.profile.settings.charm).toBe('charm_crown');
    expect(profAfterV5.profile.settings.wear).toBe(0.22);
    expect((profAfterV5.profile.settings.weaponWear as Record<string, number>)?.ak47).toBe(0.75);
    expect(profAfterV5.profile.settings.mutators).toEqual([
      'nadefest',
      'vampire',
      'bighead',
      'randomgun',
    ]);

    // 5. Revoke single skin -> magma removed, royal_aurora stays
    const revokeRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        userId: player.user.id,
        action: 'revoke',
        skins: ['magma'],
      }),
    });
    expect(revokeRes.status).toBe(200);
    const revoked = (await revokeRes.json()) as AdminSandstormGrantResponse;
    expect(revoked.unlockedItems.skins).not.toContain('magma');
    expect(revoked.unlockedItems.skins).toContain('royal_aurora');

    // 6. grant_all -> unlocks all 21 skins + all 6 charms + all 6 honors
    const grantAllRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ userId: player.user.id, action: 'grant_all' }),
    });
    expect(grantAllRes.status).toBe(200);
    const grantedAll = (await grantAllRes.json()) as AdminSandstormGrantResponse;
    expect(grantedAll.effectiveUnlocked.skins).toHaveLength(21);
    expect(grantedAll.effectiveUnlocked.charms).toHaveLength(6);
    expect(grantedAll.unlockedItems.honors).toHaveLength(6);

    // 7. revoke_all -> clears all adminGranted cosmetics
    const revokeAllRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ userId: player.user.id, action: 'revoke_all' }),
    });
    expect(revokeAllRes.status).toBe(200);
    const revokedAll = (await revokeAllRes.json()) as AdminSandstormGrantResponse;
    expect(revokedAll.unlockedItems.adminGranted?.skins).toEqual([]);
    expect(revokedAll.effectiveUnlocked.skins).not.toContain('royal_aurora');
    expect(revokedAll.effectiveUnlocked.charms).not.toContain('charm_crown');

    // 8. Admin Parkour moderation: list & delete score, recomputing profile.parkourBestMs
    const pkSubRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
      method: 'POST',
      headers: authHeaders(player),
      body: JSON.stringify(await regularScore(player, {
        mapId: 'orbital',
        track: 'hardcore',
        timeMs: 39_500,
        checkpointsUsed: 1,
        peakSpeed: 880,
      })),
    });
    expect(pkSubRes.status).toBe(201);
    const pkSubmitted = (await pkSubRes.json()) as SandstormParkourSubmitResponse;

    const adminPkListRes = await SELF.fetch(
      `${ORIGIN}/api/admin/sandstorm/parkour?map=orbital&track=hardcore`,
      { headers: authHeaders(admin, false) },
    );
    expect(adminPkListRes.status).toBe(200);
    const adminPkList = (await adminPkListRes.json()) as AdminSandstormParkourListResponse;
    expect(adminPkList.entries.some((e) => e.id === pkSubmitted.entry.id)).toBe(true);

    const adminPkDelRes = await SELF.fetch(
      `${ORIGIN}/api/admin/sandstorm/parkour/${pkSubmitted.entry.id}`,
      { method: 'DELETE', headers: authHeaders(admin, false) },
    );
    expect(adminPkDelRes.status).toBe(200);

    const profAfterPkDel = (await (
      await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, { headers: { cookie: player.cookies } })
    ).json()) as SandstormProfileResponse;
    expect(profAfterPkDel.profile.parkourBestMs).toBe(0);

    // 9. POST /api/admin/sandstorm/rooms/:code/close closes active DO room and disconnects WS
    const roomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: authHeaders(player),
      body: JSON.stringify({
        name: '管理员关房测试',
        mode: 'zombie',
        mapId: 'biolab',
        mutators: ['nadefest'],
        isPublic: true,
      }),
    });
    expect(roomRes.status).toBe(201);
    const room = (await roomRes.json()) as ArenaCreateRoomResponse;

    const wsRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${room.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: player.cookies },
    });
    expect(wsRes.status).toBe(101);
    const hostSock = new WsRecorder(wsRes.webSocket!);
    openSockets.push(hostSock);
    hostSock.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '星际特勤甲' }));
    await hostSock.waitForFrame((f) => f.includes('"t":"welcome"'));

    const closeRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/rooms/${room.code}/close`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ reason: '巡检清场关闭' }),
    });
    expect(closeRes.status).toBe(200);
    const closedBody = (await closeRes.json()) as AdminSandstormRoomCloseResponse;
    expect(closedBody).toEqual({ ok: true, code: room.code });
    await hostSock.waitForFrame((f) => f.includes('巡检清场关闭'));
    await hostSock.waitForClose();

    const roomsAfter = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms`)
    ).json()) as ArenaRoomsListResponse;
    expect(roomsAfter.rooms.some((r) => r.code === room.code)).toBe(false);
  });

  it('validates ArenaRoomDO v5 maps (skyline/biolab/orbital/citadel), modes (zombie/parkour/knife_arena), mutators, destructible breakables sync, and zombie state with zero D1 writes', async () => {
    const hostUser = await registerUser('do_v5_host', '生化指挥官');
    const guest1User = await registerUser('do_v5_g1', '破窗先锋');
    const lateGuestUser = await registerUser('do_v5_late', '中途支援');

    // 1. Verify all 4 new maps & 3 new modes create cleanly via POST /api/arena/rooms
    const combos: Array<{ mapId: string; mode: string; mutators: string[] }> = [
      { mapId: 'skyline', mode: 'elimination', mutators: ['nadefest', 'vampire'] },
      { mapId: 'biolab', mode: 'zombie', mutators: ['bighead'] },
      { mapId: 'orbital', mode: 'parkour', mutators: [] },
      { mapId: 'citadel', mode: 'knife_arena', mutators: ['vampire', 'randomgun'] },
    ];
    let zombieRoomCode = '';
    for (const combo of combos) {
      const res = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: authHeaders(hostUser),
        body: JSON.stringify({
          name: `v5-${combo.mapId}-${combo.mode}`,
          mode: combo.mode,
          mapId: combo.mapId,
          mutators: combo.mutators,
          isPublic: true,
        }),
      });
      expect(res.status, `${combo.mapId}/${combo.mode}`).toBe(201);
      const body = (await res.json()) as ArenaCreateRoomResponse;
      expect(body.room.mapId).toBe(combo.mapId);
      expect(body.room.mode).toBe(combo.mode);
      expect(body.room.mutators ?? []).toEqual(combo.mutators);
      if (combo.mode === 'zombie') zombieRoomCode = body.code;
    }

    // 2. Connect Host & Guest 1 to the Biolab Zombie room and verify breakables + zombie state sync
    const wsHostRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${zombieRoomCode}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: hostUser.cookies },
    });
    const wsG1Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${zombieRoomCode}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: guest1User.cookies },
    });
    expect(wsHostRes.status).toBe(101);
    expect(wsG1Res.status).toBe(101);
    const host = new WsRecorder(wsHostRes.webSocket!);
    const guest1 = new WsRecorder(wsG1Res.webSocket!);
    openSockets.push(host, guest1);

    host.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '生化指挥官' }));
    const hostWelcome = JSON.parse(
      (await host.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; mutators?: string[]; brokenDestructibles?: string[] };
    expect(hostWelcome.mutators).toEqual(['bighead']);
    expect(hostWelcome.brokenDestructibles).toEqual([]);

    guest1.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '破窗先锋' }));
    const g1Welcome = JSON.parse(
      (await guest1.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number };
    await host.waitForFrame((f) => f.includes('"t":"join"'));

    // Start match in zombie mode on biolab with v5 mutators
    host.sendRaw(
      '*|' +
        JSON.stringify({
          t: 'start',
          opts: {
            mode: 'zombie',
            map: 'biolab',
            mutators: ['nadefest', 'vampire', 'bighead', 'randomgun'],
          },
        }),
    );
    await guest1.waitForFrame((f) => f.includes('"t":"start"') && f.includes('"map":"biolab"'));
    await new Promise((r) => setTimeout(r, 80));

    const lobbyBeforeEvents = await env.DB.prepare(
      'SELECT updated_at FROM arena_lobbies WHERE code = ?',
    )
      .bind(zombieRoomCode)
      .first<{ updated_at: string }>();

    // Host broadcasts breakable shatter + zombie infection + supply drop + hero transform
    host.sendRaw('*|' + JSON.stringify({ t: 'breakable_break', id: 'biolab_cage_glass_1' }));
    host.sendRaw(
      '*|' + JSON.stringify({ t: 'breakable_hit', id: 'biolab_vent_2', broken: true }),
    );
    host.sendRaw('*|' + JSON.stringify({ t: 'zombie_infect', pid: g1Welcome.id }));
    host.sendRaw(
      '*|' + JSON.stringify({ t: 'zombie_supply', id: 'drop_1', x: 4.5, y: 2.0, z: -6.25, active: true }),
    );
    host.sendRaw('*|' + JSON.stringify({ t: 'zombie_hero', pid: hostWelcome.id }));

    await guest1.waitForFrame((f) => f.includes('"t":"breakable_break"') && f.includes('biolab_cage_glass_1'));
    await guest1.waitForFrame((f) => f.includes('"t":"zombie_hero"'));

    // ZERO D1 writes during gameplay breakable/zombie events!
    const lobbyAfterEvents = await env.DB.prepare(
      'SELECT updated_at FROM arena_lobbies WHERE code = ?',
    )
      .bind(zombieRoomCode)
      .first<{ updated_at: string }>();
    expect(lobbyAfterEvents?.updated_at).toBe(lobbyBeforeEvents?.updated_at);

    // Late-joining guest receives brokenDestructibles + zombieState + updated mutators in welcome!
    const wsLateRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${zombieRoomCode}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: lateGuestUser.cookies },
    });
    expect(wsLateRes.status).toBe(101);
    const lateGuest = new WsRecorder(wsLateRes.webSocket!);
    openSockets.push(lateGuest);

    lateGuest.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: '中途支援',
        weapon: 'barrett',
        knife: 'katana',
        skin: 'royal_aurora',
        charm: 'charm_crown',
      }),
    );
    const lateWelcome = JSON.parse(
      (await lateGuest.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
    ) as {
      mutators: string[];
      brokenDestructibles: string[];
      zombieState: {
        infectedPids: number[];
        heroPids: number[];
        supplyDrop: { id: string; active: boolean } | null;
      };
    };
    expect(lateWelcome.mutators).toEqual(['nadefest', 'vampire', 'bighead', 'randomgun']);
    expect(lateWelcome.brokenDestructibles).toEqual(
      expect.arrayContaining(['biolab_cage_glass_1', 'biolab_vent_2']),
    );
    expect(lateWelcome.zombieState.infectedPids).toContain(g1Welcome.id);
    expect(lateWelcome.zombieState.heroPids).toContain(hostWelcome.id);
    expect(lateWelcome.zombieState.supplyDrop?.id).toBe('drop_1');

    // DO /status reflects brokenDestructibles and zombieState
    const roomStub = (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${zombieRoomCode}`);
    const statusBody = (await (
      await roomStub.fetch('https://arena.internal/status')
    ).json()) as {
      room: { mutators?: string[]; mapId: string; mode: string };
      brokenDestructibles: string[];
      zombieState: { infectedPids: number[]; heroPids: number[]; supplyDrop: { id: string } | null };
    };
    expect(statusBody.room.mapId).toBe('biolab');
    expect(statusBody.room.mode).toBe('zombie');
    expect(statusBody.brokenDestructibles).toEqual(
      expect.arrayContaining(['biolab_cage_glass_1', 'biolab_vent_2']),
    );
    expect(statusBody.zombieState.infectedPids).toContain(g1Welcome.id);

    // round_start resets brokenDestructibles & zombieState cleanly
    host.sendRaw('*|' + JSON.stringify({ t: 'round_start' }));
    await lateGuest.waitForFrame((f) => f.includes('"t":"round_start"'));
    const statusAfterReset = (await (
      await roomStub.fetch('https://arena.internal/status')
    ).json()) as { brokenDestructibles: string[] };
    expect(statusAfterReset.brokenDestructibles).toEqual([]);
  });

  it('enforces server cosmetic entitlements and blocks client-forged stattrak unlocks on PUT /profile, POST /sync, and admin revoke', async () => {
    const admin = await setupAdmin();
    const attacker = await registerUser('ss_v5_entitle', '权限测试员');

    // 1. Ordinary user tries to equip admin-exclusive cosmetics & forge stattrak kills via PUT /api/sandstorm/profile
    const forgePutRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(attacker),
      body: JSON.stringify({
        settings: {
          charm: 'charm_crown',
          skins: { ak47: 'royal_aurora', awp: 'magma', m4a4: 'mars_forge' },
          weaponCharms: { ak47: 'charm_crown', m4a4: 'charm_karambit' },
          stattrak: { ak47: 9999, awp: 9999, m4a4: 9999, deagle: 9999, usp: 9999 },
          weaponKills: { ak47: 9999 },
        },
      }),
    });
    expect(forgePutRes.status).toBe(200);
    const forgePut = (await forgePutRes.json()) as SandstormProfileResponse;
    expect(forgePut.effectiveUnlocked.skins).not.toContain('royal_aurora');
    expect(forgePut.effectiveUnlocked.skins).not.toContain('magma');
    expect(forgePut.effectiveUnlocked.charms).not.toContain('charm_crown');
    expect(forgePut.effectiveUnlocked.honors).not.toContain('arsenal_master');
    expect(forgePut.profile.settings.charm).toBe('none');
    expect(forgePut.profile.settings.skins).toEqual({ m4a4: 'mars_forge' });
    expect(forgePut.profile.settings.weaponCharms).toEqual({ m4a4: 'charm_karambit' });

    // 2. Ordinary user tries the same bypass via POST /api/sandstorm/sync
    const forgeSyncRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/sync`, {
      method: 'POST',
      headers: authHeaders(attacker),
      body: JSON.stringify({
        settings: {
          charm: 'charm_crown',
          skins: { ak47: 'royal_aurora', deagle: 'orbital_white' },
          weaponCharms: { ak47: 'charm_crown', deagle: 'charm_mars' },
          stattrak: { deagle: 5000 },
        },
      }),
    });
    expect(forgeSyncRes.status).toBe(200);
    const forgeSync = (await forgeSyncRes.json()) as {
      profile: SandstormProfileResponse['profile'];
      effectiveUnlocked: SandstormProfileResponse['effectiveUnlocked'];
    };
    expect(forgeSync.effectiveUnlocked.skins).not.toContain('royal_aurora');
    expect(forgeSync.effectiveUnlocked.skins).not.toContain('magma');
    expect(forgeSync.profile.settings.charm).toBe('none');
    expect(forgeSync.profile.settings.skins).toEqual({ m4a4: 'mars_forge', deagle: 'orbital_white' });
    expect(forgeSync.profile.settings.weaponCharms).toEqual({
      m4a4: 'charm_karambit',
      deagle: 'charm_mars',
    });

    // 3. Admin grants royal_aurora + charm_crown -> user equips them -> admin revokes -> GET strips revoked items
    const grantRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        userId: attacker.user.id,
        action: 'grant',
        skins: ['royal_aurora'],
        charms: ['charm_crown'],
      }),
    });
    expect(grantRes.status).toBe(200);

    const equipGrantedRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      method: 'PUT',
      headers: authHeaders(attacker),
      body: JSON.stringify({
        settings: {
          charm: 'charm_crown',
          skins: { ak47: 'royal_aurora', m4a4: 'mars_forge' },
          weaponCharms: { ak47: 'charm_crown', m4a4: 'charm_karambit' },
        },
      }),
    });
    expect(equipGrantedRes.status).toBe(200);
    const equipGranted = (await equipGrantedRes.json()) as SandstormProfileResponse;
    expect(equipGranted.profile.settings.charm).toBe('charm_crown');
    expect((equipGranted.profile.settings.skins as Record<string, string>)?.ak47).toBe('royal_aurora');

    const revokeRes = await SELF.fetch(`${ORIGIN}/api/admin/sandstorm/grant`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        userId: attacker.user.id,
        action: 'revoke_all',
      }),
    });
    expect(revokeRes.status).toBe(200);

    const afterRevokeRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: attacker.cookies },
    });
    expect(afterRevokeRes.status).toBe(200);
    const afterRevoke = (await afterRevokeRes.json()) as SandstormProfileResponse;
    expect(afterRevoke.profile.settings.charm).toBe('none');
    expect(afterRevoke.profile.settings.skins).toEqual({ m4a4: 'mars_forge' });
    expect(afterRevoke.profile.settings.weaponCharms).toEqual({ m4a4: 'charm_karambit' });

    const meAfterRevokeRes = await SELF.fetch(`${ORIGIN}/api/account/me`, {
      headers: { cookie: attacker.cookies },
    });
    expect(meAfterRevokeRes.status).toBe(200);
    const meAfterRevoke = (await meAfterRevokeRes.json()) as {
      sandstormProfile: SandstormProfileResponse['profile'] | null;
    };
    expect(meAfterRevoke.sandstormProfile?.settings.charm).toBe('none');
    expect(meAfterRevoke.sandstormProfile?.settings.skins).toEqual({ m4a4: 'mars_forge' });
    expect(meAfterRevoke.sandstormProfile?.settings.weaponCharms).toEqual({ m4a4: 'charm_karambit' });
  });

  it('B08: restricts parkour endpoints to orbital/iwanna and atomically keeps fastest score under concurrent UPSERT', async () => {
    await env.DB.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_sandstorm_parkour_user_map_track ON sandstorm_parkour_scores(user_id, map_id, track)',
    ).run();

    const runner = await registerUser('b08_runner', '并发身法王');

    // Non-parkour maps rejected on both GET and POST with 400
    for (const nonParkourMap of ['dust', 'mars', 'biolab', 'citadel', 'skyline']) {
      expect(
        (await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour?map=${nonParkourMap}&track=hardcore`))
          .status,
      ).toBe(400);
      expect(
        (
          await SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
            method: 'POST',
            headers: authHeaders(runner),
            body: JSON.stringify({ mapId: nonParkourMap, track: 'hardcore', timeMs: 45_000 }),
          })
        ).status,
      ).toBe(400);
    }

    // Both valid parkour maps (orbital & iwanna) work; concurrent 65s & 67s submissions keep strictly 1 row at 65s
    const [res67, res65] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
        method: 'POST',
        headers: authHeaders(runner),
        body: JSON.stringify(await regularScore(runner, {
          mapId: 'iwanna',
          track: 'hardcore',
          timeMs: 67_000,
          checkpointsUsed: 3,
          peakSpeed: 720,
        })),
      }),
      SELF.fetch(`${ORIGIN}/api/sandstorm/parkour`, {
        method: 'POST',
        headers: authHeaders(runner),
        body: JSON.stringify(await regularScore(runner, {
          mapId: 'iwanna',
          track: 'hardcore',
          timeMs: 65_000,
          checkpointsUsed: 1,
          peakSpeed: 840,
        })),
      }),
    ]);
    expect(res67.status).toBe(201);
    expect(res65.status).toBe(201);

    const rows = await env.DB.prepare(
      "SELECT time_ms FROM sandstorm_parkour_scores WHERE user_id = ? AND map_id = 'iwanna' AND track = 'hardcore'",
    )
      .bind(runner.user.id)
      .all<{ time_ms: number }>();
    expect(rows.results).toHaveLength(1);
    expect(Number(rows.results[0]?.time_ms)).toBe(65_000);

    const profRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/profile`, {
      headers: { cookie: runner.cookies },
    });
    expect(profRes.status).toBe(200);
    const prof = (await profRes.json()) as SandstormProfileResponse;
    expect(prof.profile.parkourBestMs).toBe(65_000);
  });
});
