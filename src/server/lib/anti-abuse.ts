import {
  CloudSecurityError,
  countRateLimit,
  noteSecurityEvent,
  randomHex,
} from '../middleware/security';
import { TRUSTED_MIRROR_HOSTS } from './download-accel';
import type {
  AccountRegisterChallengeResponse,
  RegistrationMode,
  RegistrationPolicy,
} from '../../shared/types';
import type { AppBindings, CloudContext } from '../types';

export const DEFAULT_REGISTRATION_POLICY: RegistrationPolicy = {
  mode: 'open',
  dailyCap: 50,
  powBits: 17,
  maxPerIp24h: 3,
  maxPerSubnet24h: 12,
  maxPerVisitor24h: 2,
  minFormMs: 1500,
};

const REGISTRATION_POLICY_KEY = 'registration_policy';
const CHALLENGE_TTL_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const encoder = new TextEncoder();

type PowChallengeMeta = {
  nonce: string;
  difficulty: number;
  issuedAt: number;
};

type InviteRow = {
  code: string;
  max_uses: number;
  uses: number;
  expires_at: number | null;
  revoked_at: number | null;
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeMode(value: unknown, fallback: RegistrationMode): RegistrationMode {
  return value === 'open' || value === 'invite_only' || value === 'closed' ? value : fallback;
}

export function normalizeRegistrationPolicy(raw: unknown): RegistrationPolicy {
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    mode: normalizeMode(obj.mode, DEFAULT_REGISTRATION_POLICY.mode),
    dailyCap: clampInt(obj.dailyCap, DEFAULT_REGISTRATION_POLICY.dailyCap, 0, 10_000),
    powBits: clampInt(obj.powBits, DEFAULT_REGISTRATION_POLICY.powBits, 10, 22),
    maxPerIp24h: clampInt(obj.maxPerIp24h, DEFAULT_REGISTRATION_POLICY.maxPerIp24h, 1, 100),
    maxPerSubnet24h: clampInt(
      obj.maxPerSubnet24h,
      DEFAULT_REGISTRATION_POLICY.maxPerSubnet24h,
      1,
      200,
    ),
    maxPerVisitor24h: clampInt(
      obj.maxPerVisitor24h,
      DEFAULT_REGISTRATION_POLICY.maxPerVisitor24h,
      1,
      100,
    ),
    minFormMs: clampInt(obj.minFormMs, DEFAULT_REGISTRATION_POLICY.minFormMs, 0, 30_000),
  };
}

export async function getRegistrationPolicy(db: D1Database): Promise<RegistrationPolicy> {
  const row = await db
    .prepare('SELECT value FROM security_settings WHERE key = ?')
    .bind(REGISTRATION_POLICY_KEY)
    .first<{ value: string }>();
  if (!row?.value) return { ...DEFAULT_REGISTRATION_POLICY };
  try {
    return normalizeRegistrationPolicy(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_REGISTRATION_POLICY };
  }
}

export async function saveRegistrationPolicy(
  db: D1Database,
  input: Record<string, unknown>,
): Promise<RegistrationPolicy> {
  const current = await getRegistrationPolicy(db);
  const next = { ...current };

  if (input.mode !== undefined) {
    if (input.mode !== 'open' && input.mode !== 'invite_only' && input.mode !== 'closed') {
      throw new CloudSecurityError('注册模式必须为 open、invite_only 或 closed', 400);
    }
    next.mode = input.mode;
  }

  const intRules: ReadonlyArray<{
    key: keyof Omit<RegistrationPolicy, 'mode'>;
    label: string;
    min: number;
    max: number;
  }> = [
    { key: 'dailyCap', label: '每日注册上限', min: 0, max: 10_000 },
    { key: 'powBits', label: '工作量证明难度', min: 10, max: 22 },
    { key: 'maxPerIp24h', label: '单 IP 24 小时上限', min: 1, max: 100 },
    { key: 'maxPerSubnet24h', label: '同网段 24 小时上限', min: 1, max: 200 },
    { key: 'maxPerVisitor24h', label: '同访客 24 小时上限', min: 1, max: 100 },
    { key: 'minFormMs', label: '最短填表耗时（毫秒）', min: 0, max: 30_000 },
  ];

  for (const rule of intRules) {
    const val = input[rule.key];
    if (val === undefined) continue;
    if (typeof val !== 'number' || !Number.isInteger(val) || val < rule.min || val > rule.max) {
      throw new CloudSecurityError(`${rule.label}需为 ${rule.min}～${rule.max} 的整数`, 400);
    }
    next[rule.key] = val;
  }

  await db
    .prepare(
      `INSERT INTO security_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(REGISTRATION_POLICY_KEY, JSON.stringify(next))
    .run();

  return next;
}

export function extractSubnetKey(ip: string): string {
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    const parts = ip.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (ip.includes(':')) {
    const [left, right] = ip.split('::');
    const head = left ? left.split(':').filter(Boolean) : [];
    const tail = right ? right.split(':').filter(Boolean) : [];
    const groups =
      right === undefined
        ? head
        : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
    if (groups.length >= 3) {
      const normalized = groups.slice(0, 3).map((g) => g.padStart(4, '0').toLowerCase());
      return `${normalized.join(':')}::/48`;
    }
  }
  return ip;
}

function utcDayStartMs(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

async function getRegistrationCounts(
  db: D1Database,
  now: number,
): Promise<{ todayCount: number; hourCount: number }> {
  const dayStart = utcDayStartMs(now);
  const hourStart = now - HOUR_MS;
  const earliest = Math.min(dayStart, hourStart);
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_count,
         COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS hour_count
       FROM users
       WHERE created_at >= ?`,
    )
    .bind(dayStart, hourStart, earliest)
    .first<{ today_count: number; hour_count: number }>();

  return {
    todayCount: Number(row?.today_count ?? 0),
    hourCount: Number(row?.hour_count ?? 0),
  };
}

