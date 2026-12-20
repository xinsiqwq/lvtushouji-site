import { Hono, type Context } from 'hono';
import { ApiError } from '../../shared/errors';
import type { Journey, Media, Stop } from '../../shared/types';
import type {
  ExpenseCategory,
  ExpenseSettlementSummary,
  ExpenseSplitMode,
  JourneyEditConflictRecord,
  JourneyExpenseRecord,
  MediaRevisitLinkRecord,
  TravelPassportSummary,
} from '../../shared/v70-contracts';
import { coordinates, date, id, object, text } from '../../shared/validators';
import { buildSyncJourneyMediaStatements, extractJourneyMediaIds } from '../db/schema';
import { writeAppLog } from '../lib/app-logger';
import {
  bumpLibraryVersion,
  canEditJourney,
  canPublishOrDeleteJourney,
  canReadJourney,
  isOwnerOrAdmin,
  isSiteAdmin,
} from '../lib/authz';
import { queryInChunks, uniqueNonEmptyStrings } from '../lib/d1-batch';
import { readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const tripsRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

function getWaitUntilSafe(c: Context<{ Bindings: AppBindings; Variables: AppVariables }>):
  | ((p: Promise<unknown>) => void)
  | undefined {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      return (p) => c.executionCtx.waitUntil(p);
    }
  } catch {
    /* Unit tests without ExecutionContext */
  }
  return undefined;
}

type MultiCurrencySettlementSummary = ExpenseSettlementSummary & {
  currencies: string[];
  multiCurrency: boolean;
  byCurrency: Record<string, ExpenseSettlementSummary>;
};

const VALID_CATEGORIES = new Set<ExpenseCategory>([
  'transport',
  'lodging',
  'food',
  'ticket',
  'gear',
  'other',
]);
const VALID_SPLIT_MODES = new Set<ExpenseSplitMode>(['equal', 'custom', 'personal']);
const CURRENCY_RE = /^[A-Z]{3}$/;
const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{12,48}$/;
const MAX_AMOUNT_CENTS = 1_000_000_000;

type JourneyRow = {
  id: string;
  data: string;
  owner_id?: string;
  version?: number;
};

type ExpenseRow = {
  id: string;
  journey_id: string;
  created_by: string;
  payer_user_id: string;
  category: ExpenseCategory;
  title: string;
  amount_cents: number;
  currency: string;
  split_mode: ExpenseSplitMode;
  splits_json: string;
  is_private: number;
  spent_at: string;
  note: string;
  version: number;
  created_at: string;
  updated_at: string;
};

type ConflictRow = {
  id: string;
  journey_id: string;
  entity_kind: 'stop' | 'expense';
  entity_id: string;
  base_version: number;
  local_user_id: string;
  local_payload_json: string;
  remote_payload_json: string;
  resolved_at: string | null;
  created_at: string;
};

type RevisitLinkRow = {
  id: string;
  stop_id: string;
  journey_id: string;
  media_a_id: string;
  media_b_id: string;
  owner_user_id: string;
  note: string;
  created_at: string;
};

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

function parseJsonObjectSafe(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  return {};
}

function parseSplitsJson(raw: string | undefined): Record<string, number> {
  const obj = parseJsonObjectSafe(raw);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) {
      out[k] = v;
    }
  }
  return out;
}

function requireTripActor(ctx: CloudContext): { isAdmin: boolean; actorUserId: string } {
  if (isSiteAdmin(ctx)) {
    return {
      isAdmin: true,
      actorUserId: ctx.user ? ctx.user.id : '',
    };
  }
  const user = requireCloudUser(ctx);
  return {
    isAdmin: false,
    actorUserId: user.id,
  };
}

