import type { GradeParams, Lut3D } from '../color/grade-types';

const DB_NAME = 'lvtushouji-toolkit-lut-v1';
const DB_VERSION = 1;
const STORE_LUTS = 'luts';
const STORE_RECIPES = 'recipes';

export interface StoredCubeLut {
  id: string;
  name: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  data: Float32Array;
  createdAt: string;
}

export interface StoredGradeRecipe {
  id: string;
  name: string;
  params: GradeParams;
  creativeLutId?: string | null;
  creativeLutStrength?: number;
  createdAt: string;
}

// In-memory fallback for environments without IndexedDB (e.g. private mode / tests)
const memoryLuts = new Map<string, StoredCubeLut>();
const memoryRecipes = new Map<string, StoredGradeRecipe>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_LUTS)) {
          db.createObjectStore(STORE_LUTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_RECIPES)) {
          db.createObjectStore(STORE_RECIPES, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export async function listStoredLuts(): Promise<StoredCubeLut[]> {
  const db = await openDb();
  if (!db) return [...memoryLuts.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  try {
    const tx = db.transaction(STORE_LUTS, 'readonly');
    const all = await txRequest<StoredCubeLut[]>(tx.objectStore(STORE_LUTS).getAll());
    return all
      .map((item) => ({
        ...item,
        data: item.data instanceof Float32Array ? item.data : new Float32Array(item.data),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function saveStoredLut(name: string, lut: Lut3D): Promise<StoredCubeLut> {
  const record: StoredCubeLut = {
    id: `lut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim().slice(0, 64) || lut.title || '自定义 LUT',
    size: lut.size,
    domainMin: [...lut.domainMin] as [number, number, number],
    domainMax: [...lut.domainMax] as [number, number, number],
    data: new Float32Array(lut.data),
    createdAt: new Date().toISOString(),
  };

  const db = await openDb();
  if (!db) {
    memoryLuts.set(record.id, record);
    return record;
  }
  try {
    const tx = db.transaction(STORE_LUTS, 'readwrite');
    await txRequest(tx.objectStore(STORE_LUTS).put(record));
    return record;
  } finally {
    db.close();
  }
}

export async function deleteStoredLut(id: string): Promise<void> {
  memoryLuts.delete(id);
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_LUTS, 'readwrite');
    await txRequest(tx.objectStore(STORE_LUTS).delete(id));
  } finally {
    db.close();
  }
}

export function storedLutToLut3D(record: StoredCubeLut): Lut3D {
  return {
    title: record.name,
    size: record.size,
    domainMin: [...record.domainMin] as [number, number, number],
    domainMax: [...record.domainMax] as [number, number, number],
    data: record.data instanceof Float32Array ? record.data : new Float32Array(record.data),
  };
}

export async function listStoredRecipes(): Promise<StoredGradeRecipe[]> {
  const db = await openDb();
  if (!db) return [...memoryRecipes.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  try {
    const tx = db.transaction(STORE_RECIPES, 'readonly');
    const all = await txRequest<StoredGradeRecipe[]>(tx.objectStore(STORE_RECIPES).getAll());
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function saveStoredRecipe(
  name: string,
  params: GradeParams,
  extra?: { creativeLutId?: string | null; creativeLutStrength?: number },
): Promise<StoredGradeRecipe> {
  const record: StoredGradeRecipe = {
    id: `rcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim().slice(0, 48) || '自定义预设',
    params: JSON.parse(JSON.stringify(params)) as GradeParams,
    creativeLutId: extra?.creativeLutId ?? null,
    creativeLutStrength: extra?.creativeLutStrength ?? 1,
    createdAt: new Date().toISOString(),
  };

  const db = await openDb();
  if (!db) {
    memoryRecipes.set(record.id, record);
    return record;
  }
  try {
    const tx = db.transaction(STORE_RECIPES, 'readwrite');
    await txRequest(tx.objectStore(STORE_RECIPES).put(record));
    return record;
  } finally {
    db.close();
  }
}

export async function deleteStoredRecipe(id: string): Promise<void> {
  memoryRecipes.delete(id);
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_RECIPES, 'readwrite');
    await txRequest(tx.objectStore(STORE_RECIPES).delete(id));
  } finally {
    db.close();
  }
}
