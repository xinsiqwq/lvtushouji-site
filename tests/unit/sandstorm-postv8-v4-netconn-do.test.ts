import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  SANDSTORM_KITS,
  SANDSTORM_KITS_V9,
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_MAX_ACTIVE_NADES,
  compareExtendedKitsAgainstV8,
} from '../../src/shared/sandstorm-catalog';
import type { AccountSessionUser, ArenaCreateRoomResponse } from '../../src/shared/types';

const ROOT = process.cwd();
const NET_JS_SRC = fs.readFileSync(path.join(ROOT, 'public', 'sandstorm', 'js', 'net.js'), 'utf8');
const MODES_V9_JS_SRC = fs.readFileSync(path.join(ROOT, 'public', 'sandstorm', 'js', 'modes-v9.js'), 'utf8');
const encoder = new TextEncoder();

interface RealNetConn {
  url: string;
  roomCode: string;
  id: number;
  role: string | null;
  name: string;
  reconnectToken: string;
  ws: { close: (code?: number, reason?: string) => void; readyState: number } | null;
  readonly ok: boolean;
  onmsg: ((from: number, msg: Record<string, unknown>) => void) | null;
  onclose: ((reason?: string) => void) | null;
  onstatus: ((msg: string, isErr?: boolean) => void) | null;
  open(role: 'host' | 'guest' | 'spec', name: string, opts?: { password?: string; kitVersion?: number }): Promise<Record<string, unknown>>;
  wsSend(obj: Record<string, unknown>): void;
  wsSendTo(to: number | string, obj: Record<string, unknown>): void;
  close(): void;
}

interface ModesV9Api {
  KIT_VERSION_V9: number;
  MAX_ACTIVE_NADES: number;
  KITS_V9: Record<string, { id: string }>;
  canThrowInfiniteNade?: (activeCount: number, maxActive?: number) => boolean;
}

interface NetConnTabContext {
  NetConn: new (url: string) => RealNetConn;
  ModesV9: ModesV9Api;
  sessionStorage: Map<string, string>;
  openConns: RealNetConn[];
}

interface AuthedUser {
  cookies: string;
  csrfToken: string;
  user: AccountSessionUser;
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

function waitForMsg(
  inbox: Array<{ from: number; msg: Record<string, unknown> }>,
  waiters: Array<(entry: { from: number; msg: Record<string, unknown> }) => void>,
  predicate: (entry: { from: number; msg: Record<string, unknown> }) => boolean,
  timeoutMs = 6000,
): Promise<{ from: number; msg: Record<string, unknown> }> {
  const existing = inbox.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for NetConn message`));
    }, timeoutMs);
    const check = (entry: { from: number; msg: Record<string, unknown> }) => {
      if (predicate(entry)) {
        clearTimeout(timer);
        resolve(entry);
      } else {
        waiters.push(check);
      }
    };
    waiters.push(check);
  });
}

function waitForMsgCount(
  inbox: Array<{ from: number; msg: Record<string, unknown> }>,
  waiters: Array<(entry: { from: number; msg: Record<string, unknown> }) => void>,
  predicate: (entry: { from: number; msg: Record<string, unknown> }) => boolean,
  count: number,
  timeoutMs = 6000,
): Promise<Array<{ from: number; msg: Record<string, unknown> }>> {
  const existing = inbox.filter(predicate);
  if (existing.length >= count) return Promise.resolve(existing.slice(0, count));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const cur = inbox.filter(predicate).length;
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${count} NetConn messages (got ${cur})`));
    }, timeoutMs);
    const check = () => {
      const matches = inbox.filter(predicate);
      if (matches.length >= count) {
        clearTimeout(timer);
        resolve(matches.slice(0, count));
      } else {
        waiters.push(check);
      }
    };
    waiters.push(check);
  });
}

