import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_MAX_ACTIVE_NADES,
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
      password: 'sandstorm-b5-modes-2026',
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

  async waitForClose(timeoutMs = 4000): Promise<{ code: number; reason: string }> {
    if (this.closeEvent) return this.closeEvent;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS close timeout')), timeoutMs);
      this.closeWaiters.push((ev) => {
        clearTimeout(timer);
        resolve(ev);
      });
    });
  }

  close(): void {
    try {
      this.ws.close(1000, 'done');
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
  return new WsRecorder(wsRes.webSocket!);
}

describe('Batch 5 Workers Rooms — M01–M06 Validation, Sniper Duel Rule Display & M06 SameLoadout Preservation', () => {
  const openSockets: WsRecorder[] = [];
  const createdRoomCodes: string[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(async () => {
    while (openSockets.length > 0) openSockets.pop()?.close();
    while (createdRoomCodes.length > 0) {
      const code = createdRoomCodes.pop();
      if (code) {
        const stub = env.ARENA_ROOM.getByName(`room:${code}`);
        await stub.fetch('https://arena.internal/destroy', { method: 'POST' }).catch(() => {});
      }
    }
  });

  it('creates M01–M05 rooms, exposes actual Sniper Duel rules in listing and welcome, and rejects invalid sniper_duel configs', async () => {
    const host = await registerUser('b5_modes_host', 'B5Host');

    // Invalid sniper_duel teamSize=3 -> 400
    const badSizeRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '非法狙击人数房',
        mode: 'sniper_duel',
        mapId: 'ship',
        sniperDuel: { teamSize: 3, noscopeOnly: true },
      }),
    });
    expect(badSizeRes.status).toBe(400);

    // Invalid sniper_duel + sniper mutator -> 400 (distinct from sniper mutator!)
    const badMutRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '非法叠加狙击词条房',
        mode: 'sniper_duel',
        mapId: 'ship',
        mutators: ['sniper'],
        sniperDuel: { teamSize: 1, noscopeOnly: false },
      }),
    });
    expect(badMutRes.status).toBe(400);

    // Valid M02 sniper_duel room (2v2 · 仅盲狙 · 一击决胜)
    const createSniper = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '盲狙一击决胜 2v2',
        mode: 'sniper_duel',
        mapId: 'ship',
        isPublic: true,
        sniperDuel: { teamSize: 2, noscopeOnly: true, oneShotKill: true, sniperWeapon: 'awp' },
      }),
    });
    expect(createSniper.status).toBe(201);
    const sniperJson = (await createSniper.json()) as ArenaCreateRoomResponse & {
      room: {
        isRankedStandard?: boolean;
        sniperDuel?: { teamSize: number; noscopeOnly: boolean; oneShotKill: boolean };
        activeRuleTags?: string[];
      };
    };
    createdRoomCodes.push(sniperJson.code);
    expect(sniperJson.room.mode).toBe('sniper_duel');
    expect(sniperJson.room.isRankedStandard).toBe(false);
    expect(sniperJson.room.sniperDuel).toMatchObject({ teamSize: 2, noscopeOnly: true, oneShotKill: true });
    expect(sniperJson.room.activeRuleTags).toEqual(['2v2', '仅狙击+近战', '仅盲狙', '一击决胜']);

    // Public room list exposes the exact active Sniper Duel rules
    const listRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      rooms: Array<{ code: string; sniperDuel?: Record<string, unknown>; activeRuleTags?: string[] }>;
    };
    const listed = listJson.rooms.find((r) => r.code === sniperJson.code);
    expect(listed?.sniperDuel).toMatchObject({ teamSize: 2, noscopeOnly: true, oneShotKill: true });
    expect(listed?.activeRuleTags).toEqual(['2v2', '仅狙击+近战', '仅盲狙', '一击决胜']);

    // WS welcome exposes actual active Sniper Duel rules
    const hostWs = await connectSocket(sniperJson.code, host, 'host');
    openSockets.push(hostWs);
    hostWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: host.user.displayName }));
    const welcome = parseFramedPayload(await hostWs.waitForFrame((f) => f.includes('"t":"welcome"')));
    expect(welcome.sniperDuel).toMatchObject({ teamSize: 2, noscopeOnly: true, oneShotKill: true });
    expect(welcome.activeRuleTags).toEqual(['2v2', '仅狙击+近战', '仅盲狙', '一击决胜']);

    // Verify M01, M03, M04, M05 room creation all succeed as non-ranked rooms
    for (const [mode, mapId] of [
      ['heist', 'harbor'],
      ['domination', 'dust'],
      ['escape', 'biolab'],
      ['prophunt', 'frost'],
    ] as const) {
      const r = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({ name: `模式_${mode}`, mode, mapId, isPublic: true }),
      });
      expect(r.status, `mode ${mode}`).toBe(201);
      const j = (await r.json()) as ArenaCreateRoomResponse & {
        room: { isRankedStandard?: boolean; activeRuleTags?: string[] };
      };
      createdRoomCodes.push(j.code);
      expect(j.room.mode).toBe(mode);
      expect(j.room.isRankedStandard).toBe(false);
      expect((j.room.activeRuleTags || []).length).toBeGreaterThan(0);
    }
  });

  it('validates M06 extended same-loadout (kitVersion=2) + infinite_nades cap while strictly preserving V8 mutual exclusion', async () => {
    const host = await registerUser('b5_m06_host', 'M06Host');
    const guest = await registerUser('b5_m06_guest', 'M06Guest');

    // 1. V8 mutual exclusion MUST remain intact: randomgun/sniper rejected even with extendedKits=true
    const badMut = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '互斥拦截',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
        mutators: ['randomgun'],
      }),
    });
    expect(badMut.status).toBe(400);

    // 2. Exceeding MAX_ACTIVE_NADES (12) rejected with 400
    const badCap = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '超限投掷',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        infiniteNades: true,
        maxActiveNades: 20,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
      }),
    });
    expect(badCap.status).toBe(400);

    // 3. Using kitVersion=1 with extendedKits=true rejected with 400
    const badVer = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: '版本不匹配',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        kitVersion: SANDSTORM_KIT_VERSION,
      }),
    });
    expect(badVer.status).toBe(400);

    // 4. Valid M06 extended + infinite_nades room with kitVersion=2 succeeds
    const okRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'M06 同装无限投掷娱乐房',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        infiniteNades: true,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
        isPublic: true,
      }),
    });
    expect(okRes.status).toBe(201);
    const created = (await okRes.json()) as ArenaCreateRoomResponse & {
      room: {
        isRankedStandard?: boolean;
        sameLoadout?: boolean;
        kitVersion?: number;
        extendedKits?: boolean;
        infiniteNades?: boolean;
        maxActiveNades?: number;
        activeRuleTags?: string[];
      };
    };
    createdRoomCodes.push(created.code);
    expect(created.room.isRankedStandard).toBe(false);
    expect(created.room.sameLoadout).toBe(true);
    expect(created.room.kitVersion).toBe(SANDSTORM_KIT_VERSION_V9);
    expect(created.room.extendedKits).toBe(true);
    expect(created.room.infiniteNades).toBe(true);
    expect(created.room.maxActiveNades).toBe(SANDSTORM_MAX_ACTIVE_NADES);
    expect(created.room.activeRuleTags).toContain('无限投掷(上限12)');

    // 5. Handshake rejects V8 client (kitVersion=1) and accepts V9 client (kitVersion=2)
    const oldWs = await connectSocket(created.code, guest, 'guest');
    openSockets.push(oldWs);
    oldWs.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: guest.user.displayName,
        kitVersion: SANDSTORM_KIT_VERSION,
      }),
    );
    const errPayload = parseFramedPayload(await oldWs.waitForFrame((f) => f.includes('"t":"error"')));
    expect(errPayload.code).toBe('kit_version');
    expect((await oldWs.waitForClose()).code).toBe(1008);

    const v9HostWs = await connectSocket(created.code, host, 'host');
    openSockets.push(v9HostWs);
    v9HostWs.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'host',
        name: host.user.displayName,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
      }),
    );
    const hostWelcome = parseFramedPayload(await v9HostWs.waitForFrame((f) => f.includes('"t":"welcome"')));
    expect(hostWelcome.kitVersion).toBe(SANDSTORM_KIT_VERSION_V9);
    expect(hostWelcome.extendedKits).toBe(true);
    expect(hostWelcome.infiniteNades).toBe(true);
    expect(hostWelcome.maxActiveNades).toBe(SANDSTORM_MAX_ACTIVE_NADES);
  });
});
