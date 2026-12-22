import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import app from '../../src/server/index';
import type { AppBindings } from '../../src/server/types';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  ArenaCreateRoomResponse,
  ArenaFriendsActiveResponse,
  ArenaPingResponse,
  ArenaQuickJoinResponse,
  ArenaRoomsListResponse,
} from '../../src/shared/types';
import { resetTestDatabase } from './test-db';
import publicHeadersRaw from '../../public/_headers?raw';
import arenaPageRaw from '../../src/client/features/arena/ArenaPage.tsx?raw';
import sandstormHtmlRaw from '../../public/sandstorm/index.html?raw';
import netJsRaw from '../../public/sandstorm/js/net.js?raw';
import gameJsRaw from '../../public/sandstorm/js/game.js?raw';
import coreJsRaw from '../../public/sandstorm/js/core.js?raw';
import hudJsRaw from '../../public/sandstorm/js/hud.js?raw';
import mainJsRaw from '../../public/sandstorm/js/main.js?raw';
import lobbyUiJsRaw from '../../public/sandstorm/js/lobby-ui.js?raw';

const ORIGIN = 'http://127.0.0.1:5173';
const textEncoder = new TextEncoder();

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

function solvePowSync(nonce: string, difficulty: number): string {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? 0xff << (8 - remBits) : 0;
  for (let i = 0; i < 400_000; i += 1) {
    const candidate = i.toString(36);
    const hasher = createSha256Hasher();
    hasher.update(textEncoder.encode(`${nonce}:${candidate}`));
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

async function enableFastReg() {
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
}

async function registerUser(username: string, displayName: string, ip = '198.51.100.71') {
  await enableFastReg();
  const chalRes = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`, {
    headers: { 'CF-Connecting-IP': ip },
  });
  expect(chalRes.status).toBe(200);
  const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = (await chalRes.json()) as AccountRegisterChallengeResponse;
  const regRes = await SELF.fetch(`${ORIGIN}/api/account/register`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      cookie: chalCookies,
      'CF-Connecting-IP': ip,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username,
      displayName,
      password: 'V7UpgradePassword2026!',
      challengeId: chal.challengeId,
      powSolution: solvePowSync(chal.nonce, chal.difficulty),
    }),
  });
  expect(regRes.status).toBe(201);
  const body = (await regRes.json()) as AccountRegisterResponse;
  return {
    cookies: mergeCookieHeader(chalCookies, regRes.headers.getSetCookie()),
    csrfToken: body.csrfToken,
    user: body.user,
  };
}

function userHeaders(auth: { cookies: string; csrfToken: string }, withJson = true): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

class DualWsRecorder {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  readonly binaryFrames: Uint8Array[] = [];
  closed = false;
  closeCode: number | null = null;
  closeReason = '';
  private waiters: Array<(frame: string) => void> = [];
  private binWaiters: Array<(frame: Uint8Array) => void> = [];
  private closeWaiters: Array<() => void> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    try {
      ws.binaryType = 'arraybuffer';
    } catch {
      /* ignore */
    }
    ws.accept();
    ws.addEventListener('message', (evt) => {
      if (typeof evt.data === 'string') {
        this.frames.push(evt.data);
        const pending = this.waiters;
        this.waiters = [];
        for (const fn of pending) fn(evt.data);
        return;
      }
      const deliverBinary = (bytes: Uint8Array) => {
        this.binaryFrames.push(bytes);
        const pending = this.binWaiters;
        this.binWaiters = [];
        for (const fn of pending) fn(bytes);
      };
      const raw = evt.data as unknown;
      if (raw instanceof ArrayBuffer) {
        deliverBinary(new Uint8Array(raw));
      } else if (ArrayBuffer.isView(raw)) {
        deliverBinary(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      } else if (raw instanceof Blob || (raw && typeof (raw as Blob).arrayBuffer === 'function')) {
        void (raw as Blob).arrayBuffer().then((ab) => deliverBinary(new Uint8Array(ab)));
      } else if (raw && typeof raw === 'object' && 'byteLength' in raw) {
        deliverBinary(new Uint8Array(raw as ArrayBuffer));
      }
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

  sendBinary(bytes: Uint8Array | ArrayBuffer): void {
    this.ws.send(bytes);
  }

  async waitForFrame(predicate: (frame: string) => boolean, timeoutMs = 4000): Promise<string> {
    const hit = this.frames.find(predicate);
    if (hit !== undefined) return hit;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for text WS frame`));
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

  async waitForBinary(predicate: (frame: Uint8Array) => boolean, timeoutMs = 4000): Promise<Uint8Array> {
    const hit = this.binaryFrames.find(predicate);
    if (hit !== undefined) return hit;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for binary WS frame`));
      }, timeoutMs);
      const check = (frame: Uint8Array) => {
        if (predicate(frame)) {
          clearTimeout(timer);
          resolve(frame);
        } else {
          this.binWaiters.push(check);
        }
      };
      this.binWaiters.push(check);
    });
  }

  async waitForClose(timeoutMs = 4000): Promise<void> {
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

  close(code = 1000, reason = 'test-done'): void {
    try {
      this.ws.close(code, reason);
    } catch {
      /* ignore */
    }
  }
}

async function openRoomSocket(
  code: string,
  cookies: string,
  openSockets: DualWsRecorder[],
): Promise<DualWsRecorder> {
  const res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${code}&proto=sandstorm`, {
    headers: { upgrade: 'websocket', origin: ORIGIN, cookie: cookies },
  });
  expect(res.status).toBe(101);
  const rec = new DualWsRecorder(res.webSocket!);
  openSockets.push(rec);
  return rec;
}

