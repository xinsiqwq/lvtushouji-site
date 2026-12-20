import type { JourneyEditConflictRecord } from '../../shared/v70-contracts';
import { apiFetch } from './api';
import { logClientEvent } from './logger';

const DB_NAME = 'lvtushouji-offline-trip-queue-v1';
const DB_VERSION = 1;
const STORE_NAME = 'trip_edits';

export type OfflineTripEditEntityKind = 'stop' | 'expense';
export type OfflineTripEditStatus = 'pending' | 'conflict' | 'failed';

export interface EnqueueOfflineEditInput {
  id?: string;
  journeyId: string;
  entityKind: OfflineTripEditEntityKind;
  entityId: string;
  baseVersion: number;
  method?: 'PATCH' | 'POST' | 'DELETE';
  endpoint?: string;
  payload: Record<string, unknown>;
}

export interface OfflineTripEditRecord {
  storageKey: string;
  id: string;
  userId: string;
  journeyId: string;
  entityKind: OfflineTripEditEntityKind;
  entityId: string;
  baseVersion: number;
  method: 'PATCH' | 'POST' | 'DELETE';
  endpoint: string;
  payload: Record<string, unknown>;
  status: OfflineTripEditStatus;
  conflict: JourneyEditConflictRecord | null;
  lastError: string | null;
  /** True when IndexedDB write failed and this edit is only held in current-tab memory. */
  memoryOnly?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type OfflineQueueFetcher = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export interface OfflineQueueReplayResult {
  applied: number;
  appliedIds: string[];
  conflicts: OfflineTripEditRecord[];
  failed: OfflineTripEditRecord[];
  deferred: OfflineTripEditRecord[];
  remaining: OfflineTripEditRecord[];
  authRequired?: boolean;
}

const memoryQueue = new Map<string, OfflineTripEditRecord>();
const inflightReplayByUser = new Map<string, Promise<OfflineQueueReplayResult>>();
let lastQueuePersistenceMemoryOnly = false;

export function isOfflineQueueMemoryOnly(): boolean {
  return lastQueuePersistenceMemoryOnly;
}

function normalizeText(val: string | null | undefined): string {
  return typeof val === 'string' ? val.trim() : '';
}

export function buildOfflineEditKey(userId: string, editId: string): string {
  const uid = normalizeText(userId);
  const eid = normalizeText(editId);
  if (!uid || !eid) {
    throw new Error('userId 与 editId 不能为空');
  }
  return `edit:${uid}:${eid}`;
}

function cloneRecord<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function defaultEndpointForEdit(
  journeyId: string,
  entityKind: OfflineTripEditEntityKind,
  entityId: string,
): string {
  if (entityKind === 'expense') {
    return `/api/trips/${encodeURIComponent(journeyId)}/expenses/${encodeURIComponent(entityId)}`;
  }
  return `/api/journeys/${encodeURIComponent(journeyId)}`;
}

function generateEditId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `oq_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `oq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function';
  } catch {
    return false;
  }
}

function openQueueDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'storageKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAll(db: IDBDatabase): Promise<OfflineTripEditRecord[] | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () =>
        resolve(Array.isArray(req.result) ? (req.result as OfflineTripEditRecord[]) : []);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(db: IDBDatabase, entry: OfflineTripEditRecord): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDeleteKeys(db: IDBDatabase, keys: readonly string[]): Promise<boolean> {
  if (keys.length === 0) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function saveRecord(entry: OfflineTripEditRecord): Promise<{ persistedToIdb: boolean }> {
  const cloned = cloneRecord(entry);
  let persistedToIdb = false;
  const db = await openQueueDb();
  if (db) {
    try {
      persistedToIdb = await idbPut(db, { ...cloned, memoryOnly: false });
    } finally {
      db.close();
    }
  }
  lastQueuePersistenceMemoryOnly = !persistedToIdb;
  cloned.memoryOnly = !persistedToIdb;
  memoryQueue.set(cloned.storageKey, cloned);
  return { persistedToIdb };
}

async function deleteRecordByKey(storageKey: string): Promise<boolean> {
  let existed = memoryQueue.delete(storageKey);
  const db = await openQueueDb();
  if (db) {
    try {
      const all = await idbGetAll(db);
      if (all && all.some((item) => item.storageKey === storageKey)) {
        existed = true;
      }
      await idbDeleteKeys(db, [storageKey]);
    } finally {
      db.close();
    }
  }
  return existed;
}

/**
 * Enqueues a per-user offline trip mutation (`stop` or `expense`) carrying its optimistic-lock `baseVersion`.
 */
export async function enqueueOfflineEdit(
  userId: string,
  input: EnqueueOfflineEditInput,
): Promise<OfflineTripEditRecord> {
  const uid = normalizeText(userId);
  const journeyId = normalizeText(input.journeyId);
  const entityId = normalizeText(input.entityId);
  if (!uid || !journeyId || !entityId) {
    throw new Error('离线编辑队列需要有效的 userId、journeyId 与 entityId');
  }
  if (input.entityKind !== 'stop' && input.entityKind !== 'expense') {
    throw new Error('离线编辑实体类型必须为 stop 或 expense');
  }
  const baseVersion = Number(input.baseVersion);
  if (!Number.isInteger(baseVersion) || baseVersion < 0) {
    throw new Error('baseVersion 必须为非负整数');
  }

  const editId = normalizeText(input.id) || generateEditId();
  const storageKey = buildOfflineEditKey(uid, editId);
  const nowIso = new Date().toISOString();
  const method = input.method ?? 'PATCH';
  const endpoint =
    normalizeText(input.endpoint) || defaultEndpointForEdit(journeyId, input.entityKind, entityId);

  const record: OfflineTripEditRecord = {
    storageKey,
    id: editId,
    userId: uid,
    journeyId,
    entityKind: input.entityKind,
    entityId,
    baseVersion,
    method,
    endpoint,
    payload: cloneRecord(input.payload),
    status: 'pending',
    conflict: null,
    lastError: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { persistedToIdb } = await saveRecord(record);
  if (!persistedToIdb) {
    logClientEvent('warn', 'offline', 'IndexedDB 不可用，离线行程编辑仅暂存于当前标签页内存', {
      meta: { entityKind: record.entityKind, method: record.method },
    });
  }
  return cloneRecord({ ...record, memoryOnly: !persistedToIdb });
}

/**
 * Lists queued offline trip edits strictly partitioned to `userId` in chronological FIFO order.
 */
export async function listOfflineEdits(
  userId: string,
  filter?: { journeyId?: string; status?: OfflineTripEditStatus },
): Promise<OfflineTripEditRecord[]> {
  const uid = normalizeText(userId);
  if (!uid) return [];
  const prefix = `edit:${uid}:`;

  let idbEntries: OfflineTripEditRecord[] | null = null;
  const db = await openQueueDb();
  if (db) {
    try {
      idbEntries = await idbGetAll(db);
    } finally {
      db.close();
    }
  }

  // Merge IDB entries with memoryQueue by storageKey so memory-only fallback edits
  // (saved when IDB quota/private mode blocked writes) never disappear on list().
  const merged = new Map<string, OfflineTripEditRecord>();
  if (idbEntries) {
    for (const item of idbEntries) {
      if (item && item.storageKey) {
        merged.set(item.storageKey, item);
      }
    }
  }
  for (const [key, item] of memoryQueue.entries()) {
    if (idbEntries === null || item.memoryOnly) merged.set(key, item);
  }

  return [...merged.values()]
    .filter((entry) => {
      if (!entry || entry.userId !== uid || !entry.storageKey.startsWith(prefix)) return false;
      if (filter?.journeyId && entry.journeyId !== filter.journeyId) return false;
      if (filter?.status && entry.status !== filter.status) return false;
      return true;
    })
    .map((entry) => cloneRecord(entry))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export async function removeOfflineEdit(userId: string, editId: string): Promise<boolean> {
  const uid = normalizeText(userId);
  const eid = normalizeText(editId);
  if (!uid || !eid) return false;
  return deleteRecordByKey(buildOfflineEditKey(uid, eid));
}

function extractConflictFromBody(
  edit: OfflineTripEditRecord,
  parsed: unknown,
): { errorMessage: string; conflict: JourneyEditConflictRecord } {
  const obj =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;

  const errorMessage =
    (obj && typeof obj.error === 'string' && obj.error) ||
    '检测到远端版本已变更（409 冲突），已保留本地与云端双版本待人工合并';

  const serverConflict = obj?.conflict;
  if (
    serverConflict &&
    typeof serverConflict === 'object' &&
    !Array.isArray(serverConflict) &&
    typeof (serverConflict as Record<string, unknown>).id === 'string'
  ) {
    return {
      errorMessage,
      conflict: cloneRecord(serverConflict as JourneyEditConflictRecord),
    };
  }

  const remotePayload =
    obj &&
    obj.remotePayload &&
    typeof obj.remotePayload === 'object' &&
    !Array.isArray(obj.remotePayload)
      ? (obj.remotePayload as Record<string, unknown>)
      : obj && obj.current && typeof obj.current === 'object' && !Array.isArray(obj.current)
        ? (obj.current as Record<string, unknown>)
        : {};

  return {
    errorMessage,
    conflict: {
      id: `local_conf_${edit.id}`,
      journeyId: edit.journeyId,
      entityKind: edit.entityKind,
      entityId: edit.entityId,
      baseVersion: edit.baseVersion,
      localUserId: edit.userId,
      localPayload: cloneRecord(edit.payload),
      remotePayload: cloneRecord(remotePayload),
      resolvedAt: null,
      createdAt: new Date().toISOString(),
    },
  };
}

function extractNextVersionFromResponse(parsed: unknown): number | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const candidates: unknown[] = [
    obj.version,
    (obj.expense as Record<string, unknown> | undefined)?.version,
    (obj.journey as Record<string, unknown> | undefined)?.version,
    (obj.stop as Record<string, unknown> | undefined)?.version,
  ];
  for (const val of candidates) {
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
      return val;
    }
  }
  return null;
}

async function withCrossTabLock<T>(lockName: string, fn: () => Promise<T>): Promise<T> {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> };
        })
      : null;
  if (nav?.locks && typeof nav.locks.request === 'function') {
    let started = false;
    try {
      return await nav.locks.request(lockName, () => {
        started = true;
        return fn();
      });
    } catch (error) {
      if (started) throw error;
      /* Fallback to in-process lock if Web Locks unavailable/restricted */
    }
  }
  return fn();
}

