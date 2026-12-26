export const FEEDBACK_CATEGORIES = [
  'render_flicker',
  'net_sync',
  'gameplay_bug',
  'controls_stuck',
  'audio_ui',
  'performance',
  'other',
] as const;

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;

export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number];

export const FEEDBACK_STATUSES = ['open', 'triaged', 'resolved', 'closed'] as const;

export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_LIMITS = Object.freeze({
  summaryMinLen: 2,
  summaryMaxLen: 120,
  descriptionMaxLen: 2000,
  reproStepsMaxLen: 1500,
  playerNameMaxLen: 32,
  clientVersionMaxLen: 64,
  adminNoteMaxLen: 1000,
  stateMaxBytes: 64 * 1024,
  /** Encoded Data URL length cap (including data:image/...;base64, prefix): 360 KiB = 368,640 chars (~270 KiB decoded image). */
  screenshotMaxChars: 360 * 1024,
  /** Client compression target Data URL length: 340 KiB = 348,160 chars (~255 KiB decoded image). */
  screenshotClientTargetChars: 340 * 1024,
  /** Approximate maximum decoded binary image size corresponding to 360 KiB Base64 Data URL. */
  screenshotApproxMaxDecodedBytes: 270 * 1024,
  /** Maximum original image file size accepted by the client before automatic compression: 20 MiB. */
  screenshotMaxOriginalBytes: 20 * 1024 * 1024,
  /** Maximum raw JSON HTTP request body size accepted by POST /api/sandstorm/feedback: 512 KiB. */
  maxRequestBodyBytes: 512 * 1024,
  maxDepth: 10,
  maxStringLeafChars: 2000,
  maxArrayLength: 100,
  maxObjectKeys: 80,
});

const CATEGORY_SET = new Set<string>(FEEDBACK_CATEGORIES);
const SEVERITY_SET = new Set<string>(FEEDBACK_SEVERITIES);
const STATUS_SET = new Set<string>(FEEDBACK_STATUSES);

const SCREENSHOT_DATA_URL_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

const SENSITIVE_KEY_RE =
  /(?:^|[_-])?(?:token|pass(?:word|code)|cookie|authorization|secret|session|email|csrf|private[_-]?key|api[_-]?key|credential|recovery|bearer|jwt)(?:[_-]|$)?/i;

