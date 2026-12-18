import type { DiskWriter } from './multi-range-download';
import { logClientEvent } from './logger';

export const OPFS_TURBO_DIR = 'lvtushouji-turbo';
const OPFS_ORPHAN_MAX_AGE_MS = 30 * 60_000;

interface OpfsFileHandle {
  getFile: () => Promise<File>;
}

interface OpfsDirectoryHandle {
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<OpfsDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<OpfsFileHandle>;
  removeEntry: (name: string) => Promise<void>;
  keys?: () => AsyncIterable<string>;
}

type StorageWithOpfs = {
  getDirectory?: () => Promise<OpfsDirectoryHandle>;
};

type WorkerReply = { id: number; ok: true } | { id: number; ok: false; error: string; name?: string };

export class OpfsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpfsUnavailableError';
  }
}

export class OpfsQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpfsQuotaError';
  }
}

const OPFS_UNAVAILABLE_ERROR_NAMES = new Set([
  'NotSupportedError',
  'SecurityError',
  'NotAllowedError',
  'UnknownError',
  'InvalidStateError',
]);

export function mapOpfsWorkerFailure(name: string | undefined, error: string | undefined): Error {
  if (name === 'QuotaExceededError') {
    return new OpfsQuotaError('设备存储空间已满，无法继续写入沙盒缓存，请改点普通「下载」');
  }
  if (name && OPFS_UNAVAILABLE_ERROR_NAMES.has(name)) {
    return new OpfsUnavailableError(error || '当前处于无痕模式或沙盒存储不可用');
  }
  return new Error(error || 'OPFS 写入失败');
}

export function supportsOpfsWorkerStreaming(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (!window.isSecureContext) return false;
  if (typeof Worker !== 'function') return false;
  const storage = navigator.storage as unknown as StorageWithOpfs | undefined;
  return Boolean(storage && typeof storage.getDirectory === 'function');
}

/**
 * Checks whether browser storage quota has enough room for OPFS writing plus
 * the final system save export (~2.1x file size safety margin).
 */
export async function checkOpfsQuota(requiredBytes: number): Promise<void> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== 'function' ||
    !Number.isFinite(requiredBytes) ||
    requiredBytes <= 0
  ) {
    return;
  }
  try {
    const est = await navigator.storage.estimate();
    const quota = typeof est.quota === 'number' ? est.quota : 0;
    const usage = typeof est.usage === 'number' ? est.usage : 0;
    if (quota <= 0) return;
    const freeBytes = Math.max(0, quota - usage);
    // Require ~2.1x space so both the temporary OPFS copy and the exported Downloads copy fit safely
    const neededBytes = Math.ceil(requiredBytes * 2.1);
    if (freeBytes < neededBytes) {
      const needMb = Math.ceil(neededBytes / (1024 * 1024));
      const freeMb = Math.floor(freeBytes / (1024 * 1024));
      throw new OpfsQuotaError(
        `设备可用浏览器缓存空间不足（约需预留 ${needMb} MB，当前剩余约 ${freeMb} MB），请清理空间或改点普通「下载」`,
      );
    }
  } catch (err) {
    if (err instanceof OpfsQuotaError) throw err;
    /* Ignore non-standard estimate() failures and let OPFS write proceed */
  }
}

export interface OpfsWriterSession {
  writer: DiskWriter;
  getBlob: () => Blob | null;
  cleanup: () => Promise<void>;
}

/**
 * Creates a Worker-backed OPFS disk writer that streams multi-range chunks directly
 * to device flash storage (~20 MB RAM footprint) and exposes a zero-copy disk-backed
 * Blob view (`application/octet-stream`) when closed.
 */
