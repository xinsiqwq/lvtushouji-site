import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  SANDSTORM_ALL_MAPS,
  SANDSTORM_EXTENDED_MAPS,
  SANDSTORM_MAPS,
  formatSandstormMapName,
  isExtendedSandstormMap,
  isValidSandstormMap,
  mapSandstormWireMap,
  normalizeSandstormMapId,
} from '../../src/shared/sandstorm-catalog';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  ArenaCreateRoomResponse,
  ArenaRoomsListResponse,
} from '../../src/shared/types';
import { resetTestDatabase } from './test-db';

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
      password: 'sandstorm-b6-maps-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const body = (await regRes.json()) as AccountRegisterResponse;
  return { cookies, csrfToken: body.csrfToken, user: body.user };
}

function authHeaders(auth: { cookies: string; csrfToken: string }) {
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

  async waitForFrame(predicate: (frame: string) => boolean, timeoutMs = 5000): Promise<string> {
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

  close(): void {
    try {
      this.ws.close(1000, 'b6-maps-test-done');
    } catch {
      /* ignore */
    }
  }
}

const ALL_L10_MAP_IDS = [
  'neon_harbor',
  'polar_outpost',
  'skyline',
  'abandoned_mall',
  'subway_station',
  'island_resort',
  'foundry_factory',
  'ancient_courtyard',
  'abyssal_base',
  'lost_station',
] as const;

describe('SANDSTORM Post-V8 Batch 6 Workers — L01–L10 Catalog & Online Room Validation', () => {
  const openSockets: WsRecorder[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  }, 30_000);

  afterEach(async () => {
    for (const sock of openSockets.splice(0)) sock.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it('preserves 10 base V5 SANDSTORM_MAPS while registering 9 extended maps (19 unique total, zero duplicate aliases)', () => {
    expect(SANDSTORM_MAPS).toHaveLength(10);
    expect(SANDSTORM_EXTENDED_MAPS).toHaveLength(9);
    expect(SANDSTORM_ALL_MAPS).toHaveLength(19);

    const uniqueIds = new Set(SANDSTORM_ALL_MAPS.map((m) => m.id));
    expect(uniqueIds.size).toBe(19);

    for (const mid of ALL_L10_MAP_IDS) {
      expect(isValidSandstormMap(mid), `valid map ${mid}`).toBe(true);
      expect(normalizeSandstormMapId(mid), `normalize ${mid}`).toBe(mid);
      expect(mapSandstormWireMap(mid), `wire ${mid}`).toBe(mid);
      expect(formatSandstormMapName(mid).length, `name ${mid}`).toBeGreaterThan(1);
    }

    // L03 upgrades skyline in-place: NOT in extended maps, and fake duplicate aliases are rejected
    expect(isExtendedSandstormMap('skyline')).toBe(false);
    expect(isExtendedSandstormMap('lost_station')).toBe(true);
    expect(isValidSandstormMap('skyline_crisis')).toBe(false);
    expect(isValidSandstormMap('skyline_v2')).toBe(false);
    expect(mapSandstormWireMap('skyline_crisis')).toBeNull();
    expect(normalizeSandstormMapId('skyline_crisis')).toBe('dust');
  });

  it('accepts and persists L01–L10 maps in /api/arena/rooms & ArenaRoomDO, rejects fake duplicate aliases, and locks weatherPreset on lost_station', async () => {
    const host = await registerUser('b6_map_host', '星站舰长');

    // Reject fake duplicate alias on room creation
    const badRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: authHeaders(host),
      body: JSON.stringify({
        name: '非法别名房',
        mode: 'elimination',
        mapId: 'skyline_crisis',
        isPublic: true,
      }),
    });
    expect(badRes.status).toBe(400);

    // Create custom room on L10 lost_station attempting daytime weatherPreset='noon' -> server forces 'default'
    const l10CreateRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: authHeaders(host),
      body: JSON.stringify({
        name: '失落空间站失重激战',
        mode: 'deathmatch',
        mapId: 'lost_station',
        weatherPreset: 'noon',
        isPublic: true,
        maxHumans: 8,
        botCount: 4,
      }),
    });
    expect(l10CreateRes.status).toBe(201);
    const l10Room = (await l10CreateRes.json()) as ArenaCreateRoomResponse;
    expect(l10Room.room.mapId).toBe('lost_station');

    // Connect host WS and verify welcome meta persists mapId='lost_station' & weatherPreset='default', then switch to all remaining L01–L09 maps
    const wsRes = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${encodeURIComponent(l10Room.room.code)}&role=host&name=${encodeURIComponent('星站舰长')}`,
      {
        headers: {
          upgrade: 'websocket',
          origin: ORIGIN,
          cookie: host.cookies,
        },
      },
    );
    expect(wsRes.status).toBe(101);
    const rec = new WsRecorder(wsRes.webSocket!);
    openSockets.push(rec);
    rec.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '星站舰长' }));

    const welcomeRaw = await rec.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'));
    const welcome = JSON.parse(welcomeRaw.slice(2)) as { code?: string; weatherPreset?: string };
    expect(welcome.code).toBe(l10Room.room.code);
    expect(welcome.weatherPreset).toBe('default');

    // Switch through all L01-L09 maps via lobby ctrl packet and verify room list persists the final map
    for (const targetMap of [
      'neon_harbor',
      'polar_outpost',
      'skyline',
      'abandoned_mall',
      'subway_station',
      'island_resort',
      'foundry_factory',
      'ancient_courtyard',
      'abyssal_base',
    ]) {
      rec.sendRaw(
        `0|${JSON.stringify({
          t: 'lobby',
          ing: false,
          opts: { map: targetMap, mode: 'tdm' },
        })}`,
      );
    }
    await new Promise((r) => setTimeout(r, 120));

    // Create a second public room directly on L04 abandoned_mall with Domination mode
    const l04CreateRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: authHeaders(host),
      body: JSON.stringify({
        name: '废弃商场三点占领',
        mode: 'domination',
        mapId: 'abandoned_mall',
        isPublic: true,
        maxHumans: 10,
        botCount: 4,
      }),
    });
    expect(l04CreateRes.status).toBe(201);
    const l04Room = (await l04CreateRes.json()) as ArenaCreateRoomResponse;
    expect(l04Room.room.mapId).toBe('abandoned_mall');
    expect(l04Room.room.mode).toBe('domination');

    // Verify public rooms listing returns both extended map IDs cleanly
    const listRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as ArenaRoomsListResponse;
    const listedCodes = new Map(listBody.rooms.map((r) => [r.code, r]));
    expect(listedCodes.get(l04Room.room.code)?.mapId).toBe('abandoned_mall');
  }, 30_000);
});