async function requireTripEditAccess(
  db: D1Database,
  ctx: CloudContext,
  journeyId: string,
): Promise<{
  journey: Journey;
  ownerId: string;
  version: number;
  actorUserId: string;
  isAdmin: boolean;
}> {
  const actor = requireTripActor(ctx);
  const row = await db
    .prepare('SELECT id, data, owner_id, version FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<JourneyRow>();
  if (!row) {
    throw new ApiError('旅程不存在', 404);
  }
  const ownerId = row.owner_id ?? '';
  const allowed = await canEditJourney(db, ctx, ownerId, journeyId);
  if (!allowed) {
    throw new ApiError('仅旅程所有者或活跃协作者可访问共享行程账本与协同数据', 403);
  }
  return {
    journey: JSON.parse(row.data) as Journey,
    ownerId,
    version: Number(row.version ?? 1),
    actorUserId: actor.actorUserId,
    isAdmin: actor.isAdmin,
  };
}

async function fetchTripParticipants(
  db: D1Database,
  journeyId: string,
  ownerId: string,
): Promise<Array<{ userId: string; displayName: string }>> {
  const nowIso = new Date().toISOString();
  const memberRes = await db
    .prepare(
      `SELECT rm.user_id, u.display_name, u.username
       FROM resource_members rm
       JOIN users u ON u.id = rm.user_id
       WHERE rm.resource_kind = 'journey'
         AND rm.resource_id = ?
         AND rm.role = 'collaborator'
         AND rm.revoked_at IS NULL
         AND (rm.expires_at IS NULL OR rm.expires_at > ?)
       ORDER BY rm.created_at ASC`,
    )
    .bind(journeyId, nowIso)
    .all<{ user_id: string; display_name: string; username: string }>();

  const participants: Array<{ userId: string; displayName: string }> = [];
  const seen = new Set<string>();

  if (ownerId) {
    const ownerRow = await db
      .prepare('SELECT id, display_name, username FROM users WHERE id = ? LIMIT 1')
      .bind(ownerId)
      .first<{ id: string; display_name: string; username: string }>();
    participants.push({
      userId: ownerId,
      displayName: ownerRow?.display_name || ownerRow?.username || ownerId,
    });
    seen.add(ownerId);
  } else {
    participants.push({ userId: '', displayName: '站主' });
    seen.add('');
  }

  for (const m of memberRes.results) {
    if (!seen.has(m.user_id)) {
      seen.add(m.user_id);
      participants.push({
        userId: m.user_id,
        displayName: m.display_name || m.username || m.user_id,
      });
    }
  }

  return participants;
}

function buildAllowedTripMemberSet(
  participants: ReadonlyArray<{ userId: string }>,
  access: { ownerId: string; actorUserId: string; isAdmin: boolean },
): Set<string> {
  const allowed = new Set<string>(participants.map((p) => p.userId));
  allowed.add(access.ownerId);
  if (access.ownerId === '' && access.isAdmin) {
    allowed.add(access.actorUserId);
  }
  return allowed;
}

async function resolveDisplayNames(
  db: D1Database,
  userIds: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  map.set('', '站主');
  const nonEmpty = uniqueNonEmptyStrings(userIds);
  if (nonEmpty.length === 0) return map;

  const rows = await queryInChunks<{ id: string; display_name: string; username: string }>(
    db,
    nonEmpty,
    (chunk, ph) =>
      db
        .prepare(`SELECT id, display_name, username FROM users WHERE id IN (${ph})`)
        .bind(...chunk),
  );
  for (const r of rows) {
    map.set(r.id, r.display_name || r.username || r.id);
  }
  for (const uid of nonEmpty) {
    if (!map.has(uid)) map.set(uid, uid);
  }
  return map;
}

function mapExpenseRow(row: ExpenseRow, nameMap: ReadonlyMap<string, string>): JourneyExpenseRecord {
  const payerId = row.payer_user_id ?? '';
  return {
    id: row.id,
    journeyId: row.journey_id,
    createdBy: row.created_by ?? '',
    payerUserId: payerId,
    payerName: nameMap.get(payerId) ?? (payerId || '站主'),
    category: VALID_CATEGORIES.has(row.category) ? row.category : 'other',
    title: row.title,
    amountCents: Number(row.amount_cents),
    currency: row.currency || 'CNY',
    splitMode: VALID_SPLIT_MODES.has(row.split_mode) ? row.split_mode : 'equal',
    splits: parseSplitsJson(row.splits_json),
    isPrivate: Number(row.is_private) === 1,
    spentAt: row.spent_at,
    note: row.note || '',
    version: Number(row.version ?? 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapConflictRow(row: ConflictRow): JourneyEditConflictRecord {
  return {
    id: row.id,
    journeyId: row.journey_id,
    entityKind: row.entity_kind === 'expense' ? 'expense' : 'stop',
    entityId: row.entity_id,
    baseVersion: Number(row.base_version),
    localUserId: row.local_user_id ?? '',
    localPayload: parseJsonObjectSafe(row.local_payload_json),
    remotePayload: parseJsonObjectSafe(row.remote_payload_json),
    resolvedAt: row.resolved_at ?? null,
    createdAt: row.created_at,
  };
}

function buildEqualSplits(amountCents: number, participantIds: readonly string[]): Record<string, number> {
  const unique = [...new Set(participantIds)];
  if (unique.length === 0) {
    return {};
  }
  const base = Math.floor(amountCents / unique.length);
  const rem = amountCents - base * unique.length;
  const splits: Record<string, number> = {};
  for (let i = 0; i < unique.length; i += 1) {
    splits[unique[i]!] = base + (i < rem ? 1 : 0);
  }
  return splits;
}

function computeSingleCurrencySettlement(
  expensesInCurrency: readonly JourneyExpenseRecord[],
  currency: string,
  actorUserId: string,
  nameMap: ReadonlyMap<string, string>,
): ExpenseSettlementSummary {
  const byCategory: Record<ExpenseCategory, number> = {
    transport: 0,
    lodging: 0,
    food: 0,
    ticket: 0,
    gear: 0,
    other: 0,
  };

  let sharedTotalCents = 0;
  let personalTotalCents = 0;

  const paidMap = new Map<string, number>();
  const owedMap = new Map<string, number>();
  const participantSet = new Set<string>();

  for (const exp of expensesInCurrency) {
    // CRITICAL INVARIANT: private / personal items NEVER enter shared AA splits!
    if (exp.isPrivate || exp.splitMode === 'personal') {
      if (exp.createdBy === actorUserId) {
        personalTotalCents += exp.amountCents;
      }
      continue;
    }

    sharedTotalCents += exp.amountCents;
    byCategory[exp.category] = (byCategory[exp.category] ?? 0) + exp.amountCents;

    participantSet.add(exp.payerUserId);
    paidMap.set(exp.payerUserId, (paidMap.get(exp.payerUserId) ?? 0) + exp.amountCents);

    const splitEntries = Object.entries(exp.splits);
    if (splitEntries.length > 0) {
      for (const [uid, share] of splitEntries) {
        participantSet.add(uid);
        owedMap.set(uid, (owedMap.get(uid) ?? 0) + share);
      }
    } else {
      owedMap.set(exp.payerUserId, (owedMap.get(exp.payerUserId) ?? 0) + exp.amountCents);
    }
  }

  const balances = [...participantSet]
    .sort((a, b) => a.localeCompare(b))
    .map((uid) => {
      const paidCents = paidMap.get(uid) ?? 0;
      const owedCents = owedMap.get(uid) ?? 0;
      return {
        userId: uid,
        displayName: nameMap.get(uid) ?? (uid || '站主'),
        paidCents,
        owedCents,
        netCents: paidCents - owedCents,
      };
    });

  // Greedy minimum-transfer settlement matching debtors (net < 0) to creditors (net > 0)
  const debtors = balances
    .filter((b) => b.netCents < 0)
    .map((b) => ({ userId: b.userId, displayName: b.displayName, owe: -b.netCents }))
    .sort((a, b) => b.owe - a.owe || a.userId.localeCompare(b.userId));
  const creditors = balances
    .filter((b) => b.netCents > 0)
    .map((b) => ({ userId: b.userId, displayName: b.displayName, credit: b.netCents }))
    .sort((a, b) => b.credit - a.credit || a.userId.localeCompare(b.userId));

  const transfers: ExpenseSettlementSummary['transfers'] = [];
  let di = 0;
  let ci = 0;
  while (di < debtors.length && ci < creditors.length) {
    const debtor = debtors[di]!;
    const creditor = creditors[ci]!;
    const transfer = Math.min(debtor.owe, creditor.credit);
    if (transfer > 0) {
      transfers.push({
        fromUserId: debtor.userId,
        fromName: debtor.displayName,
        toUserId: creditor.userId,
        toName: creditor.displayName,
        amountCents: transfer,
      });
    }
    debtor.owe -= transfer;
    creditor.credit -= transfer;
    if (debtor.owe <= 0) di += 1;
    if (creditor.credit <= 0) ci += 1;
  }

  return {
    currency,
    sharedTotalCents,
    personalTotalCents,
    byCategory,
    balances,
    transfers,
  };
}

function computeSettlementSummary(
  visibleExpenses: readonly JourneyExpenseRecord[],
  actorUserId: string,
  nameMap: ReadonlyMap<string, string>,
): MultiCurrencySettlementSummary {
  // P1-26: Group strictly by ISO currency code so different currencies are NEVER summed together!
  const grouped = new Map<string, JourneyExpenseRecord[]>();
  let primarySharedCurrency: string | null = null;

  for (const exp of visibleExpenses) {
    const cur = (exp.currency || 'CNY').trim().toUpperCase() || 'CNY';
    let list = grouped.get(cur);
    if (!list) {
      list = [];
      grouped.set(cur, list);
    }
    list.push(exp);
    if (!primarySharedCurrency && !exp.isPrivate && exp.splitMode !== 'personal') {
      primarySharedCurrency = cur;
    }
  }

  if (grouped.size === 0) {
    const empty = computeSingleCurrencySettlement([], 'CNY', actorUserId, nameMap);
    return {
      ...empty,
      currencies: ['CNY'],
      multiCurrency: false,
      byCurrency: { CNY: empty },
    };
  }

  const currencies = [...grouped.keys()];
  const byCurrency: Record<string, ExpenseSettlementSummary> = {};
  for (const cur of currencies) {
    byCurrency[cur] = computeSingleCurrencySettlement(grouped.get(cur)!, cur, actorUserId, nameMap);
  }

  const primaryCurrency = primarySharedCurrency ?? currencies[0] ?? 'CNY';
  const primary = byCurrency[primaryCurrency]!;

  return {
    ...primary,
    currencies,
    multiCurrency: currencies.length > 1,
    byCurrency,
  };
}

function validateAndNormalizeExpenseInput(
  body: Record<string, unknown>,
  defaults: {
    actorUserId: string;
    defaultParticipants: readonly string[];
    allowedMemberIds: ReadonlySet<string>;
    existing?: ExpenseRow;
  },
): {
  payerUserId: string;
  category: ExpenseCategory;
  title: string;
  amountCents: number;
  currency: string;
  splitMode: ExpenseSplitMode;
  splits: Record<string, number>;
  isPrivate: boolean;
  spentAt: string;
  note: string;
} {
  const ex = defaults.existing;
  const title =
    body.title !== undefined
      ? text(body.title, '账单标题', 120, true)
      : ex
        ? ex.title
        : text(body.title, '账单标题', 120, true);

  let category: ExpenseCategory;
  if (body.category !== undefined) {
    if (typeof body.category !== 'string' || !VALID_CATEGORIES.has(body.category as ExpenseCategory)) {
      throw new ApiError('无效的消费分类', 400);
    }
    category = body.category as ExpenseCategory;
  } else {
    category = ex?.category ?? 'other';
  }

  let amountCents: number;
  if (body.amountCents !== undefined) {
    if (
      typeof body.amountCents !== 'number' ||
      !Number.isSafeInteger(body.amountCents) ||
      body.amountCents < 0 ||
      body.amountCents > MAX_AMOUNT_CENTS
    ) {
      throw new ApiError('金额（分）必须为 0～1,000,000,000 之间的整数', 400);
    }
    amountCents = body.amountCents;
  } else if (ex) {
    amountCents = Number(ex.amount_cents);
  } else {
    throw new ApiError('请填写消费金额（分）', 400);
  }

  let currency: string;
  if (body.currency !== undefined && body.currency !== null && String(body.currency).trim() !== '') {
    const rawCur = String(body.currency).trim().toUpperCase();
    if (!CURRENCY_RE.test(rawCur)) {
      throw new ApiError('币种需为 3 位大写 ISO 代码（如 CNY、USD）', 400);
    }
    currency = rawCur;
  } else {
    currency = ex?.currency ?? 'CNY';
  }

  let isPrivate =
    body.isPrivate !== undefined
      ? Boolean(body.isPrivate)
      : ex
        ? Number(ex.is_private) === 1
        : false;

  let splitMode: ExpenseSplitMode;
  if (body.splitMode !== undefined) {
    if (
      typeof body.splitMode !== 'string' ||
      !VALID_SPLIT_MODES.has(body.splitMode as ExpenseSplitMode)
    ) {
      throw new ApiError('分摊模式必须为 equal、custom 或 personal', 400);
    }
    splitMode = body.splitMode as ExpenseSplitMode;
  } else if (ex) {
    splitMode = ex.split_mode;
  } else {
    splitMode = isPrivate ? 'personal' : 'equal';
  }

  // Enforce strict invariant: personal <-> isPrivate so private items NEVER mix into shared AA!
  if (splitMode === 'personal') {
    isPrivate = true;
  } else if (isPrivate) {
    splitMode = 'personal';
  }

  let payerUserId: string;
  if (body.payerUserId !== undefined) {
    if (body.payerUserId === '') {
      payerUserId = '';
    } else {
      payerUserId = id(body.payerUserId);
    }
  } else {
    payerUserId = ex ? ex.payer_user_id : defaults.actorUserId;
  }
  if (isPrivate) {
    payerUserId = ex ? ex.created_by : defaults.actorUserId;
  } else if (!defaults.allowedMemberIds.has(payerUserId)) {
    throw new ApiError('付款人必须为当前旅程成员（所有者或协作者）', 400);
  }

  let spentAt: string;
  if (body.spentAt !== undefined && body.spentAt !== null && String(body.spentAt).trim() !== '') {
    spentAt = date(body.spentAt, '消费日期', false)!.slice(0, 10);
  } else if (ex) {
    spentAt = ex.spent_at;
  } else {
    spentAt = new Date().toISOString().slice(0, 10);
  }

  const note =
    body.note !== undefined
      ? body.note === null
        ? ''
        : text(body.note, '账单备注', 500, false)
      : ex?.note ?? '';

  let splits: Record<string, number>;
  if (isPrivate) {
    const ownerUid = ex ? ex.created_by : defaults.actorUserId;
    splits = { [ownerUid]: amountCents };
  } else if (splitMode === 'equal') {
    let participantIds: string[] = [];
    if (Array.isArray(body.participantIds) && body.participantIds.length > 0) {
      participantIds = body.participantIds.map((p) => (p === '' ? '' : id(p)));
    } else if (body.splits && typeof body.splits === 'object' && !Array.isArray(body.splits)) {
      const keys = Object.keys(body.splits as Record<string, unknown>);
      participantIds = keys.map((k) => (k === '' ? '' : id(k)));
    } else if (ex && body.splits === undefined && body.participantIds === undefined) {
      const existingKeys = Object.keys(parseSplitsJson(ex.splits_json)).filter((uid) =>
        defaults.allowedMemberIds.has(uid),
      );
      participantIds = existingKeys.length > 0 ? existingKeys : [...defaults.defaultParticipants];
    } else {
      participantIds = [...defaults.defaultParticipants];
    }
    if (participantIds.length === 0) {
      participantIds = [payerUserId];
    }
    for (const uid of participantIds) {
      if (!defaults.allowedMemberIds.has(uid)) {
        throw new ApiError('分摊成员必须为当前旅程成员（所有者或协作者）', 400);
      }
    }
    splits = buildEqualSplits(amountCents, participantIds);
  } else {
    // custom split mode
    const rawSplits =
      body.splits !== undefined ? body.splits : ex ? parseSplitsJson(ex.splits_json) : null;
    if (!rawSplits || typeof rawSplits !== 'object' || Array.isArray(rawSplits)) {
      throw new ApiError('自定义分摊模式必须提供 splits 明细对象', 400);
    }
    const entries = Object.entries(rawSplits as Record<string, unknown>);
    if (entries.length === 0 || entries.length > 50) {
      throw new ApiError('自定义分摊人数需在 1～50 人之间', 400);
    }
    splits = {};
    let sum = 0;
    for (const [rawUid, rawCents] of entries) {
      const uid = rawUid === '' ? '' : id(rawUid);
      if (!defaults.allowedMemberIds.has(uid)) {
        throw new ApiError('分摊成员必须为当前旅程成员（所有者或协作者）', 400);
      }
      if (typeof rawCents !== 'number' || !Number.isSafeInteger(rawCents) || rawCents < 0) {
        throw new ApiError(`成员 ${uid || '站主'} 的分摊金额必须为非负整数（分）`, 400);
      }
      splits[uid] = rawCents;
      sum += rawCents;
    }
    if (sum !== amountCents) {
      throw new ApiError(`自定义分摊总额 (${sum}) 必须等于账单总金额 (${amountCents})`, 400);
    }
  }

  return {
    payerUserId,
    category,
    title,
    amountCents,
    currency,
    splitMode,
    splits,
    isPrivate,
    spentAt,
    note,
  };
}

async function recordExpenseConflict(
  db: D1Database,
  journeyId: string,
  expenseId: string,
  baseVersion: number,
  localUserId: string,
  localPayload: Record<string, unknown>,
  remotePayload: Record<string, unknown>,
): Promise<JourneyEditConflictRecord> {
  const conflictId = `conf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO journey_edit_conflicts
         (id, journey_id, entity_kind, entity_id, base_version, local_user_id,
          local_payload_json, remote_payload_json, resolved_at, created_at)
       VALUES (?, ?, 'expense', ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      conflictId,
      journeyId,
      expenseId,
      baseVersion,
      localUserId,
      JSON.stringify(localPayload),
      JSON.stringify(remotePayload),
      createdAt,
    )
    .run();

  return {
    id: conflictId,
    journeyId,
    entityKind: 'expense',
    entityId: expenseId,
    baseVersion,
    localUserId,
    localPayload,
    remotePayload,
    resolvedAt: null,
    createdAt,
  };
}

// ============================================================================
// Shared Trip Expenses & AA Settlement Ledger
// ============================================================================

tripsRoutes.get('/api/trips/:journeyId/expenses', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);

  const [expenseRows, participants] = await Promise.all([
    costEnv.DB.prepare(
      `SELECT * FROM journey_expenses
       WHERE journey_id = ?
       ORDER BY spent_at DESC, created_at DESC`,
    )
      .bind(journeyId)
      .all<ExpenseRow>(),
    fetchTripParticipants(costEnv.DB, journeyId, access.ownerId),
  ]);

  // STRICT PRIVACY FILTER: is_private = 1 is ONLY visible to its creator (created_by === actorUserId)!
  const visibleRows = expenseRows.results.filter(
    (row) => Number(row.is_private) === 0 || row.created_by === access.actorUserId,
  );

  // P1-26: Restrict display-name resolution strictly to current trip members (prevents user enumeration)
  const allowedMemberIds = buildAllowedTripMemberSet(participants, access);
  const nameMap = await resolveDisplayNames(costEnv.DB, allowedMemberIds);
  const expenses = visibleRows.map((row) => mapExpenseRow(row, nameMap));
  const summary = computeSettlementSummary(expenses, access.actorUserId, nameMap);

  return c.json({
    expenses,
    summary,
    participants,
  });
});

tripsRoutes.post('/api/trips/:journeyId/expenses', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);
  const body = await readBoundedJson(c.req.raw, 16384);
  const participants = await fetchTripParticipants(costEnv.DB, journeyId, access.ownerId);
  const allowedMemberIds = buildAllowedTripMemberSet(participants, access);

  const validated = validateAndNormalizeExpenseInput(body, {
    actorUserId: access.actorUserId,
    defaultParticipants: participants.map((p) => p.userId),
    allowedMemberIds,
  });

  const expenseId = `exp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO journey_expenses
       (id, journey_id, created_by, payer_user_id, category, title, amount_cents, currency,
        split_mode, splits_json, is_private, spent_at, note, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(
      expenseId,
      journeyId,
      access.actorUserId,
      validated.payerUserId,
      validated.category,
      validated.title,
      validated.amountCents,
      validated.currency,
      validated.splitMode,
      JSON.stringify(validated.splits),
      validated.isPrivate ? 1 : 0,
      validated.spentAt,
      validated.note,
      nowIso,
      nowIso,
    )
    .run();

  const nameMap = await resolveDisplayNames(
    costEnv.DB,
    new Set([validated.payerUserId, access.actorUserId, ...Object.keys(validated.splits)]),
  );

  const expense: JourneyExpenseRecord = {
    id: expenseId,
    journeyId,
    createdBy: access.actorUserId,
    payerUserId: validated.payerUserId,
    payerName: nameMap.get(validated.payerUserId) ?? (validated.payerUserId || '站主'),
    category: validated.category,
    title: validated.title,
    amountCents: validated.amountCents,
    currency: validated.currency,
    splitMode: validated.splitMode,
    splits: validated.splits,
    isPrivate: validated.isPrivate,
    spentAt: validated.spentAt,
    note: validated.note,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return c.json({ expense }, 201);
});

tripsRoutes.patch('/api/trips/:journeyId/expenses/:expenseId', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));
  const expenseId = id(c.req.param('expenseId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);

  const existing = await costEnv.DB.prepare(
    'SELECT * FROM journey_expenses WHERE id = ? AND journey_id = ?',
  )
    .bind(expenseId, journeyId)
    .first<ExpenseRow>();
  if (!existing) {
    throw new ApiError('账单记录不存在', 404);
  }
  if (Number(existing.is_private) === 1 && existing.created_by !== access.actorUserId) {
    throw new ApiError('账单记录不存在', 404);
  }

  // P1-26: Only expense creator, journey owner, or site admin may modify an expense
  const isCreator = existing.created_by === access.actorUserId;
  const canModify = isCreator || canPublishOrDeleteJourney(ctx, access.ownerId);
  if (!canModify) {
    await writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'trips',
        message: 'Unauthorized expense modification blocked (not creator/owner/admin)',
        path: c.req.path,
        method: c.req.method,
        status: 403,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { journeyId, expenseId, actorUserId: access.actorUserId },
      },
      getWaitUntilSafe(c),
    );
    throw new ApiError('仅账单创建者、旅程所有者或管理员可修改此账单', 403);
  }

  const body = await readBoundedJson(c.req.raw, 16384);
  const participants = await fetchTripParticipants(costEnv.DB, journeyId, access.ownerId);
  const allowedMemberIds = buildAllowedTripMemberSet(participants, access);
  const validated = validateAndNormalizeExpenseInput(body, {
    actorUserId: access.actorUserId,
    defaultParticipants: participants.map((p) => p.userId),
    allowedMemberIds,
    existing,
  });

  // P1-26: Only the expense creator may toggle isPrivate / personal visibility
  const prevIsPrivate = Number(existing.is_private) === 1;
  if (validated.isPrivate !== prevIsPrivate && !isCreator) {
    await writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'trips',
        message: 'Unauthorized expense isPrivate toggle blocked (creator-only)',
        path: c.req.path,
        method: c.req.method,
        status: 403,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { journeyId, expenseId, actorUserId: access.actorUserId },
      },
      getWaitUntilSafe(c),
    );
    throw new ApiError('仅账单创建者可切换账单私密状态', 403);
  }

  const currentVersion = Number(existing.version ?? 1);
  let baseVersion: number | null = null;
  if (body.baseVersion !== undefined && body.baseVersion !== null) {
    if (
      typeof body.baseVersion !== 'number' ||
      !Number.isInteger(body.baseVersion) ||
      body.baseVersion < 0
    ) {
      throw new ApiError('版本号 baseVersion 必须为非负整数', 400);
    }
    baseVersion = body.baseVersion;
  }

  const nameMap = await resolveDisplayNames(costEnv.DB, allowedMemberIds);

  const remoteRecord = mapExpenseRow(existing, nameMap);
  const nowIso = new Date().toISOString();
  const proposedRecord: JourneyExpenseRecord = {
    ...remoteRecord,
    payerUserId: validated.payerUserId,
    payerName: nameMap.get(validated.payerUserId) ?? (validated.payerUserId || '站主'),
    category: validated.category,
    title: validated.title,
    amountCents: validated.amountCents,
    currency: validated.currency,
    splitMode: validated.splitMode,
    splits: validated.splits,
    isPrivate: validated.isPrivate,
    spentAt: validated.spentAt,
    note: validated.note,
    version: currentVersion + 1,
    updatedAt: nowIso,
  };

  if (baseVersion !== null && baseVersion < currentVersion) {
    const conflict = await recordExpenseConflict(
      costEnv.DB,
      journeyId,
      expenseId,
      baseVersion,
      access.actorUserId,
      proposedRecord as unknown as Record<string, unknown>,
      remoteRecord as unknown as Record<string, unknown>,
    );
    await writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'trips',
        message: 'Trip expense optimistic-lock version conflict recorded',
        path: c.req.path,
        method: c.req.method,
        status: 409,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { journeyId, expenseId, baseVersion, currentVersion, conflictId: conflict.id },
      },
      getWaitUntilSafe(c),
    );
    return c.json(
      {
        error: '账单记录已被他人更新，已保留双版本冲突待合并',
        currentVersion,
        conflict,
      },
      409,
    );
  }

  if (baseVersion !== null) {
    const updateRes = await costEnv.DB.prepare(
      `UPDATE journey_expenses
       SET payer_user_id = ?, category = ?, title = ?, amount_cents = ?, currency = ?,
           split_mode = ?, splits_json = ?, is_private = ?, spent_at = ?, note = ?,
           version = version + 1, updated_at = ?
       WHERE id = ? AND journey_id = ? AND version = ?`,
    )
      .bind(
        validated.payerUserId,
        validated.category,
        validated.title,
        validated.amountCents,
        validated.currency,
        validated.splitMode,
        JSON.stringify(validated.splits),
        validated.isPrivate ? 1 : 0,
        validated.spentAt,
        validated.note,
        nowIso,
        expenseId,
        journeyId,
        currentVersion,
      )
      .run();

    if (Number(updateRes.meta.changes ?? 0) === 0) {
      const latest = await costEnv.DB.prepare(
        'SELECT * FROM journey_expenses WHERE id = ? AND journey_id = ?',
      )
        .bind(expenseId, journeyId)
        .first<ExpenseRow>();
      if (!latest) throw new ApiError('账单记录不存在', 404);
      const latestRecord = mapExpenseRow(latest, nameMap);
      const conflict = await recordExpenseConflict(
        costEnv.DB,
        journeyId,
        expenseId,
        baseVersion,
        access.actorUserId,
        proposedRecord as unknown as Record<string, unknown>,
        latestRecord as unknown as Record<string, unknown>,
      );
      return c.json(
        {
          error: '账单记录发生并发更新，已保留双版本冲突待合并',
          currentVersion: latestRecord.version,
          conflict,
        },
        409,
      );
    }
  } else {
    await costEnv.DB.prepare(
      `UPDATE journey_expenses
       SET payer_user_id = ?, category = ?, title = ?, amount_cents = ?, currency = ?,
           split_mode = ?, splits_json = ?, is_private = ?, spent_at = ?, note = ?,
           version = version + 1, updated_at = ?
       WHERE id = ? AND journey_id = ?`,
    )
      .bind(
        validated.payerUserId,
        validated.category,
        validated.title,
        validated.amountCents,
        validated.currency,
        validated.splitMode,
        JSON.stringify(validated.splits),
        validated.isPrivate ? 1 : 0,
        validated.spentAt,
        validated.note,
        nowIso,
        expenseId,
        journeyId,
      )
      .run();
  }

  return c.json({ expense: proposedRecord });
});