const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{6,}=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,128}\.[A-Za-z]{2,24}\b/g;
const INLINE_SECRET_PAIR_RE =
  /\b(cookie|set-cookie|authorization|x-travel-csrf|x-feedback-token)\s*[:=]\s*[^\s,;'"`]+/gi;

const utf8Encoder = new TextEncoder();

export interface FeedbackSubmitRequest {
  category: FeedbackCategory;
  severity: FeedbackSeverity;
  summary: string;
  description?: string;
  reproSteps?: string;
  playerName?: string;
  clientVersion?: string;
  state: Record<string, unknown>;
  screenshot?: string | null;
}

export interface SanitizedFeedbackPayload {
  category: FeedbackCategory;
  severity: FeedbackSeverity;
  summary: string;
  description: string;
  reproSteps: string;
  playerName: string;
  clientVersion: string;
  state: Record<string, unknown>;
  stateJson: string;
  screenshotDataUrl: string | null;
  screenshotMeta: {
    dataUrlChars: number;
    decodedBytes: number;
  } | null;
  extracted: {
    mode: string | null;
    map: string | null;
    isOnline: boolean;
    roomCode: string | null;
    fps: number | null;
    rttMs: number | null;
    errorCount: number;
  };
}

export interface FeedbackSubmitResponse {
  ok: true;
  reportId: string;
  reporterToken: string;
  createdAt: string;
  errorCount: number;
}

export interface FeedbackSummaryItem {
  id: string;
  createdAt: string;
  userId: string | null;
  playerName: string | null;
  category: FeedbackCategory;
  severity: FeedbackSeverity;
  summary: string;
  description: string;
  reproSteps: string;
  mode: string | null;
  map: string | null;
  isOnline: boolean;
  roomCode: string | null;
  clientVersion: string | null;
  fps: number | null;
  rttMs: number | null;
  errorCount: number;
  hasScreenshot: boolean;
  status: FeedbackStatus;
  adminNote: string;
}

export interface FeedbackDetailRecord extends Omit<FeedbackSummaryItem, 'hasScreenshot'> {
  state: Record<string, unknown>;
  screenshotDataUrl: string | null;
  userAgent: string | null;
}

export interface FeedbackStatusCounts {
  open: number;
  triaged: number;
  resolved: number;
  closed: number;
  total: number;
  criticalOpen: number;
  withScreenshot: number;
  withErrors: number;
}

export interface FeedbackListResponse {
  ok: true;
  items: FeedbackSummaryItem[];
  total: number;
  limit: number;
  offset: number;
  counts: FeedbackStatusCounts;
}

export interface FeedbackBatchPatchPayload {
  ids: string[];
  status?: FeedbackStatus;
  adminNote?: string;
  appendNote?: boolean;
}

export interface FeedbackBatchPatchResponse {
  ok: true;
  updated: number;
  ids: string[];
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function stripControlChars(input: string, preserveNewlines = false): string {
  const re = preserveNewlines
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g
    : /[\u0000-\u001f\u007f]+/g;
  return input.replace(re, ' ').trim();
}

export function redactSensitiveString(raw: string): string {
  return raw
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(INLINE_SECRET_PAIR_RE, '$1=[REDACTED]');
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

export function redactSensitiveDeep<T>(value: T, depth = 0, seen?: WeakSet<object>): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = stripControlChars(value, true).slice(0, FEEDBACK_LIMITS.maxStringLeafChars);
    return redactSensitiveString(cleaned);
  }
  if (typeof value !== 'object') {
    return redactSensitiveString(String(value).slice(0, 200));
  }
  if (depth >= FEEDBACK_LIMITS.maxDepth) {
    return '[TRUNCATED]';
  }
  const tracker = seen ?? new WeakSet<object>();
  if (tracker.has(value as object)) {
    return '[CIRCULAR]';
  }
  tracker.add(value as object);
  try {
    if (Array.isArray(value)) {
      return value
        .slice(0, FEEDBACK_LIMITS.maxArrayLength)
        .map((item) => redactSensitiveDeep(item, depth + 1, tracker));
    }
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
      if (count >= FEEDBACK_LIMITS.maxObjectKeys) break;
      const key = stripControlChars(rawKey, false).slice(0, 64);
      if (!key) continue;
      if (isSensitiveKey(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveDeep(rawVal, depth + 1, tracker);
      }
      count += 1;
    }
    return out;
  } finally {
    tracker.delete(value as object);
  }
}

export function estimateDataUrlDecodedBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const b64 = dataUrl.slice(commaIdx + 1);
  if (!b64.length) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export function isValidFeedbackCategory(raw: unknown): raw is FeedbackCategory {
  return typeof raw === 'string' && CATEGORY_SET.has(raw);
}

export function isValidFeedbackSeverity(raw: unknown): raw is FeedbackSeverity {
  return typeof raw === 'string' && SEVERITY_SET.has(raw);
}

export function isValidFeedbackStatus(raw: unknown): raw is FeedbackStatus {
  return typeof raw === 'string' && STATUS_SET.has(raw);
}

function asPlainObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function pickBoundedStr(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = stripControlChars(raw, false).slice(0, maxLen);
  return cleaned || null;
}

function pickFiniteNum(raw: unknown, min: number, max: number): number | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return Math.round(num * 100) / 100;
}