describe('Multiplayer V7 Upgrades — Backend Governance, Binary 0x03, VRTC, Discovery & Permissions', () => {
  const openSockets: DualWsRecorder[] = [];
  const createdRooms: string[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(async () => {
    while (openSockets.length > 0) {
      openSockets.pop()?.close();
    }
    while (createdRooms.length > 0) {
      const code = createdRooms.pop();
      if (code) {
        const stub = (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${code}`);
        await stub.fetch('https://arena.internal/destroy', { method: 'POST' }).catch(() => {});
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  });

  it('enforces salted room password hashing without leakage, room lock (with reconnect bypass), and host kick + persistent ban (4002)', async () => {
    const hostUser = await registerUser('v7_gov_host', '治理房主');
    const guestA = await registerUser('v7_gov_ga', '队友甲');
    const guestB = await registerUser('v7_gov_gb', '队友乙');
    const secretPass = 'Sand7788!';

    // Invalid short password rejected with 400
    const badCreate = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(hostUser),
      body: JSON.stringify({ name: '短密码房', mode: 'elimination', password: '123' }),
    });
    expect(badCreate.status).toBe(400);

    // Valid password-protected room + extended rules
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(hostUser),
      body: JSON.stringify({
        name: '加密测试房',
        mode: 'elimination',
        mapId: 'dust',
        isPublic: true,
        password: secretPass,
        ctSize: 3,
        tSize: 5,
        allVsAi: true,
        startMoney: 2400,
        roundsToWin: 13,
        halftimeSwap: true,
        tacticalTimeout: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRooms.push(created.code);
    expect(created.room.hasPassword).toBe(true);
    expect(created.room.locked).toBe(false);
    expect(created.room.roundsToWin).toBe(13);
    expect(created.room.startMoney).toBe(2400);
    expect(created.room.allVsAi).toBe(true);
    expect(created.room.ctSize).toBe(3);
    expect(created.room.tSize).toBe(5);
    expect(created.room.halftimeSwap).toBe(true);
    expect(created.room.tacticalTimeout).toBe(true);

    // Raw password MUST NEVER leak in rooms list, invite-status, or DO /status
    const listText = await (await SELF.fetch(`${ORIGIN}/api/arena/rooms`)).text();
    expect(listText).not.toContain(secretPass);
    expect(listText).not.toContain('passwordHash');
    const inviteText = await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms/${created.code}/invite-status`, {
        headers: { cookie: guestA.cookies },
      })
    ).text();
    expect(inviteText).not.toContain(secretPass);
    expect(inviteText).not.toContain('passwordHash');
    const stub = (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${created.code}`);
    const statusText = await (await stub.fetch('https://arena.internal/status')).text();
    expect(statusText).not.toContain(secretPass);
    expect(statusText).not.toContain('password_hash');

    // Host connects (no password required for host)
    const hostWs = await openRoomSocket(created.code, hostUser.cookies, openSockets);
    hostWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '治理房主' }));
    const hostWelcome = JSON.parse(
      (await hostWs.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; role: string };
    expect(hostWelcome.role).toBe('host');

    // Guest A with WRONG password -> error code wrong_password + close 1008
    const badPwWs = await openRoomSocket(created.code, guestA.cookies, openSockets);
    badPwWs.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '队友甲', password: 'WrongPass!' }));
    const wrongPwFrame = await badPwWs.waitForFrame((f) => f.includes('"code":"wrong_password"'));
    expect(wrongPwFrame).toContain('房间密码错误');
    await badPwWs.waitForClose();
    expect(badPwWs.closeCode).toBe(1008);

    // Guest A with CORRECT password -> welcome + reconnectToken
    const gAWs = await openRoomSocket(created.code, guestA.cookies, openSockets);
    gAWs.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '队友甲', password: secretPass }));
    const gAWelcome = JSON.parse(
      (await gAWs.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; role: string; reconnectToken: string };
    expect(gAWelcome.role).toBe('guest');
    expect(gAWelcome.reconnectToken).toBeTruthy();

    // Non-host trying to lock room -> forbidden
    gAWs.sendRaw(JSON.stringify({ t: 'room_lock', locked: true }));
    const forbiddenLock = await gAWs.waitForFrame((f) => f.includes('"code":"forbidden"'));
    expect(forbiddenLock).toContain('仅房主可执行此操作');

    // Host locks room -> broadcast to all open sockets
    hostWs.sendRaw('0|' + JSON.stringify({ t: 'room_lock', locked: true }));
    const lockFrame = await gAWs.waitForFrame((f) => f.includes('"t":"room_lock"') && f.includes('"locked":true'));
    expect(lockFrame).toContain('"locked":true');

    // New Guest B (even with right password) rejected by room_locked + close 1008
    const lockedGuestWs = await openRoomSocket(created.code, guestB.cookies, openSockets);
    lockedGuestWs.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '队友乙', password: secretPass }));
    const lockedFrame = await lockedGuestWs.waitForFrame((f) => f.includes('"code":"room_locked"'));
    expect(lockedFrame).toContain('房主已锁定房间');
    await lockedGuestWs.waitForClose();
    expect(lockedGuestWs.closeCode).toBe(1008);

    // Existing Guest A reconnecting via valid reconnectToken bypasses lock & password cleanly
    const gARejoinWs = await openRoomSocket(created.code, guestA.cookies, openSockets);
    gARejoinWs.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: '队友甲',
        reconnectToken: gAWelcome.reconnectToken,
      }),
    );
    const gARejoinWelcome = JSON.parse(
      (await gARejoinWs.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; rejoined: boolean };
    expect(gARejoinWelcome.id).toBe(gAWelcome.id);
    expect(gARejoinWelcome.rejoined).toBe(true);

    // Non-host kick attempt -> forbidden
    gARejoinWs.sendRaw(JSON.stringify({ t: 'kick', targetPid: hostWelcome.id }));
    await gARejoinWs.waitForFrame((f) => f.includes('"code":"forbidden"'));

    // Host kicks Guest A -> Guest A gets kicked + close 4002, host gets leave{kicked:true}
    hostWs.sendRaw('0|' + JSON.stringify({ t: 'kick', targetPid: gAWelcome.id }));
    const kickedFrame = await gARejoinWs.waitForFrame((f) => f.includes('"t":"kicked"'));
    expect(kickedFrame).toContain('你已被房主移出房间');
    await gARejoinWs.waitForClose();
    expect(gARejoinWs.closeCode).toBe(4002);
    const hostLeaveFrame = await hostWs.waitForFrame(
      (f) => f.includes('"t":"leave"') && f.includes(`"id":${gAWelcome.id}`) && f.includes('"kicked":true'),
    );
    expect(hostLeaveFrame).toContain('"kicked":true');

    // Unlock room; kicked Guest A is STILL permanently banned from rejoining (kicked / 4002)
    hostWs.sendRaw('0|' + JSON.stringify({ t: 'room_lock', locked: false }));
    await hostWs.waitForFrame((f) => f.includes('"t":"room_lock"') && f.includes('"locked":false'));

    const bannedRetryWs = await openRoomSocket(created.code, guestA.cookies, openSockets);
    bannedRetryWs.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '队友甲', password: secretPass }));
    await bannedRetryWs.waitForFrame((f) => f.includes('"t":"kicked"'));
    await bannedRetryWs.waitForClose();
    expect(bannedRetryWs.closeCode).toBe(4002);
  });

  it('supports manual host transfer (promoted/demoted/hostup), in-room switch_role (guest<->spec), chat rate-limit/relay, binary 0x03 anti-spoof pid stamping, and targeted vrtc signaling', async () => {
    const u1 = await registerUser('v7_xfer_u1', '初代房主');
    const u2 = await registerUser('v7_xfer_u2', '继任房主');
    const u3 = await registerUser('v7_xfer_u3', '三号队员');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(u1),
      body: JSON.stringify({ name: '协议全测房', mode: 'elimination', mapId: 'dust', isPublic: true }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRooms.push(created.code);

    const ws1 = await openRoomSocket(created.code, u1.cookies, openSockets);
    ws1.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '初代房主' }));
    const w1 = JSON.parse((await ws1.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2)) as {
      id: number;
      archiveToken: string;
    };

    const ws2 = await openRoomSocket(created.code, u2.cookies, openSockets);
    ws2.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '继任房主' }));
    const w2 = JSON.parse((await ws2.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2)) as { id: number };

    const ws3 = await openRoomSocket(created.code, u3.cookies, openSockets);
    ws3.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '三号队员' }));
    const w3 = JSON.parse((await ws3.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2)) as { id: number };

    // 1. Binary 0x03 anti-spoof PID overwrite (guest sends spoofed pid 0x7fff -> host receives real w2.id)
    const bin68 = new Uint8Array(68);
    bin68[0] = 0x03;
    bin68[1] = 0x7f;
    bin68[2] = 0xff;
    bin68[3] = 42; // spawnSeq
    new DataView(bin68.buffer).setUint32(4, 12345, true); // sq
    ws2.sendBinary(bin68);
    const receivedBin = await ws1.waitForBinary((b) => b.byteLength === 68 && b[0] === 0x03);
    const stampedPid = (receivedBin[1]! << 8) | receivedBin[2]!;
    expect(stampedPid).toBe(w2.id);
    expect(receivedBin[3]).toBe(42);
    expect(new DataView(receivedBin.buffer, receivedBin.byteOffset, receivedBin.byteLength).getUint32(4, true)).toBe(
      12345,
    );

    // Oversized binary 0x03 (>256B) is dropped silently
    const badBin = new Uint8Array(300);
    badBin[0] = 0x03;
    ws2.sendBinary(badBin);
    await new Promise((r) => setTimeout(r, 40));
    expect(ws1.binaryFrames.some((b) => b.byteLength === 300)).toBe(false);

    // 2. Targeted vrtc signaling relay (from overwritten with authoritative pid, never leaked to 3rd peer)
    ws2.sendRaw(JSON.stringify({ t: 'vrtc', to: w1.id, from: 9999, k: 'off', sdp: 'v=0-voice-offer' }));
    const vrtcToHost = await ws1.waitForFrame((f) => f.includes('"t":"vrtc"') && f.includes('v=0-voice-offer'));
    expect(vrtcToHost.startsWith(`${w2.id}|`)).toBe(true);
    const vrtcPayload = JSON.parse(vrtcToHost.slice(vrtcToHost.indexOf('|') + 1)) as {
      from: number;
      to: number;
      k: string;
    };
    expect(vrtcPayload.from).toBe(w2.id);
    expect(vrtcPayload.to).toBe(w1.id);
    expect(vrtcPayload.k).toBe('off');
    expect(ws3.frames.some((f) => f.includes('v=0-voice-offer'))).toBe(false);

    // 3. Chat relay (strips control chars, caps at 160 chars, enforces 5 msgs / 8s rate limit)
    ws2.sendRaw(JSON.stringify({ t: 'chat', scope: 'all', team: 'CT', text: '  hello\u0007\u0000' + 'A'.repeat(200) }));
    const chatFrame = await ws3.waitForFrame((f) => f.startsWith('0|') && f.includes('"t":"chat"'));
    const chatObj = JSON.parse(chatFrame.slice(2)) as {
      from: number;
      name: string;
      text: string;
      scope: string;
      team: string;
    };
    expect(chatObj.from).toBe(w2.id);
    expect(chatObj.name).toBe('继任房主');
    expect(chatObj.text.length).toBeLessThanOrEqual(160);
    expect(chatObj.text).not.toContain('\u0007');
    expect(chatObj.text).not.toContain('\u0000');

    // Guest cannot spoof team='SPEC' in chat
    ws2.sendRaw(JSON.stringify({ t: 'chat', scope: 'all', team: 'SPEC', text: 'no-spec-spoof' }));
    // Exhaust chat rate limit (4 more -> total 5 allowed, 6th dropped)
    for (let i = 1; i <= 4; i += 1) {
      ws2.sendRaw(JSON.stringify({ t: 'chat', scope: 'all', team: 'CT', text: `burst-${i}` }));
    }
    const noSpoofFrame = JSON.parse(
      (await ws3.waitForFrame((f) => f.includes('no-spec-spoof'))).slice(2),
    ) as { team: string };
    expect(noSpoofFrame.team).toBe('');
    await ws3.waitForFrame((f) => f.includes('burst-3'));
    await new Promise((r) => setTimeout(r, 60));
    expect(ws3.frames.some((f) => f.includes('burst-4'))).toBe(false);

    // 4. In-room switch_role (guest -> spec -> guest without closing WS)
    ws3.sendRaw(JSON.stringify({ t: 'switch_role', role: 'spec' }));
    const toSpec = JSON.parse(
      (await ws3.waitForFrame((f) => f.includes('"t":"role_switched"') && f.includes('"role":"spec"'))).slice(2),
    ) as { role: string; id: number };
    expect(toSpec.role).toBe('spec');
    expect(toSpec.id).toBe(w3.id);
    await ws1.waitForFrame((f) => f.includes('"t":"spec_join"') && f.includes(`"id":${w3.id}`));

    // Spectator chat forces team='SPEC'
    ws3.sendRaw(JSON.stringify({ t: 'chat', scope: 'team', team: 'CT', text: 'ob-hello' }));
    const specChat = JSON.parse(
      (await ws1.waitForFrame((f) => f.includes('"t":"chat"') && f.includes('ob-hello'))).slice(2),
    ) as { team: string; role: string };
    expect(specChat.team).toBe('SPEC');
    expect(specChat.role).toBe('spec');

    // Lock room -> spec switching back to guest is rejected (non-fatal)
    ws1.sendRaw('0|' + JSON.stringify({ t: 'room_lock', locked: true }));
    await ws3.waitForFrame((f) => f.includes('"t":"room_lock"') && f.includes('"locked":true'));
    ws3.sendRaw(JSON.stringify({ t: 'switch_role', role: 'guest' }));
    await ws3.waitForFrame((f) => f.includes('"code":"switch_role_locked"'));

    // Unlock room -> spec switches back to guest and gets reconnectToken + turnToken
    ws1.sendRaw('0|' + JSON.stringify({ t: 'room_lock', locked: false }));
    await ws3.waitForFrame((f) => f.includes('"t":"room_lock"') && f.includes('"locked":false'));
    ws3.sendRaw(JSON.stringify({ t: 'switch_role', role: 'guest' }));
    const toGuest = JSON.parse(
      (await ws3.waitForFrame((f) => f.includes('"t":"role_switched"') && f.includes('"role":"guest"'))).slice(2),
    ) as { role: string; reconnectToken?: string; turnToken?: string };
    expect(toGuest.role).toBe('guest');
    expect(toGuest.reconnectToken).toBeTruthy();

    // 5. Manual Host Transfer mid-match (start -> live, then u1 transfers host to u2)
    ws1.sendRaw('*|' + JSON.stringify({ t: 'start', opts: { mode: 'comp' } }));
    await ws2.waitForFrame((f) => f.includes('"t":"start"'));
    ws2.sendRaw(JSON.stringify({ t: 'transfer_host', targetPid: w3.id }));
    await ws2.waitForFrame((f) => f.includes('"code":"forbidden"'));

    ws1.sendRaw('0|' + JSON.stringify({ t: 'transfer_host', targetPid: w2.id }));
    const demoted = JSON.parse(
      (await ws1.waitForFrame((f) => f.includes('"t":"demoted"'))).slice(2),
    ) as { hostId: number; hostName: string; reconnectToken?: string; wasLive?: boolean };
    expect(demoted.hostId).toBe(w2.id);
    expect(demoted.hostName).toBe('继任房主');
    expect(demoted.reconnectToken).toBeTruthy();
    expect(demoted.wasLive).toBe(true);

    const promoted = JSON.parse(
      (await ws2.waitForFrame((f) => f.includes('"t":"promoted"'))).slice(2),
    ) as { id: number; archiveToken: string; wasLive?: boolean };
    expect(promoted.id).toBe(w2.id);
    expect(promoted.archiveToken).toBeTruthy();
    expect(promoted.archiveToken).not.toBe(w1.archiveToken);
    expect(promoted.wasLive).toBe(true);

    const hostUp = JSON.parse(
      (await ws3.waitForFrame((f) => f.includes('"t":"hostup"'))).slice(2),
    ) as { hostId: number; name: string; wasLive?: boolean };
    expect(hostUp.hostId).toBe(w2.id);
    expect(hostUp.name).toBe('继任房主');
    expect(hostUp.wasLive).toBe(true);

    // Demoted old host can no longer execute host-only room_lock; new host CAN
    ws1.sendRaw('0|' + JSON.stringify({ t: 'room_lock', locked: true }));
    await ws1.waitForFrame((f) => f.includes('"code":"forbidden"'));
    ws2.sendRaw('0|' + JSON.stringify({ t: 'room_lock', locked: true }));
    await ws3.waitForFrame(
      (f) => f.includes('"t":"room_lock"') && f.includes('"locked":true'),
    );
  });

  it('serves /api/arena/ping, /api/arena/friends-active (accepted friends only), /api/arena/rooms/quick-join, and Permissions-Policy: microphone=(self)', async () => {
    // 1. Permissions-Policy: microphone=(self) on Worker HTTP responses
    const htmlRes = await app.fetch(
      new Request(`${ORIGIN}/arcade/arena`, { headers: { accept: 'text/html' } }),
      env as unknown as AppBindings,
    );
    const permPolicy = htmlRes.headers.get('permissions-policy') || '';
    expect(permPolicy).toContain('microphone=(self)');
    expect(permPolicy).not.toContain('microphone=()');

    // 2. GET /api/arena/ping
    const pingRes = await SELF.fetch(`${ORIGIN}/api/arena/ping`);
    expect(pingRes.status).toBe(200);
    expect(pingRes.headers.get('cache-control')).toBe('no-store');
    const pingJson = (await pingRes.json()) as ArenaPingResponse;
    expect(pingJson.ok).toBe(true);
    expect(typeof pingJson.ts).toBe('number');
    expect(typeof pingJson.colo).toBe('string');

    // 3. GET /api/arena/friends-active requires auth (401 when unauthenticated)
    const unauthFriends = await SELF.fetch(`${ORIGIN}/api/arena/friends-active`);
    expect(unauthFriends.status).toBe(401);

    const me = await registerUser('v7_disc_me', '我方玩家');
    const acceptedFriend = await registerUser('v7_disc_friend', '已加好友');
    const pendingUser = await registerUser('v7_disc_pending', '未通过用户');
    const stranger = await registerUser('v7_disc_stranger', '陌生玩家');

    // Insert accepted relationship (me <-> acceptedFriend) and pending relationship (me <-> pendingUser)
    const nowIso = new Date().toISOString();
    const [a1, b1] = me.user.id < acceptedFriend.user.id ? [me.user.id, acceptedFriend.user.id] : [acceptedFriend.user.id, me.user.id];
    await env.DB.prepare(
      `INSERT INTO user_relationships (user_a, user_b, requester_id, status, blocked_by, created_at, updated_at)
       VALUES (?, ?, ?, 'accepted', '', ?, ?)`,
    )
      .bind(a1, b1, me.user.id, nowIso, nowIso)
      .run();
    const [a2, b2] = me.user.id < pendingUser.user.id ? [me.user.id, pendingUser.user.id] : [pendingUser.user.id, me.user.id];
    await env.DB.prepare(
      `INSERT INTO user_relationships (user_a, user_b, requester_id, status, blocked_by, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', '', ?, ?)`,
    )
      .bind(a2, b2, me.user.id, nowIso, nowIso)
      .run();

    // Friend creates a PRIVATE room; pendingUser & stranger create rooms too
    const friendRoom = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(acceptedFriend),
        body: JSON.stringify({ name: '好友私密开黑房', mode: 'elimination', mapId: 'dust', isPublic: false }),
      })
    ).json()) as ArenaCreateRoomResponse;
    createdRooms.push(friendRoom.code);

    const pendingRoom = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(pendingUser),
        body: JSON.stringify({ name: '待验证用户私密房', mode: 'elimination', mapId: 'dust', isPublic: false }),
      })
    ).json()) as ArenaCreateRoomResponse;
    createdRooms.push(pendingRoom.code);

    const lockedPublicRoom = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(stranger),
        body: JSON.stringify({
          name: '锁定公开房',
          mode: 'elimination',
          mapId: 'dust',
          isPublic: true,
          locked: true,
        }),
      })
    ).json()) as ArenaCreateRoomResponse;
    createdRooms.push(lockedPublicRoom.code);

    const pwPublicRoom = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(stranger),
        body: JSON.stringify({
          name: '加密公开房',
          mode: 'elimination',
          mapId: 'dust',
          isPublic: true,
          password: 'Pass9988',
        }),
      })
    ).json()) as ArenaCreateRoomResponse;
    createdRooms.push(pwPublicRoom.code);

    const openPublicRoom = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(stranger),
        body: JSON.stringify({
          name: '畅通公开房',
          mode: 'elimination',
          mapId: 'dust',
          isPublic: true,
        }),
      })
    ).json()) as ArenaCreateRoomResponse;
    createdRooms.push(openPublicRoom.code);

    // Connect friend host WS so DO syncs active lobby cleanly
    const fWs = await openRoomSocket(friendRoom.code, acceptedFriend.cookies, openSockets);
    fWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '已加好友' }));
    await fWs.waitForFrame((f) => f.includes('"t":"welcome"'));
    await new Promise((r) => setTimeout(r, 80));

    // friends-active MUST ONLY return acceptedFriend's room (NEVER pendingUser or stranger)
    const friendsRes = await SELF.fetch(`${ORIGIN}/api/arena/friends-active`, {
      headers: { cookie: me.cookies },
    });
    expect(friendsRes.status).toBe(200);
    expect(friendsRes.headers.get('cache-control')).toBe('no-store');
    const friendsJson = (await friendsRes.json()) as ArenaFriendsActiveResponse;
    expect(friendsJson.friends).toHaveLength(1);
    expect(friendsJson.friends[0]?.userId).toBe(acceptedFriend.user.id);
    expect(friendsJson.friends[0]?.roomCode).toBe(friendRoom.code);
    expect(friendsJson.friends[0]?.hasPassword).toBe(false);
    expect(friendsJson.friends[0]?.locked).toBe(false);

    // Once friend leaves room (human_count drops to 0), abandoned room MUST NOT appear in friends-active
    fWs.close(1000, 'leave-room');
    await new Promise((r) => setTimeout(r, 100));
    const friendsAfterLeave = (await (
      await SELF.fetch(`${ORIGIN}/api/arena/friends-active`, { headers: { cookie: me.cookies } })
    ).json()) as ArenaFriendsActiveResponse;
    expect(friendsAfterLeave.friends).toHaveLength(0);

    // 4. GET /api/arena/rooms/quick-join MUST skip private, locked, and passworded rooms -> pick openPublicRoom
    const qjRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms/quick-join`);
    expect(qjRes.status).toBe(200);
    expect(qjRes.headers.get('cache-control')).toBe('no-store');
    const qjJson = (await qjRes.json()) as ArenaQuickJoinResponse;
    expect(qjJson.room).not.toBeNull();
    expect(qjJson.room?.code).toBe(openPublicRoom.code);
    expect(qjJson.room?.hasPassword).toBe(false);
    expect(qjJson.room?.locked).toBe(false);

    // Public rooms list also returns hasPassword & locked flags cleanly
    const roomsList = (await (await SELF.fetch(`${ORIGIN}/api/arena/rooms`)).json()) as ArenaRoomsListResponse;
    const pwEntry = roomsList.rooms.find((r) => r.code === pwPublicRoom.code);
    const lockEntry = roomsList.rooms.find((r) => r.code === lockedPublicRoom.code);
    expect(pwEntry?.hasPassword).toBe(true);
    expect(lockEntry?.locked).toBe(true);
  });

  it('verifies V7 frontend headers, iframe allow, DOM IDs, script count, XSS-safe HUD, and module wiring contracts', () => {
    // 1. public/_headers & ArenaPage.tsx allow microphone=(self) / microphone
    expect(publicHeadersRaw).toContain('microphone=(self)');
    expect(publicHeadersRaw).not.toContain('microphone=()');
    expect(arenaPageRaw).toContain('microphone');

    // 2. index.html preserves exact 41 js scripts (including Batch 4 adaptive-gfx.js, env-destruct-doors.js, volumetric-util.js, weather-presets.js) and has zero duplicate IDs
    const scriptMatches = [...sandstormHtmlRaw.matchAll(/<script\s+src="js\/[^"]+"/g)];
    expect(scriptMatches).toHaveLength(41);
    const idMatches = [...sandstormHtmlRaw.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(idMatches).size).toBe(idMatches.length);

    // All new V7 UI DOM IDs exist in index.html
    for (const domId of [
      'chatOverlay',
      'chatFeed',
      'chatBar',
      'chatScopeBtn',
      'chatInput',
      'chatSendBtn',
      'netDiagPill',
      'timeoutBanner',
      'lbChatWrap',
      'lbChatList',
      'lbChatInput',
      'lbChatSend',
      'lbReady',
      'lbAutoBalance',
      'lbRetryP2P',
      'lbSwitchRole',
      'lbLockRoom',
      'lbCountdown',
      'lbVoiceBar',
      'lbVoiceToggle',
      'lbVoiceMode',
      'lbVoiceScope',
      'lbVoiceStatus',
      'lbQuickPlay',
      'btnCloudQuickPlay',
      'lbFriendsActive',
      'cloudFriendsActive',
      'lbRegionPing',
      'cloudRegionPing',
      'lbRoomPass',
      'cloudRoomPass',
      'lbJoinPass',
      'cloudJoinPass',
    ]) {
      expect(sandstormHtmlRaw, `missing #${domId} in index.html`).toContain(`id="${domId}"`);
    }

    // 3. Frontend symbol & security invariants
    expect(netJsRaw).toContain('function encodeBinaryInputFrame');
    expect(netJsRaw).toContain('function decodeBinaryInputFrame');
    expect(netJsRaw).toContain('VoiceChat');
    expect(netJsRaw).toContain('hostRematch(');
    expect(netJsRaw).toContain('startMapVote(');
    expect(netJsRaw).toContain('autoBalanceTeams(');
    expect(netJsRaw).toContain('quickPlay(');
    expect(netJsRaw).toContain('refreshFriendsActive(');
    expect(netJsRaw).toContain('probeRegionLatency(');

    expect(gameJsRaw).toContain('getTeamSize(');
    expect(gameJsRaw).toContain('getStartMoney(');
    expect(gameJsRaw).toContain('requestTimeout(');
    expect(gameJsRaw).toContain('cancelTimeout(');
    expect(gameJsRaw).toContain('toggleSpecXray(');
    expect(gameJsRaw).toContain('toggleSpecFreeCam(');

    expect(coreJsRaw).toContain("voicePtt: 'KeyV'");
    expect(mainJsRaw).toContain('HUD.openChat');
    expect(mainJsRaw).toContain('VoiceChat.setPttActive');
    expect(hudJsRaw).toContain('openChat(');
    expect(hudJsRaw).toContain('addChat(');
    expect(hudJsRaw).toContain('updateMapVote(');
    expect(hudJsRaw).toContain('updateNetDiagPill(');
    expect(hudJsRaw).toContain('updateTimeoutBanner(');
    expect(lobbyUiJsRaw).toContain('btnCloudQuickPlay');
    expect(lobbyUiJsRaw).toContain('probeRegionLatency');
    expect(netJsRaw).toContain('p2pSnapSeq');
    expect(netJsRaw).toContain('wsSnapSeq');
    expect(netJsRaw).toContain('retryAllWsPeers(');
    expect(netJsRaw).not.toContain('stun.l.google.com');
  });

  it('returns Mainland-China-first parallel STUN servers without Google STUN on /api/arena/ice', async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/arena/ice`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const json = (await res.json()) as { iceServers: Array<{ urls: string | string[] }>; turnEnabled: boolean };
    expect(json.turnEnabled).toBe(false);
    expect(json.iceServers.length).toBe(4);
    expect(json.iceServers[0]?.urls).toBe('stun:stun.miwifi.com:3478');
    expect(json.iceServers[1]?.urls).toBe('stun:stun.chat.bilibili.com:3478');
    expect(json.iceServers[2]?.urls).toBe('stun:stun.qq.com:3478');
    expect(json.iceServers[3]?.urls).toBe('stun:stun.cloudflare.com:3478');
    expect(JSON.stringify(json.iceServers)).not.toContain('stun.l.google.com');
  });
});
