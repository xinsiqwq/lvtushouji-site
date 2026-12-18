import { createPowSha256Matcher } from './sha256-fast';

const MAIN_THREAD_CHUNK_BUDGET_MS = 10;
const MAIN_THREAD_INNER_BATCH = 2048;

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'function') {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.onmessage = null;
        resolve();
      };
      channel.port2.postMessage(0);
      return;
    }
    setTimeout(resolve, 0);
  });
}

async function solvePowOnMainThread(
  nonce: string,
  targetBits: number,
  onProgress?: (attempts: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const matcher = createPowSha256Matcher(nonce, targetBits);
  let counter = 0;

  while (true) {
    if (signal?.aborted) {
      throw new DOMException('已取消安全验证计算', 'AbortError');
    }
    const sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    do {
      const batchEnd = counter + MAIN_THREAD_INNER_BATCH;
      for (; counter < batchEnd; counter += 1) {
        const candidate = counter.toString(36);
        if (matcher.matchesAsciiCandidate(candidate)) {
          onProgress?.(counter + 1);
          return candidate;
        }
      }
      if (signal?.aborted) {
        throw new DOMException('已取消安全验证计算', 'AbortError');
      }
    } while (
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - sliceStart <
      MAIN_THREAD_CHUNK_BUDGET_MS
    );

    onProgress?.(counter);
    await yieldMacrotask();
  }
}

type PowWorkerMessage =
  | { type: 'progress'; attempts: number }
  | { type: 'done'; solution: string; attempts: number }
  | { type: 'error'; message: string };

function solvePowInWorker(
  nonce: string,
  targetBits: number,
  onProgress?: (attempts: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('已取消安全验证计算', 'AbortError'));
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('./pow-solver.worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Worker unavailable'));
      return;
    }

    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', handleAbort);
      worker.onmessage = null;
      worker.onerror = null;
      try {
        worker.terminate();
      } catch {
        /* ignore double terminate */
      }
    };

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('已取消安全验证计算', 'AbortError'));
    };

    signal?.addEventListener('abort', handleAbort, { once: true });

    worker.onmessage = (event: MessageEvent<PowWorkerMessage>) => {
      if (settled) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'progress') {
        onProgress?.(msg.attempts);
        return;
      }
      if (msg.type === 'done') {
        settled = true;
        cleanup();
        onProgress?.(msg.attempts);
        resolve(msg.solution);
        return;
      }
      if (msg.type === 'error') {
        settled = true;
        cleanup();
        reject(new Error(msg.message || '安全验证计算异常'));
      }
    };

    worker.onerror = (event) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(event.message || 'Worker execution failed'));
    };

    worker.postMessage({ nonce, difficulty: targetBits, progressStep: 16384 });
  });
}

export async function solvePowChallenge(
  nonce: string,
  difficulty: number,
  onProgress?: (attempts: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const targetBits = Math.max(1, Math.min(24, Math.floor(difficulty)));
  if (signal?.aborted) {
    throw new DOMException('已取消安全验证计算', 'AbortError');
  }

  if (typeof window !== 'undefined' && typeof Worker === 'function') {
    try {
      return await solvePowInWorker(nonce, targetBits, onProgress, signal);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      // Fall back transparently to time-sliced main-thread pure-JS SHA-256
    }
  }

  return solvePowOnMainThread(nonce, targetBits, onProgress, signal);
}
