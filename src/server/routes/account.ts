import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { Hono } from 'hono';
import { isAvatarPreset } from '../../shared/sandstorm-ranks';
import type {
  AccountLoginResponse,
  AccountMeResponse,
  AccountRecoverResponse,
  AccountRegisterResponse,
  AccountSessionUser,
  AvatarPresetId,
  DeviceInfo,
  SandstormProfile,
  UserPasskeysResponse,
  UserSessionSummary,
  UserSessionsResponse,
} from '../../shared/types';
import type { QuotaPoolStatus } from '../../shared/v70-contracts';
import { getQuotaPoolStatus } from '../middleware/cost-limits';
import { writeAppLog } from '../lib/app-logger';
import {
  enforceRegistrationGuards,
  issueRegistrationChallenge,
  refundRegistrationDailyCap,
  refundRegistrationInvite,
} from '../lib/anti-abuse';
import {
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  mapPasskeyRow,
  sanitizePasskeyName,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
  type PasskeyRow,
} from '../lib/webauthn';
import {
  CloudSecurityError,
  cookieValue,
  countRateLimit,
  digestHex,
  formatCookie,
  hashPasswordRecord,
  hmacHex,
  isHttpsRequest,
  noteSecurityEvent,
  parseDevice,
  randomHex,
  readBoundedJson,
  requireCloudUser,
  timingSafeEqualText,
  USER_SESSION_COOKIE_NAME,
  USER_SESSION_MS,
  verifyPasswordRecord,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';
import { mapSandstormProfileRow, type SandstormProfileRow } from './sandstorm';

export const accountRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_COUNT = 8;
const MAX_SESSIONS_PER_USER = 20;
const DUMMY_PASSWORD_RECORD = JSON.stringify({
  algorithm: 'pbkdf2-sha256-v1',
  iterations: 100000,
  salt: '0'.repeat(64),
  digest: '0'.repeat(64),
});

type UserRow = {
  id: string;
  username: string;
  username_lower: string;
  display_name: string;
  avatar_preset: string;
  bio: string;
  role: 'user' | 'admin';
  status: 'active' | 'banned';
  ban_reason: string;
  password_hash: string;
  recovery_codes_json: string;
  last_login_at: number | null;
  created_at: number;
  updated_at: number;
};

type UserSessionRow = {
  id: string;
  user_id: string;
  auth_method: string;
  address: string;
  device: string;
  created_at: number;
  last_seen: number;
  expires_at: number;
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function validateUsername(raw: unknown): { username: string; usernameLower: string } {
  if (typeof raw !== 'string') {
    throw new CloudSecurityError('用户名需为 3～24 位字母、数字、下划线或连字符', 400);
  }
  const username = raw.trim();
  if (!/^[A-Za-z0-9_-]{3,24}$/.test(username)) {
    throw new CloudSecurityError('用户名需为 3～24 位字母、数字、下划线或连字符', 400);
  }
  return { username, usernameLower: username.toLowerCase() };
}

function sanitizeDisplayName(raw: unknown, fallback?: string): string {
  if ((raw === undefined || raw === null || raw === '') && fallback) {
    raw = fallback;
  }
  if (typeof raw !== 'string') {
    throw new CloudSecurityError('昵称需为 1～16 个字符', 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < 1 || len > 16) {
    throw new CloudSecurityError('昵称需为 1～16 个字符', 400);
  }
  return cleaned;
}

function sanitizeBio(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new CloudSecurityError('个人简介格式无效', 400);
  }
  const cleaned = raw.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  const chars = [...cleaned];
  if (chars.length > 160) {
    throw new CloudSecurityError('个人简介不能超过 160 字', 400);
  }
  return cleaned;
}

function validatePassword(raw: unknown, label = '密码'): string {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 256) {
    throw new CloudSecurityError(`${label}长度需为 8～256 个字符`, 400);
  }
  return raw;
}

function parseAvatarPreset(raw: unknown, fallback: AvatarPresetId = 'orbit'): AvatarPresetId {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (isAvatarPreset(raw)) return raw;
  throw new CloudSecurityError('无效的预设头像', 400);
}

function normalizeRecoveryCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.toUpperCase().replace(/[\s-]+/g, '').trim();
  return /^[A-Z0-9]{8,24}$/.test(cleaned) ? cleaned : '';
}

async function generateRecoveryCodes(
  secret: string,
): Promise<{ plain: string[]; hashes: string[] }> {
  const plain: string[] = [];
  const hashes: string[] = [];
  const randomBytes = new Uint8Array(12);

  for (let i = 0; i < RECOVERY_CODE_COUNT; i += 1) {
    crypto.getRandomValues(randomBytes);
    let raw = '';
    for (let j = 0; j < 12; j += 1) {
      raw += RECOVERY_ALPHABET[randomBytes[j]! % RECOVERY_ALPHABET.length]!;
    }
    plain.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
    hashes.push(await hmacHex(secret, `recovery:${raw}`));
  }
  return { plain, hashes };
}

