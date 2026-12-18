import { describe, expect, it } from 'vitest';
import { verifyPowSolution } from '../../src/server/lib/anti-abuse';
import { solvePowChallenge } from '../../src/client/lib/pow-solver';
import { createPowSha256Matcher, sha256Bytes } from '../../src/client/lib/sha256-fast';

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Fast Pure-JS SHA-256 & PoW Solver', () => {
  it('matches WebCrypto SHA-256 bit-for-bit across boundary lengths and UTF-8 inputs', async () => {
    const samples = [
      '',
      'a',
      'abc',
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(65),
      'b'.repeat(119),
      'b'.repeat(120),
      'b'.repeat(128),
      '0123456789abcdef0123456789abcdef:1z9k',
      '唐山联通测试:安全验证-nonce-2026',
    ];

    for (const text of samples) {
      const data = encoder.encode(text);
      const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      const actual = sha256Bytes(data);
      expect(toHex(actual)).toBe(toHex(expected));
    }
  });

  it('solves real 17-bit PoW rapidly and passes server verifyPowSolution', async () => {
    const nonce = 'f3a90c1e4b82d76109a5c3e8b1427d90';
    const progressCalls: number[] = [];
    const t0 = Date.now();
    const solution = await solvePowChallenge(nonce, 17, (n) => progressCalls.push(n));
    const elapsedMs = Date.now() - t0;

    expect(solution.length).toBeGreaterThan(0);
    expect(progressCalls.length).toBeGreaterThan(0);
    expect(await verifyPowSolution(nonce, solution, 17)).toBe(true);
    expect(elapsedMs).toBeLessThan(3000);
  });

  it('handles multi-block nonces accurately in createPowSha256Matcher', async () => {
    const longNonce = 'x'.repeat(70);
    const matcher = createPowSha256Matcher(longNonce, 8);
    let found = '';
    for (let i = 0; i < 10_000; i += 1) {
      const cand = i.toString(36);
      if (matcher.matchesAsciiCandidate(cand)) {
        found = cand;
        break;
      }
    }
    expect(found).not.toBe('');
    expect(await verifyPowSolution(longNonce, found, 8)).toBe(true);
  });

  it('aborts cleanly when AbortSignal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(solvePowChallenge('abc', 17, undefined, ctrl.signal)).rejects.toThrow();
  });
});
