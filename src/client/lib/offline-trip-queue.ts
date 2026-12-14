import type { JourneyEditConflictRecord } from '../../shared/v70-contracts';
import { apiFetch } from './api';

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
}

const memoryQueue = new Map<string, OfflineTripEditRecord>();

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

async function saveRecord(entry: OfflineTripEditRecord): Promise<void> {
  const cloned = cloneRecord(entry);
  memoryQueue.set(cloned.storageKey, cloned);
  const db = await openQueueDb();
  if (db) {
    try {
      await idbPut(db, cloned);
    } finally {
      db.close();
    }
  }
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

  await saveRecord(record);
  return cloneRecord(record);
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

  let allEntries: OfflineTripEditRecord[] | null = null;
  const db = await openQueueDb();
  if (db) {
    try {
      allEntries = await idbGetAll(db);
    } finally {
      db.close();
    }
  }

  const source = allEntries ?? [...memoryQueue.values()];
  return source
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

/**
 * Replays pending offline edits for `userId` in FIFO order.
 * - `2xx`: removes the edit from the queue.
 * - `409`: NEVER silently overwrites — preserves the edit as `status: 'conflict'` with dual-version payload!
 * - Other `4xx`: marks `status: 'failed'` and preserves error message for visibility.
 * - `5xx` or network exception: keeps `status: 'pending'` for future retry.
 */
export async function replayOfflineQueue(
  userId: string,
  fetcher: OfflineQueueFetcher = (url, init) => apiFetch(url, init),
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

  const pendingEdits = await listOfflineEdits(uid, { status: 'pending' });
  const appliedIds: string[] = [];
  const conflicts: OfflineTripEditRecord[] = [];
  const failed: OfflineTripEditRecord[] = [];
  const deferred: OfflineTripEditRecord[] = [];

  for (const edit of pendingEdits) {
    const requestBody =
      edit.method === 'DELETE'
        ? undefined
        : JSON.stringify({
            ...edit.payload,
            baseVersion: edit.baseVersion,
          });

    let res: Response;
    try {
      res = await fetcher(edit.endpoint, {
        method: edit.method,
        headers:
          requestBody !== undefined
            ? { 'Content-Type': 'application/json; charset=utf-8' }
            : undefined,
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

    if (res.ok) {
      await deleteRecordByKey(edit.storageKey);
      appliedIds.push(edit.id);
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

  const remaining = await listOfflineEdits(uid);
  return {
    applied: appliedIds.length,
    appliedIds,
    conflicts,
    failed,
    deferred,
    remaining,
  };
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
