import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampCanvasDimensions,
  roundedRectPath,
} from '../../src/client/components/canvas-compat';
import { copyTextSafe } from '../../src/client/components/clipboard-safe';
import {
  claimGuestArcadeBestsForUser,
  clearOwnedArcadeBestCacheOnLogout,
  dismissUnownedGuestArcadeBests,
  hasUnownedGuestArcadeBests,
  readLocalBests,
  readMergeableLocalArcadeBests,
  recordLocalBest,
  tagLocalArcadeBestsOwner,
  writeOwnedLocalBests,
} from '../../src/client/features/arcade/arcade-store';
import {
  muxVp8,
  videoExportSupport,
} from '../../src/client/features/yearbook/yearbook-video-export';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('P1-44 Arcade local best owner isolation (anti cross-account contamination)', () => {
  const originalWindow = globalThis.window;
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: { localStorage: storage },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  });

  it('treats legacy flat JSON as unowned guest bests and never auto-merges into logged-in accounts', () => {
    storage.setItem('lvtushouji:arcade-best:v1', JSON.stringify({ dino: 1200, snake: 88 }));

    expect(hasUnownedGuestArcadeBests()).toBe(true);
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({});
    expect(readLocalBests('user-a')).toEqual({});
    expect(readLocalBests(null)).toEqual({ dino: 1200, snake: 88 });

    // Explicit opt-in claim migrates guest scores to user-a
    const claimed = claimGuestArcadeBestsForUser('user-a');
    expect(claimed).toEqual({ dino: 1200, snake: 88 });
    expect(hasUnownedGuestArcadeBests()).toBe(false);
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({ dino: 1200, snake: 88 });
    // User B still cannot read or merge User A's scores
    expect(readMergeableLocalArcadeBests('user-b')).toEqual({});
  });

  it('preserves unclaimed guest scores separately when a logged-in user records new scores', () => {
    recordLocalBest('dino', 500, null);
    expect(hasUnownedGuestArcadeBests()).toBe(true);

    // User A logs in without claiming guest scores and plays Tetris
    recordLocalBest('tetris', 4200, 'user-a');
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({ tetris: 4200 });
    expect(hasUnownedGuestArcadeBests()).toBe(true);

    // Later User A explicitly claims guest scores -> merges both cleanly
    const claimed = claimGuestArcadeBestsForUser('user-a');
    expect(claimed).toEqual({ dino: 500 });
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({ dino: 500, tetris: 4200 });
    expect(hasUnownedGuestArcadeBests()).toBe(false);
  });

  it('clears owned cache on logout without deleting unowned guest scores or hijacking another user', () => {
    writeOwnedLocalBests('user-a', { dino: 3000 });
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({ dino: 3000 });

    // Tagging as user-b must NOT hijack user-a's owned cache
    tagLocalArcadeBestsOwner('user-b');
    expect(readMergeableLocalArcadeBests('user-b')).toEqual({});
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({ dino: 3000 });

    // Logout clears user-a's cache cleanly
    clearOwnedArcadeBestCacheOnLogout('user-a');
    expect(readMergeableLocalArcadeBests('user-a')).toEqual({});

    // Unowned guest records are untouched by logout cleanup, and dismiss clears them explicitly
    recordLocalBest('snake', 45, null);
    clearOwnedArcadeBestCacheOnLogout('user-a');
    expect(hasUnownedGuestArcadeBests()).toBe(true);
    dismissUnownedGuestArcadeBests();
    expect(hasUnownedGuestArcadeBests()).toBe(false);
  });
});

