import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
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
      password: 'sandstorm-b4-weather-2026',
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

function parseFramedPayload(frame: string): Record<string, unknown> {
  const sep = frame.indexOf('|');
  return JSON.parse(sep >= 0 ? frame.slice(sep + 1) : frame) as Record<string, unknown>;
}

async function openRoomHandshake(
  code: string,
  auth: AuthedUser,
  role: 'host' | 'guest' | 'spec',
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
  const client = new WsRecorder(wsRes.webSocket!);
  client.sendRaw(JSON.stringify({ t: 'hello', role, name: auth.user.displayName }));
  const welcomeRaw = await client.waitForFrame((f) => f.includes('"t":"welcome"'));
  return { client, welcome: parseFramedPayload(welcomeRaw) };
}

describe('Batch 4 F08 Workers — Custom Room Weather Sync & Ranked Standard Competitive Lock', () => {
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

  it('syncs custom room weatherPreset across Host/Guest/Spectator and rejects invalid weatherPreset', async () => {
    const host = await registerUser('b4w_host1', '天气房主');
    const guest = await registerUser('b4w_guest1', '天气队员');
    const spec = await registerUser('b4w_spec1', '天气观战');

    // Invalid weather preset rejected cleanly with 400
    const badRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'Bad Weather Room',
        mode: 'deathmatch',
        mapId: 'dust',
        weatherPreset: 'hurricane_invalid',
      }),
    });
    expect(badRes.status).toBe(400);

    // Custom room (mutator / non-ranked-comp) syncs rainstorm weatherPreset
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'Dust Rainstorm Custom',
        mode: 'elimination',
        mapId: 'dust',
        mutators: ['nadefest'],
        weatherPreset: 'rainstorm',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse & {
      room: { weatherPreset?: string; isRankedStandard?: boolean };
    };
    createdRoomCodes.push(created.code);
    expect(created.room.isRankedStandard).toBe(false);
    expect(created.room.weatherPreset).toBe('rainstorm');

    const hostConn = await openRoomHandshake(created.code, host, 'host');
    openSockets.push(hostConn.client);
    expect(hostConn.welcome.weatherPreset).toBe('rainstorm');

    // Host updates weatherPreset via lobby control message to morning_fog
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'lobby',
        ing: false,
        opts: { mode: 'comp', map: 'dust', mutators: ['nadefest'], weatherPreset: 'morning_fog' },
      })}`,
    );

    const guestConn = await openRoomHandshake(created.code, guest, 'guest');
    openSockets.push(guestConn.client);
    expect(guestConn.welcome.weatherPreset).toBe('morning_fog');

    const specConn = await openRoomHandshake(created.code, spec, 'spec');
    openSockets.push(specConn.client);
    expect(specConn.welcome.weatherPreset).toBe('morning_fog');
  });

  it('strictly locks weatherPreset to default in standard ranked competitive rooms even if host attempts override', async () => {
    const host = await registerUser('b4w_rank_host', '排位房主');
    const guest = await registerUser('b4w_rank_guest', '排位队员');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'Ranked Comp Dust',
        mode: 'elimination',
        mapId: 'dust',
        weatherPreset: 'sandstorm',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse & {
      room: { weatherPreset?: string; isRankedStandard?: boolean };
    };
    createdRoomCodes.push(created.code);
    expect(created.room.isRankedStandard).toBe(true);
    expect(created.room.weatherPreset).toBe('default');

    const hostConn = await openRoomHandshake(created.code, host, 'host');
    openSockets.push(hostConn.client);
    expect(hostConn.welcome.isRankedStandard).toBe(true);
    expect(hostConn.welcome.weatherPreset).toBe('default');

    // Even if host tries to inject night weather via lobby opts in a standard ranked room, DO enforces default
    hostConn.client.sendRaw(
      `*|${JSON.stringify({
        t: 'lobby',
        ing: false,
        opts: { mode: 'comp', map: 'dust', mutators: [], weatherPreset: 'night' },
      })}`,
    );

    const guestConn = await openRoomHandshake(created.code, guest, 'guest');
    openSockets.push(guestConn.client);
    expect(guestConn.welcome.isRankedStandard).toBe(true);
    expect(guestConn.welcome.weatherPreset).toBe('default');
  });
});
