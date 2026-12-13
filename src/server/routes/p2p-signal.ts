import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import type { P2PSignalRoomState } from '../../shared/v70-contracts';
import { enforceMemberApiQuota } from '../middleware/cost-limits';
import { countRateLimit, readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const p2pSignalRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const ROOM_TTL_MS = 15 * 60_000;
const MAX_SIGNAL_JSON_BYTES = 32 * 1024;
const MAX_CANDIDATES_PER_SIDE = 40;
const MAX_SDP_CHARS = 24_000;
const MAX_CANDIDATE_CHARS = 2048;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_RE = /^[A-Z0-9]{8}$/;
const encoder = new TextEncoder();

type P2PSignalRoomRow = {
  code: string;
  creator_user_id: string;
  creator_visitor_id: string;
  peer_user_id: string;
  peer_visitor_id: string;
  offer_json: string | null;
  answer_json: string | null;
  candidates_a_json: string;
  candidates_b_json: string;
  expires_at: number;
  created_at: number;
  updated_at: number;
};

function generateRoomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += CODE_ALPHABET.charAt((bytes[i] ?? 0) % CODE_ALPHABET.length);
  }
  return out;
}

function normalizeRoomCode(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  if (!ROOM_CODE_RE.test(normalized)) {
    throw new ApiError('无效的直传房间口令', 400);
  }
  return normalized;
}

function parseCandidatesJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .slice(0, MAX_CANDIDATES_PER_SIDE);
    }
  } catch {
    /* ignore malformed */
  }
  return [];
}

function serializeSignalText(raw: unknown, label: string, maxChars: number): string {
  let textVal = '';
  if (typeof raw === 'string') {
    textVal = raw;
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    textVal = JSON.stringify(raw);
  } else {
    throw new ApiError(`${label}必须为纯文本或 JSON 对象`, 400);
  }
  if (!textVal.trim() || textVal.length > maxChars) {
    throw new ApiError(`${label}不能为空且不得超过 ${maxChars} 字符`, 400);
  }
  if (encoder.encode(textVal).byteLength > MAX_SIGNAL_JSON_BYTES) {
    throw new ApiError(`${label}超过 32 KiB 限制`, 413);
  }
  return textVal;
}

function resolveParticipantRole(
  row: P2PSignalRoomRow,
  ctx: CloudContext,
): 'sender' | 'receiver' | null {
  const userId = ctx.user?.id ?? '';
  if (row.creator_user_id) {
    if (userId && userId === row.creator_user_id) return 'sender';
  } else if (row.creator_visitor_id && ctx.visitorId === row.creator_visitor_id) {
    return 'sender';
  }

  if (row.peer_user_id) {
    if (userId && userId === row.peer_user_id) return 'receiver';
  } else if (row.peer_visitor_id && ctx.visitorId === row.peer_visitor_id) {
    return 'receiver';
  }

  return null;
}

function mapRoomState(row: P2PSignalRoomRow, role: 'sender' | 'receiver'): P2PSignalRoomState {
  return {
    code: row.code,
    role,
    offer: row.offer_json ?? null,
    answer: row.answer_json ?? null,
    candidatesA: parseCandidatesJson(row.candidates_a_json),
    candidatesB: parseCandidatesJson(row.candidates_b_json),
    expiresAt: Number(row.expires_at),
  };
}

async function purgeExpiredRooms(db: D1Database, nowMs: number): Promise<void> {
  await db.prepare('DELETE FROM p2p_signal_rooms WHERE expires_at <= ?').bind(nowMs).run();
}