function mapUserRow(row: UserRow): AccountSessionUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarPreset: isAvatarPreset(row.avatar_preset) ? row.avatar_preset : 'orbit',
    bio: row.bio || '',
    role: row.role === 'admin' ? 'admin' : 'user',
    status: row.status === 'banned' ? 'banned' : 'active',
    lastLoginAt: row.last_login_at ? iso(Number(row.last_login_at)) : null,
    createdAt: iso(Number(row.created_at)),
    updatedAt: iso(Number(row.updated_at)),
  };
}

function defaultSandstormProfile(
  userId: string,
  updatedAt = new Date().toISOString(),
  isAdmin = false,
): SandstormProfile {
  return mapSandstormProfileRow(
    {
      user_id: userId,
      settings_json: '{}',
      career_total_json: '{}',
      career_online_json: '{}',
      online_matches: 0,
      online_wins: 0,
      online_kills: 0,
      online_deaths: 0,
      online_headshots: 0,
      online_mvps: 0,
      online_rating: 1000,
      total_matches: 0,
      total_wins: 0,
      total_kills: 0,
      total_deaths: 0,
      total_headshots: 0,
      total_mvps: 0,
      total_xp: 0,
      medals_json: '[]',
      unlocked_items_json: '{}',
      parkour_best_ms: 0,
      updated_at: updatedAt,
    },
    { isAdmin },
  );
}

async function fetchSandstormProfile(
  db: D1Database,
  userId: string,
  isAdmin = false,
): Promise<SandstormProfile> {
  const row = await db
    .prepare('SELECT * FROM sandstorm_profiles WHERE user_id = ?')
    .bind(userId)
    .first<SandstormProfileRow>();
  return row ? mapSandstormProfileRow(row, { isAdmin }) : defaultSandstormProfile(userId, undefined, isAdmin);
}

async function issueUserSession(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  user: AccountSessionUser,
  authMethod: 'password' | 'passkey' | 'recovery' | 'register' | 'bootstrap',
): Promise<string> {
  const sessionId = crypto.randomUUID();
  const token = randomHex();
  const tokenHash = await digestHex(token);
  const now = Date.now();
  const expiresAt = now + USER_SESSION_MS;
  const device = JSON.stringify(parseDevice(request));

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      sessionId,
      user.id,
      tokenHash,
      ctx.visitorId,
      authMethod,
      ctx.address,
      device,
      now,
      now,
      expiresAt,
    ),
    env.DB.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').bind(
      now,
      now,
      user.id,
    ),
    env.DB.prepare(
      `DELETE FROM user_sessions
       WHERE user_id = ?
         AND id NOT IN (
           SELECT id FROM user_sessions
           WHERE user_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?
         )`,
    ).bind(user.id, user.id, MAX_SESSIONS_PER_USER),
  ]);

  const https = isHttpsRequest(request);
  ctx.user = { ...user, lastLoginAt: iso(now), updatedAt: iso(now) };
  ctx.userSessionId = sessionId;
  if (user.role === 'admin') {
    ctx.authenticated = true;
    ctx.isAdmin = true;
  }
  const csrfToken = await hmacHex(env.SESSION_SECRET, `csrf:${ctx.sessionId || sessionId}`);
  ctx.csrfToken = csrfToken;
  ctx.cookies.push(
    formatCookie(USER_SESSION_COOKIE_NAME, token, USER_SESSION_MS / 1000, https),
  );
  return csrfToken;
}

accountRoutes.get('/api/account/me', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const [sandstormProfile, quotaStatus, planetRow] = ctx.user
    ? await Promise.all([
        fetchSandstormProfile(costEnv.DB, ctx.user.id, ctx.isAdmin || ctx.user.role === 'admin'),
        getQuotaPoolStatus(costEnv, ctx.user.id),
        costEnv.DB.prepare('SELECT slug FROM user_planets WHERE user_id = ? LIMIT 1')
          .bind(ctx.user.id)
          .first<{ slug: string }>(),
      ])
    : [null, null, null];

  const response: AccountMeResponse & {
    quotaSummary: QuotaPoolStatus['selfQuota'] | null;
    planetSlug: string | null;
  } = {
    authenticated: Boolean(ctx.user),
    isAdmin: ctx.isAdmin,
    hasLegacyPassword: ctx.configured,
    csrfToken: ctx.csrfToken,
    user: ctx.user,
    sandstormProfile,
    quotaSummary: quotaStatus?.selfQuota ?? null,
    planetSlug: planetRow?.slug ?? null,
  };
  return c.json(response);
});

accountRoutes.get('/api/account/register-challenge', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const challenge = await issueRegistrationChallenge(costEnv, ctx);
  return c.json(challenge);
});

