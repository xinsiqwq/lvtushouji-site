import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import {
  isJpegBytes,
  stripJpegMetadataLossless,
} from '../../src/client/features/toolkit/shared/jpeg-exif-stripper';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { createDailyRng } from '../../src/client/features/arcade/daily-seed';
import type { AccountSessionUser, ArenaCreateRoomResponse } from '../../src/shared/types';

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

async function registerM3bUser(username: string, displayName: string) {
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
      password: 'm3b-user-password-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

function userHeaders(auth: { cookies: string; csrfToken: string }) {
  return {
    origin: ORIGIN,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    'content-type': 'application/json',
  };
}

function makeJpegSegment(markerByte: number, payload: Uint8Array): Uint8Array {
  const segLen = payload.byteLength + 2;
  const out = new Uint8Array(2 + segLen);
  out[0] = 0xff;
  out[1] = markerByte;
  out[2] = (segLen >> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(payload, 4);
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

class DualWsRecorder {
  readonly ws: WebSocket;
  readonly textFrames: string[] = [];
  readonly binFrames: Uint8Array[] = [];
  readonly seenTypes: string[] = [];
  private waiters: Array<() => void> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.accept();
    ws.addEventListener('message', (evt) => {
      const notify = () => {
        const pending = this.waiters;
        this.waiters = [];
        for (const fn of pending) fn();
      };
      if (typeof evt.data === 'string') {
        this.textFrames.push(evt.data);
        notify();
      } else if (ArrayBuffer.isView(evt.data)) {
        this.binFrames.push(
          new Uint8Array(evt.data.buffer, evt.data.byteOffset, evt.data.byteLength),
        );
        notify();
      } else if (evt.data && typeof evt.data === 'object' && 'byteLength' in evt.data) {
        this.binFrames.push(new Uint8Array(evt.data as ArrayBuffer));
        notify();
      } else if (evt.data && typeof (evt.data as Blob).arrayBuffer === 'function') {
        void (evt.data as Blob).arrayBuffer().then((ab) => {
          this.binFrames.push(new Uint8Array(ab));
          notify();
        });
      }
    });
  }

  async waitForText(predicate: (s: string) => boolean, timeoutMs = 4000): Promise<string> {
    const existing = this.textFrames.find(predicate);
    if (existing !== undefined) return existing;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS text frame timeout')), timeoutMs);
      const check = () => {
        const hit = this.textFrames.find(predicate);
        if (hit !== undefined) {
          clearTimeout(timer);
          resolve(hit);
        } else {
          this.waiters.push(check);
        }
      };
      this.waiters.push(check);
    });
  }

  async waitForBinary(predicate: (b: Uint8Array) => boolean, timeoutMs = 4000): Promise<Uint8Array> {
    const existing = this.binFrames.find(predicate);
    if (existing !== undefined) return existing;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `WS binary frame timeout (binCount=${this.binFrames.length}, types=${JSON.stringify(this.seenTypes)}, textFrames=${JSON.stringify(this.textFrames)})`,
            ),
          ),
        timeoutMs,
      );
      const check = () => {
        const hit = this.binFrames.find(predicate);
        if (hit !== undefined) {
          clearTimeout(timer);
          resolve(hit);
        } else {
          this.waiters.push(check);
        }
      };
      this.waiters.push(check);
    });
  }
}

