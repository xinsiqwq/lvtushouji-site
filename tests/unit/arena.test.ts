import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { applySchema, resetSchemaReadyForTests } from '../../src/server/db/schema';
import { recordSandstormMatchResults } from '../../src/server/routes/sandstorm';
import type { AppBindings } from '../../src/server/types';
import {
  ARENA_ROOM_CODE_ALPHABET,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  sanitizeArenaPlayerName,
  sanitizeRoomName,
} from '../../src/shared/arena-utils';
import type {
  AccountSessionUser,
  ArenaAdminSnapshotResponse,
  ArenaCreateRoomResponse,
  ArenaMatchesResponse,
  ArenaRoomsListResponse,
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

async function registerArenaUser(username: string, displayName: string) {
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
      password: 'arena-user-password-2026',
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

async function clearArenaTables() {
  await resetTestDatabase(env.DB);
  await env.DB.prepare('DELETE FROM arena_lobbies').run();
  await env.DB.prepare('DELETE FROM arena_matches').run();
}

async function setupAdmin() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'arena-admin-password-2026' }),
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

class RawWsRecorder {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  closed = false;
  closeCode: number | null = null;
  closeReason = '';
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
    ws.addEventListener('close', (evt) => {
      this.closed = true;
      this.closeCode = evt.code;
      this.closeReason = evt.reason;
      const pending = this.closeWaiters;
      this.closeWaiters = [];
      for (const fn of pending) fn();
    });
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  sendBinary(bytes: ArrayBuffer | Uint8Array): void {
    this.ws.send(bytes);
  }

  async waitForFrame(predicate: (frame: string) => boolean, timeoutMs = 5000): Promise<string> {
    const hit = this.frames.find(predicate);
    if (hit !== undefined) return hit;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for Sandstorm WS frame`));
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
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket close`));
      }, timeoutMs);
      this.closeWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  close(): void {
    try {
      this.ws.close(1000, 'sandstorm-test-done');
    } catch {
      /* Already closed */
    }
  }
}

describe('Phase 4 SANDSTORM Utilities & Hardened Helpers', () => {
  it('generates and normalizes 6-char room codes and sanitizes player/room names safely', () => {
    for (let i = 0; i < 20; i += 1) {
      const code = generateRoomCode();
      expect(code).toHaveLength(6);
      expect(isValidRoomCode(code)).toBe(true);
      for (const ch of code) {
        expect(ARENA_ROOM_CODE_ALPHABET).toContain(ch);
      }
    }

    expect(normalizeRoomCode(' ab-c 23x ')).toBe('ABC23X');
    expect(normalizeRoomCode('12345')).toBeNull();
    expect(normalizeRoomCode(null)).toBeNull();

    expect(sanitizeArenaPlayerName('  <script>特勤\u0007  ')).toBe('script特勤');
    expect(sanitizeArenaPlayerName('   ')).toBe('火星特勤');
    expect(sanitizeArenaPlayerName('0123456789ABCDEFGH')).toBe('0123456789ABCDEF');

    expect(sanitizeRoomName(undefined)).toBe('沙暴行动房间');
    expect(sanitizeRoomName('  <沙暴>对战室\u0000  ')).toBe('沙暴对战室');
  });
});