accountRoutes.post('/api/account/register', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const body = await readBoundedJson(c.req.raw);

  const { username, usernameLower } = validateUsername(body.username);
  const displayName = sanitizeDisplayName(body.displayName, username);
  const avatarPreset = parseAvatarPreset(body.avatarPreset, 'orbit');
  const password = validatePassword(body.password);

  const { inviteCodeUsed, dailyCapClaimed } = await enforceRegistrationGuards(
    c.req.raw,
    costEnv,
    ctx,
    body,
    {
      preQuotaCheck: async () => {
        const existing = await costEnv.DB.prepare(
          'SELECT id FROM users WHERE username_lower = ?',
        )
          .bind(usernameLower)
          .first<{ id: string }>();
        if (existing) {
          throw new CloudSecurityError('该用户名已被占用，请更换后再试', 409);
        }
      },
    },
  );

  const now = Date.now();
  const nowIso = iso(now);
  const userId = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const passwordHash = await hashPasswordRecord(password, costEnv.SESSION_SECRET);
  const recovery = await generateRecoveryCodes(costEnv.SESSION_SECRET);
  const sessionId = crypto.randomUUID();
  const token = randomHex();
  const tokenHash = await digestHex(token);
  const device = JSON.stringify(parseDevice(c.req.raw));

  try {
    await costEnv.DB.batch([
      costEnv.DB.prepare(
        `INSERT INTO users
           (id, username, username_lower, display_name, avatar_preset, bio, role, status, ban_reason,
            password_hash, recovery_codes_json, registered_ip, registered_visitor_id, invite_code_used,
            last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', 'user', 'active', '', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        userId,
        username,
        usernameLower,
        displayName,
        avatarPreset,
        passwordHash,
        JSON.stringify(recovery.hashes),
        ctx.address,
        ctx.visitorId,
        inviteCodeUsed,
        now,
        now,
        now,
      ),
      costEnv.DB.prepare(
        `INSERT INTO sandstorm_profiles (user_id, updated_at) VALUES (?, ?)`,
      ).bind(userId, nowIso),
      costEnv.DB.prepare(
        `INSERT INTO user_preferences (user_id, prefs_json, updated_at) VALUES (?, '{}', ?)`,
      ).bind(userId, nowIso),
      costEnv.DB.prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
         VALUES (?, ?, ?, ?, 'register', ?, ?, ?, ?, ?)`,
      ).bind(
        sessionId,
        userId,
        tokenHash,
        ctx.visitorId,
        ctx.address,
        device,
        now,
        now,
        now + USER_SESSION_MS,
      ),
    ]);
  } catch (error) {
    await refundRegistrationInvite(costEnv.DB, inviteCodeUsed);
    if (dailyCapClaimed) {
      await refundRegistrationDailyCap(costEnv.DB, now);
    }
    if (String(error).toLowerCase().includes('unique')) {
      throw new CloudSecurityError('该用户名已被占用，请更换后再试', 409);
    }
    throw error;
  }

  const user: AccountSessionUser = {
    id: userId,
    username,
    displayName,
    avatarPreset,
    bio: '',
    role: 'user',
    status: 'active',
    lastLoginAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const https = isHttpsRequest(c.req.raw);
  ctx.user = user;
  ctx.userSessionId = sessionId;
  const csrfToken = await hmacHex(costEnv.SESSION_SECRET, `csrf:${ctx.sessionId || sessionId}`);
  ctx.csrfToken = csrfToken;
  ctx.cookies.push(
    formatCookie(USER_SESSION_COOKIE_NAME, token, USER_SESSION_MS / 1000, https),
  );
  noteSecurityEvent(ctx, 'auth', '注册新账号');

  const sandstormProfile = defaultSandstormProfile(userId, nowIso);
  const response: AccountRegisterResponse = {
    user,
    csrfToken,
    recoveryCodes: recovery.plain,
    sandstormProfile,
  };
  return c.json(response, 201);
});

accountRoutes.post('/api/account/login', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const body = await readBoundedJson(c.req.raw);

  const rawUser = typeof body.username === 'string' ? body.username.trim() : '';
  const usernameLower = rawUser.toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!usernameLower || !password || password.length > 256) {
    throw new CloudSecurityError('请输入用户名和密码', 400);
  }

  const ipUserLimitKey = `acct:login:ip_user:${ctx.address}:${usernameLower}`;
  const limits = await Promise.all([
    countRateLimit(costEnv, `acct:login:visitor:${ctx.visitorId}`, 15 * 60_000, 8),
    countRateLimit(costEnv, `acct:login:ip:${ctx.address}`, 15 * 60_000, 12),
    countRateLimit(costEnv, ipUserLimitKey, 15 * 60_000, 8),
  ]);
  if (limits.some(Boolean)) {
    noteSecurityEvent(ctx, 'blocked', '账号登录频率限制');
    throw new CloudSecurityError('登录尝试过于频繁，请 15 分钟后重试', 429);
  }

  const row = await costEnv.DB.prepare('SELECT * FROM users WHERE username_lower = ? LIMIT 1')
    .bind(usernameLower)
    .first<UserRow>();

  // Run constant-work dummy PBKDF2 even when user is absent to prevent username timing enumeration
  const verified = await verifyPasswordRecord(
    password,
    row ? row.password_hash : DUMMY_PASSWORD_RECORD,
    costEnv.SESSION_SECRET,
  );
  const valid = Boolean(row) && verified;
  if (!row || !valid) {
    noteSecurityEvent(ctx, 'auth', '账号登录失败');
    throw new CloudSecurityError('用户名或密码错误', 401);
  }

  if (row.status === 'banned') {
    noteSecurityEvent(ctx, 'blocked', '停用账号尝试登录');
    throw new CloudSecurityError(
      `该账号已被停用${row.ban_reason ? `：${row.ban_reason}` : ''}`,
      403,
    );
  }

  await costEnv.DB.batch([
    costEnv.DB.prepare('DELETE FROM security_limits WHERE key = ? OR key = ?').bind(
      `acct:login:visitor:${ctx.visitorId}`,
      ipUserLimitKey,
    ),
  ]);

  const user = mapUserRow(row);
  const csrfToken = await issueUserSession(c.req.raw, costEnv, ctx, user, 'password');
  const sandstormProfile = await fetchSandstormProfile(costEnv.DB, user.id, user.role === 'admin');
  noteSecurityEvent(ctx, 'auth', '账号密码登录');

  const response: AccountLoginResponse = {
    user: ctx.user!,
    csrfToken,
    sandstormProfile,
  };
  return c.json(response);
});

