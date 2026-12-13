import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import {
  fetchCachedJson,
  getCachedSnapshot,
  invalidateCache,
  setCachedSnapshot,
} from '../../src/client/lib/data-cache';
import app from '../../src/server/index';
import { COST_LIMITS, currentUsageMonth } from '../../src/server/middleware/cost-limits';
import type { AppBindings } from '../../src/server/types';
import type {
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
} from '../../src/shared/types';
import prodWranglerExampleRaw from '../../wrangler.production.example.jsonc?raw';
import authDialogSource from '../../src/client/components/AuthDialog.tsx?raw';
import authContextSource from '../../src/client/lib/auth-context.tsx?raw';
import atlasPageSource from '../../src/client/features/atlas/AtlasPage.tsx?raw';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const HTTPS_ORIGIN = 'https://travel.example';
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

async function enableFastRegistration() {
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

async function registerUser(username: string, password = 'StrongPassword2026!', ip = '198.51.100.10') {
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
      password,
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
    ip,
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function cborUint(major: number, n: number): Uint8Array {
  const prefix = major << 5;
  if (n < 24) return new Uint8Array([prefix | n]);
  if (n < 256) return new Uint8Array([prefix | 24, n]);
  return new Uint8Array([prefix | 25, (n >> 8) & 0xff, n & 0xff]);
}

function cborInt(n: number): Uint8Array {
  return n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n);
}

function cborBytes(b: Uint8Array): Uint8Array {
  return concatBytes(cborUint(2, b.byteLength), b);
}

function cborText(s: string): Uint8Array {
  const b = textEncoder.encode(s);
  return concatBytes(cborUint(3, b.byteLength), b);
}

async function buildSyntheticRegistration(
  rpId: string,
  origin: string,
  challenge: string,
): Promise<RegistrationResponseJSON> {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const x = rawPub.slice(1, 33);
  const y = rawPub.slice(33, 65);
  const coseKey = concatBytes(
    new Uint8Array([0xa5]),
    cborInt(1),
    cborInt(2),
    cborInt(3),
    cborInt(-7),
    cborInt(-1),
    cborInt(1),
    cborInt(-2),
    cborBytes(x),
    cborInt(-3),
    cborBytes(y),
  );
  const rawCredId = crypto.getRandomValues(new Uint8Array(32));
  const credId = toBase64Url(rawCredId);
  const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(rpId)));
  const flags = new Uint8Array([0x5d]);
  const counterBytes = new Uint8Array([0, 0, 0, 1]);
  const aaguid = new Uint8Array(16);
  const credIdLen = new Uint8Array([(rawCredId.length >> 8) & 0xff, rawCredId.length & 0xff]);
  const authData = concatBytes(rpIdHash, flags, counterBytes, aaguid, credIdLen, rawCredId, coseKey);
  const attestationObject = concatBytes(
    new Uint8Array([0xa3]),
    cborText('fmt'),
    cborText('none'),
    cborText('attStmt'),
    new Uint8Array([0xa0]),
    cborText('authData'),
    cborBytes(authData),
  );
  const clientDataBytes = textEncoder.encode(
    JSON.stringify({
      type: 'webauthn.create',
      challenge,
      origin,
      crossOrigin: false,
    }),
  );
  return {
    id: credId,
    rawId: credId,
    type: 'public-key',
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64Url(clientDataBytes),
      attestationObject: toBase64Url(attestationObject),
      transports: ['internal'],
    },
  };
}

