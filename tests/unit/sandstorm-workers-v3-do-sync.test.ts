import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  SANDSTORM_KITS,
  SANDSTORM_KITS_V9,
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_MAX,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_MAX_ACTIVE_NADES,
  SANDSTORM_SUPPORTED_KIT_VERSIONS,
  compareExtendedKitsAgainstV8,
} from '../../src/shared/sandstorm-catalog';
import type { AccountSessionUser, ArenaCreateRoomResponse } from '../../src/shared/types';

const ORIGIN = 'http://127.0.0.1:5173';
const DO_MAX_TEXT_BYTES = 65_536;
const SAFE_CHUNK_BUDGET_BYTES = 49_152;
const encoder = new TextEncoder();

interface ReplayChunkFrame {
  t: 'replay_sync_chunk';
  syncId: string;
  mode: string;
  seq: number;
  total: number;
  chunk: string;
  checksum: string;
  totalBytes: number;
  mg?: number;
}

interface ChunkReassembleResult {
  complete: boolean;
  duplicate: boolean;
  ignored: boolean;
  invalid: boolean;
  syncId: string;
  received: number;
  total: number;
  payload: ReplayHistoryPayload | null;
  mode: string;
  error: string | null;
}

interface ReplayRoundPayload {
  key: string;
  matchGen: number;
  half: number;
  round: number;
  mapId: string;
  duration: number;
  samples: Array<{
    t: number;
    actors: Array<{ id: string; name: string; team: string; x: number; y: number; z: number }>;
    bomb: Record<string, unknown> | null;
  }>;
  events: Array<{
    type: string;
    t: number;
    actorName?: string;
    targetName?: string;
    site?: string;
    winner?: string;
    reason?: string;
  }>;
  outcome: {
    winner: string;
    reason: string;
    mvpId: string;
    mvpName: string;
    scoreCT: number;
    scoreT: number;
    duration: number;
  } | null;
}

interface ReplayHistoryPayload {
  matchId: string;
  matchGen: number;
  mapId: string;
  modeId: string;
  matchOver: boolean;
  rounds: ReplayRoundPayload[];
}

interface RoundReplayApi {
  beginMatch(opts: Record<string, unknown>): void;
  beginRound(opts: Record<string, unknown>): void;
  recordSample(game: Record<string, unknown>, opts?: { force?: boolean; t?: number }): boolean;
  recordEvent(ev: Record<string, unknown>): void;
  endRound(outcome: Record<string, unknown>): void;
  exportHistorySyncForViewer(viewerOpts?: Record<string, unknown>): ReplayHistoryPayload;
  importHistorySync(payload: ReplayHistoryPayload): boolean;
  listRounds(): Array<{ key: string; round: number; sampleCount: number; eventCount: number }>;
  utf8ByteLength(str: string): number;
  buildChunkedSyncFrames(
    syncPayload: ReplayHistoryPayload,
    opts?: {
      mode?: string;
      mg?: number;
      syncId?: string;
      wrapperPrefix?: string;
      maxUtf8Bytes?: number;
    },
  ): ReplayChunkFrame[];
  createChunkReassembler(opts?: {
    ttlMs?: number;
    maxPending?: number;
    maxTotalChunks?: number;
    maxCompletedHistory?: number;
    now?: () => number;
  }): {
    push(frame: ReplayChunkFrame, nowMs?: number): ChunkReassembleResult;
    reset(): void;
    prune(nowMs?: number): number;
  };
}

let RoundReplay: RoundReplayApi;

beforeAll(async () => {
  // Bind pure-JS replay-timeline.js into workerd runtime without Node fs/vm
  await import('../../public/sandstorm/js/replay-timeline.js' as string);
  const loaded = (globalThis as unknown as { RoundReplay?: RoundReplayApi }).RoundReplay;
  if (!loaded || typeof loaded.buildChunkedSyncFrames !== 'function') {
    throw new Error('Failed to load RoundReplay from public/sandstorm/js/replay-timeline.js');
  }
  RoundReplay = loaded;
});