accountRoutes.post('/api/account/logout', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const https = isHttpsRequest(c.req.raw);

  if (ctx.userSessionId) {
    await costEnv.DB.prepare('DELETE FROM user_sessions WHERE id = ?')
      .bind(ctx.userSessionId)
      .run();
  }

  ctx.user = null;
  ctx.userSessionId = null;
  if (!ctx.sessionId) {
    ctx.authenticated = false;
    ctx.isAdmin = false;
    ctx.csrfToken = null;
  } else {
    ctx.csrfToken = await hmacHex(costEnv.SESSION_SECRET, `csrf:${ctx.sessionId}`);
  }
  ctx.cookies.push(formatCookie(USER_SESSION_COOKIE_NAME, '', 0, https));
  return c.json({ ok: true });
});

accountRoutes.post('/api/account/recover', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const body = await readBoundedJson(c.req.raw);

  const rawUser = typeof body.username === 'string' ? body.username.trim() : '';
  const usernameLower = rawUser.toLowerCase();
  const normalizedCode = normalizeRecoveryCode(body.recoveryCode);
  const newPassword = validatePassword(body.newPassword, '新密码');

  if (!usernameLower || !normalizedCode) {
    throw new CloudSecurityError('请输入有效的用户名和恢复码', 400);
  }

  const limits = await Promise.all([
    countRateLimit(costEnv, `acct:recover:visitor:${ctx.visitorId}`, 15 * 60_000, 5),
    countRateLimit(costEnv, `acct:recover:ip:${ctx.address}`, 15 * 60_000, 8),
    countRateLimit(costEnv, `acct:recover:ip_user:${ctx.address}:${usernameLower}`, 15 * 60_000, 5),
  ]);
  if (limits.some(Boolean)) {
    noteSecurityEvent(ctx, 'blocked', '恢复码尝试过于频繁');
    throw new CloudSecurityError('恢复尝试过于频繁，请 15 分钟后重试', 429);
  }

  const row = await costEnv.DB.prepare('SELECT * FROM users WHERE username_lower = ? LIMIT 1')
    .bind(usernameLower)
    .first<UserRow>();
  if (!row) {
    noteSecurityEvent(ctx, 'auth', '恢复码重置失败');
    throw new CloudSecurityError('用户名或恢复码无效', 401);
  }

  let storedHashes: string[] = [];
  try {
    const parsed = JSON.parse(row.recovery_codes_json) as unknown;
    if (Array.isArray(parsed)) {
      storedHashes = parsed.filter((v): v is string => typeof v === 'string');
    }
  } catch {
    storedHashes = [];
  }

  const candidateHash = await hmacHex(costEnv.SESSION_SECRET, `recovery:${normalizedCode}`);
  let matchIdx = -1;
  for (let i = 0; i < storedHashes.length; i += 1) {
    const ok = await timingSafeEqualText(candidateHash, storedHashes[i]!);
    if (ok && matchIdx === -1) {
      matchIdx = i;
    }
  }

  if (matchIdx === -1) {
    noteSecurityEvent(ctx, 'auth', '恢复码匹配失败');
    throw new CloudSecurityError('用户名或恢复码无效', 401);
  }

  // Only reveal ban status AFTER recovery code has been proven valid
  if (row.status === 'banned') {
    throw new CloudSecurityError(
      `该账号已被停用${row.ban_reason ? `：${row.ban_reason}` : ''}`,
      403,
    );
  }

  const nextHashes = storedHashes.filter((_, idx) => idx !== matchIdx);
  const nextPasswordHash = await hashPasswordRecord(newPassword, costEnv.SESSION_SECRET);
  const now = Date.now();

  const updateRes = await costEnv.DB.prepare(
    `UPDATE users
     SET password_hash = ?, recovery_codes_json = ?, updated_at = ?
     WHERE id = ? AND recovery_codes_json = ?`,
  )
    .bind(
      nextPasswordHash,
      JSON.stringify(nextHashes),
      now,
      row.id,
      row.recovery_codes_json,
    )
    .run();

  if (!updateRes.meta.changes) {
    throw new CloudSecurityError('账号状态已变更，请重试', 409);
  }

  const revokeStmts: D1PreparedStatement[] = [
    costEnv.DB.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(row.id),
    costEnv.DB.prepare('DELETE FROM user_passkeys WHERE user_id = ?').bind(row.id),
  ];
  if (row.role === 'admin') {
    revokeStmts.push(costEnv.DB.prepare('DELETE FROM security_sessions'));
  }
  await costEnv.DB.batch(revokeStmts);
  const user = mapUserRow(row);
  const csrfToken = await issueUserSession(c.req.raw, costEnv, ctx, user, 'recovery');
  noteSecurityEvent(ctx, 'auth', '恢复码重置密码成功');
  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'account',
    message: `恢复码重置密码并撤销旧会话/通行密钥：${user.username}`,
    path: '/api/account/recover',
    method: 'POST',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { userId: user.id, remainingRecoveryCodes: nextHashes.length },
  });

  const response: AccountRecoverResponse = {
    user: ctx.user!,
    csrfToken,
    remainingRecoveryCodes: nextHashes.length,
  };
  return c.json(response);
});

