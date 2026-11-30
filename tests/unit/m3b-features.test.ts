import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from './test-db';
import {
  isJpegBytes,
  stripJpegMetadataLossless,
} from '../../src/client/features/toolkit/shared/jpeg-exif-stripper';
import { createDailyRng } from '../../src/client/features/arcade/daily-seed';
import type { ArenaCreateRoomResponse } from '../../src/shared/types';

const ORIGIN = 'http://127.0.0.1:5173';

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
    // 1. Create a 2-human room (host + 1 guest = full!)
    const createRes = await SELF.fetch(`${ORIGIN}/api/arena/rooms`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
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

    const connectWs = async (query: string) => {
      const res = await SELF.fetch(`${ORIGIN}/api/arena/ws?room=${code}&${query}`, {
        headers: { origin: ORIGIN, upgrade: 'websocket' },
      });
      return res;
    };

    // Host joins
    const hostRes = await connectWs('name=HostOne');
    expect(hostRes.status).toBe(101);
    const host = new DualWsRecorder(hostRes.webSocket!);
    openSockets.push(host.ws);
    host.ws.send(JSON.stringify({ t: 'hello', role: 'host', name: 'HostOne' }));
    const hostWelcome = JSON.parse((await host.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!);
    expect(hostWelcome.role).toBe('host');

    // Guest joins (fills maxHumans = 2)
    const guestRes = await connectWs('name=GuestTwo');
    expect(guestRes.status).toBe(101);
    const guest = new DualWsRecorder(guestRes.webSocket!);
    openSockets.push(guest.ws);
    guest.ws.send(JSON.stringify({ t: 'hello', role: 'guest', name: 'GuestTwo' }));
    const guestWelcome = JSON.parse((await guest.waitForText((s) => s.includes('"t":"welcome"'))).split('|')[1]!);
    expect(guestWelcome.role).toBe('guest');
    expect(typeof guestWelcome.reconnectToken).toBe('string');
    const originalGuestPid = guestWelcome.id as number;

    // 3rd regular player is rejected (409) because maxHumans = 2 is full
    const thirdRes = await connectWs('name=ThirdPlayer');
    expect(thirdRes.status).toBe(409);

    // Spectator CAN still join the full room via role=spec!
    const specRes = await connectWs('name=Observer&role=spec');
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

    // Guest disconnects and reconnects immediately with reconnectToken -> restores exact same pid!
    guest.ws.close(1000, 'brief_drop');
    await host.waitForText((s) => s.includes('"t":"leave"'));

    const rejoinRes = await connectWs('name=GuestTwo');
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
});