export function validateAndSanitizeFeedbackPayload(
  raw: unknown,
): ValidationResult<SanitizedFeedbackPayload> {
  const body = asPlainObject(raw);
  if (!body) {
    return { ok: false, error: '反馈请求体必须为 JSON 对象' };
  }

  if (!isValidFeedbackCategory(body.category)) {
    return {
      ok: false,
      error: `问题分类无效，允许值：${FEEDBACK_CATEGORIES.join(', ')}`,
    };
  }

  if (!isValidFeedbackSeverity(body.severity)) {
    return {
      ok: false,
      error: `严重程度无效，允许值：${FEEDBACK_SEVERITIES.join(', ')}`,
    };
  }

  if (typeof body.summary !== 'string') {
    return { ok: false, error: '请填写问题摘要（2～120 个字符）' };
  }
  const summary = redactSensitiveString(stripControlChars(body.summary, false));
  if (
    summary.length < FEEDBACK_LIMITS.summaryMinLen ||
    summary.length > FEEDBACK_LIMITS.summaryMaxLen
  ) {
    return {
      ok: false,
      error: `问题摘要长度需在 ${FEEDBACK_LIMITS.summaryMinLen}～${FEEDBACK_LIMITS.summaryMaxLen} 个字符之间`,
    };
  }

  let description = '';
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string') {
      return { ok: false, error: '详细描述必须为字符串' };
    }
    description = redactSensitiveString(stripControlChars(body.description, true));
    if (description.length > FEEDBACK_LIMITS.descriptionMaxLen) {
      return {
        ok: false,
        error: `详细描述不能超过 ${FEEDBACK_LIMITS.descriptionMaxLen} 个字符`,
      };
    }
  }

  let reproSteps = '';
  if (body.reproSteps !== undefined && body.reproSteps !== null) {
    if (typeof body.reproSteps !== 'string') {
      return { ok: false, error: '复现步骤必须为字符串' };
    }
    reproSteps = redactSensitiveString(stripControlChars(body.reproSteps, true));
    if (reproSteps.length > FEEDBACK_LIMITS.reproStepsMaxLen) {
      return {
        ok: false,
        error: `复现步骤不能超过 ${FEEDBACK_LIMITS.reproStepsMaxLen} 个字符`,
      };
    }
  }

  let playerName = '';
  if (body.playerName !== undefined && body.playerName !== null) {
    if (typeof body.playerName !== 'string') {
      return { ok: false, error: '玩家名称必须为字符串' };
    }
    playerName = redactSensitiveString(stripControlChars(body.playerName, false)).slice(
      0,
      FEEDBACK_LIMITS.playerNameMaxLen,
    );
  }

  let clientVersion = '';
  if (body.clientVersion !== undefined && body.clientVersion !== null) {
    if (typeof body.clientVersion !== 'string') {
      return { ok: false, error: '客户端版本必须为字符串' };
    }
    clientVersion = stripControlChars(body.clientVersion, false).slice(
      0,
      FEEDBACK_LIMITS.clientVersionMaxLen,
    );
  }

  const rawState = asPlainObject(body.state);
  if (!rawState) {
    return { ok: false, error: '必须附带有效的实时状态快照对象 (state)' };
  }

  const redactedState = redactSensitiveDeep(rawState) as Record<string, unknown>;
  let stateJson = '';
  try {
    stateJson = JSON.stringify(redactedState);
  } catch {
    return { ok: false, error: '状态快照序列化失败' };
  }
  const stateBytes = utf8Encoder.encode(stateJson).byteLength;
  if (stateBytes > FEEDBACK_LIMITS.stateMaxBytes) {
    return {
      ok: false,
      error: `状态快照体积超过 64KB 限制（当前 ${stateBytes} 字节）`,
    };
  }

  let screenshotDataUrl: string | null = null;
  let screenshotMeta: { dataUrlChars: number; decodedBytes: number } | null = null;
  if (body.screenshot !== undefined && body.screenshot !== null && body.screenshot !== '') {
    if (typeof body.screenshot !== 'string') {
      return { ok: false, error: '截图数据必须为 base64 Data URL 字符串' };
    }
    const trimmedShot = body.screenshot.trim();
    if (trimmedShot.length > FEEDBACK_LIMITS.screenshotMaxChars) {
      const decodedBytes = estimateDataUrlDecodedBytes(trimmedShot);
      const decodedKiB = (decodedBytes / 1024).toFixed(1);
      return {
        ok: false,
        error: `截图 Data URL 编码长度超过 360 KiB（${FEEDBACK_LIMITS.screenshotMaxChars} 字符，对应解码后图像约 270 KiB）上限（当前 ${trimmedShot.length} 字符，解码约 ${decodedKiB} KiB）`,
      };
    }
    if (!SCREENSHOT_DATA_URL_RE.test(trimmedShot)) {
      return {
        ok: false,
        error: '截图格式无效，仅支持 data:image/(webp|jpeg|png);base64,...',
      };
    }
    screenshotDataUrl = trimmedShot;
    screenshotMeta = {
      dataUrlChars: trimmedShot.length,
      decodedBytes: estimateDataUrlDecodedBytes(trimmedShot),
    };
  }

  const matchObj = asPlainObject(redactedState.match);
  const worldSyncObj = asPlainObject(redactedState.worldSync);
  const netObj = asPlainObject(worldSyncObj?.net) ?? asPlainObject(redactedState.net);
  const clientObj = asPlainObject(redactedState.client);
  const runtimeErrors = Array.isArray(redactedState.runtimeErrors)
    ? redactedState.runtimeErrors
    : [];

  const extracted = {
    mode: pickBoundedStr(matchObj?.mode, 32),
    map: pickBoundedStr(matchObj?.map, 32),
    isOnline: Boolean(matchObj?.isOnline),
    roomCode: pickBoundedStr(matchObj?.roomCodeMasked ?? matchObj?.roomCode, 32),
    fps: clientObj?.fps !== undefined && clientObj?.fps !== null
      ? pickFiniteNum(clientObj.fps, 0, 1000)
      : null,
    rttMs:
      netObj?.rtt !== undefined && netObj?.rtt !== null
        ? pickFiniteNum(netObj.rtt, 0, 30_000)
        : netObj?.rttMs !== undefined && netObj?.rttMs !== null
          ? pickFiniteNum(netObj.rttMs, 0, 30_000)
          : null,
    errorCount: runtimeErrors.length,
  };

  return {
    ok: true,
    value: {
      category: body.category,
      severity: body.severity,
      summary,
      description,
      reproSteps,
      playerName,
      clientVersion,
      state: redactedState,
      stateJson,
      screenshotDataUrl,
      screenshotMeta,
      extracted,
    },
  };
}