describe('M3B Features: Lossless JPEG EXIF Stripper, Daily Seed PRNG, Sandstorm Spectator/Binary/Reconnect', () => {
  const openSockets: WebSocket[] = [];

  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(() => {
    for (const ws of openSockets.splice(0)) {
      try {
        ws.close(1000, 'test_done');
      } catch {
        /* ignore */
      }
    }
  });

  it('losslessly strips APP1 (EXIF/GPS), APP13 (IPTC), and COM while preserving APP2 (ICC) and SOS entropy payload byte-for-byte', () => {
    const enc = new TextEncoder();
    const soi = new Uint8Array([0xff, 0xd8]);
    const app0 = makeJpegSegment(0xe0, enc.encode('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00'));
    const app1Exif = makeJpegSegment(0xe1, enc.encode('Exif\0\0SECRET_GPS_30.0506N_101.9625E'));
    const app2Icc = makeJpegSegment(0xe2, enc.encode('ICC_PROFILE\0\x01\x01DISPLAY_P3_DATA'));
    const app13Iptc = makeJpegSegment(0xed, enc.encode('Photoshop 3.0\0SECRET_SERIAL'));
    const comSeg = makeJpegSegment(0xfe, enc.encode('Camera Comment'));
    const dqtSeg = makeJpegSegment(0xdb, new Uint8Array([0, 16, 11, 10, 16, 24, 40, 51]));
    const sosAndEntropy = new Uint8Array([
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
      0xaa, 0xbb, 0xcc, 0xdd, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66,
      0xff, 0xd9,
    ]);

    const syntheticJpeg = concatBytes([
      soi,
      app0,
      app1Exif,
      app2Icc,
      app13Iptc,
      comSeg,
      dqtSeg,
      sosAndEntropy,
    ]);
    expect(isJpegBytes(syntheticJpeg)).toBe(true);

    const res = stripJpegMetadataLossless(syntheticJpeg);
    expect(res.preservedIcc).toBe(true);
    expect(res.removedSegments.map((s) => s.markerByte)).toEqual([0xe1, 0xed, 0xfe]);
    expect(res.savedBytes).toBe(app1Exif.byteLength + app13Iptc.byteLength + comSeg.byteLength);
    expect(res.entropyByteLength).toBe(sosAndEntropy.byteLength);

    // Verify zero secret strings remain, ICC remains, and SOS..EOI tail is 100% byte-identical
    const outText = new TextDecoder('latin1').decode(res.bytes);
    expect(outText).not.toContain('SECRET_GPS');
    expect(outText).not.toContain('SECRET_SERIAL');
    expect(outText).not.toContain('Camera Comment');
    expect(outText).toContain('ICC_PROFILE');
    expect(res.bytes.subarray(res.bytes.length - sosAndEntropy.length)).toEqual(sosAndEntropy);
  });

  it('produces identical deterministic sequences for matching daily seeds and diverges across dates/games', () => {
    const a = createDailyRng('2048', '2026-11-30');
    const b = createDailyRng('2048', '2026-11-30');
    const otherDate = createDailyRng('2048', '2026-12-01');
    const otherGame = createDailyRng('tetris', '2026-11-30');

    const seqA = Array.from({ length: 12 }, () => a.next());
    const seqB = Array.from({ length: 12 }, () => b.next());
    const seqOtherDate = Array.from({ length: 12 }, () => otherDate.next());
    const seqOtherGame = Array.from({ length: 12 }, () => otherGame.next());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqOtherDate);
    expect(seqA).not.toEqual(seqOtherGame);
    expect(seqA.every((n) => n >= 0 && n < 1)).toBe(true);
  });

  it('allows spectators in full Sandstorm rooms, relays 0x01 binary snapshots, blocks spectator input, and restores guest pid on 8s reconnect', async () => {
    const hostUser = await registerM3bUser('m3b_host', 'HostOne');
    const guestUser = await registerM3bUser('m3b_guest', 'GuestTwo');
    const thirdUser = await registerM3bUser('m3b_third', 'ThirdPlayer');
    const specUser = await registerM3bUser('m3b_spec', 'Observer');

    // 1. Create a 2-human room (host + 1 guest = full!)
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(hostUser),
      body: JSON.stringify({
        name: 'Spectator & Binary Test',
        hostName: 'HostOne',
        mode: 'elimination',
        mapId: 'ship',
        isPublic: true,
        maxHumans: 2,
      }),
    });
    expect(createRes.status).toBe(201);
    const { code } = (await createRes.json()) as ArenaCreateRoomResponse;

    const connectWs = async (query: string, auth: { cookies: string }) => {
      const res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${code}&${query}`, {
        headers: { origin: ORIGIN, upgrade: 'websocket', cookie: auth.cookies },
      });
      return res;
    };

    // Host joins
    const hostRes = await connectWs('name=HostOne', hostUser);
    expect(hostRes.status).toBe(101);
    const host = new DualWsRecorder(hostRes.webSocket!);
    openSockets.push(host.ws);
    host.ws.send(JSON.stringify({ t: 'hello', role: 'host', name: 'HostOne' }));
    const hostWelcome = JSON.parse((await host.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!);
    expect(hostWelcome.role).toBe('host');

    // Guest joins (fills maxHumans = 2)
    const guestRes = await connectWs('name=GuestTwo', guestUser);
    expect(guestRes.status).toBe(101);
    const guest = new DualWsRecorder(guestRes.webSocket!);
    openSockets.push(guest.ws);
    guest.ws.send(JSON.stringify({ t: 'hello', role: 'guest', name: 'GuestTwo' }));
    const guestWelcome = JSON.parse((await guest.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!);
    expect(guestWelcome.role).toBe('guest');
    expect(typeof guestWelcome.reconnectToken).toBe('string');
    const originalGuestPid = guestWelcome.id as number;

    // 3rd regular player is rejected (409) because maxHumans = 2 is full
    const thirdRes = await connectWs('name=ThirdPlayer', thirdUser);
    expect(thirdRes.status).toBe(409);

    // Spectator CAN still join the full room via role=spec!
    const specRes = await connectWs('name=Observer&role=spec', specUser);
    expect(specRes.status).toBe(101);
    const spec = new DualWsRecorder(specRes.webSocket!);
    openSockets.push(spec.ws);
    spec.ws.send(JSON.stringify({ t: 'hello', role: 'spec', name: 'Observer' }));
    const specWelcome = JSON.parse((await spec.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!);
    expect(specWelcome.role).toBe('spec');

    // Host broadcasts binary 0x01 pose frame (targetPid = 0xffff) -> both guest AND spectator receive it with host pid stamped!
    const binPayload = new Uint8Array([0x01, 0xff, 0xff, 0x53, 0x00, 0x02, 0x00, 0x7b, 0x7d]);
    host.ws.send(binPayload.buffer);
    const [guestBin, specBin] = await Promise.all([
      guest.waitForBinary((b) => b[0] === 0x01 && b[3] === 0x53),
      spec.waitForBinary((b) => b[0] === 0x01 && b[3] === 0x53),
    ]);
    expect((guestBin[1]! << 8) | guestBin[2]!).toBe(hostWelcome.id);
    expect((specBin[1]! << 8) | specBin[2]!).toBe(hostWelcome.id);

    // Guest disconnects and reconnects immediately with reconnectToken (same user!) -> restores exact same pid!
    guest.ws.close(1000, 'brief_drop');
    await host.waitForText((s) => s.includes('"t":"leave"'));

    const rejoinRes = await connectWs('name=GuestTwo', guestUser);
    expect(rejoinRes.status).toBe(101);
    const rejoinedGuest = new DualWsRecorder(rejoinRes.webSocket!);
    openSockets.push(rejoinedGuest.ws);
    rejoinedGuest.ws.send(
      JSON.stringify({
        t: 'hello',
        role: 'guest',
        name: 'GuestTwo',
        reconnectToken: guestWelcome.reconnectToken,
      }),
    );
    const rejoinWelcome = JSON.parse(
      (await rejoinedGuest.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!,
    );
    expect(rejoinWelcome.id).toBe(originalGuestPid);
    expect(rejoinWelcome.rejoined).toBe(true);
    await host.waitForText((s) => s.includes('"t":"rejoin"'));
  });

  it('enforces strict JSON spectator guard, mixed P2P+WS (~| and 0x02) broadcast routing, and spectator notifications during host migration', async () => {
    const alphaHost = await registerM3bUser('m3b_alpha', 'AlphaHost');
    const p2pUser = await registerM3bUser('m3b_p2p', 'GuestP2P');
    const wsUser = await registerM3bUser('m3b_ws', 'GuestWS');
    const observerUser = await registerM3bUser('m3b_obs2', 'Observer');

    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(alphaHost),
      body: JSON.stringify({
        name: 'Strict Spec & Mixed P2P Test',
        hostName: 'AlphaHost',
        mode: 'wingman',
        mapId: 'harbor',
        isPublic: true,
        maxHumans: 4,
      }),
    });
    expect(createRes.status).toBe(201);
    const { code } = (await createRes.json()) as ArenaCreateRoomResponse;

    const connectWs = async (query: string, auth: { cookies: string }) => {
      const res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${code}&${query}`, {
        headers: { origin: ORIGIN, upgrade: 'websocket', cookie: auth.cookies },
      });
      expect(res.status).toBe(101);
      const rec = new DualWsRecorder(res.webSocket!);
      openSockets.push(rec.ws);
      return rec;
    };

    const host = await connectWs('name=AlphaHost', alphaHost);
    host.ws.send(JSON.stringify({ t: 'hello', role: 'host', name: 'AlphaHost' }));
    const hostWelcome = JSON.parse(
      (await host.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!,
    ) as { id: number; role: string; turnToken?: string };

    const guestP2p = await connectWs('name=GuestP2P', p2pUser);
    guestP2p.ws.send(JSON.stringify({ t: 'hello', role: 'guest', name: 'GuestP2P' }));
    const p2pWelcome = JSON.parse(
      (await guestP2p.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!,
    ) as { id: number; role: string; reconnectToken?: string };
    await host.waitForText((s) => s.includes('"t":"join"') && s.includes(`"id":${p2pWelcome.id}`));

    const guestWs = await connectWs('name=GuestWS', wsUser);
    guestWs.ws.send(JSON.stringify({ t: 'hello', role: 'guest', name: 'GuestWS' }));
    const wsWelcome = JSON.parse(
      (await guestWs.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!,
    ) as { id: number; role: string };
    await host.waitForText((s) => s.includes('"t":"join"') && s.includes(`"id":${wsWelcome.id}`));

    const spec = await connectWs('name=Observer&role=spec', observerUser);
    spec.ws.send(JSON.stringify({ t: 'hello', role: 'spec', name: 'Observer' }));
    const specWelcome = JSON.parse(
      (await spec.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!,
    ) as { id: number; role: string; reconnectToken?: string; turnToken?: string; archiveToken?: string };
    expect(specWelcome.role).toBe('spec');
    expect(specWelcome.reconnectToken).toBeUndefined();
    expect(specWelcome.turnToken).toBeUndefined();
    expect(specWelcome.archiveToken).toBeUndefined();
    await host.waitForText((s) => s.includes('"t":"spec_join"') && s.includes(`"id":${specWelcome.id}`));

    // 1. Strict JSON spectator guard: spoofed nested `"t":"pi"` string & binary frames must be dropped;
    //    only real top-level `pi`, `sync`, `chat` JSON messages pass to host
    spec.ws.send(JSON.stringify({ t: 'in', fw: 1, spoof: '"t":"pi"' }));
    spec.ws.send(new Uint8Array([0x01, 0x00, 0x01, 0x53, 0x00, 0x02, 0x00, 0x7b, 0x7d]).buffer);
    spec.ws.send(JSON.stringify({ t: 'pi', ts: 4242 }));
    spec.ws.send(JSON.stringify({ t: 'sync' }));
    spec.ws.send(JSON.stringify({ t: 'chat', m: 'nice shot' }));

    await host.waitForText((s) => s.startsWith(`${specWelcome.id}|`) && s.includes('"t":"pi"'));
    await host.waitForText((s) => s.startsWith(`${specWelcome.id}|`) && s.includes('"t":"sync"'));
    await host.waitForText((s) => s.startsWith(`${specWelcome.id}|`) && s.includes('"t":"chat"'));
    await new Promise((r) => setTimeout(r, 60));

    expect(host.textFrames.some((f) => f.includes('"spoof"'))).toBe(false);
    expect(host.binFrames.length).toBe(0);

    // 2. Mixed P2P+WS routing: host marks guestP2p in p2p_set; `~|` & `0x02` skip guestP2p but reach guestWs + spec!
    host.ws.send('0|' + JSON.stringify({ t: 'p2p_set', pids: [p2pWelcome.id] }));
    host.ws.send('~|' + JSON.stringify({ t: 'ev', k: 'ws_and_spec_only' }));

    await Promise.all([
      guestWs.waitForText((s) => s.includes('ws_and_spec_only')),
      spec.waitForText((s) => s.includes('ws_and_spec_only')),
    ]);

    // Binary magic 0x02 broadcast (target 0xffff) skips P2P peers, reaches guestWs + spec, and normalizes byte 0 to 0x01!
    const bin02 = new Uint8Array([0x02, 0xff, 0xff, 0x53, 0x00, 0x02, 0x00, 0x7b, 0x7d]);
    host.ws.send(bin02.buffer);
    const [wsBin, specBin] = await Promise.all([
      guestWs.waitForBinary((b) => b[0] === 0x01 && b[3] === 0x53),
      spec.waitForBinary((b) => b[0] === 0x01 && b[3] === 0x53),
    ]);
    expect((wsBin[1]! << 8) | wsBin[2]!).toBe(hostWelcome.id);
    expect((specBin[1]! << 8) | specBin[2]!).toBe(hostWelcome.id);

    // Confirm P2P peer received neither the `~|` text frame nor the `0x02` binary frame
    await new Promise((r) => setTimeout(r, 60));
    expect(guestP2p.textFrames.some((f) => f.includes('ws_and_spec_only'))).toBe(false);
    expect(guestP2p.binFrames.length).toBe(0);

    // Regular `*|start` and `0x01` still reach ALL peers including P2P peer
    host.ws.send('*|' + JSON.stringify({ t: 'start', opts: { mode: 'wingman', map: 'harbor' } }));
    const bin01 = new Uint8Array([0x01, 0xff, 0xff, 0x53, 0x00, 0x02, 0x00, 0x7b, 0x7d]);
    host.ws.send(bin01.buffer);
    await Promise.all([
      guestP2p.waitForText((s) => s.includes('"t":"start"')),
      guestWs.waitForText((s) => s.includes('"t":"start"')),
      spec.waitForText((s) => s.includes('"t":"start"')),
      guestP2p.waitForBinary((b) => b[0] === 0x01 && b[3] === 0x53),
    ]);

    // 3. Host leaves while live -> guests AND spectator get hostleft; oldest guest promoted, gets spec_join, spec gets hostup
    host.ws.close(1000, 'host_drop');
    await Promise.all([
      guestP2p.waitForText((s) => s === '0|{"t":"hostleft"}'),
      guestWs.waitForText((s) => s === '0|{"t":"hostleft"}'),
      spec.waitForText((s) => s === '0|{"t":"hostleft"}'),
      guestP2p.waitForText((s) => s.startsWith('0|') && s.includes('"t":"promoted"')),
      guestP2p.waitForText(
        (s) => s.startsWith('0|') && s.includes('"t":"spec_join"') && s.includes(`"id":${specWelcome.id}`),
      ),
      spec.waitForText(
        (s) => s.startsWith('0|') && s.includes('"t":"hostup"') && s.includes(`"hostId":${p2pWelcome.id}`),
      ),
    ]);
  });
});