tripsRoutes.delete('/api/trips/:journeyId/expenses/:expenseId', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));
  const expenseId = id(c.req.param('expenseId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);

  const existing = await costEnv.DB.prepare(
    'SELECT * FROM journey_expenses WHERE id = ? AND journey_id = ?',
  )
    .bind(expenseId, journeyId)
    .first<ExpenseRow>();
  if (!existing) {
    throw new ApiError('账单记录不存在', 404);
  }
  if (Number(existing.is_private) === 1 && existing.created_by !== access.actorUserId) {
    throw new ApiError('账单记录不存在', 404);
  }

  const canDelete =
    existing.created_by === access.actorUserId || canPublishOrDeleteJourney(ctx, access.ownerId);
  if (!canDelete) {
    throw new ApiError('仅消费创建者或旅程所有者可删除此账单', 403);
  }

  await costEnv.DB.prepare('DELETE FROM journey_expenses WHERE id = ? AND journey_id = ?')
    .bind(expenseId, journeyId)
    .run();

  return c.json({ ok: true, id: expenseId });
});

// ============================================================================
// Optimistic-Lock Conflict List & Resolution
// ============================================================================

tripsRoutes.get('/api/trips/:journeyId/conflicts', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));
  const includeResolved = c.req.query('includeResolved') === '1';

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);

  const res = includeResolved
    ? await costEnv.DB.prepare(
        'SELECT * FROM journey_edit_conflicts WHERE journey_id = ? ORDER BY created_at DESC',
      )
        .bind(journeyId)
        .all<ConflictRow>()
    : await costEnv.DB.prepare(
        `SELECT * FROM journey_edit_conflicts
         WHERE journey_id = ? AND resolved_at IS NULL
         ORDER BY created_at DESC`,
      )
        .bind(journeyId)
        .all<ConflictRow>();

  const conflicts = res.results
    .map(mapConflictRow)
    .filter((conf) => {
      if (conf.entityKind !== 'expense') return true;
      const privLocal = conf.localPayload.isPrivate === true;
      const privRemote = conf.remotePayload.isPrivate === true;
      if (privLocal || privRemote) {
        return conf.localUserId === access.actorUserId;
      }
      return true;
    });

  return c.json({ conflicts });
});