describe('V5.1 Track A1: Auth, Rate-Limits, Observability & Cache Isolation', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    invalidateCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    invalidateCache();
  });

  it('S01: requires current password on recovery-codes/regenerate and rate-limits password & regenerate routes', async () => {
    await enableFastRegistration();
    const password = 'InitialSecret2026!';
    const user = await registerUser('s01_pilot', password, '198.51.100.21');

    const headers = {
      origin: ORIGIN,
      cookie: user.cookies,
      'x-travel-csrf': user.csrfToken,
      'CF-Connecting-IP': user.ip,
      'content-type': 'application/json',
    };

    // Missing or empty password -> 400 (no passwordless bypass)
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ password: '' }),
        })
      ).status,
    ).toBe(400);

    // 5 wrong password attempts -> 401; 6th attempt hits 429 even with correct password
    for (let i = 0; i < 5; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ password: 'wrong-password' }),
      });
      expect(res.status).toBe(401);
    }
    const throttledRegen = await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ password }),
    });
    expect(throttledRegen.status).toBe(429);

    // Separate user tests POST /api/account/password visitor rate limit (5 attempts -> 6th gets 429)
    const user2 = await registerUser('s01_pw_user', password, '198.51.100.22');
    const headers2 = {
      origin: ORIGIN,
      cookie: user2.cookies,
      'x-travel-csrf': user2.csrfToken,
      'CF-Connecting-IP': user2.ip,
      'content-type': 'application/json',
    };
    for (let i = 0; i < 5; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/account/password`, {
        method: 'POST',
        headers: headers2,
        body: JSON.stringify({ oldPassword: 'wrong-password', newPassword: 'NewPassword2026!' }),
      });
      expect(res.status).toBe(401);
    }
    const throttledPw = await SELF.fetch(`${ORIGIN}/api/account/password`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ oldPassword: password, newPassword: 'NewPassword2026!' }),
    });
    expect(throttledPw.status).toBe(429);
  });

  it('S02: locks /api/account/bootstrap-admin with 409 after admin or legacy setup exists and rate-limits unauth calls', async () => {
    const setupToken = (env as unknown as AppBindings).SETUP_TOKEN!;

    // First bootstrap succeeds (201)
    const firstBoot = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.31',
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'primary_admin', password: 'AdminSecret2026!' }),
    });
    expect(firstBoot.status).toBe(201);

    // Repeating bootstrap-admin with valid SETUP_TOKEN while unauthenticated MUST fail with 409
    const secondBoot = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.32',
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'backdoor_admin', password: 'EvilPassword2026!' }),
    });
    expect(secondBoot.status).toBe(409);
    expect(await secondBoot.text()).toContain('系统已完成管理员初始化');

    // Rate limit on unauthenticated bootstrap-admin (5 per visitor -> 6th returns 429)
    const rateIp = '198.51.100.33';
    let visitorCookie = '';
    for (let i = 0; i < 5; i += 1) {
      const res = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'CF-Connecting-IP': rateIp,
          ...(visitorCookie ? { cookie: visitorCookie } : {}),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'probe_admin', password: 'ProbePassword2026!' }),
      });
      expect(res.status).toBe(403);
      visitorCookie = mergeCookieHeader(visitorCookie, res.headers.getSetCookie());
    }
    const throttledBoot = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': rateIp,
        cookie: visitorCookie,
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'probe_admin', password: 'ProbePassword2026!' }),
    });
    expect(throttledBoot.status).toBe(429);

    // Fresh DB with legacy password configured (ctx.configured === true, no role='admin' user yet):
    // unauthenticated SETUP_TOKEN caller MUST receive 409, while authenticated legacy admin can still migrate
    await resetTestDatabase(env.DB);
    const legacySetup = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.34',
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'setup', password: 'LegacyAdminPassword2026!' }),
    });
    expect(legacySetup.status).toBe(200);
    const legacyCookies = mergeCookieHeader('', legacySetup.headers.getSetCookie());
    const legacyAuth = (await legacySetup.json()) as { csrfToken: string };

    const unauthAfterLegacy = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.35',
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'unauth_backdoor', password: 'EvilPassword2026!' }),
    });
    expect(unauthAfterLegacy.status).toBe(409);

    const authMigration = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.34',
        cookie: legacyCookies,
        'x-travel-csrf': legacyAuth.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'migrated_admin', password: 'MigratedAdmin2026!' }),
    });
    expect(authMigration.status).toBe(201);
  });

  it('S06: enforces media/tile rate limits, fast-429s repeated /api/files 404 scraping, and blocks unauth CF poll quota bypass', async () => {
    const testEnv = env as unknown as AppBindings;
    const fetchWithIp = (path: string, ip: string, init: RequestInit = {}) =>
      app.fetch(
        new Request(`${ORIGIN}${path}`, {
          ...init,
          headers: {
            'CF-Connecting-IP': ip,
            ...(init.headers as Record<string, string> | undefined),
          },
        }),
        testEnv,
      );

    // 1. Repeated 404 scraping from single visitor hits 429 on 21st request
    const scraperIp = '198.51.100.41';
    let scraperCookie = '';
    for (let i = 0; i < 20; i += 1) {
      const res = await fetchWithIp(`/api/files/missing_media_${i}`, scraperIp, {
        headers: scraperCookie ? { cookie: scraperCookie } : undefined,
      });
      expect(res.status).toBe(404);
      scraperCookie = mergeCookieHeader(scraperCookie, res.headers.getSetCookie());
    }
    const blockedScrape = await fetchWithIp('/api/files/missing_media_final', scraperIp, {
      headers: { cookie: scraperCookie },
    });
    expect(blockedScrape.status).toBe(429);

    // 2. Repeated 404 scraping from single IP clearing cookies hits 429 on 31st request
    const rotatingIp = '198.51.100.42';
    for (let i = 0; i < 30; i += 1) {
      const res = await fetchWithIp(`/api/files/rotate_missing_${i}`, rotatingIp);
      expect(res.status).toBe(404);
    }
    const blockedRotatingIp = await fetchWithIp('/api/files/rotate_missing_final', rotatingIp);
    expect(blockedRotatingIp.status).toBe(429);

    // 3. High-threshold media per-minute counter (`media:ip:` / `media:visitor:`) is actually enforced
    const burstIp = '198.51.100.43';
    await env.DB.prepare(
      'INSERT INTO security_limits(key, start, count) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET start=excluded.start, count=excluded.count',
    )
      .bind(`media:ip:${burstIp}`, Date.now(), 1440)
      .run();
    const mediaThrottled = await fetchWithIp('/api/atlas/tiles/vec_w/1/0/0', burstIp);
    expect(mediaThrottled.status).toBe(429);
    // Regular API route uses separate `request:*` bucket and is NOT blocked by `media:ip:`
    const normalLibrary = await fetchWithIp('/api/library', burstIp);
    expect(normalLibrary.status).toBe(200);

    // 4. Unauthenticated GET /api/admin/cloudflare/status?poll=1 MUST meter quota and fail 429 when exhausted
    const usageKey = `api-requests:${currentUsageMonth()}`;
    const beforeRow = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKey)
      .first<{ value: number }>();
    const beforeVal = Number(beforeRow?.value ?? 0);

    const unauthPoll = await SELF.fetch(`${ORIGIN}/api/admin/cloudflare/status?mode=lite&poll=1`);
    expect(unauthPoll.status).toBe(401);

    const afterRow = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKey)
      .first<{ value: number }>();
    expect(Number(afterRow?.value ?? 0)).toBe(beforeVal + 1);

    // Bootstrap an admin before exhausting quota
    const setupToken = testEnv.SETUP_TOKEN!;
    const adminBoot = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'cf_poll_admin', password: 'AdminPassword2026!' }),
    });
    expect(adminBoot.status).toBe(201);
    const adminCookies = mergeCookieHeader('', adminBoot.headers.getSetCookie());

    // Exhaust monthly API quota
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKey, COST_LIMITS.apiRequests)
      .run();

    // Unauthenticated ?poll=1 CANNOT bypass exhausted quota -> 429
    const unauthPollOverQuota = await SELF.fetch(
      `${ORIGIN}/api/admin/cloudflare/status?mode=lite&poll=1`,
    );
    expect(unauthPollOverQuota.status).toBe(429);

    // Dead/public-like subpath under /api/vault/shares/* CANNOT bypass exhausted quota -> 429
    const deadVaultSharePath = await SELF.fetch(`${ORIGIN}/api/vault/shares/redeem`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: 'ABC123' }),
    });
    expect(deadVaultSharePath.status).toBe(429);

    // Authenticated admin ?poll=1 and GET /api/vault/shares escape overflow cleanly -> 200
    const authPollOverQuota = await SELF.fetch(
      `${ORIGIN}/api/admin/cloudflare/status?mode=lite&poll=1`,
      { headers: { cookie: adminCookies } },
    );
    expect(authPollOverQuota.status).toBe(200);

    const authVaultSharesOverQuota = await SELF.fetch(`${ORIGIN}/api/vault/shares`, {
      headers: { cookie: adminCookies },
    });
    expect(authVaultSharesOverQuota.status).toBe(200);
  });

  it('S09-server & S12-obs: enforces CSP/HSTS parity, wrangler observability config, and structured error logs without secrets', async () => {
    // 1. Worker CSP parity (with & without Turnstile) + HSTS + /__setup Referrer-Policy
    const httpsRes = await SELF.fetch(`${HTTPS_ORIGIN}/api/library`);
    expect(httpsRes.status).toBe(200);
    const cspNoTurnstile = httpsRes.headers.get('content-security-policy') || '';
    expect(cspNoTurnstile).toContain("media-src 'self' blob:");
    expect(cspNoTurnstile).toContain("connect-src 'self' blob: https://*.tianditu.gov.cn");
    expect(cspNoTurnstile).not.toContain('challenges.cloudflare.com');
    expect(httpsRes.headers.get('strict-transport-security')).toBe(
      'max-age=15552000; includeSubDomains',
    );

    const turnstileRes = await app.fetch(
      new Request(`${HTTPS_ORIGIN}/api/library`),
      {
        ...(env as unknown as AppBindings),
        TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      },
    );
    const cspTurnstile = turnstileRes.headers.get('content-security-policy') || '';
    expect(cspTurnstile).toContain("media-src 'self' blob:");
    expect(cspTurnstile).toContain(
      "connect-src 'self' blob: https://*.tianditu.gov.cn https://challenges.cloudflare.com",
    );
    expect(cspTurnstile).toContain("frame-src 'self' https://challenges.cloudflare.com");

    const setupRes = await SELF.fetch(`${HTTPS_ORIGIN}/__setup?token=invalid`);
    expect(setupRes.headers.get('referrer-policy')).toBe('no-referrer');

    // 2. wrangler.production.example.jsonc observability config
    const prodConfig = JSON.parse(prodWranglerExampleRaw) as {
      observability?: {
        enabled?: boolean;
        logs?: { enabled?: boolean; head_sampling_rate?: number };
        traces?: { enabled?: boolean; head_sampling_rate?: number };
      };
    };
    expect(prodConfig.observability).toEqual({
      enabled: true,
      logs: { enabled: true, head_sampling_rate: 0.2 },
      traces: { enabled: true, head_sampling_rate: 0.05 },
    });

    // 3. app.onError emits structured JSON log for unexpected exceptions and omits cookies/query tokens
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const brokenDbEnv: AppBindings = {
      ...(env as unknown as AppBindings),
      DB: {
        prepare: () => {
          throw new Error('simulated D1 outage');
        },
        batch: async () => {
          throw new Error('simulated D1 outage');
        },
      } as unknown as D1Database,
    };
    const errRes = await app.fetch(
      new Request(`${HTTPS_ORIGIN}/api/library?secret=topsecret_query_value`, {
        headers: {
          cookie: 'travel_user_session=super_secret_cookie_val',
          authorization: 'Bearer super_secret_header_val',
        },
      }),
      brokenDbEnv,
    );
    expect(errRes.status).toBe(503);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedRaw = String(errorSpy.mock.calls[0]?.[0] ?? '');
    const logged = JSON.parse(loggedRaw) as Record<string, unknown>;
    expect(logged.level).toBe('error');
    expect(logged.event).toBe('unhandled_worker_error');
    expect(logged.method).toBe('GET');
    expect(logged.path).toBe('/api/library');
    expect(logged.message).toBe('simulated D1 outage');
    expect(loggedRaw).not.toContain('super_secret_cookie_val');
    expect(loggedRaw).not.toContain('super_secret_header_val');
    expect(loggedRaw).not.toContain('topsecret_query_value');
  });

  it('S13-auth: allows unified admin revoke-others on legacy sessions and enforces MAX_PASSKEYS_PER_USER on concurrent verify', async () => {
    const setupToken = (env as unknown as AppBindings).SETUP_TOKEN!;

    // 1. Unified admin (userSessionId only, ctx.sessionId === null) revokes legacy security_sessions
    const bootRes = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.51',
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'unified_admin', password: 'UnifiedAdmin2026!' }),
    });
    expect(bootRes.status).toBe(201);
    const adminCookies = mergeCookieHeader('', bootRes.headers.getSetCookie());
    const bootBody = (await bootRes.json()) as { csrfToken: string; user: { id: string } };

    // Seed two legacy security_sessions rows
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO security_sessions (id, token_hash, visitor_id, created_at, last_seen, expires_at, address, device)
         VALUES ('00000000-0000-4000-8000-000000000001', 'hash_legacy_1', 'v1', ?, ?, ?, '127.0.0.1', '{}')`,
      ).bind(now, now, now + 3600_000),
      env.DB.prepare(
        `INSERT INTO security_sessions (id, token_hash, visitor_id, created_at, last_seen, expires_at, address, device)
         VALUES ('00000000-0000-4000-8000-000000000002', 'hash_legacy_2', 'v2', ?, ?, ?, '127.0.0.1', '{}')`,
      ).bind(now, now, now + 3600_000),
    ]);

    const revokeRes = await SELF.fetch(`${ORIGIN}/api/security/sessions?scope=others`, {
      method: 'DELETE',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.51',
        cookie: adminCookies,
        'x-travel-csrf': bootBody.csrfToken,
      },
    });
    expect(revokeRes.status).toBe(200);
    const revokeBody = (await revokeRes.json()) as { ok: boolean; revoked: number };
    expect(revokeBody).toEqual({ ok: true, revoked: 2 });
    const remainingLegacy = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM security_sessions').first<{
      cnt: number;
    }>();
    expect(Number(remainingLegacy?.cnt ?? -1)).toBe(0);

    // 2. Concurrent passkey registration verify cannot bypass MAX_PASSKEYS_PER_USER (20)
    await enableFastRegistration();
    const pkUser = await registerUser('pk_cap_user', 'PasskeyCap2026!', '198.51.100.52');
    const pkHeaders = {
      origin: ORIGIN,
      'CF-Connecting-IP': pkUser.ip,
      cookie: pkUser.cookies,
      'x-travel-csrf': pkUser.csrfToken,
      'content-type': 'application/json',
    };

    // Seed 19 passkeys so user has 1 slot left
    const seedStmts = Array.from({ length: 19 }, (_, idx) =>
      env.DB.prepare(
        `INSERT INTO user_passkeys
           (id, user_id, public_key, credential_type, device_type, backed_up, aaguid, name, transports_json, counter, registered_at, last_used_at)
         VALUES (?, ?, 'AQID', 'public-key', 'singleDevice', 0, '', ?, '[]', 0, ?, NULL)`,
      ).bind(`seed_pk_${idx}`, pkUser.user.id, `Seed Key ${idx}`, now - idx),
    );
    await env.DB.batch(seedStmts);

    // Issue TWO challenges while count is 19 (both pass options check)
    const [opt1Res, opt2Res] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/account/passkeys/register/options`, {
        method: 'POST',
        headers: pkHeaders,
        body: JSON.stringify({ name: 'Key 20A' }),
      }),
      SELF.fetch(`${ORIGIN}/api/account/passkeys/register/options`, {
        method: 'POST',
        headers: pkHeaders,
        body: JSON.stringify({ name: 'Key 20B' }),
      }),
    ]);
    expect(opt1Res.status).toBe(200);
    expect(opt2Res.status).toBe(200);
    const opt1 = (await opt1Res.json()) as { challengeId: string; options: { challenge: string } };
    const opt2 = (await opt2Res.json()) as { challengeId: string; options: { challenge: string } };

    const [att1, att2] = await Promise.all([
      buildSyntheticRegistration('127.0.0.1', ORIGIN, opt1.options.challenge),
      buildSyntheticRegistration('127.0.0.1', ORIGIN, opt2.options.challenge),
    ]);

    const [ver1, ver2] = await Promise.all([
      SELF.fetch(`${ORIGIN}/api/account/passkeys/register/verify`, {
        method: 'POST',
        headers: pkHeaders,
        body: JSON.stringify({ challengeId: opt1.challengeId, name: 'Key 20A', response: att1 }),
      }),
      SELF.fetch(`${ORIGIN}/api/account/passkeys/register/verify`, {
        method: 'POST',
        headers: pkHeaders,
        body: JSON.stringify({ challengeId: opt2.challengeId, name: 'Key 20B', response: att2 }),
      }),
    ]);
    expect([ver1.status, ver2.status].sort((a, b) => a - b)).toEqual([201, 400]);

    const finalCount = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM user_passkeys WHERE user_id = ?',
    )
      .bind(pkUser.user.id)
      .first<{ cnt: number }>();
    expect(Number(finalCount?.cnt ?? 0)).toBe(20);
  });

  it('B04: blocks stale in-flight data-cache writes & onRevalidated after logout invalidation and protects AuthDialog/AuthContext/AtlasPage', async () => {
    // 1. Slow admin fetch resolves AFTER invalidateCache() (logout) — MUST NOT pollute guest cache
    let resolveAdminFetch!: (res: Response) => void;
    let capturedAdminSignal: AbortSignal | undefined;
    let fetchCount = 0;

    let resolveGuestFetch!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      fetchCount += 1;
      if (fetchCount === 1) {
        capturedAdminSignal = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => {
          resolveAdminFetch = resolve;
        });
      }
      return new Promise<Response>((resolve) => {
        resolveGuestFetch = resolve;
      });
    });

    const adminPromise = fetchCachedJson<{ scope: string }>('/api/library');
    expect(capturedAdminSignal?.aborted).toBe(false);

    // Simulate logout -> invalidateCache() increments cacheEpoch & aborts in-flight controller
    invalidateCache();
    expect(capturedAdminSignal?.aborted).toBe(true);

    // Start a fresh guest fetch for the same URL while the stale admin fetch is still resolving
    const guestPromise = fetchCachedJson<{ scope: string }>('/api/library');

    // Even if the underlying fetch ignores AbortSignal and resolves late with private admin data:
    resolveAdminFetch(Response.json({ scope: 'admin-private' }));
    await adminPromise;

    // Guest cache MUST remain empty (not polluted by stale admin payload)
    expect(getCachedSnapshot('/api/library')).toBeNull();

    // And the stale admin fetch's `.finally()` MUST NOT have evicted the newer guest in-flight promise!
    const dedupGuestPromise = fetchCachedJson<{ scope: string }>('/api/library');
    expect(fetchCount).toBe(2);

    resolveGuestFetch(Response.json({ scope: 'guest-public' }));
    const [guestData, dedupData] = await Promise.all([guestPromise, dedupGuestPromise]);
    expect(guestData).toEqual({ scope: 'guest-public' });
    expect(dedupData).toEqual({ scope: 'guest-public' });
    expect(getCachedSnapshot('/api/library')).toEqual({ scope: 'guest-public' });

    // 2. Background SWR `onRevalidated` MUST NOT fire if cache is invalidated mid-flight
    vi.restoreAllMocks();
    let resolveSwr!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveSwr = resolve;
        }),
    );
    setCachedSnapshot('/api/library', { scope: 'stale-admin' });
    const onRevalidated = vi.fn();
    const initial = await fetchCachedJson<{ scope: string }>('/api/library', {
      ttlMs: 0,
      onRevalidated,
    });
    expect(initial).toEqual({ scope: 'stale-admin' });
    invalidateCache();
    resolveSwr(Response.json({ scope: 'late-admin-revalidated' }));
    await new Promise((r) => setTimeout(r, 10));
    expect(onRevalidated).not.toHaveBeenCalled();
    expect(getCachedSnapshot('/api/library')).toBeNull();

    // 3. Verify AuthContext logout resets isAdmin/sandstormProfile, AtlasPage uses requestSeqRef, and AuthDialog locks recovery modal
    expect(authContextSource).toContain('setIsAdmin(false)');
    expect(authContextSource).toContain('setSandstormProfile(null)');
    expect(atlasPageSource).toContain('requestSeqRef');
    expect(authDialogSource).toContain("closedby: mustConfirmRecovery ? 'none' : 'any'");
    expect(authDialogSource).toContain("dialog.addEventListener('cancel', handleCancel)");
  });
});
