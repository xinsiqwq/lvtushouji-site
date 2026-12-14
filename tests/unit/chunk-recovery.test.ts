import { describe, expect, it } from 'vitest';
import { isChunkLoadError } from '../../src/client/lib/chunk-recovery';

describe('chunk-recovery error detection', () => {
  it('recognizes stale deploy and dynamic import failures across Chrome, Safari, and Firefox', () => {
    expect(
      isChunkLoadError(
        new TypeError('Failed to fetch dynamically imported module: https://lvtushouji.xyz/assets/AdminPage-abc123.js'),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/index-abc123.css'))).toBe(
      true,
    );
    const chunkErr = new Error('Loading chunk 42 failed');
    chunkErr.name = 'ChunkLoadError';
    expect(isChunkLoadError(chunkErr)).toBe(true);
    expect(
      isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'default')")),
    ).toBe(true);
  });

  it('does not misclassify ordinary runtime errors as chunk load errors', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(
      false,
    );
    expect(isChunkLoadError(new Error('Network request failed'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});