tripsRoutes.post('/api/trips/:journeyId/conflicts/:conflictId/resolve', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));
  const conflictId = id(c.req.param('conflictId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);

  const conflictRow = await costEnv.DB.prepare(
    'SELECT * FROM journey_edit_conflicts WHERE id = ? AND journey_id = ?',
  )
    .bind(conflictId, journeyId)
    .first<ConflictRow>();
  if (!conflictRow) {
    throw new ApiError('冲突记录不存在', 404);
  }
  if (conflictRow.resolved_at !== null) {
    throw new ApiError('该冲突已经解决', 409);
  }

  const conflict = mapConflictRow(conflictRow);
  if (
    conflict.entityKind === 'expense' &&
    (conflict.localPayload.isPrivate === true || conflict.remotePayload.isPrivate === true) &&
    conflict.localUserId !== access.actorUserId
  ) {
    throw new ApiError('冲突记录不存在', 404);
  }

  const body = await readBoundedJson(c.req.raw, 262144);
  const rawResolution = body.resolution ?? body.choice;
  if (rawResolution !== 'local' && rawResolution !== 'remote' && rawResolution !== 'merged') {
    throw new ApiError('合并策略必须为 local、remote 或 merged', 400);
  }
  const resolution: 'local' | 'remote' | 'merged' = rawResolution;

  const chosenPayload =
    resolution === 'local'
      ? conflict.localPayload
      : resolution === 'remote'
        ? conflict.remotePayload
        : object(body.mergedPayload ?? body.payload);

  const nowIso = new Date().toISOString();

  // D1 batches roll back on a failed statement. Reject a lost claim or stale
  // business update before any related media references can be changed.
  const requireOneChange = () => costEnv.DB.prepare(
    "SELECT CASE WHEN changes()=1 THEN 1 ELSE json('stale_conflict') END",
  );
  const writes = [
    costEnv.DB.prepare(
      'UPDATE journey_edit_conflicts SET resolved_at=? WHERE id=? AND journey_id=? AND resolved_at IS NULL',
    ).bind(nowIso, conflictId, journeyId),
    requireOneChange(),
  ];
  if (conflict.entityKind === 'expense') {
      const existingExp = await costEnv.DB.prepare(
        'SELECT * FROM journey_expenses WHERE id = ? AND journey_id = ?',
      )
        .bind(conflict.entityId, journeyId)
        .first<ExpenseRow>();
      if (!existingExp) throw new ApiError('账单记录不存在', 404);
        if (Number(existingExp.is_private) === 1 && existingExp.created_by !== access.actorUserId) {
          throw new ApiError('无权修改他人私人账单', 403);
        }
        const isCreator = existingExp.created_by === access.actorUserId;
        if (!isCreator && !canPublishOrDeleteJourney(ctx, access.ownerId)) {
          throw new ApiError('仅账单创建者、旅程所有者或管理员可解决此账单冲突', 403);
        }
      if (resolution !== 'remote') {
        const participants = await fetchTripParticipants(costEnv.DB, journeyId, access.ownerId);
        const allowedMemberIds = buildAllowedTripMemberSet(participants, access);
        const validated = validateAndNormalizeExpenseInput(chosenPayload, {
          actorUserId: access.actorUserId,
          defaultParticipants: participants.map((p) => p.userId),
          allowedMemberIds,
          existing: existingExp,
        });
        if (validated.isPrivate !== (Number(existingExp.is_private) === 1) && !isCreator) {
          throw new ApiError('仅账单创建者可切换账单私密状态', 403);
        }
        writes.push(costEnv.DB.prepare(
          `UPDATE journey_expenses
           SET payer_user_id = ?, category = ?, title = ?, amount_cents = ?, currency = ?,
               split_mode = ?, splits_json = ?, is_private = ?, spent_at = ?, note = ?,
               version = version + 1, updated_at = ?
           WHERE id = ? AND journey_id = ? AND version = ?`,
        )
          .bind(
            validated.payerUserId,
            validated.category,
            validated.title,
            validated.amountCents,
            validated.currency,
            validated.splitMode,
            JSON.stringify(validated.splits),
            validated.isPrivate ? 1 : 0,
            validated.spentAt,
            validated.note,
            nowIso,
            conflict.entityId,
            journeyId,
            conflict.remotePayload.version ?? existingExp.version,
          ), requireOneChange());
      }
  } else if (resolution !== 'remote') {
      // entity_kind === 'stop' (journey document merge)
      const currentJourneyRow = await costEnv.DB.prepare(
        'SELECT id, data, owner_id, version FROM journeys WHERE id = ?',
      )
        .bind(journeyId)
        .first<JourneyRow>();
      if (!currentJourneyRow) {
        throw new ApiError('旅程不存在', 404);
      }
      const currentJourney = JSON.parse(currentJourneyRow.data) as Journey;
      const canPublish = canPublishOrDeleteJourney(ctx, currentJourneyRow.owner_id ?? '');

      const nextTitle =
        chosenPayload.title !== undefined
          ? text(chosenPayload.title, '旅程标题', 120, true)
          : currentJourney.title;
      const nextSubtitle =
        chosenPayload.subtitle !== undefined
          ? text(chosenPayload.subtitle, '旅程副标题', 500, false)
          : currentJourney.subtitle;
      const nextStartDate =
        chosenPayload.startDate !== undefined
          ? date(chosenPayload.startDate, '开始日期', false)!
          : currentJourney.startDate;
      const nextEndDate =
        chosenPayload.endDate !== undefined
          ? date(chosenPayload.endDate, '结束日期', false)!
          : currentJourney.endDate;
      if (nextStartDate.slice(0, 10) > nextEndDate.slice(0, 10)) {
        throw new ApiError('结束日期不能早于开始日期', 400);
      }

      let nextVisibility = currentJourney.visibility;
      if (chosenPayload.visibility !== undefined) {
        if (chosenPayload.visibility !== 'public' && chosenPayload.visibility !== 'private') {
          throw new ApiError('旅程可见性无效', 400);
        }
        if (chosenPayload.visibility !== currentJourney.visibility && !canPublish) {
          throw new ApiError('协作者不能通过冲突合并修改旅程可见性', 403);
        }
        nextVisibility = chosenPayload.visibility;
      }

      let nextStops: Stop[] = currentJourney.stops;
      if (Array.isArray(chosenPayload.stops)) {
        if (chosenPayload.stops.length > 200) {
          throw new ApiError('单段旅程最多包含 200 个站点', 400);
        }
        const seen = new Set<string>();
        nextStops = chosenPayload.stops.map((rawStop) => {
          const s = object(rawStop);
          const stopId = id(s.id);
          if (seen.has(stopId)) throw new ApiError(`存在重复站点标识: ${stopId}`, 400);
          seen.add(stopId);
          const coords = coordinates(s.lat, s.lng, false);
          const mediaIds = Array.isArray(s.mediaIds) ? s.mediaIds.map((m) => id(m)) : [];
          const out: Stop & { elevationM?: number } = {
            id: stopId,
            name: text(s.name, '站点名称', 120, true),
            region: s.region !== undefined ? text(s.region, '地区', 120, false) : '',
            lat: coords.lat!,
            lng: coords.lng!,
            date: date(s.date, '站点日期', false)!,
            note: s.note !== undefined ? text(s.note, '站点手记', 10000, false) : '',
            mediaIds,
          };
          if (
            typeof s.elevationM === 'number' &&
            Number.isFinite(s.elevationM) &&
            s.elevationM > -500 &&
            s.elevationM < 9000
          ) {
            out.elevationM = Math.round(s.elevationM);
          }
          return out;
        });
      }

      const mergedJourney: Journey = {
        ...currentJourney,
        title: nextTitle,
        subtitle: nextSubtitle,
        startDate: nextStartDate,
        endDate: nextEndDate,
        visibility: nextVisibility,
        stops: nextStops,
      };
      const referencedMediaIds = extractJourneyMediaIds(mergedJourney);
      if (referencedMediaIds.length > 0) {
        const existingMediaSet = new Set(extractJourneyMediaIds(currentJourney));
        const mRows = await queryInChunks<{ id: string; owner_id?: string }>(
          costEnv.DB,
          referencedMediaIds,
          (chunk, ph) =>
            costEnv.DB
              .prepare(`SELECT id, owner_id FROM media WHERE id IN (${ph})`)
              .bind(...chunk),
        );
        const ownerById = new Map<string, string>(mRows.map((r) => [r.id, r.owner_id ?? '']));
        for (const mid of referencedMediaIds) {
          if (!ownerById.has(mid)) {
            throw new ApiError(`合并结果引用的影像不存在: ${mid}`, 404);
          }
          if (
            !isSiteAdmin(ctx) &&
            !existingMediaSet.has(mid) &&
            !isOwnerOrAdmin(ctx, ownerById.get(mid) ?? '')
          ) {
            throw new ApiError(`合并结果无权引用他人私有影像: ${mid}`, 403);
          }
        }
      }

      writes.push(
        costEnv.DB.prepare('UPDATE journeys SET data = ?, version = version + 1 WHERE id = ? AND version = ?').bind(
          JSON.stringify(mergedJourney),
          journeyId,
          conflict.remotePayload.version ?? currentJourneyRow.version,
        ),
        requireOneChange(),
        ...buildSyncJourneyMediaStatements(costEnv.DB, journeyId, referencedMediaIds),
      );
  }

  try {
    await costEnv.DB.batch(writes);
  } catch (err) {
    if (/malformed JSON|stale_conflict/i.test(String(err))) {
      throw new ApiError('冲突已解决或云端版本已变化，请刷新后重试', 409);
    }
    throw err;
  }
  if (conflict.entityKind === 'stop' && resolution !== 'remote') {
    await bumpLibraryVersion(costEnv.DB);
  }

  return c.json({
    ok: true,
    resolution,
    conflict: {
      ...conflict,
      resolvedAt: nowIso,
    },
  });
});

