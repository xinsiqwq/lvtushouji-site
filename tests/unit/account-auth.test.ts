import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from './test-db';
import { createSha256Hasher } from '../../src/client/features/toolkit/shared/streaming-hash';
import { solvePowChallenge } from '../../src/client/lib/pow-solver';
import app from '../../src/server/index';
import type { AppBindings } from '../../src/server/types';
import type {
  AccountLoginResponse,
  AccountMeResponse,
  AccountRecoverResponse,
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  AccountSessionUser,
  AdminUserDetailResponse,
  AdminUsersListResponse,
  ArcadeUserBestsResponse,
  ClipboardCreateResponse,
  JourneyCommentItem,
  JourneyCommentsResponse,
  UserBookmarksResponse,
  UserPasskeysResponse,
  UserPreferencesResponse,
  UserSessionsResponse,
  UserSkySpotsResponse,
} from '../../src/shared/types';

const ORIGIN = 'http://127.0.0.1:5173';
const HTTPS_ORIGIN = 'https://travel.example';
const textEncoder = new TextEncoder();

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

async function setFastTestRegistrationPolicy(overrides: Record<string, unknown> = {}) {
  const policy = {
    mode: 'open',
    dailyCap: 500,
    powBits: 10,
    maxPerIp24h: 100,
    maxPerSubnet24h: 200,
    maxPerVisitor24h: 100,
    minFormMs: 0,
    ...overrides,
  };
  await env.DB.prepare(
    `INSERT INTO security_settings (key, value) VALUES ('registration_policy', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(JSON.stringify(policy))
    .run();
}

async function registerFastUser(
  username: string,
  displayName: string,
  password = 'account-password-2026',
  opts: { ip?: string; origin?: string } = {},
) {
  const origin = opts.origin ?? ORIGIN;
  const headersBase: Record<string, string> = opts.ip ? { 'CF-Connecting-IP': opts.ip } : {};
  const chalRes = await SELF.fetch(`${origin}/api/account/register-challenge`, {
    headers: headersBase,
  });
  expect(chalRes.status).toBe(200);
  const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = (await chalRes.json()) as AccountRegisterChallengeResponse;
  const powSolution = solvePowSync(chal.nonce, chal.difficulty);

  const regRes = await SELF.fetch(`${origin}/api/account/register`, {
    method: 'POST',
    headers: {
      origin,
      cookie: chalCookies,
      'content-type': 'application/json',
      ...headersBase,
    },
    body: JSON.stringify({
      username,
      displayName,
      password,
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  expect(regRes.status).toBe(201);
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const body = (await regRes.json()) as AccountRegisterResponse;
  return { cookies, csrfToken: body.csrfToken, user: body.user, recoveryCodes: body.recoveryCodes };
}

function authHeaders(
  auth: { cookies: string; csrfToken: string },
  withJson = true,
  origin = ORIGIN,
) {
  return {
    origin,
    cookie: auth.cookies,
    'x-travel-csrf': auth.csrfToken,
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  };
}

// Minimal CBOR + DER helpers to run real WebAuthn P-256 attestation & assertion verification in workerd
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
  if (n >= 0) return cborUint(0, n);
  return cborUint(1, -1 - n);
}

function cborBytes(b: Uint8Array): Uint8Array {
  return concatBytes(cborUint(2, b.byteLength), b);
}

function cborText(s: string): Uint8Array {
  const b = textEncoder.encode(s);
  return concatBytes(cborUint(3, b.byteLength), b);
}

function encodeCoseEc2PublicKey(x: Uint8Array, y: Uint8Array): Uint8Array {
  // COSE_Key map(5): { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
  return concatBytes(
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
}

function encodeNoneAttestationObject(authData: Uint8Array): Uint8Array {
  return concatBytes(
    new Uint8Array([0xa3]),
    cborText('fmt'),
    cborText('none'),
    cborText('attStmt'),
    new Uint8Array([0xa0]),
    cborText('authData'),
    cborBytes(authData),
  );
}

function derInteger(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  const trimmed = bytes.subarray(start);
  const needsPad = (trimmed[0]! & 0x80) !== 0;
  const len = trimmed.length + (needsPad ? 1 : 0);
  const out = new Uint8Array(2 + len);
  out[0] = 0x02;
  out[1] = len;
  if (needsPad) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

function p1363ToDerSignature(sig: Uint8Array): Uint8Array {
  const r = derInteger(sig.subarray(0, 32));
  const s = derInteger(sig.subarray(32, 64));
  return concatBytes(new Uint8Array([0x30, r.length + s.length]), r, s);
}

async function createP256TestAuthenticator(rpId: string, origin: string) {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const x = rawPub.slice(1, 33);
  const y = rawPub.slice(33, 65);
  const coseKey = encodeCoseEc2PublicKey(x, y);
  const rawCredId = crypto.getRandomValues(new Uint8Array(32));
  const credId = toBase64Url(rawCredId);
  const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(rpId)));
  let signCount = 0;

  async function buildRegistrationResponse(challenge: string): Promise<RegistrationResponseJSON> {
    signCount += 1;
    const flags = new Uint8Array([0x5d]); // UP(0x01) + UV(0x04) + BE(0x08) + BS(0x10) + AT(0x40)
    const counterBytes = new Uint8Array(4);
    new DataView(counterBytes.buffer).setUint32(0, signCount, false);
    const aaguid = new Uint8Array(16);
    const credIdLen = new Uint8Array([(rawCredId.length >> 8) & 0xff, rawCredId.length & 0xff]);
    const authData = concatBytes(rpIdHash, flags, counterBytes, aaguid, credIdLen, rawCredId, coseKey);
    const attestationObject = encodeNoneAttestationObject(authData);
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

  async function buildAuthenticationResponse(
    challenge: string,
    overrideCredId?: string,
  ): Promise<AuthenticationResponseJSON> {
    signCount += 1;
    const flags = new Uint8Array([0x1d]); // UP(0x01) + UV(0x04) + BE(0x08) + BS(0x10)
    const counterBytes = new Uint8Array(4);
    new DataView(counterBytes.buffer).setUint32(0, signCount, false);
    const authenticatorData = concatBytes(rpIdHash, flags, counterBytes);
    const clientDataBytes = textEncoder.encode(
      JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin,
        crossOrigin: false,
      }),
    );
    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const signedInput = concatBytes(authenticatorData, clientDataHash);
    const rawSig = new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signedInput),
    );
    const derSig = p1363ToDerSignature(rawSig);
    const id = overrideCredId ?? credId;
    return {
      id,
      rawId: id,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: toBase64Url(clientDataBytes),
        authenticatorData: toBase64Url(authenticatorData),
        signature: toBase64Url(derSig),
      },
    };
  }

  return { credId, buildRegistrationResponse, buildAuthenticationResponse };
}

describe('Account Auth, Anti-Abuse, Passkeys, Admin Governance & Site Features', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('solves real PoW challenge, registers account with 8 recovery codes & travel_user_session, and logs zero secrets', async () => {
    // 1. Verify default policy issues 17-bit challenge and rejects invalid/missing CSP Turnstile by default
    const chalHttps = await SELF.fetch(`${HTTPS_ORIGIN}/api/account/register-challenge`);
    expect(chalHttps.status).toBe(200);
    expect(chalHttps.headers.get('content-security-policy')).not.toContain('challenges.cloudflare.com');
    const chalJson = (await chalHttps.json()) as AccountRegisterChallengeResponse;
    expect(chalJson.mode).toBe('open');
    expect(chalJson.difficulty).toBe(17);
    expect(chalJson.turnstileSiteKey).toBeNull();

    // Also verify client async solvePowChallenge helper solves a 10-bit nonce accurately
    const clientPowSol = await solvePowChallenge(chalJson.nonce, 10);
    expect(clientPowSol.length).toBeGreaterThan(0);

    // Solve real 17-bit PoW and allow minFormMs (1500ms) by backdating issuedAt slightly in auth_challenges for test speed
    const powSolution = solvePowSync(chalJson.nonce, chalJson.difficulty);
    await env.DB.prepare('UPDATE auth_challenges SET meta_json = ? WHERE id = ?')
      .bind(
        JSON.stringify({
          nonce: chalJson.nonce,
          difficulty: chalJson.difficulty,
          issuedAt: Date.now() - 2000,
        }),
        chalJson.challengeId,
      )
      .run();

    const chalCookies = mergeCookieHeader('', chalHttps.headers.getSetCookie());
    const secretPass = 'SuperSecretPass2026!';
    const regRes = await SELF.fetch(`${HTTPS_ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: {
        origin: HTTPS_ORIGIN,
        cookie: chalCookies,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username: 'Astronomer_01',
        displayName: '观星旅人',
        avatarPreset: 'saturn',
        password: secretPass,
        challengeId: chalJson.challengeId,
        powSolution,
      }),
    });
    expect(regRes.status).toBe(201);

    const rawSetCookies = regRes.headers.getSetCookie();
    const userCookie = rawSetCookies.find((c) => c.startsWith('travel_user_session='));
    expect(userCookie).toBeTruthy();
    expect(userCookie).toContain('HttpOnly');
    expect(userCookie).toContain('SameSite=Strict');
    expect(userCookie).toContain('Secure');

    const regBody = (await regRes.json()) as AccountRegisterResponse;
    expect(regBody.user.username).toBe('Astronomer_01');
    expect(regBody.user.displayName).toBe('观星旅人');
    expect(regBody.user.avatarPreset).toBe('saturn');
    expect(regBody.user.role).toBe('user');
    expect(regBody.csrfToken).toBeTruthy();
    expect(regBody.recoveryCodes).toHaveLength(8);
    for (const code of regBody.recoveryCodes) {
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
    expect(regBody.sandstormProfile.onlineRating).toBe(1000);
    expect(regBody.sandstormProfile.rank.rank.id).toBe('private');

    // Verify /api/account/me reflects authenticated user
    const sessionCookies = mergeCookieHeader(chalCookies, rawSetCookies);
    const meRes = await SELF.fetch(`${HTTPS_ORIGIN}/api/account/me`, {
      headers: { cookie: sessionCookies },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as AccountMeResponse;
    expect(me.authenticated).toBe(true);
    expect(me.isAdmin).toBe(false);
    expect(me.user?.id).toBe(regBody.user.id);
    expect(me.csrfToken).toBe(regBody.csrfToken);

    // Local HTTP omits Secure flag
    await setFastTestRegistrationPolicy();
    const localUser = await registerFastUser('local_pilot', '本地旅人', secretPass, {
      origin: ORIGIN,
    });
    expect(localUser.cookies).toContain('travel_user_session=');

    // Duplicate username (case-insensitive) -> 409
    const dupChal = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`);
    const dupCookies = mergeCookieHeader('', dupChal.headers.getSetCookie());
    const dupJson = (await dupChal.json()) as AccountRegisterChallengeResponse;
    const dupReg = await SELF.fetch(`${ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: dupCookies, 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'astronomer_01',
        password: secretPass,
        challengeId: dupJson.challengeId,
        powSolution: solvePowSync(dupJson.nonce, dupJson.difficulty),
      }),
    });
    expect(dupReg.status).toBe(409);

    // Ensure security_events never logs password, recovery codes, or raw token
    const events = await env.DB.prepare('SELECT data FROM security_events').all();
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(secretPass);
    for (const rc of regBody.recoveryCodes) {
      expect(serialized).not.toContain(rc);
    }
  }, 20_000);

  it('enforces anti-bulk-registration guards: honeypot, minFormMs, challenge replay, invalid PoW, IP/subnet/visitor limits, dynamic PoW bump, dailyCap, invite_only & closed', async () => {
    // 1. Default minFormMs (1500ms): immediate submit fails with 400
    const fastChalRes = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`);
    const fastCookies = mergeCookieHeader('', fastChalRes.headers.getSetCookie());
    const fastChal = (await fastChalRes.json()) as AccountRegisterChallengeResponse;
    const tooFastRes = await SELF.fetch(`${ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: fastCookies, 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'fast_bot',
        password: 'password1234',
        challengeId: fastChal.challengeId,
        powSolution: '0',
      }),
    });
    expect(tooFastRes.status).toBe(400);

    // Relax minFormMs & powBits for deterministic guard assertions
    await setFastTestRegistrationPolicy({
      mode: 'open',
      dailyCap: 20,
      powBits: 10,
      maxPerIp24h: 3,
      maxPerSubnet24h: 6,
      maxPerVisitor24h: 2,
      minFormMs: 0,
    });

    const getChal = async (ip = '198.51.100.10', existingCookies = '') => {
      const r = await SELF.fetch(`${ORIGIN}/api/account/register-challenge`, {
        headers: {
          'CF-Connecting-IP': ip,
          ...(existingCookies ? { cookie: existingCookies } : {}),
        },
      });
      const cookies = mergeCookieHeader(existingCookies, r.headers.getSetCookie());
      return { status: r.status, cookies, chal: (await r.json()) as AccountRegisterChallengeResponse };
    };

    // 2. Honeypot rejected 400
    const cHoneypot = await getChal('198.51.100.11');
    const resHoneypot = await SELF.fetch(`${ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: cHoneypot.cookies,
        'CF-Connecting-IP': '198.51.100.11',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username: 'honey_bot',
        password: 'password1234',
        website: 'https://spam.example',
        challengeId: cHoneypot.chal.challengeId,
        powSolution: solvePowSync(cHoneypot.chal.nonce, cHoneypot.chal.difficulty),
      }),
    });
    expect(resHoneypot.status).toBe(400);

    // 3. Invalid PoW solution rejected 400 (and consumes challenge so replay also fails 400)
    const cBadPow = await getChal('198.51.100.12');
    const resBadPow = await SELF.fetch(`${ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: cBadPow.cookies,
        'CF-Connecting-IP': '198.51.100.12',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username: 'badpow_user',
        password: 'password1234',
        challengeId: cBadPow.chal.challengeId,
        powSolution: 'definitely-wrong-pow-!' + Math.random(),
      }),
    });
    expect(resBadPow.status).toBe(400);

    // Replay same challengeId even with valid PoW -> 400
    const replayPow = await SELF.fetch(`${ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: cBadPow.cookies,
        'CF-Connecting-IP': '198.51.100.12',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username: 'replay_user',
        password: 'password1234',
        challengeId: cBadPow.chal.challengeId,
        powSolution: solvePowSync(cBadPow.chal.nonce, cBadPow.chal.difficulty),
      }),
    });
    expect(replayPow.status).toBe(400);

    // 4. VisitorId 24h limit (maxPerVisitor24h = 2) across rotating IPs
    const cV1 = await getChal('198.51.100.21');
    const visitorCookieOnly = cV1.cookies
      .split(';')
      .find((s) => s.trim().startsWith('travel_visitor='))!;
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: visitorCookieOnly,
            'CF-Connecting-IP': '198.51.100.21',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'vis_u1',
            password: 'password1234',
            challengeId: cV1.chal.challengeId,
            powSolution: solvePowSync(cV1.chal.nonce, cV1.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(201);

    const cV2 = await getChal('198.51.100.22', visitorCookieOnly);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: visitorCookieOnly,
            'CF-Connecting-IP': '198.51.100.22',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'vis_u2',
            password: 'password1234',
            challengeId: cV2.chal.challengeId,
            powSolution: solvePowSync(cV2.chal.nonce, cV2.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(201);

    const cV3 = await getChal('198.51.100.23', visitorCookieOnly);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: visitorCookieOnly,
            'CF-Connecting-IP': '198.51.100.23',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'vis_u3',
            password: 'password1234',
            challengeId: cV3.chal.challengeId,
            powSolution: solvePowSync(cV3.chal.nonce, cV3.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(429);

    // 5. Same IP 24h limit (maxPerIp24h = 3) with fresh visitor cookies
    for (let i = 1; i <= 3; i += 1) {
      const r = await registerFastUser(`ip_u${i}`, `IP${i}`, 'password1234', {
        ip: '203.0.113.5',
      });
      expect(r.user.username).toBe(`ip_u${i}`);
    }
    const cIp4 = await getChal('203.0.113.5');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: cIp4.cookies,
            'CF-Connecting-IP': '203.0.113.5',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'ip_u4',
            password: 'password1234',
            challengeId: cIp4.chal.challengeId,
            powSolution: solvePowSync(cIp4.chal.nonce, cIp4.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(429);

    // 6. Dynamic PoW bump: now >= 5 users created in last hour (spikeThreshold = floor(20/4) = 5) -> difficulty bumps 10 -> 12!
    const bumpedChal = await getChal('192.0.2.10');
    expect(bumpedChal.chal.difficulty).toBe(12);

    // 7. Subnet /24 limit (maxPerSubnet24h = 6): 6 registrations from 203.0.114.1..6 succeed, 7th (.7) hits 429
    for (let i = 1; i <= 6; i += 1) {
      await registerFastUser(`sub_u${i}`, `Sub${i}`, 'password1234', {
        ip: `203.0.114.${i}`,
      });
    }
    const cSub7 = await getChal('203.0.114.7');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: cSub7.cookies,
            'CF-Connecting-IP': '203.0.114.7',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'sub_u7',
            password: 'password1234',
            challengeId: cSub7.chal.challengeId,
            powSolution: solvePowSync(cSub7.chal.nonce, cSub7.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(429);

    // 8. Daily cap enforcement: set dailyCap=1 -> public signup blocked 429, inviteCode bypasses dailyCap!
    await setFastTestRegistrationPolicy({ mode: 'open', dailyCap: 1, powBits: 10, minFormMs: 0 });
    await env.DB.prepare(
      `INSERT INTO registration_invites (code, note, created_by, max_uses, uses, expires_at, revoked_at, created_at)
       VALUES ('CAPINV01', 'cap bypass', 'admin', 1, 0, NULL, NULL, ?)`,
    )
      .bind(Date.now())
      .run();

    const cCapBlock = await getChal('192.0.2.50');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: cCapBlock.cookies,
            'CF-Connecting-IP': '192.0.2.50',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'cap_blocked',
            password: 'password1234',
            challengeId: cCapBlock.chal.challengeId,
            powSolution: solvePowSync(cCapBlock.chal.nonce, cCapBlock.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(429);

    const cCapInvite = await getChal('192.0.2.51');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: cCapInvite.cookies,
            'CF-Connecting-IP': '192.0.2.51',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'cap_invited',
            password: 'password1234',
            inviteCode: 'capinv01',
            challengeId: cCapInvite.chal.challengeId,
            powSolution: solvePowSync(cCapInvite.chal.nonce, cCapInvite.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(201);

    // 9. invite_only mode + refund on duplicate username + expired/revoked rejection + closed mode
    await setFastTestRegistrationPolicy({ mode: 'invite_only', dailyCap: 500, powBits: 10, minFormMs: 0 });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO registration_invites (code, note, created_by, max_uses, uses, expires_at, revoked_at, created_at)
         VALUES ('INVGOOD1', 'good', 'admin', 1, 0, ?, NULL, ?)`,
      ).bind(Date.now() + 3600_000, Date.now()),
      env.DB.prepare(
        `INSERT INTO registration_invites (code, note, created_by, max_uses, uses, expires_at, revoked_at, created_at)
         VALUES ('INVEXP01', 'expired', 'admin', 5, 0, ?, NULL, ?)`,
      ).bind(Date.now() - 1000, Date.now() - 5000),
      env.DB.prepare(
        `INSERT INTO registration_invites (code, note, created_by, max_uses, uses, expires_at, revoked_at, created_at)
         VALUES ('INVREV01', 'revoked', 'admin', 5, 0, NULL, ?, ?)`,
      ).bind(Date.now() - 1000, Date.now() - 5000),
    ]);

    for (const [code, expectedStatus] of [
      [undefined, 403],
      ['bad!', 400],
      ['INVEXP01', 403],
      ['INVREV01', 403],
    ] as const) {
      const c = await getChal('192.0.2.60');
      const r = await SELF.fetch(`${ORIGIN}/api/account/register`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          cookie: c.cookies,
          'CF-Connecting-IP': '192.0.2.60',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: 'inv_bad_case',
          password: 'password1234',
          ...(code ? { inviteCode: code } : {}),
          challengeId: c.chal.challengeId,
          powSolution: solvePowSync(c.chal.nonce, c.chal.difficulty),
        }),
      });
      expect(r.status).toBe(expectedStatus);
    }

    // Duplicate username with valid invite must NOT consume invite uses
    const cDupInv = await getChal('192.0.2.61');
    const rDupInv = await SELF.fetch(`${ORIGIN}/api/account/register`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: cDupInv.cookies,
        'CF-Connecting-IP': '192.0.2.61',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username: 'cap_invited', // already exists
        password: 'password1234',
        inviteCode: 'INVGOOD1',
        challengeId: cDupInv.chal.challengeId,
        powSolution: solvePowSync(cDupInv.chal.nonce, cDupInv.chal.difficulty),
      }),
    });
    expect(rDupInv.status).toBe(409);
    const invRowBefore = await env.DB.prepare('SELECT uses FROM registration_invites WHERE code = ?')
      .bind('INVGOOD1')
      .first<{ uses: number }>();
    expect(Number(invRowBefore?.uses)).toBe(0);

    // Valid use consumes invite, and 2nd use fails 403
    const cGoodInv = await getChal('192.0.2.62');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: cGoodInv.cookies,
            'CF-Connecting-IP': '192.0.2.62',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'invited_ok',
            password: 'password1234',
            inviteCode: 'INVGOOD1',
            challengeId: cGoodInv.chal.challengeId,
            powSolution: solvePowSync(cGoodInv.chal.nonce, cGoodInv.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(201);

    const cExhausted = await getChal('192.0.2.63');
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            cookie: cExhausted.cookies,
            'CF-Connecting-IP': '192.0.2.63',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username: 'invited_too_late',
            password: 'password1234',
            inviteCode: 'INVGOOD1',
            challengeId: cExhausted.chal.challengeId,
            powSolution: solvePowSync(cExhausted.chal.nonce, cExhausted.chal.difficulty),
          }),
        })
      ).status,
    ).toBe(403);

    // Closed mode blocks both challenge & register
    await setFastTestRegistrationPolicy({ mode: 'closed' });
    expect((await SELF.fetch(`${ORIGIN}/api/account/register-challenge`)).status).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({
            username: 'closed_u',
            password: 'password1234',
            challengeId: '00000000-0000-4000-8000-000000000000',
            powSolution: '0',
          }),
        })
      ).status,
    ).toBe(403);
  }, 20_000);

  it('verifies Turnstile fail-closed (CSP domain, missing token, bad token, mismatched action/hostname, and valid mock)', async () => {
    await setFastTestRegistrationPolicy({ powBits: 10, minFormMs: 0 });
    const turnstileEnv: AppBindings = {
      ...(env as unknown as AppBindings),
      TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET: 'turnstile-secret-test',
      TURNSTILE_HOSTNAMES: 'travel.example',
    };

    const getChal = async () => {
      const res = await app.fetch(
        new Request(`${HTTPS_ORIGIN}/api/account/register-challenge`, {
          headers: { 'CF-Connecting-IP': '198.51.100.77' },
        }),
        turnstileEnv,
      );
      expect(res.status).toBe(200);
      const csp = res.headers.get('content-security-policy') || '';
      expect(csp).toContain('https://challenges.cloudflare.com');
      expect(csp).toContain('frame-src');
      const chal = (await res.json()) as AccountRegisterChallengeResponse;
      expect(chal.turnstileSiteKey).toBe('1x00000000000000000000AA');
      return {
        chal,
        cookies: mergeCookieHeader('', res.headers.getSetCookie()),
      };
    };

    const postReg = async (
      cookies: string,
      chal: AccountRegisterChallengeResponse,
      username: string,
      turnstileToken?: string,
    ) => {
      return app.fetch(
        new Request(`${HTTPS_ORIGIN}/api/account/register`, {
          method: 'POST',
          headers: {
            origin: HTTPS_ORIGIN,
            cookie: cookies,
            'CF-Connecting-IP': '198.51.100.77',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            username,
            password: 'password1234',
            challengeId: chal.challengeId,
            powSolution: solvePowSync(chal.nonce, chal.difficulty),
            ...(turnstileToken !== undefined ? { turnstileToken } : {}),
          }),
        }),
        turnstileEnv,
      );
    };

    // Missing token -> 400 without calling siteverify
    const c1 = await getChal();
    expect((await postReg(c1.cookies, c1.chal, 'ts_missing')).status).toBe(400);

    let nextMockResponse = () =>
      Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify')) {
        return nextMockResponse();
      }
      throw new Error(`Unexpected external fetch in Turnstile test: ${url}`);
    });

    // Failed siteverify -> 403
    const c2 = await getChal();
    expect((await postReg(c2.cookies, c2.chal, 'ts_fail', 'bad-token')).status).toBe(403);

    // Siteverify HTTP 500 -> 503 fail-closed
    nextMockResponse = () => new Response('upstream error', { status: 500 });
    const c3 = await getChal();
    expect((await postReg(c3.cookies, c3.chal, 'ts_503', 'tok')).status).toBe(503);

    // Mismatched action -> 403
    nextMockResponse = () =>
      Response.json({ success: true, action: 'login', hostname: 'travel.example' });
    const c4 = await getChal();
    expect((await postReg(c4.cookies, c4.chal, 'ts_action', 'tok')).status).toBe(403);

    // Mismatched hostname -> 403
    nextMockResponse = () =>
      Response.json({ success: true, action: 'signup', hostname: 'evil.example' });
    const c5 = await getChal();
    expect((await postReg(c5.cookies, c5.chal, 'ts_host', 'tok')).status).toBe(403);

    // Loopback hostname rejected for production request -> 403
    nextMockResponse = () =>
      Response.json({ success: true, action: 'signup', hostname: '127.0.0.1' });
    const c6 = await getChal();
    expect((await postReg(c6.cookies, c6.chal, 'ts_loop', 'tok')).status).toBe(403);

    // Valid Turnstile mock -> 201
    nextMockResponse = () =>
      Response.json({ success: true, action: 'signup', hostname: 'travel.example' });
    const c7 = await getChal();
    const okRes = await postReg(c7.cookies, c7.chal, 'ts_valid', 'valid-token');
    expect(okRes.status).toBe(201);
    expect(fetchSpy).toHaveBeenCalledTimes(6);
  });

  it('handles login/logout CSRF, wrong-password rate limit, one-time recovery reset, multi-device sessions, password change, and profile updates', async () => {
    await setFastTestRegistrationPolicy();
    const initialPass = 'InitialPass2026!';
    const user1 = await registerFastUser('pilot_alpha', '星尘行者', initialPass);

    // Profile PATCH updates displayName, avatarPreset, bio
    const profRes = await SELF.fetch(`${ORIGIN}/api/account/profile`, {
      method: 'PATCH',
      headers: authHeaders(user1),
      body: JSON.stringify({
        displayName: '  <星海>指挥官  ',
        avatarPreset: 'mars',
        bio: '穿越星云的摄影师',
      }),
    });
    expect(profRes.status).toBe(200);
    const profJson = (await profRes.json()) as { user: AccountSessionUser };
    expect(profJson.user.displayName).toBe('星海指挥官');
    expect(profJson.user.avatarPreset).toBe('mars');
    expect(profJson.user.bio).toBe('穿越星云的摄影师');

    // Login second device session
    const login2Res = await SELF.fetch(`${ORIGIN}/api/account/login`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 DeviceTwo',
      },
      body: JSON.stringify({ username: 'PILOT_ALPHA', password: initialPass }),
    });
    expect(login2Res.status).toBe(200);
    const cookies2 = mergeCookieHeader('', login2Res.headers.getSetCookie());
    const login2Body = (await login2Res.json()) as AccountLoginResponse;
    const dev2 = { cookies: cookies2, csrfToken: login2Body.csrfToken };

    // Login third device session
    const login3Res = await SELF.fetch(`${ORIGIN}/api/account/login`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'pilot_alpha', password: initialPass }),
    });
    expect(login3Res.status).toBe(200);
    const dev3 = {
      cookies: mergeCookieHeader('', login3Res.headers.getSetCookie()),
      csrfToken: ((await login3Res.json()) as AccountLoginResponse).csrfToken,
    };

    // Multi-device session listing + single revoke + scope=others revoke
    const sessListRes = await SELF.fetch(`${ORIGIN}/api/account/sessions`, {
      headers: { cookie: dev2.cookies },
    });
    expect(sessListRes.status).toBe(200);
    const sessList = (await sessListRes.json()) as UserSessionsResponse;
    expect(sessList.sessions).toHaveLength(3);
    expect(sessList.sessions.filter((s) => s.current)).toHaveLength(1);

    const otherSession = sessList.sessions.find((s) => !s.current)!;
    const revokeOne = await SELF.fetch(`${ORIGIN}/api/account/sessions/${otherSession.id}`, {
      method: 'DELETE',
      headers: authHeaders(dev2, false),
    });
    expect(revokeOne.status).toBe(200);

    const revokeOthers = await SELF.fetch(`${ORIGIN}/api/account/sessions?scope=others`, {
      method: 'DELETE',
      headers: authHeaders(dev2, false),
    });
    expect(revokeOthers.status).toBe(200);
    expect(((await revokeOthers.json()) as { revoked: number }).revoked).toBe(1);

    // dev3 is now logged out
    const meDev3 = (await (
      await SELF.fetch(`${ORIGIN}/api/account/me`, { headers: { cookie: dev3.cookies } })
    ).json()) as AccountMeResponse;
    expect(meDev3.authenticated).toBe(false);

    // Password change requires valid oldPassword and keeps current session while revoking others
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/password`, {
          method: 'POST',
          headers: authHeaders(dev2),
          body: JSON.stringify({ oldPassword: 'wrong-password', newPassword: 'ChangedPass2026!' }),
        })
      ).status,
    ).toBe(401);

    const changedPass = 'ChangedPass2026!';
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/password`, {
          method: 'POST',
          headers: authHeaders(dev2),
          body: JSON.stringify({ oldPassword: initialPass, newPassword: changedPass }),
        })
      ).status,
    ).toBe(200);

    // Recovery code password reset: invalid code -> 401; valid code -> 200, revokes all old sessions, rejects reuse
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/recover`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({
            username: 'pilot_alpha',
            recoveryCode: 'AAAA-BBBB-CCCC',
            newPassword: 'RecoveredPass2026!',
          }),
        })
      ).status,
    ).toBe(401);

    const usedCode = user1.recoveryCodes[0]!.toLowerCase().replace(/-/g, '');
    const recoveredPass = 'RecoveredPass2026!';
    const recoverRes = await SELF.fetch(`${ORIGIN}/api/account/recover`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'pilot_alpha',
        recoveryCode: usedCode,
        newPassword: recoveredPass,
      }),
    });
    expect(recoverRes.status).toBe(200);
    const recoverBody = (await recoverRes.json()) as AccountRecoverResponse;
    expect(recoverBody.remainingRecoveryCodes).toBe(7);
    const recoveredCookies = mergeCookieHeader('', recoverRes.headers.getSetCookie());

    // Old dev2 session was revoked by recover
    const dev2AfterRecover = (await (
      await SELF.fetch(`${ORIGIN}/api/account/me`, { headers: { cookie: dev2.cookies } })
    ).json()) as AccountMeResponse;
    expect(dev2AfterRecover.authenticated).toBe(false);

    // Reusing the same recovery code fails with 401
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/recover`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({
            username: 'pilot_alpha',
            recoveryCode: user1.recoveryCodes[0],
            newPassword: 'AnotherPass2026!',
          }),
        })
      ).status,
    ).toBe(401);

    // Regenerate recovery codes (requires CSRF and mandatory current password verification)
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
          method: 'POST',
          headers: { origin: ORIGIN, cookie: recoveredCookies, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
          method: 'POST',
          headers: authHeaders({ cookies: recoveredCookies, csrfToken: recoverBody.csrfToken }),
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);
    const regenRes = await SELF.fetch(`${ORIGIN}/api/account/recovery-codes/regenerate`, {
      method: 'POST',
      headers: authHeaders({ cookies: recoveredCookies, csrfToken: recoverBody.csrfToken }),
      body: JSON.stringify({ password: recoveredPass }),
    });
    expect(regenRes.status).toBe(200);
    const regenJson = (await regenRes.json()) as { recoveryCodes: string[] };
    expect(regenJson.recoveryCodes).toHaveLength(8);
    expect(regenJson.recoveryCodes[0]).not.toBe(user1.recoveryCodes[1]);

    // Logout requires CSRF (403 without), then revokes session
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/logout`, {
          method: 'POST',
          headers: { origin: ORIGIN, cookie: recoveredCookies },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/logout`, {
          method: 'POST',
          headers: authHeaders({ cookies: recoveredCookies, csrfToken: recoverBody.csrfToken }, false),
        })
      ).status,
    ).toBe(200);

    // Login wrong-password rate limit (8 per 15 min -> 9th attempt returns 429 even with correct password)
    for (let i = 0; i < 8; i += 1) {
      const bad = await SELF.fetch(`${ORIGIN}/api/account/login`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'CF-Connecting-IP': '198.51.100.88',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'pilot_alpha', password: 'wrong-password' }),
      });
      expect(bad.status).toBe(401);
    }
    const throttled = await SELF.fetch(`${ORIGIN}/api/account/login`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'CF-Connecting-IP': '198.51.100.88',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'pilot_alpha', password: recoveredPass }),
    });
    expect(throttled.status).toBe(429);
  });

  it('supports WebAuthn Passkey registration, discovery login, 404 on unknown credential ID, rename, and deletion', async () => {
    await setFastTestRegistrationPolicy();
    const user = await registerFastUser('passkey_user', '密钥用户');

    // Unauthenticated register options -> 401
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/passkeys/register/options`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(401);

    // Authenticated register options with promotion: true
    const regOptRes = await SELF.fetch(`${ORIGIN}/api/account/passkeys/register/options`, {
      method: 'POST',
      headers: authHeaders(user),
      body: JSON.stringify({ promotion: true, name: '测试设备密钥' }),
    });
    expect(regOptRes.status).toBe(200);
    const regOpt = (await regOptRes.json()) as {
      challengeId: string;
      options: {
        challenge: string;
        rp: { id?: string };
        authenticatorSelection?: {
          residentKey?: string;
          authenticatorAttachment?: string;
          userVerification?: string;
        };
      };
    };
    expect(regOpt.options.rp.id).toBe('127.0.0.1');
    expect(regOpt.options.authenticatorSelection?.residentKey).toBe('required');
    expect(regOpt.options.authenticatorSelection?.authenticatorAttachment).toBe('platform');
    expect(regOpt.options.authenticatorSelection?.userVerification).toBe('preferred');

    // Build and verify real WebAuthn P-256 attestation
    const authenticator = await createP256TestAuthenticator('127.0.0.1', ORIGIN);
    const regResponse = await authenticator.buildRegistrationResponse(regOpt.options.challenge);
    const regVerifyRes = await SELF.fetch(`${ORIGIN}/api/account/passkeys/register/verify`, {
      method: 'POST',
      headers: authHeaders(user),
      body: JSON.stringify({
        challengeId: regOpt.challengeId,
        name: 'MacBook Touch ID',
        response: regResponse,
      }),
    });
    expect(regVerifyRes.status).toBe(201);
    const regVerifyJson = (await regVerifyRes.json()) as {
      passkey: { id: string; name: string; backedUp: boolean };
    };
    expect(regVerifyJson.passkey.id).toBe(authenticator.credId);
    expect(regVerifyJson.passkey.name).toBe('MacBook Touch ID');

    // Subsequent registration options include excludeCredentials
    const regOpt2Res = await SELF.fetch(`${ORIGIN}/api/account/passkeys/register/options`, {
      method: 'POST',
      headers: authHeaders(user),
      body: JSON.stringify({}),
    });
    const regOpt2 = (await regOpt2Res.json()) as {
      options: { excludeCredentials?: Array<{ id: string }> };
    };
    expect(regOpt2.options.excludeCredentials?.some((c) => c.id === authenticator.credId)).toBe(true);

    // List & rename passkey
    const listRes = await SELF.fetch(`${ORIGIN}/api/account/passkeys`, {
      headers: { cookie: user.cookies },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as UserPasskeysResponse;
    expect(listJson.passkeys).toHaveLength(1);

    const renameRes = await SELF.fetch(
      `${ORIGIN}/api/account/passkeys/${encodeURIComponent(authenticator.credId)}`,
      {
        method: 'PATCH',
        headers: authHeaders(user),
        body: JSON.stringify({ name: '主力电脑密钥' }),
      },
    );
    expect(renameRes.status).toBe(200);

    // Discovery authentication options
    const loginOptRes = await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/options`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(loginOptRes.status).toBe(200);
    const loginOpt = (await loginOptRes.json()) as {
      challengeId: string;
      options: { challenge: string; allowCredentials?: unknown[]; userVerification?: string };
    };
    expect(loginOpt.options.allowCredentials).toEqual([]);
    expect(loginOpt.options.userVerification).toBe('preferred');

    // Unknown credential ID MUST return HTTP 404 (triggers Signal API signalUnknownCredential)
    const unknownAssertion = await authenticator.buildAuthenticationResponse(
      loginOpt.options.challenge,
      'dW5rbm93bi1jcmVkZW50aWFsLWlk',
    );
    const unknownVerifyRes = await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/verify`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ challengeId: loginOpt.challengeId, response: unknownAssertion }),
    });
    expect(unknownVerifyRes.status).toBe(404);

    // Valid passkey assertion login succeeds, sets travel_user_session, updates counter
    const loginOpt2 = (await (
      await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/options`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { challengeId: string; options: { challenge: string } };
    const validAssertion = await authenticator.buildAuthenticationResponse(loginOpt2.options.challenge);
    const validVerifyRes = await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/verify`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ challengeId: loginOpt2.challengeId, response: validAssertion }),
    });
    expect(validVerifyRes.status).toBe(200);
    const pkCookies = mergeCookieHeader('', validVerifyRes.headers.getSetCookie());
    expect(pkCookies).toContain('travel_user_session=');
    const pkBody = (await validVerifyRes.json()) as AccountLoginResponse;
    expect(pkBody.user.id).toBe(user.user.id);

    const updatedPasskeyRow = await env.DB.prepare('SELECT counter, last_used_at, name FROM user_passkeys WHERE id = ?')
      .bind(authenticator.credId)
      .first<{ counter: number; last_used_at: number | null; name: string }>();
    expect(Number(updatedPasskeyRow?.counter)).toBeGreaterThanOrEqual(2);
    expect(updatedPasskeyRow?.last_used_at).not.toBeNull();
    expect(updatedPasskeyRow?.name).toBe('主力电脑密钥');

    // Replaying same challengeId fails 400
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/verify`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ challengeId: loginOpt2.challengeId, response: validAssertion }),
        })
      ).status,
    ).toBe(400);

    // Delete passkey -> subsequent login attempt returns 404
    const delRes = await SELF.fetch(
      `${ORIGIN}/api/account/passkeys/${encodeURIComponent(authenticator.credId)}`,
      {
        method: 'DELETE',
        headers: authHeaders({ cookies: pkCookies, csrfToken: pkBody.csrfToken }, false),
      },
    );
    expect(delRes.status).toBe(200);

    const loginOpt3 = (await (
      await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/options`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { challengeId: string; options: { challenge: string } };
    const deletedAssertion = await authenticator.buildAuthenticationResponse(loginOpt3.options.challenge);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/passkeys/login/verify`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ challengeId: loginOpt3.challengeId, response: deletedAssertion }),
        })
      ).status,
    ).toBe(404);
  });

  it('enforces unified role=admin bootstrap-admin, last-admin guard (409), banned session invalidation, admin user governance, backup & cleanup', async () => {
    const setupToken = (env as unknown as AppBindings).SETUP_TOKEN!;

    // Bootstrap without setup token or admin -> 403
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin_bad', password: 'admin-password-2026' }),
        })
      ).status,
    ).toBe(403);

    // Bootstrap first unified admin via setup token
    const bootRes = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-travel-setup-token': setupToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username: 'chief_admin',
        displayName: '星图站长',
        password: 'ChiefAdminPassword2026!',
      }),
    });
    expect(bootRes.status).toBe(201);
    const adminCookies = mergeCookieHeader('', bootRes.headers.getSetCookie());
    const bootBody = (await bootRes.json()) as {
      user: AccountSessionUser;
      csrfToken: string;
      recoveryCodes: string[];
    };
    expect(bootBody.user.role).toBe('admin');
    expect(bootBody.recoveryCodes).toHaveLength(8);
    const adminAuth = { cookies: adminCookies, csrfToken: bootBody.csrfToken };

    // Verify unified role='admin' works across /api/account/me, /api/admin, and /api/admin/users
    const adminMe = (await (
      await SELF.fetch(`${ORIGIN}/api/account/me`, { headers: { cookie: adminAuth.cookies } })
    ).json()) as AccountMeResponse;
    expect(adminMe.isAdmin).toBe(true);
    expect((await SELF.fetch(`${ORIGIN}/api/admin`, { headers: { cookie: adminAuth.cookies } })).status).toBe(
      200,
    );

    // Regular user cannot access /api/admin/users (401)
    await setFastTestRegistrationPolicy();
    const regularUser = await registerFastUser('normal_player', '普通队员', 'NormalPass2026!');
    expect(
      (await SELF.fetch(`${ORIGIN}/api/admin/users`, { headers: { cookie: regularUser.cookies } })).status,
    ).toBe(401);

    // Last-admin protection: cannot demote or ban the sole active admin -> 409
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/users/${bootBody.user.id}`, {
          method: 'PATCH',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ role: 'user' }),
        })
      ).status,
    ).toBe(409);

    // Promote normal_player to admin -> now 2 admins exist -> demote normal_player back works -> cannot ban sole remaining admin
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/users/${regularUser.user.id}`, {
          method: 'PATCH',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ role: 'admin' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/users/${regularUser.user.id}`, {
          method: 'PATCH',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ role: 'user' }),
        })
      ).status,
    ).toBe(200);

    // Self-ban blocked (409)
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/users/${bootBody.user.id}`, {
          method: 'PATCH',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ status: 'banned', banReason: 'test' }),
        })
      ).status,
    ).toBe(409);

    // Admin policy & invite management
    const policyPatch = await SELF.fetch(`${ORIGIN}/api/admin/users/policy`, {
      method: 'PATCH',
      headers: authHeaders(adminAuth),
      body: JSON.stringify({ mode: 'invite_only', powBits: 15, dailyCap: 30 }),
    });
    expect(policyPatch.status).toBe(200);

    const inviteCreate = await SELF.fetch(`${ORIGIN}/api/admin/users/invites`, {
      method: 'POST',
      headers: authHeaders(adminAuth),
      body: JSON.stringify({ code: 'STAR2026', note: '测试邀请', maxUses: 3, expiresInDays: 7 }),
    });
    expect(inviteCreate.status).toBe(201);

    const usersListRes = await SELF.fetch(`${ORIGIN}/api/admin/users?q=normal`, {
      headers: { cookie: adminAuth.cookies },
    });
    expect(usersListRes.status).toBe(200);
    const usersList = (await usersListRes.json()) as AdminUsersListResponse;
    expect(usersList.users.some((u) => u.username === 'normal_player')).toBe(true);
    expect(usersList.policy.mode).toBe('invite_only');
    expect(usersList.invites.some((i) => i.code === 'STAR2026')).toBe(true);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/users/invites/STAR2026`, {
          method: 'DELETE',
          headers: authHeaders(adminAuth, false),
        })
      ).status,
    ).toBe(200);

    // User detail + admin password reset + ban + session invalidation
    const detailRes = await SELF.fetch(`${ORIGIN}/api/admin/users/${regularUser.user.id}`, {
      headers: { cookie: adminAuth.cookies },
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as AdminUserDetailResponse;
    expect(detail.sessions.length).toBeGreaterThanOrEqual(1);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/users/${regularUser.user.id}/reset-password`, {
          method: 'POST',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ newPassword: 'AdminResetPass2026!' }),
        })
      ).status,
    ).toBe(200);

    // Old session revoked after admin password reset
    const meAfterReset = (await (
      await SELF.fetch(`${ORIGIN}/api/account/me`, { headers: { cookie: regularUser.cookies } })
    ).json()) as AccountMeResponse;
    expect(meAfterReset.authenticated).toBe(false);

    // Log back in with new password, then ban user -> deletes sessions + rejects login with 403
    const reLoginRes = await SELF.fetch(`${ORIGIN}/api/account/login`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'normal_player', password: 'AdminResetPass2026!' }),
    });
    expect(reLoginRes.status).toBe(200);
    const activeNormalCookies = mergeCookieHeader('', reLoginRes.headers.getSetCookie());

    const banRes = await SELF.fetch(`${ORIGIN}/api/admin/users/${regularUser.user.id}`, {
      method: 'PATCH',
      headers: authHeaders(adminAuth),
      body: JSON.stringify({ status: 'banned', banReason: '违规刷屏' }),
    });
    expect(banRes.status).toBe(200);

    const meAfterBan = (await (
      await SELF.fetch(`${ORIGIN}/api/account/me`, { headers: { cookie: activeNormalCookies } })
    ).json()) as AccountMeResponse;
    expect(meAfterBan.authenticated).toBe(false);

    const bannedLoginRes = await SELF.fetch(`${ORIGIN}/api/account/login`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'normal_player', password: 'AdminResetPass2026!' }),
    });
    expect(bannedLoginRes.status).toBe(403);
    expect(await bannedLoginRes.text()).toContain('违规刷屏');

    // SQL backup includes account tables and excludes user_sessions & auth_challenges
    const backupRes = await SELF.fetch(`${ORIGIN}/api/admin/backup?mode=sql`, {
      headers: { cookie: adminAuth.cookies },
    });
    expect(backupRes.status).toBe(200);
    const backupJson = (await backupRes.json()) as { sql: string };
    expect(backupJson.sql).toContain('CREATE TABLE IF NOT EXISTS users');
    expect(backupJson.sql).toContain('CREATE TABLE IF NOT EXISTS sandstorm_profiles');
    expect(backupJson.sql).toContain('CREATE TABLE IF NOT EXISTS journey_comments');
    expect(backupJson.sql).not.toContain('INSERT INTO user_sessions');
    expect(backupJson.sql).not.toContain('INSERT INTO auth_challenges');

    // Maintenance cleanup purges expired user_sessions & auth_challenges
    const expiredAt = Date.now() - 10_000;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
         VALUES ('exp_sess', ?, 'exp_hash_123', 'v1', 'password', '127.0.0.1', '{}', ?, ?, ?)`,
      ).bind(regularUser.user.id, expiredAt - 1000, expiredAt - 1000, expiredAt),
      env.DB.prepare(
        `INSERT INTO auth_challenges (id, kind, challenge, user_id, visitor_id, address, meta_json, expires_at, consumed_at)
         VALUES ('exp_chal', 'register_pow', 'abc', '', 'v1', '127.0.0.1', '{}', ?, NULL)`,
      ).bind(expiredAt),
    ]);
    const cleanRes = await SELF.fetch(`${ORIGIN}/api/admin/maintenance/cleanup`, {
      method: 'POST',
      headers: authHeaders(adminAuth, false),
    });
    expect(cleanRes.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM user_sessions WHERE id = 'exp_sess'").first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM auth_challenges WHERE id = 'exp_chal'").first(),
    ).toBeNull();
  });

  it('supports bookmarks, sky spots, preferences, clipboard my-drops/owner delete, journey comments & moderation, and arcade bests merge', async () => {
    await setFastTestRegistrationPolicy();
    const userA = await registerFastUser('feat_alice', 'Alice');
    const userB = await registerFastUser('feat_bob', 'Bob');
    const bootAdmin = await SELF.fetch(`${ORIGIN}/api/account/bootstrap-admin`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'feat_admin', password: 'AdminPassWord2026!' }),
    });
    const adminCookies = mergeCookieHeader('', bootAdmin.headers.getSetCookie());
    const adminAuth = {
      cookies: adminCookies,
      csrfToken: ((await bootAdmin.json()) as { csrfToken: string }).csrfToken,
    };

    // Seed public & private journeys + media
    await env.DB.batch([
      env.DB.prepare('INSERT INTO journeys (id, data) VALUES (?, ?)').bind(
        'j_pub_feat',
        JSON.stringify({
          id: 'j_pub_feat',
          title: '川藏线星空',
          subtitle: '',
          startDate: '2026-10-01',
          endDate: '2026-10-05',
          visibility: 'public',
          coverId: 'm_pub_feat',
          stops: [{ id: 's1', name: '理塘', region: '', lat: 30, lng: 100, date: '2026-10-01', note: '', mediaIds: ['m_pub_feat'] }],
          createdAt: '2026-10-05T00:00:00Z',
        }),
      ),
      env.DB.prepare('INSERT INTO journeys (id, data) VALUES (?, ?)').bind(
        'j_priv_feat',
        JSON.stringify({
          id: 'j_priv_feat',
          title: '私密旅途',
          subtitle: '',
          startDate: '2026-10-06',
          endDate: '2026-10-07',
          visibility: 'private',
          coverId: null,
          stops: [],
          createdAt: '2026-10-07T00:00:00Z',
        }),
      ),
      env.DB.prepare('INSERT INTO journey_media (media_id, journey_id) VALUES (?, ?)').bind(
        'm_pub_feat',
        'j_pub_feat',
      ),
      env.DB.prepare(
        'INSERT INTO media (id, data, original, thumbnail, preview, hash) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(
        'm_pub_feat',
        JSON.stringify({ id: 'm_pub_feat', name: 'litang.jpg' }),
        'atlas/m_pub_feat/original.jpg',
        'atlas/m_pub_feat/thumb.webp',
        'atlas/m_pub_feat/preview.webp',
        'h_pub_feat',
      ),
    ]);

    // 1. Bookmarks (journey & media)
    expect((await SELF.fetch(`${ORIGIN}/api/account/bookmarks`)).status).toBe(401);
    const bmJourney = await SELF.fetch(`${ORIGIN}/api/account/bookmarks/toggle`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ kind: 'journey', targetId: 'j_pub_feat' }),
    });
    expect(bmJourney.status).toBe(200);
    expect(((await bmJourney.json()) as { bookmarked: boolean }).bookmarked).toBe(true);

    const bmMedia = await SELF.fetch(`${ORIGIN}/api/account/bookmarks/toggle`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ kind: 'media', targetId: 'm_pub_feat' }),
    });
    expect(bmMedia.status).toBe(200);
    expect(((await bmMedia.json()) as { bookmarked: boolean }).bookmarked).toBe(true);

    // Private journey cannot be bookmarked -> 404
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/bookmarks/toggle`, {
          method: 'POST',
          headers: authHeaders(userA),
          body: JSON.stringify({ kind: 'journey', targetId: 'j_priv_feat' }),
        })
      ).status,
    ).toBe(404);

    // Toggling existing bookmark removes it
    const bmOff = await SELF.fetch(`${ORIGIN}/api/account/bookmarks/toggle`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ kind: 'journey', targetId: 'j_pub_feat' }),
    });
    expect(((await bmOff.json()) as { bookmarked: boolean; bookmarks: UserBookmarksResponse['bookmarks'] }).bookmarks).toHaveLength(1);

    // 2. Sky spots CRUD + ownership isolation
    const badSpot = await SELF.fetch(`${ORIGIN}/api/account/sky-spots`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ name: '越界点', lat: 95, lng: 100 }),
    });
    expect(badSpot.status).toBe(400);

    const createSpot = await SELF.fetch(`${ORIGIN}/api/account/sky-spots`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({
        name: '理塘牧场观测点',
        lat: 29.99,
        lng: 100.27,
        yaw: 180,
        pitch: 0.45,
        fov: 65,
        note: '银河核心很清晰',
      }),
    });
    expect(createSpot.status).toBe(201);
    const spotId = ((await createSpot.json()) as { spot: { id: string } }).spot.id;

    const listSpots = (await (
      await SELF.fetch(`${ORIGIN}/api/account/sky-spots`, { headers: { cookie: userA.cookies } })
    ).json()) as UserSkySpotsResponse;
    expect(listSpots.spots).toHaveLength(1);

    // User B cannot delete User A's spot
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/sky-spots/${spotId}`, {
          method: 'DELETE',
          headers: authHeaders(userB, false),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/sky-spots/${spotId}`, {
          method: 'DELETE',
          headers: authHeaders(userA, false),
        })
      ).status,
    ).toBe(200);

    // 3. User preferences
    const patchPrefs = await SELF.fetch(`${ORIGIN}/api/account/preferences`, {
      method: 'PATCH',
      headers: authHeaders(userA),
      body: JSON.stringify({ theme: 'dark', ambience: { rain: 0.4 } }),
    });
    expect(patchPrefs.status).toBe(200);
    const getPrefs = (await (
      await SELF.fetch(`${ORIGIN}/api/account/preferences`, { headers: { cookie: userA.cookies } })
    ).json()) as UserPreferencesResponse;
    expect(getPrefs.prefs).toEqual({ theme: 'dark', ambience: { rain: 0.4 } });

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/account/preferences`, {
          method: 'PATCH',
          headers: authHeaders(userA),
          body: JSON.stringify({ theme: 'neon' }),
        })
      ).status,
    ).toBe(400);

    // 4. Clipboard my-drops & owner delete without X-Destroy-Token
    const clipRes = await SELF.fetch(`${ORIGIN}/api/clipboard`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ content: '用户A的云端闪传文本', maxViews: 5 }),
    });
    expect(clipRes.status).toBe(201);
    const clip = (await clipRes.json()) as ClipboardCreateResponse;

    const mineA = (await (
      await SELF.fetch(`${ORIGIN}/api/clipboard/mine`, { headers: { cookie: userA.cookies } })
    ).json()) as { drops: Array<{ code: string }> };
    expect(mineA.drops.some((d) => d.code === clip.code)).toBe(true);

    const mineB = (await (
      await SELF.fetch(`${ORIGIN}/api/clipboard/mine`, { headers: { cookie: userB.cookies } })
    ).json()) as { drops: Array<{ code: string }> };
    expect(mineB.drops).toHaveLength(0);

    // User B cannot delete User A's drop without token
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/clipboard/${clip.code}`, {
          method: 'DELETE',
          headers: authHeaders(userB, false),
        })
      ).status,
    ).toBe(404);
    // User A CAN delete own drop with CSRF and no X-Destroy-Token
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/clipboard/${clip.code}`, {
          method: 'DELETE',
          headers: authHeaders(userA, false),
        })
      ).status,
    ).toBe(200);

    // 5. Journey comments create/list/delete/admin-hide
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ content: '未登录留言' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_priv_feat/comments`, {
          method: 'POST',
          headers: authHeaders(userA),
          body: JSON.stringify({ content: '私密旅途留言' }),
        })
      ).status,
    ).toBe(404);

    const cmtRes = await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ content: '  <script>真美的</script>川西银河！  ' }),
    });
    expect(cmtRes.status).toBe(201);
    const createdCmt = ((await cmtRes.json()) as { comment: JourneyCommentItem }).comment;
    expect(createdCmt.content).toBe('script真美的/script川西银河！');

    const listCmt1 = (await (
      await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments`)
    ).json()) as JourneyCommentsResponse;
    expect(listCmt1.comments).toHaveLength(1);

    // User B cannot delete User A's comment -> 403
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments/${createdCmt.id}`, {
          method: 'DELETE',
          headers: authHeaders(userB, false),
        })
      ).status,
    ).toBe(403);

    // Admin hides comment -> disappears from public list, then restores -> reappears, then deletes
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/comments/${createdCmt.id}`, {
          method: 'PATCH',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ status: 'hidden' }),
        })
      ).status,
    ).toBe(200);
    const listHidden = (await (
      await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments`)
    ).json()) as JourneyCommentsResponse;
    expect(listHidden.comments).toHaveLength(0);

    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/admin/comments/${createdCmt.id}`, {
          method: 'PATCH',
          headers: authHeaders(adminAuth),
          body: JSON.stringify({ status: 'visible' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        (await (
          await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments`)
        ).json()) as JourneyCommentsResponse
      ).comments,
    ).toHaveLength(1);

    // Author deletes comment
    expect(
      (
        await SELF.fetch(`${ORIGIN}/api/journeys/j_pub_feat/comments/${createdCmt.id}`, {
          method: 'DELETE',
          headers: authHeaders(userA, false),
        })
      ).status,
    ).toBe(200);

    // 6. Arcade personal bests merge (keeps higher desc, lower asc)
    const merge1 = await SELF.fetch(`${ORIGIN}/api/arcade/bests/merge`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ bests: { dino: 1200, minesweeper: 45000 } }),
    });
    expect(merge1.status).toBe(200);

    const merge2 = await SELF.fetch(`${ORIGIN}/api/arcade/bests/merge`, {
      method: 'POST',
      headers: authHeaders(userA),
      body: JSON.stringify({ bests: { dino: 800, minesweeper: 21500 } }),
    });
    expect(merge2.status).toBe(200);
    const bestsBody = (await merge2.json()) as ArcadeUserBestsResponse;
    expect(bestsBody.bests.dino?.bestScore).toBe(1200);
    expect(bestsBody.bests.minesweeper?.bestScore).toBe(21500);
  });
});
