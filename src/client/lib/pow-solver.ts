const encoder = new TextEncoder();

function countLeadingZeroBits(digest: Uint8Array): number {
  let zeros = 0;
  for (const byte of digest) {
    if (byte === 0) {
      zeros += 8;
    } else {
      zeros += Math.clz32(byte) - 24;
      break;
    }
  }
  return zeros;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    if (
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function' &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible'
    ) {
      window.requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export async function solvePowChallenge(
  nonce: string,
  difficulty: number,
  onProgress?: (attempts: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const targetBits = Math.max(1, Math.min(24, Math.floor(difficulty)));
  let counter = 0;

  while (true) {
    if (signal?.aborted) {
      throw new DOMException('已取消安全验证计算', 'AbortError');
    }
    const batchEnd = counter + 400;
    for (; counter < batchEnd; counter += 1) {
      if (signal?.aborted) {
        throw new DOMException('已取消安全验证计算', 'AbortError');
      }
      const candidate = counter.toString(36);
      const buffer = await crypto.subtle.digest(
        'SHA-256',
        encoder.encode(`${nonce}:${candidate}`),
      );
      if (countLeadingZeroBits(new Uint8Array(buffer)) >= targetBits) {
        onProgress?.(counter + 1);
        return candidate;
      }
    }
    onProgress?.(counter);
    await yieldToEventLoop();
  }
}