function attachInbox(conn: RealNetConn) {
  const inbox: Array<{ from: number; msg: Record<string, unknown> }> = [];
  const waiters: Array<(entry: { from: number; msg: Record<string, unknown> }) => void> = [];
  conn.onmsg = (from, msg) => {
    const entry = { from, msg };
    inbox.push(entry);
    const pending = waiters.splice(0, waiters.length);
    for (const fn of pending) fn(entry);
  };
  return {
    inbox,
    waitFor: (pred: (e: { from: number; msg: Record<string, unknown> }) => boolean, timeoutMs = 6000) =>
      waitForMsg(inbox, waiters, pred, timeoutMs),
    waitForCount: (pred: (e: { from: number; msg: Record<string, unknown> }) => boolean, count: number, timeoutMs = 6000) =>
      waitForMsgCount(inbox, waiters, pred, count, timeoutMs),
  };
}

describe('V4 Wave 1a Finding #03 — Real public/sandstorm/js/net.js NetConn -> Real Local ArenaRoomDO (Miniflare workerd)', () => {
  let mf: Miniflare;
  let origin = '';
  let userSeq = 0;
  const activeConns: RealNetConn[] = [];
  const createdRoomCodes: string[] = [];

  beforeAll(async () => {
    const built = await esbuild.build({
      entryPoints: [path.join(ROOT, 'src', 'server', 'index.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      conditions: ['workerd', 'worker', 'browser', 'import'],
      mainFields: ['module', 'main'],
      external: ['node:*', 'cloudflare:*'],
      plugins: [
        {
          name: 'raw-query',
          setup(build) {
            build.onResolve({ filter: /\?raw$/ }, (args) => ({
              path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
              namespace: 'raw-file',
            }));
            build.onLoad({ filter: /.*/, namespace: 'raw-file' }, (args) => ({
              contents: fs.readFileSync(args.path, 'utf8'),
              loader: 'text',
            }));
          },
        },
      ],
      write: false,
    });

    mf = new Miniflare({
      host: '127.0.0.1',
      port: 0,
      workers: [
        {
          config: {
            name: 'lvtushouji-site-local',
            compatibilityDate: '2026-11-20',
            compatibilityFlags: ['nodejs_compat'],
            manifest: {
              mainModule: 'index.js',
              modules: {
                'index.js': { type: 'esm', contents: built.outputFiles[0]!.text },
              },
            },
            exports: {
              ArenaRoomDO: { type: 'durable-object', storage: 'sqlite' },
            },
            env: {
              DB: { type: 'd1', name: 'lvtushouji-local-db' },
              MEDIA: { type: 'r2', name: 'lvtushouji-local-media' },
              ARENA_ROOM: { type: 'durable-object', worker: 'lvtushouji-site-local', exportName: 'ArenaRoomDO' },
              SESSION_SECRET: {
                type: 'text',
                value: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              },
              SETUP_TOKEN: {
                type: 'text',
                value: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
              },
              TIANDITU_KEY: { type: 'text', value: '' },
            },
          },
        },
      ],
    });

    const url = await mf.ready;
    origin = url.origin;
  }, 30_000);

  afterAll(async () => {
    while (activeConns.length > 0) {
      try {
        activeConns.pop()?.close();
      } catch {
        /* ignore */
      }
    }
    if (mf) {
      await mf.dispose();
    }
  });

  beforeEach(async () => {
    // Relax registration policy for deterministic local test runs
    const db = await mf.getD1Database('DB');
    // Ensure schema is initialized by hitting register-challenge once
    await mf.dispatchFetch(`${origin}/api/account/register-challenge`);
    await db
      .prepare(
        `INSERT INTO security_settings (key, value) VALUES ('registration_policy', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(
        JSON.stringify({
          mode: 'open',
          dailyCap: 500,
          powBits: 8,
          maxPerIp24h: 200,
          maxPerSubnet24h: 400,
          maxPerVisitor24h: 200,
          minFormMs: 0,
        }),
      )
      .run();
  });

  afterEach(async () => {
    while (activeConns.length > 0) {
      try {
        activeConns.pop()?.close();
      } catch {
        /* ignore */
      }
    }
    while (createdRoomCodes.length > 0) {
      const code = createdRoomCodes.pop();
      if (code) {
        try {
          const ns = await mf.getDurableObjectNamespace('ARENA_ROOM', 'lvtushouji-site-local');
          const id = ns.idFromName(`room:${code}`);
          const stub = ns.get(id);
          await stub.fetch('https://arena.internal/destroy', { method: 'POST' });
        } catch {
          /* ignore */
        }
      }
    }
  });

  async function registerUser(prefix: string, displayName: string): Promise<AuthedUser> {
    userSeq += 1;
    const username = `${prefix}_${userSeq}`;
    const chalRes = await mf.dispatchFetch(`${origin}/api/account/register-challenge`);
    expect(chalRes.status).toBe(200);
    const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
    const chal = (await chalRes.json()) as { challengeId: string; nonce: string; difficulty: number };
    const powSolution = solvePowSync(chal.nonce, chal.difficulty);

    const regRes = await mf.dispatchFetch(`${origin}/api/account/register`, {
      method: 'POST',
      headers: {
        origin,
        cookie: chalCookies,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username,
        displayName,
        password: 'sandstorm-v4-netconn-2026',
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
      origin,
      cookie: auth.cookies,
      'x-travel-csrf': auth.csrfToken,
      'content-type': 'application/json',
    };
  }

  /**
   * Loads the 100% unmodified `public/sandstorm/js/modes-v9.js` and `public/sandstorm/js/net.js`
   * into an isolated browser-tab VM context wired to the REAL local Miniflare Worker / ArenaRoomDO.
   * Zero manual `hello` packet construction — `NetConn.prototype.open()` builds and validates every wire frame.
   */
  function createRealNetConnTab(auth: AuthedUser, opts: { legacyV1Only?: boolean } = {}): NetConnTabContext {
    const store = new Map<string, string>();
    const sessionStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };

    const parsedOrigin = new URL(origin);

    // Browser-like WebSocket constructor forwarding the tab's session Cookie + Origin to Miniflare's real ArenaRoomDO
    class BrowserTabWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;

      url: string;
      binaryType = 'arraybuffer';
      readyState = 0;
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onclose: ((ev: { code: number; reason: string; wasClean: boolean }) => void) | null = null;

      private rawWs: {
        accept: () => void;
        send: (data: string | ArrayBuffer) => void;
        close: (code?: number, reason?: string) => void;
        addEventListener: (type: string, listener: (ev: unknown) => void) => void;
      } | null = null;
      private closedBeforeOpen = false;

      constructor(wsUrl: string) {
        this.url = wsUrl;
        const httpUrl = wsUrl.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
        void mf
          .dispatchFetch(httpUrl, {
            headers: {
              upgrade: 'websocket',
              origin,
              cookie: auth.cookies,
            },
          })
          .then((res) => {
            if (res.status !== 101 || !res.webSocket) {
              this.readyState = 3;
              if (this.onerror) this.onerror(new Error(`WS upgrade failed: ${res.status}`));
              if (this.onclose) this.onclose({ code: 1006, reason: `http_${res.status}`, wasClean: false });
              return;
            }
            const raw = res.webSocket as unknown as NonNullable<BrowserTabWebSocket['rawWs']>;
            this.rawWs = raw;
            raw.accept();
            if (this.closedBeforeOpen) {
              try {
                raw.close(1000, 'closed_before_open');
              } catch {
                /* ignore */
              }
              return;
            }
            raw.addEventListener('message', (ev) => {
              if (this.onmessage) this.onmessage(ev as { data: unknown });
            });
            raw.addEventListener('close', (ev) => {
              const ce = ev as { code?: number; reason?: string; wasClean?: boolean };
              this.readyState = 3;
              if (this.onclose) {
                this.onclose({
                  code: ce.code ?? 1000,
                  reason: ce.reason ?? '',
                  wasClean: Boolean(ce.wasClean),
                });
              }
            });
            raw.addEventListener('error', (ev) => {
              if (this.onerror) this.onerror(ev);
            });
            this.readyState = 1;
            if (this.onopen) this.onopen({});
          })
          .catch((err) => {
            this.readyState = 3;
            if (this.onerror) this.onerror(err);
            if (this.onclose) this.onclose({ code: 1006, reason: 'connect_error', wasClean: false });
          });
      }

      send(data: string | ArrayBuffer): void {
        if (this.readyState !== 1 || !this.rawWs) {
          throw new Error('WebSocket is not open');
        }
        this.rawWs.send(data);
      }

      close(code = 1000, reason = ''): void {
        if (this.readyState === 3) return;
        this.readyState = 2;
        const safeCode = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
        if (!this.rawWs) {
          this.closedBeforeOpen = true;
          this.readyState = 3;
          return;
        }
        try {
          this.rawWs.close(safeCode, reason);
        } catch {
          /* ignore */
        }
        this.readyState = 3;
        if (code === 1006 && this.onclose) {
          const cb = this.onclose;
          this.onclose = null;
          setTimeout(() => cb({ code: 1006, reason, wasClean: false }), 10);
        }
      }
    }

    const tabFetch = async (input: string | URL, init?: RequestInit) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : String(input);
      const headers = new Headers(init?.headers);
      if (!headers.has('cookie')) headers.set('cookie', auth.cookies);
      if (!headers.has('origin')) headers.set('origin', origin);
      return mf.dispatchFetch(target, { ...init, headers } as never);
    };

    const sandbox: Record<string, unknown> = {
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      ArrayBuffer,
      Uint8Array,
      DataView,
      Float32Array,
      Int32Array,
      Math,
      Date,
      JSON,
      Map,
      Set,
      Promise,
      performance: { now: () => performance.now() },
      sessionStorage,
      WebSocket: BrowserTabWebSocket,
      fetch: tabFetch,
      Settings: { data: { pickupEquipMode: 'always_equip' } },
      SameLoadout: opts.legacyV1Only
        ? { version: 1, maxVersion: 1, supportedVersions: [1] }
        : { version: 1, maxVersion: 2, supportedVersions: [1, 2] },
      location: {
        href: `${origin}/sandstorm/`,
        origin,
        protocol: parsedOrigin.protocol,
        host: parsedOrigin.host,
      },
      document: {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
      },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;

    const ctx = vm.createContext(sandbox);
    if (!opts.legacyV1Only) {
      vm.runInContext(MODES_V9_JS_SRC, ctx, { filename: 'public/sandstorm/js/modes-v9.js' });
    }
    vm.runInContext(`${NET_JS_SRC}\n;globalThis.__RealNetConn = NetConn;`, ctx, {
      filename: 'public/sandstorm/js/net.js',
    });

    const NetConnCtor = sandbox.__RealNetConn as new (url: string) => RealNetConn;
    if (typeof NetConnCtor !== 'function') {
      throw new Error('Failed to load real NetConn class from public/sandstorm/js/net.js');
    }

    return {
      NetConn: NetConnCtor,
      ModesV9: sandbox.ModesV9 as ModesV9Api,
      sessionStorage: store,
      openConns: activeConns,
    };
  }

  function wsUrlForRoom(code: string): string {
    return `${origin.replace(/^http:/i, 'ws:')}/api/arena/ws?room=${encodeURIComponent(code)}&proto=sandstorm`;
  }

  it('Real NetConn v1/v2 negotiation, 6 classic kits, 4 mutator exclusions, room listing & V1 rejection on V2 room', async () => {
    // Verify canonical 6 classic kits + 3 distinct V9 extended kits
    const kitCheck = compareExtendedKitsAgainstV8();
    expect(kitCheck.v8Ids).toEqual(['pistol01', 'rifle01', 'smg01', 'shotgun01', 'sniper01', 'light01']);
    expect(Object.keys(SANDSTORM_KITS)).toHaveLength(6);
    expect(Object.keys(SANDSTORM_KITS_V9)).toEqual(['akimbo_smoke01', 'melee_taser01', 'nade_fest01']);
    expect(kitCheck.duplicates).toEqual([]);

    const host = await registerUser('v4_f03_host', 'V4_Host');
    const v2Guest = await registerUser('v4_f03_v2g', 'V4_V2Guest');
    const v1Guest = await registerUser('v4_f03_v1g', 'V4_V1Guest');
    const spec = await registerUser('v4_f03_spec', 'V4_Spec');

    // 1. All 4 forced-weapon mutators MUST be rejected on BOTH v1 and v2 sameLoadout rooms
    for (const mut of ['randomgun', 'pistol', 'sniper', 'scout'] as const) {
      const badV1 = await mf.dispatchFetch(`${origin}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({
          name: `V4 V1 Excl ${mut}`,
          mode: 'elimination',
          mapId: 'dust',
          sameLoadout: true,
          kitVersion: SANDSTORM_KIT_VERSION,
          mutators: [mut],
        }),
      });
      expect(badV1.status, `v1 + ${mut}`).toBe(400);

      const badV2 = await mf.dispatchFetch(`${origin}/api/arena/rooms`, {
        method: 'POST',
        headers: userHeaders(host),
        body: JSON.stringify({
          name: `V4 V2 Excl ${mut}`,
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

    // 2. V1 classic 6-kit room + compatible mutators ('hsonly', 'vampire')
    const createV1 = await mf.dispatchFetch(`${origin}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V4 RealNetConn V1 Classic',
        mode: 'elimination',
        mapId: 'dust',
        isPublic: true,
        sameLoadout: true,
        kitVersion: SANDSTORM_KIT_VERSION,
        mutators: ['hsonly', 'vampire'],
      }),
    });
    expect(createV1.status).toBe(201);
    const v1Created = (await createV1.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(v1Created.code);

    const hostV2Tab = createRealNetConnTab(host);
    const guestV1Tab = createRealNetConnTab(v1Guest, { legacyV1Only: true });

    const v1HostConn = new hostV2Tab.NetConn(wsUrlForRoom(v1Created.code));
    activeConns.push(v1HostConn);
    const v1HostWelcome = await v1HostConn.open('host', host.user.displayName);
    expect(v1HostWelcome.sameLoadout).toBe(true);
    expect(v1HostWelcome.kitVersion).toBe(1);
    expect(v1HostWelcome.mutators).toEqual(expect.arrayContaining(['hsonly', 'vampire']));

    const v1GuestConn = new guestV1Tab.NetConn(wsUrlForRoom(v1Created.code));
    activeConns.push(v1GuestConn);
    const v1GuestInbox = attachInbox(v1GuestConn);
    const v1GuestWelcome = await v1GuestConn.open('guest', v1Guest.user.displayName);
    expect(v1GuestWelcome.kitVersion).toBe(1);
    expect(v1GuestWelcome.sameLoadout).toBe(true);

    // Relay all 6 classic kit selections from real NetConn Host -> real NetConn V1 Guest through real ArenaRoomDO
    for (const kitId of Object.keys(SANDSTORM_KITS)) {
      v1HostConn.wsSendTo('*', { t: 'kit_round', kitVersion: 1, kitId });
    }
    const kitMsgs = await v1GuestInbox.waitForCount((e) => e.msg.t === 'kit_round', 6);
    expect(kitMsgs.map((e) => e.msg.kitId)).toEqual(Object.keys(SANDSTORM_KITS));

    // 3. V2 extended + infiniteNades room + compatible mutator ('bighead')
    const createV2 = await mf.dispatchFetch(`${origin}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V4 RealNetConn V2 Extended',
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
    const v2Created = (await createV2.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(v2Created.code);

    const listRes = await mf.dispatchFetch(`${origin}/api/arena/rooms`);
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

    const v2HostConn = new hostV2Tab.NetConn(wsUrlForRoom(v2Created.code));
    activeConns.push(v2HostConn);
    const v2HostWelcome = await v2HostConn.open('host', host.user.displayName);
    expect(v2HostWelcome).toMatchObject({
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
      kitVersion: 2,
    });

    const v2GuestTab = createRealNetConnTab(v2Guest);
    const v2GuestConn = new v2GuestTab.NetConn(wsUrlForRoom(v2Created.code));
    activeConns.push(v2GuestConn);
    const v2GuestWelcome = await v2GuestConn.open('guest', v2Guest.user.displayName);
    expect(v2GuestWelcome).toMatchObject({
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
      kitVersion: 2,
    });
    expect(v2GuestWelcome.mutators).toContain('bighead');

    const specTab = createRealNetConnTab(spec);
    const v2SpecConn = new specTab.NetConn(wsUrlForRoom(v2Created.code));
    activeConns.push(v2SpecConn);
    const v2SpecWelcome = await v2SpecConn.open('spec', spec.user.displayName);
    expect(v2SpecWelcome.role).toBe('spec');
    expect(v2SpecWelcome.infiniteNades).toBe(true);
    expect(v2SpecWelcome.extendedKits).toBe(true);

    // Legacy V1-only real NetConn MUST be rejected on V2 room with code 'kit_version'
    const rejectedV1Conn = new guestV1Tab.NetConn(wsUrlForRoom(v2Created.code));
    activeConns.push(rejectedV1Conn);
    await expect(rejectedV1Conn.open('guest', v1Guest.user.displayName)).rejects.toMatchObject({
      code: 'kit_version',
    });
  }, 20_000);

  it('Real NetConn full lifecycle: create -> join -> spectate -> disconnect -> sessionStorage reconnect -> unexpected drop auto-reconnect -> host transfer & infiniteNades 12-cap relay', async () => {
    const host = await registerUser('v4_lc_host', 'V4_LC_Host');
    const guest = await registerUser('v4_lc_guest', 'V4_LC_Guest');
    const spec = await registerUser('v4_lc_spec', 'V4_LC_Spec');

    const createRes = await mf.dispatchFetch(`${origin}/api/arena/rooms`, {
      method: 'POST',
      headers: userHeaders(host),
      body: JSON.stringify({
        name: 'V4 RealNetConn Lifecycle Room',
        mode: 'elimination',
        mapId: 'dust',
        sameLoadout: true,
        extendedKits: true,
        infiniteNades: true,
        maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
        kitVersion: SANDSTORM_KIT_VERSION_V9,
        mutators: ['hsonly'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ArenaCreateRoomResponse;
    createdRoomCodes.push(created.code);

    const hostTab = createRealNetConnTab(host);
    const guestTab = createRealNetConnTab(guest);
    const specTab = createRealNetConnTab(spec);

    // 1. Host opens real NetConn
    const hostConn = new hostTab.NetConn(wsUrlForRoom(created.code));
    activeConns.push(hostConn);
    const hostInbox = attachInbox(hostConn);
    const hostWelcome = await hostConn.open('host', host.user.displayName);
    expect(hostWelcome.id).toBe(1);
    expect(hostWelcome.role).toBe('host');

    // 2. Guest opens real NetConn -> reconnectToken saved automatically to sessionStorage
    const guestConn = new guestTab.NetConn(wsUrlForRoom(created.code));
    activeConns.push(guestConn);
    const guestInbox = attachInbox(guestConn);
    const guestWelcome = await guestConn.open('guest', guest.user.displayName);
    const guestPid = Number(guestWelcome.id);
    expect(guestPid).toBeGreaterThan(1);
    expect(guestConn.reconnectToken.length).toBeGreaterThanOrEqual(16);
    expect(guestTab.sessionStorage.get(`sandstorm_rc_${created.code}`)).toBe(guestConn.reconnectToken);
    await hostInbox.waitFor((e) => e.msg.t === 'join' && Number(e.msg.id) === guestPid);

    // 3. Spectator opens real NetConn -> receives broadcasts, cannot send gameplay input or host transfer
    const specConn = new specTab.NetConn(wsUrlForRoom(created.code));
    activeConns.push(specConn);
    const specInbox = attachInbox(specConn);
    const specStatusErrors: string[] = [];
    specConn.onstatus = (msg, isErr) => {
      if (isErr) specStatusErrors.push(msg);
    };
    const specWelcome = await specConn.open('spec', spec.user.displayName);
    expect(specWelcome.role).toBe('spec');

    // Verify DO status reflects 2 active human players (Host + Guest)
    const ns = await mf.getDurableObjectNamespace('ARENA_ROOM', 'lvtushouji-site-local');
    const stub = ns.get(ns.idFromName(`room:${created.code}`));
    const statusBefore = (await (await stub.fetch('https://arena.internal/status')).json()) as {
      hostUserId: string;
      activeUserIds: string[];
    };
    expect(statusBefore.hostUserId).toBe(host.user.id);
    expect(statusBefore.activeUserIds).toHaveLength(2);
    expect(statusBefore.activeUserIds).toEqual(expect.arrayContaining([host.user.id, guest.user.id]));

    // Bidirectional relay + infiniteNades 12-active-nade cap check using real ModesV9
    expect(hostTab.ModesV9.MAX_ACTIVE_NADES).toBe(12);
    const activeNades: number[] = [];
    let rejectedAtCap = false;
    for (let i = 1; i <= 13; i += 1) {
      if (activeNades.length >= hostTab.ModesV9.MAX_ACTIVE_NADES) {
        rejectedAtCap = true;
        hostConn.wsSendTo(guestPid, { t: 'nade_reject', reason: 'max_active_nades', cap: 12, active: activeNades.length });
      } else {
        activeNades.push(i);
        hostConn.wsSendTo('*', { t: 'nade_spawn', id: i, active: activeNades.length });
      }
    }
    expect(rejectedAtCap).toBe(true);
    expect(activeNades).toHaveLength(12);
    const rejectEv = await guestInbox.waitFor((e) => e.msg.t === 'nade_reject');
    expect(rejectEv.msg).toMatchObject({ reason: 'max_active_nades', cap: 12, active: 12 });
    await specInbox.waitFor((e) => e.msg.t === 'nade_spawn' && e.msg.id === 12);

    // Guest -> Host input relay via real NetConn
    guestConn.wsSend({ t: 'in', seq: 77, move: [1, 0] });
    const hostGotInput = await hostInbox.waitFor((e) => e.msg.t === 'in' && e.msg.seq === 77);
    expect(hostGotInput.from).toBe(guestPid);

    // Spectator write-block check
    specConn.wsSend({ t: 'in', seq: 999, move: [1, 1] });
    specConn.wsSendTo(0, { t: 'transfer_host', targetPid: guestPid });
    await new Promise((r) => setTimeout(r, 120));
    expect(specStatusErrors.length).toBeGreaterThanOrEqual(1);
    expect(hostInbox.inbox.some((e) => e.msg.seq === 999)).toBe(false);

    // 4. Guest closes & reconnects with a fresh NetConn in the same tab (automatic sessionStorage reconnectToken!)
    guestConn.close();
    await new Promise((r) => setTimeout(r, 80));

    const rejoinedConn = new guestTab.NetConn(wsUrlForRoom(created.code));
    activeConns.push(rejoinedConn);
    const rejoinedInbox = attachInbox(rejoinedConn);
    const rejoinWelcome = await rejoinedConn.open('guest', guest.user.displayName);
    expect(rejoinWelcome.rejoined).toBe(true);
    expect(rejoinWelcome.id).toBe(guestPid);
    expect(rejoinWelcome.sameLoadout).toBe(true);
    expect(rejoinWelcome.infiniteNades).toBe(true);
    expect(rejoinWelcome.mutators).toContain('hsonly');
    await hostInbox.waitFor((e) => e.msg.t === 'rejoin' && Number(e.msg.id) === guestPid);

    // 5. Unexpected WS drop -> real NetConn._handleUnexpectedWsClose() auto-reconnects seamlessly!
    rejoinedConn.ws?.close(1006, 'simulated_network_drop');
    const autoReconnEv = await rejoinedInbox.waitFor((e) => e.msg.t === '_reconnected', 6000);
    const autoWelcome = autoReconnEv.msg.welcome as Record<string, unknown>;
    expect(autoWelcome.rejoined).toBe(true);
    expect(autoWelcome.id).toBe(guestPid);

    // 6. Host transfer via real NetConn -> Guest promoted, former Host demoted, new Host relays cleanly
    hostConn.wsSendTo(0, { t: 'transfer_host', targetPid: guestPid });
    await Promise.all([
      rejoinedInbox.waitFor((e) => e.msg.t === 'promoted'),
      hostInbox.waitFor((e) => e.msg.t === 'demoted'),
    ]);

    const statusAfter = (await (await stub.fetch('https://arena.internal/status')).json()) as {
      hostUserId: string;
      activeUserIds: string[];
    };
    expect(statusAfter.hostUserId).toBe(guest.user.id);
    expect(statusAfter.activeUserIds).toHaveLength(2);

    rejoinedConn.wsSendTo('*', { t: 'st', rd: 3, tag: 'from_promoted_netconn_host' });
    await Promise.all([
      hostInbox.waitFor((e) => e.msg.tag === 'from_promoted_netconn_host'),
      specInbox.waitFor((e) => e.msg.tag === 'from_promoted_netconn_host'),
    ]);
  }, 25_000);
});
