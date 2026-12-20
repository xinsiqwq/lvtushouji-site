import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { resolveTrustedMirrorOrigin } from './download-accel';
import { CloudSecurityError } from '../middleware/security';
import type { AccountSessionUser, UserPasskeySummary } from '../../shared/types';
import type { AppBindings, CloudContext } from '../types';

const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_PASSKEYS_PER_USER = 20;
// Keep registration/authentication userVerification aligned with server verification via one source of truth.
// 'preferred' requests biometric/PIN verification whenever supported while preserving compatibility with
// cross-platform desktop/synced passkeys that cannot enforce UV; requireUserVerification mirrors it cleanly.
const PASSKEY_USER_VERIFICATION = 'preferred' as const;
const encoder = new TextEncoder();

function resolveRequireUserVerification(
  expected: WebAuthnChallengeMeta['expectedUserVerification'] | undefined,
): boolean {
  return expected === 'required';
}

type WebAuthnChallengeMeta = {
  rpID: string;
  expectedOrigin: string;
  expectedUserVerification: 'preferred' | 'required' | 'discouraged';
  name?: string;
};

export type PasskeyRow = {
  id: string;
  user_id: string;
  public_key: string;
  credential_type: string;
  device_type: string;
  backed_up: number;
  aaguid: string;
  name: string;
  transports_json: string;
  counter: number;
  registered_at: number;
  last_used_at: number | null;
};

export type JoinedPasskeyUserRow = PasskeyRow & {
  u_id: string;
  u_username: string;
  u_display_name: string;
  u_avatar_preset: string;
  u_bio: string;
  u_role: 'user' | 'admin';
  u_status: 'active' | 'banned';
  u_ban_reason: string;
  u_last_login_at: number | null;
  u_created_at: number;
  u_updated_at: number;
};

export async function resolveWebAuthnConfig(
  request: Request,
  env: AppBindings,
): Promise<{ rpID: string; rpName: string; expectedOrigin: string }> {
  const mirrorOrigin = await resolveTrustedMirrorOrigin(request, env);
  if (mirrorOrigin) {
    const mirrorUrl = new URL(mirrorOrigin);
    return {
      rpID: mirrorUrl.hostname,
      rpName: 'Secret',
      expectedOrigin: mirrorUrl.origin,
    };
  }
  const reqUrl = new URL(request.url);
  const rpID = env.WEBAUTHN_RP_ID?.trim() || reqUrl.hostname;
  const expectedOrigin = env.WEBAUTHN_ORIGIN?.trim() || reqUrl.origin;
  return {
    rpID,
    rpName: 'Secret',
    expectedOrigin,
  };
}

export function sanitizePasskeyName(raw: unknown, fallback = '通行密钥'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...cleaned];
  if (chars.length === 0) return fallback;
  return chars.slice(0, 32).join('');
}

export function parseTransports(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === 'string');
    }
  } catch {
    /* Ignore malformed transports JSON */
  }
  return [];
}

export function mapPasskeyRow(row: PasskeyRow): UserPasskeySummary {
  return {
    id: row.id,
    name: row.name,
    deviceType: row.device_type,
    backedUp: Number(row.backed_up) === 1,
    aaguid: row.aaguid || '',
    transports: parseTransports(row.transports_json),
    registeredAt: new Date(Number(row.registered_at)).toISOString(),
    lastUsedAt: row.last_used_at ? new Date(Number(row.last_used_at)).toISOString() : null,
  };
}