describe('P1-32 & P2-21 Canvas compatibility helpers (roundedRectPath & iOS pixel cap)', () => {
  it('falls back to quadraticCurveTo when ctx.roundRect is unavailable (Safari < 15.4 / Firefox < 112)', () => {
    const ops: string[] = [];
    const fakeCtx = {
      moveTo: (...args: number[]) => ops.push(`moveTo(${args.join(',')})`),
      lineTo: (...args: number[]) => ops.push(`lineTo(${args.join(',')})`),
      quadraticCurveTo: (...args: number[]) => ops.push(`q(${args.join(',')})`),
      closePath: () => ops.push('closePath'),
    } as unknown as CanvasRenderingContext2D;

    roundedRectPath(fakeCtx, 10, 20, 100, 40, [8, 4, 2, 6]);
    expect(ops[0]).toBe('moveTo(18,20)');
    expect(ops.filter((op) => op.startsWith('q('))).toHaveLength(4);
    expect(ops[ops.length - 1]).toBe('closePath');
  });

  it('delegates to native ctx.roundRect when supported', () => {
    const spy = vi.fn();
    const fakeCtx = { roundRect: spy } as unknown as CanvasRenderingContext2D;
    roundedRectPath(fakeCtx, 0, 0, 50, 30, 6);
    expect(spy).toHaveBeenCalledWith(0, 0, 50, 30, 6);
  });

  it('clamps 48MP photos under iOS Safari 16.7MP backing-store limit while preserving aspect ratio', () => {
    const clamped = clampCanvasDimensions(8000, 6000, { maxPixels: 14_000_000 });
    expect(clamped.downscaled).toBe(true);
    expect(clamped.width * clamped.height).toBeLessThanOrEqual(14_000_000);
    expect(Math.abs(clamped.width / clamped.height - 8000 / 6000)).toBeLessThan(0.01);

    const normal = clampCanvasDimensions(1920, 1080, { maxPixels: 14_000_000 });
    expect(normal).toEqual({ width: 1920, height: 1080, downscaled: false });
  });
});

describe('P2-22 Safe clipboard copy never fakes success', () => {
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: originalNavigator,
    });
  });

  it('returns true when navigator.clipboard.writeText resolves and false when unavailable or rejected', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { clipboard: { writeText } },
    });
    expect(await copyTextSafe('RECOVERY-CODE-1234')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('RECOVERY-CODE-1234');

    const failWrite = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { clipboard: { writeText: failWrite } },
    });
    expect(await copyTextSafe('RECOVERY-CODE-1234')).toBe(false);
    expect(await copyTextSafe('')).toBe(false);
  });
});

describe('P1-29 Yearbook video export support & VP8 muxer safety', () => {
  const originalNavigator = globalThis.navigator;
  const originalMediaRecorder = globalThis.MediaRecorder;
  const originalHtmlCanvas = globalThis.HTMLCanvasElement;

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: originalNavigator,
    });
    Object.defineProperty(globalThis, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: originalMediaRecorder,
    });
    Object.defineProperty(globalThis, 'HTMLCanvasElement', {
      configurable: true,
      writable: true,
      value: originalHtmlCanvas,
    });
  });

  it('prefers video/mp4 on Safari/iOS over VP8 WebM and guards missing isTypeSupported', async () => {
    Object.defineProperty(globalThis, 'HTMLCanvasElement', {
      configurable: true,
      writable: true,
      value: { prototype: { captureStream: () => ({}) } },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      },
    });
    Object.defineProperty(globalThis, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: {
        isTypeSupported: (mime: string) => mime === 'video/mp4' || mime === 'video/webm;codecs=vp8',
      },
    });

    const iosSupport = await videoExportSupport();
    expect(iosSupport.recorder).toBe('video/mp4');

    // Missing isTypeSupported must not throw
    Object.defineProperty(globalThis, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: {},
    });
    const legacySupport = await videoExportSupport();
    expect(legacySupport.recorder).toBeNull();
  });

  it('rejects empty or non-keyframe VP8 inputs cleanly', () => {
    expect(() => muxVp8([], 1000)).toThrow();
    expect(() => muxVp8([{ ms: 0, key: false, data: new ArrayBuffer(4) }], 1000)).toThrow();
  });
});