accountRoutes.patch('/api/account/profile', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const body = await readBoundedJson(c.req.raw);

  const nextDisplayName =
    body.displayName !== undefined
      ? sanitizeDisplayName(body.displayName)
      : user.displayName;
  const nextAvatar =
    body.avatarPreset !== undefined
      ? parseAvatarPreset(body.avatarPreset, user.avatarPreset)
      : user.avatarPreset;
  const nextBio = body.bio !== undefined ? sanitizeBio(body.bio) : user.bio;
  const now = Date.now();

  await costEnv.DB.prepare(
    'UPDATE users SET display_name = ?, avatar_preset = ?, bio = ?, updated_at = ? WHERE id = ?',
  )
    .bind(nextDisplayName, nextAvatar, nextBio, now, user.id)
    .run();

  const updated: AccountSessionUser = {
    ...user,
    displayName: nextDisplayName,
    avatarPreset: nextAvatar,
    bio: nextBio,
    updatedAt: iso(now),
  };
  ctx.user = updated;
  return c.json({ user: updated });
});

accountRoutes.post('/api/account/password', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const body = await readBoundedJson(c.req.raw);

  const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
  if (!oldPassword || oldPassword.length > 256) {
    throw new CloudSecurityError('请输入当前密码', 400);
  }
  const newPassword = validatePassword(body.newPassword, '新密码');

  const limits = await Promise.all([
    countRateLimit(costEnv, `acct:pw:visitor:${ctx.visitorId}`, 15 * 60_000, 5),
    countRateLimit(costEnv, `acct:pw:ip:${ctx.address}`, 15 * 60_000, 8),
  ]);
  if (limits.some(Boolean)) {
    noteSecurityEvent(ctx, 'blocked', '修改密码尝试过于频繁');
    throw new CloudSecurityError('修改密码尝试过于频繁，请 15 分钟后重试', 429);
  }

  const row = await costEnv.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id)
    .first<{ password_hash: string }>();
  if (!row || !(await verifyPasswordRecord(oldPassword, row.password_hash, costEnv.SESSION_SECRET))) {
    noteSecurityEvent(ctx, 'auth', '修改密码当前口令校验失败');
    throw new CloudSecurityError('当前密码错误', 401);
  }

  const nextHash = await hashPasswordRecord(newPassword, costEnv.SESSION_SECRET);
  const now = Date.now();
  await costEnv.DB.batch([
    costEnv.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').bind(
      nextHash,
      now,
      user.id,
    ),
    costEnv.DB.prepare('DELETE FROM user_sessions WHERE user_id = ? AND id != ?').bind(
      user.id,
      ctx.userSessionId || '',
    ),
  ]);
  noteSecurityEvent(ctx, 'auth', '修改账号密码');
  return c.json({ ok: true });
});

accountRoutes.post('/api/account/recovery-codes/regenerate', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const body = await readBoundedJson(c.req.raw).catch((error) => {
    if (error instanceof CloudSecurityError && error.status === 413) {
      throw error;
    }
    return {} as Record<string, unknown>;
  });

  const password = typeof body.password === 'string' ? body.password : '';
  if (!password || password.length > 256) {
    throw new CloudSecurityError('请输入当前密码以确认重新生成恢复码', 400);
  }

  const limits = await Promise.all([
    countRateLimit(costEnv, `acct:regen:visitor:${ctx.visitorId}`, 15 * 60_000, 5),
    countRateLimit(costEnv, `acct:regen:ip:${ctx.address}`, 15 * 60_000, 8),
  ]);
  if (limits.some(Boolean)) {
    noteSecurityEvent(ctx, 'blocked', '恢复码重置尝试过于频繁');
    throw new CloudSecurityError('恢复码重置尝试过于频繁，请 15 分钟后重试', 429);
  }

  const row = await costEnv.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id)
    .first<{ password_hash: string }>();
  if (!row || !(await verifyPasswordRecord(password, row.password_hash, costEnv.SESSION_SECRET))) {
    noteSecurityEvent(ctx, 'auth', '恢复码重置密码校验失败');
    throw new CloudSecurityError('密码校验失败', 401);
  }

  const recovery = await generateRecoveryCodes(costEnv.SESSION_SECRET);
  const now = Date.now();
  await costEnv.DB.prepare('UPDATE users SET recovery_codes_json = ?, updated_at = ? WHERE id = ?')
    .bind(JSON.stringify(recovery.hashes), now, user.id)
    .run();

  noteSecurityEvent(ctx, 'auth', '重新生成账号恢复码');
  return c.json({ recoveryCodes: recovery.plain });
});

