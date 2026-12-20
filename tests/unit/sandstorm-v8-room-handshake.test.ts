import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { SANDSTORM_KIT_VERSION } from '../../src/shared/sandstorm-catalog';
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
      password: 'sandstorm-v8-handshake-2026',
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
  opts: { kitVersion?: number; reconnectToken?: string } = {},
): Promise<{ client: WsRecorder; welcome: Record<string, unknown> }> {
  const client = await connectSocket(code, auth, role);
  const hello: Record<string, unknown> = {
    t: 'hello',
    role,
    name: auth.user.displayName,
  };
  if (opts.kitVersion !== undefined) hello.kitVersion = opts.kitVersion;
  if (opts.reconnectToken) hello.reconnectToken = opts.reconnectToken;
  client.sendRaw(JSON.stringify(hello));
  const welcomeRaw = await client.waitForFrame((f) => f.includes('"t":"welcome"'));
  return { client, welcome: parseFramedPayload(welcomeRaw) };
}

describe('V8 A04/A06 SANDSTORM Room Handshake, SameLoadout Rules, Breakables & Reconnect', () => {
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

  it('validates sameLoadout room creation, rejects invalid rules/kitVersion, blocks legacy hello & sniper lobby injection, hydrates spectator breakables, and preserves pid on reconnect', async () => {
    const host = await registerUser('v8_room_host', 'V8Host');
    const guest = await registerUser('v8_room_guest', 'V8Guest');
    const legacyGuest = await registerUser('v8_room_legacy', 'V8Legacy');
    const spec = await registerUser('v8_room_spec', 'V8Spec');
    const specAfterReset = await registerUser('v8_room_spec2', 'V8Spec2');

    // 1. Invalid sameLoadout room creation combinations must return HTTP 400
    const badMutatorRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '非法随机武器同装房',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        kitVersion: SANDSTORM_KIT_VERSION,
        mutators: ['randomgun'],
      }),
    });
    expect(badMutatorRes.status).toBe(400);

    const badKitVersionRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '非法版本同装房',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        kitVersion: 2,
      }),
    });
    expect(badKitVersionRes.status).toBe(400);

    const badModeRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '非法死斗同装房',
        mode: 'deathmatch',
        mapId: 'dust',
        sameLoadout: true,
        kitVersion: SANDSTORM_KIT_VERSION,
      }),
    });
    expect(badModeRes.status).toBe(400);

    // 2. Valid elimination room with sameLoadout=true, kitVersion=1 -> 201 & non-standard
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'A04 同装爆破房间',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        kitVersion: SANDSTORM_KIT_VERSION,
        isPublic: true,
        maxHumans: 6,
        botCount: 2,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse & {
      room: { isRankedStandard?: boolean; sameLoadout?: boolean; kitVersion?: number };
    };
    createdRoomCodes.push(created.code);
    expect(created.room.sameLoadout).toBe(true);
    expect(created.room.kitVersion).toBe(SANDSTORM_KIT_VERSION);
    expect(created.room.isRankedStandard).toBe(false);

    // 3. Host joins with matching kitVersion=1
    const hostConn = await openRoomHandshake(created.code, host, 'host', {
      kitVersion: SANDSTORM_KIT_VERSION,
    });
    openSockets.push(hostConn.client);
    expect(hostConn.welcome.sameLoadout).toBe(true);
    expect(hostConn.welcome.kitVersion).toBe(SANDSTORM_KIT_VERSION);
    expect(hostConn.welcome.isRankedStandard).toBe(false);

    // 4. Legacy hello without kitVersion is rejected with kit_version error & closed
    const legacySocket = await connectSocket(created.code, legacyGuest, 'guest');
    openSockets.push(legacySocket);
    legacySocket.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: legacyGuest.user.displayName,
      }),
    );
    const legacyErrFrame = await legacySocket.waitForFrame((f) => f.includes('"t":"error"'));
    const legacyErr = parseFramedPayload(legacyErrFrame);
    expect(legacyErr.code).toBe('kit_version');
    const legacyClose = await legacySocket.waitForClose();
    expect(legacyClose.code).toBe(1008);

    // Mismatched kitVersion=2 is also rejected with kit_version
    const wrongVerSocket = await connectSocket(created.code, legacyGuest, 'guest');
    openSockets.push(wrongVerSocket);
    wrongVerSocket.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: legacyGuest.user.displayName,
        kitVersion: 2,
      }),
    );
    const wrongVerErrFrame = await wrongVerSocket.waitForFrame((f) => f.includes('"t":"error"'));
    expect(parseFramedPayload(wrongVerErrFrame).code).toBe('kit_version');

    // 5. Compatible guest joins with kitVersion=1 and captures pid + reconnectToken
    const guestConn = await openRoomHandshake(created.code, guest, 'guest', {
      kitVersion: SANDSTORM_KIT_VERSION,
    });
    openSockets.push(guestConn.client);
    const originalGuestPid = Number(guestConn.welcome.id);
    const reconnectToken = String(guestConn.welcome.reconnectToken || '');
    expect(originalGuestPid).toBeGreaterThan(0);
    expect(reconnectToken.length).toBeGreaterThanOrEqual(16);
    expect(guestConn.welcome.sameLoadout).toBe(true);
    expect(guestConn.welcome.kitVersion).toBe(SANDSTORM_KIT_VERSION);

    // 6. Lobby update injecting incompatible `sniper` mutator into sameLoadout room is rejected
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'lobby',
        ing: false,
        opts: { mutators: ['sniper'] },
      })}`,
    );
    const sniperErrFrame = await hostConn.client.waitForFrame((f) => f.includes('"code":"kit_rules"'));
    const sniperErr = parseFramedPayload(sniperErrFrame);
    expect(sniperErr.t).toBe('error');
    expect(sniperErr.code).toBe('kit_rules');

    // Also verify toggling sameLoadout=false while a guest is present is rejected
    const priorErrCount = hostConn.client.frames.filter((f) => f.includes('"code":"kit_rules"')).length;
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'lobby',
        ing: false,
        opts: { sameLoadout: false },
      })}`,
    );
    await hostConn.client.waitForFrame(
      () =>
        hostConn.client.frames.filter((f) => f.includes('"code":"kit_rules"')).length > priorErrCount,
    );

    // 7. Host reports round breakable (`dust_glass_b_window`); spectator welcome includes it
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'breakable_break',
        id: 'dust_glass_b_window',
        round: 1,
      })}`,
    );
    await guestConn.client.waitForFrame((f) => f.includes('dust_glass_b_window'));

    const specConn = await openRoomHandshake(created.code, spec, 'spec', {
      kitVersion: SANDSTORM_KIT_VERSION,
    });
    openSockets.push(specConn.client);
    expect(specConn.welcome.role).toBe('spec');
    expect(specConn.welcome.brokenDestructibles).toContain('dust_glass_b_window');
    expect(specConn.welcome.mutators).toEqual([]);

    // 8. Guest disconnects and reconnects with reconnectToken -> preserves exact pid and breakables
    guestConn.client.close();
    await new Promise((r) => setTimeout(r, 80));

    const rejoinedConn = await openRoomHandshake(created.code, guest, 'guest', {
      kitVersion: SANDSTORM_KIT_VERSION,
      reconnectToken,
    });
    openSockets.push(rejoinedConn.client);
    expect(rejoinedConn.welcome.rejoined).toBe(true);
    expect(rejoinedConn.welcome.id).toBe(originalGuestPid);
    expect(rejoinedConn.welcome.brokenDestructibles).toContain('dust_glass_b_window');

    // 9. Round reset clears recorded breakables for subsequent late-joining spectators
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'round_start',
        round: 2,
      })}`,
    );
    await rejoinedConn.client.waitForFrame((f) => f.includes('"t":"round_start"'));

    const specAfterConn = await openRoomHandshake(created.code, specAfterReset, 'spec', {
      kitVersion: SANDSTORM_KIT_VERSION,
    });
    openSockets.push(specAfterConn.client);
    expect(specAfterConn.welcome.brokenDestructibles).toEqual([]);
  });
});