export async function verifyPowSolution(
  nonce: string,
  solution: string,
  difficulty: number,
): Promise<boolean> {
  if (
    typeof nonce !== 'string' ||
    typeof solution !== 'string' ||
    !nonce ||
    !solution ||
    solution.length > 64
  ) {
    return false;
  }
  const bits = Math.max(1, Math.min(32, Math.floor(difficulty)));
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(`${nonce}:${solution}`)),
  );
  let leadingZeros = 0;
  for (const byte of digest) {
    if (byte === 0) {
      leadingZeros += 8;
    } else {
      leadingZeros += Math.clz32(byte) - 24;
      break;
    }
  }
  return leadingZeros >= bits;
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

export async function verifyTurnstileToken(
  env: AppBindings,
  token: string,
  remoteIp: string,
  reqHostname: string,
): Promise<void> {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim() || '';
  const secret = env.TURNSTILE_SECRET?.trim() || '';
  if (!siteKey && !secret) return;
  if (!siteKey || !secret) {
    throw new CloudSecurityError('人机验证配置不完整，请联系管理员', 503);
  }

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || cleanToken.length > 4096) {
    throw new CloudSecurityError('请先完成人机验证后再注册', 400);
  }

  let verifyRes: Response;
  try {
    verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret,
        response: cleanToken,
        remoteip: remoteIp,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new CloudSecurityError('人机验证服务暂时不可用，请稍后重试', 503);
  }

  if (!verifyRes.ok) {
    throw new CloudSecurityError('人机验证服务暂时不可用，请稍后重试', 503);
  }

  let payload: { success?: boolean; action?: string; hostname?: string } | null = null;
  try {
    payload = (await verifyRes.json()) as {
      success?: boolean;
      action?: string;
      hostname?: string;
    };
  } catch {
    payload = null;
  }

  if (!payload || payload.success !== true) {
    throw new CloudSecurityError('人机验证未通过，请刷新重试', 403);
  }
  if (payload.action !== 'signup') {
    throw new CloudSecurityError('人机验证场景不匹配，请重试', 403);
  }

  const responseHost = String(payload.hostname || '').trim().toLowerCase();
  const reqHostLower = reqHostname.trim().toLowerCase();
  if (!isLoopbackHostname(reqHostLower) && isLoopbackHostname(responseHost)) {
    throw new CloudSecurityError('人机验证来源域名无效', 403);
  }

  const configuredHosts = (env.TURNSTILE_HOSTNAMES || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const baseHosts = configuredHosts.length > 0 ? configuredHosts : [reqHostLower];
  const allowedHosts = [...new Set([...baseHosts, ...TRUSTED_MIRROR_HOSTS])];
  if (!responseHost || !allowedHosts.includes(responseHost)) {
    throw new CloudSecurityError('人机验证来源域名不匹配', 403);
  }
}