p2pSignalRoutes.post('/api/p2p/sessions', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `p2p:create:u:${user.id}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `p2p:create:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('创建直传房间过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const contentType = c.req.header('content-type') || '';
  let initialOffer: string | null = null;
  if (contentType.toLowerCase().startsWith('application/json')) {
    const body = await readBoundedJson(c.req.raw, MAX_SIGNAL_JSON_BYTES);
    if (body.offer !== undefined && body.offer !== null) {
      initialOffer = serializeSignalText(body.offer, 'Offer SDP', MAX_SDP_CHARS);
    }
  }

  const nowMs = Date.now();
  await purgeExpiredRooms(costEnv.DB, nowMs);
  const expiresAt = nowMs + ROOM_TTL_MS;

  let createdCode = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = generateRoomCode();
    const res = await costEnv.DB.prepare(
      `INSERT OR IGNORE INTO p2p_signal_rooms
         (code, creator_user_id, creator_visitor_id, peer_user_id, peer_visitor_id,
          offer_json, answer_json, candidates_a_json, candidates_b_json,
          expires_at, created_at, updated_at)
       VALUES (?, ?, ?, '', '', ?, NULL, '[]', '[]', ?, ?, ?)`,
    )
      .bind(candidate, user.id, ctx.visitorId, initialOffer, expiresAt, nowMs, nowMs)
      .run();
    if (Number(res.meta.changes ?? 0) > 0) {
      createdCode = candidate;
      break;
    }
  }

  if (!createdCode) {
    throw new ApiError('无法分配直传房间口令，请重试', 503);
  }

  const state: P2PSignalRoomState = {
    code: createdCode,
    role: 'sender',
    offer: initialOffer,
    answer: null,
    candidatesA: [],
    candidatesB: [],
    expiresAt,
  };
  return c.json(state, 201);
});

p2pSignalRoutes.post('/api/p2p/sessions/:code/join', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `p2p:join:v:${ctx.visitorId}`, 15 * 60_000, 40),
    countRateLimit(costEnv, `p2p:join:ip:${ctx.address}`, 15 * 60_000, 80),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('加入直传房间过于频繁，请稍后再试', 429);
  }

  const code = normalizeRoomCode(c.req.param('code'));
  const nowMs = Date.now();
  await purgeExpiredRooms(costEnv.DB, nowMs);

  const row = await costEnv.DB.prepare(
    'SELECT * FROM p2p_signal_rooms WHERE code = ? AND expires_at > ? LIMIT 1',
  )
    .bind(code, nowMs)
    .first<P2PSignalRoomRow>();
  if (!row) {
    throw new ApiError('直传房间不存在或已过期', 404);
  }

  const userId = ctx.user?.id ?? '';
  if (row.creator_user_id && userId && row.creator_user_id === userId) {
    throw new ApiError('发送方不能以接收方身份加入自己的直传房间', 400);
  }

  const existingRole = resolveParticipantRole(row, ctx);
  if (existingRole === 'receiver') {
    return c.json(mapRoomState(row, 'receiver'));
  }

  if (row.peer_user_id || row.peer_visitor_id) {
    throw new ApiError('该直传房间已有其他接收方加入', 409);
  }

  const joinRes = await costEnv.DB.prepare(
    `UPDATE p2p_signal_rooms
     SET peer_user_id = ?, peer_visitor_id = ?, updated_at = ?
     WHERE code = ? AND expires_at > ? AND peer_user_id = '' AND peer_visitor_id = ''`,
  )
    .bind(userId, ctx.visitorId, nowMs, code, nowMs)
    .run();

  if (Number(joinRes.meta.changes ?? 0) === 0) {
    throw new ApiError('直传房间已被占用或已过期', 409);
  }

  const updatedRow: P2PSignalRoomRow = {
    ...row,
    peer_user_id: userId,
    peer_visitor_id: ctx.visitorId,
    updated_at: nowMs,
  };
  return c.json(mapRoomState(updatedRow, 'receiver'));
});

p2pSignalRoutes.get('/api/p2p/sessions/:code/signal', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const code = normalizeRoomCode(c.req.param('code'));
  const nowMs = Date.now();
  await purgeExpiredRooms(costEnv.DB, nowMs);

  const row = await costEnv.DB.prepare(
    'SELECT * FROM p2p_signal_rooms WHERE code = ? AND expires_at > ? LIMIT 1',
  )
    .bind(code, nowMs)
    .first<P2PSignalRoomRow>();
  if (!row) {
    throw new ApiError('直传房间不存在或已过期', 404);
  }

  const role = resolveParticipantRole(row, ctx);
  if (!role) {
    throw new ApiError('无权访问该直传房间信令', 403);
  }

  return c.json(mapRoomState(row, role));
});