describe('Phase 4 SANDSTORM Durable Object 64Hz Relay, Anti-Spoof & Admin Control', () => {
  beforeEach(async () => {
    await clearArenaTables();
  });

  afterEach(async () => {
    await env.DB.prepare('DELETE FROM arena_lobbies').run();
    await env.DB.prepare('DELETE FROM arena_matches').run();
  });

  it('relays 64Hz M-map snapshots across 10-player DO room above 320 msg/s with zero D1 ticks, issues host-only archiveToken, enforces auth & anti-spoof, and prevents spoofed online matches', async () => {
    // 0. Unauthenticated POST /api/arena/rooms & POST /api/arena/matches must return 401
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ name: '未登录房间', hostName: '匿名者', mode: 'elimination' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ source: 'solo', mode: 'elimination' }),
        })
      ).status,
    ).toBe(401);

    const hostUser = await registerArenaUser('ss_host1', '沙暴房主');
    const guest1User = await registerArenaUser('ss_guest1', '沙暴一号');
    const guest2User = await registerArenaUser('ss_guest2', '沙暴二号');
    const dupUser = await registerArenaUser('ss_dup1', '冒牌用户');

    // 1. Create a 10-player (5v5) public Sandstorm room; spoofed hostName is ignored
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(hostUser),
      body: JSON.stringify({
        name: '沙暴行动测试房',
        hostName: '伪造黑客房主',
        mode: 'elimination',
        isPublic: true,
        maxHumans: 10,
        botCount: 4,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    expect(created.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(created.room.maxHumans).toBe(10);
    expect(created.room.hostName).toBe('沙暴房主');

    // 2. Listed in public rooms + rejects missing upgrade (426), foreign origin (403), and unauth WS (401)
    const roomsRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`);
    expect(roomsRes.status).toBe(200);
    const roomsBody = (await roomsRes.json()) as ArenaRoomsListResponse;
    expect(roomsBody.rooms.some((r) => r.code === created.code)).toBe(true);

    const noUpgrade = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
      headers: { origin: ORIGIN, cookie: hostUser.cookies },
    });
    expect(noUpgrade.status).toBe(426);

    const badOrigin = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
      headers: { upgrade: 'websocket', origin: 'https://evil.example', cookie: hostUser.cookies },
    });
    expect(badOrigin.status).toBe(403);

    const unauthWs = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN },
    });
    expect(unauthWs.status).toBe(401);

    // 3. Connect Host, Guest 1, Guest 2 (distinct authenticated users)
    const wsHostRes = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`,
      { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: hostUser.cookies } },
    );
    expect(wsHostRes.status).toBe(101);
    const host = new RawWsRecorder(wsHostRes.webSocket!);

    const wsGuest1Res = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`,
      { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: guest1User.cookies } },
    );
    expect(wsGuest1Res.status).toBe(101);
    const guest1 = new RawWsRecorder(wsGuest1Res.webSocket!);

    // Also confirm /ws accepts sockets cleanly even without explicit &proto=sandstorm
    const wsGuest2Res = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${created.code}`,
      { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: guest2User.cookies } },
    );
    expect(wsGuest2Res.status).toBe(101);
    const guest2 = new RawWsRecorder(wsGuest2Res.webSocket!);

    let dupHost: RawWsRecorder | null = null;
    let sameUserClone: RawWsRecorder | null = null;
    try {
      // Host hello -> server/DO ignores spoofed hello.name and enforces account displayName ('沙暴房主')
      host.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '篡改房主名' }));
      const hostWelcomeRaw = await host.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"welcome"'),
      );
      const hostWelcome = JSON.parse(hostWelcomeRaw.slice(2)) as {
        t: string;
        id: number;
        role: string;
        code: string;
        userId?: string;
        verified?: boolean;
        archiveToken?: string;
      };
      expect(hostWelcome.t).toBe('welcome');
      expect(hostWelcome.role).toBe('host');
      expect(hostWelcome.code).toBe(created.code);
      expect(hostWelcome.id).toBeGreaterThanOrEqual(1);
      expect(hostWelcome.userId).toBe(hostUser.user.id);
      expect(hostWelcome.verified).toBe(true);
      expect(typeof hostWelcome.archiveToken).toBe('string');
      expect(hostWelcome.archiveToken!.length).toBeGreaterThanOrEqual(16);

      // Same user attempting a second active human connection is rejected with duplicate_user
      const wsSameUserRes = await SELF.fetch(
        `${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`,
        { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: hostUser.cookies } },
      );
      expect(wsSameUserRes.status).toBe(101);
      sameUserClone = new RawWsRecorder(wsSameUserRes.webSocket!);
      sameUserClone.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '分身' }));
      const dupUserErr = await sameUserClone.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"code":"duplicate_user"'),
      );
      expect(dupUserErr).toContain('duplicate_user');

      // Duplicate host from another user rejected
      const wsDupRes = await SELF.fetch(
        `${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`,
        { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: dupUser.cookies } },
      );
      expect(wsDupRes.status).toBe(101);
      dupHost = new RawWsRecorder(wsDupRes.webSocket!);
      dupHost.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '冒牌房主' }));
      const dupErr = await dupHost.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"error"'),
      );
      expect(dupErr).toContain('房间已有房主');

      // Guest 1 & Guest 2 hello -> archiveToken must NEVER be exposed to guests, spoofed hello.name ignored
      guest1.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '伪造一号名' }));
      const g1WelcomeRaw = await guest1.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"welcome"'),
      );
      const g1Welcome = JSON.parse(g1WelcomeRaw.slice(2)) as {
        t: string;
        id: number;
        role: string;
        host: string | null;
        code: string;
        userId?: string;
        verified?: boolean;
        archiveToken?: string;
      };
      expect(g1Welcome.role).toBe('guest');
      expect(g1Welcome.host).toBe('沙暴房主');
      expect(g1Welcome.userId).toBe(guest1User.user.id);
      expect(g1Welcome.verified).toBe(true);
      expect(g1Welcome.archiveToken).toBeUndefined();
      const g1JoinFrame = await host.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"join"') && f.includes(`"id":${g1Welcome.id}`),
      );
      expect(JSON.parse(g1JoinFrame.slice(2)).name).toBe('沙暴一号');

      guest2.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '伪造二号名' }));
      const g2WelcomeRaw = await guest2.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"welcome"'),
      );
      const g2Welcome = JSON.parse(g2WelcomeRaw.slice(2)) as {
        id: number;
        role: string;
        archiveToken?: string;
      };
      expect(g2Welcome.role).toBe('guest');
      expect(g2Welcome.archiveToken).toBeUndefined();
      const g2JoinFrame = await host.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"join"') && f.includes(`"id":${g2Welcome.id}`),
      );
      expect(JSON.parse(g2JoinFrame.slice(2)).name).toBe('沙暴二号');

      // Host `*|` broadcast (`start`) -> persisted in DO SQLite & synced to D1 as `'live'`
      host.sendRaw('*|' + JSON.stringify({ t: 'start', opts: { mode: 'comp' } }));
      await guest1.waitForFrame((f) => f === `${hostWelcome.id}|{"t":"start","opts":{"mode":"comp"}}`);
      await guest2.waitForFrame((f) => f === `${hostWelcome.id}|{"t":"start","opts":{"mode":"comp"}}`);

      await new Promise((r) => setTimeout(r, 80));
      const lobbyBeforeSnapshots = await env.DB.prepare(
        'SELECT phase, human_count, updated_at FROM arena_lobbies WHERE code = ?',
      )
        .bind(created.code)
        .first<{ phase: string; human_count: number; updated_at: string }>();
      expect(lobbyBeforeSnapshots?.phase).toBe('live');
      expect(lobbyBeforeSnapshots?.human_count).toBe(3);

      // Verify DO /status reads persisted `'live'` phase from SQLite state
      const statusRes = await (env as unknown as AppBindings).ARENA_ROOM.getByName(
        `room:${created.code}`,
      ).fetch('https://arena.internal/status');
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as { room: { phase: string } };
      expect(statusBody.room.phase).toBe('live');

      // Host `<pid>|` unicast & Guest -> Host `in` relay
      host.sendRaw(`${g1Welcome.id}|` + JSON.stringify({ t: 'unicast_sync', seq: 42 }));
      const uni1 = await guest1.waitForFrame((f) => f.includes('"t":"unicast_sync"'));
      expect(uni1).toBe(`${hostWelcome.id}|{"t":"unicast_sync","seq":42}`);

      guest1.sendRaw(JSON.stringify({ t: 'in', seq: 9, fw: 1, rt: 0 }));
      const relayedIn = await host.waitForFrame(
        (f) => f.startsWith(`${g1Welcome.id}|`) && f.includes('"t":"in"'),
      );
      expect(relayedIn).toBe(`${g1Welcome.id}|{"t":"in","seq":9,"fw":1,"rt":0}`);

      // High-frequency Host burst (> 320 frames in < 1s) using single-broadcast `M` map:
      // Must NOT trigger rate limiting ("消息频率过高") and must produce ZERO D1 writes
      for (let tk = 1; tk <= 340; tk += 1) {
        host.sendRaw(
          '*|' +
            JSON.stringify({
              t: 's',
              tk,
              A: [[1, 0, 1, 0, 0, 0]],
              M: {
                [g1Welcome.id]: { rp: 0, cb: 1, bt: 15, ev: [] },
                [g2Welcome.id]: { rp: 0, cb: 1, bt: 15, ev: [] },
              },
            }),
        );
      }
      await guest1.waitForFrame((f) => f.includes('"t":"s"') && f.includes('"tk":340'));
      await guest2.waitForFrame((f) => f.includes('"t":"s"') && f.includes('"tk":340'));
      expect(host.frames.some((f) => f.includes('消息频率过高'))).toBe(false);
      expect(guest2.frames.some((f) => f.includes('"t":"unicast_sync"'))).toBe(false);

      // Verify ZERO D1 writes during high-frequency snapshot burst
      const lobbyAfterSnapshots = await env.DB.prepare(
        'SELECT updated_at FROM arena_lobbies WHERE code = ?',
      )
        .bind(created.code)
        .first<{ updated_at: string }>();
      expect(lobbyAfterSnapshots?.updated_at).toBe(lobbyBeforeSnapshots?.updated_at);

      // Online match anti-spoofing BEFORE host closes: missing -> 403, wrong -> 403, valid -> 201, replay -> 429
      const sampleMatchPayload = {
        roomCode: created.code,
        source: 'online' as const,
        mode: 'elimination' as const,
        winnerTeam: 'blue' as const,
        scoreRed: 5,
        scoreBlue: 8,
        mvpName: '沙暴房主',
        mvpKills: 18,
        mvpDeaths: 6,
        mvpHeadshots: 9,
        durationMs: 245000,
        playerCount: 10,
        botCount: 0,
        players: [
          {
            id: 'p_1',
            name: '沙暴房主',
            team: 'blue' as const,
            isBot: false,
            kills: 18,
            deaths: 6,
            assists: 3,
            headshots: 9,
            damage: 1920,
            score: 360,
          },
        ],
      };

      const missingTokenRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(hostUser),
        body: JSON.stringify(sampleMatchPayload),
      });
      expect(missingTokenRes.status).toBe(403);

      const wrongTokenRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(hostUser),
        body: JSON.stringify({
          ...sampleMatchPayload,
          archiveToken: '00000000000000000000000000000000',
        }),
      });
      expect(wrongTokenRes.status).toBe(403);

      const validArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(hostUser),
        body: JSON.stringify({
          ...sampleMatchPayload,
          archiveToken: hostWelcome.archiveToken,
        }),
      });
      expect(validArchiveRes.status).toBe(201);

      const replayArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(hostUser),
        body: JSON.stringify({
          ...sampleMatchPayload,
          archiveToken: hostWelcome.archiveToken,
        }),
      });
      expect(replayArchiveRes.status).toBe(429);

      // Host leaves mid-match (`phase === 'live'`) while Guest 1 & Guest 2 stay connected:
      // Must broadcast hostleft (to exit 3D match), promote Guest 1 with fresh archiveToken, notify Guest 2 hostup, and sync D1!
      host.close();
      await guest1.waitForFrame((f) => f === '0|{"t":"hostleft"}');
      await guest2.waitForFrame((f) => f === '0|{"t":"hostleft"}');

      const promotedG1Raw = await guest1.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"promoted"'),
      );
      const promotedG1 = JSON.parse(promotedG1Raw.slice(2)) as {
        t: string;
        id: number;
        code: string;
        archiveToken: string;
        wasLive: boolean;
        peers: Array<{ id: number; name: string }>;
      };
      expect(promotedG1.id).toBe(g1Welcome.id);
      expect(promotedG1.code).toBe(created.code);
      expect(promotedG1.wasLive).toBe(true);
      expect(typeof promotedG1.archiveToken).toBe('string');
      expect(promotedG1.archiveToken.length).toBeGreaterThanOrEqual(16);
      expect(promotedG1.archiveToken).not.toBe(hostWelcome.archiveToken);
      expect(promotedG1.peers).toMatchObject([{ id: g2Welcome.id, name: '沙暴二号' }]);

      const hostUpG2Raw = await guest2.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"hostup"'),
      );
      const hostUpG2 = JSON.parse(hostUpG2Raw.slice(2)) as {
        t: string;
        name: string;
        hostId: number;
      };
      expect(hostUpG2.name).toBe('沙暴一号');
      expect(hostUpG2.hostId).toBe(g1Welcome.id);

      await new Promise((r) => setTimeout(r, 80));
      const lobbyAfterMigration = await env.DB.prepare(
        'SELECT host_name, phase, human_count FROM arena_lobbies WHERE code = ?',
      )
        .bind(created.code)
        .first<{ host_name: string; phase: string; human_count: number }>();
      expect(lobbyAfterMigration?.host_name).toBe('沙暴一号');
      expect(lobbyAfterMigration?.phase).toBe('lobby');
      expect(lobbyAfterMigration?.human_count).toBe(2);

      // Departed host token MUST be invalidated after rotation
      const oldHostTokenAfterMigration = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(hostUser),
        body: JSON.stringify({
          ...sampleMatchPayload,
          archiveToken: hostWelcome.archiveToken,
        }),
      });
      expect(oldHostTokenAfterMigration.status).toBe(403);

      // Next, while in lobby phase (`wasLive === false`), close promoted Guest 1 -> Guest 2 promoted with fresh token (no duplicate hostleft)
      const hostLeftCountBefore = guest2.frames.filter((f) => f === '0|{"t":"hostleft"}').length;
      guest1.close();
      const promotedG2Raw = await guest2.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"promoted"'),
      );
      const promotedG2 = JSON.parse(promotedG2Raw.slice(2)) as {
        id: number;
        archiveToken: string;
        wasLive: boolean;
        peers: Array<{ id: number; name: string }>;
      };
      expect(promotedG2.id).toBe(g2Welcome.id);
      expect(promotedG2.wasLive).toBe(false);
      expect(promotedG2.peers).toEqual([]);
      expect(promotedG2.archiveToken).not.toBe(promotedG1.archiveToken);
      expect(guest2.frames.filter((f) => f === '0|{"t":"hostleft"}').length).toBe(
        hostLeftCountBefore,
      );

      // Promoted Guest 2's fresh archiveToken works cleanly (lastArchiveAt reset on migration)
      const g2ArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(guest2User),
        body: JSON.stringify({
          ...sampleMatchPayload,
          archiveToken: promotedG2.archiveToken,
        }),
      });
      expect(g2ArchiveRes.status).toBe(201);
    } finally {
      sameUserClone?.close();
      dupHost?.close();
      host.close();
      guest1.close();
      guest2.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  it('archives solo matches (ignoring spoofed name), supports admin force-close room (DELETE /api/admin/arena/rooms/:code), includes arena_matches in SQL backup, and protects admin routes', async () => {
    const shooter = await registerArenaUser('ss_shooter', '沙暴神射');
    const closeHostUser = await registerArenaUser('ss_closehost', '测试房主');

    // 1. Submit solo match without archiveToken -> 201; spoofed player/mvp name is overwritten by verified displayName
    const postMatch = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
      method: 'POST',
      headers: userHeaders(shooter),
      body: JSON.stringify({
        roomCode: 'SOLO99',
        source: 'solo',
        mode: 'elimination',
        winnerTeam: 'red',
        scoreRed: 5,
        scoreBlue: 2,
        mvpName: '伪造枪神',
        mvpKills: 9,
        mvpDeaths: 2,
        mvpHeadshots: 5,
        durationMs: 142000,
        playerCount: 1,
        botCount: 4,
        players: [
          {
            id: 'h1',
            name: '伪造枪神',
            team: 'red',
            isBot: false,
            kills: 9,
            deaths: 2,
            assists: 1,
            headshots: 5,
            damage: 980,
            score: 185,
          },
          {
            id: 'b1',
            name: '沙暴-AI',
            team: 'blue',
            isBot: true,
            kills: 2,
            deaths: 5,
            assists: 0,
            headshots: 1,
            damage: 240,
            score: 40,
          },
        ],
      }),
    });
    expect(postMatch.status).toBe(201);
    const saved = (await postMatch.json()) as {
      match: { id: string; mvpName: string; players: Array<{ name: string; userId?: string; verified?: boolean }> };
    };
    expect(saved.match.mvpName).toBe('沙暴神射');
    expect(saved.match.players[0]?.name).toBe('沙暴神射');
    expect(saved.match.players[0]?.userId).toBe(shooter.user.id);
    expect(saved.match.players[0]?.verified).toBe(true);

    // 2. Public matches list never leaks visitor_id / visitorPrefix
    const publicMatchesRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`);
    expect(publicMatchesRes.status).toBe(200);
    const rawPublic = await publicMatchesRes.text();
    expect(rawPublic).not.toContain('visitor_id');
    expect(rawPublic).not.toContain('visitorPrefix');
    const publicMatches = JSON.parse(rawPublic) as ArenaMatchesResponse;
    expect(publicMatches.matches).toHaveLength(1);
    expect(publicMatches.matches[0]?.id).toBe(saved.match.id);

    // 3. Unauthenticated admin endpoints return 401
    expect((await SELF.fetch(`${ORIGIN}/api/admin/arena/snapshot`)).status).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/arena/rooms/ABC234`, {
          method: 'DELETE',
          headers: { origin: ORIGIN },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/arena/matches/${saved.match.id}`, {
          method: 'DELETE',
          headers: { origin: ORIGIN },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/arena/matches/reset`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ all: true }),
        })
      ).status,
    ).toBe(401);

    // 4. Create active lobby & connect host WS so we can test admin force-close
    const auth = await setupAdmin();
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(closeHostUser),
      body: JSON.stringify({
        name: '待查封房间',
        hostName: '测试房主',
        mode: 'deathmatch',
        isPublic: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const roomCreated = (await createRes.json()) as ArenaCreateRoomResponse;

    const wsRes = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${roomCreated.code}&proto=sandstorm`,
      { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: closeHostUser.cookies } },
    );
    expect(wsRes.status).toBe(101);
    const hostWs = new RawWsRecorder(wsRes.webSocket!);

    try {
      hostWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '测试房主' }));
      await hostWs.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'));

      const snapBeforeClose = (await (
        await SELF.fetch(`${ORIGIN}/api/admin/arena/snapshot`, {
          headers: adminHeaders(auth, false),
        })
      ).json()) as ArenaAdminSnapshotResponse;
      expect(snapBeforeClose.lobbies.some((l) => l.code === roomCreated.code)).toBe(true);

      const closeRoomRes = await SELF.fetch(
        `${ORIGIN}/api/admin/arena/rooms/${roomCreated.code}`,
        {
          method: 'DELETE',
          headers: adminHeaders(auth, false),
        },
      );
      expect(closeRoomRes.status).toBe(200);
      await hostWs.waitForFrame((f) => f.includes('管理员已关闭房间'));
      await hostWs.waitForClose();

      const snapAfterClose = (await (
        await SELF.fetch(`${ORIGIN}/api/admin/arena/snapshot`, {
          headers: adminHeaders(auth, false),
        })
      ).json()) as ArenaAdminSnapshotResponse;
      expect(snapAfterClose.lobbies.some((l) => l.code === roomCreated.code)).toBe(false);

      // 5. Authenticated admin backup includes arena_matches and excludes arena_lobbies
      const backupRes = await SELF.fetch(`${ORIGIN}/api/admin/backup`, {
        headers: adminHeaders(auth, false),
      });
      expect(backupRes.status).toBe(200);
      const zipBytes = new Uint8Array(await backupRes.arrayBuffer());
      const files = unzipSync(zipBytes);
      const sqlText = new TextDecoder().decode(files['library.sql']);
      expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS arena_matches');
      expect(sqlText).toContain('INSERT INTO arena_matches');
      expect(sqlText).toContain('e6b299e69ab4e7a59ee5b084'); // UTF-8 hex for '沙暴神射'
      expect(sqlText).not.toContain('INSERT INTO arena_lobbies');

      // 6. Single delete & bulk reset
      const delRes = await SELF.fetch(`${ORIGIN}/api/admin/arena/matches/${saved.match.id}`, {
        method: 'DELETE',
        headers: adminHeaders(auth, false),
      });
      expect(delRes.status).toBe(200);

      const afterDel = (await (
        await SELF.fetch(`${ORIGIN}/api/admin/arena/snapshot`, {
          headers: adminHeaders(auth, false),
        })
      ).json()) as ArenaAdminSnapshotResponse;
      expect(afterDel.matches).toHaveLength(0);

      const resetRes = await SELF.fetch(`${ORIGIN}/api/admin/arena/matches/reset`, {
        method: 'POST',
        headers: adminHeaders(auth),
        body: JSON.stringify({ all: true }),
      });
      expect(resetRes.status).toBe(200);
    } finally {
      hostWs.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  it('supports Sandstorm v3.0 mars map, armsrace/retake modes, live "t":"score" lobby sync with zero D1 ticks on "t":"s" bursts, mapId round-tripping, and legacy schema auto-migration', async () => {
    // 1. Verify applySchema safely migrates legacy arena_lobbies & arena_matches missing map_id
    await env.DB.batch([
      env.DB.prepare('DROP TABLE IF EXISTS arena_lobbies'),
      env.DB.prepare('DROP TABLE IF EXISTS arena_matches'),
      env.DB.prepare(
        "CREATE TABLE arena_lobbies (code TEXT PRIMARY KEY, name TEXT NOT NULL, host_name TEXT NOT NULL, mode TEXT NOT NULL, is_public INTEGER NOT NULL DEFAULT 1, phase TEXT NOT NULL DEFAULT 'lobby', human_count INTEGER NOT NULL DEFAULT 0, max_humans INTEGER NOT NULL DEFAULT 8, bot_count INTEGER NOT NULL DEFAULT 4, bot_difficulty TEXT NOT NULL DEFAULT 'veteran', rounds_to_win INTEGER NOT NULL DEFAULT 5, target_kills INTEGER NOT NULL DEFAULT 25, score_red INTEGER NOT NULL DEFAULT 0, score_blue INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
      ),
      env.DB.prepare(
        "CREATE TABLE arena_matches (id TEXT PRIMARY KEY, room_code TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('online', 'solo')), mode TEXT NOT NULL, winner_team TEXT NOT NULL, score_red INTEGER NOT NULL DEFAULT 0, score_blue INTEGER NOT NULL DEFAULT 0, mvp_name TEXT NOT NULL, mvp_kills INTEGER NOT NULL DEFAULT 0, mvp_deaths INTEGER NOT NULL DEFAULT 0, mvp_headshots INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0, player_count INTEGER NOT NULL DEFAULT 1, bot_count INTEGER NOT NULL DEFAULT 0, players_json TEXT NOT NULL DEFAULT '[]', visitor_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)",
      ),
    ]);
    resetSchemaReadyForTests();
    await applySchema(env.DB);
    const [lobbyInfo, matchInfo] = await env.DB.batch([
      env.DB.prepare('PRAGMA table_info(arena_lobbies)'),
      env.DB.prepare('PRAGMA table_info(arena_matches)'),
    ]);
    expect((lobbyInfo.results as Array<{ name: string }>).some((c) => c.name === 'map_id')).toBe(
      true,
    );
    expect((matchInfo.results as Array<{ name: string }>).some((c) => c.name === 'map_id')).toBe(
      true,
    );

    // 2. Reject invalid mapId / mode on room creation
    const commanderUser = await registerArenaUser('ss_cmd', '火星指挥官');
    const pioneerUser = await registerArenaUser('ss_pio', '火星先锋');

    const badMapRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(commanderUser),
      body: JSON.stringify({ name: '非法地图', mode: 'armsrace', mapId: 'pluto' }),
    });
    expect(badMapRes.status).toBe(400);

    const badModeRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(commanderUser),
      body: JSON.stringify({ name: '非法模式', mode: 'battle_royale', mapId: 'mars' }),
    });
    expect(badModeRes.status).toBe(400);

    // 3. Create public Mars Arms Race room and verify GET /api/arena/rooms returns mapId & mode
    const createMarsRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(commanderUser),
      body: JSON.stringify({
        name: '火星赤岩前哨测试房',
        hostName: '火星指挥官',
        mode: 'armsrace',
        mapId: 'mars',
        isPublic: true,
        maxHumans: 10,
      }),
    });
    expect(createMarsRes.status).toBe(201);
    const createdMars = (await createMarsRes.json()) as ArenaCreateRoomResponse;
    expect(createdMars.room.mode).toBe('armsrace');
    expect(createdMars.room.mapId).toBe('mars');
    expect(createdMars.room.scoreRed).toBe(0);
    expect(createdMars.room.scoreBlue).toBe(0);

    const roomsListRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`);
    expect(roomsListRes.status).toBe(200);
    const roomsList = (await roomsListRes.json()) as ArenaRoomsListResponse;
    const listedMars = roomsList.rooms.find((r) => r.code === createdMars.code);
    expect(listedMars?.mode).toBe('armsrace');
    expect(listedMars?.mapId).toBe('mars');

    // 4. Connect Host + Guest, verify lobby/start/score/end sync + ZERO D1 writes on 64Hz "t":"s" bursts
    const wsHostRes = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${createdMars.code}&proto=sandstorm`,
      { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: commanderUser.cookies } },
    );
    expect(wsHostRes.status).toBe(101);
    const host = new RawWsRecorder(wsHostRes.webSocket!);

    const wsGuestRes = await SELF.fetch(
      `${ORIGIN}/api/arena/ws?room=${createdMars.code}&proto=sandstorm`,
      { headers: { upgrade: 'websocket', origin: ORIGIN, cookie: pioneerUser.cookies } },
    );
    expect(wsGuestRes.status).toBe(101);
    const guest = new RawWsRecorder(wsGuestRes.webSocket!);

    try {
      host.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '火星指挥官' }));
      const hostWelcomeRaw = await host.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"welcome"'),
      );
      const hostWelcome = JSON.parse(hostWelcomeRaw.slice(2)) as {
        id: number;
        archiveToken: string;
      };

      guest.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '火星先锋' }));
      await guest.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'));

      // Host changes options in lobby -> retake on harbor
      host.sendRaw(
        '*|' + JSON.stringify({ t: 'lobby', ing: false, opts: { mode: 'retake', map: 'harbor' } }),
      );
      await guest.waitForFrame((f) => f.includes('"t":"lobby"') && f.includes('"map":"harbor"'));
      await new Promise((r) => setTimeout(r, 80));

      const afterLobbyOpts = await env.DB.prepare(
        'SELECT mode, map_id, phase, score_red, score_blue FROM arena_lobbies WHERE code = ?',
      )
        .bind(createdMars.code)
        .first<{
          mode: string;
          map_id: string;
          phase: string;
          score_red: number;
          score_blue: number;
        }>();
      expect(afterLobbyOpts).toEqual({
        mode: 'retake',
        map_id: 'harbor',
        phase: 'lobby',
        score_red: 0,
        score_blue: 0,
      });

      // Host starts match on Mars in retake mode -> phase='live', map_id='mars', scores=0:0
      host.sendRaw('*|' + JSON.stringify({ t: 'start', opts: { mode: 'retake', map: 'mars' } }));
      await guest.waitForFrame((f) => f.includes('"t":"start"') && f.includes('"map":"mars"'));
      await new Promise((r) => setTimeout(r, 80));

      // Host broadcasts score update: sc: [ctScore, tScore] => scoreBlue = 5, scoreRed = 3
      host.sendRaw('*|' + JSON.stringify({ t: 'score', sc: [5, 3] }));
      await guest.waitForFrame((f) => f.includes('"t":"score"') && f.includes('[5,3]'));
      await new Promise((r) => setTimeout(r, 80));

      const lobbyAfterScore = await env.DB.prepare(
        'SELECT mode, map_id, phase, score_red, score_blue, updated_at FROM arena_lobbies WHERE code = ?',
      )
        .bind(createdMars.code)
        .first<{
          mode: string;
          map_id: string;
          phase: string;
          score_red: number;
          score_blue: number;
          updated_at: string;
        }>();
      expect(lobbyAfterScore?.mode).toBe('retake');
      expect(lobbyAfterScore?.map_id).toBe('mars');
      expect(lobbyAfterScore?.phase).toBe('live');
      expect(lobbyAfterScore?.score_red).toBe(3);
      expect(lobbyAfterScore?.score_blue).toBe(5);

      const doStatusRes = await (env as unknown as AppBindings).ARENA_ROOM.getByName(
        `room:${createdMars.code}`,
      ).fetch('https://arena.internal/status');
      expect(doStatusRes.status).toBe(200);
      const doStatus = (await doStatusRes.json()) as {
        room: { mode: string; mapId: string; phase: string; scoreRed: number; scoreBlue: number };
      };
      expect(doStatus.room.mode).toBe('retake');
      expect(doStatus.room.mapId).toBe('mars');
      expect(doStatus.room.phase).toBe('live');
      expect(doStatus.room.scoreRed).toBe(3);
      expect(doStatus.room.scoreBlue).toBe(5);

      // Duplicate identical score + 160 high-frequency 64Hz "t":"s" snapshots -> ZERO D1 writes!
      host.sendRaw('*|' + JSON.stringify({ t: 'score', sc: [5, 3] }));
      for (let tk = 1; tk <= 160; tk += 1) {
        host.sendRaw('*|' + JSON.stringify({ t: 's', tk, A: [[1, 0, 1, 0, 0, 0]], M: {} }));
      }
      await guest.waitForFrame((f) => f.includes('"t":"s"') && f.includes('"tk":160'));
      await new Promise((r) => setTimeout(r, 80));

      const lobbyAfterBurst = await env.DB.prepare(
        'SELECT updated_at, score_red, score_blue FROM arena_lobbies WHERE code = ?',
      )
        .bind(createdMars.code)
        .first<{ updated_at: string; score_red: number; score_blue: number }>();
      expect(lobbyAfterBurst?.updated_at).toBe(lobbyAfterScore?.updated_at);
      expect(lobbyAfterBurst?.score_red).toBe(3);
      expect(lobbyAfterBurst?.score_blue).toBe(5);

      // Host ends match -> phase back to lobby and live scores reset to 0:0
      host.sendRaw('*|' + JSON.stringify({ t: 'end' }));
      await guest.waitForFrame((f) => f === `${hostWelcome.id}|{"t":"end"}`);
      await new Promise((r) => setTimeout(r, 80));

      const lobbyAfterEnd = await env.DB.prepare(
        'SELECT phase, score_red, score_blue FROM arena_lobbies WHERE code = ?',
      )
        .bind(createdMars.code)
        .first<{ phase: string; score_red: number; score_blue: number }>();
      expect(lobbyAfterEnd).toEqual({ phase: 'lobby', score_red: 0, score_blue: 0 });

      // 5. Round-trip online Retake match on Mars + solo Arms Race match defaulting to dust
      const retakeArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(commanderUser),
        body: JSON.stringify({
          roomCode: createdMars.code,
          source: 'online',
          archiveToken: hostWelcome.archiveToken,
          mode: 'retake',
          mapId: 'mars',
          winnerTeam: 'blue',
          scoreRed: 4,
          scoreBlue: 7,
          mvpName: '火星指挥官',
          mvpKills: 14,
          mvpDeaths: 5,
          mvpHeadshots: 8,
          durationMs: 185000,
          playerCount: 2,
          botCount: 8,
          players: [
            {
              id: 'p_host',
              name: '火星指挥官',
              team: 'blue',
              isBot: false,
              kills: 14,
              deaths: 5,
              assists: 2,
              headshots: 8,
              damage: 1640,
              score: 310,
            },
            {
              id: 'p_guest',
              name: '火星先锋',
              team: 'red',
              isBot: false,
              kills: 9,
              deaths: 8,
              assists: 3,
              headshots: 4,
              damage: 1120,
              score: 205,
            },
          ],
        }),
      });
      expect(retakeArchiveRes.status).toBe(201);
      const retakeSaved = (await retakeArchiveRes.json()) as {
        match: { id: string; mode: string; mapId: string };
      };
      expect(retakeSaved.match.mode).toBe('retake');
      expect(retakeSaved.match.mapId).toBe('mars');

      const armsRaceArchiveRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(commanderUser),
        body: JSON.stringify({
          source: 'solo',
          mode: 'armsrace',
          winnerTeam: 'red',
          scoreRed: 12,
          scoreBlue: 9,
          mvpName: '黄金爪刀',
          mvpKills: 24,
          mvpDeaths: 6,
          mvpHeadshots: 11,
          durationMs: 162000,
          playerCount: 1,
          botCount: 9,
          players: [
            {
              id: 'p_ar',
              name: '黄金爪刀',
              team: 'red',
              isBot: false,
              kills: 24,
              deaths: 6,
              assists: 1,
              headshots: 11,
              damage: 2540,
              score: 480,
            },
          ],
        }),
      });
      expect(armsRaceArchiveRes.status).toBe(201);
      const armsRaceSaved = (await armsRaceArchiveRes.json()) as {
        match: { id: string; mode: string; mapId: string };
      };
      expect(armsRaceSaved.match.mode).toBe('armsrace');
      expect(armsRaceSaved.match.mapId).toBe('dust');

      const shipMatchRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(commanderUser),
        body: JSON.stringify({
          source: 'solo',
          mode: 'deathmatch',
          mapId: 'ship',
          winnerTeam: 'blue',
          scoreRed: 38,
          scoreBlue: 50,
          mvpName: '运输船狙神',
          mvpKills: 26,
          mvpDeaths: 9,
          mvpHeadshots: 14,
          durationMs: 148000,
          playerCount: 1,
          botCount: 9,
          players: [
            {
              id: 'p_ship',
              name: '运输船狙神',
              team: 'blue',
              isBot: false,
              kills: 26,
              deaths: 9,
              assists: 2,
              headshots: 14,
              damage: 2780,
              score: 520,
            },
          ],
        }),
      });
      expect(shipMatchRes.status).toBe(201);
      const shipSaved = (await shipMatchRes.json()) as {
        match: { id: string; mode: string; mapId: string };
      };
      expect(shipSaved.match.mode).toBe('deathmatch');
      expect(shipSaved.match.mapId).toBe('ship');

      const matchesGetRes = await SELF.fetch(`${ORIGIN}/api/arena/matches?limit=10`);
      expect(matchesGetRes.status).toBe(200);
      const matchesGet = (await matchesGetRes.json()) as ArenaMatchesResponse;
      const foundRetake = matchesGet.matches.find((m) => m.id === retakeSaved.match.id);
      const foundArmsRace = matchesGet.matches.find((m) => m.id === armsRaceSaved.match.id);
      const foundShip = matchesGet.matches.find((m) => m.id === shipSaved.match.id);
      expect(foundRetake?.mode).toBe('retake');
      expect(foundRetake?.mapId).toBe('mars');
      expect(foundRetake?.players).toHaveLength(2);
      expect(foundArmsRace?.mode).toBe('armsrace');
      expect(foundArmsRace?.mapId).toBe('dust');
      expect(foundShip?.mode).toBe('deathmatch');
      expect(foundShip?.mapId).toBe('ship');

      // 6. Admin snapshot & SQL backup work cleanly with the new map_id column
      const auth = await setupAdmin();
      const adminSnapRes = await SELF.fetch(`${ORIGIN}/api/admin/arena/snapshot`, {
        headers: adminHeaders(auth, false),
      });
      expect(adminSnapRes.status).toBe(200);
      const adminSnap = (await adminSnapRes.json()) as ArenaAdminSnapshotResponse;
      expect(adminSnap.lobbies.find((l) => l.code === createdMars.code)?.mapId).toBe('mars');
      expect(adminSnap.matches.find((m) => m.id === retakeSaved.match.id)?.mapId).toBe('mars');

      const backupRes = await SELF.fetch(`${ORIGIN}/api/admin/backup`, {
        headers: adminHeaders(auth, false),
      });
      expect(backupRes.status).toBe(200);
      const backupFiles = unzipSync(new Uint8Array(await backupRes.arrayBuffer()));
      const backupSql = new TextDecoder().decode(backupFiles['library.sql']);
      expect(backupSql).toContain('INSERT INTO arena_matches');
    } finally {
      host.close();
      guest.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  it('exposes /api/arena/ice STUN config, validates room region hints, supports __ping__ keepalive, and relays WebRTC signaling with zero D1 ticks', async () => {
    // 1. /api/arena/ice returns low-latency STUN servers without requiring TURN secrets
    const iceRes = await SELF.fetch(`${ORIGIN}/api/arena/ice`);
    expect(iceRes.status).toBe(200);
    const iceBody = (await iceRes.json()) as {
      iceServers: Array<{ urls: string | string[] }>;
      turnEnabled: boolean;
      ttlSeconds: number;
    };
    expect(iceBody.turnEnabled).toBe(false);
    expect(iceBody.ttlSeconds).toBeGreaterThanOrEqual(600);
    expect(iceBody.iceServers.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(iceBody.iceServers)).toContain('stun.cloudflare.com');

    const apacHostUser = await registerArenaUser('ss_apach', '亚太房主');
    const apacGuestUser = await registerArenaUser('ss_apacg', '亚太队员');

    // 2. Reject invalid region hint and accept valid APAC sub-region hint
    const badRegionRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(apacHostUser),
      body: JSON.stringify({ name: '非法区服房', region: 'mars-orbit' }),
    });
    expect(badRegionRes.status).toBe(400);

    const apacRoomRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(apacHostUser),
      body: JSON.stringify({
        name: '亚太直连测试房',
        hostName: '亚太房主',
        mode: 'elimination',
        mapId: 'mars',
        region: 'apac-ne',
        isPublic: true,
      }),
    });
    expect(apacRoomRes.status).toBe(201);
    const created = (await apacRoomRes.json()) as ArenaCreateRoomResponse;

    const wsHostRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: apacHostUser.cookies },
    });
    const wsGuestRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: apacGuestUser.cookies },
    });
    expect(wsHostRes.status).toBe(101);
    expect(wsGuestRes.status).toBe(101);
    const host = new RawWsRecorder(wsHostRes.webSocket!);
    const guest = new RawWsRecorder(wsGuestRes.webSocket!);

    try {
      host.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '亚太房主' }));
      const hostWelcome = JSON.parse(
        (await host.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number };
      guest.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '亚太队员' }));
      const guestWelcome = JSON.parse(
        (await guest.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number };

      // 3. __ping__ keepalive responds with __pong__
      guest.sendRaw('__ping__');
      await guest.waitForFrame((f) => f === '__pong__');

      // 4. WebRTC Offer / Answer / ICE signaling passes through DO cleanly with zero D1 writes
      const lobbyBefore = await env.DB.prepare(
        'SELECT updated_at FROM arena_lobbies WHERE code = ?',
      )
        .bind(created.code)
        .first<{ updated_at: string }>();

      host.sendRaw(
        `${guestWelcome.id}|` + JSON.stringify({ t: 'rtc', k: 'off', sdp: 'v=0\r\nm=application' }),
      );
      const offerFrame = await guest.waitForFrame((f) => f.includes('"t":"rtc"') && f.includes('"k":"off"'));
      expect(offerFrame).toBe(
        `${hostWelcome.id}|{"t":"rtc","k":"off","sdp":"v=0\\r\\nm=application"}`,
      );

      guest.sendRaw(JSON.stringify({ t: 'rtc', k: 'ans', sdp: 'v=0\r\na=setup:active' }));
      const answerFrame = await host.waitForFrame((f) => f.includes('"t":"rtc"') && f.includes('"k":"ans"'));
      expect(answerFrame).toBe(
        `${guestWelcome.id}|{"t":"rtc","k":"ans","sdp":"v=0\\r\\na=setup:active"}`,
      );

      const lobbyAfter = await env.DB.prepare(
        'SELECT updated_at FROM arena_lobbies WHERE code = ?',
      )
        .bind(created.code)
        .first<{ updated_at: string }>();
      expect(lobbyAfter?.updated_at).toBe(lobbyBefore?.updated_at);
    } finally {
      host.close();
      guest.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  it('supports Sandstorm v4.0 wingman/ffa modes, /api/arena/ice turnToken verification, D1 lobby debounce, and /api/arena/rooms cache & security polling exemption', async () => {
    const wingmanHost = await registerArenaUser('ss_whost', '搭档房主');
    const wingmanGuest = await registerArenaUser('ss_wguest', '搭档队友');
    const wingmanSpec = await registerArenaUser('ss_wspec', '观战裁判');

    // 1. Create wingman (frost) & ffa (ship) rooms
    const wingmanRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(wingmanHost),
      body: JSON.stringify({
        name: '雪原搭档2v2',
        hostName: '搭档房主',
        mode: 'wingman',
        mapId: 'frost',
        isPublic: true,
        maxHumans: 4,
      }),
    });
    expect(wingmanRes.status).toBe(201);
    const wingman = (await wingmanRes.json()) as ArenaCreateRoomResponse;
    expect(wingman.room.mode).toBe('wingman');
    expect(wingman.room.mapId).toBe('frost');

    const ffaRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(wingmanHost),
      body: JSON.stringify({
        name: '运输船个人死斗',
        hostName: '死斗枪王',
        mode: 'ffa',
        mapId: 'ship',
        isPublic: true,
        maxHumans: 10,
      }),
    });
    expect(ffaRes.status).toBe(201);
    const ffa = (await ffaRes.json()) as ArenaCreateRoomResponse;
    expect(ffa.room.mode).toBe('ffa');
    expect(ffa.room.mapId).toBe('ship');

    // 2. GET /api/arena/rooms lists both, uses 3s cache cleanly, invalidates on new room, and writes ZERO security_events
    await env.DB.prepare('DELETE FROM security_events').run();
    const list1 = (await (await SELF.fetch(`${ORIGIN}/api/arena/rooms`)).json()) as ArenaRoomsListResponse;
    expect(list1.rooms.some((r) => r.code === wingman.code && r.mode === 'wingman')).toBe(true);
    expect(list1.rooms.some((r) => r.code === ffa.code && r.mode === 'ffa')).toBe(true);

    // Mutate DB directly within the 3s cache window -> cached response still serves previous data
    await env.DB.prepare('UPDATE arena_lobbies SET score_blue = 9 WHERE code = ?')
      .bind(ffa.code)
      .run();
    const listCached = (await (await SELF.fetch(`${ORIGIN}/api/arena/rooms`)).json()) as ArenaRoomsListResponse;
    expect(listCached.rooms.find((r) => r.code === ffa.code)?.scoreBlue).toBe(0);

    // Polling exemption in security.ts: GET /api/arena/rooms must produce 0 security_events rows
    const pollEvents = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM security_events',
    ).first<{ cnt: number }>();
    expect(Number(pollEvents?.cnt ?? 0)).toBe(0);

    // Creating another room invalidates the rooms cache immediately
    const thirdRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(wingmanHost),
      body: JSON.stringify({
        name: '缓存刷新验证房',
        hostName: '测试员',
        mode: 'wingman',
        mapId: 'harbor',
        isPublic: true,
      }),
    });
    expect(thirdRes.status).toBe(201);
    const listFresh = (await (await SELF.fetch(`${ORIGIN}/api/arena/rooms`)).json()) as ArenaRoomsListResponse;
    expect(listFresh.rooms.find((r) => r.code === ffa.code)?.scoreBlue).toBe(9);

    // 3. Archive solo wingman and ffa matches and read them back
    for (const [mode, mapId, mvp] of [
      ['wingman', 'frost', '雪原搭档王'],
      ['ffa', 'ship', '死斗孤狼'],
    ] as const) {
      const mRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(wingmanHost),
        body: JSON.stringify({
          source: 'solo',
          mode,
          mapId,
          winnerTeam: 'blue',
          scoreRed: 3,
          scoreBlue: 6,
          mvpName: mvp,
          mvpKills: 15,
          mvpDeaths: 4,
          mvpHeadshots: 7,
          durationMs: 120000,
          playerCount: 1,
          botCount: 3,
          players: [
            {
              id: `p_${mode}`,
              name: mvp,
              team: 'blue',
              isBot: false,
              kills: 15,
              deaths: 4,
              assists: 1,
              headshots: 7,
              damage: 1450,
              score: 300,
            },
          ],
        }),
      });
      expect(mRes.status).toBe(201);
    }
    const matchesBody = (await (await SELF.fetch(`${ORIGIN}/api/arena/matches?limit=10`)).json()) as ArenaMatchesResponse;
    expect(matchesBody.matches.some((m) => m.mode === 'wingman' && m.mapId === 'frost')).toBe(true);
    expect(matchesBody.matches.some((m) => m.mode === 'ffa' && m.mapId === 'ship')).toBe(true);

    // 4. Verify per-room turnToken issuance (host+guest yes, spec NO), DO /verify-turn, and D1 debounce
    const wsHostRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${wingman.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: wingmanHost.cookies },
    });
    const wsGuestRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${wingman.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: wingmanGuest.cookies },
    });
    const wsSpecRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${wingman.code}&role=spec`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: wingmanSpec.cookies },
    });
    expect(wsHostRes.status).toBe(101);
    expect(wsGuestRes.status).toBe(101);
    expect(wsSpecRes.status).toBe(101);

    const host = new RawWsRecorder(wsHostRes.webSocket!);
    const guest = new RawWsRecorder(wsGuestRes.webSocket!);
    const spec = new RawWsRecorder(wsSpecRes.webSocket!);

    try {
      host.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '搭档房主' }));
      const hostWelcome = JSON.parse(
        (await host.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number; turnToken?: string; archiveToken?: string };
      expect(typeof hostWelcome.turnToken).toBe('string');
      expect(hostWelcome.turnToken!.length).toBeGreaterThanOrEqual(16);

      guest.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '搭档队友' }));
      const guestWelcome = JSON.parse(
        (await guest.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number; turnToken?: string; archiveToken?: string };
      expect(guestWelcome.turnToken).toBe(hostWelcome.turnToken);
      expect(guestWelcome.archiveToken).toBeUndefined();

      spec.sendRaw(JSON.stringify({ t: 'hello', role: 'spec', name: '观战裁判' }));
      const specWelcome = JSON.parse(
        (await spec.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number; turnToken?: string; archiveToken?: string; reconnectToken?: string };
      expect(specWelcome.turnToken).toBeUndefined();
      expect(specWelcome.archiveToken).toBeUndefined();
      expect(specWelcome.reconnectToken).toBeUndefined();

      // DO /verify-turn accepts valid room turnToken and rejects missing/wrong tokens
      const roomStub = (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${wingman.code}`);
      const okTurnRes = await roomStub.fetch('https://arena.internal/verify-turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: hostWelcome.turnToken }),
      });
      expect(okTurnRes.status).toBe(200);
      expect(await okTurnRes.json()).toEqual({ ok: true });

      const badTurnRes = await roomStub.fetch('https://arena.internal/verify-turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: '00000000000000000000000000000000' }),
      });
      expect(badTurnRes.status).toBe(403);

      const emptyTurnRes = await roomStub.fetch('https://arena.internal/verify-turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(emptyTurnRes.status).toBe(403);

      // /api/arena/ice falls back cleanly to STUN-only when TURN credentials are not configured or token invalid
      const iceWithToken = (await (
        await SELF.fetch(
          `${ORIGIN}/api/arena/ice?room=${wingman.code}&token=${encodeURIComponent(hostWelcome.turnToken!)}`,
        )
      ).json()) as { turnEnabled: boolean; iceServers: unknown[] };
      expect(iceWithToken.turnEnabled).toBe(false);
      expect(iceWithToken.iceServers.length).toBeGreaterThanOrEqual(1);

      // Wire mode mapping for ffa + wingman, plus D1 score debounce (2s cooldown)
      host.sendRaw(
        '*|' + JSON.stringify({ t: 'lobby', ing: false, opts: { mode: 'ffa', map: 'harbor' } }),
      );
      await guest.waitForFrame((f) => f.includes('"mode":"ffa"') && f.includes('"map":"harbor"'));
      await new Promise((r) => setTimeout(r, 80));

      const afterFfaLobby = await env.DB.prepare(
        'SELECT mode, map_id, phase FROM arena_lobbies WHERE code = ?',
      )
        .bind(wingman.code)
        .first<{ mode: string; map_id: string; phase: string }>();
      expect(afterFfaLobby).toEqual({ mode: 'ffa', map_id: 'harbor', phase: 'lobby' });

      // Phase transition (`start`) syncs immediately and resets score cooldown
      host.sendRaw('*|' + JSON.stringify({ t: 'start', opts: { mode: 'wingman', map: 'frost' } }));
      await guest.waitForFrame((f) => f.includes('"t":"start"') && f.includes('"mode":"wingman"'));
      await new Promise((r) => setTimeout(r, 80));

      // First score update writes immediately to D1; rapid subsequent score changes within 2s are debounced
      host.sendRaw('*|' + JSON.stringify({ t: 'score', sc: [1, 0] }));
      await guest.waitForFrame((f) => f.includes('"sc":[1,0]'));
      await new Promise((r) => setTimeout(r, 80));

      host.sendRaw('*|' + JSON.stringify({ t: 'score', sc: [2, 1] }));
      host.sendRaw('*|' + JSON.stringify({ t: 'score', sc: [3, 1] }));
      host.sendRaw('*|' + JSON.stringify({ t: 'score', sc: [4, 2] }));
      await guest.waitForFrame((f) => f.includes('"sc":[4,2]'));
      await new Promise((r) => setTimeout(r, 80));

      // DO SQLite /status reflects latest authoritative score immediately, while D1 stays debounced at 1:0
      const doStatus = (await (
        await roomStub.fetch('https://arena.internal/status')
      ).json()) as { room: { scoreBlue: number; scoreRed: number; mode: string; mapId: string } };
      expect(doStatus.room.mode).toBe('wingman');
      expect(doStatus.room.mapId).toBe('frost');
      expect(doStatus.room.scoreBlue).toBe(4);
      expect(doStatus.room.scoreRed).toBe(2);

      const d1Debounced = await env.DB.prepare(
        'SELECT score_blue, score_red FROM arena_lobbies WHERE code = ?',
      )
        .bind(wingman.code)
        .first<{ score_blue: number; score_red: number }>();
      expect(d1Debounced).toEqual({ score_blue: 1, score_red: 0 });

      // Phase transition (`end`) bypasses score debounce and syncs D1 immediately
      host.sendRaw('*|' + JSON.stringify({ t: 'end' }));
      await guest.waitForFrame((f) => f.includes('"t":"end"'));
      await new Promise((r) => setTimeout(r, 80));

      const d1AfterEnd = await env.DB.prepare(
        'SELECT phase, score_blue, score_red FROM arena_lobbies WHERE code = ?',
      )
        .bind(wingman.code)
        .first<{ phase: string; score_blue: number; score_red: number }>();
      expect(d1AfterEnd).toEqual({ phase: 'lobby', score_blue: 0, score_red: 0 });
    } finally {
      host.close();
      guest.close();
      spec.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  it('S05: blocks non-creator host hijacking (1008 not_room_host), drops 200KB pending binary frames, deduplicates spectators, preserves empty-room idle alarm, cleans reconnect rate-limit key, bounds room JSON, and blocks banned users', async () => {
    const creator = await registerArenaUser('s05_creator', '房主正主');
    const hijacker = await registerArenaUser('s05_hijack', '抢房黑客');
    const specUser = await registerArenaUser('s05_spec', '专职观战');
    const guestUser = await registerArenaUser('s05_guest', '重连队友');

    // 1. POST /api/arena/rooms enforces readBoundedJson (rejects oversized body with 413)
    const hugeRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(creator),
      body: JSON.stringify({ name: 'x'.repeat(10_000) }),
    });
    expect(hugeRes.status).toBe(413);

    // 2. Create room as creator
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(creator),
      body: JSON.stringify({
        name: 'S05防劫持房',
        mode: 'elimination',
        mapId: 'dust',
        isPublic: true,
        maxHumans: 4,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    const roomStub = (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${created.code}`);

    const initialAlarm = await runInDurableObject(roomStub, async (_instance, state) => {
      return state.storage.getAlarm();
    });
    expect(initialAlarm).not.toBeNull();

    // 3. Spectator joins EMPTY room (0 active humans) -> must NOT extend idle alarm to 30m expiresAt
    const wsSpec1Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}&role=spec`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: specUser.cookies },
    });
    expect(wsSpec1Res.status).toBe(101);
    const spec1 = new RawWsRecorder(wsSpec1Res.webSocket!);

    let spec2: RawWsRecorder | null = null;
    let hijackWs: RawWsRecorder | null = null;
    let creatorWs: RawWsRecorder | null = null;
    let guestWs1: RawWsRecorder | null = null;
    let guestWs2: RawWsRecorder | null = null;
    try {
      spec1.sendRaw(JSON.stringify({ t: 'hello', role: 'spec', name: '专职观战' }));
      await spec1.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'));

      const alarmAfterEmptySpec = await runInDurableObject(roomStub, async (_instance, state) => {
        return state.storage.getAlarm();
      });
      expect(alarmAfterEmptySpec).toBe(initialAlarm);

      // 4. Same user attempting a second spectator connection is rejected with duplicate_user (1008)
      const wsSpec2Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}&role=spec`, {
        headers: { upgrade: 'websocket', origin: ORIGIN, cookie: specUser.cookies },
      });
      expect(wsSpec2Res.status).toBe(101);
      spec2 = new RawWsRecorder(wsSpec2Res.webSocket!);
      spec2.sendRaw(JSON.stringify({ t: 'hello', role: 'spec', name: '专职观战2' }));
      const specDupErr = await spec2.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"code":"duplicate_user"'),
      );
      expect(specDupErr).toContain('duplicate_user');
      await spec2.waitForClose();
      expect(spec2.closeCode).toBe(1008);

      // 5. Non-creator sends 200KB binary frame while pending (dropped safely), then attempts role:'host' BEFORE creator connects -> rejected 1008 not_room_host
      const wsHijackRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
        headers: { upgrade: 'websocket', origin: ORIGIN, cookie: hijacker.cookies },
      });
      expect(wsHijackRes.status).toBe(101);
      hijackWs = new RawWsRecorder(wsHijackRes.webSocket!);
      hijackWs.sendBinary(new Uint8Array(200 * 1024));
      hijackWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '抢房黑客' }));
      const hijackErr = await hijackWs.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"code":"not_room_host"'),
      );
      expect(hijackErr).toContain('not_room_host');
      await hijackWs.waitForClose();
      expect(hijackWs.closeCode).toBe(1008);

      // 6. Legitimate creator connects as host and succeeds!
      const wsCreatorRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
        headers: { upgrade: 'websocket', origin: ORIGIN, cookie: creator.cookies },
      });
      expect(wsCreatorRes.status).toBe(101);
      creatorWs = new RawWsRecorder(wsCreatorRes.webSocket!);
      creatorWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '房主正主' }));
      const creatorWelcomeRaw = await creatorWs.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"t":"welcome"'),
      );
      expect(JSON.parse(creatorWelcomeRaw.slice(2)).role).toBe('host');

      // 7. Guest joins, disconnects, and reconnects with reconnectToken -> restores pid and cleans orphaned temporary rate-limit key
      const wsGuest1Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
        headers: { upgrade: 'websocket', origin: ORIGIN, cookie: guestUser.cookies },
      });
      expect(wsGuest1Res.status).toBe(101);
      guestWs1 = new RawWsRecorder(wsGuest1Res.webSocket!);
      guestWs1.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '重连队友' }));
      const g1Welcome = JSON.parse(
        (await guestWs1.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number; reconnectToken: string };
      expect(typeof g1Welcome.reconnectToken).toBe('string');

      guestWs1.close();
      await creatorWs.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"leave"'));

      const wsGuest2Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
        headers: { upgrade: 'websocket', origin: ORIGIN, cookie: guestUser.cookies },
      });
      expect(wsGuest2Res.status).toBe(101);
      guestWs2 = new RawWsRecorder(wsGuest2Res.webSocket!);
      guestWs2.sendRaw(
        JSON.stringify({
          t: 'hello',
          role: 'guest',
          name: '重连队友',
          reconnectToken: g1Welcome.reconnectToken,
        }),
      );
      const g2Welcome = JSON.parse(
        (await guestWs2.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number; rejoined: boolean };
      expect(g2Welcome.id).toBe(g1Welcome.id);
      expect(g2Welcome.rejoined).toBe(true);

      const rateKeys = await runInDurableObject(roomStub, async (instance) => {
        const map = (instance as unknown as { rateLimits: Map<string, unknown> }).rateLimits;
        return [...map.keys()];
      });
      // Only active host/spec/restored pid keys may exist; no orphaned temp pid from reconnect!
      expect(rateKeys.filter((k) => k.startsWith('ss:')).length).toBeLessThanOrEqual(3);

      // 8. Ban enforcement: ban guestUser in D1 -> WS upgrade rejected (401/403), and banning active host disconnects on control frame
      await env.DB.prepare("UPDATE users SET status = 'banned' WHERE id = ?")
        .bind(guestUser.user.id)
        .run();
      const bannedUpgradeRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
        headers: { upgrade: 'websocket', origin: ORIGIN, cookie: guestUser.cookies },
      });
      expect([401, 403]).toContain(bannedUpgradeRes.status);

      await env.DB.prepare("UPDATE users SET status = 'banned' WHERE id = ?")
        .bind(creator.user.id)
        .run();
      creatorWs.sendRaw('*|' + JSON.stringify({ t: 'start', opts: { mode: 'comp' } }));
      const banFrame = await creatorWs.waitForFrame(
        (f) => f.startsWith('0|') && f.includes('"code":"user_banned"'),
      );
      expect(banFrame).toContain('user_banned');
      await creatorWs.waitForClose();
      expect(creatorWs.closeCode).toBe(1008);
    } finally {
      spec1.close();
      spec2?.close();
      hijackWs?.close();
      creatorWs?.close();
      guestWs1?.close();
      guestWs2?.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  it('R04: deduplicates match archival by stable matchId and guarantees atomic, idempotent settlement on partial-failure retries and concurrent calls', async () => {
    const alice = await registerArenaUser('r04_alice', '幂等房主');
    const bob = await registerArenaUser('r04_bob', '幂等队员');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(alice),
      body: JSON.stringify({ name: 'R04幂等测试房', mode: 'elimination', mapId: 'mars' }),
    });
    expect(createRes.status).toBe(201);
    const room = (await createRes.json()) as ArenaCreateRoomResponse;

    const wsAliceRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${room.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: alice.cookies },
    });
    const wsBobRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${room.code}`, {
      headers: { upgrade: 'websocket', origin: ORIGIN, cookie: bob.cookies },
    });
    const wsAlice = new RawWsRecorder(wsAliceRes.webSocket!);
    const wsBob = new RawWsRecorder(wsBobRes.webSocket!);

    try {
      wsAlice.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '幂等房主' }));
      const aliceWelcome = JSON.parse(
        (await wsAlice.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number; archiveToken: string };
      wsBob.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '幂等队员' }));
      const bobWelcome = JSON.parse(
        (await wsBob.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"welcome"'))).slice(2),
      ) as { id: number };
      await wsAlice.waitForFrame((f) => f.includes('"t":"join"'));

      const matchPayload = {
        matchId: 'online_round_r04_001',
        roomCode: room.code,
        source: 'online' as const,
        archiveToken: aliceWelcome.archiveToken,
        mode: 'elimination' as const,
        mapId: 'mars' as const,
        winnerTeam: 'blue' as const,
        scoreRed: 2,
        scoreBlue: 6,
        mvpName: '幂等房主',
        mvpKills: 14,
        mvpDeaths: 3,
        mvpHeadshots: 6,
        durationMs: 180_000,
        playerCount: 2,
        botCount: 0,
        players: [
          {
            id: `pid_${aliceWelcome.id}`,
            name: '幂等房主',
            team: 'blue' as const,
            isBot: false,
            kills: 14,
            deaths: 3,
            assists: 2,
            headshots: 6,
            damage: 1500,
            score: 320,
            weaponKills: { ak47: 10, deagle: 4 },
          },
          {
            id: `pid_${bobWelcome.id}`,
            name: '幂等队员',
            team: 'red' as const,
            isBot: false,
            kills: 5,
            deaths: 10,
            assists: 1,
            headshots: 2,
            damage: 600,
            score: 110,
            weaponKills: { awp: 5 },
          },
        ],
      };

      // 1. First archival succeeds (201)
      const firstRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(alice),
        body: JSON.stringify(matchPayload),
      });
      expect(firstRes.status).toBe(201);
      const firstJson = (await firstRes.json()) as {
        match: { id: string };
        profile: { totalXp: number; onlineRating: number; onlineMatches: number };
      };
      const firstXp = firstJson.profile.totalXp;
      const firstRating = firstJson.profile.onlineRating;

      // 2. Immediate retry with the SAME matchId is idempotent (200, deduplicated, zero double XP/rating)
      const retryRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(alice),
        body: JSON.stringify(matchPayload),
      });
      expect(retryRes.status).toBe(200);
      const retryJson = (await retryRes.json()) as {
        match: { id: string };
        profile: { totalXp: number; onlineRating: number; onlineMatches: number };
        deduplicated?: boolean;
      };
      expect(retryJson.match.id).toBe(firstJson.match.id);
      expect(retryJson.deduplicated).toBe(true);
      expect(retryJson.profile.totalXp).toBe(firstXp);
      expect(retryJson.profile.onlineRating).toBe(firstRating);
      expect(retryJson.profile.onlineMatches).toBe(1);

      const matchCountRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM arena_matches').first<{
        cnt: number;
      }>();
      expect(Number(matchCountRow?.cnt)).toBe(1);

      // 3. Simulate partial failure: roll back Bob's settlement while keeping Alice settled, then retry!
      await env.DB.batch([
        env.DB.prepare('DELETE FROM arena_match_participants WHERE match_id = ? AND user_id = ?').bind(
          firstJson.match.id,
          bob.user.id,
        ),
        env.DB.prepare('DELETE FROM sandstorm_profiles WHERE user_id = ?').bind(bob.user.id),
      ]);

      const healRes = await SELF.fetch(`${ORIGIN}/api/arena/matches`, {
        method: 'POST',
        headers: userHeaders(alice),
        body: JSON.stringify(matchPayload),
      });
      expect(healRes.status).toBe(200);

      // Alice was NOT double-credited, Bob WAS settled once, and still only 1 match row!
      const [aliceProfRow, bobProfRow, totalMatchesAfterHeal] = await env.DB.batch([
        env.DB.prepare('SELECT total_xp, online_matches, online_rating FROM sandstorm_profiles WHERE user_id = ?').bind(
          alice.user.id,
        ),
        env.DB.prepare('SELECT total_xp, online_matches, online_kills FROM sandstorm_profiles WHERE user_id = ?').bind(
          bob.user.id,
        ),
        env.DB.prepare('SELECT COUNT(*) AS cnt FROM arena_matches'),
      ]);
      const aliceProf = (aliceProfRow.results[0] as { total_xp: number; online_matches: number; online_rating: number });
      const bobProf = (bobProfRow.results[0] as { total_xp: number; online_matches: number; online_kills: number });
      expect(Number(aliceProf.total_xp)).toBe(firstXp);
      expect(Number(aliceProf.online_matches)).toBe(1);
      expect(Number(aliceProf.online_rating)).toBe(firstRating);
      expect(Number(bobProf.online_matches)).toBe(1);
      expect(Number(bobProf.online_kills)).toBe(5);
      expect(Number((totalMatchesAfterHeal.results[0] as { cnt: number }).cnt)).toBe(1);

      // 4. Direct concurrent settlement race with identical match id -> settled strictly once
      const soloRecord = {
        id: 'am_concurrent_race_01',
        roomCode: 'SOLO01',
        source: 'solo' as const,
        mode: 'deathmatch' as const,
        mapId: 'dust' as const,
        winnerTeam: 'blue' as const,
        scoreRed: 10,
        scoreBlue: 20,
        mvpName: '幂等队员',
        mvpKills: 10,
        mvpDeaths: 2,
        mvpHeadshots: 4,
        durationMs: 60_000,
        playerCount: 1,
        botCount: 2,
        players: [
          {
            id: 'h1',
            name: '幂等队员',
            team: 'blue' as const,
            isBot: false,
            kills: 10,
            deaths: 2,
            assists: 1,
            headshots: 4,
            damage: 1000,
            score: 200,
            userId: bob.user.id,
            verified: true,
          },
        ],
        createdAt: new Date().toISOString(),
      };
      const [c1, c2] = await Promise.all([
        recordSandstormMatchResults(env.DB, soloRecord, bob.user.id),
        recordSandstormMatchResults(env.DB, soloRecord, bob.user.id),
      ]);
      expect(c1.settledParticipants + c2.settledParticipants).toBe(1);
      const bobAfterRace = await env.DB.prepare(
        'SELECT total_matches, total_kills FROM sandstorm_profiles WHERE user_id = ?',
      )
        .bind(bob.user.id)
        .first<{ total_matches: number; total_kills: number }>();
      expect(Number(bobAfterRace?.total_matches)).toBe(2);
      expect(Number(bobAfterRace?.total_kills)).toBe(15);
    } finally {
      wsAlice.close();
      wsBob.close();
      await new Promise((r) => setTimeout(r, 80));
    }
  });
});
