import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_MAX,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_MAX_ACTIVE_NADES,
  SANDSTORM_SUPPORTED_KIT_VERSIONS,
} from '../../src/shared/sandstorm-catalog';
import type { AccountSessionUser, ArenaCreateRoomResponse } from '../../src/shared/types';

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
      password: 'sandstorm-rw1-workers-2026',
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
  readonly binaryFrames: Uint8Array[] = [];
  closeEvent: { code: number; reason: string } | null = null;
  private waiters: Array<(frame: string) => void> = [];
  private binaryWaiters: Array<(buf: Uint8Array) => void> = [];
  private closeWaiters: Array<(ev: { code: number; reason: string }) => void> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.accept();
    ws.addEventListener('message', (evt) => {
      if (typeof evt.data === 'string') {
        this.frames.push(evt.data);
        const pending = this.waiters;
        this.waiters = [];
        for (const fn of pending) fn(evt.data);
        return;
      }
      if (evt.data) {
        const pushBin = (u8: Uint8Array) => {
          this.binaryFrames.push(u8);
          const pending = this.binaryWaiters;
          this.binaryWaiters = [];
          for (const fn of pending) fn(u8);
        };
        if (ArrayBuffer.isView(evt.data)) {
          pushBin(new Uint8Array(evt.data.buffer.slice(evt.data.byteOffset, evt.data.byteOffset + evt.data.byteLength)));
        } else if (typeof (evt.data as ArrayBuffer).byteLength === 'number') {
          pushBin(new Uint8Array((evt.data as ArrayBuffer).slice(0)));
        } else if (typeof (evt.data as Blob).arrayBuffer === 'function') {
          void (evt.data as Blob).arrayBuffer().then((ab) => pushBin(new Uint8Array(ab)));
        }
      }
    });
    ws.addEventListener('close', (evt) => {
      this.closeEvent = { code: evt.code, reason: evt.reason };
      const pending = this.closeWaiters;
      this.closeWaiters = [];
      for (const fn of pending) fn(this.closeEvent);
    });
  }

  sendRaw(data: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof data !== 'string' && ArrayBuffer.isView(data)) {
      const ab =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
          ? data.buffer
          : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      this.ws.send(ab);
      return;
    }
    this.ws.send(data);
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

  async waitForBinary(predicate: (buf: Uint8Array) => boolean, timeoutMs = 4000): Promise<Uint8Array> {
    const hit = this.binaryFrames.find(predicate);
    if (hit !== undefined) return hit;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for binary WS frame`));
      }, timeoutMs);
      const check = (buf: Uint8Array) => {
        if (predicate(buf)) {
          clearTimeout(timer);
          resolve(buf);
        } else {
          this.binaryWaiters.push(check);
        }
      };
      this.binaryWaiters.push(check);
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

  close(): void {
    try {
      this.ws.close(1000, 'test-done');
    } catch {
      /* ignore */
    }
  }
}

function parseFramedPayload(frame: string): Record<string, unknown> {
  const sep = frame.indexOf('|');
  return JSON.parse(sep >= 0 ? frame.slice(sep + 1) : frame) as Record<string, unknown>;
}

async function connectSocket(
  code: string,
  auth: AuthedUser,
  role: 'host' | 'guest' | 'spec',
): Promise<WsRecorder> {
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
  return new WsRecorder(wsRes.webSocket!);
}

async function openRoomHandshake(
  code: string,
  auth: AuthedUser,
  role: 'host' | 'guest' | 'spec',
  helloExtra: Record<string, unknown> = {},
): Promise<{ client: WsRecorder; welcome: Record<string, unknown> }> {
  const client = await connectSocket(code, auth, role);
  const hello: Record<string, unknown> = {
    t: 'hello',
    role,
    name: auth.user.displayName,
    ...helloExtra,
  };
  client.sendRaw(JSON.stringify(hello));
  const welcomeRaw = await client.waitForFrame((f) => f.includes('"t":"welcome"'));
  return { client, welcome: parseFramedPayload(welcomeRaw) };
}

function buildBinaryPose01(targetPid: number, meta: Record<string, unknown>, actorIds: number[]): Uint8Array {
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const buf = new ArrayBuffer(7 + metaBytes.byteLength + actorIds.length * 40);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  u8[0] = 0x01;
  u8[1] = (targetPid >> 8) & 0xff;
  u8[2] = targetPid & 0xff;
  u8[3] = 0x53; // 'S'
  dv.setUint16(4, metaBytes.byteLength, false);
  u8[6] = actorIds.length;
  u8.set(metaBytes, 7);
  let off = 7 + metaBytes.byteLength;
  for (const id of actorIds) {
    dv.setUint16(off, id, true);
    dv.setUint16(off + 2, 2, true); // alive
    dv.setFloat32(off + 4, id * 10, true);
    dv.setFloat32(off + 8, 0, true);
    dv.setFloat32(off + 12, -id * 5, true);
    off += 40;
  }
  return u8;
}

function decodeBinaryPose01(u8: Uint8Array): { fromPid: number; meta: Record<string, unknown>; actorIds: number[] } {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const fromPid = (u8[1]! << 8) | u8[2]!;
  const metaLen = dv.getUint16(4, false);
  const count = u8[6]!;
  const meta = JSON.parse(new TextDecoder().decode(u8.subarray(7, 7 + metaLen))) as Record<string, unknown>;
  const actorIds: number[] = [];
  let off = 7 + metaLen;
  for (let i = 0; i < count; i += 1) {
    actorIds.push(dv.getUint16(off, true));
    off += 40;
  }
  return { fromPid, meta, actorIds };
}

describe('Rework Wave 1 Workers — #01 DO Unicast Isolation, #03 v1/v2 Handshake, #05 Breakable Stage Preservation, #31 Non-Comp Weather', () => {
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

  it('Finding #03: supports negotiated v2 client across BOTH v2 extended rooms and V8 v1 rooms (create -> join -> spectate -> reconnect), while rejecting legacy v1 on v2 rooms and enforcing 4 mutators & nade cap', async () => {
    expect(SANDSTORM_KIT_VERSION).toBe(1);
    expect(SANDSTORM_KIT_VERSION_V9).toBe(2);
    expect(SANDSTORM_KIT_VERSION_MAX).toBe(2);
    expect([...SANDSTORM_SUPPORTED_KIT_VERSIONS]).toEqual([1, 2]);

    const host = await registerUser('rw1_f03_host', 'F03Host');
    const guest = await registerUser('rw1_f03_guest', 'F03Guest');
    const spec = await registerUser('rw1_f03_spec', 'F03Spec');
    const legacy = await registerUser('rw1_f03_legacy', 'F03Legacy');

    // Mutual exclusion for all 4 forced-weapon mutators & maxActiveNades <= 12
    for (const mut of ['randomgun', 'pistol', 'sniper', 'scout']) {
      const badMut = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({
          name: `Bad Mut ${mut}`,
          mode: 'elimination',
          mapId: 'dust',
          sameLoadout: true,
          extendedKits: true,
          kitVersion: SANDSTORM_KIT_VERSION_V9,
          mutators: [mut],
        }),
      });
      expect(badMut.status).toBe(400);
    }
    const overCap = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'Bad Cap',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        infiniteNades: true,
        maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES + 1,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
      }),
    });
    expect(overCap.status).toBe(400);

    // Real NetConn hello contract (kitVersion: 2, kitVersions: [1, 2])
    const realClientHello = {
      kitVersion: SANDSTORM_KIT_VERSION_MAX,
      kitVersions: [...SANDSTORM_SUPPORTED_KIT_VERSIONS],
    };

    // --- Part A: V9 extended + infiniteNades room (kitVersion = 2) ---
    const createV2 = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'RW1 Extended V2 Room',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        infiniteNades: true,
        maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
      }),
    });
    expect(createV2.status).toBe(201);
    const v2Room = (await createV2.json()) as ArenaCreateRoomResponse & {
      room: { sameLoadout?: boolean; kitVersion?: number; extendedKits?: boolean; infiniteNades?: boolean; maxActiveNades?: number };
    };
    createdRoomCodes.push(v2Room.code);
    expect(v2Room.room.kitVersion).toBe(2);
    expect(v2Room.room.maxActiveNades).toBe(12);

    const v2Host = await openRoomHandshake(v2Room.code, host, 'host', realClientHello);
    openSockets.push(v2Host.client);
    expect(v2Host.welcome.kitVersion).toBe(2);
    expect(v2Host.welcome.extendedKits).toBe(true);
    expect(v2Host.welcome.infiniteNades).toBe(true);

    const v2Guest = await openRoomHandshake(v2Room.code, guest, 'guest', realClientHello);
    openSockets.push(v2Guest.client);
    expect(v2Guest.welcome.kitVersion).toBe(2);
    const v2GuestPid = Number(v2Guest.welcome.id);
    const v2RcToken = String(v2Guest.welcome.reconnectToken || '');
    expect(v2RcToken.length).toBeGreaterThanOrEqual(16);

    const v2Spec = await openRoomHandshake(v2Room.code, spec, 'spec', realClientHello);
    openSockets.push(v2Spec.client);
    expect(v2Spec.welcome.role).toBe('spec');
    expect(v2Spec.welcome.kitVersion).toBe(2);

    // Guest disconnect -> reconnect with realClientHello preserves pid & succeeds
    v2Guest.client.close();
    await new Promise((r) => setTimeout(r, 80));
    const v2Rejoin = await openRoomHandshake(v2Room.code, guest, 'guest', {
      ...realClientHello,
      reconnectToken: v2RcToken,
    });
    openSockets.push(v2Rejoin.client);
    expect(v2Rejoin.welcome.rejoined).toBe(true);
    expect(v2Rejoin.welcome.id).toBe(v2GuestPid);
    expect(v2Rejoin.welcome.kitVersion).toBe(2);

    // Legacy v1-only client MUST be rejected on v2 room with kit_version (1008)
    const legacyOnV2 = await connectSocket(v2Room.code, legacy, 'guest');
    openSockets.push(legacyOnV2);
    legacyOnV2.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: legacy.user.displayName, kitVersion: 1 }));
    const errV2 = parseFramedPayload(await legacyOnV2.waitForFrame((f) => f.includes('"t":"error"')));
    expect(errV2.code).toBe('kit_version');
    expect((await legacyOnV2.waitForClose()).code).toBe(1008);

    // --- Part B: V8 6-kit room (kitVersion = 1) accepts BOTH v1 legacy AND v2 negotiated clients ---
    const createV1 = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'RW1 Legacy V8 Room',
        mode: 'wingman',
        mapId: 'dust',
        sameLoadout: true,
        kitVersion: SANDSTORM_KIT_VERSION,
      }),
    });
    expect(createV1.status).toBe(201);
    const v1Room = (await createV1.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(v1Room.code);

    // Real v2 negotiated client creates/hosts a V8 v1 room seamlessly
    const v1Host = await openRoomHandshake(v1Room.code, host, 'host', realClientHello);
    openSockets.push(v1Host.client);
    expect(v1Host.welcome.kitVersion).toBe(1);

    // Legacy v1 client still joins V8 v1 room cleanly
    const v1LegacyGuest = await openRoomHandshake(v1Room.code, legacy, 'guest', { kitVersion: 1 });
    openSockets.push(v1LegacyGuest.client);
    expect(v1LegacyGuest.welcome.kitVersion).toBe(1);

    // Real v2 negotiated client spectates V8 v1 room cleanly
    const v1Spec = await openRoomHandshake(v1Room.code, spec, 'spec', realClientHello);
    openSockets.push(v1Spec.client);
    expect(v1Spec.welcome.kitVersion).toBe(1);
  });

  it('Finding #05: preserves cracked st=1 glass in DO across batched ev brk & reconnect without prematurely shattering, then shatters at st=2 and resets on next round', async () => {
    const host = await registerUser('rw1_f05_host', 'F05Host');
    const guest = await registerUser('rw1_f05_guest', 'F05Guest');
    const spec1 = await registerUser('rw1_f05_spec1', 'F05Spec1');
    const spec2 = await registerUser('rw1_f05_spec2', 'F05Spec2');
    const spec3 = await registerUser('rw1_f05_spec3', 'F05Spec3');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'RW1 Breakable Stage Room',
        mode: 'elimination',
        mapId: 'dust',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(created.code);

    const hostConn = await openRoomHandshake(created.code, host, 'host');
    openSockets.push(hostConn.client);
    const guestConn = await openRoomHandshake(created.code, guest, 'guest');
    openSockets.push(guestConn.client);
    const rcToken = String(guestConn.welcome.reconnectToken || '');

    // Step 1: Glass hit to st=1 sent via batched ~| ev frame (exact Astra repro!)
    hostConn.client.sendRaw(
      `~|${JSON.stringify({
        t: 'ev',
        mg: 1,
        ht: 12.5,
        ev: [{ t: 'brk', id: 'dust_glass_b_window', k: 'glass', st: 1, round: 1, p: [0.35, 1, 0], n: [1, 0, 0] }],
      })}`,
    );
    await guestConn.client.waitForFrame((f) => f.includes('dust_glass_b_window'));

    // Also verify standalone breakable_hit with st=1 keeps stage 1
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'breakable_hit',
        id: 'dust_glass_b_window',
        round: 1,
        st: 1,
        broken: false,
      })}`,
    );
    await guestConn.client.waitForFrame((f) => f.includes('"t":"breakable_hit"'));

    // Check DO /status directly
    const stub = env.ARENA_ROOM.getByName(`room:${created.code}`);
    const stRes = await stub.fetch('https://arena.internal/status');
    expect(stRes.status).toBe(200);
    const stJson = (await stRes.json()) as {
      brokenDestructibles: string[];
      breakableStages: Array<{ id: string; stage: number; st: number }>;
    };
    expect(stJson.brokenDestructibles).toEqual([]);
    expect(stJson.breakableStages).toEqual([{ id: 'dust_glass_b_window', stage: 1, st: 1 }]);

    // Step 2: Guest disconnects & reconnects -> cracked st=1 preserved, NOT in brokenDestructibles!
    guestConn.client.close();
    await new Promise((r) => setTimeout(r, 80));
    const rejoined = await openRoomHandshake(created.code, guest, 'guest', { reconnectToken: rcToken });
    openSockets.push(rejoined.client);
    expect(rejoined.welcome.rejoined).toBe(true);
    expect(rejoined.welcome.brokenDestructibles).toEqual([]);
    expect(rejoined.welcome.breakableStages).toEqual([{ id: 'dust_glass_b_window', stage: 1, st: 1 }]);

    // Spectator joining during cracked state also receives st=1 without shattering
    const spec1Conn = await openRoomHandshake(created.code, spec1, 'spec');
    openSockets.push(spec1Conn.client);
    expect(spec1Conn.welcome.brokenDestructibles).toEqual([]);
    expect(spec1Conn.welcome.breakableStages).toEqual([{ id: 'dust_glass_b_window', stage: 1, st: 1 }]);

    // Step 3: Second hit shatters glass (st=2)
    hostConn.client.sendRaw(
      `~|${JSON.stringify({
        t: 'ev',
        mg: 1,
        ht: 15.0,
        ev: [{ t: 'brk', id: 'dust_glass_b_window', k: 'glass', st: 2, round: 1 }],
      })}`,
    );
    await rejoined.client.waitForFrame((f) => f.includes('"st":2'));

    const spec2Conn = await openRoomHandshake(created.code, spec2, 'spec');
    openSockets.push(spec2Conn.client);
    expect(spec2Conn.welcome.brokenDestructibles).toEqual(['dust_glass_b_window']);
    expect(spec2Conn.welcome.breakableStages).toEqual([{ id: 'dust_glass_b_window', stage: 2, st: 2 }]);

    // Step 4: Next round resets cleanly
    hostConn.client.sendRaw(`*|${JSON.stringify({ t: 'round_start', round: 2 })}`);
    await rejoined.client.waitForFrame((f) => f.includes('"t":"round_start"'));

    const spec3Conn = await openRoomHandshake(created.code, spec3, 'spec');
    openSockets.push(spec3Conn.client);
    expect(spec3Conn.welcome.brokenDestructibles).toEqual([]);
    expect(spec3Conn.welcome.breakableStages).toEqual([]);
  });

  it('Finding #31: preserves weatherPreset in standard non-comp rooms (TDM/FFA/Domination/Heist) across create -> join -> reconnect while strictly locking ranked comp, wingman, parkour, and deep-space maps', async () => {
    const host = await registerUser('rw1_f31_host', 'F31Host');
    const guest = await registerUser('rw1_f31_guest', 'F31Guest');

    // 1. Standard TDM (no mutators!) with rainstorm -> allowed across create, host, guest, reconnect
    const tdmRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'Standard TDM Rainstorm',
        mode: 'deathmatch',
        mapId: 'dust',
        weatherPreset: 'rainstorm',
      }),
    });
    expect(tdmRes.status).toBe(201);
    const tdmCreated = (await tdmRes.json()) as ArenaCreateRoomResponse & {
      room: { weatherPreset?: string; isRankedStandard?: boolean };
    };
    createdRoomCodes.push(tdmCreated.code);
    expect(tdmCreated.room.weatherPreset).toBe('rainstorm');

    const tdmHost = await openRoomHandshake(tdmCreated.code, host, 'host');
    openSockets.push(tdmHost.client);
    expect(tdmHost.welcome.weatherPreset).toBe('rainstorm');
    expect(tdmHost.welcome.mode).toBe('deathmatch');
    expect(tdmHost.welcome.mapId).toBe('dust');

    const tdmGuest = await openRoomHandshake(tdmCreated.code, guest, 'guest');
    openSockets.push(tdmGuest.client);
    expect(tdmGuest.welcome.weatherPreset).toBe('rainstorm');
    expect(tdmGuest.welcome.mode).toBe('deathmatch');
    const tdmRc = String(tdmGuest.welcome.reconnectToken || '');

    tdmGuest.client.close();
    await new Promise((r) => setTimeout(r, 80));
    const tdmRejoin = await openRoomHandshake(tdmCreated.code, guest, 'guest', { reconnectToken: tdmRc });
    openSockets.push(tdmRejoin.client);
    expect(tdmRejoin.welcome.rejoined).toBe(true);
    expect(tdmRejoin.welcome.weatherPreset).toBe('rainstorm');
    expect(tdmRejoin.welcome.mode).toBe('deathmatch');

    // 2. All 6 weather presets work on non-comp modes (FFA / Domination / Heist / TDM)
    const cases: Array<{ mode: string; weatherPreset: string }> = [
      { mode: 'ffa', weatherPreset: 'sunset' },
      { mode: 'domination', weatherPreset: 'sandstorm' },
      { mode: 'heist', weatherPreset: 'night' },
      { mode: 'deathmatch', weatherPreset: 'noon' },
      { mode: 'ffa', weatherPreset: 'morning_fog' },
    ];
    for (const c of cases) {
      const r = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({ name: `W-${c.mode}-${c.weatherPreset}`, mode: c.mode, mapId: 'dust', weatherPreset: c.weatherPreset }),
      });
      expect(r.status).toBe(201);
      const j = (await r.json()) as ArenaCreateRoomResponse & { room: { weatherPreset?: string } };
      createdRoomCodes.push(j.code);
      expect(j.room.weatherPreset).toBe(c.weatherPreset);
    }

    // 3. Ranked comp, ranked wingman, parkour, and deep-space maps MUST stay locked to 'default'
    const lockedCases: Array<{ mode: string; mapId: string; mutators?: string[] }> = [
      { mode: 'elimination', mapId: 'dust' },
      { mode: 'wingman', mapId: 'dust' },
      { mode: 'deathmatch', mapId: 'lost_station' },
      { mode: 'deathmatch', mapId: 'orbital', mutators: ['nadefest'] },
      { mode: 'deathmatch', mapId: 'iwanna', mutators: ['nadefest'] },
      { mode: 'parkour', mapId: 'dust' },
    ];
    for (const lc of lockedCases) {
      const r = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({
          name: `Locked-${lc.mode}-${lc.mapId}`,
          mode: lc.mode,
          mapId: lc.mapId,
          mutators: lc.mutators ?? [],
          weatherPreset: 'rainstorm',
        }),
      });
      expect(r.status).toBe(201);
      const j = (await r.json()) as ArenaCreateRoomResponse & { room: { weatherPreset?: string } };
      createdRoomCodes.push(j.code);
      expect(j.room.weatherPreset).toBe('default');
    }
  });

  it('Finding #01: ArenaRoomDO routes per-peer binary 0x01 unicast pose snapshots strictly to each target (hider vs hunter vs spectator) without cross-leaking hider poses', async () => {
    const host = await registerUser('rw1_f01_host', 'F01Host');
    const hunter = await registerUser('rw1_f01_hunter', 'F01Hunter');
    const hider = await registerUser('rw1_f01_hider', 'F01Hider');
    const spec = await registerUser('rw1_f01_spec', 'F01Spec');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'RW1 PropHunt Unicast',
        mode: 'prophunt',
        mapId: 'dust',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(created.code);

    const hostConn = await openRoomHandshake(created.code, host, 'host');
    openSockets.push(hostConn.client);
    const hunterConn = await openRoomHandshake(created.code, hunter, 'guest');
    openSockets.push(hunterConn.client);
    const hiderConn = await openRoomHandshake(created.code, hider, 'guest');
    openSockets.push(hiderConn.client);
    const specConn = await openRoomHandshake(created.code, spec, 'spec');
    openSockets.push(specConn.client);

    const hunterPid = Number(hunterConn.welcome.id);
    const hiderPid = Number(hiderConn.welcome.id);
    const specPid = Number(specConn.welcome.id);

    // Host sends per-viewer sanitized binary 0x01 pose frames:
    // - hider sees both actor 1 (hunter) and actor 2 (hider) + full mv9
    // - hunter and spec ONLY see actor 1 (hunter) + redacted mv9
    hostConn.client.sendRaw(
      buildBinaryPose01(
        hiderPid,
        { sq: 1, ht: 5.0, m: { rd: 1, mv9: { mode: 'prophunt', hidersRedacted: false, hiders: [{ id: 2, propId: 'pc_desk', pos: [12, 0, -8] }] } }, M: {} },
        [1, 2],
      ),
    );
    hostConn.client.sendRaw(
      buildBinaryPose01(
        hunterPid,
        { sq: 1, ht: 5.0, m: { rd: 1, mv9: { mode: 'prophunt', hidersRedacted: true, hidersAlive: 1, huntersAlive: 1 } }, M: {} },
        [1],
      ),
    );
    hostConn.client.sendRaw(
      buildBinaryPose01(
        specPid,
        { sq: 1, ht: 5.0, m: { rd: 1, mv9: { mode: 'prophunt', hidersRedacted: true, hidersAlive: 1, huntersAlive: 1 } }, M: {} },
        [1],
      ),
    );

    const hiderFrame = decodeBinaryPose01(await hiderConn.client.waitForBinary((b) => b[0] === 0x01));
    const hunterFrame = decodeBinaryPose01(await hunterConn.client.waitForBinary((b) => b[0] === 0x01));
    const specFrame = decodeBinaryPose01(await specConn.client.waitForBinary((b) => b[0] === 0x01));

    expect(hiderFrame.actorIds).toEqual([1, 2]);
    expect((hiderFrame.meta.m as { mv9: { hidersRedacted: boolean; hiders?: unknown[] } }).mv9.hidersRedacted).toBe(false);
    expect((hiderFrame.meta.m as { mv9: { hiders?: unknown[] } }).mv9.hiders).toHaveLength(1);

    expect(hunterFrame.actorIds).toEqual([1]);
    expect((hunterFrame.meta.m as { mv9: { hidersRedacted: boolean; hiders?: unknown[] } }).mv9.hidersRedacted).toBe(true);
    expect('hiders' in (hunterFrame.meta.m as { mv9: Record<string, unknown> }).mv9).toBe(false);

    expect(specFrame.actorIds).toEqual([1]);
    expect((specFrame.meta.m as { mv9: { hidersRedacted: boolean; hiders?: unknown[] } }).mv9.hidersRedacted).toBe(true);
    expect('hiders' in (specFrame.meta.m as { mv9: Record<string, unknown> }).mv9).toBe(false);

    // Ensure hunter & spec each received ONLY 1 binary frame (never received hider's frame)
    expect(hunterConn.client.binaryFrames).toHaveLength(1);
    expect(specConn.client.binaryFrames).toHaveLength(1);
  });
});