p2pSignalRoutes.post('/api/p2p/sessions/:code/signal', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `p2p:sig:v:${ctx.visitorId}`, 10 * 60_000, 120),
    countRateLimit(costEnv, `p2p:sig:ip:${ctx.address}`, 10 * 60_000, 240),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('信令交换过于频繁，请稍后再试', 429);
  }

  // Strictly enforce text JSON <= 32 KiB; NEVER accept binary file payloads
  const body = await readBoundedJson(c.req.raw, MAX_SIGNAL_JSON_BYTES);

  const code = normalizeRoomCode(c.req.param('code'));
  const nowMs = Date.now();
  await purgeExpiredRooms(costEnv.DB, nowMs);

  const row = await costEnv.DB.prepare(
    'SELECT * FROM p2p_signal_rooms WHERE code = ? AND expires_at > ? LIMIT 1',
  )
    .bind(code, nowMs)
    .first<P2PSignalRoomRow>();
  if (!row) {
    throw new ApiError('直传房间不存在或已过期', 404);
  }

  const role = resolveParticipantRole(row, ctx);
  if (!role) {
    throw new ApiError('无权向该直传房间写入信令', 403);
  }

  let nextOffer = row.offer_json;
  let nextAnswer = row.answer_json;
  const nextCandidatesA = parseCandidatesJson(row.candidates_a_json);
  const nextCandidatesB = parseCandidatesJson(row.candidates_b_json);

  const incomingCandidates: string[] = [];
  if (body.candidate !== undefined && body.candidate !== null) {
    incomingCandidates.push(serializeSignalText(body.candidate, 'ICE Candidate', MAX_CANDIDATE_CHARS));
  }
  if (body.candidates !== undefined) {
    if (!Array.isArray(body.candidates) || body.candidates.length > MAX_CANDIDATES_PER_SIDE) {
      throw new ApiError(`ICE 候选列表最多包含 ${MAX_CANDIDATES_PER_SIDE} 条记录`, 400);
    }
    for (const item of body.candidates) {
      incomingCandidates.push(serializeSignalText(item, 'ICE Candidate', MAX_CANDIDATE_CHARS));
    }
  }

  if (role === 'sender') {
    if (body.answer !== undefined) {
      throw new ApiError('发送方不能覆盖接收方的 Answer SDP', 403);
    }
    if (body.offer !== undefined && body.offer !== null) {
      nextOffer = serializeSignalText(body.offer, 'Offer SDP', MAX_SDP_CHARS);
    }
    for (const cand of incomingCandidates) {
      if (nextCandidatesA.length >= MAX_CANDIDATES_PER_SIDE) break;
      if (!nextCandidatesA.includes(cand)) {
        nextCandidatesA.push(cand);
      }
    }
  } else {
    if (body.offer !== undefined) {
      throw new ApiError('接收方不能覆盖发送方的 Offer SDP', 403);
    }
    if (body.answer !== undefined && body.answer !== null) {
      nextAnswer = serializeSignalText(body.answer, 'Answer SDP', MAX_SDP_CHARS);
    }
    for (const cand of incomingCandidates) {
      if (nextCandidatesB.length >= MAX_CANDIDATES_PER_SIDE) break;
      if (!nextCandidatesB.includes(cand)) {
        nextCandidatesB.push(cand);
      }
    }
  }

  const serializedA = JSON.stringify(nextCandidatesA);
  const serializedB = JSON.stringify(nextCandidatesB);
  if (
    encoder.encode(serializedA).byteLength > MAX_SIGNAL_JSON_BYTES ||
    encoder.encode(serializedB).byteLength > MAX_SIGNAL_JSON_BYTES
  ) {
    throw new ApiError('ICE 候选总大小超过 32 KiB 限制', 413);
  }

  await costEnv.DB.prepare(
    `UPDATE p2p_signal_rooms
     SET offer_json = ?, answer_json = ?, candidates_a_json = ?, candidates_b_json = ?, updated_at = ?
     WHERE code = ? AND expires_at > ?`,
  )
    .bind(nextOffer, nextAnswer, serializedA, serializedB, nowMs, code, nowMs)
    .run();

  const updatedRow: P2PSignalRoomRow = {
    ...row,
    offer_json: nextOffer,
    answer_json: nextAnswer,
    candidates_a_json: serializedA,
    candidates_b_json: serializedB,
    updated_at: nowMs,
  };
  return c.json(mapRoomState(updatedRow, role));
});