export async function createPasskeyRegistrationOptions(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  user: AccountSessionUser,
  opts: { promotion?: boolean; name?: unknown; requireUserVerification?: boolean } = {},
): Promise<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }> {
  const existingRows = await env.DB.prepare(
    'SELECT id, transports_json FROM user_passkeys WHERE user_id = ? ORDER BY registered_at DESC',
  )
    .bind(user.id)
    .all<{ id: string; transports_json: string }>();

  if (existingRows.results.length >= MAX_PASSKEYS_PER_USER) {
    throw new CloudSecurityError(`每个账号最多绑定 ${MAX_PASSKEYS_PER_USER} 个通行密钥`, 400);
  }

  const { rpID, rpName, expectedOrigin } = await resolveWebAuthnConfig(request, env);
  const expectedUserVerification: WebAuthnChallengeMeta['expectedUserVerification'] =
    user.role === 'admin' || opts.requireUserVerification === true
      ? 'required'
      : PASSKEY_USER_VERIFICATION;
  const name = sanitizePasskeyName(opts.name, '通行密钥');

  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userName: user.username,
    userDisplayName: user.displayName || user.username,
    userID: encoder.encode(user.id).slice(),
    attestationType: 'none',
    excludeCredentials: existingRows.results.map((r) => ({
      id: r.id,
      transports: parseTransports(r.transports_json),
    })),
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: expectedUserVerification,
      ...(opts.promotion === true ? { authenticatorAttachment: 'platform' } : {}),
    },
  });

  const now = Date.now();
  const challengeId = crypto.randomUUID();
  const meta: WebAuthnChallengeMeta = {
    rpID,
    expectedOrigin,
    expectedUserVerification,
    name,
  };

  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, challenge, user_id, visitor_id, address, meta_json, expires_at, consumed_at)
     VALUES (?, 'webauthn_register', ?, ?, ?, ?, ?, ?, NULL)`,
  )
    .bind(
      challengeId,
      options.challenge,
      user.id,
      ctx.visitorId,
      ctx.address,
      JSON.stringify(meta),
      now + WEBAUTHN_CHALLENGE_TTL_MS,
    )
    .run();

  return { challengeId, options };
}

export async function verifyPasskeyRegistration(
  env: AppBindings,
  ctx: CloudContext,
  user: AccountSessionUser,
  challengeId: string,
  response: RegistrationResponseJSON,
  overrideName?: unknown,
): Promise<UserPasskeySummary> {
  if (!/^[a-f0-9-]{36}$/i.test(challengeId)) {
    throw new CloudSecurityError('无效的通行密钥注册请求', 400);
  }
  const now = Date.now();
  const consumed = await env.DB.prepare(
    `UPDATE auth_challenges
     SET consumed_at = ?
     WHERE id = ? AND kind = 'webauthn_register' AND user_id = ? AND consumed_at IS NULL AND expires_at > ?
     RETURNING challenge, meta_json`,
  )
    .bind(now, challengeId, user.id, now)
    .first<{ challenge: string; meta_json: string }>();

  if (!consumed?.challenge) {
    throw new CloudSecurityError('通行密钥注册挑战已过期或失效，请重新发起', 400);
  }

  let meta: WebAuthnChallengeMeta;
  try {
    meta = JSON.parse(consumed.meta_json) as WebAuthnChallengeMeta;
  } catch {
    throw new CloudSecurityError('通行密钥注册上下文损坏，请重试', 400);
  }

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: consumed.challenge,
      expectedOrigin: meta.expectedOrigin,
      expectedRPID: meta.rpID,
      requireUserVerification: resolveRequireUserVerification(meta.expectedUserVerification),
    });
  } catch {
    throw new CloudSecurityError('通行密钥注册验证失败，请重试', 400);
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new CloudSecurityError('通行密钥注册未通过验证', 400);
  }

  const info = verification.registrationInfo;
  const credentialId = info.credential.id;
  const publicKeyB64 = isoBase64URL.fromBuffer(info.credential.publicKey);
  const transportsJson = JSON.stringify(info.credential.transports ?? []);
  const name = sanitizePasskeyName(overrideName, meta.name || '通行密钥');
  const backedUp = info.credentialBackedUp ? 1 : 0;

  const existing = await env.DB.prepare('SELECT id FROM user_passkeys WHERE id = ?')
    .bind(credentialId)
    .first<{ id: string }>();
  if (existing) {
    throw new CloudSecurityError('该通行密钥已绑定账号，请勿重复添加', 409);
  }

  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM user_passkeys WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ cnt: number }>();
  if (Number(countRow?.cnt ?? 0) >= MAX_PASSKEYS_PER_USER) {
    throw new CloudSecurityError(`每个账号最多绑定 ${MAX_PASSKEYS_PER_USER} 个通行密钥`, 400);
  }

  let insertRes: D1Result<Record<string, unknown>>;
  try {
    insertRes = await env.DB.prepare(
      `INSERT INTO user_passkeys
         (id, user_id, public_key, credential_type, device_type, backed_up, aaguid, name, transports_json, counter, registered_at, last_used_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL
       WHERE (SELECT COUNT(*) FROM user_passkeys WHERE user_id = ?) < ?`,
    )
      .bind(
        credentialId,
        user.id,
        publicKeyB64,
        info.credentialType || 'public-key',
        info.credentialDeviceType || 'singleDevice',
        backedUp,
        info.aaguid || '',
        name,
        transportsJson,
        Number(info.credential.counter ?? 0),
        now,
        user.id,
        MAX_PASSKEYS_PER_USER,
      )
      .run();
  } catch (error) {
    if (String(error).toLowerCase().includes('unique')) {
      throw new CloudSecurityError('该通行密钥已绑定账号，请勿重复添加', 409);
    }
    throw error;
  }

  if (!insertRes.meta.changes) {
    throw new CloudSecurityError(`每个账号最多绑定 ${MAX_PASSKEYS_PER_USER} 个通行密钥`, 400);
  }

  return {
    id: credentialId,
    name,
    deviceType: info.credentialDeviceType || 'singleDevice',
    backedUp: Boolean(backedUp),
    aaguid: info.aaguid || '',
    transports: info.credential.transports ?? [],
    registeredAt: new Date(now).toISOString(),
    lastUsedAt: null,
  };
}

export async function createPasskeyAuthenticationOptions(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  opts: { requireUserVerification?: boolean } = {},
): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const { rpID, expectedOrigin } = await resolveWebAuthnConfig(request, env);
  const expectedUserVerification: WebAuthnChallengeMeta['expectedUserVerification'] =
    opts.requireUserVerification === true ? 'required' : PASSKEY_USER_VERIFICATION;

  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [],
    userVerification: expectedUserVerification,
  });

  const now = Date.now();
  const challengeId = crypto.randomUUID();
  const meta: WebAuthnChallengeMeta = {
    rpID,
    expectedOrigin,
    expectedUserVerification,
  };

  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, challenge, user_id, visitor_id, address, meta_json, expires_at, consumed_at)
     VALUES (?, 'webauthn_login', ?, '', ?, ?, ?, ?, NULL)`,
  )
    .bind(
      challengeId,
      options.challenge,
      ctx.visitorId,
      ctx.address,
      JSON.stringify(meta),
      now + WEBAUTHN_CHALLENGE_TTL_MS,
    )
    .run();

  return { challengeId, options };
}

