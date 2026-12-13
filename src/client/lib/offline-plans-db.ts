import type { ShootPlanRecord, ShootPlanReport } from '../../shared/v70-contracts';

const DB_NAME = 'lvtushouji-offline-plans-v1';
const DB_VERSION = 1;
const STORE_NAME = 'plans';

export interface OfflineShootPlanInput extends ShootPlanRecord {
  /**
   * Privacy guard: private shoot locations are NEVER cached offline automatically.
   * Callers MUST pass explicit `optInOffline: true` after user confirmation.
   */
  optInOffline?: boolean;
  report?: ShootPlanReport | null;
}

export interface OfflineShootPlanRecord extends ShootPlanRecord {
  storageKey: string;
  optInOffline: true;
  cachedAt: string;
  report?: ShootPlanReport | null;
}

type StoredPlanEntry = OfflineShootPlanRecord;

const memoryStore = new Map<string, StoredPlanEntry>();

function normalizeUserId(userId: string | null | undefined): string {
  return typeof userId === 'string' ? userId.trim() : '';
}

function normalizePlanId(planId: string | null | undefined): string {
  return typeof planId === 'string' ? planId.trim() : '';
}

export function buildOfflinePlanKey(userId: string, planId: string): string {
  const uid = normalizeUserId(userId);
  const pid = normalizePlanId(planId);
  if (!uid || !pid) {
    throw new Error('userId 与 planId 不能为空');
  }
  return `plan:${uid}:${pid}`;
}

function cloneEntry<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function';
  } catch {
    return false;
  }
}

function openPlansDb(): Promise<IDBDatabase | null> {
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

async function idbGetAll(db: IDBDatabase): Promise<StoredPlanEntry[] | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredPlanEntry[]) : []);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(db: IDBDatabase, entry: StoredPlanEntry): Promise<boolean> {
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

/**
 * Persists a single shoot plan into the user's partitioned offline IndexedDB store.
 * Private shoot locations are NEVER auto-cached: returns `false` unless `plan.optInOffline === true`.
 */
export async function saveOfflinePlan(
  userId: string,
  plan: OfflineShootPlanInput,
): Promise<boolean> {
  const uid = normalizeUserId(userId);
  const pid = normalizePlanId(plan?.id);
  if (!uid || !pid) return false;
  if (plan.optInOffline !== true) {
    return false;
  }

  const storageKey = buildOfflinePlanKey(uid, pid);
  const entry: StoredPlanEntry = cloneEntry({
    ...plan,
    id: pid,
    userId: uid,
    storageKey,
    optInOffline: true,
    cachedAt: new Date().toISOString(),
  });

  const db = await openPlansDb();
  if (db) {
    try {
      const ok = await idbPut(db, entry);
      if (ok) {
        memoryStore.set(storageKey, entry);
        return true;
      }
    } finally {
      db.close();
    }
  }

  memoryStore.set(storageKey, entry);
  return true;
}

/**
 * Lists offline plans strictly partitioned to `userId` (`plan:<userId>:*`).
 */
export async function listOfflinePlans(userId: string): Promise<OfflineShootPlanRecord[]> {
  const uid = normalizeUserId(userId);
  if (!uid) return [];
  const prefix = `plan:${uid}:`;

  let allEntries: StoredPlanEntry[] | null = null;
  const db = await openPlansDb();
  if (db) {
    try {
      allEntries = await idbGetAll(db);
    } finally {
      db.close();
    }
  }

  const source = allEntries ?? [...memoryStore.values()];
  return source
    .filter((entry) => entry && entry.userId === uid && entry.storageKey.startsWith(prefix))
    .map((entry) => cloneEntry(entry))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.cachedAt.localeCompare(a.cachedAt));
}

/**
 * Removes a single offline plan for `userId`.
 */
export async function removeOfflinePlan(userId: string, planId: string): Promise<boolean> {
  const uid = normalizeUserId(userId);
  const pid = normalizePlanId(planId);
  if (!uid || !pid) return false;
  const storageKey = buildOfflinePlanKey(uid, pid);

  let existed = memoryStore.delete(storageKey);
  const db = await openPlansDb();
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
 * Clears all offline cached shoot plans belonging to `userId`.
 */
export async function clearOfflinePlansForUser(userId: string): Promise<number> {
  const uid = normalizeUserId(userId);
  if (!uid) return 0;
  const prefix = `plan:${uid}:`;
  const keysToDelete = new Set<string>();

  for (const key of memoryStore.keys()) {
    if (key.startsWith(prefix)) {
      keysToDelete.add(key);
      memoryStore.delete(key);
    }
  }

  const db = await openPlansDb();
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
 * Purges offline plans belonging to any user other than `activeUserId`.
 * Pass `null` on logout to wipe ALL cached offline plans across all accounts.
 */
export async function purgeOtherUsersOfflinePlans(activeUserId: string | null): Promise<number> {
  const keepUid = normalizeUserId(activeUserId);
  const keepPrefix = keepUid ? `plan:${keepUid}:` : '';
  const keysToDelete = new Set<string>();

  const shouldPurge = (entryKey: string, entryUserId?: string): boolean => {
    if (!keepUid) return true;
    if (entryUserId !== keepUid) return true;
    return !entryKey.startsWith(keepPrefix);
  };

  for (const [key, entry] of memoryStore.entries()) {
    if (shouldPurge(key, entry.userId)) {
      keysToDelete.add(key);
      memoryStore.delete(key);
    }
  }

  const db = await openPlansDb();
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