function utf8Len(text: string): number {
  return encoder.encode(text).byteLength;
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
      password: 'sandstorm-v3b-workers-2026',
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

  async waitForFrameCount(
    predicate: (frame: string) => boolean,
    count: number,
    timeoutMs = 5000,
  ): Promise<string[]> {
    const existing = this.frames.filter(predicate);
    if (existing.length >= count) return existing.slice(0, count);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const cur = this.frames.filter(predicate).length;
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${count} frames (got ${cur})`));
      }, timeoutMs);
      const check = () => {
        const matches = this.frames.filter(predicate);
        if (matches.length >= count) {
          clearTimeout(timer);
          resolve(matches.slice(0, count));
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

function parseFramedPayload(frame: string): { from: number; msg: Record<string, unknown> } {
  const sep = frame.indexOf('|');
  if (sep < 0) return { from: -1, msg: JSON.parse(frame) as Record<string, unknown> };
  return {
    from: Number(frame.slice(0, sep)),
    msg: JSON.parse(frame.slice(sep + 1)) as Record<string, unknown>,
  };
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
  return { client, welcome: parseFramedPayload(welcomeRaw).msg };
}

/**
 * Builds a realistic 5v5, 96-sample/round multi-round replay history using the
 * real RoundReplay recorder, including multi-byte UTF-8 Chinese names, shots,
 * kills, C4 plant/defuse, and round outcomes.
 */
function buildRealistic5v5ReplayHistory(opts: {
  matchGen: number;
  roundCount: number;
  matchOver: boolean;
  viewerId?: string;
}): ReplayHistoryPayload {
  const actors = [
    { id: '1', name: '天穹狙神_队长', team: 'CT', isBot: false },
    { id: '2', name: '沙暴突击手_阿龙', team: 'CT', isBot: false },
    { id: '3', name: '极地支援_寒霜', team: 'CT', isBot: true },
    { id: '4', name: '霓虹指挥官_白夜', team: 'CT', isBot: true },
    { id: '5', name: '轨道哨兵_星尘', team: 'CT', isBot: true },
    { id: '6', name: '暗影爆破手_林风', team: 'T', isBot: false },
    { id: '7', name: '赤焰突破手_赤羽', team: 'T', isBot: false },
    { id: '8', name: '深渊潜行者_幽影', team: 'T', isBot: true },
    { id: '9', name: '风暴自由人_雷霆', team: 'T', isBot: true },
    { id: '10', name: '荒漠神枪手_孤狼', team: 'T', isBot: true },
  ];

  RoundReplay.beginMatch({
    matchId: `match_v3b_${opts.matchGen}`,
    matchGen: opts.matchGen,
    mapId: 'dust',
    modeId: 'comp',
  });

  let scoreCT = 0;
  let scoreT = 0;

  for (let rd = 1; rd <= opts.roundCount; rd += 1) {
    const startTime = (rd - 1) * 30;
    RoundReplay.beginRound({
      matchGen: opts.matchGen,
      half: 1,
      round: rd,
      mapId: 'dust',
      startTime,
      actors,
    });

    // Record 96 samples at 0.2s spacing (19.0s round duration)
    for (let s = 0; s < 96; s += 1) {
      const t = startTime + s * 0.2;
      const planted = s >= 45;
      const defused = rd % 2 === 1 && s >= 85;
      const mockActors = actors.map((a, idx) => ({
        id: a.id,
        name: a.name,
        team: a.team,
        pos: {
          x: (a.team === 'CT' ? -18 : 18) + Math.sin(s * 0.12 + idx) * 6.5,
          y: 0.2,
          z: (idx - 5) * 3.1 + Math.cos(s * 0.09 + rd) * 4.2,
        },
        yaw: Number((((s * 0.15 + idx) % 6.28) - 3.14).toFixed(3)) || 0,
        alive: s < 75 || idx % 2 === 0,
        hp: Math.max(0, 100 - Math.floor(s * 0.8) - idx * 3),
        weaponId: idx % 3 === 0 ? 'awp' : idx % 2 === 0 ? 'ak47' : 'm4a4',
        spottedBy: { CT: true, T: true },
      }));

      RoundReplay.recordSample(
        {
          time: t,
          actors: mockActors,
          mode: {
            bomb: {
              pos: { x: 11.4, y: 0.4, z: -7.8 },
              planted,
              dropped: false,
              exploded: !defused && s >= 94,
              defused,
              carrier: planted ? null : mockActors[5],
              timer: planted ? Math.max(0, 40 - (s - 45) * 0.2) : 0,
            },
          },
        },
        { force: true },
      );
    }

    // Realistic combat & objective events
    for (let k = 0; k < 4; k += 1) {
      RoundReplay.recordEvent({
        eventId: `r${rd}_shot_${k}`,
        type: 'shot',
        t: startTime + 3.2 + k * 2.1,
        actorId: actors[k]!.id,
        actorName: actors[k]!.name,
        team: actors[k]!.team,
        x: -10 + k * 2,
        y: 1.6,
        z: 4 - k,
        toX: 8 + k,
        toY: 1.5,
        toZ: -5 + k,
        weaponId: k === 0 ? 'awp' : 'm4a4',
        visibleToTeams: ['CT', 'T'],
      });
    }
    RoundReplay.recordEvent({
      eventId: `r${rd}_kill_1`,
      type: 'kill',
      t: startTime + 6.4,
      actorId: actors[0]!.id,
      actorName: actors[0]!.name,
      team: 'CT',
      targetId: actors[6]!.id,
      targetName: actors[6]!.name,
      targetTeam: 'T',
      x: -8.5,
      y: 1.6,
      z: 2.2,
      toX: 9.2,
      toY: 1.5,
      toZ: -4.1,
      weaponId: 'awp',
      weaponName: 'AWP',
      visibleToTeams: ['CT', 'T'],
    });
    RoundReplay.recordEvent({
      eventId: `r${rd}_plant`,
      type: 'c4_plant',
      t: startTime + 9.0,
      actorId: actors[5]!.id,
      actorName: actors[5]!.name,
      team: 'T',
      site: rd % 2 === 1 ? 'A' : 'B',
      x: 11.4,
      y: 0.4,
      z: -7.8,
      visibleToTeams: ['CT', 'T'],
    });
    if (rd % 2 === 1) {
      scoreCT += 1;
      RoundReplay.recordEvent({
        eventId: `r${rd}_defuse`,
        type: 'c4_defuse',
        t: startTime + 17.0,
        actorId: actors[1]!.id,
        actorName: actors[1]!.name,
        team: 'CT',
        site: 'A',
        x: 11.4,
        y: 0.4,
        z: -7.8,
        visibleToTeams: ['CT', 'T'],
      });
      RoundReplay.endRound({
        winner: 'CT',
        reason: 'defuse',
        mvpId: actors[1]!.id,
        mvpName: actors[1]!.name,
        scoreCT,
        scoreT,
        duration: 19.0,
      });
    } else {
      scoreT += 1;
      RoundReplay.recordEvent({
        eventId: `r${rd}_explode`,
        type: 'c4_explode',
        t: startTime + 18.8,
        team: 'T',
        site: 'B',
        x: 11.4,
        y: 0.4,
        z: -7.8,
        visibleToTeams: ['CT', 'T'],
      });
      RoundReplay.endRound({
        winner: 'T',
        reason: 'bomb_explode',
        mvpId: actors[5]!.id,
        mvpName: actors[5]!.name,
        scoreCT,
        scoreT,
        duration: 19.0,
      });
    }
  }

  return RoundReplay.exportHistorySyncForViewer({
    matchOver: opts.matchOver,
    viewerId: opts.viewerId ?? '2',
    viewerTeam: 'CT',
    maxSamples: 96,
  });
}

describe('V3 Wave 1b Real Local ArenaRoomDO Integration — #12 Chunked Replay Sync & #03 Real Protocol Wire Contract', () => {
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

  // ==========================================================================
  // FINDING #12 — Real DO 65,536-byte Relay Boundary & Chunked Replay Sync
  // ==========================================================================
  it('Finding #12 (Negative Control + Positive Proof): ArenaRoomDO drops unchunked >70KiB reconnect & >140KiB match_over replay_sync frames, while chunked replay_sync_chunk frames stay <49,152B and reassemble losslessly for Guest and Spectator', async () => {
    const host = await registerUser('v3b_f12_host', 'V3B_F12_Host');
    const guest = await registerUser('v3b_f12_guest', 'V3B_F12_Guest');
    const spec = await registerUser('v3b_f12_spec', 'V3B_F12_Spec');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V3B Replay Chunk DO Room',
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
    const specConn = await openRoomHandshake(created.code, spec, 'spec');
    openSockets.push(specConn.client);

    const guestPid = Number(guestConn.welcome.id);
    expect(guestPid).toBeGreaterThan(1);

    // Build realistic 5v5, 96-sample multi-round payloads with UTF-8 Chinese names
    // 1) reconnect payload (> 70 KiB)
    const reconnectPayload = buildRealistic5v5ReplayHistory({
      matchGen: 101,
      roundCount: 2,
      matchOver: false,
      viewerId: '2',
    });
    const unchunkedReconnectWire = `${guestPid}|${JSON.stringify({
      t: 'replay_sync',
      mode: 'reconnect',
      mg: 101,
      payload: reconnectPayload,
    })}`;
    const reconnectBytes = utf8Len(unchunkedReconnectWire);
    expect(reconnectBytes).toBeGreaterThan(70 * 1024);
    expect(reconnectBytes).toBeGreaterThan(DO_MAX_TEXT_BYTES);

    // 2) match_over payload (> 140 KiB)
    const matchOverPayload = buildRealistic5v5ReplayHistory({
      matchGen: 101,
      roundCount: 4,
      matchOver: true,
    });
    const unchunkedMatchOverWire = `${guestPid}|${JSON.stringify({
      t: 'replay_sync',
      mode: 'match_over',
      mg: 101,
      payload: matchOverPayload,
    })}`;
    const matchOverBytes = utf8Len(unchunkedMatchOverWire);
    expect(matchOverBytes).toBeGreaterThan(140 * 1024);
    expect(matchOverBytes).toBeGreaterThan(DO_MAX_TEXT_BYTES * 2);

    // --- NEGATIVE CONTROL (fail-before proof): real DO drops unchunked > 65,536B frames ---
    hostConn.client.sendRaw(unchunkedReconnectWire);
    hostConn.client.sendRaw(unchunkedMatchOverWire);
    hostConn.client.sendRaw(`${guestPid}|${JSON.stringify({ t: 'sentinel', tag: 'after_oversized_drop' })}`);

    await guestConn.client.waitForFrame((f) => f.includes('"tag":"after_oversized_drop"'));
    const droppedSyncFrames = guestConn.client.frames.filter((f) => f.includes('"t":"replay_sync"'));
    expect(droppedSyncFrames).toHaveLength(0);

    // --- POSITIVE VERIFICATION A: chunked reconnect (>70KiB) unicast Host -> Guest via real DO ---
    const reconnectChunks = RoundReplay.buildChunkedSyncFrames(reconnectPayload, {
      mode: 'reconnect',
      mg: 101,
      syncId: 'v3b_reconnect_101',
      wrapperPrefix: `${guestPid}|`,
      maxUtf8Bytes: SAFE_CHUNK_BUDGET_BYTES,
    });
    expect(reconnectChunks.length).toBeGreaterThanOrEqual(2);

    for (const chunkFrame of reconnectChunks) {
      const rawWire = `${guestPid}|${JSON.stringify(chunkFrame)}`;
      const wireBytes = utf8Len(rawWire);
      expect(wireBytes).toBeLessThan(DO_MAX_TEXT_BYTES);
      expect(wireBytes).toBeLessThanOrEqual(SAFE_CHUNK_BUDGET_BYTES);
      hostConn.client.sendRaw(rawWire);
    }

    const receivedReconnectRaw = await guestConn.client.waitForFrameCount(
      (f) => f.includes('"syncId":"v3b_reconnect_101"'),
      reconnectChunks.length,
    );
    expect(receivedReconnectRaw).toHaveLength(reconnectChunks.length);

    const guestReassembler = RoundReplay.createChunkReassembler();
    let reconnectRes: ChunkReassembleResult | null = null;
    for (const raw of receivedReconnectRaw) {
      const parsed = parseFramedPayload(raw);
      expect(parsed.from).toBe(1);
      reconnectRes = guestReassembler.push(parsed.msg as unknown as ReplayChunkFrame);
    }
    expect(reconnectRes?.complete).toBe(true);
    expect(reconnectRes?.invalid).toBe(false);
    expect(reconnectRes?.mode).toBe('reconnect');
    expect(reconnectRes?.payload).toEqual(reconnectPayload);
    expect(reconnectRes?.payload?.rounds).toHaveLength(2);
    expect(reconnectRes?.payload?.rounds[0]?.samples).toHaveLength(96);
    expect(reconnectRes?.payload?.rounds[1]?.samples).toHaveLength(96);
    expect(reconnectRes?.payload?.rounds[0]?.samples[0]?.actors[0]?.name).toBe('天穹狙神_队长');
    expect(reconnectRes?.payload?.rounds[0]?.events.some((e) => e.type === 'shot')).toBe(true);
    expect(reconnectRes?.payload?.rounds[0]?.events.some((e) => e.type === 'kill')).toBe(true);
    expect(reconnectRes?.payload?.rounds[0]?.events.some((e) => e.type === 'c4_plant')).toBe(true);
    expect(reconnectRes?.payload?.rounds[0]?.events.some((e) => e.type === 'c4_defuse')).toBe(true);
    expect(reconnectRes?.payload?.rounds[0]?.outcome).toMatchObject({ winner: 'CT', reason: 'defuse' });

    // --- POSITIVE VERIFICATION B: chunked match_over (>140KiB) broadcast Host -> Guest + Spectator via real DO ---
    const matchOverChunks = RoundReplay.buildChunkedSyncFrames(matchOverPayload, {
      mode: 'match_over',
      mg: 101,
      syncId: 'v3b_match_over_101',
      wrapperPrefix: '*|',
      maxUtf8Bytes: SAFE_CHUNK_BUDGET_BYTES,
    });
    expect(matchOverChunks.length).toBeGreaterThanOrEqual(4);

    for (const chunkFrame of matchOverChunks) {
      const rawWire = `*|${JSON.stringify(chunkFrame)}`;
      const wireBytes = utf8Len(rawWire);
      expect(wireBytes).toBeLessThan(DO_MAX_TEXT_BYTES);
      expect(wireBytes).toBeLessThanOrEqual(SAFE_CHUNK_BUDGET_BYTES);
      hostConn.client.sendRaw(rawWire);
    }

    const [guestMatchOverRaw, specMatchOverRaw] = await Promise.all([
      guestConn.client.waitForFrameCount((f) => f.includes('"syncId":"v3b_match_over_101"'), matchOverChunks.length),
      specConn.client.waitForFrameCount((f) => f.includes('"syncId":"v3b_match_over_101"'), matchOverChunks.length),
    ]);

    const specReassembler = RoundReplay.createChunkReassembler();
    let guestMatchRes: ChunkReassembleResult | null = null;
    let specMatchRes: ChunkReassembleResult | null = null;
    for (const raw of guestMatchOverRaw) {
      guestMatchRes = guestReassembler.push(parseFramedPayload(raw).msg as unknown as ReplayChunkFrame);
    }
    for (const raw of specMatchOverRaw) {
      specMatchRes = specReassembler.push(parseFramedPayload(raw).msg as unknown as ReplayChunkFrame);
    }

    expect(guestMatchRes?.complete).toBe(true);
    expect(guestMatchRes?.payload).toEqual(matchOverPayload);
    expect(specMatchRes?.complete).toBe(true);
    expect(specMatchRes?.payload).toEqual(matchOverPayload);
    expect(specMatchRes?.payload?.rounds).toHaveLength(4);
    for (const rd of specMatchRes!.payload!.rounds) {
      expect(rd.samples).toHaveLength(96);
    }

    // Verify full importHistorySync round-trip on the reassembled >140KiB payload
    RoundReplay.beginMatch({ matchId: 'clean_guest_state', matchGen: 101, mapId: 'dust', modeId: 'comp' });
    expect(RoundReplay.importHistorySync(guestMatchRes!.payload!)).toBe(true);
    const importedRounds = RoundReplay.listRounds();
    expect(importedRounds).toHaveLength(4);
    expect(importedRounds.every((r) => r.sampleCount === 96)).toBe(true);
  });

  it('Finding #12 (Resilience): handles out-of-order arrival, mid-stream & post-completion duplicate chunks, and reconnect dedup over real ArenaRoomDO', async () => {
    const host = await registerUser('v3b_f12r_host', 'V3B_F12R_Host');
    const guest = await registerUser('v3b_f12r_guest', 'V3B_F12R_Guest');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V3B Replay Resilience Room',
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
    const guestPid = Number(guestConn.welcome.id);
    const rcToken = String(guestConn.welcome.reconnectToken || '');

    const payload = buildRealistic5v5ReplayHistory({
      matchGen: 202,
      roundCount: 3,
      matchOver: false,
      viewerId: '2',
    });
    const chunks = RoundReplay.buildChunkedSyncFrames(payload, {
      mode: 'reconnect',
      mg: 202,
      syncId: 'v3b_ooo_202',
      wrapperPrefix: `${guestPid}|`,
      maxUtf8Bytes: 32_768,
    });
    expect(chunks.length).toBeGreaterThanOrEqual(4);

    // Send out-of-order + duplicate mid-stream chunk + trailing duplicate of seq 0
    const sendOrder: ReplayChunkFrame[] = [
      chunks[chunks.length - 1]!,
      chunks[1]!,
      chunks[1]!, // mid-stream duplicate
      ...chunks.slice(2, chunks.length - 1).reverse(),
      chunks[0]!, // completes the reassembly
      chunks[0]!, // post-completion duplicate
    ];

    for (const frame of sendOrder) {
      const rawWire = `${guestPid}|${JSON.stringify(frame)}`;
      expect(utf8Len(rawWire)).toBeLessThan(DO_MAX_TEXT_BYTES);
      hostConn.client.sendRaw(rawWire);
    }

    const received = await guestConn.client.waitForFrameCount(
      (f) => f.includes('"syncId":"v3b_ooo_202"'),
      sendOrder.length,
    );

    const reassembler = RoundReplay.createChunkReassembler();
    let completeCount = 0;
    let duplicateCount = 0;
    let completedPayload: ReplayHistoryPayload | null = null;
    for (const raw of received) {
      const res = reassembler.push(parseFramedPayload(raw).msg as unknown as ReplayChunkFrame);
      expect(res.invalid).toBe(false);
      if (res.duplicate) duplicateCount += 1;
      if (res.complete) {
        completeCount += 1;
        completedPayload = res.payload;
      }
    }
    expect(completeCount).toBe(1);
    expect(duplicateCount).toBe(2);
    expect(completedPayload).toEqual(payload);

    // Guest disconnects & reconnects -> Host resends same syncId (deduped) AND a newer reconnect syncId
    guestConn.client.close();
    await new Promise((r) => setTimeout(r, 80));
    const rejoined = await openRoomHandshake(created.code, guest, 'guest', {
      reconnectToken: rcToken,
    });
    openSockets.push(rejoined.client);
    expect(rejoined.welcome.rejoined).toBe(true);
    expect(rejoined.welcome.id).toBe(guestPid);

    // Re-send already-completed syncId -> reassembler dedups immediately
    hostConn.client.sendRaw(`${guestPid}|${JSON.stringify(chunks[0])}`);
    const dupAfterReconnectRaw = await rejoined.client.waitForFrame((f) =>
      f.includes('"syncId":"v3b_ooo_202"'),
    );
    const dupRes = reassembler.push(
      parseFramedPayload(dupAfterReconnectRaw).msg as unknown as ReplayChunkFrame,
    );
    expect(dupRes.duplicate).toBe(true);
    expect(dupRes.ignored).toBe(true);
    expect(dupRes.complete).toBe(false);
  });

  // ==========================================================================
  // FINDING #03 — Real Protocol Wire Contract Against Real Local ArenaRoomDO
  // ==========================================================================
  it('Finding #03 (v1/v2 Negotiation, 6 Classic Kits & 4 Mutator Exclusions): enforces NetConn v1/v2 handshake, preserves all 6 classic kits and compatible mutators/flags across listing & welcome', async () => {
    // Verify canonical 6 classic kits + 3 distinct V9 extended kits
    const kitCheck = compareExtendedKitsAgainstV8();
    expect(kitCheck.v8Ids).toEqual([
      'pistol01',
      'rifle01',
      'smg01',
      'shotgun01',
      'sniper01',
      'light01',
    ]);
    expect(Object.keys(SANDSTORM_KITS)).toHaveLength(6);
    expect(Object.keys(SANDSTORM_KITS_V9)).toEqual(['akimbo_smoke01', 'melee_taser01', 'nade_fest01']);
    expect(kitCheck.duplicates).toEqual([]);

    const host = await registerUser('v3b_f03_host', 'V3B_Host');
    const v2Guest = await registerUser('v3b_f03_v2g', 'V3B_V2Guest');
    const v1Guest = await registerUser('v3b_f03_v1g', 'V3B_V1Guest');
    const spec = await registerUser('v3b_f03_spec', 'V3B_Spec');

    // 1. All 4 forced-weapon mutators MUST be rejected on BOTH v1 and v2 sameLoadout rooms
    for (const mut of ['randomgun', 'pistol', 'sniper', 'scout'] as const) {
      const badV1 = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({
          name: `V1 Excl ${mut}`,
          mode: 'elimination',
          mapId: 'dust',
          sameLoadout: true,
          kitVersion: SANDSTORM_KIT_VERSION,
          mutators: [mut],
        }),
      });
      expect(badV1.status, `v1 + ${mut}`).toBe(400);

      const badV2 = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({
          name: `V2 Excl ${mut}`,
          mode: 'elimination',
          mapId: 'dust',
          sameLoadout: true,
          extendedKits: true,
          infiniteNades: true,
          kitVersion: SANDSTORM_KIT_VERSION_V9,
          mutators: [mut],
        }),
      });
      expect(badV2.status, `v2 + ${mut}`).toBe(400);
    }

    const v2ClientHello = {
      kitVersion: SANDSTORM_KIT_VERSION_MAX,
      kitVersions: [...SANDSTORM_SUPPORTED_KIT_VERSIONS],
    };

    // 2. V1 classic 6-kit room + compatible mutators ('hsonly', 'vampire')
    const createV1 = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V3B Classic 6-Kit V1 Room',
        mode: 'elimination',
        mapId: 'dust',
        isPublic: true,
        sameLoadout: true,
        kitVersion: SANDSTORM_KIT_VERSION,
        mutators: ['hsonly', 'vampire'],
      }),
    });
    expect(createV1.status).toBe(201);
    const v1Created = (await createV1.json()) as ArenaCreateRoomResponse & {
      room: { sameLoadout?: boolean; kitVersion?: number; mutators?: string[] };
    };
    createdRoomCodes.push(v1Created.code);
    expect(v1Created.room.sameLoadout).toBe(true);
    expect(v1Created.room.kitVersion).toBe(1);
    expect(v1Created.room.mutators).toEqual(expect.arrayContaining(['hsonly', 'vampire']));

    // Host (v2 negotiated), Guest (legacy v1), Spectator (v2 negotiated) all succeed on V1 room
    const v1Host = await openRoomHandshake(v1Created.code, host, 'host', v2ClientHello);
    openSockets.push(v1Host.client);
    expect(v1Host.welcome.sameLoadout).toBe(true);
    expect(v1Host.welcome.kitVersion).toBe(1);
    expect(v1Host.welcome.mutators).toEqual(expect.arrayContaining(['hsonly', 'vampire']));

    const v1Legacy = await openRoomHandshake(v1Created.code, v1Guest, 'guest', { kitVersion: 1 });
    openSockets.push(v1Legacy.client);
    expect(v1Legacy.welcome.kitVersion).toBe(1);
    expect(v1Legacy.welcome.sameLoadout).toBe(true);

    // Relay all 6 classic kit selections from Host -> Guest over real DO
    for (const kitId of Object.keys(SANDSTORM_KITS)) {
      v1Host.client.sendRaw(`*|${JSON.stringify({ t: 'kit_round', kitVersion: 1, kitId })}`);
    }
    const receivedKits = await v1Legacy.client.waitForFrameCount(
      (f) => f.includes('"t":"kit_round"'),
      6,
    );
    const receivedKitIds = receivedKits.map((f) => parseFramedPayload(f).msg.kitId);
    expect(receivedKitIds).toEqual(Object.keys(SANDSTORM_KITS));

    // 3. V2 extended + infiniteNades room + compatible mutator ('bighead')
    const createV2 = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V3B Extended V2 Room',
        mode: 'wingman',
        mapId: 'harbor',
        isPublic: true,
        sameLoadout: true,
        extendedKits: true,
        infiniteNades: true,
        maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
        mutators: ['bighead'],
      }),
    });
    expect(createV2.status).toBe(201);
    const v2Created = (await createV2.json()) as ArenaCreateRoomResponse & {
      room: {
        sameLoadout?: boolean;
        extendedKits?: boolean;
        infiniteNades?: boolean;
        maxActiveNades?: number;
        kitVersion?: number;
        mutators?: string[];
      };
    };
    createdRoomCodes.push(v2Created.code);
    expect(v2Created.room).toMatchObject({
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
      kitVersion: 2,
    });
    expect(v2Created.room.mutators).toContain('bighead');

    // Public room list preserves extended rules flags & rule tags
    const listRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      rooms: Array<{
        code: string;
        sameLoadout?: boolean;
        extendedKits?: boolean;
        infiniteNades?: boolean;
        kitVersion?: number;
        activeRuleTags?: string[];
      }>;
    };
    const listedV2 = listJson.rooms.find((r) => r.code === v2Created.code);
    expect(listedV2).toMatchObject({
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      kitVersion: 2,
    });
    expect(listedV2?.activeRuleTags).toContain('无限投掷(上限12)');

    // V2 host + V2 late-join guest + V2 spectator receive preserved flags in welcome
    const v2Host = await openRoomHandshake(v2Created.code, host, 'host', v2ClientHello);
    openSockets.push(v2Host.client);
    expect(v2Host.welcome).toMatchObject({
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
      kitVersion: 2,
    });

    const v2LateGuest = await openRoomHandshake(v2Created.code, v2Guest, 'guest', v2ClientHello);
    openSockets.push(v2LateGuest.client);
    expect(v2LateGuest.welcome).toMatchObject({
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      kitVersion: 2,
    });
    expect(v2LateGuest.welcome.mutators).toContain('bighead');

    const v2Spec = await openRoomHandshake(v2Created.code, spec, 'spec', v2ClientHello);
    openSockets.push(v2Spec.client);
    expect(v2Spec.welcome.role).toBe('spec');
    expect(v2Spec.welcome.infiniteNades).toBe(true);
    expect(v2Spec.welcome.extendedKits).toBe(true);

    // Legacy v1-only client MUST be rejected on V2 room with kit_version / 1008
    const rejectedV1 = await connectSocket(v2Created.code, v1Guest, 'guest');
    openSockets.push(rejectedV1);
    rejectedV1.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: v1Guest.user.displayName,
        kitVersion: 1,
      }),
    );
    const errFrame = parseFramedPayload(await rejectedV1.waitForFrame((f) => f.includes('"t":"error"'))).msg;
    expect(errFrame.code).toBe('kit_version');
    expect((await rejectedV1.waitForClose()).code).toBe(1008);
  });

  it('Finding #03 (Full Lifecycle): create -> join -> spectate -> disconnect -> reconnect -> host transfer preserves active peer counts, reconnect pid, host authority, and bidirectional relay integrity', async () => {
    const host = await registerUser('v3b_lc_host', 'LC_Host');
    const guest = await registerUser('v3b_lc_guest', 'LC_Guest');
    const spec = await registerUser('v3b_lc_spec', 'LC_Spec');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V3B Full Lifecycle Room',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        infiniteNades: true,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
        mutators: ['hsonly'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(created.code);
    const stub = env.ARENA_ROOM.getByName(`room:${created.code}`);

    const helloV2 = {
      kitVersion: SANDSTORM_KIT_VERSION_MAX,
      kitVersions: [...SANDSTORM_SUPPORTED_KIT_VERSIONS],
    };

    // 1. Create -> Host joins
    const hostConn = await openRoomHandshake(created.code, host, 'host', helloV2);
    openSockets.push(hostConn.client);
    expect(hostConn.welcome.id).toBe(1);
    expect(hostConn.welcome.role).toBe('host');

    // 2. Guest joins -> Host notified with 'join'
    const guestConn = await openRoomHandshake(created.code, guest, 'guest', helloV2);
    openSockets.push(guestConn.client);
    const guestPid = Number(guestConn.welcome.id);
    const rcToken = String(guestConn.welcome.reconnectToken || '');
    expect(guestPid).toBeGreaterThan(1);
    expect(rcToken.length).toBeGreaterThanOrEqual(16);
    await hostConn.client.waitForFrame((f) => f.includes('"t":"join"') && f.includes(`"id":${guestPid}`));

    // 3. Spectator joins -> active human count stays 2 (Host + Guest), spectator is read-only
    const specConn = await openRoomHandshake(created.code, spec, 'spec', helloV2);
    openSockets.push(specConn.client);
    expect(specConn.welcome.role).toBe('spec');

    const statusBeforeRes = await stub.fetch('https://arena.internal/status');
    expect(statusBeforeRes.status).toBe(200);
    const statusBefore = (await statusBeforeRes.json()) as {
      hostUserId: string;
      activeUserIds: string[];
      room: { players: number; spectators?: number };
    };
    expect(statusBefore.hostUserId).toBe(host.user.id);
    expect(statusBefore.activeUserIds).toHaveLength(2);
    expect(statusBefore.activeUserIds).toEqual(expect.arrayContaining([host.user.id, guest.user.id]));

    // Verify bidirectional relay integrity (Host -> Guest+Spec, Guest -> Host) and spectator write-block
    hostConn.client.sendRaw(`*|${JSON.stringify({ t: 'st', rd: 1, tag: 'state_before_dc' })}`);
    await Promise.all([
      guestConn.client.waitForFrame((f) => f.includes('"tag":"state_before_dc"')),
      specConn.client.waitForFrame((f) => f.includes('"tag":"state_before_dc"')),
    ]);

    guestConn.client.sendRaw(JSON.stringify({ t: 'in', seq: 42, move: [1, 0] }));
    const hostGotInput = parseFramedPayload(
      await hostConn.client.waitForFrame((f) => f.includes('"t":"in"') && f.includes('"seq":42')),
    );
    expect(hostGotInput.from).toBe(guestPid);

    // Spectator cannot send gameplay input or host governance commands
    specConn.client.sendRaw(JSON.stringify({ t: 'in', seq: 999, move: [1, 1] }));
    specConn.client.sendRaw(`0|${JSON.stringify({ t: 'transfer_host', targetPid: guestPid })}`);
    const specForbid = parseFramedPayload(
      await specConn.client.waitForFrame((f) => f.includes('"code":"forbidden"')),
    ).msg;
    expect(specForbid.code).toBe('forbidden');
    expect(hostConn.client.frames.some((f) => f.includes('"seq":999'))).toBe(false);

    // 4. Guest disconnects -> reconnects with reconnectToken -> pid & mutators/flags preserved
    guestConn.client.close();
    await new Promise((r) => setTimeout(r, 80));

    const rejoined = await openRoomHandshake(created.code, guest, 'guest', {
      ...helloV2,
      reconnectToken: rcToken,
    });
    openSockets.push(rejoined.client);
    expect(rejoined.welcome.rejoined).toBe(true);
    expect(rejoined.welcome.id).toBe(guestPid);
    expect(rejoined.welcome.sameLoadout).toBe(true);
    expect(rejoined.welcome.infiniteNades).toBe(true);
    expect(rejoined.welcome.mutators).toContain('hsonly');
    await hostConn.client.waitForFrame((f) => f.includes('"t":"rejoin"') && f.includes(`"id":${guestPid}`));

    // State relay continues cleanly after reconnect
    hostConn.client.sendRaw(`${guestPid}|${JSON.stringify({ t: 'st', rd: 2, tag: 'state_after_rejoin' })}`);
    await rejoined.client.waitForFrame((f) => f.includes('"tag":"state_after_rejoin"'));

    // 5. Host transfer -> Guest becomes authoritative host in DO & can relay to former host + spectator
    hostConn.client.sendRaw(`0|${JSON.stringify({ t: 'transfer_host', targetPid: guestPid })}`);
    await Promise.all([
      rejoined.client.waitForFrame((f) => f.includes('"t":"promoted"')),
      hostConn.client.waitForFrame((f) => f.includes('"t":"demoted"')),
    ]);

    const statusAfterTransferRes = await stub.fetch('https://arena.internal/status');
    expect(statusAfterTransferRes.status).toBe(200);
    const statusAfterTransfer = (await statusAfterTransferRes.json()) as {
      hostUserId: string;
      activeUserIds: string[];
    };
    expect(statusAfterTransfer.hostUserId).toBe(guest.user.id);
    expect(statusAfterTransfer.activeUserIds).toHaveLength(2);

    // New host relays state to former host and spectator
    rejoined.client.sendRaw(`*|${JSON.stringify({ t: 'st', rd: 3, tag: 'from_new_host' })}`);
    await Promise.all([
      hostConn.client.waitForFrame((f) => f.includes('"tag":"from_new_host"')),
      specConn.client.waitForFrame((f) => f.includes('"tag":"from_new_host"')),
    ]);
  });
});