// ============================================================================
// Revisit Links (`media_revisit_links`)
// ============================================================================

function mapRevisitRow(row: RevisitLinkRow): MediaRevisitLinkRecord {
  return {
    id: row.id,
    stopId: row.stop_id,
    journeyId: row.journey_id,
    mediaAId: row.media_a_id,
    mediaBId: row.media_b_id,
    ownerUserId: row.owner_user_id ?? '',
    note: row.note || '',
    createdAt: row.created_at,
  };
}

tripsRoutes.get('/api/trips/:journeyId/revisits', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));
  const rawShare = c.req.query('share')?.trim() || '';
  const shareParam = SHARE_TOKEN_RE.test(rawShare) ? rawShare : '';

  const journeyRow = await costEnv.DB.prepare('SELECT id, data, owner_id FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<JourneyRow>();
  if (!journeyRow) {
    throw new ApiError('旅程不存在', 404);
  }
  const journey = JSON.parse(journeyRow.data) as Journey;
  const readable = await canReadJourney(costEnv.DB, ctx, journey, journeyRow.owner_id ?? '', shareParam);
  if (!readable) {
    throw new ApiError('旅程不存在', 404);
  }

  const rows = await costEnv.DB.prepare(
    'SELECT * FROM media_revisit_links WHERE journey_id = ? ORDER BY created_at DESC',
  )
    .bind(journeyId)
    .all<RevisitLinkRow>();

  return c.json({
    revisits: rows.results.map(mapRevisitRow),
  });
});