/**
 * Replays pending offline edits for `userId` in FIFO order with single-flight + cross-tab Web Locks mutual exclusion.
 * - `2xx`: removes the edit from the queue and advances `baseVersion` on queued follow-up edits to the same entity.
 * - `401`: aborts the replay pass while keeping remaining edits `pending` (never permanently discards on expired session).
 * - `409`: NEVER silently overwrites — preserves the edit as `status: 'conflict'` with dual-version payload!
 * - Other `4xx`: marks `status: 'failed'` and preserves error message for visibility.
 * - `5xx`, `429`, or network exception: keeps `status: 'pending'` for future retry.
 */
export async function replayOfflineQueue(
  userId: string,
  fetcher: OfflineQueueFetcher = (url, init) => apiFetch(url, init),
  scope: { journeyId: string; entityKind: OfflineTripEditEntityKind; retryId?: string } | undefined = undefined,
): Promise<OfflineQueueReplayResult> {
  const uid = normalizeText(userId);
  if (!uid) {
    return {
      applied: 0,
      appliedIds: [],
      conflicts: [],
      failed: [],
      deferred: [],
      remaining: [],
    };
  }

  const replayKey = JSON.stringify([uid, scope?.journeyId, scope?.entityKind, scope?.retryId]);
  const existingReplay = inflightReplayByUser.get(replayKey);
  if (existingReplay) {
    return existingReplay;
  }

  const run = withCrossTabLock(`lvtushouji:offline-replay:${uid}`, async () => {
    const listScope = async () =>
      (await listOfflineEdits(uid, { journeyId: scope?.journeyId }))
        .filter((item) => !scope || item.entityKind === scope.entityKind);
    const entries = await listScope();
    const blocked = new Set<string>();
    const keyFor = (item: OfflineTripEditRecord) =>
      JSON.stringify([item.journeyId, item.entityKind, item.entityId]);
    const pendingEdits = entries.filter((item) =>
      item.status === 'pending' || (item.status === 'failed' && item.id === scope?.retryId));
    const unresolved = new Set(entries.filter((item) =>
      item.status !== 'pending' && item.id !== scope?.retryId).map(keyFor));
    const appliedIds: string[] = [];
    const conflicts: OfflineTripEditRecord[] = [];
    const failed: OfflineTripEditRecord[] = [];
    const deferred: OfflineTripEditRecord[] = [];
    let authRequired = false;

    for (let idx = 0; idx < pendingEdits.length; idx += 1) {
      const edit = pendingEdits[idx]!;
      const key = keyFor(edit);
      if (scope?.retryId && scope.retryId !== edit.id) continue;
      if (blocked.has(key) || unresolved.has(key)) {
        deferred.push(edit);
        continue;
      }
      // Only a successful write unblocks the next edit for this entity.
      blocked.add(key);
      const requestBody =
        edit.method === 'DELETE'
          ? undefined
          : JSON.stringify({
              ...edit.payload,
              baseVersion: edit.baseVersion,
            });

      const reqHeaders: Record<string, string> = {};
      if (requestBody !== undefined) {
        reqHeaders['Content-Type'] = 'application/json; charset=utf-8';
      }
      if (edit.method === 'POST') {
        reqHeaders['Idempotency-Key'] = edit.id;
      }

      let res: Response;
      try {
        res = await fetcher(edit.endpoint, {
          method: edit.method,
          headers: Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
          body: requestBody,
        });
      } catch (err) {
        const updated: OfflineTripEditRecord = {
          ...edit,
          status: 'pending',
          lastError: err instanceof Error ? err.message : '网络不可用，等待重新同步',
          updatedAt: new Date().toISOString(),
        };
        await saveRecord(updated);
        deferred.push(updated);
        continue;
      }

      let parsedBody: unknown = null;
      try {
        const rawText = await res.text();
        if (rawText) {
          parsedBody = JSON.parse(rawText);
        }
      } catch {
        parsedBody = null;
      }

      if (res.ok) {
        await deleteRecordByKey(edit.storageKey);
        appliedIds.push(edit.id);
        blocked.delete(key);

        // Advance `baseVersion` on queued subsequent edits targeting the same entity so
        // multiple offline edits to one expense/stop don't self-conflict on replay.
        if (edit.method === 'PATCH') {
          const nextVersion = extractNextVersionFromResponse(parsedBody);
          if (nextVersion !== null) {
            for (let j = idx + 1; j < pendingEdits.length; j += 1) {
              const followUp = pendingEdits[j]!;
              if (
                followUp.journeyId === edit.journeyId &&
                followUp.entityKind === edit.entityKind &&
                followUp.entityId === edit.entityId &&
                followUp.baseVersion === edit.baseVersion
              ) {
                const rebased: OfflineTripEditRecord = {
                  ...followUp,
                  baseVersion: nextVersion,
                  payload: { ...followUp.payload, baseVersion: nextVersion },
                  updatedAt: new Date().toISOString(),
                };
                pendingEdits[j] = rebased;
                await saveRecord(rebased);
              }
            }
          }
        }
        continue;
      }

      if (res.status === 401) {
        authRequired = true;
        const updated: OfflineTripEditRecord = {
          ...edit,
          status: 'pending',
          lastError: '登录会话已过期，重新登录后可继续同步',
          updatedAt: new Date().toISOString(),
        };
        await saveRecord(updated);
        deferred.push(updated);
        for (let j = idx + 1; j < pendingEdits.length; j += 1) {
          deferred.push(pendingEdits[j]!);
        }
        break;
      }

      if (res.status === 409) {
        const { errorMessage, conflict } = extractConflictFromBody(edit, parsedBody);
        const updated: OfflineTripEditRecord = {
          ...edit,
          status: 'conflict',
          conflict,
          lastError: errorMessage,
          updatedAt: new Date().toISOString(),
        };
        await saveRecord(updated);
        conflicts.push(updated);
        continue;
      }

      const errObj =
        parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)
          ? (parsedBody as Record<string, unknown>)
          : null;
      const errText =
        (errObj && typeof errObj.error === 'string' && errObj.error) || `同步失败 (HTTP ${res.status})`;

      if (res.status >= 500 || res.status === 429) {
        const updated: OfflineTripEditRecord = {
          ...edit,
          status: 'pending',
          lastError: errText,
          updatedAt: new Date().toISOString(),
        };
        await saveRecord(updated);
        deferred.push(updated);
      } else {
        const updated: OfflineTripEditRecord = {
          ...edit,
          status: 'failed',
          lastError: errText,
          updatedAt: new Date().toISOString(),
        };
        await saveRecord(updated);
        failed.push(updated);
      }
    }

    const remaining = await listScope();
    if (pendingEdits.length > 0) {
      logClientEvent(
        conflicts.length > 0 || failed.length > 0 || authRequired ? 'warn' : 'info',
        'offline',
        `离线行程队列回放完成：成功 ${appliedIds.length}，冲突 ${conflicts.length}，失败 ${failed.length}，延后 ${deferred.length}`,
        {
          meta: {
            applied: appliedIds.length,
            conflicts: conflicts.length,
            failed: failed.length,
            deferred: deferred.length,
            authRequired,
          },
        },
      );
    }
    return {
      applied: appliedIds.length,
      appliedIds,
      conflicts,
      failed,
      deferred,
      remaining,
      ...(authRequired ? { authRequired: true } : {}),
    };
  });

  inflightReplayByUser.set(replayKey, run);
  try {
    return await run;
  } finally {
    if (inflightReplayByUser.get(replayKey) === run) {
      inflightReplayByUser.delete(replayKey);
    }
  }
}