export async function issueRegistrationChallenge(
  env: AppBindings,
  ctx: CloudContext,
): Promise<AccountRegisterChallengeResponse> {
  const limits = await Promise.all([
    countRateLimit(env, `reg:chal:visitor:${ctx.visitorId}`, 15 * 60_000, 40),
    countRateLimit(env, `reg:chal:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('获取注册验证过于频繁，请稍后再试', 429);
  }

  const now = Date.now();
  const policy = await getRegistrationPolicy(env.DB);
  if (policy.mode === 'closed') {
    throw new CloudSecurityError('当前已暂停新账号注册', 403);
  }

  const { todayCount, hourCount } = await getRegistrationCounts(env.DB, now);
  const dailyRemaining = Math.max(0, policy.dailyCap - todayCount);
  const spikeThreshold = Math.max(5, Math.floor(policy.dailyCap / 4));
  const baseDifficulty = Math.min(20, Math.max(10, policy.powBits));
  const difficulty =
    hourCount >= spikeThreshold ? Math.min(20, baseDifficulty + 2) : baseDifficulty;

  const challengeId = crypto.randomUUID();
  const nonce = randomHex().slice(0, 32);
  const meta: PowChallengeMeta = {
    nonce,
    difficulty,
    issuedAt: now,
  };

  await env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, challenge, user_id, visitor_id, address, meta_json, expires_at, consumed_at)
     VALUES (?, 'register_pow', ?, '', ?, ?, ?, ?, NULL)`,
  )
    .bind(
      challengeId,
      nonce,
      ctx.visitorId,
      ctx.address,
      JSON.stringify(meta),
      now + CHALLENGE_TTL_MS,
    )
    .run();

  const siteKey = env.TURNSTILE_SITE_KEY?.trim() || '';
  const secret = env.TURNSTILE_SECRET?.trim() || '';

  return {
    mode: policy.mode,
    dailyRemaining,
    challengeId,
    nonce,
    difficulty,
    turnstileSiteKey: siteKey && secret ? siteKey : null,
  };
}

function normalizeInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

async function assertInviteAvailable(db: D1Database, code: string, now: number): Promise<void> {
  if (!/^[A-Z0-9_-]{4,32}$/.test(code)) {
    throw new CloudSecurityError('邀请码格式无效', 400);
  }
  const invite = await db
    .prepare(
      'SELECT code, max_uses, uses, expires_at, revoked_at FROM registration_invites WHERE code = ?',
    )
    .bind(code)
    .first<InviteRow>();
  if (
    !invite ||
    invite.revoked_at !== null ||
    Number(invite.uses) >= Number(invite.max_uses) ||
    (invite.expires_at !== null && Number(invite.expires_at) <= now)
  ) {
    throw new CloudSecurityError('邀请码无效、已过期或次数已用尽', 403);
  }
}

export async function refundRegistrationInvite(db: D1Database, code: string): Promise<void> {
  if (!code) return;
  await db
    .prepare('UPDATE registration_invites SET uses = MAX(0, uses - 1) WHERE code = ?')
    .bind(code)
    .run();
}

export async function refundRegistrationDailyCap(db: D1Database, now = Date.now()): Promise<void> {
  const dayStart = utcDayStartMs(now);
  const dayKey = new Date(dayStart).toISOString().slice(0, 10);
  await db
    .prepare('UPDATE security_limits SET count = MAX(0, count - 1) WHERE key = ? AND start = ?')
    .bind(`reg:daily:${dayKey}`, dayStart)
    .run();
}

export async function enforceRegistrationGuards(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  body: Record<string, unknown>,
  opts?: { preQuotaCheck?: () => Promise<void> },
): Promise<{ inviteCodeUsed: string; dailyCapClaimed: boolean }> {
  const now = Date.now();

  // 1. Honeypot
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    noteSecurityEvent(ctx, 'blocked', '注册蜜罐拦截');
    throw new CloudSecurityError('注册请求校验失败', 400);
  }

  // 2. Policy & invite pre-validation (do not burn invite yet)
  const policy = await getRegistrationPolicy(env.DB);
  if (policy.mode === 'closed') {
    throw new CloudSecurityError('当前已暂停新账号注册', 403);
  }

  const inviteCode = normalizeInviteCode(body.inviteCode);
  const { todayCount } = await getRegistrationCounts(env.DB, now);
  const dailyReached = todayCount >= policy.dailyCap;

  if (policy.mode === 'invite_only' && !inviteCode) {
    throw new CloudSecurityError('当前仅限受邀注册，请填写有效邀请码', 403);
  }
  if (policy.mode === 'open' && dailyReached && !inviteCode) {
    throw new CloudSecurityError('今日公开注册名额已满，请明日再试或凭邀请码注册', 429);
  }
  if (inviteCode) {
    await assertInviteAvailable(env.DB, inviteCode, now);
  }

  // 3. Consume single-use PoW challenge atomically and verify timing + PoW solution
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
  const powSolution = typeof body.powSolution === 'string' ? body.powSolution.trim() : '';
  if (!/^[a-f0-9-]{36}$/i.test(challengeId) || !powSolution) {
    throw new CloudSecurityError('缺少注册安全验证参数，请重试', 400);
  }

  const consumed = await env.DB.prepare(
    `UPDATE auth_challenges
     SET consumed_at = ?
     WHERE id = ? AND kind = 'register_pow' AND consumed_at IS NULL AND expires_at > ? AND visitor_id = ?
     RETURNING meta_json`,
  )
    .bind(now, challengeId, now, ctx.visitorId)
    .first<{ meta_json: string }>();

  if (!consumed?.meta_json) {
    throw new CloudSecurityError('注册验证已过期或失效，请重新获取验证', 400);
  }

  let meta: PowChallengeMeta | null = null;
  try {
    meta = JSON.parse(consumed.meta_json) as PowChallengeMeta;
  } catch {
    meta = null;
  }
  if (
    !meta ||
    typeof meta.nonce !== 'string' ||
    typeof meta.difficulty !== 'number' ||
    typeof meta.issuedAt !== 'number'
  ) {
    throw new CloudSecurityError('注册验证数据异常，请重试', 400);
  }

  if (now - meta.issuedAt < policy.minFormMs) {
    noteSecurityEvent(ctx, 'blocked', '注册提交过快');
    throw new CloudSecurityError('提交速度过快，请稍候再试', 400);
  }

  const powValid = await verifyPowSolution(meta.nonce, powSolution, meta.difficulty);
  if (!powValid) {
    noteSecurityEvent(ctx, 'blocked', '工作量证明校验失败');
    throw new CloudSecurityError('安全计算校验未通过，请重试', 400);
  }

  // 4. Optional Turnstile verification
  const turnstileToken = typeof body.turnstileToken === 'string' ? body.turnstileToken.trim() : '';
  const reqHostname = new URL(request.url).hostname;
  await verifyTurnstileToken(env, turnstileToken, ctx.address, reqHostname);

  // 4.5 Caller pre-quota check (e.g. username uniqueness) BEFORE burning 24h rate limits & dailyCap
  if (opts?.preQuotaCheck) {
    await opts.preQuotaCheck();
  }

  // 5. Multi-tier rate limiting
  const subnet = extractSubnetKey(ctx.address);
  const ip1hLimit = Math.min(policy.maxPerIp24h, Math.max(3, Math.ceil(policy.maxPerIp24h / 2)));
  const limits = await Promise.all([
    countRateLimit(env, `reg:ip:24h:${ctx.address}`, DAY_MS, policy.maxPerIp24h),
    countRateLimit(env, `reg:subnet:24h:${subnet}`, DAY_MS, policy.maxPerSubnet24h),
    countRateLimit(env, `reg:visitor:24h:${ctx.visitorId}`, DAY_MS, policy.maxPerVisitor24h),
    countRateLimit(env, `reg:ip:1h:${ctx.address}`, HOUR_MS, ip1hLimit),
  ]);
  if (limits.some(Boolean)) {
    noteSecurityEvent(ctx, 'blocked', '注册频率限制');
    throw new CloudSecurityError('当前网络或设备注册次数已达上限，请稍后再试', 429);
  }

  // 5.5 Atomic dailyCap reservation (prevents concurrent signup TOCTOU burst)
  let dailyCapClaimed = false;
  if (policy.mode === 'open' && !inviteCode) {
    const dayStart = utcDayStartMs(now);
    const dayKey = new Date(dayStart).toISOString().slice(0, 10);
    const dailyKey = `reg:daily:${dayKey}`;
    const claimedRow = await env.DB.prepare(
      `INSERT INTO security_limits (key, start, count)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         start = CASE WHEN start < ? THEN excluded.start ELSE start END,
         count = CASE WHEN start < ? THEN excluded.count ELSE MAX(count, ?) + 1 END
       RETURNING count`,
    )
      .bind(dailyKey, dayStart, todayCount + 1, dayStart, dayStart, todayCount)
      .first<{ count: number }>();
    const claimedCount = Number(claimedRow?.count ?? todayCount + 1);
    if (claimedCount > policy.dailyCap) {
      await refundRegistrationDailyCap(env.DB, now);
      throw new CloudSecurityError('今日公开注册名额已满，请明日再试或凭邀请码注册', 429);
    }
    dailyCapClaimed = true;
  }

  // 6. Atomically consume invite code ONLY after all security checks succeed
  if (inviteCode) {
    const consumeInvite = await env.DB.prepare(
      `UPDATE registration_invites
       SET uses = uses + 1
       WHERE code = ? AND revoked_at IS NULL AND uses < max_uses AND (expires_at IS NULL OR expires_at > ?)`,
    )
      .bind(inviteCode, now)
      .run();
    if (!consumeInvite.meta.changes) {
      throw new CloudSecurityError('邀请码无效、已过期或次数已用尽', 403);
    }
  }

  return { inviteCodeUsed: inviteCode, dailyCapClaimed };
}