tripsRoutes.post('/api/trips/:journeyId/revisits', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);
  const body = await readBoundedJson(c.req.raw, 8192);

  const stopId = id(body.stopId);
  if (!access.journey.stops.some((s) => s.id === stopId)) {
    throw new ApiError('指定站点不属于该旅程', 404);
  }

  const mediaAId = id(body.mediaAId);
  const mediaBId = id(body.mediaBId);
  if (mediaAId === mediaBId) {
    throw new ApiError('复拍对比必须关联两张不同的照片', 400);
  }
  const note =
    body.note !== undefined && body.note !== null ? text(body.note, '复拍对比说明', 500, false) : '';

  const mediaRows = await costEnv.DB.prepare(
    'SELECT id, owner_id FROM media WHERE id IN (?, ?)',
  )
    .bind(mediaAId, mediaBId)
    .all<{ id: string; owner_id?: string }>();
  if (mediaRows.results.length < 2) {
    throw new ApiError('复拍关联的影像不存在', 404);
  }

  if (!isSiteAdmin(ctx)) {
    const journeyMediaSet = new Set(extractJourneyMediaIds(access.journey));
    for (const mr of mediaRows.results) {
      if (isOwnerOrAdmin(ctx, mr.owner_id ?? '') || journeyMediaSet.has(mr.id)) {
        continue;
      }
      throw new ApiError(`无权关联他人私有影像: ${mr.id}`, 403);
    }
  }

  const linkId = `rev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  const linkOwnerId = access.isAdmin ? '' : access.actorUserId;

  await costEnv.DB.prepare(
    `INSERT INTO media_revisit_links
       (id, stop_id, journey_id, media_a_id, media_b_id, owner_user_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(linkId, stopId, journeyId, mediaAId, mediaBId, linkOwnerId, note, createdAt)
    .run();

  const revisit: MediaRevisitLinkRecord = {
    id: linkId,
    stopId,
    journeyId,
    mediaAId,
    mediaBId,
    ownerUserId: linkOwnerId,
    note,
    createdAt,
  };

  return c.json({ revisit }, 201);
});

