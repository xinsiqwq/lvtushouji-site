import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import app from '../../src/server/index';
import { escapeSqlLikePattern } from '../../src/server/routes/logs';
import {
  normalizeIp,
  resolveClientAddress,
} from '../../src/server/middleware/security';
import { resolveWebAuthnConfig } from '../../src/server/lib/webauthn';
import type { AppBindings } from '../../src/server/types';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  ArenaCreateRoomResponse,
} from '../../src/shared/types';
import type { WeeklyEventRecord, WeeklyRunStartResponse } from '../../src/shared/v70-contracts';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const MIRROR_ORIGIN = 'https://cn.lvtushouji.dpdns.org';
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

async function registerUser(username: string, displayName: string, ip = '198.51.100.42') {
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
      password: 'NetBackendFixPassword2026!',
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
    recoveryCodes: body.recoveryCodes,
    ip,
  };
}

async function setupAdmin() {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'NetBackendAdminPassword2026!' }),
  });
  expect(res.status).toBe(200);
  const cookies = mergeCookieHeader('', res.headers.getSetCookie());
  const json = (await res.json()) as { csrfToken: string };
  return { cookies, csrfToken: json.csrfToken };
}

class WsRecorder {
  readonly ws: WebSocket;
  readonly frames: string[] = [];
  closed = false;
  closeCode: number | null = null;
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
    ws.addEventListener('close', (evt) => {
      this.closed = true;
      this.closeCode = evt.code;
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

  close(code = 1000, reason = 'test-done'): void {
    try {
      this.ws.close(code, reason);
    } catch {
      /* ignore */
    }
  }
}

describe('Net-Backend Full Fix Regression Suite', () => {
  const openSockets: WsRecorder[] = [];
  const createdRooms: string[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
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
  });

  it('allows Sandstorm WS room join from CloudFront mirror origin, includes wss: in dynamic CSP, and replaces stale half-open reconnect sockets', async () => {
    const hostUser = await registerUser('mirror_host', '镜像房主');
    const guestUser = await registerUser('mirror_guest', '镜像队友');

    // 1. Dynamic Worker HTML CSP includes explicit wss: (and ws: on localhost)
    const htmlRes = await app.fetch(
      new Request(`${ORIGIN}/arcade/arena`, { headers: { accept: 'text/html' } }),
      env as unknown as AppBindings,
    );
    const csp = htmlRes.headers.get('content-security-policy') || '';
    expect(csp).toContain('wss:');

    // 2. Create room & upgrade WS with CloudFront mirror Origin -> MUST succeed (101) instead of 403!
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: {
        origin: MIRROR_ORIGIN,
        cookie: hostUser.cookies,
        'x-travel-csrf': hostUser.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '镜像联机测试房', mode: 'elimination', mapId: 'dust' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRooms.push(created.code);

    const wsHostRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`, {
      headers: { upgrade: 'websocket', origin: MIRROR_ORIGIN, cookie: hostUser.cookies },
    });
    expect(wsHostRes.status).toBe(101);
    const hostWs = new WsRecorder(wsHostRes.webSocket!);
    openSockets.push(hostWs);
    hostWs.sendRaw(JSON.stringify({ t: 'hello', role: 'host', name: '镜像房主' }));
    const hostWelcome = JSON.parse(
      (await hostWs.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; role: string };
    expect(hostWelcome.role).toBe('host');

    // Evil untrusted Origin is still rejected with 403 + logged to app_logs
    const evilWsRes = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}`, {
      headers: { upgrade: 'websocket', origin: 'https://evil.attacker', cookie: guestUser.cookies },
    });
    expect(evilWsRes.status).toBe(403);

    // 3. Guest joins, receives reconnectToken, then reconnects while old socket is still half-open
    const wsGuest1Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`, {
      headers: { upgrade: 'websocket', origin: MIRROR_ORIGIN, cookie: guestUser.cookies },
    });
    expect(wsGuest1Res.status).toBe(101);
    const guest1 = new WsRecorder(wsGuest1Res.webSocket!);
    openSockets.push(guest1);
    guest1.sendRaw(JSON.stringify({ t: 'hello', role: 'guest', name: '镜像队友' }));
    const g1Welcome = JSON.parse(
      (await guest1.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; reconnectToken: string };
    expect(g1Welcome.reconnectToken).toBeTruthy();

    const wsGuest2Res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${created.code}&proto=sandstorm`, {
      headers: { upgrade: 'websocket', origin: MIRROR_ORIGIN, cookie: guestUser.cookies },
    });
    expect(wsGuest2Res.status).toBe(101);
    const guest2 = new WsRecorder(wsGuest2Res.webSocket!);
    openSockets.push(guest2);
    guest2.sendRaw(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: '镜像队友',
        reconnectToken: g1Welcome.reconnectToken,
      }),
    );
    const g2Welcome = JSON.parse(
      (await guest2.waitForFrame((f) => f.includes('"t":"welcome"'))).slice(2),
    ) as { id: number; rejoined: boolean };
    expect(g2Welcome.id).toBe(g1Welcome.id);
    expect(g2Welcome.rejoined).toBe(true);

    // 4. Nested { t: 'ev', ev: [...] } frame updates brokenDestructibles & zombieState in DO
    hostWs.sendRaw(
      '*|' +
        JSON.stringify({
          t: 'ev',
          ev: [
            { t: 'breakable_break', id: 'dust_crate_9' },
            { t: 'zombie_infect', pid: g2Welcome.id },
          ],
        }),
    );
    await guest2.waitForFrame((f) => f.includes('dust_crate_9'));
    const stub = (env as unknown as AppBindings).ARENA_ROOM.getByName(`room:${created.code}`);
    const statusJson = (await (await stub.fetch('https://arena.internal/status')).json()) as {
      brokenDestructibles: string[];
      zombieState: { infectedPids: number[] };
      hostUserId: string;
      activeUserIds: string[];
    };
    expect(statusJson.brokenDestructibles).toContain('dust_crate_9');
    expect(statusJson.zombieState.infectedPids).toContain(g2Welcome.id);
    expect(statusJson.hostUserId).toBe(hostUser.user.id);
    expect(statusJson.activeUserIds).toContain(guestUser.user.id);
  });

  it('returns CSRF_INVALID + X-Travel-Csrf-Error: 1 on CSRF mismatch, normalizes ::ffff: IPv4-mapped IPv6, and supports CloudFront viewer verification + mirror WebAuthn rpID', async () => {
    const user = await registerUser('csrf_user', '校验用户');

    // Missing CSRF header -> 403 with machine-readable code & header
    const badCsrf = await SELF.fetch(`${ORIGIN}/api/account/profile`, {
      method: 'PATCH',
      headers: {
        origin: ORIGIN,
        cookie: user.cookies,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ displayName: '改名失败' }),
    });
    expect(badCsrf.status).toBe(403);
    expect(badCsrf.headers.get('x-travel-csrf-error')).toBe('1');
    const badCsrfJson = (await badCsrf.json()) as { code?: string };
    expect(badCsrfJson.code).toBe('CSRF_INVALID');

    // ::ffff: normalization
    expect(normalizeIp('::ffff:203.0.113.5')).toBe('203.0.113.5');
    expect(normalizeIp('::FFFF:198.51.100.7')).toBe('198.51.100.7');

    // CloudFront viewer address verification & shared mirror fallback
    const secret = 'cf-origin-verify-secret-0123456789';
    const verifiedReq = new Request(`${ORIGIN}/api/account/me`, {
      headers: {
        origin: MIRROR_ORIGIN,
        'CF-Connecting-IP': '13.32.10.20',
        'X-CloudFront-Origin-Verify': secret,
        'CloudFront-Viewer-Address': '203.0.113.88:54321',
      },
    });
    const verifiedAddr = await resolveClientAddress(verifiedReq, {
      CLOUDFRONT_ORIGIN_VERIFY: secret,
    });
    expect(verifiedAddr).toEqual({
      address: '203.0.113.88',
      addressSource: 'cloudfront-viewer',
      isSharedMirrorEgress: false,
    });

    const unverifiedMirrorReq = new Request(`${ORIGIN}/api/account/me`, {
      headers: {
        origin: MIRROR_ORIGIN,
        'CF-Connecting-IP': '13.32.10.20',
        'CloudFront-Viewer-Address': '1.2.3.4:1111',
      },
    });
    const mirrorAddr = await resolveClientAddress(unverifiedMirrorReq, {
      CLOUDFRONT_ORIGIN_VERIFY: secret,
    });
    expect(mirrorAddr).toMatchObject({address: '13.32.10.20', isSharedMirrorEgress: false, addressSource: 'signed-proxy'});
    const binding = { ...env, CLOUDFRONT_ORIGIN_VERIFY: secret } as unknown as AppBindings;
    for (const header of ['X-Forwarded-Host', 'X-Amz-Cf-Id']) {
      const direct = new Request(unverifiedMirrorReq);
      direct.headers.set(header, new URL(MIRROR_ORIGIN).hostname);
      expect((await resolveClientAddress(direct, binding)).isSharedMirrorEgress).toBe(false);
      expect((await resolveWebAuthnConfig(direct, binding)).expectedOrigin).not.toBe(MIRROR_ORIGIN);
    }
    const verified = new Request(unverifiedMirrorReq);
    verified.headers.set('X-CloudFront-Origin-Verify', secret);
    const mirrorWebAuthn = await resolveWebAuthnConfig(verified, binding);
    expect(mirrorWebAuthn.rpID).toBe('cn.lvtushouji.dpdns.org');
    expect(mirrorWebAuthn.expectedOrigin).toBe(MIRROR_ORIGIN);
  });

  it('prevents remote per-username login lockout DoS and enforces P2P Trickle ICE optimistic CAS + iceServers', async () => {
    const victim = await registerUser('lockout_victim', '正常玩家', '198.51.100.11');

    // Attacker IP hammers wrong passwords for victim's username (10 failures)
    for (let i = 0; i < 10; i += 1) {
      const failRes = await SELF.fetch(`${ORIGIN}/api/account/login`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'CF-Connecting-IP': '203.0.113.99',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'lockout_victim', password: 'WrongPassword123!' }),
      });
      expect([401, 429]).toContain(failRes.status);
    }

    // Legitimate user from their own IP can STILL log in cleanly (composite ip+username key!)
    const legitLogin = await SELF.fetch(`${ORIGIN}/api/account/login`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': victim.ip,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'lockout_victim', password: 'NetBackendFixPassword2026!' }),
    });
    expect(legitLogin.status).toBe(200);

    // P2P signaling returns iceServers and preserves all concurrent ICE candidates via CAS
    const peerUser = await registerUser('p2p_peer', '直传接收方', '198.51.100.12');
    const createP2p = await SELF.fetch(`${ORIGIN}/api/p2p/sessions`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: victim.cookies,
        'x-travel-csrf': victim.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ offer: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' } }),
    });
    expect(createP2p.status).toBe(201);
    const createdP2p = (await createP2p.json()) as {
      code: string;
      iceServers?: Array<{ urls: string | string[] }>;
    };
    expect(Array.isArray(createdP2p.iceServers)).toBe(true);
    expect(createdP2p.iceServers!.length).toBeGreaterThan(0);

    const iceResults = await Promise.all(
      [1, 2, 3, 4].map((idx) =>
        SELF.fetch(`${ORIGIN}/api/p2p/sessions/${createdP2p.code}/signal`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: victim.cookies,
            'x-travel-csrf': victim.csrfToken,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            candidate: { candidate: `candidate:${idx} 1 udp 1 192.0.2.${idx} 12345 typ host` },
          }),
        }),
      ),
    );
    expect(iceResults.every((r) => r.status === 200)).toBe(true);

    const joinP2p = await SELF.fetch(`${ORIGIN}/api/p2p/sessions/${createdP2p.code}/join`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: peerUser.cookies,
        'x-travel-csrf': peerUser.csrfToken,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(joinP2p.status).toBe(200);
    const joinedP2p = (await joinP2p.json()) as { iceServers?: unknown[] };
    expect(Array.isArray(joinedP2p.iceServers)).toBe(true);

    const pollP2p = await SELF.fetch(`${ORIGIN}/api/p2p/sessions/${createdP2p.code}/signal`, {
      headers: { cookie: peerUser.cookies },
    });
    expect(pollP2p.status).toBe(200);
    const pollJson = (await pollP2p.json()) as { candidatesA: string[] };
    expect(pollJson.candidatesA).toHaveLength(4);
  });

  it('enforces weekly parkour upper timing bound, escapes SQL LIKE wildcards in admin logs, and records global API error logs', async () => {
    // 1. SQL LIKE wildcard escaping
    expect(escapeSqlLikePattern('100%_test\\x')).toBe('100\\%\\_test\\\\x');

    // 2. Weekly parkour upper timing window blocks fabricated fast run after long idle wait
    const runner = await registerUser('wk_upper_runner', '周赛校验员');
    const curRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/current`, {
      headers: { cookie: runner.cookies },
    });
    const curBody = (await curRes.json()) as { event: WeeklyEventRecord };
    const startRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/start`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: runner.cookies,
        'x-travel-csrf': runner.csrfToken,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as WeeklyRunStartResponse;
    // Simulate waiting 10 minutes then claiming a 20s clear
    await env.DB.prepare('UPDATE sandstorm_weekly_runs SET started_at_ms = ? WHERE id = ?')
      .bind(Date.now() - 600_000, started.runId)
      .run();
    const expectedCp = curBody.event.rules.expectedCheckpoints;
    const splits = Array.from({ length: expectedCp }, (_, i) =>
      i === expectedCp - 1 ? 20_000 : Math.round(((i + 1) / expectedCp) * 20_000),
    );
    const submitRes = await SELF.fetch(`${ORIGIN}/api/sandstorm/weekly/submit`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: runner.cookies,
        'x-travel-csrf': runner.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        runToken: started.runToken,
        reportedTimeMs: 20_000,
        splitsMs: splits,
        checkpointsUsed: expectedCp,
        peakSpeed: 500,
      }),
    });
    expect(submitRes.status).toBe(400);

    // 3. Global API logging + filtered log export
    const admin = await setupAdmin();
    const logsRes = await SELF.fetch(`${ORIGIN}/api/admin/logs?category=sandstorm&level=warn`, {
      headers: { cookie: admin.cookies },
    });
    expect(logsRes.status).toBe(200);
    const logsBody = (await logsRes.json()) as { items: Array<{ category: string; level: string }> };
    expect(logsBody.items.some((i) => i.category === 'sandstorm' && i.level === 'warn')).toBe(true);

    const exportRes = await SELF.fetch(
      `${ORIGIN}/api/admin/logs/export?category=sandstorm&level=warn`,
      { headers: { cookie: admin.cookies } },
    );
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      count: number;
      logs: Array<{ category: string; level: string }>;
    };
    expect(exported.count).toBeGreaterThan(0);
    expect(exported.logs.every((i) => i.category === 'sandstorm' && i.level === 'warn')).toBe(true);
  });
});