export async function createOpfsDiskWriter(expectedBytes: number): Promise<OpfsWriterSession> {
  if (!supportsOpfsWorkerStreaming()) {
    throw new OpfsUnavailableError('当前浏览器不支持 OPFS 沙盒存储');
  }

  await checkOpfsQuota(expectedBytes);

  const storage = navigator.storage as unknown as StorageWithOpfs;
  const tempFileName = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}.bin`;

  let worker: Worker;
  try {
    worker = new Worker(new URL('./opfs-writer.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    throw new OpfsUnavailableError('无法启动 OPFS 写入工作线程');
  }

  let seq = 0;
  let assembledBlob: Blob | null = null;
  let terminated = false;
  const pending = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();

  const failAllPending = (err: Error) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  const terminateWorker = (reason?: Error) => {
    if (terminated) return;
    terminated = true;
    try {
      worker.terminate();
    } catch {
      /* ignore */
    }
    failAllPending(reason ?? new Error('OPFS 写入已终止'));
  };

  worker.onmessage = (event: MessageEvent<WorkerReply>) => {
    const reply = event.data;
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);
    if (reply.ok) {
      entry.resolve();
    } else {
      entry.reject(mapOpfsWorkerFailure(reply.name, reply.error));
    }
  };

  worker.onerror = () => {
    logClientEvent('warn', 'download', 'OPFS 写入工作线程异常中断，已终止并触发降级', {
      meta: { expectedBytes },
    });
    terminateWorker(new OpfsUnavailableError('OPFS 写入工作线程异常中断'));
  };

  worker.onmessageerror = () => {
    logClientEvent('warn', 'download', 'OPFS 写入线程消息反序列化失败，已终止', {
      meta: { expectedBytes },
    });
    terminateWorker(new OpfsUnavailableError('OPFS 写入线程消息反序列化失败'));
  };

  const send = (payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<void> => {
    if (terminated) return Promise.reject(new Error('OPFS 写入线程已结束'));
    const id = ++seq;
    return new Promise<void>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ ...payload, id }, transfer);
      } catch (err) {
        pending.delete(id);
        reject(err instanceof Error ? err : new Error('无法向 OPFS 线程发送分片'));
      }
    });
  };

  const cleanup = async (): Promise<void> => {
    assembledBlob = null;
    try {
      const root = await storage.getDirectory!();
      const dir = await root.getDirectoryHandle(OPFS_TURBO_DIR, { create: false });
      await dir.removeEntry(tempFileName);
    } catch {
      /* File or directory already cleaned */
    }
  };

  try {
    await send({ type: 'init', dirName: OPFS_TURBO_DIR, fileName: tempFileName });
  } catch (err) {
    terminateWorker();
    await cleanup();
    throw err;
  }

  const writer: DiskWriter = {
    async write(position, data) {
      // Zero-copy transfer when buffer matches chunk slice exactly
      const isExactBuffer =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
      const buf = isExactBuffer
        ? (data.buffer as ArrayBuffer)
        : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
      await send({ type: 'write', position, buffer: buf }, [buf]);
    },
    async close() {
      try {
        await send({ type: 'close' });
      } finally {
        terminateWorker();
      }
      const root = await storage.getDirectory!();
      const dir = await root.getDirectoryHandle(OPFS_TURBO_DIR, { create: false });
      const fileHandle = await dir.getFileHandle(tempFileName, { create: false });
      const diskFile = await fileHandle.getFile();
      // Disk-backed Blob slice with zero RAM copy and forced octet-stream MIME so iOS Safari
      // always downloads instead of opening an inline media player.
      assembledBlob = diskFile.slice(0, diskFile.size, 'application/octet-stream');
    },
    async abort() {
      try {
        if (!terminated) {
          await send({ type: 'abort' }).catch(() => {});
        }
      } finally {
        terminateWorker();
        await cleanup();
      }
    },
  };

  return {
    writer,
    getBlob: () => assembledBlob,
    cleanup,
  };
}

/**
 * Lazily sweeps orphaned temporary OPFS turbo files left behind by closed tabs
 * or interrupted downloads so device storage never accumulates stale chunks.
 */
export async function sweepStaleOpfsTurboFiles(
  maxAgeMs = OPFS_ORPHAN_MAX_AGE_MS,
): Promise<number> {
  if (!supportsOpfsWorkerStreaming()) return 0;
  try {
    const storage = navigator.storage as unknown as StorageWithOpfs;
    const root = await storage.getDirectory!();
    const dir = await root.getDirectoryHandle(OPFS_TURBO_DIR, { create: false });
    if (typeof dir.keys !== 'function') return 0;
    const now = Date.now();
    let removed = 0;
    for await (const name of dir.keys()) {
      const m = /^dl_(\d+)_/.exec(name);
      const createdAt = m ? Number(m[1]) : 0;
      if (!createdAt || now - createdAt >= maxAgeMs) {
        await dir.removeEntry(name).catch(() => {});
        removed += 1;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}