tripsRoutes.delete('/api/trips/:journeyId/revisits/:linkId', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('journeyId'));
  const linkId = id(c.req.param('linkId'));

  const access = await requireTripEditAccess(costEnv.DB, ctx, journeyId);

  const existing = await costEnv.DB.prepare(
    'SELECT * FROM media_revisit_links WHERE id = ? AND journey_id = ?',
  )
    .bind(linkId, journeyId)
    .first<RevisitLinkRow>();
  if (!existing) {
    throw new ApiError('复拍关联记录不存在', 404);
  }

  const canDelete =
    isOwnerOrAdmin(ctx, existing.owner_user_id ?? '') ||
    canPublishOrDeleteJourney(ctx, access.ownerId);
  if (!canDelete) {
    throw new ApiError('仅创建者或旅程所有者可删除复拍记录', 403);
  }

  await costEnv.DB.prepare('DELETE FROM media_revisit_links WHERE id = ? AND journey_id = ?')
    .bind(linkId, journeyId)
    .run();

  return c.json({ ok: true, id: linkId });
});

// ============================================================================
// Travel Passport Aggregation (`GET /api/passport`)
// ============================================================================

function extractAuthenticElevationM(source: unknown): number | null {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const obj = source as Record<string, unknown>;
  for (const key of ['elevationM', 'altitudeM', 'elevation', 'gpsAltitude']) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > -500 && val < 9000) {
      return Math.round(val);
    }
  }
  return null;
}

