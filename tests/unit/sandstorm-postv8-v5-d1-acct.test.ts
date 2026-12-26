// @vitest-environment node
/**
 * SANDSTORM Post-V8 V5 — #15 (R05/C06) Real Frontend Account.js -> Real Local Miniflare D1 Regression
 *
 * Proves:
 *  1. When localStorage claim persistence fails (QuotaExceededError), real account.js NEVER sends
 *     an un-persisted careerDelta for User A or User B, keeps original guest stats intact, and
 *     replaying the real captured frontend requests to local SQLite D1 yields [[0,0],[0,0]].
 *  2. Once storage recovers, delayed User A response + switch to User B + retry A sends the real
 *     frontend-generated payloads to local SQLite D1 and credits EXACTLY [[1,4],[0,0]] (1 match, 4 kills total).
 *  3. Legacy career promotion under quota failure neither double-credits nor lets server cache
 *     overwrite unowned legacy stats; recovery migrates once to real D1.
 *  4. Parked-claim write failure under quota preserves User A's claimed delta without overwrite;
 *     recovery parks A's claim with stable claimId and migrates both A's parked claim and new guest
 *     delta cleanly without contaminating User B's identity, nametags, or stickers.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import type { AccountSessionUser } from '../../src/shared/types';

const ROOT = process.cwd();
const SANDSTORM_DIR = path.join(ROOT, 'public', 'sandstorm');
const encoder = new TextEncoder();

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

interface AccountVmHandle {
  ctx: vm.Context;
  storage: Map<string, string>;
  setQuotaBlockKeys: (keys: Set<string>) => void;
  setActiveSession: (u: AuthedUser | null) => void;
  setSyncInterceptor: (
    fn: ((url: string, rawBody: string, userId: string, forward: () => Promise<Response>) => Promise<Response>) | null,
  ) => void;
  capturedRequests: Array<{ userId: string; url: string; rawBody: string; parsed: Record<string, any>; status: number }>;
}

function createRealAccountVm(
  mf: Miniflare,
  origin: string,
  sharedStorage?: Map<string, string>,
): AccountVmHandle {
  const storage = sharedStorage || new Map<string, string>();
  let blockedKeys = new Set<string>();
  let activeSession: AuthedUser | null = null;
  let syncInterceptor:
    | ((url: string, rawBody: string, userId: string, forward: () => Promise<Response>) => Promise<Response>)
    | null = null;
  const capturedRequests: Array<{ userId: string; url: string; rawBody: string; parsed: Record<string, any>; status: number }> = [];

  const localStorageApi = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => {
      if (blockedKeys.has(k)) {
        const err = new Error('QuotaExceededError: simulated storage full on ' + k);
        err.name = 'QuotaExceededError';
        throw err;
      }
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => storage.clear(),
  };

  const sandbox: Record<string, unknown> = {
    console,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance: { now: () => Date.now() },
    localStorage: localStorageApi,
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      body: { appendChild() {} },
      hidden: false,
    },
    location: { href: `${origin}/sandstorm/index.html`, origin, search: '' },
    navigator: { userAgent: 'VitestV5RealD1' },
    fetch: async (input: string, init?: RequestInit) => {
      const urlStr = String(input);
      const fullUrl = urlStr.startsWith('http') ? urlStr : `${origin}${urlStr}`;
      const sess = activeSession;
      const headers = new Headers((init && init.headers) as HeadersInit | undefined);
      headers.set('origin', origin);
      if (sess?.cookies) headers.set('cookie', sess.cookies);
      if (sess?.csrfToken && !headers.has('X-Travel-CSRF')) {
        headers.set('X-Travel-CSRF', sess.csrfToken);
      }
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      const userId = sess?.user?.id || '';

      const forward = async (): Promise<Response> => {
        const mfRes = await mf.dispatchFetch(fullUrl, {
          method: init?.method || 'GET',
          headers: Object.fromEntries(headers.entries()),
          body: init?.body as any,
        });
        const text = await mfRes.text();
        return new Response(text, {
          status: mfRes.status,
          headers: mfRes.headers as any,
        });
      };

      const res =
        urlStr.includes('/api/sandstorm/sync') && syncInterceptor
          ? await syncInterceptor(urlStr, rawBody, userId, forward)
          : await forward();

      if (urlStr.includes('/api/sandstorm/sync')) {
        let parsed: Record<string, any> = {};
        try {
          parsed = rawBody ? JSON.parse(rawBody) : {};
        } catch {
          parsed = {};
        }
        capturedRequests.push({ userId, url: urlStr, rawBody, parsed, status: res.status });
      }
      return res;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.parent = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
    'lib/three.min.js',
    'js/core.js',
    'js/account.js',
    'js/cosmetics-v9.js',
    'js/achievements-v9.js',
  ];
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8'), ctx, { filename: rel });
  }
  vm.runInContext(`if (typeof Settings !== 'undefined' && typeof Settings.load === 'function') Settings.load();`, ctx);

  return {
    ctx,
    storage,
    setQuotaBlockKeys: (keys) => {
      blockedKeys = new Set(keys);
    },
    setActiveSession: (u) => {
      activeSession = u;
    },
    setSyncInterceptor: (fn) => {
      syncInterceptor = fn;
    },
    capturedRequests,
  };
}

describe('SANDSTORM V5 #15 — Real Frontend account.js -> Real Local Miniflare D1 Reliability & Quota Fault Recovery', { timeout: 60_000 }, () => {
  let mf: Miniflare;
  let origin = '';
  let userSeq = 0;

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
            name: 'lvtushouji-site-v5-acct',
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
              DB: { type: 'd1', name: 'lvtushouji-v5-acct-db' },
              MEDIA: { type: 'r2', name: 'lvtushouji-v5-acct-media' },
              ARENA_ROOM: { type: 'durable-object', worker: 'lvtushouji-site-v5-acct', exportName: 'ArenaRoomDO' },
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
    if (mf) await mf.dispose();
  });

  beforeEach(async () => {
    await mf.dispatchFetch(`${origin}/api/account/register-challenge`);
    const db = await mf.getD1Database('DB');
    await db.prepare('DELETE FROM security_limits').run();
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

  async function registerUser(displayName: string): Promise<AuthedUser> {
    userSeq += 1;
    const username = `v5_d1_u${userSeq}_${Date.now().toString(36)}`;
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
        password: 'v5-acct-d1-password-2026',
        challengeId: chal.challengeId,
        powSolution,
      }),
    });
    expect(regRes.status).toBe(201);
    const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
    const json = (await regRes.json()) as { csrfToken: string; user: AccountSessionUser };
    return { cookies, csrfToken: json.csrfToken, user: json.user };
  }

  async function readD1Counts(userId: string): Promise<[number, number]> {
    const db = await mf.getD1Database('DB');
    const row = await db
      .prepare('SELECT total_matches, total_kills FROM sandstorm_profiles WHERE user_id = ?')
      .bind(userId)
      .first<{ total_matches: number; total_kills: number }>();
    return [Number(row?.total_matches ?? 0), Number(row?.total_kills ?? 0)];
  }

  async function readD1CareerTotal(userId: string): Promise<Record<string, any>> {
    const db = await mf.getD1Database('DB');
    const row = await db
      .prepare('SELECT career_total_json FROM sandstorm_profiles WHERE user_id = ?')
      .bind(userId)
      .first<{ career_total_json: string }>();
    return row?.career_total_json ? JSON.parse(row.career_total_json) : {};
  }

  it('#15(1): quota-full blocks un-persisted claims (D1 [[0,0],[0,0]], data intact) -> recovery + delayed A + switch B + retry credits EXACTLY [[1,4],[0,0]] in real D1', async () => {
    const userA = await registerUser('V5甲');
    const userB = await registerUser('V5乙');
    const vmH = createRealAccountVm(mf, origin);

    // Record real 1 match / 4 kills as guest
    const recorded = vm.runInContext(
      `SandstormAccount.recordGuestDelta({ matches: 1, kills: 4, mode: 'comp' })`,
      vmH.ctx,
    );
    expect(recorded).toBe(true);
    const rawOriginal = vmH.storage.get('sandstorm_guest_delta_v1');
    expect(rawOriginal).toBeTruthy();

    // PHASE 1: Inject QuotaExceededError on primary guest delta key
    vmH.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));

    vmH.setActiveSession(userA);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );
    vmH.setActiveSession(userB);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );

    // Neither A nor B may send careerDelta while claim persistence failed!
    expect(vmH.capturedRequests).toHaveLength(2);
    expect(vmH.capturedRequests[0]!.parsed.careerDelta).toBeUndefined();
    expect(vmH.capturedRequests[1]!.parsed.careerDelta).toBeUndefined();
    // Original guest stats must remain completely intact and un-owned
    expect(vmH.storage.get('sandstorm_guest_delta_v1')).toBe(rawOriginal);
    expect(await readD1Counts(userA.user.id)).toEqual([0, 0]);
    expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);

    // PHASE 2: Recover storage space -> delayed A sync response -> switch to B -> release A -> replay A retry
    vmH.setQuotaBlockKeys(new Set());
    vmH.capturedRequests.length = 0;

    // Logout to guest first so login A starts a fresh migration flow
    vmH.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmH.ctx);

    let releaseA!: () => void;
    let startedA!: () => void;
    const pStartedA = new Promise<void>((r) => { startedA = r; });
    const pDelayA = new Promise<void>((r) => { releaseA = r; });
    let capturedARawBody = '';

    vmH.setSyncInterceptor(async (_url, rawBody, userId, forward) => {
      if (userId === userA.user.id && !capturedARawBody) {
        capturedARawBody = rawBody;
        // Forward to REAL D1 immediately (simulating server committed, response delayed in transit)
        const realRes = await forward();
        startedA();
        await pDelayA;
        return realRes;
      }
      return forward();
    });

    vmH.setActiveSession(userA);
    const loginAPromise = vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );
    await pStartedA;

    // While A's response is delayed in flight, switch to User B (real frontend account.js!)
    vmH.setActiveSession(userB);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );

    releaseA();
    await loginAPromise;

    // Verify real frontend requests sent to real D1: A sent 1/4 with claimId, B sent undefined
    const reqA = vmH.capturedRequests.find((r) => r.userId === userA.user.id);
    const reqB = vmH.capturedRequests.find((r) => r.userId === userB.user.id);
    expect(reqA?.parsed.careerDelta).toMatchObject({ matches: 1, kills: 4 });
    expect(typeof reqA?.parsed.guestMigrationId).toBe('string');
    expect(reqB?.parsed.careerDelta).toBeUndefined();
    expect(reqB?.parsed.guestMigrationId).toBeUndefined();

    // Replay A's exact raw body directly to real D1 to prove retry idempotency
    const retryRes = await mf.dispatchFetch(`${origin}/api/sandstorm/sync`, {
      method: 'POST',
      headers: {
        origin,
        cookie: userA.cookies,
        'x-travel-csrf': userA.csrfToken,
        'content-type': 'application/json',
      },
      body: capturedARawBody,
    });
    expect(retryRes.status).toBe(200);

    // Direct D1 SQL verification: combined across A + B is EXACTLY 1 match, 4 kills!
    const countsA = await readD1Counts(userA.user.id);
    const countsB = await readD1Counts(userB.user.id);
    expect([countsA, countsB]).toEqual([[1, 4], [0, 0]]);
    expect(countsA[0] + countsB[0]).toBe(1);
    expect(countsA[1] + countsB[1]).toBe(4);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmH.ctx)).toBeNull();
    expect(vm.runInContext(`SandstormAccount.getUserId()`, vmH.ctx)).toBe(userB.user.id);
  });

  it('#15(2): legacy career promotion under quota failure preserves unowned sandstorm_career_v1 -> recovery migrates ONCE to real D1 across refresh & switch', async () => {
    const userA = await registerUser('V5旧档甲');
    const userB = await registerUser('V5旧档乙');
    const sharedStorage = new Map<string, string>();
    // Seed unowned legacy career cache (no _ownerUserId)
    sharedStorage.set(
      'sandstorm_career_v1',
      JSON.stringify({ matches: 2, wins: 1, kills: 7, deaths: 3, updatedAt: '2026-12-20T00:00:00.000Z' }),
    );

    const vm1 = createRealAccountVm(mf, origin, sharedStorage);
    vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
    vm1.setActiveSession(userA);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
      vm1.ctx,
    );

    // Quota blocked promotion: D1 must still be [0,0], legacy career MUST NOT be overwritten, legacyMigrated stays false!
    expect(await readD1Counts(userA.user.id)).toEqual([0, 0]);
    const legacyAfterQuota = JSON.parse(sharedStorage.get('sandstorm_career_v1') || '{}');
    expect(legacyAfterQuota.matches).toBe(2);
    expect(legacyAfterQuota.kills).toBe(7);
    expect(legacyAfterQuota._ownerUserId).toBeUndefined();
    expect(vm.runInContext(`SandstormAccount.getSyncMeta().legacyMigrated`, vm1.ctx)).toBe(false);

    // Simulated page refresh with space recovered
    const vm2 = createRealAccountVm(mf, origin, sharedStorage);
    vm2.setActiveSession(userA);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
      vm2.ctx,
    );

    expect(await readD1Counts(userA.user.id)).toEqual([2, 7]);
    expect(vm.runInContext(`SandstormAccount.getSyncMeta().legacyMigrated`, vm2.ctx)).toBe(true);

    // Switch to User B + refresh -> must NOT re-promote legacy career!
    vm2.setActiveSession(userB);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
      vm2.ctx,
    );
    expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);
  });

  it('#15(3): real Game.prototype.recordCareerLocal under parked-claim & full-quota failure recovers automatically to D1 [2,7] + enforces parked capacity & isolates B cosmetics', async () => {
    const userA = await registerUser('V5暂存甲');
    const userB = await registerUser('V5暂存乙');
    const vmH = createRealAccountVm(mf, origin);
    // Load REAL game.js so new match archiving flows strictly through Game.prototype.recordCareerLocal!
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmH.ctx);

    // 1. First guest match (1 match, 4 kills) via real Game.prototype.recordCareerLocal
    vm.runInContext(
      `(() => {
        const g1 = { mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4, deaths: 1, assists: 0, headshots: 2, damageDealt: 420 }] };
        Game.prototype.recordCareerLocal.call(g1, 'CT');
      })()`,
      vmH.ctx,
    );

    // Force User A first sync to fail with 503 AFTER durable claim is persisted
    vmH.setSyncInterceptor(async () => new Response('service unavailable', { status: 503 }));
    vmH.setActiveSession(userA);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );

    const claimedBeforeLogout = vm.runInContext(`SandstormAccount.getGuestDelta()`, vmH.ctx);
    expect(claimedBeforeLogout.claimedBy).toBe(userA.user.id);
    const originalClaimId = String(claimedBeforeLogout.claimId);
    expect(await readD1Counts(userA.user.id)).toEqual([0, 0]);

    // Logout to guest
    vmH.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmH.ctx);

    // 2. Inject QuotaExceededError on parked claims key -> call REAL Game.prototype.recordCareerLocal for new 1 match 3 kills!
    // MUST preserve A's claimed 1/4 in primary slot AND retain the new 1/3 for reliable retry (not dropped by _careerSaved=true)!
    vmH.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    const blockedState = vm.runInContext(
      `(() => {
        globalThis.__g2 = { mode: { id: 'comp', score: { CT: 8, T: 5 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3, deaths: 1, assists: 0, headshots: 1, damageDealt: 330 }] };
        Game.prototype.recordCareerLocal.call(globalThis.__g2, 'CT');
        return {
          saved: globalThis.__g2._careerSaved,
          guestPersisted: globalThis.__g2._guestDeltaPersisted,
          err: SandstormAccount._lastGuestClaimError,
          hasDeferred: SandstormAccount.hasPendingUnpersistedGuestDelta(),
          cache: SandstormAccount.readCareerCache(),
          primary: SandstormAccount.getGuestDelta(),
        };
      })()`,
      vmH.ctx,
    );
    expect(blockedState.guestPersisted).toBe(false);
    expect(blockedState.err).toBe('park_persist_failed');
    expect(blockedState.hasDeferred).toBe(true);
    expect(blockedState.primary.claimId).toBe(originalClaimId);
    expect(blockedState.primary.claimedBy).toBe(userA.user.id);
    expect(blockedState.primary.matches).toBe(1);
    expect(blockedState.primary.kills).toBe(4);
    expect(blockedState.cache.kills).toBe(3);
    expect(blockedState.cache._unpersistedGuestMatches).toBe(1);

    // 3. Free space -> calling the SAME real Game.prototype.recordCareerLocal again MUST retry guest delta cleanly WITHOUT double-counting local career cache!
    vmH.setQuotaBlockKeys(new Set());
    const afterRetryState = vm.runInContext(
      `(() => {
        Game.prototype.recordCareerLocal.call(globalThis.__g2, 'CT');
        return {
          guestPersisted: globalThis.__g2._guestDeltaPersisted,
          hasDeferred: SandstormAccount.hasPendingUnpersistedGuestDelta(),
          cache: SandstormAccount.readCareerCache(),
          primary: SandstormAccount.getGuestDelta(),
          parked: JSON.parse(localStorage.getItem('sandstorm_guest_claims_v1') || '{}'),
        };
      })()`,
      vmH.ctx,
    );
    expect(afterRetryState.guestPersisted).toBe(true);
    expect(afterRetryState.hasDeferred).toBe(false);
    expect(afterRetryState.cache.kills).toBe(3); // NOT double-counted to 6!
    expect(afterRetryState.parked[originalClaimId]).toMatchObject({ claimedBy: userA.user.id, matches: 1, kills: 4 });
    expect(afterRetryState.primary).toMatchObject({ matches: 1, kills: 3 });

    // 4. Restore live D1 sync -> User A logs in -> migrates parked claim (exact originalClaimId, 1/4) AND new guest delta (new claimId, 1/3) -> EXACT D1 [2, 7]!
    vmH.capturedRequests.length = 0;
    vmH.setSyncInterceptor(null);
    vmH.setActiveSession(userA);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );

    const aReqs = vmH.capturedRequests.filter((r) => r.userId === userA.user.id);
    expect(aReqs).toHaveLength(2);
    expect(aReqs[0]!.parsed.guestMigrationId).toBe(originalClaimId);
    expect(aReqs[0]!.parsed.careerDelta).toMatchObject({ matches: 1, kills: 4 });
    expect(aReqs[1]!.parsed.guestMigrationId).not.toBe(originalClaimId);
    expect(aReqs[1]!.parsed.careerDelta).toMatchObject({ matches: 1, kills: 3 });
    expect(await readD1Counts(userA.user.id)).toEqual([2, 7]);

    // Repeating sync MUST NOT double-credit!
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmH.ctx);
    expect(await readD1Counts(userA.user.id)).toEqual([2, 7]);

    // 5a. Cross-reload direct-login recovery: after park failure & full reload, logging in directly recovers EXACT [2, 7]
    const userC = await registerUser('V6刷新甲');
    const vmReload1 = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmReload1.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmReload1.ctx,
    );
    vmReload1.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmReload1.setActiveSession(userC);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userC.user)}, profile: null, csrfToken: ${JSON.stringify(userC.csrfToken)} }, { fromParent: true })`,
      vmReload1.ctx,
    );
    vmReload1.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmReload1.ctx);
    vmReload1.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
      vmReload1.ctx,
    );
    const vmReload2 = createRealAccountVm(mf, origin, vmReload1.storage);
    vmReload2.setActiveSession(userC);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userC.user)}, profile: null, csrfToken: ${JSON.stringify(userC.csrfToken)} }, { fromParent: true })`,
      vmReload2.ctx,
    );
    expect(await readD1Counts(userC.user.id)).toEqual([2, 7]);
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmReload2.ctx);
    expect(await readD1Counts(userC.user.id)).toEqual([2, 7]);

    // 5b. V7 #15 Cross-reload + EXTRA guest match(es) BEFORE login (exact Astra V6 reproducer + multi-match variant):
    //   Match 1 (4 kills) claimed by userD (503) -> logout -> park-key write fails -> Match 2 (3 kills) persisted in _unpersistedGuestDelta ->
    //   FULL PAGE RELOAD -> Match 3 (5 kills) played while guest (quota now recovered) -> Match 4 (2 kills) played while guest ->
    //   Login userD + resync -> D1 MUST equal EXACT [4, 14] (and single extra match variant MUST equal EXACT [3, 12]), zero loss & zero double-count!
    const userD = await registerUser('V7刷新续玩丁');
    const vmExtra1 = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmExtra1.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmExtra1.ctx,
    );
    vmExtra1.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmExtra1.setActiveSession(userD);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userD.user)}, profile: null, csrfToken: ${JSON.stringify(userD.csrfToken)} }, { fromParent: true })`,
      vmExtra1.ctx,
    );
    vmExtra1.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmExtra1.ctx);
    vmExtra1.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
      vmExtra1.ctx,
    );
    // Simulate FULL PAGE RELOAD (fresh VM, memory wiped) with quota recovered -> play Match 3 (5 kills) BEFORE logging in!
    const vmExtra2 = createRealAccountVm(mf, origin, vmExtra1.storage);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmExtra2.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 5 }] }, 'CT')`,
      vmExtra2.ctx,
    );
    // Primary guest delta slot MUST now hold Match 2 (3) + Match 3 (5) = [2, 8], while Match 1 (4) is safely parked!
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmExtra2.ctx)).toMatchObject({ matches: 2, kills: 8 });
    vmExtra2.setActiveSession(userD);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userD.user)}, profile: null, csrfToken: ${JSON.stringify(userD.csrfToken)} }, { fromParent: true })`,
      vmExtra2.ctx,
    );
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmExtra2.ctx);
    expect(await readD1Counts(userD.user.id)).toEqual([3, 12]);
    // Re-sync MUST NOT grow beyond [3, 12]!
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmExtra2.ctx);
    expect(await readD1Counts(userD.user.id)).toEqual([3, 12]);

    // 5c. V7 #15 Multiple consecutive park-failed guest matches across reload (still blocked on Match 3 -> recovered on Match 4 -> login):
    //   Match 1 (4k, claimed 503) -> park blocked -> Match 2 (3k) -> reload (still park blocked!) -> Match 3 (5k) ->
    //   reload (recovered!) -> Match 4 (2k) -> login -> D1 MUST equal EXACT [4, 14] and stay [4, 14] on repeated sync!
    const userE = await registerUser('V7多局连阻戊');
    const vmMulti1 = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmMulti1.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmMulti1.ctx,
    );
    vmMulti1.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmMulti1.setActiveSession(userE);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userE.user)}, profile: null, csrfToken: ${JSON.stringify(userE.csrfToken)} }, { fromParent: true })`,
      vmMulti1.ctx,
    );
    vmMulti1.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmMulti1.ctx);
    vmMulti1.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
      vmMulti1.ctx,
    );
    // Reload #1 while park key is STILL blocked -> play Match 3 (5 kills)
    const vmMulti2 = createRealAccountVm(mf, origin, vmMulti1.storage);
    vmMulti2.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmMulti2.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 5 }] }, 'CT')`,
      vmMulti2.ctx,
    );
    // Reload #2 with quota recovered -> play Match 4 (2 kills) -> login!
    const vmMulti3 = createRealAccountVm(mf, origin, vmMulti2.storage);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmMulti3.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 4 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
      vmMulti3.ctx,
    );
    vmMulti3.setActiveSession(userE);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userE.user)}, profile: null, csrfToken: ${JSON.stringify(userE.csrfToken)} }, { fromParent: true })`,
      vmMulti3.ctx,
    );
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmMulti3.ctx);
    expect(await readD1Counts(userE.user.id)).toEqual([4, 14]);
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmMulti3.ctx);
    expect(await readD1Counts(userE.user.id)).toEqual([4, 14]);

    // 5d. V7 Self-Audit ADV-2: ALL localStorage keys blocked on M2 (claims + delta + career all throw QuotaExceededError!) ->
    //     space recovers -> retrying the SAME Game.prototype.recordCareerLocal MUST NOT double-count M2! D1 MUST be EXACT [2, 7]!
    const userF = await registerUser('V7全满重试己');
    const vmFull = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmFull.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmFull.ctx,
    );
    vmFull.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmFull.setActiveSession(userF);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userF.user)}, profile: null, csrfToken: ${JSON.stringify(userF.csrfToken)} }, { fromParent: true })`,
      vmFull.ctx,
    );
    vmFull.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmFull.ctx);
    vmFull.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1', 'sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
    vm.runInContext(
      `globalThis.__gFull = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gFull, 'CT');`,
      vmFull.ctx,
    );
    vmFull.setQuotaBlockKeys(new Set());
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gFull, 'CT')`, vmFull.ctx);
    // Repeated retry must remain idempotent
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gFull, 'CT')`, vmFull.ctx);
    vmFull.setSyncInterceptor(null);
    vmFull.setActiveSession(userF);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userF.user)}, profile: null, csrfToken: ${JSON.stringify(userF.csrfToken)} }, { fromParent: true })`,
      vmFull.ctx,
    );
    expect(await readD1Counts(userF.user.id)).toEqual([2, 7]);

    // 5e. V7 Self-Audit ADV-5: Pre-existing unowned legacy career (1/5) + new guest match (1/3) under guest_delta write failure ->
    //     reload with space recovered -> login -> D1 MUST preserve BOTH legacy + new guest match = EXACT [2, 8]!
    const userG = await registerUser('V7旧档加新局庚');
    const vmLeg1 = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmLeg1.ctx);
    vmLeg1.storage.set(
      'sandstorm_career_v1',
      JSON.stringify({ matches: 1, wins: 1, kills: 5, deaths: 1, assists: 0, headshots: 2, damage: 500, mvps: 1, weapons: { ak47: 5 }, maps: { dust: { played: 1, wins: 1 } } }),
    );
    vmLeg1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
      vmLeg1.ctx,
    );
    const vmLeg2 = createRealAccountVm(mf, origin, vmLeg1.storage);
    vmLeg2.setActiveSession(userG);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userG.user)}, profile: null, csrfToken: ${JSON.stringify(userG.csrfToken)} }, { fromParent: true })`,
      vmLeg2.ctx,
    );
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmLeg2.ctx);
    expect(await readD1Counts(userG.user.id)).toEqual([2, 8]);
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmLeg2.ctx);
    expect(await readD1Counts(userG.user.id)).toEqual([2, 8]);

    // 6. Capacity boundary check (16 parked claims): 17th distinct parked claim MUST fail closed (NOT silently evict earliest claim!)
    const capCheck = vm.runInContext(
      `(() => {
        const fakeMap = {};
        for (let i = 1; i <= 16; i++) {
          fakeMap['cid_' + i] = { claimId: 'cid_' + i, claimedBy: 'u_' + i, claimedAt: 1000 + i, matches: 1, kills: i };
        }
        const ok16 = SandstormAccount._writeParkedGuestClaims(fakeMap);
        const ok17 = SandstormAccount._parkClaimedGuestDelta({ claimId: 'cid_17', claimedBy: 'u_17', claimedAt: 2000, matches: 1, kills: 17 });
        const afterMap = SandstormAccount._readParkedGuestClaims();
        localStorage.removeItem('sandstorm_guest_claims_v1');
        return { ok16, ok17, err: SandstormAccount._lastGuestClaimError, hasCid1: Boolean(afterMap.cid_1), count: Object.keys(afterMap).length };
      })()`,
      vmH.ctx,
    );
    expect(capCheck).toEqual({ ok16: true, ok17: false, err: 'parked_capacity_full', hasCid1: true, count: 16 });

    // 7. Verify User B cosmetics/nametag isolation against delayed User A response
    vm.runInContext(`CosmeticsV9.setWeaponNameTag('ak47', 'A专属铭牌')`, vmH.ctx);
    let releaseLateA!: () => void;
    let startedLateA!: () => void;
    const pStartedLate = new Promise<void>((r) => { startedLateA = r; });
    const pReleaseLate = new Promise<void>((r) => { releaseLateA = r; });
    vmH.setSyncInterceptor(async (_u, _b, uid, forward) => {
      const r = await forward();
      if (uid === userA.user.id) {
        startedLateA();
        await pReleaseLate;
      }
      return r;
    });
    const lateSyncA = vm.runInContext(`SandstormAccount.syncOnLogin()`, vmH.ctx);
    await pStartedLate;

    vmH.setActiveSession(userB);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
      vmH.ctx,
    );
    releaseLateA();
    await lateSyncA;

    expect(vm.runInContext(`SandstormAccount.getUserId()`, vmH.ctx)).toBe(userB.user.id);
    expect(vm.runInContext(`CosmeticsV9.getWeaponNameTag('ak47')`, vmH.ctx)).toBe('');
    expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);
  });

  it('#15(4): V8 match-token idempotency under account flush, applyAuthState/syncOnLogin auto-recovery, repeat archive/sync, account switch & genuine unpersisted recovery', async () => {
    // 1. Exact Astra V7 P2 reproducer: account flushDeferredGuestDelta() recovers M2 BEFORE explicit
    //    same-game Game.prototype.recordCareerLocal retry -> MUST recognize consumed match token and stay EXACT [2, 7]!
    const userH = await registerUser('V8先刷盘再重试辛');
    const vmFlushRetry = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmFlushRetry.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmFlushRetry.ctx,
    );
    vmFlushRetry.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmFlushRetry.setActiveSession(userH);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userH.user)}, profile: null, csrfToken: ${JSON.stringify(userH.csrfToken)} }, { fromParent: true })`,
      vmFlushRetry.ctx,
    );
    vmFlushRetry.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmFlushRetry.ctx);
    vmFlushRetry.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    vm.runInContext(
      `globalThis.__gV8Flush = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gV8Flush, 'CT');`,
      vmFlushRetry.ctx,
    );
    vmFlushRetry.setQuotaBlockKeys(new Set());
    expect(vm.runInContext(`SandstormAccount.flushDeferredGuestDelta()`, vmFlushRetry.ctx)).toBe(true);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmFlushRetry.ctx)).toMatchObject({ matches: 1, kills: 3 });
    // Explicit same-game retry AFTER account flush MUST NOT replay M2 into [2, 6]!
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gV8Flush, 'CT')`, vmFlushRetry.ctx);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmFlushRetry.ctx)).toMatchObject({ matches: 1, kills: 3 });
    vmFlushRetry.setSyncInterceptor(null);
    vmFlushRetry.setActiveSession(userH);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userH.user)}, profile: null, csrfToken: ${JSON.stringify(userH.csrfToken)} }, { fromParent: true })`,
      vmFlushRetry.ctx,
    );
    expect(await readD1Counts(userH.user.id)).toEqual([2, 7]);

    // 2. Exact Astra V7 auto-recovery + repeat archive + repeat sync + account switch (all 3 keys blocked on M2 so retained
    //    object carries BOTH _pendingGuestDeltaRetry AND _pendingCareerCacheSnapshot):
    //    applyAuthState/syncOnLogin auto-recovers [2, 7] -> repeat archive while logged in -> repeat sync ->
    //    logout -> repeat archive retained game object -> re-login A -> repeat sync -> switch to userJ ->
    //    userI stays EXACT [2, 7], userJ stays EXACT [0, 0] (zero double-credit, zero cache resurrection, zero cross-account leak)!
    const userI = await registerUser('V8自动恢复甲壬');
    const userJ = await registerUser('V8自动恢复切号癸');
    const vmAuto = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmAuto.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmAuto.ctx,
    );
    vmAuto.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmAuto.setActiveSession(userI);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userI.user)}, profile: null, csrfToken: ${JSON.stringify(userI.csrfToken)} }, { fromParent: true })`,
      vmAuto.ctx,
    );
    vmAuto.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmAuto.ctx);
    vmAuto.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1', 'sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
    vm.runInContext(
      `globalThis.__gV8Auto = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gV8Auto, 'CT');`,
      vmAuto.ctx,
    );
    vmAuto.setQuotaBlockKeys(new Set());
    vmAuto.setSyncInterceptor(null);
    vmAuto.setActiveSession(userI);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userI.user)}, profile: null, csrfToken: ${JSON.stringify(userI.csrfToken)} }, { fromParent: true })`,
      vmAuto.ctx,
    );
    expect(await readD1Counts(userI.user.id)).toEqual([2, 7]);
    // Retry retained game while still logged in + repeat sync
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gV8Auto, 'CT')`, vmAuto.ctx);
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmAuto.ctx);
    expect(await readD1Counts(userI.user.id)).toEqual([2, 7]);
    // Logout -> retry retained game while guest -> must NOT create guestDelta or resurrect unowned career cache!
    vmAuto.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmAuto.ctx);
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gV8Auto, 'CT')`, vmAuto.ctx);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmAuto.ctx)).toBeNull();
    expect(vm.runInContext(`SandstormAccount.readCareerCache()`, vmAuto.ctx)).toBeNull();
    // Re-login userI + repeat sync -> still [2, 7]
    vmAuto.setActiveSession(userI);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userI.user)}, profile: null, csrfToken: ${JSON.stringify(userI.csrfToken)} }, { fromParent: true })`,
      vmAuto.ctx,
    );
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmAuto.ctx);
    expect(await readD1Counts(userI.user.id)).toEqual([2, 7]);
    // Switch to userJ + retry retained game + sync -> userJ MUST stay [0, 0]
    vmAuto.setActiveSession(userJ);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userJ.user)}, profile: null, csrfToken: ${JSON.stringify(userJ.csrfToken)} }, { fromParent: true })`,
      vmAuto.ctx,
    );
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gV8Auto, 'CT')`, vmAuto.ctx);
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmAuto.ctx);
    expect(await readD1Counts(userJ.user.id)).toEqual([0, 0]);
    expect(await readD1Counts(userI.user.id)).toEqual([2, 7]);

    // 3. Genuine unpersisted retry MUST NOT be skipped:
    //    delta stays blocked during userK's login (userK settles M1 [1,4] only, M2 still unpersisted) -> logout ->
    //    space freed -> retrying retained __gStillPending MUST still recover M2, while a 2nd retry is a no-op ->
    //    playing fresh guest M3 (5k) merges cleanly -> D1 EXACT [3, 12]!
    const userK = await registerUser('V8真未落盘保活甲');
    const vmKeep = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmKeep.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmKeep.ctx,
    );
    vmKeep.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmKeep.setActiveSession(userK);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userK.user)}, profile: null, csrfToken: ${JSON.stringify(userK.csrfToken)} }, { fromParent: true })`,
      vmKeep.ctx,
    );
    vmKeep.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmKeep.ctx);
    vmKeep.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1', 'sandstorm_guest_delta_v1']));
    vm.runInContext(
      `globalThis.__gStillPending = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gStillPending, 'CT');`,
      vmKeep.ctx,
    );
    vmKeep.setSyncInterceptor(null);
    vmKeep.setActiveSession(userK);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userK.user)}, profile: null, csrfToken: ${JSON.stringify(userK.csrfToken)} }, { fromParent: true })`,
      vmKeep.ctx,
    );
    expect(await readD1Counts(userK.user.id)).toEqual([1, 4]);
    vmKeep.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmKeep.ctx);
    vmKeep.setQuotaBlockKeys(new Set());
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gStillPending, 'CT')`, vmKeep.ctx);
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gStillPending, 'CT')`, vmKeep.ctx);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmKeep.ctx)).toMatchObject({ matches: 1, kills: 3 });
    vm.runInContext(
      `globalThis.__gFresh3 = { mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 5 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gFresh3, 'CT');`,
      vmKeep.ctx,
    );
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gStillPending, 'CT')`, vmKeep.ctx);
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gFresh3, 'CT')`, vmKeep.ctx);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmKeep.ctx)).toMatchObject({ matches: 2, kills: 8 });
    vmKeep.setActiveSession(userK);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userK.user)}, profile: null, csrfToken: ${JSON.stringify(userK.csrfToken)} }, { fromParent: true })`,
      vmKeep.ctx,
    );
    expect(await readD1Counts(userK.user.id)).toEqual([3, 12]);

    // 4. Subsequent guest match merges & consumes prior deferred match token:
    //    M1 (4k, 503) -> park blocked -> M2 (__gM2, 3k) deferred -> space freed -> NEW guest M3 (__gM3, 5k) merges M2+M3 ->
    //    explicitly retrying old retained __gM2 MUST be an idempotent no-op -> D1 EXACT [3, 12]!
    const userL = await registerUser('V8后续合并消费乙');
    const vmMerge = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmMerge.ctx);
    vm.runInContext(
      `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
      vmMerge.ctx,
    );
    vmMerge.setSyncInterceptor(async () => new Response('down', { status: 503 }));
    vmMerge.setActiveSession(userL);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userL.user)}, profile: null, csrfToken: ${JSON.stringify(userL.csrfToken)} }, { fromParent: true })`,
      vmMerge.ctx,
    );
    vmMerge.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmMerge.ctx);
    vmMerge.setQuotaBlockKeys(new Set(['sandstorm_guest_claims_v1']));
    vm.runInContext(
      `globalThis.__gM2 = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gM2, 'CT');`,
      vmMerge.ctx,
    );
    vmMerge.setQuotaBlockKeys(new Set());
    vm.runInContext(
      `globalThis.__gM3 = { mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 5 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gM3, 'CT');`,
      vmMerge.ctx,
    );
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gM2, 'CT')`, vmMerge.ctx);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmMerge.ctx)).toMatchObject({ matches: 2, kills: 8 });
    vmMerge.setSyncInterceptor(null);
    vmMerge.setActiveSession(userL);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userL.user)}, profile: null, csrfToken: ${JSON.stringify(userL.csrfToken)} }, { fromParent: true })`,
      vmMerge.ctx,
    );
    expect(await readD1Counts(userL.user.id)).toEqual([3, 12]);
  });

  it('#15(5): V9 pre-existing unowned legacy career under normal, single-key, dual-key, consecutive dual-key, auto-recovery, account switch & full 10-field consistency', async () => {
    const makeLegacySeed = () =>
      JSON.stringify({
        matches: 1,
        wins: 1,
        kills: 5,
        deaths: 2,
        assists: 1,
        headshots: 2,
        damage: 510,
        mvps: 1,
        weapons: { ak47: 5 },
        maps: { dust: { played: 1, wins: 1 } },
      });

    // Scenarios 1-4: normal / guestDelta-only / dual-key (Astra V8) / career-only failure
    // All four MUST yield exact local career [3,10], guestDelta [3,10], D1 [3,10] (and stay [3,10] on repeat sync),
    // and switch to User B MUST keep User B at [0,0] with isolated cache/cosmetics (Scenario 7).
    const modes: Array<{ label: string; blockKeys: string[]; retryFirstAfterRecover?: boolean }> = [
      { label: 'normal', blockKeys: [] },
      { label: 'deltaOnly', blockKeys: ['sandstorm_guest_delta_v1'] },
      { label: 'dualKey', blockKeys: ['sandstorm_guest_delta_v1', 'sandstorm_career_v1'] },
      { label: 'careerOnly', blockKeys: ['sandstorm_career_v1'], retryFirstAfterRecover: true },
    ];
    for (const cfg of modes) {
      const userA = await registerUser(`V9旧档甲_${cfg.label}`);
      const userB = await registerUser(`V9旧档乙_${cfg.label}`);
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set('sandstorm_career_v1', makeLegacySeed());
      vm1.setQuotaBlockKeys(new Set(cfg.blockKeys));
      vm.runInContext(
        `globalThis.__gM1 = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3, deaths: 1, assists: 1, headshots: 1, damageDealt: 320 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gM1, 'CT');`,
        vm1.ctx,
      );
      vm1.setQuotaBlockKeys(new Set());
      if (cfg.retryFirstAfterRecover) {
        vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gM1, 'CT')`, vm1.ctx);
      }
      vm.runInContext(
        `globalThis.__gM2 = { mode: { id: 'comp', score: { CT: 8, T: 4 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2, deaths: 1, assists: 0, headshots: 1, damageDealt: 210 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gM2, 'CT');`,
        vm1.ctx,
      );
      // Both local career display cache AND primary guestDelta MUST be exact [3, 10]!
      const afterM2 = vm.runInContext(
        `({ career: SandstormAccount.readCareerCache(), delta: SandstormAccount.getGuestDelta(), deferred: SandstormAccount._deferredGuestDelta })`,
        vm1.ctx,
      );
      expect(afterM2.career.matches, cfg.label).toBe(3);
      expect(afterM2.career.kills, cfg.label).toBe(10);
      expect(afterM2.delta.matches, cfg.label).toBe(3);
      expect(afterM2.delta.kills, cfg.label).toBe(10);
      expect(afterM2.deferred, cfg.label).toBeNull();

      // Reload VM reusing storage -> login userA -> sync twice -> switch to userB -> re-login userA
      const vm2 = createRealAccountVm(mf, origin, vm1.storage);
      vm2.setActiveSession(userA);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
        vm2.ctx,
      );
      expect(await readD1Counts(userA.user.id), cfg.label).toEqual([3, 10]);
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(userA.user.id), cfg.label).toEqual([3, 10]);

      if (cfg.label === 'dualKey') {
        vm.runInContext(`CosmeticsV9.setWeaponNameTag('ak47', 'V9甲专属铭牌')`, vm2.ctx);
        vm2.setActiveSession(userB);
        await vm.runInContext(
          `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
          vm2.ctx,
        );
        expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);
        expect(vm.runInContext(`CosmeticsV9.getWeaponNameTag('ak47')`, vm2.ctx)).toBe('');
        expect(vm.runInContext(`SandstormAccount.readCareerCache()?._ownerUserId`, vm2.ctx)).toBe(userB.user.id);
        // Re-login userA -> still [3, 10]
        vm2.setActiveSession(userA);
        await vm.runInContext(
          `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
          vm2.ctx,
        );
        await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
        expect(await readD1Counts(userA.user.id)).toEqual([3, 10]);
      }
    }

    // Scenario 5: Two consecutive dual-key failures (legacy 1/5 + M1 1/3 dual-fail + M2 1/2 dual-fail -> recover + M3 1/4 -> EXACT [4, 14])
    const userConsec = await registerUser('V9连续双键戊');
    const vmConsec = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmConsec.ctx);
    vmConsec.storage.set('sandstorm_career_v1', makeLegacySeed());
    vmConsec.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
    vm.runInContext(
      `globalThis.__gC1 = { mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gC1, 'CT');`,
      vmConsec.ctx,
    );
    vm.runInContext(
      `globalThis.__gC2 = { mode: { id: 'comp', score: { CT: 8, T: 5 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gC2, 'CT');`,
      vmConsec.ctx,
    );
    expect(vm.runInContext(`SandstormAccount._deferredGuestDelta`, vmConsec.ctx)).toMatchObject({ matches: 3, kills: 10 });
    vmConsec.setQuotaBlockKeys(new Set());
    vm.runInContext(
      `globalThis.__gC3 = { mode: { id: 'comp', score: { CT: 8, T: 1 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gC3, 'CT');`,
      vmConsec.ctx,
    );
    // Retrying earlier blocked match objects MUST be strict no-ops
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gC1, 'CT')`, vmConsec.ctx);
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gC2, 'CT')`, vmConsec.ctx);
    const consecState = vm.runInContext(`({ career: SandstormAccount.readCareerCache(), delta: SandstormAccount.getGuestDelta() })`, vmConsec.ctx);
    expect(consecState.career).toMatchObject({ matches: 4, kills: 14 });
    expect(consecState.delta).toMatchObject({ matches: 4, kills: 14 });
    vmConsec.setActiveSession(userConsec);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userConsec.user)}, profile: null, csrfToken: ${JSON.stringify(userConsec.csrfToken)} }, { fromParent: true })`,
      vmConsec.ctx,
    );
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmConsec.ctx);
    expect(await readD1Counts(userConsec.user.id)).toEqual([4, 14]);

    // Scenario 6: Dual-key failure -> real applyAuthState/syncOnLogin automatic recovery -> repeat archive/sync/logout/retry/relogin -> stays [2, 8]
    const userAuto = await registerUser('V9自动恢复己');
    const vmAuto = createRealAccountVm(mf, origin);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmAuto.ctx);
    vmAuto.storage.set('sandstorm_career_v1', makeLegacySeed());
    vmAuto.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
    vm.runInContext(
      `globalThis.__gAuto = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gAuto, 'CT');`,
      vmAuto.ctx,
    );
    vmAuto.setQuotaBlockKeys(new Set());
    vmAuto.setActiveSession(userAuto);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userAuto.user)}, profile: null, csrfToken: ${JSON.stringify(userAuto.csrfToken)} }, { fromParent: true })`,
      vmAuto.ctx,
    );
    expect(await readD1Counts(userAuto.user.id)).toEqual([2, 8]);
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gAuto, 'CT')`, vmAuto.ctx);
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmAuto.ctx);
    expect(await readD1Counts(userAuto.user.id)).toEqual([2, 8]);
    vmAuto.setActiveSession(null);
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmAuto.ctx);
    vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gAuto, 'CT')`, vmAuto.ctx);
    expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmAuto.ctx)).toBeNull();
    expect(vm.runInContext(`SandstormAccount.readCareerCache()`, vmAuto.ctx)).toBeNull();
    vmAuto.setActiveSession(userAuto);
    await vm.runInContext(
      `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userAuto.user)}, profile: null, csrfToken: ${JSON.stringify(userAuto.csrfToken)} }, { fromParent: true })`,
      vmAuto.ctx,
    );
    await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmAuto.ctx);
    expect(await readD1Counts(userAuto.user.id)).toEqual([2, 8]);

    // Scenario 8: Full 10-field consistency (matches, wins, kills, deaths, assists, headshots, damage, mvps, weapons, maps)
    // Tested under BOTH normal storage and dual-key failure with diverse weapons/maps/win-loss/MVP data!
    for (const blockDual of [false, true]) {
      const userFull = await registerUser(blockDual ? 'V9全字段双阻庚' : 'V9全字段正常辛');
      const vmFull = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/weapons.js'), 'utf8'), vmFull.ctx);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmFull.ctx);
      // Legacy: 1 match, 1 win, 5 kills (ak47:3, deagle:2), 2 deaths, 1 assist, 2 headshots, 540 dmg, 1 mvp, dust 1/1
      vmFull.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({
          matches: 1,
          wins: 1,
          kills: 5,
          deaths: 2,
          assists: 1,
          headshots: 2,
          damage: 540,
          mvps: 1,
          weapons: { ak47: 3, deagle: 2 },
          maps: { dust: { played: 1, wins: 1 } },
        }),
      );
      if (blockDual) {
        vmFull.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
      }
      // Match 1 (LOSS on dust, non-MVP): 0 win, 4 kills (m4a4:3, awp:1), 5 deaths, 2 assists, 1 headshot, 430 dmg, 0 mvp
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({
          mode: { id: 'comp', score: { CT: 4, T: 8 } },
          map: { id: 'dust' },
          actors: [
            { id: 1, isPlayer: true, team: 'CT', kills: 4, deaths: 5, assists: 2, headshots: 1, damageDealt: 430, weaponKills: { m4a4: 3, awp: 1 } },
            { id: 2, isPlayer: false, team: 'T', kills: 12, deaths: 2, assists: 1, headshots: 5, damageDealt: 1200 },
          ],
        }, 'T')`,
        vmFull.ctx,
      );
      vmFull.setQuotaBlockKeys(new Set());
      // Match 2 (WIN on frost, MVP): 1 win, 6 kills (ak47:4, awp:2), 3 deaths, 4 assists, 3 headshots, 710 dmg, 1 mvp
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({
          mode: { id: 'comp', score: { CT: 8, T: 6 } },
          map: { id: 'frost' },
          actors: [
            { id: 1, isPlayer: true, team: 'CT', kills: 6, deaths: 3, assists: 4, headshots: 3, damageDealt: 710, weaponKills: { ak47: 4, awp: 2 } },
            { id: 2, isPlayer: false, team: 'T', kills: 3, deaths: 6, assists: 0, headshots: 1, damageDealt: 300 },
          ],
        }, 'CT')`,
        vmFull.ctx,
      );

      const expected10 = {
        matches: 3,
        wins: 2,
        kills: 15,
        deaths: 10,
        assists: 7,
        headshots: 6,
        damage: 1680,
        mvps: 2,
        weapons: { ak47: 7, deagle: 2, m4a4: 3, awp: 3 },
        maps: { dust: { played: 2, wins: 1 }, frost: { played: 1, wins: 1 } },
      };

      const localAfter = vm.runInContext(
        `({ career: SandstormAccount.readCareerCache(), delta: SandstormAccount.getGuestDelta() })`,
        vmFull.ctx,
      );
      for (const bucket of [localAfter.career, localAfter.delta]) {
        expect(bucket.matches).toBe(expected10.matches);
        expect(bucket.wins).toBe(expected10.wins);
        expect(bucket.kills).toBe(expected10.kills);
        expect(bucket.deaths).toBe(expected10.deaths);
        expect(bucket.assists).toBe(expected10.assists);
        expect(bucket.headshots).toBe(expected10.headshots);
        expect(bucket.damage).toBe(expected10.damage);
        expect(bucket.mvps).toBe(expected10.mvps);
        expect(bucket.weapons).toEqual(expected10.weapons);
        expect(bucket.maps).toEqual(expected10.maps);
      }

      vmFull.setActiveSession(userFull);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userFull.user)}, profile: null, csrfToken: ${JSON.stringify(userFull.csrfToken)} }, { fromParent: true })`,
        vmFull.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmFull.ctx);
      expect(await readD1Counts(userFull.user.id)).toEqual([3, 15]);
      const d1Total = await readD1CareerTotal(userFull.user.id);
      expect(d1Total.matches).toBe(expected10.matches);
      expect(d1Total.wins).toBe(expected10.wins);
      expect(d1Total.kills).toBe(expected10.kills);
      expect(d1Total.deaths).toBe(expected10.deaths);
      expect(d1Total.assists).toBe(expected10.assists);
      expect(d1Total.headshots).toBe(expected10.headshots);
      expect(d1Total.damage).toBe(expected10.damage);
      expect(d1Total.mvps).toBe(expected10.mvps);
      expect(d1Total.weapons).toEqual(expected10.weapons);
      expect(d1Total.maps).toEqual(expected10.maps);
    }
  });

  it('#15(6a): V10 crash-consistent batch-identity across clear-ok, career-clear-fail (Astra V9 isolated), crash-snapshot-before-clear (Astra V9 restart) & genuine primary-fail retention', async () => {
    const makeLegacySeed = () =>
      JSON.stringify({
        matches: 1,
        wins: 1,
        kills: 5,
        deaths: 1,
        assists: 0,
        headshots: 2,
        damage: 500,
        mvps: 1,
        weapons: { ak47: 5 },
        maps: { dust: { played: 1, wins: 1 } },
      });

    // Scenarios 1 & 2: Primary ok + career marker clear ok (false) AND career marker clear fail (true, Astra V9 isolated)
    for (const failCareerOnSecond of [false, true]) {
      const user = await registerUser(failCareerOnSecond ? 'V10孤立清标失败' : 'V10正常清标');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set('sandstorm_career_v1', makeLegacySeed());
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vm1.ctx,
      );
      const batchId1 = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vm1.ctx);
      expect(typeof batchId1).toBe('string');
      expect(batchId1).toMatch(/^ub_/);
      expect(vm.runInContext(`SandstormAccount.getDeferredPendingBatchId()`, vm1.ctx)).toBe(batchId1);

      vm1.setQuotaBlockKeys(new Set(failCareerOnSecond ? ['sandstorm_career_v1'] : []));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );

      const primaryAfter2 = vm.runInContext(`SandstormAccount.getGuestDelta()`, vm1.ctx);
      expect(primaryAfter2).toMatchObject({ matches: 3, kills: 10, includesLegacyCareer: true });
      expect(primaryAfter2.absorbedPendingBatchIds).toContain(batchId1);
      if (failCareerOnSecond) {
        expect(vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vm1.ctx)).toBe(batchId1);
      } else {
        expect(vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta`, vm1.ctx)).toBeUndefined();
      }

      // Reload fresh VM from same storage -> login -> sync twice -> EXACT [3, 10]
      const vm2 = createRealAccountVm(mf, origin, vm1.storage);
      vm2.setActiveSession(user);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(user.user)}, profile: null, csrfToken: ${JSON.stringify(user.csrfToken)} }, { fromParent: true })`,
        vm2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(user.user.id)).toEqual([3, 10]);
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(user.user.id)).toEqual([3, 10]);

      // Verify server payload stripped all client batch/legacy metadata
      const syncReq = vm2.capturedRequests.find((r) => r.parsed.careerDelta);
      expect(syncReq?.parsed.careerDelta).toMatchObject({ matches: 3, kills: 10 });
      expect(syncReq?.parsed.careerDelta.batchId).toBeUndefined();
      expect(syncReq?.parsed.careerDelta.absorbedPendingBatchIds).toBeUndefined();
      expect(syncReq?.parsed.careerDelta.includesLegacyCareer).toBeUndefined();
    }

    // Scenario 3: Primary ok + immediate snapshot right after guest_delta write BEFORE clear (Astra V9 restart)
    {
      const userSnap = await registerUser('V10写入中断快照');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set('sandstorm_career_v1', makeLegacySeed());
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vm1.ctx,
      );
      vm1.setQuotaBlockKeys(new Set());
      let crashSnapshot: Map<string, string> | undefined;
      const origSet = vm1.storage.set.bind(vm1.storage);
      vm1.storage.set = (key: string, val: string) => {
        origSet(key, val);
        if (key === 'sandstorm_guest_delta_v1' && !crashSnapshot) {
          crashSnapshot = new Map(vm1.storage);
        }
        return vm1.storage;
      };
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );
      expect(crashSnapshot).toBeDefined();
      expect(JSON.parse(crashSnapshot!.get('sandstorm_guest_delta_v1')!).kills).toBe(10);
      expect(JSON.parse(crashSnapshot!.get('sandstorm_career_v1')!)._unpersistedGuestDelta?.kills).toBe(8);

      const vmCrashReload = createRealAccountVm(mf, origin, crashSnapshot);
      vmCrashReload.setActiveSession(userSnap);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userSnap.user)}, profile: null, csrfToken: ${JSON.stringify(userSnap.csrfToken)} }, { fromParent: true })`,
        vmCrashReload.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmCrashReload.ctx);
      expect(await readD1Counts(userSnap.user.id)).toEqual([3, 10]);
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmCrashReload.ctx);
      expect(await readD1Counts(userSnap.user.id)).toEqual([3, 10]);
    }

    // Scenario 4: Primary fail + career retains genuine independent pending stats -> reload + login ([2,8] and multi-fail [3,10], zero loss)
    {
      const userKeep1 = await registerUser('V10真未迁移保活单局');
      const vmK1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmK1.ctx);
      vmK1.storage.set('sandstorm_career_v1', makeLegacySeed());
      vmK1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vmK1.ctx,
      );
      // Retrying flush while still blocked keeps deferred pending batchId stable
      const stableBid = vm.runInContext(`SandstormAccount.getDeferredPendingBatchId()`, vmK1.ctx);
      expect(vm.runInContext(`SandstormAccount.flushDeferredGuestDelta()`, vmK1.ctx)).toBe(false);
      expect(vm.runInContext(`SandstormAccount.getDeferredPendingBatchId()`, vmK1.ctx)).toBe(stableBid);

      const vmK1Reload = createRealAccountVm(mf, origin, vmK1.storage);
      vmK1Reload.setActiveSession(userKeep1);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userKeep1.user)}, profile: null, csrfToken: ${JSON.stringify(userKeep1.csrfToken)} }, { fromParent: true })`,
        vmK1Reload.ctx,
      );
      expect(await readD1Counts(userKeep1.user.id)).toEqual([2, 8]);

      // Consecutive primary failure across reload -> allocates new batchId while retaining old -> recovers [3, 10]
      const userKeep2 = await registerUser('V10真未迁移保活两局');
      const vmK2a = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmK2a.ctx);
      vmK2a.storage.set('sandstorm_career_v1', makeLegacySeed());
      vmK2a.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vmK2a.ctx,
      );
      const bidFirst = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vmK2a.ctx);
      const vmK2b = createRealAccountVm(mf, origin, vmK2a.storage);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmK2b.ctx);
      vmK2b.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vmK2b.ctx,
      );
      const bidSecond = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vmK2b.ctx);
      expect(bidSecond).toMatch(/^ub_/);
      expect(bidSecond).not.toBe(bidFirst);
      expect(vm.runInContext(`SandstormAccount._deferredPendingBatchIds.has(${JSON.stringify(bidFirst)})`, vmK2b.ctx)).toBe(true);
      expect(vm.runInContext(`SandstormAccount._deferredPendingBatchIds.has(${JSON.stringify(bidSecond)})`, vmK2b.ctx)).toBe(true);

      const vmK2c = createRealAccountVm(mf, origin, vmK2b.storage);
      vmK2c.setActiveSession(userKeep2);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userKeep2.user)}, profile: null, csrfToken: ${JSON.stringify(userKeep2.csrfToken)} }, { fromParent: true })`,
        vmK2c.ctx,
      );
      expect(await readD1Counts(userKeep2.user.id)).toEqual([3, 10]);
    }
  });

  it('#15(6b): V10 absorbed ub_1 + independent new match ub_2 (primary-fail & primary-ok -> [4,14]), repeated reloads/syncs & A->logout->B->A isolation', async () => {
    const makeLegacySeed = () =>
      JSON.stringify({
        matches: 1,
        wins: 1,
        kills: 5,
        deaths: 1,
        assists: 0,
        headshots: 2,
        damage: 500,
        mvps: 1,
        weapons: { ak47: 5 },
        maps: { dust: { played: 1, wins: 1 } },
      });

    // Scenario 5 (both ub_2 primary-fail and ub_2 primary-ok) + Scenario 6 (repeated reloads & repeated syncs)
    for (const failPrimaryOnThird of [true, false]) {
      const user = await registerUser(failPrimaryOnThird ? 'V10新批次阻断甲' : 'V10新批次成功乙');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set('sandstorm_career_v1', makeLegacySeed());
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vm1.ctx,
      );
      const ub1 = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vm1.ctx);
      // Match 2 writes 3/10 absorbing ub1, career clear fails -> stale ub1 remains on disk
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );

      // Reload with stale ub1 still on disk -> play independent Match 3 (+1 match, +4 kills)
      const vm2 = createRealAccountVm(mf, origin, vm1.storage);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm2.ctx);
      vm2.setQuotaBlockKeys(new Set(failPrimaryOnThird ? ['sandstorm_guest_delta_v1'] : []));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
        vm2.ctx,
      );

      if (failPrimaryOnThird) {
        const unp3 = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta`, vm2.ctx);
        expect(unp3).toMatchObject({ matches: 1, kills: 4 });
        expect(unp3.batchId).toMatch(/^ub_/);
        expect(unp3.batchId).not.toBe(ub1);
      } else {
        const delta3 = vm.runInContext(`SandstormAccount.getGuestDelta()`, vm2.ctx);
        expect(delta3).toMatchObject({ matches: 4, kills: 14 });
        expect(delta3.absorbedPendingBatchIds).toContain(ub1);
      }

      // Scenario 6: Repeated reloads + repeated syncs MUST converge to and stay at EXACT [4, 14]
      for (let reloadIdx = 0; reloadIdx < 3; reloadIdx += 1) {
        const vmReload = createRealAccountVm(mf, origin, vm2.storage);
        vmReload.setActiveSession(user);
        await vm.runInContext(
          `SandstormAccount.applyAuthState({ user: ${JSON.stringify(user.user)}, profile: null, csrfToken: ${JSON.stringify(user.csrfToken)} }, { fromParent: true })`,
          vmReload.ctx,
        );
        await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmReload.ctx);
        expect(await readD1Counts(user.user.id)).toEqual([4, 14]);
      }
    }

    // Scenario 7: User A completes migration -> logout -> User B logs in (B=[0,0]) -> User A re-logs in (no growth)
    {
      const userA = await registerUser('V10切换隔离甲');
      const userB = await registerUser('V10切换隔离乙');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set('sandstorm_career_v1', makeLegacySeed());
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vm1.ctx,
      );
      const ub1 = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vm1.ctx);
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );

      // Reload -> User A logs in and completes migration
      const vmA = createRealAccountVm(mf, origin, vm1.storage);
      vmA.setActiveSession(userA);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
        vmA.ctx,
      );
      expect(await readD1Counts(userA.user.id)).toEqual([3, 10]);
      expect(vm.runInContext(`SandstormAccount.getSyncMeta().absorbedPendingBatchIds`, vmA.ctx)).toContain(ub1);

      // Logout A -> verify absorbedPendingBatchIds survives logout -> User B logs in -> B=[0,0]
      vmA.setActiveSession(null);
      await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vmA.ctx);
      expect(vm.runInContext(`SandstormAccount.getSyncMeta().absorbedPendingBatchIds`, vmA.ctx)).toContain(ub1);

      const vmB = createRealAccountVm(mf, origin, vmA.storage);
      vmB.setActiveSession(userB);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
        vmB.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmB.ctx);
      expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);
      expect(vm.runInContext(`SandstormAccount.getSyncMeta().absorbedPendingBatchIds`, vmB.ctx)).toContain(ub1);

      // User A re-logs in -> stays [3, 10], zero growth
      const vmA2 = createRealAccountVm(mf, origin, vmB.storage);
      vmA2.setActiveSession(userA);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
        vmA2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmA2.ctx);
      expect(await readD1Counts(userA.user.id)).toEqual([3, 10]);
      expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);
    }
  });

  it('#15(6c): V10 claimed -> parked -> settled while stale career marker persists & pre-V10 backward compatibility (no-batchId _unpersistedGuestDelta & _unpersistedGuestMatches)', async () => {
    // Scenario 8: Primary claimed -> parked -> settled while stale career marker STILL fails to clear/remove -> reload + login A/B (no resurrection!)
    {
      const userA = await registerUser('V10暂存结算防复活甲');
      const userB = await registerUser('V10暂存结算防复活乙');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({ matches: 1, wins: 1, kills: 5, deaths: 1, assists: 0, headshots: 2, damage: 500, mvps: 1, weapons: { ak47: 5 }, maps: { dust: { played: 1, wins: 1 } } }),
      );
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vm1.ctx,
      );
      const staleCareerRaw = vm1.storage.get('sandstorm_career_v1')!;
      const ub1 = JSON.parse(staleCareerRaw)._unpersistedGuestDelta.batchId;
      expect(ub1).toMatch(/^ub_/);

      // M2 writes 3/10 absorbing ub1 while career write is blocked
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );

      // User A logs in -> claims 3/10 (preserving ub1 & includesLegacyCareer) -> server returns 503
      vm1.setSyncInterceptor(async () => new Response('down', { status: 503 }));
      vm1.setActiveSession(userA);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
        vm1.ctx,
      );
      const claimedPrimary = vm.runInContext(`SandstormAccount.getGuestDelta()`, vm1.ctx);
      expect(claimedPrimary.claimedBy).toBe(userA.user.id);
      expect(claimedPrimary.absorbedPendingBatchIds).toContain(ub1);
      expect(claimedPrimary.includesLegacyCareer).toBe(true);

      // Logout A, and simulate stale career marker surviving on disk (e.g. removeItem failed/crash)
      vm1.setActiveSession(null);
      await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vm1.ctx);
      vm1.storage.set('sandstorm_career_v1', staleCareerRaw);

      // Guest plays M3 (+1 match, +4 kills) while career STILL blocked -> parks A's 3/10 (preserving ub1 & includesLegacyCareer!)
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
        vm1.ctx,
      );
      const parkedAfterM3 = vm.runInContext(`SandstormAccount._readParkedGuestClaims()`, vm1.ctx);
      const parkedEntry = parkedAfterM3[claimedPrimary.claimId];
      expect(parkedEntry).toBeDefined();
      expect(parkedEntry.absorbedPendingBatchIds).toContain(ub1);
      expect(parkedEntry.includesLegacyCareer).toBe(true);
      expect(vm.runInContext(`SandstormAccount._isPendingBatchAbsorbed(${JSON.stringify(ub1)})`, vm1.ctx)).toBe(true);

      // Reload and let User A settle BOTH parked (3/10) and primary (1/4), while stale career STILL refuses to clear/remove!
      const vmSettle = createRealAccountVm(mf, origin, vm1.storage);
      vmSettle.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      const origRemove = vmSettle.ctx.localStorage.removeItem;
      vmSettle.ctx.localStorage.removeItem = (k: string) => {
        if (k === 'sandstorm_career_v1') throw new Error('simulated career remove failure');
        return origRemove(k);
      };
      vmSettle.setActiveSession(userA);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
        vmSettle.ctx,
      );
      expect(await readD1Counts(userA.user.id)).toEqual([4, 14]);
      // Stale career is STILL on disk with ub1, AND sync_meta durably recorded ub1 + legacyMigrated=true via write-ahead!
      expect(JSON.parse(vmSettle.storage.get('sandstorm_career_v1')!)._unpersistedGuestDelta.batchId).toBe(ub1);
      const settledMeta = vm.runInContext(`SandstormAccount.getSyncMeta()`, vmSettle.ctx);
      expect(settledMeta.absorbedPendingBatchIds).toContain(ub1);
      expect(settledMeta.legacyMigrated).toBe(true);

      // Reload with stale career STILL on disk -> login A + sync x2 -> NO resurrection!
      const vmReloadA = createRealAccountVm(mf, origin, vmSettle.storage);
      vmReloadA.setActiveSession(userA);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userA.user)}, profile: null, csrfToken: ${JSON.stringify(userA.csrfToken)} }, { fromParent: true })`,
        vmReloadA.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmReloadA.ctx);
      expect(await readD1Counts(userA.user.id)).toEqual([4, 14]);

      // Even if stale career is still on disk AND legacyMigrated were forced false, absorbed ub1 STILL blocks promotion for User B!
      vmReloadA.storage.set('sandstorm_career_v1', staleCareerRaw);
      const metaRaw = JSON.parse(vmReloadA.storage.get('sandstorm_sync_meta_v1')!);
      vmReloadA.storage.set('sandstorm_sync_meta_v1', JSON.stringify({ ...metaRaw, ownerUserId: '', legacyMigrated: false }));
      const vmReloadB = createRealAccountVm(mf, origin, vmReloadA.storage);
      vmReloadB.setActiveSession(userB);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userB.user)}, profile: null, csrfToken: ${JSON.stringify(userB.csrfToken)} }, { fromParent: true })`,
        vmReloadB.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmReloadB.ctx);
      expect(await readD1Counts(userB.user.id)).toEqual([0, 0]);
      expect(await readD1Counts(userA.user.id)).toEqual([4, 14]);
    }

    // Scenario 9a: Pre-V10 backward compatibility — no-batchId _unpersistedGuestDelta (direct recovery AND upgrade on failure)
    {
      const userCompat1 = await registerUser('V10兼容无批次直接恢复');
      const vmC1 = createRealAccountVm(mf, origin);
      vmC1.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({
          matches: 2,
          wins: 1,
          kills: 7,
          deaths: 3,
          assists: 1,
          headshots: 2,
          damage: 700,
          mvps: 1,
          weapons: { ak47: 7 },
          maps: { dust: { played: 2, wins: 1 } },
          _unpersistedGuestDelta: {
            matches: 1,
            wins: 1,
            kills: 3,
            deaths: 1,
            assists: 1,
            headshots: 1,
            damage: 300,
            mvps: 1,
            weapons: { ak47: 3 },
            maps: { dust: { played: 1, wins: 1 } },
          },
          _unpersistedGuestMatches: 1,
        }),
      );
      vmC1.setActiveSession(userCompat1);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userCompat1.user)}, profile: null, csrfToken: ${JSON.stringify(userCompat1.csrfToken)} }, { fromParent: true })`,
        vmC1.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmC1.ctx);
      expect(await readD1Counts(userCompat1.user.id)).toEqual([1, 3]);

      // Upgrade path: pre-V10 no-batchId _unpersistedGuestDelta + new match failing guest_delta -> upgrades with fresh ub_* batchId
      const userCompatUp = await registerUser('V10兼容无批次升级');
      const vmCUp = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vmCUp.ctx);
      vmCUp.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({
          matches: 1,
          wins: 1,
          kills: 3,
          _unpersistedGuestDelta: { matches: 1, wins: 1, kills: 3, weapons: { ak47: 3 }, maps: { dust: { played: 1, wins: 1 } } },
          _unpersistedGuestMatches: 1,
        }),
      );
      vmCUp.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
        vmCUp.ctx,
      );
      const upgradedMarker = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta`, vmCUp.ctx);
      expect(upgradedMarker).toMatchObject({ matches: 2, kills: 7 });
      expect(upgradedMarker.batchId).toMatch(/^ub_/);

      const vmCUp2 = createRealAccountVm(mf, origin, vmCUp.storage);
      vmCUp2.setActiveSession(userCompatUp);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userCompatUp.user)}, profile: null, csrfToken: ${JSON.stringify(userCompatUp.csrfToken)} }, { fromParent: true })`,
        vmCUp2.ctx,
      );
      expect(await readD1Counts(userCompatUp.user.id)).toEqual([2, 7]);
    }

    // Scenario 9b: Pre-V10 backward compatibility — _unpersistedGuestMatches > 0 without _unpersistedGuestDelta
    {
      const userCompat2 = await registerUser('V10兼容旧计数字段');
      const vmC2 = createRealAccountVm(mf, origin);
      vmC2.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({
          matches: 2,
          wins: 1,
          kills: 6,
          deaths: 2,
          assists: 1,
          headshots: 2,
          damage: 640,
          mvps: 1,
          weapons: { ak47: 6 },
          maps: { dust: { played: 2, wins: 1 } },
          _unpersistedGuestMatches: 2,
        }),
      );
      vmC2.setActiveSession(userCompat2);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userCompat2.user)}, profile: null, csrfToken: ${JSON.stringify(userCompat2.csrfToken)} }, { fromParent: true })`,
        vmC2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmC2.ctx);
      expect(await readD1Counts(userCompat2.user.id)).toEqual([2, 6]);
    }
  });

  it('#15(6d): V10 full 10-field conservation with distinct per-match maps/weapons/stats across career-clear-fail, crash-snapshot & deep-copy isolation', async () => {
    const expected10 = {
      matches: 3,
      wins: 2,
      kills: 14,
      deaths: 9,
      assists: 6,
      headshots: 5,
      damage: 1590,
      mvps: 2,
      weapons: { ak47: 5, deagle: 2, m4a4: 3, awp: 3, usp: 1 },
      maps: {
        dust: { played: 1, wins: 1 },
        frost: { played: 1, wins: 0 },
        mirage: { played: 1, wins: 1 },
      },
    };

    for (const mode of ['careerClearFail', 'crashSnapshot'] as const) {
      const user = await registerUser(mode === 'careerClearFail' ? 'V10十字段清标失败' : 'V10十字段崩溃快照');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/weapons.js'), 'utf8'), vm1.ctx);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);

      // Legacy: dust (WIN, MVP), 5 kills (ak47:3, deagle:2), 2 deaths, 1 assist, 2 hs, 540 dmg, 1 mvp
      vm1.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({
          matches: 1,
          wins: 1,
          kills: 5,
          deaths: 2,
          assists: 1,
          headshots: 2,
          damage: 540,
          mvps: 1,
          weapons: { ak47: 3, deagle: 2 },
          maps: { dust: { played: 1, wins: 1 } },
        }),
      );

      // Match 1 (guest_delta blocked): frost (LOSS, non-MVP), 4 kills (m4a4:3, awp:1), 5 deaths, 2 assists, 1 hs, 430 dmg, 0 mvp
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({
          mode: { id: 'comp', score: { CT: 4, T: 8 } },
          map: { id: 'frost' },
          actors: [
            { id: 1, isPlayer: true, team: 'CT', kills: 4, deaths: 5, assists: 2, headshots: 1, damageDealt: 430, weaponKills: { m4a4: 3, awp: 1 } },
            { id: 2, isPlayer: false, team: 'T', kills: 12, deaths: 2, assists: 1, headshots: 5, damageDealt: 1200 },
          ],
        }, 'T')`,
        vm1.ctx,
      );

      // Verify deep-copy isolation: mutating returned objects must NOT mutate internal _deferredGuestDelta
      const deepCopySafe = vm.runInContext(
        `(() => {
          const copy = SandstormAccount._collectPendingUnpersistedGuestDelta();
          copy.weapons.ak47 = 999;
          copy.maps.dust.played = 999;
          return {
            ak47: SandstormAccount._deferredGuestDelta.weapons.ak47,
            dustPlayed: SandstormAccount._deferredGuestDelta.maps.dust.played,
          };
        })()`,
        vm1.ctx,
      );
      expect(deepCopySafe).toEqual({ ak47: 3, dustPlayed: 1 });

      // Match 2: mirage (WIN, MVP), 5 kills (ak47:2, awp:2, usp:1), 2 deaths, 3 assists, 2 hs, 620 dmg, 1 mvp
      let snapshot: Map<string, string> | undefined;
      if (mode === 'careerClearFail') {
        vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      } else {
        vm1.setQuotaBlockKeys(new Set());
        const origSet = vm1.storage.set.bind(vm1.storage);
        vm1.storage.set = (key: string, val: string) => {
          origSet(key, val);
          if (key === 'sandstorm_guest_delta_v1' && !snapshot) {
            snapshot = new Map(vm1.storage);
          }
          return vm1.storage;
        };
      }
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({
          mode: { id: 'comp', score: { CT: 8, T: 5 } },
          map: { id: 'mirage' },
          actors: [
            { id: 1, isPlayer: true, team: 'CT', kills: 5, deaths: 2, assists: 3, headshots: 2, damageDealt: 620, weaponKills: { ak47: 2, awp: 2, usp: 1 } },
            { id: 2, isPlayer: false, team: 'T', kills: 3, deaths: 5, assists: 0, headshots: 1, damageDealt: 300 },
          ],
        }, 'CT')`,
        vm1.ctx,
      );

      const reloadStorage = mode === 'crashSnapshot' ? snapshot! : vm1.storage;
      expect(reloadStorage).toBeDefined();
      const vm2 = createRealAccountVm(mf, origin, reloadStorage);
      vm2.setActiveSession(user);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(user.user)}, profile: null, csrfToken: ${JSON.stringify(user.csrfToken)} }, { fromParent: true })`,
        vm2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);

      expect(await readD1Counts(user.user.id), mode).toEqual([3, 14]);
      const d1Total = await readD1CareerTotal(user.user.id);
      expect(d1Total.matches, mode).toBe(expected10.matches);
      expect(d1Total.wins, mode).toBe(expected10.wins);
      expect(d1Total.kills, mode).toBe(expected10.kills);
      expect(d1Total.deaths, mode).toBe(expected10.deaths);
      expect(d1Total.assists, mode).toBe(expected10.assists);
      expect(d1Total.headshots, mode).toBe(expected10.headshots);
      expect(d1Total.damage, mode).toBe(expected10.damage);
      expect(d1Total.mvps, mode).toBe(expected10.mvps);
      expect(d1Total.weapons, mode).toEqual(expected10.weapons);
      expect(d1Total.maps, mode).toEqual(expected10.maps);

      // Verify clean server sync payload (zero internal batch/legacy metadata leaked)
      const syncReq = vm2.capturedRequests.find((r) => r.parsed.careerDelta);
      expect(syncReq?.parsed.careerDelta.batchId).toBeUndefined();
      expect(syncReq?.parsed.careerDelta.absorbedPendingBatchIds).toBeUndefined();
      expect(syncReq?.parsed.careerDelta.includesLegacyCareer).toBeUndefined();

      // Re-sync idempotency across all 10 fields
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      const d1AfterResync = await readD1CareerTotal(user.user.id);
      expect(d1AfterResync.matches, mode).toBe(expected10.matches);
      expect(d1AfterResync.wins, mode).toBe(expected10.wins);
      expect(d1AfterResync.kills, mode).toBe(expected10.kills);
      expect(d1AfterResync.deaths, mode).toBe(expected10.deaths);
      expect(d1AfterResync.assists, mode).toBe(expected10.assists);
      expect(d1AfterResync.headshots, mode).toBe(expected10.headshots);
      expect(d1AfterResync.damage, mode).toBe(expected10.damage);
      expect(d1AfterResync.mvps, mode).toBe(expected10.mvps);
      expect(d1AfterResync.weapons, mode).toEqual(expected10.weapons);
      expect(d1AfterResync.maps, mode).toEqual(expected10.maps);
    }
  });

  it('#15(6e): V10 adversarial hardening — memCache upgrade preserves active pending ub_2, reload-before-logout preserves deferred legacy, pre-V10 unbatched sentinel blocks clear-fail double-count, and sync_meta+career settle failure keeps durable proof', async () => {
    // 1. Bug #1 (M27 / L2-4): G1(3k) dual-fail -> G2(2k) delta-ok career-fail -> G3(4k) dual-fail (memCache holds active ub_2) ->
    //    career-only recovers -> retry old consumed G1 -> MUST NOT strip G3's unabsorbed ub_2 -> reload + login = EXACT [3, 9]
    {
      const userM27 = await registerUser('V10对抗M27保活');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
      vm.runInContext(
        `globalThis.__gM27_1 = { mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }; Game.prototype.recordCareerLocal.call(globalThis.__gM27_1, 'CT');`,
        vm1.ctx,
      );
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1', 'sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 2 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 4 }] }, 'CT')`,
        vm1.ctx,
      );
      // Recover career ONLY while guest_delta stays blocked, then retry old consumed G1
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(`Game.prototype.recordCareerLocal.call(globalThis.__gM27_1, 'CT')`, vm1.ctx);
      const diskAfterRetry = vm.runInContext(`SandstormAccount.readCareerCache()`, vm1.ctx);
      expect(diskAfterRetry?.matches).toBe(3);
      expect(diskAfterRetry?._unpersistedGuestDelta).toMatchObject({ matches: 1, kills: 4 });
      expect(diskAfterRetry?._unpersistedGuestDelta?.batchId).toMatch(/^ub_/);

      const vm2 = createRealAccountVm(mf, origin, vm1.storage);
      vm2.setActiveSession(userM27);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userM27.user)}, profile: null, csrfToken: ${JSON.stringify(userM27.csrfToken)} }, { fromParent: true })`,
        vm2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(userM27.user.id)).toEqual([3, 9]);
    }

    // 2. Bug #2 (M20 / L2-6B): Legacy 1/5 -> login A with guest_delta blocked -> RELOAD (RAM flag wiped) -> logout -> login A -> EXACT [1, 5]
    {
      const userM20 = await registerUser('V10对抗M20旧档登出保活');
      const vm1 = createRealAccountVm(mf, origin);
      vm1.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({ matches: 1, wins: 1, kills: 5, deaths: 1, assists: 0, headshots: 2, damage: 500, mvps: 1, weapons: { ak47: 5 }, maps: { dust: { played: 1, wins: 1 } } }),
      );
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm1.setActiveSession(userM20);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userM20.user)}, profile: null, csrfToken: ${JSON.stringify(userM20.csrfToken)} }, { fromParent: true })`,
        vm1.ctx,
      );
      expect(await readD1Counts(userM20.user.id)).toEqual([0, 0]);
      // Reload before logout (wipes RAM _legacyPromotionDeferred) -> logout -> must preserve legacy 1/5 & legacyMigrated=false
      const vm2 = createRealAccountVm(mf, origin, vm1.storage);
      vm2.setActiveSession(null);
      await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, vm2.ctx);
      expect(vm.runInContext(`SandstormAccount.readCareerCache()`, vm2.ctx)).toMatchObject({ matches: 1, kills: 5 });
      expect(vm.runInContext(`SandstormAccount.getSyncMeta().legacyMigrated`, vm2.ctx)).toBe(false);

      // Recover & login A -> migrates EXACT [1, 5]
      vm2.setActiveSession(userM20);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userM20.user)}, profile: null, csrfToken: ${JSON.stringify(userM20.csrfToken)} }, { fromParent: true })`,
        vm2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(userM20.user.id)).toEqual([1, 5]);
    }

    // 3. Bug #3 (M31/M33 / L2-5B): Pre-V10 no-batchId _unpersistedGuestDelta AND _unpersistedGuestMatches > 0 under career-clear-fail -> EXACT [3, 10]
    for (const variant of ['unbatchedDelta', 'legacyMatchesCount'] as const) {
      const userM31 = await registerUser(variant === 'unbatchedDelta' ? 'V10对抗M31无批清标失败' : 'V10对抗M33旧计数清标失败');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      const seedObj: Record<string, any> = {
        matches: 2,
        wins: 2,
        kills: 8,
        deaths: 2,
        assists: 0,
        headshots: 3,
        damage: 800,
        mvps: 2,
        weapons: { ak47: 8 },
        maps: { dust: { played: 2, wins: 2 } },
        _unpersistedGuestMatches: 2,
      };
      if (variant === 'unbatchedDelta') {
        seedObj._unpersistedGuestDelta = {
          matches: 2,
          wins: 2,
          kills: 8,
          deaths: 2,
          assists: 0,
          headshots: 3,
          damage: 800,
          mvps: 2,
          weapons: { ak47: 8 },
          maps: { dust: { played: 2, wins: 2 } },
        };
      }
      vm1.storage.set('sandstorm_career_v1', JSON.stringify(seedObj));
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );
      expect(vm.runInContext(`SandstormAccount.getGuestDelta().absorbedPendingBatchIds`, vm1.ctx)).toContain('ub_legacy_unbatched');

      const vm2 = createRealAccountVm(mf, origin, vm1.storage);
      vm2.setActiveSession(userM31);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userM31.user)}, profile: null, csrfToken: ${JSON.stringify(userM31.csrfToken)} }, { fromParent: true })`,
        vm2.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(userM31.user.id), variant).toEqual([3, 10]);
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vm2.ctx);
      expect(await readD1Counts(userM31.user.id), variant).toEqual([3, 10]);
    }

    // 4. Bug #4 (M16 / L2-6C): Both sync_meta setItem AND career removeItem/setItem fail during _settleGuestDeltaClaim ->
    //    keeps guest_delta durable proof without infinite recursion -> reload with faults lifted + login A = EXACT [3, 10]
    {
      const userM16 = await registerUser('V10对抗M16双写失败结算');
      const vm1 = createRealAccountVm(mf, origin);
      vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/game.js'), 'utf8'), vm1.ctx);
      vm1.storage.set(
        'sandstorm_career_v1',
        JSON.stringify({ matches: 1, wins: 1, kills: 5, deaths: 1, assists: 0, headshots: 2, damage: 500, mvps: 1, weapons: { ak47: 5 }, maps: { dust: { played: 1, wins: 1 } } }),
      );
      vm1.setQuotaBlockKeys(new Set(['sandstorm_guest_delta_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 3 }] }, 'CT')`,
        vm1.ctx,
      );
      const ub1 = vm.runInContext(`SandstormAccount.readCareerCache()?._unpersistedGuestDelta?.batchId`, vm1.ctx);
      vm1.setQuotaBlockKeys(new Set(['sandstorm_career_v1']));
      vm.runInContext(
        `Game.prototype.recordCareerLocal.call({ mode: { id: 'comp', score: { CT: 8, T: 3 } }, map: { id: 'dust' }, actors: [{ id: 1, isPlayer: true, team: 'CT', kills: 2 }] }, 'CT')`,
        vm1.ctx,
      );

      // Reload & login A while BOTH sandstorm_sync_meta_v1 setItem AND sandstorm_career_v1 setItem/removeItem fail during settle!
      const vmFailSettle = createRealAccountVm(mf, origin, vm1.storage);
      vmFailSettle.setQuotaBlockKeys(new Set(['sandstorm_sync_meta_v1', 'sandstorm_career_v1']));
      const origRemove = vmFailSettle.ctx.localStorage.removeItem;
      vmFailSettle.ctx.localStorage.removeItem = (k: string) => {
        if (k === 'sandstorm_career_v1') throw new Error('simulated career remove failure');
        return origRemove(k);
      };
      vmFailSettle.setActiveSession(userM16);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userM16.user)}, profile: null, csrfToken: ${JSON.stringify(userM16.csrfToken)} }, { fromParent: true })`,
        vmFailSettle.ctx,
      );
      expect(await readD1Counts(userM16.user.id)).toEqual([3, 10]);
      // Durable absorption proof MUST still exist in sandstorm_guest_delta_v1 because neither sync_meta nor career cleanup succeeded!
      const survivingDelta = JSON.parse(vmFailSettle.storage.get('sandstorm_guest_delta_v1') || 'null');
      expect(survivingDelta).not.toBeNull();
      expect(survivingDelta.absorbedPendingBatchIds).toContain(ub1);

      // Reload with all faults lifted -> login A retries same claimId idempotently & finishes clean settlement -> EXACT [3, 10]!
      const vmRecover = createRealAccountVm(mf, origin, vmFailSettle.storage);
      vmRecover.setActiveSession(userM16);
      await vm.runInContext(
        `SandstormAccount.applyAuthState({ user: ${JSON.stringify(userM16.user)}, profile: null, csrfToken: ${JSON.stringify(userM16.csrfToken)} }, { fromParent: true })`,
        vmRecover.ctx,
      );
      await vm.runInContext(`SandstormAccount.syncOnLogin()`, vmRecover.ctx);
      expect(await readD1Counts(userM16.user.id)).toEqual([3, 10]);
      expect(vm.runInContext(`SandstormAccount.getGuestDelta()`, vmRecover.ctx)).toBeNull();
      expect(vm.runInContext(`SandstormAccount.getSyncMeta().absorbedPendingBatchIds`, vmRecover.ctx)).toContain(ub1);
    }
  });
});
