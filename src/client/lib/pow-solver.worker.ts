import { createPowSha256Matcher } from './sha256-fast';

type PowWorkerRequest = {
  nonce: string;
  difficulty: number;
  progressStep?: number;
};

type PowWorkerResponse =
  | { type: 'progress'; attempts: number }
  | { type: 'done'; solution: string; attempts: number }
  | { type: 'error'; message: string };

interface MinimalWorkerScope {
  onmessage: ((event: MessageEvent<PowWorkerRequest>) => void) | null;
  postMessage: (message: PowWorkerResponse) => void;
}

const workerScope = self as unknown as MinimalWorkerScope;

workerScope.onmessage = (event: MessageEvent<PowWorkerRequest>) => {
  try {
    const { nonce, difficulty, progressStep } = event.data;
    const targetBits = Math.max(1, Math.min(24, Math.floor(difficulty)));
    const step = Math.max(2048, Math.floor(progressStep ?? 16384));
    const matcher = createPowSha256Matcher(nonce, targetBits);

    let counter = 0;
    while (true) {
      const batchEnd = counter + step;
      for (; counter < batchEnd; counter += 1) {
        const candidate = counter.toString(36);
        if (matcher.matchesAsciiCandidate(candidate)) {
          workerScope.postMessage({ type: 'done', solution: candidate, attempts: counter + 1 });
          return;
        }
      }
      workerScope.postMessage({ type: 'progress', attempts: counter });
    }
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : '安全验证计算异常',
    });
  }
};
