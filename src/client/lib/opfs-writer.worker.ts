/**
 * Dedicated Web Worker that writes multi-range download chunks directly into
 * Origin Private File System (OPFS) via `FileSystemSyncAccessHandle`.
 * Supported by iOS Safari 15.2+, macOS Safari, Firefox 111+, and Android/Desktop Chromium,
 * keeping mobile RAM usage under ~20 MB even for 1–2 GB video downloads.
 */

interface OpfsSyncAccessHandle {
  write: (buffer: ArrayBufferView, options?: { at?: number }) => number;
  truncate: (newSize: number) => void;
  flush: () => void;
  close: () => void;
}

interface OpfsFileHandle {
  createSyncAccessHandle?: () => Promise<OpfsSyncAccessHandle>;
}

interface OpfsDirectoryHandle {
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<OpfsDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<OpfsFileHandle>;
  removeEntry: (name: string) => Promise<void>;
}

type StorageWithOpfs = {
  getDirectory?: () => Promise<OpfsDirectoryHandle>;
};

type WorkerMessage =
  | { type: 'init'; id: number; dirName: string; fileName: string }
  | { type: 'write'; id: number; position: number; buffer: ArrayBuffer }
  | { type: 'close'; id: number }
  | { type: 'abort'; id: number };

type WorkerReply = { id: number; ok: true } | { id: number; ok: false; error: string; name?: string };

interface MinimalWorkerScope {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
  postMessage: (message: WorkerReply) => void;
}

const workerScope = self as unknown as MinimalWorkerScope;

let activeDir: OpfsDirectoryHandle | null = null;
let activeFileName = '';
let activeSyncHandle: OpfsSyncAccessHandle | null = null;
let messageQueue: Promise<void> = Promise.resolve();

function releaseSyncHandle(): void {
  if (!activeSyncHandle) return;
  try {
    activeSyncHandle.close();
  } catch {
    /* ignore double-close */
  }
  activeSyncHandle = null;
}

async function removeTempEntry(): Promise<void> {
  if (!activeDir || !activeFileName) return;
  const dir = activeDir;
  const name = activeFileName;
  activeDir = null;
  activeFileName = '';
  try {
    await dir.removeEntry(name);
  } catch {
    /* Entry may already be removed */
  }
}

async function handleWorkerMessage(msg: WorkerMessage): Promise<void> {
  try {
    if (msg.type === 'init') {
      releaseSyncHandle();
      await removeTempEntry();
      const storage = navigator.storage as unknown as StorageWithOpfs | undefined;
      if (!storage || typeof storage.getDirectory !== 'function') {
        throw new DOMException('当前浏览器不支持 OPFS 沙盒存储', 'NotSupportedError');
      }
      const root = await storage.getDirectory();
      const dir = await root.getDirectoryHandle(msg.dirName, { create: true });
      const fileHandle = await dir.getFileHandle(msg.fileName, { create: true });
      if (typeof fileHandle.createSyncAccessHandle !== 'function') {
        await dir.removeEntry(msg.fileName).catch(() => {});
        throw new DOMException('当前浏览器不支持 OPFS 同步写入句柄', 'NotSupportedError');
      }
      const handle = await fileHandle.createSyncAccessHandle();
      handle.truncate(0);
      activeDir = dir;
      activeFileName = msg.fileName;
      activeSyncHandle = handle;
      workerScope.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'write') {
      if (!activeSyncHandle) {
        throw new Error('OPFS 写入句柄未初始化或已关闭');
      }
      const view = new Uint8Array(msg.buffer);
      const written = activeSyncHandle.write(view, { at: msg.position });
      if (written !== view.byteLength) {
        throw new Error(`OPFS 写入不完整 (${written}/${view.byteLength})`);
      }
      workerScope.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'close') {
      if (activeSyncHandle) {
        activeSyncHandle.flush();
        activeSyncHandle.close();
        activeSyncHandle = null;
      }
      workerScope.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'abort') {
      releaseSyncHandle();
      await removeTempEntry();
      workerScope.postMessage({ id: msg.id, ok: true });
      return;
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : undefined;
    const message = err instanceof Error ? err.message : 'OPFS 写入失败';
    workerScope.postMessage({ id: msg.id, ok: false, error: message, name });
  }
}

// Strictly serialize every worker command (init / write / close / abort) via a Promise queue
// so concurrent `init` + `abort` messages can never race and leak locked SyncAccessHandles.
workerScope.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const msg = event.data;
  messageQueue = messageQueue.then(() => handleWorkerMessage(msg)).catch(() => {});
};
