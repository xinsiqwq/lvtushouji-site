import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import type { AppBindings } from '../../src/server/types';
import { SANDSTORM_KIT_VERSION } from '../../src/shared/sandstorm-catalog';
import type { AccountSessionUser, ArenaCreateRoomResponse } from '../../src/shared/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const encoder = new TextEncoder();

interface AuthedUser {
  cookies: string;
  csrfToken: string;
  user: AccountSessionUser;
}

interface InternalArenaRoomDO {
  sqliteInitialized: boolean;
  meta: {
    code: string;
    createdAt: string;
    expiresAt: number;
  } | null;
  idleReclaimAt: number;
  deferredLobbySyncAt: number;
  hostGraceUntil: number;
  alarm(): Promise<void>;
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
      password: 'sandstorm-ttl-test-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

function userHeaders(auth: AuthedUser): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    'content-type': 'application/json',
  };
}

class WsRecorder {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  closeEvent: { code: number; reason: string } | null = null;
  private waiters: Array<(frame: string) => void> = [];
  private closeWaiters: Array<(ev: { code: number; reason: string }) => void> = [];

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
    ws.addEventListener('close', (evt) => {
      this.closeEvent = { code: evt.code, reason: evt.reason };
      const pending = this.closeWaiters;
      this.closeWaiters = [];
      for (const fn of pending) fn(this.closeEvent);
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

  async waitForClose(timeoutMs = 4000): Promise<{ code: number; reason: string }> {
    if (this.closeEvent) return this.closeEvent;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS close`));
      }, timeoutMs);
      this.closeWaiters.push((ev) => {
        clearTimeout(timer);
        resolve(ev);
      });
    });
  }

  close(code = 1000, reason = 'test_done'): void {
    try {
      this.ws.close(code, reason);
    } catch {
      /* ignore */
    }
  }
}

async function createRoom(host: AuthedUser, name = 'TTL Test Room'): Promise<ArenaCreateRoomResponse> {
  const res = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
    method: 'POST',
    headers: userHeaders(host),
    body: JSON.stringify({
      name,
      mode: 'comp',
      mapId: 'dust',
      isPublic: true,
      maxHumans: 6,
      botCount: 0,
      roundsToWin: 5,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as ArenaCreateRoomResponse;
}

async function openSandstormWs(
  roomCode: string,
  auth: AuthedUser,
  role: 'host' | 'guest' | 'spec',
  name: string,
): Promise<WsRecorder> {
  const url = `${ORIGIN}/api/arena/ws?room=${roomCode}&role=${role}`;
  const res = await SELF.fetch(url, {
    headers: {
      upgrade: 'websocket',
      origin: ORIGIN,
      cookie: auth.cookies,
    },
  });
  expect(res.status).toBe(101);
  const recorder = new WsRecorder(res.webSocket!);
  recorder.sendRaw(
    JSON.stringify({
      t: 'hello',
      role,
      name,
      kitVersion: SANDSTORM_KIT_VERSION,
    }),
  );
  await recorder.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'));
  return recorder;
}

function getRoomStub(code: string) {
  return (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${code.toUpperCase()}`);
}

describe('ArenaRoomDO rolling TTL and idleReclaimAt timeout safety', () => {
  const openSockets: WsRecorder[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await env.DB.prepare('DELETE FROM arena_lobbies').run();
    await env.DB.prepare('DELETE FROM arena_matches').run();
  });

  afterEach(() => {
    while (openSockets.length > 0) {
      openSockets.pop()?.close();
    }
  });

  it('extends rolling 30m TTL for active rooms on alarm() and enforces the 6-hour hard ceiling', async () => {
    const hostUser = await registerUser('ttl_host_1', 'TtlHost1');
    const guestUser = await registerUser('ttl_guest_1', 'TtlGuest1');
    const created = await createRoom(hostUser, 'Active Rolling Room');
    const stub = getRoomStub(created.code);

    const hostWs = await openSandstormWs(created.code, hostUser, 'host', 'TtlHost1');
    openSockets.push(hostWs);
    const guestWs = await openSandstormWs(created.code, guestUser, 'guest', 'TtlGuest1');
    openSockets.push(guestWs);

    // Backdate D1 lobby updated_at so we can verify syncSandstormLobbyToD1() refreshes it
    const staleLobbyTs = '2026-01-01T00:00:00.000Z';
    await env.DB.prepare('UPDATE arena_lobbies SET updated_at = ? WHERE code = ?')
      .bind(staleLobbyTs, created.code)
      .run();

    // Simulate active room crossing initial 30-minute expiresAt while created_at is only 30m old (< 6h hard cap)
    const beforeAlarm = Date.now();
    const expiredAt = beforeAlarm - 1_000;
    const recentCreatedAt = new Date(beforeAlarm - 30 * 60 * 1000).toISOString();

    const extendedResult = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      state.storage.sql.exec(
        'UPDATE room_meta SET created_at = ?, expires_at = ? WHERE id = 1',
        recentCreatedAt,
        expiredAt,
      );
      if (room.meta) {
        room.meta.createdAt = recentCreatedAt;
        room.meta.expiresAt = expiredAt;
      }

      await room.alarm();

      const row = state.storage.sql
        .exec<{ expires_at: number }>('SELECT expires_at FROM room_meta WHERE id = 1')
        .toArray()[0];
      const stateRow = state.storage.sql
        .exec<{ idle_reclaim_at: number }>('SELECT idle_reclaim_at FROM sandstorm_state WHERE id = 1')
        .toArray()[0];
      return {
        metaExpiresAt: room.meta?.expiresAt ?? 0,
        sqlExpiresAt: Number(row?.expires_at ?? 0),
        idleReclaimAt: Number(stateRow?.idle_reclaim_at ?? -1),
        nextAlarm: await state.storage.getAlarm(),
      };
    });

    // Room must remain alive, extended by ~30 minutes, with both sockets still open
    expect(extendedResult.metaExpiresAt).toBeGreaterThan(beforeAlarm + 25 * 60 * 1000);
    expect(extendedResult.sqlExpiresAt).toBe(extendedResult.metaExpiresAt);
    expect(extendedResult.idleReclaimAt).toBe(0);
    expect(extendedResult.nextAlarm).not.toBeNull();
    expect(hostWs.closeEvent).toBeNull();
    expect(guestWs.closeEvent).toBeNull();

    const statusAfterRenew = await stub.fetch('http://do/status');
    expect(statusAfterRenew.status).toBe(200);

    const lobbyRow = await env.DB.prepare('SELECT updated_at FROM arena_lobbies WHERE code = ?')
      .bind(created.code)
      .first<{ updated_at: string }>();
    expect(lobbyRow).toBeTruthy();
    expect(lobbyRow!.updated_at).not.toBe(staleLobbyTs);

    // Now simulate exceeding the 6-hour hard ceiling -> room MUST be reclaimed cleanly
    const overCeilingCreatedAt = new Date(Date.now() - 6 * 60 * 60 * 1000 - 60_000).toISOString();
    const expiredAgain = Date.now() - 1_000;
    await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      state.storage.sql.exec(
        'UPDATE room_meta SET created_at = ?, expires_at = ? WHERE id = 1',
        overCeilingCreatedAt,
        expiredAgain,
      );
      if (room.meta) {
        room.meta.createdAt = overCeilingCreatedAt;
        room.meta.expiresAt = expiredAgain;
      }
      await room.alarm();
    });