function collectJourneyDateDays(startDate: string, endDate: string, outDays: Set<string>): void {
  const startDay = startDate.slice(0, 10);
  const endDay = endDate.slice(0, 10);
  const startMs = Date.parse(`${startDay}T00:00:00Z`);
  const endMs = Date.parse(`${endDay}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    if (startDay) outDays.add(startDay);
    return;
  }
  const spanDays = Math.min(366, Math.floor((endMs - startMs) / 86_400_000) + 1);
  for (let i = 0; i < spanDays; i += 1) {
    outDays.add(new Date(startMs + i * 86_400_000).toISOString().slice(0, 10));
  }
}

tripsRoutes.get('/api/passport', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const isAdmin = isSiteAdmin(ctx);
  const activeUser = !isAdmin && ctx.user && ctx.user.status === 'active' ? ctx.user : null;

  const rawHomeLat = c.req.query('homeLat');
  const rawHomeLng = c.req.query('homeLng');
  let homeAnchor: { lat: number; lng: number } | null = null;
  if (rawHomeLat !== undefined && rawHomeLng !== undefined && rawHomeLat !== '' && rawHomeLng !== '') {
    const lat = Number(rawHomeLat);
    const lng = Number(rawHomeLng);
    if (isValidCoord(lat, lng)) {
      homeAnchor = { lat, lng };
    }
  }

  let accessibleJourneys: Journey[] = [];

  if (isAdmin) {
    const rows = await costEnv.DB.prepare('SELECT data FROM journeys ORDER BY rowid DESC').all<{
      data: string;
    }>();
    accessibleJourneys = rows.results.map((r) => JSON.parse(r.data) as Journey);
  } else if (activeUser) {
    const nowIso = new Date().toISOString();
    const [memberRows, journeyRows] = await Promise.all([
      costEnv.DB.prepare(
        `SELECT resource_id FROM resource_members
         WHERE resource_kind = 'journey'
           AND user_id = ?
           AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)`,
      )
        .bind(activeUser.id, nowIso)
        .all<{ resource_id: string }>(),
      costEnv.DB.prepare('SELECT id, data, owner_id FROM journeys ORDER BY rowid DESC').all<JourneyRow>(),
    ]);
    const memberSet = new Set(memberRows.results.map((r) => r.resource_id));
    for (const r of journeyRows.results) {
      const parsed = JSON.parse(r.data) as Journey;
      const ownerId = r.owner_id ?? '';
      if (
        (ownerId !== '' && ownerId === activeUser.id) ||
        parsed.visibility === 'public' ||
        memberSet.has(parsed.id)
      ) {
        accessibleJourneys.push(parsed);
      }
    }
  } else {
    const rows = await costEnv.DB.prepare(
      "SELECT data FROM journeys WHERE json_extract(data, '$.visibility') = 'public' ORDER BY rowid DESC",
    ).all<{ data: string }>();
    accessibleJourneys = rows.results.map((r) => JSON.parse(r.data) as Journey);
  }

  accessibleJourneys.sort((a, b) => a.startDate.localeCompare(b.startDate));

  const accessibleJourneyMap = new Map<string, Journey>();
  const uniquePhotoIds = new Set<string>();
  const travelDays = new Set<string>();
  const regionMap = new Map<
    string,
    { name: string; journeyIds: Set<string>; stopCount: number; firstVisited: string }
  >();
  const cityStamps: TravelPassportSummary['cityStamps'] = [];
  const stopMapByJourney = new Map<string, Map<string, Stop>>();

  let totalStops = 0;
  let totalDistanceRaw = 0;
  let highestElevationM: number | null = null;
  let highestElevationStopName: string | null = null;

  for (const journey of accessibleJourneys) {
    accessibleJourneyMap.set(journey.id, journey);
    collectJourneyDateDays(journey.startDate, journey.endDate, travelDays);

    if (journey.coverId) uniquePhotoIds.add(journey.coverId);

    const stopMap = new Map<string, Stop>();
    stopMapByJourney.set(journey.id, stopMap);

    const validStops: Stop[] = [];
    for (const stop of journey.stops ?? []) {
      totalStops += 1;
      stopMap.set(stop.id, stop);

      for (const mid of stop.mediaIds ?? []) {
        if (mid) uniquePhotoIds.add(mid);
      }

      const stopElev = extractAuthenticElevationM(stop);
      if (stopElev !== null && (highestElevationM === null || stopElev > highestElevationM)) {
        highestElevationM = stopElev;
        highestElevationStopName = stop.name;
      }

      const regionName = (stop.region || '').trim();
      if (regionName) {
        let reg = regionMap.get(regionName);
        if (!reg) {
          reg = {
            name: regionName,
            journeyIds: new Set<string>(),
            stopCount: 0,
            firstVisited: stop.date || journey.startDate,
          };
          regionMap.set(regionName, reg);
        }
        reg.journeyIds.add(journey.id);
        reg.stopCount += 1;
        const visitDate = stop.date || journey.startDate;
        if (visitDate && visitDate < reg.firstVisited) {
          reg.firstVisited = visitDate;
        }
      }

      if (isValidCoord(stop.lat, stop.lng)) {
        validStops.push(stop);
        cityStamps.push({
          name: stop.name,
          region: regionName,
          date: stop.date || journey.startDate,
          journeyId: journey.id,
          lat: stop.lat,
          lng: stop.lng,
        });
      }
    }

    for (let i = 0; i < validStops.length - 1; i += 1) {
      totalDistanceRaw += haversineKm(validStops[i]!, validStops[i + 1]!);
    }
  }

  cityStamps.sort((a, b) => a.date.localeCompare(b.date));

  const anchor =
    homeAnchor ?? (cityStamps.length > 0 ? { lat: cityStamps[0]!.lat, lng: cityStamps[0]!.lng } : null);
  let farthestDistanceKm = 0;
  let farthestStopName: string | null = null;
  if (anchor && (homeAnchor !== null || cityStamps.length > 1)) {
    for (const stamp of cityStamps) {
      const dist = haversineKm(anchor, stamp);
      if (dist > farthestDistanceKm) {
        farthestDistanceKm = dist;
        farthestStopName = stamp.name;
      }
    }
  }

  // Load media records for authentic EXIF elevation inspection & revisit link resolution
  const mediaById = new Map<string, Media>();
  const revisitRows: RevisitLinkRow[] = [];

  if (accessibleJourneyMap.size > 0) {
    const journeyIds = [...accessibleJourneyMap.keys()];
    const revRows = await queryInChunks<RevisitLinkRow>(costEnv.DB, journeyIds, (chunk, ph) =>
      costEnv.DB
        .prepare(`SELECT * FROM media_revisit_links WHERE journey_id IN (${ph})`)
        .bind(...chunk),
    );
    revRows.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    revisitRows.push(...revRows);
    for (const rev of revRows) {
      uniquePhotoIds.add(rev.media_a_id);
      uniquePhotoIds.add(rev.media_b_id);
    }
  }

  if (uniquePhotoIds.size > 0) {
    const photoIds = [...uniquePhotoIds];
    const mRows = await queryInChunks<{ id: string; data: string }>(
      costEnv.DB,
      photoIds,
      (chunk, ph) =>
        costEnv.DB.prepare(`SELECT id, data FROM media WHERE id IN (${ph})`).bind(...chunk),
    );
    for (const mr of mRows) {
      try {
        mediaById.set(mr.id, JSON.parse(mr.data) as Media);
      } catch {
        /* ignore */
      }
    }

    // Check explicit authentic elevation metadata on media items referenced in accessible stops
    for (const journey of accessibleJourneys) {
      for (const stop of journey.stops ?? []) {
        for (const mid of stop.mediaIds ?? []) {
          const m = mediaById.get(mid);
          if (!m) continue;
          const elev = extractAuthenticElevationM(m) ?? extractAuthenticElevationM(m.exif);
          if (elev !== null && (highestElevationM === null || elev > highestElevationM)) {
            highestElevationM = elev;
            highestElevationStopName = stop.name;
          }
        }
      }
    }
  }

  const revisits: TravelPassportSummary['revisits'] = [];
  for (const rev of revisitRows) {
    const mediaA = mediaById.get(rev.media_a_id);
    const mediaB = mediaById.get(rev.media_b_id);
    if (!mediaA || !mediaB) continue;

    // Order chronologically when both have authentic takenAt timestamps
    let before = mediaA;
    let after = mediaB;
    if (mediaA.takenAt && mediaB.takenAt && mediaA.takenAt > mediaB.takenAt) {
      before = mediaB;
      after = mediaA;
    }

    const stopName = stopMapByJourney.get(rev.journey_id)?.get(rev.stop_id)?.name ?? '';
    revisits.push({
      linkId: rev.id,
      stopName,
      journeyId: rev.journey_id,
      beforeMediaId: before.id,
      beforeDate: before.takenAt ?? null,
      beforePreview: `/api/files/${before.id}?variant=preview`,
      afterMediaId: after.id,
      afterDate: after.takenAt ?? null,
      afterPreview: `/api/files/${after.id}?variant=preview`,
      note: rev.note || '',
    });
  }

  const regions = [...regionMap.values()]
    .map((r) => ({
      name: r.name,
      journeyCount: r.journeyIds.size,
      stopCount: r.stopCount,
      firstVisited: r.firstVisited,
    }))
    .sort((a, b) => b.stopCount - a.stopCount || a.firstVisited.localeCompare(b.firstVisited));

  const summary: TravelPassportSummary = {
    totalJourneys: accessibleJourneys.length,
    totalStops,
    totalPhotos: uniquePhotoIds.size,
    totalTravelDays: travelDays.size,
    totalDistanceKm: Math.round(totalDistanceRaw * 10) / 10,
    farthestDistanceKm: Math.round(farthestDistanceKm * 10) / 10,
    farthestStopName,
    highestElevationM,
    highestElevationStopName,
    regions,
    cityStamps,
    revisits,
  };

  return c.json(summary);
});