/**
 * Clears all queued offline trip edits belonging to `userId`.
 */
export async function clearOfflineQueueForUser(userId: string): Promise<number> {
  const uid = normalizeText(userId);
  if (!uid) return 0;
  const prefix = `edit:${uid}:`;
  const keysToDelete = new Set<string>();

  for (const key of memoryQueue.keys()) {
    if (key.startsWith(prefix)) {
      keysToDelete.add(key);
      memoryQueue.delete(key);
    }
  }

  const db = await openQueueDb();
  if (db) {
    try {
      const all = await idbGetAll(db);
      if (all) {
        for (const item of all) {
          if (item.userId === uid || item.storageKey.startsWith(prefix)) {
            keysToDelete.add(item.storageKey);
          }
        }
      }
      await idbDeleteKeys(db, [...keysToDelete]);
    } finally {
      db.close();
    }
  }

  return keysToDelete.size;
}

/**
 * Purges offline trip edit queues belonging to any user other than `activeUserId`.
 * Pass `null` on logout to wipe ALL queued offline edits across all accounts.
 */
export async function purgeOtherUsersOfflineQueues(activeUserId: string | null): Promise<number> {
  const keepUid = normalizeText(activeUserId);
  const keepPrefix = keepUid ? `edit:${keepUid}:` : '';
  const keysToDelete = new Set<string>();

  const shouldPurge = (entryKey: string, entryUserId?: string): boolean => {
    if (!keepUid) return true;
    if (entryUserId !== keepUid) return true;
    return !entryKey.startsWith(keepPrefix);
  };

  for (const [key, entry] of memoryQueue.entries()) {
    if (shouldPurge(key, entry.userId)) {
      keysToDelete.add(key);
      memoryQueue.delete(key);
    }
  }

  const db = await openQueueDb();
  if (db) {
    try {
      const all = await idbGetAll(db);
      if (all) {
        for (const item of all) {
          if (shouldPurge(item.storageKey, item.userId)) {
            keysToDelete.add(item.storageKey);
          }
        }
      }
      await idbDeleteKeys(db, [...keysToDelete]);
    } finally {
      db.close();
    }
  }

  return keysToDelete.size;
}