    const hostClosed = await hostWs.waitForClose();
    const guestClosed = await guestWs.waitForClose();
    expect(hostClosed.reason).toBe('房间超时自动回收');
    expect(guestClosed.reason).toBe('房间超时自动回收');

    const statusAfterHardCap = await stub.fetch('http://do/status');
    expect(statusAfterHardCap.status).toBe(404);

    const deletedLobby = await env.DB.prepare('SELECT code FROM arena_lobbies WHERE code = ?')
      .bind(created.code)
      .first<{ code: string }>();
    expect(deletedLobby).toBeNull();
  });

  it('does NOT prematurely destroy an empty room when an early alarm() fires before 90s idleReclaimAt', async () => {
    const hostUser = await registerUser('ttl_early_host', 'EarlyHost');
    const specUser = await registerUser('ttl_early_spec', 'EarlySpec');
    const created = await createRoom(hostUser, 'Early Alarm Guard Room');
    const stub = getRoomStub(created.code);

    // Connect spectator only (activeHumans === 0)
    const specWs = await openSandstormWs(created.code, specUser, 'spec', 'EarlySpec');
    openSockets.push(specWs);

    // Force an early deferredLobbySyncAt while idleReclaimAt is still ~60s in the future
    const futureIdleAt = Date.now() + 60_000;
    const earlySyncAt = Date.now() - 500;

    const afterEarlyAlarm = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      state.storage.sql.exec(
        'UPDATE sandstorm_state SET idle_reclaim_at = ?, deferred_lobby_sync_at = ? WHERE id = 1',
        futureIdleAt,
        earlySyncAt,
      );
      room.idleReclaimAt = futureIdleAt;
      room.deferredLobbySyncAt = earlySyncAt;

      await room.alarm();

      const row = state.storage.sql
        .exec<{ idle_reclaim_at: number; deferred_lobby_sync_at: number }>(
          'SELECT idle_reclaim_at, deferred_lobby_sync_at FROM sandstorm_state WHERE id = 1',
        )
        .toArray()[0];
      return {
        idleReclaimAt: Number(row?.idle_reclaim_at ?? 0),
        deferredLobbySyncAt: Number(row?.deferred_lobby_sync_at ?? -1),
        nextAlarm: await state.storage.getAlarm(),
        hasMeta: room.meta !== null,
      };
    });

    expect(afterEarlyAlarm.hasMeta).toBe(true);
    expect(afterEarlyAlarm.deferredLobbySyncAt).toBe(0);
    expect(afterEarlyAlarm.idleReclaimAt).toBe(futureIdleAt);
    expect(afterEarlyAlarm.nextAlarm).toBe(futureIdleAt);
    expect(specWs.closeEvent).toBeNull();

    const statusRes = await stub.fetch('http://do/status');
    expect(statusRes.status).toBe(200);

    const lobbyStillExists = await env.DB.prepare('SELECT code FROM arena_lobbies WHERE code = ?')
      .bind(created.code)
      .first<{ code: string }>();
    expect(lobbyStillExists?.code).toBe(created.code);
  });

  it('destroys a truly empty room once idleReclaimAt (90s) elapses and re-arms idleReclaimAt after last human leaves', async () => {
    const hostUser = await registerUser('ttl_idle_host', 'IdleHost');
    const specUser = await registerUser('ttl_idle_spec', 'IdleSpec');
    const created = await createRoom(hostUser, 'Idle Reclaim Room');
    const stub = getRoomStub(created.code);

    const hostWs = await openSandstormWs(created.code, hostUser, 'host', 'IdleHost');
    openSockets.push(hostWs);
    const specWs = await openSandstormWs(created.code, specUser, 'spec', 'IdleSpec');
    openSockets.push(specWs);

    // Host departs cleanly (code 1000 -> no 20s abnormal host grace), leaving 0 active humans
    hostWs.close(1000, 'host_left_cleanly');
    await hostWs.waitForClose();

    // Give the DO close handler a moment to persist idleReclaimAt
    await new Promise((resolve) => setTimeout(resolve, 120));

    const armedAfterLeave = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      const row = state.storage.sql
        .exec<{ idle_reclaim_at: number }>('SELECT idle_reclaim_at FROM sandstorm_state WHERE id = 1')
        .toArray()[0];
      return {
        memIdleReclaimAt: room.idleReclaimAt,
        sqlIdleReclaimAt: Number(row?.idle_reclaim_at ?? 0),
        nextAlarm: await state.storage.getAlarm(),
        hasMeta: room.meta !== null,
      };
    });

    // Room must still be alive immediately after departure with idleReclaimAt armed (~90s)
    expect(armedAfterLeave.hasMeta).toBe(true);
    expect(armedAfterLeave.memIdleReclaimAt).toBeGreaterThan(Date.now());
    expect(armedAfterLeave.sqlIdleReclaimAt).toBe(armedAfterLeave.memIdleReclaimAt);
    expect(armedAfterLeave.nextAlarm).toBeLessThanOrEqual(armedAfterLeave.memIdleReclaimAt);
    expect(specWs.closeEvent).toBeNull();

    // Fast-forward idleReclaimAt into the past and run alarm() -> room MUST now be destroyed
    const pastIdleAt = Date.now() - 1_000;
    await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      state.storage.sql.exec(
        'UPDATE sandstorm_state SET idle_reclaim_at = ?, host_grace_until = 0 WHERE id = 1',
        pastIdleAt,
      );
      room.idleReclaimAt = pastIdleAt;
      room.hostGraceUntil = 0;
      await room.alarm();
    });

    const specClosed = await specWs.waitForClose();
    expect(specClosed.reason).toBe('房间超时自动回收');

    const statusRes = await stub.fetch('http://do/status');
    expect(statusRes.status).toBe(404);

    const lobbyGone = await env.DB.prepare('SELECT code FROM arena_lobbies WHERE code = ?')
      .bind(created.code)
      .first<{ code: string }>();
    expect(lobbyGone).toBeNull();
  });

  it('clears idleReclaimAt when a human joins and keeps the room alive across alarm()', async () => {
    const hostUser = await registerUser('ttl_join_host', 'JoinHost');
    const created = await createRoom(hostUser, 'Human Join Clear Room');
    const stub = getRoomStub(created.code);

    // Immediately after /init, idleReclaimAt is armed (~90s)
    const beforeJoin = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      const row = state.storage.sql
        .exec<{ idle_reclaim_at: number }>('SELECT idle_reclaim_at FROM sandstorm_state WHERE id = 1')
        .toArray()[0];
      return {
        memIdleReclaimAt: room.idleReclaimAt,
        sqlIdleReclaimAt: Number(row?.idle_reclaim_at ?? 0),
        initialAlarm: await state.storage.getAlarm(),
        expiresAt: room.meta?.expiresAt ?? 0,
      };
    });
    expect(beforeJoin.memIdleReclaimAt).toBeGreaterThan(Date.now());
    expect(beforeJoin.sqlIdleReclaimAt).toBe(beforeJoin.memIdleReclaimAt);
    expect(beforeJoin.initialAlarm).toBe(beforeJoin.memIdleReclaimAt);

    // Human host joins -> idleReclaimAt MUST be cleared to 0 and alarm moved to expiresAt
    const hostWs = await openSandstormWs(created.code, hostUser, 'host', 'JoinHost');
    openSockets.push(hostWs);

    const afterJoin = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      const row = state.storage.sql
        .exec<{ idle_reclaim_at: number }>('SELECT idle_reclaim_at FROM sandstorm_state WHERE id = 1')
        .toArray()[0];
      // Firing alarm() while human is connected must keep room alive & idleReclaimAt === 0
      await room.alarm();
      return {
        memIdleReclaimAt: room.idleReclaimAt,
        sqlIdleReclaimAt: Number(row?.idle_reclaim_at ?? -1),
        nextAlarm: await state.storage.getAlarm(),
        expiresAt: room.meta?.expiresAt ?? 0,
      };
    });

    expect(afterJoin.memIdleReclaimAt).toBe(0);
    expect(afterJoin.sqlIdleReclaimAt).toBe(0);
    expect(afterJoin.nextAlarm).toBeGreaterThan(Date.now() + 25 * 60 * 1000);
    expect(afterJoin.nextAlarm).toBeLessThanOrEqual(afterJoin.expiresAt);
    expect(hostWs.closeEvent).toBeNull();
  });

  it('upgrades a legacy DO SQLite sandstorm_state table missing idle_reclaim_at without error', async () => {
    const hostUser = await registerUser('ttl_legacy_host', 'LegacyHost');
    const created = await createRoom(hostUser, 'Legacy Upgrade Room');
    const stub = getRoomStub(created.code);

    // Rebuild sandstorm_state WITHOUT idle_reclaim_at and reset sqliteInitialized to simulate a live DO upgrade
    const hadColumnBefore = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      state.storage.sql.exec('DROP TABLE sandstorm_state');
      state.storage.sql.exec(`
        CREATE TABLE sandstorm_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          next_pid INTEGER NOT NULL DEFAULT 1,
          phase TEXT NOT NULL DEFAULT 'lobby',
          archive_token TEXT NOT NULL DEFAULT '',
          turn_token TEXT NOT NULL DEFAULT '',
          last_archive_at INTEGER NOT NULL DEFAULT 0,
          last_archive_match_id TEXT NOT NULL DEFAULT '',
          score_red INTEGER NOT NULL DEFAULT 0,
          score_blue INTEGER NOT NULL DEFAULT 0,
          broken_destructibles_json TEXT NOT NULL DEFAULT '[]',
          coop_cp_json TEXT NOT NULL DEFAULT '{}',
          zombie_state_json TEXT NOT NULL DEFAULT '{}',
          host_grace_until INTEGER NOT NULL DEFAULT 0,
          host_grace_was_live INTEGER NOT NULL DEFAULT 0,
          deferred_lobby_sync_at INTEGER NOT NULL DEFAULT 0
        )
      `);
      state.storage.sql.exec(
        "INSERT INTO sandstorm_state (id, next_pid, phase) VALUES (1, 1, 'lobby')",
      );

      room.sqliteInitialized = false;
      room.meta = null;
      room.idleReclaimAt = 0;

      const colsBefore = state.storage.sql
        .exec<{ name: string }>('PRAGMA table_info(sandstorm_state)')
        .toArray()
        .map((c) => c.name);
      return colsBefore.includes('idle_reclaim_at');
    });
    expect(hadColumnBefore).toBe(false);

    // Calling /status must transparently ALTER TABLE, load state with idle_reclaim_at=0, and return 200
    const statusRes = await stub.fetch('http://do/status');
    expect(statusRes.status).toBe(200);

    const afterUpgrade = await runInDurableObject(stub, async (instance, state) => {
      const room = instance as unknown as InternalArenaRoomDO;
      const colsAfter = state.storage.sql
        .exec<{ name: string }>('PRAGMA table_info(sandstorm_state)')
        .toArray()
        .map((c) => c.name);
      const rowBeforeAlarm = state.storage.sql
        .exec<{ idle_reclaim_at: number }>('SELECT idle_reclaim_at FROM sandstorm_state WHERE id = 1')
        .toArray()[0];

      // Triggering alarm() on an upgraded empty room with idle_reclaim_at=0 must arm 90s grace instead of instant destroy
      await room.alarm();
      const rowAfterAlarm = state.storage.sql
        .exec<{ idle_reclaim_at: number }>('SELECT idle_reclaim_at FROM sandstorm_state WHERE id = 1')
        .toArray()[0];

      return {
        hasColumnAfter: colsAfter.includes('idle_reclaim_at'),
        valueBeforeAlarm: Number(rowBeforeAlarm?.idle_reclaim_at ?? -1),
        valueAfterAlarm: Number(rowAfterAlarm?.idle_reclaim_at ?? 0),
        roomStillAlive: room.meta !== null,
      };
    });

    expect(afterUpgrade.hasColumnAfter).toBe(true);
    expect(afterUpgrade.valueBeforeAlarm).toBe(0);
    expect(afterUpgrade.valueAfterAlarm).toBeGreaterThan(Date.now());
    expect(afterUpgrade.roomStillAlive).toBe(true);
  });
});