accountRoutes.get('/api/account/sessions', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const now = Date.now();

  const rows = await costEnv.DB.prepare(
    `SELECT id, user_id, auth_method, address, device, created_at, last_seen, expires_at
     FROM user_sessions
     WHERE user_id = ? AND expires_at > ?
     ORDER BY last_seen DESC, created_at DESC`,
  )
    .bind(user.id, now)
    .all<UserSessionRow>();

  const sessions: UserSessionSummary[] = rows.results.map((r) => {
    let device: DeviceInfo = {
      browser: '未知',
      os: '未知',
      type: 'unknown',
      userAgent: '',
      language: '',
    };
    try {
      device = JSON.parse(r.device) as DeviceInfo;
    } catch {
      /* fallback */
    }
    return {
      id: r.id,
      authMethod: r.auth_method,
      address: r.address,
      device,
      createdAt: iso(Number(r.created_at)),
      lastSeen: iso(Number(r.last_seen)),
      expiresAt: iso(Number(r.expires_at)),
      current: r.id === ctx.userSessionId,
    };
  });

  const response: UserSessionsResponse = { sessions };
  return c.json(response);
});

async function revokeAccountSession(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  user: AccountSessionUser,
  sessionId?: string,
  scope?: string | null,
) {
  if (scope === 'others') {
    const res = await env.DB.prepare('DELETE FROM user_sessions WHERE user_id = ? AND id != ?')
      .bind(user.id, ctx.userSessionId || '')
      .run();
    return { ok: true, revoked: Number(res.meta.changes ?? 0) };
  }

  if (!sessionId || !/^[a-f0-9-]{36}$/i.test(sessionId)) {
    throw new CloudSecurityError('无效的会话标识', 400);
  }
  const res = await env.DB.prepare('DELETE FROM user_sessions WHERE id = ? AND user_id = ?')
    .bind(sessionId, user.id)
    .run();
  if (!res.meta.changes) {
    throw new CloudSecurityError('会话不存在或无权操作', 404);
  }

  if (sessionId === ctx.userSessionId) {
    ctx.user = null;
    ctx.userSessionId = null;
    if (!ctx.sessionId) {
      ctx.authenticated = false;
      ctx.isAdmin = false;
      ctx.csrfToken = null;
    } else {
      ctx.csrfToken = await hmacHex(env.SESSION_SECRET, `csrf:${ctx.sessionId}`);
    }
    ctx.cookies.push(
      formatCookie(USER_SESSION_COOKIE_NAME, '', 0, isHttpsRequest(request)),
    );
  }

  return { ok: true, revoked: 1 };
}

accountRoutes.delete('/api/account/sessions', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const queryScope = c.req.query('scope');
  const body =
    queryScope === 'others'
      ? ({ scope: 'others' } as Record<string, unknown>)
      : await readBoundedJson(c.req.raw).catch(() => ({}) as Record<string, unknown>);

  const scope = queryScope || (typeof body.scope === 'string' ? body.scope : null);
  const sessionId = typeof body.id === 'string' ? body.id : undefined;
  return c.json(await revokeAccountSession(c.req.raw, costEnv, ctx, user, sessionId, scope));
});

accountRoutes.delete('/api/account/sessions/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const sessionId = c.req.param('id');
  return c.json(await revokeAccountSession(c.req.raw, costEnv, ctx, user, sessionId, null));
});

accountRoutes.get('/api/account/passkeys', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const rows = await costEnv.DB.prepare(
    'SELECT * FROM user_passkeys WHERE user_id = ? ORDER BY registered_at DESC',
  )
    .bind(user.id)
    .all<PasskeyRow>();

  const response: UserPasskeysResponse = {
    passkeys: rows.results.map(mapPasskeyRow),
  };
  return c.json(response);
});

accountRoutes.patch('/api/account/passkeys/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const passkeyId = c.req.param('id');
  if (!passkeyId || passkeyId.length > 512) {
    throw new CloudSecurityError('无效的通行密钥标识', 400);
  }
  const body = await readBoundedJson(c.req.raw);
  const name = sanitizePasskeyName(body.name, '');
  if (!name) {
    throw new CloudSecurityError('通行密钥名称需为 1～32 个字符', 400);
  }

  const res = await costEnv.DB.prepare(
    'UPDATE user_passkeys SET name = ? WHERE id = ? AND user_id = ?',
  )
    .bind(name, passkeyId, user.id)
    .run();
  if (!res.meta.changes) {
    throw new CloudSecurityError('未找到该通行密钥', 404);
  }

  const row = await costEnv.DB.prepare('SELECT * FROM user_passkeys WHERE id = ? AND user_id = ?')
    .bind(passkeyId, user.id)
    .first<PasskeyRow>();
  return c.json({ passkey: row ? mapPasskeyRow(row) : { id: passkeyId, name } });
});

accountRoutes.delete('/api/account/passkeys/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const passkeyId = c.req.param('id');
  if (!passkeyId || passkeyId.length > 512) {
    throw new CloudSecurityError('无效的通行密钥标识', 400);
  }

  const res = await costEnv.DB.prepare('DELETE FROM user_passkeys WHERE id = ? AND user_id = ?')
    .bind(passkeyId, user.id)
    .run();
  if (!res.meta.changes) {
    throw new CloudSecurityError('未找到该通行密钥', 404);
  }
  noteSecurityEvent(ctx, 'auth', '移除通行密钥');
  return c.json({ ok: true, id: passkeyId });
});