export async function verifyPasskeyAuthentication(
  env: AppBindings,
  challengeId: string,
  response: AuthenticationResponseJSON,
): Promise<JoinedPasskeyUserRow> {
  if (!/^[a-f0-9-]{36}$/i.test(challengeId)) {
    throw new CloudSecurityError('无效的通行密钥登录请求', 400);
  }
  if (!response || typeof response.id !== 'string' || !response.id) {
    throw new CloudSecurityError('通行密钥凭据数据无效', 400);
  }

  const now = Date.now();
  const consumed = await env.DB.prepare(
    `UPDATE auth_challenges
     SET consumed_at = ?
     WHERE id = ? AND kind = 'webauthn_login' AND consumed_at IS NULL AND expires_at > ?
     RETURNING challenge, meta_json`,
  )
    .bind(now, challengeId, now)
    .first<{ challenge: string; meta_json: string }>();

  if (!consumed?.challenge) {
    throw new CloudSecurityError('通行密钥登录挑战已过期或失效，请重试', 400);
  }

  let meta: WebAuthnChallengeMeta;
  try {
    meta = JSON.parse(consumed.meta_json) as WebAuthnChallengeMeta;
  } catch {
    throw new CloudSecurityError('通行密钥登录上下文损坏，请重试', 400);
  }

  const joined = await env.DB.prepare(
    `SELECT p.*,
            u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
            u.avatar_preset AS u_avatar_preset, u.bio AS u_bio, u.role AS u_role,
            u.status AS u_status, u.ban_reason AS u_ban_reason,
            u.last_login_at AS u_last_login_at, u.created_at AS u_created_at, u.updated_at AS u_updated_at
     FROM user_passkeys p
     JOIN users u ON u.id = p.user_id
     WHERE p.id = ?
     LIMIT 1`,
  )
    .bind(response.id)
    .first<JoinedPasskeyUserRow>();

  if (!joined) {
    // Return 404 so browsers supporting WebAuthn Signal API can invoke signalUnknownCredential
    // to purge orphaned/deleted passkeys; ban status is never disclosed before signature verification.
    throw new CloudSecurityError('该通行密钥不存在或已被移除', 404);
  }

  const mustVerifyUser =
    resolveRequireUserVerification(meta.expectedUserVerification) || joined.u_role === 'admin';

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: consumed.challenge,
      expectedOrigin: meta.expectedOrigin,
      expectedRPID: meta.rpID,
      credential: {
        id: joined.id,
        publicKey: isoBase64URL.toBuffer(joined.public_key),
        counter: Number(joined.counter),
        transports: parseTransports(joined.transports_json),
      },
      requireUserVerification: mustVerifyUser,
    });
  } catch {
    throw new CloudSecurityError('通行密钥验证失败', 401);
  }

  if (!verification.verified) {
    throw new CloudSecurityError('通行密钥验证失败', 401);
  }

  // Only inspect ban status AFTER cryptographic proof of key ownership
  if (joined.u_status === 'banned') {
    throw new CloudSecurityError(
      `该账号已被停用${joined.u_ban_reason ? `：${joined.u_ban_reason}` : ''}`,
      403,
    );
  }

  const info = verification.authenticationInfo;
  const newCounter = Number(info.newCounter ?? joined.counter);
  const updateRes = await env.DB.prepare(
    `UPDATE user_passkeys
     SET counter = ?, device_type = ?, backed_up = ?, last_used_at = ?
     WHERE id = ? AND (counter = 0 OR ? > counter)`,
  )
    .bind(
      newCounter,
      info.credentialDeviceType || joined.device_type,
      info.credentialBackedUp ? 1 : 0,
      now,
      joined.id,
      newCounter,
    )
    .run();

  if (!updateRes.meta.changes) {
    throw new CloudSecurityError('通行密钥验证失败', 401);
  }

  return joined;
}