accountRoutes.post('/api/account/passkeys/register/options', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const body = await readBoundedJson(c.req.raw).catch(() => ({}) as Record<string, unknown>);

  const result = await createPasskeyRegistrationOptions(c.req.raw, costEnv, ctx, user, {
    promotion: body.promotion === true,
    name: body.name,
    requireUserVerification: body.requireUserVerification === true,
  });
  return c.json(result);
});

accountRoutes.post('/api/account/passkeys/register/verify', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const body = await readBoundedJson(c.req.raw, 65536);

  const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
  const response = body.response as RegistrationResponseJSON | undefined;
  if (!challengeId || !response || typeof response !== 'object') {
    throw new CloudSecurityError('通行密钥注册响应缺少必要参数', 400);
  }

  const passkey = await verifyPasskeyRegistration(
    costEnv,
    ctx,
    user,
    challengeId,
    response,
    body.name,
  );
  noteSecurityEvent(ctx, 'auth', '绑定通行密钥');
  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'passkey',
    message: `绑定通行密钥：${passkey.name}`,
    path: '/api/account/passkeys/register/verify',
    method: 'POST',
    status: 201,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { userId: user.id, backedUp: passkey.backedUp, deviceType: passkey.deviceType },
  });
  return c.json({ passkey }, 201);
});

accountRoutes.post('/api/account/passkeys/login/options', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limits = await Promise.all([
    countRateLimit(costEnv, `acct:pk:opt:visitor:${ctx.visitorId}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `acct:pk:opt:ip:${ctx.address}`, 15 * 60_000, 45),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('通行密钥验证发起过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw).catch(() => ({}) as Record<string, unknown>);
  const result = await createPasskeyAuthenticationOptions(c.req.raw, costEnv, ctx, {
    requireUserVerification: body.requireUserVerification === true,
  });
  return c.json(result);
});

accountRoutes.post('/api/account/passkeys/login/verify', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limits = await Promise.all([
    countRateLimit(costEnv, `acct:pk:ver:visitor:${ctx.visitorId}`, 15 * 60_000, 15),
    countRateLimit(costEnv, `acct:pk:ver:ip:${ctx.address}`, 15 * 60_000, 25),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('通行密钥登录过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 65536);
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
  const response = body.response as AuthenticationResponseJSON | undefined;
  if (!challengeId || !response || typeof response !== 'object') {
    throw new CloudSecurityError('通行密钥验证响应无效', 400);
  }

  let joined;
  try {
    joined = await verifyPasskeyAuthentication(costEnv, challengeId, response);
  } catch (err) {
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'passkey',
      message: `通行密钥登录校验失败：${err instanceof Error ? err.message : '验证失败'}`,
      path: '/api/account/passkeys/login/verify',
      method: 'POST',
      status: err instanceof CloudSecurityError ? err.status : 401,
      address: ctx.address,
      visitorId: ctx.visitorId,
    });
    throw err;
  }
  const user: AccountSessionUser = {
    id: joined.u_id,
    username: joined.u_username,
    displayName: joined.u_display_name,
    avatarPreset: isAvatarPreset(joined.u_avatar_preset) ? joined.u_avatar_preset : 'orbit',
    bio: joined.u_bio || '',
    role: joined.u_role === 'admin' ? 'admin' : 'user',
    status: 'active',
    lastLoginAt: joined.u_last_login_at ? iso(Number(joined.u_last_login_at)) : null,
    createdAt: iso(Number(joined.u_created_at)),
    updatedAt: iso(Number(joined.u_updated_at)),
  };

  const csrfToken = await issueUserSession(c.req.raw, costEnv, ctx, user, 'passkey');
  const sandstormProfile = await fetchSandstormProfile(costEnv.DB, user.id, user.role === 'admin');
  noteSecurityEvent(ctx, 'auth', '通行密钥登录');

  const res: AccountLoginResponse = {
    user: ctx.user!,
    csrfToken,
    sandstormProfile,
  };
  return c.json(res);
});

accountRoutes.post('/api/account/bootstrap-admin', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const https = isHttpsRequest(c.req.raw);

  if (!ctx.isAdmin) {
    const limits = await Promise.all([
      countRateLimit(costEnv, `acct:bootstrap:visitor:${ctx.visitorId}`, 15 * 60_000, 5),
      countRateLimit(costEnv, `acct:bootstrap:ip:${ctx.address}`, 15 * 60_000, 8),
    ]);
    if (limits.some(Boolean)) {
      noteSecurityEvent(ctx, 'blocked', '管理员初始化尝试过于频繁');
      throw new CloudSecurityError('初始化尝试过于频繁，请 15 分钟后重试', 429);
    }
  }

  const suppliedSetupToken =
    cookieValue(c.req.raw, 'travel_setup') ||
    c.req.raw.headers.get('x-travel-setup-token') ||
    '';
  const hasValidSetupToken =
    Boolean(costEnv.SETUP_TOKEN && costEnv.SETUP_TOKEN.length >= 32) &&
    (await timingSafeEqualText(suppliedSetupToken, costEnv.SETUP_TOKEN!));

  if (!ctx.isAdmin && !hasValidSetupToken) {
    throw new CloudSecurityError('缺少管理员权限或有效初始化凭证', 403);
  }

  if (!ctx.isAdmin) {
    const existingAdmin = await costEnv.DB.prepare(
      "SELECT 1 AS found FROM users WHERE role = 'admin' LIMIT 1",
    ).first<{ found: number }>();
    if (ctx.configured || existingAdmin) {
      noteSecurityEvent(ctx, 'blocked', '重复尝试管理员初始化');
      throw new CloudSecurityError('系统已完成管理员初始化', 409);
    }
  }

  const body = await readBoundedJson(c.req.raw).catch(() => ({}) as Record<string, unknown>);
  const hasUsernameArg = typeof body.username === 'string' && body.username.trim().length > 0;

  if (ctx.user && !hasUsernameArg) {
    const now = Date.now();
    await costEnv.DB.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?")
      .bind(now, ctx.user.id)
      .run();
    const promoted: AccountSessionUser = {
      ...ctx.user,
      role: 'admin',
      updatedAt: iso(now),
    };
    ctx.user = promoted;
    ctx.isAdmin = true;
    ctx.authenticated = true;
    if (hasValidSetupToken) {
      ctx.cookies.push(formatCookie('travel_setup', '', 0, https));
    }
    noteSecurityEvent(ctx, 'policy', '绑定管理员账号权限');
    return c.json({
      user: promoted,
      csrfToken: ctx.csrfToken,
      promoted: true,
    });
  }

  const { username, usernameLower } = validateUsername(body.username);
  const existing = await costEnv.DB.prepare('SELECT * FROM users WHERE username_lower = ? LIMIT 1')
    .bind(usernameLower)
    .first<UserRow>();

  if (existing) {
    if (existing.status === 'banned') {
      throw new CloudSecurityError('目标账号已被停用，无法设为管理员', 403);
    }
    if (!ctx.isAdmin) {
      const password = typeof body.password === 'string' ? body.password : '';
      if (
        !password ||
        !(await verifyPasswordRecord(password, existing.password_hash, costEnv.SESSION_SECRET))
      ) {
        throw new CloudSecurityError('目标账号密码校验失败', 401);
      }
    }
    const now = Date.now();
    await costEnv.DB.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?")
      .bind(now, existing.id)
      .run();
    const promotedUser: AccountSessionUser = {
      ...mapUserRow(existing),
      role: 'admin',
      updatedAt: iso(now),
    };
    const csrfToken = await issueUserSession(
      c.req.raw,
      costEnv,
      ctx,
      promotedUser,
      'bootstrap',
    );
    if (hasValidSetupToken) {
      ctx.cookies.push(formatCookie('travel_setup', '', 0, https));
    }
    noteSecurityEvent(ctx, 'policy', '提升账号为管理员');
    return c.json({
      user: ctx.user!,
      csrfToken,
      promoted: true,
    });
  }

  const displayName = sanitizeDisplayName(body.displayName, username);
  const avatarPreset = parseAvatarPreset(body.avatarPreset, 'orbit');
  const password = validatePassword(body.password, '管理员密码');
  const now = Date.now();
  const nowIso = iso(now);
  const userId = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const passwordHash = await hashPasswordRecord(password, costEnv.SESSION_SECRET);
  const recovery = await generateRecoveryCodes(costEnv.SESSION_SECRET);

  await costEnv.DB.batch([
    costEnv.DB.prepare(
      `INSERT INTO users
         (id, username, username_lower, display_name, avatar_preset, bio, role, status, ban_reason,
          password_hash, recovery_codes_json, registered_ip, registered_visitor_id, invite_code_used,
          last_login_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', 'admin', 'active', '', ?, ?, ?, ?, '', ?, ?, ?)`,
    ).bind(
      userId,
      username,
      usernameLower,
      displayName,
      avatarPreset,
      passwordHash,
      JSON.stringify(recovery.hashes),
      ctx.address,
      ctx.visitorId,
      now,
      now,
      now,
    ),
    costEnv.DB.prepare('INSERT INTO sandstorm_profiles (user_id, updated_at) VALUES (?, ?)').bind(
      userId,
      nowIso,
    ),
    costEnv.DB.prepare(
      "INSERT INTO user_preferences (user_id, prefs_json, updated_at) VALUES (?, '{}', ?)",
    ).bind(userId, nowIso),
  ]);

  const adminUser: AccountSessionUser = {
    id: userId,
    username,
    displayName,
    avatarPreset,
    bio: '',
    role: 'admin',
    status: 'active',
    lastLoginAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const csrfToken = await issueUserSession(c.req.raw, costEnv, ctx, adminUser, 'bootstrap');
  if (hasValidSetupToken) {
    ctx.cookies.push(formatCookie('travel_setup', '', 0, https));
  }
  noteSecurityEvent(ctx, 'policy', '创建管理员账号');

  return c.json(
    {
      user: ctx.user!,
      csrfToken,
      recoveryCodes: recovery.plain,
      promoted: false,
    },
    201,
  );
});
