import { describe, expect, it } from 'vitest';
import { dHash8x8, hammingDistance, groupPhotoHashes } from '../../src/client/features/toolkit/shared/photo-similarity';
import { P2P_CHUNK_BYTES, chunkRanges, sha256Hex, verifyPayload } from '../../src/client/features/vault/p2p-webrtc';
import sw from '../../public/sw.js?raw';
import manifest from '../../public/manifest.webmanifest?raw';
// @ts-expect-error Node CLI has no .d.ts.
import { collectR2Keys, isSafeR2Key } from '../../scripts/backup-cloudflare.mjs';
// @ts-expect-error Node CLI has no .d.ts.
import { verifyInventory } from '../../scripts/restore-cloudflare.mjs';

describe('local photo selection', () => {
  it('compares 64 horizontal luminance pairs and ignores alpha', () => {
    const ramp = new Uint8Array(9 * 8 * 4);
    for (let i = 0; i < 72; i++) {
      ramp[i * 4] = i % 9;
      ramp[i * 4 + 3] = 255 - i;
    }
    expect(dHash8x8(ramp)).toBe(0n);
    for (let i = 0; i < 72; i++) ramp[i * 4] = 8 - i % 9;
    expect(dHash8x8(ramp)).toBe((1n << 64n) - 1n);
    expect(hammingDistance(dHash8x8(ramp), 0n)).toBe(64);
    expect(() => dHash8x8(ramp.slice(1))).toThrow();
  });

  it('keeps source indices, rejects temporal and transitive false matches', () => {
    const photos = [{ hash: 1n, takenAtMs: 6000 }, { hash: 0n, takenAtMs: 1000 },
      { hash: 3n, takenAtMs: 7000 }, { hash: 0n, takenAtMs: 50000 }];
    const before = photos.map((p) => ({ ...p }));
    const groups = groupPhotoHashes(photos, { maxHammingDistance: 1, maxTimeGapSec: 10 });
    expect(groups).toHaveLength(1);
    expect(groups[0].memberIndices).toEqual([1, 0]);
    expect(groups[0].maxHammingDistance).toBe(1);
    expect(photos).toEqual(before);
  });
});

describe('P2P integrity', () => {
  it('uses 64 KiB boundaries without a phantom final chunk', () => {
    expect(P2P_CHUNK_BYTES).toBe(65536);
    expect([...chunkRanges(0)]).toEqual([]);
    expect([...chunkRanges(65536)]).toEqual([[0, 65536]]);
    expect([...chunkRanges(131073)]).toEqual([[0, 65536], [65536, 131072], [131072, 131073]]);
    expect(() => [...chunkRanges(-1)]).toThrow();
  });

  it('verifies byte count and SHA-256 independently at the receiver', async () => {
    const bytes = new Uint8Array([97, 98, 99]).buffer;
    const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(await sha256Hex(bytes)).toBe(hash);
    expect(await verifyPayload(bytes, 3, hash)).toBe(true);
    expect(await verifyPayload(bytes, 4, hash)).toBe(false);
    expect(await verifyPayload(new Uint8Array([97, 98, 98]).buffer, 3, hash)).toBe(false);
  });
});

it('keeps a versioned public shell without private, ranged or authenticated responses', () => {
  expect(sw).toContain('__BUILD_HASH__');
  for (const guard of ['/api/', '/__setup', 'authorization', 'range', 'private|no-store', "credentials: 'omit'"]) {
    expect(sw).toContain(guard);
  }
  expect(sw).not.toMatch(/cache\.put\(\s*(?:req|event\.request)\s*,/);
  expect(JSON.parse(manifest)).toMatchObject({ display: 'standalone', start_url: '/', scope: '/' });
  expect(JSON.parse(manifest).icons.length).toBeGreaterThan(0);
});

describe('namespace-aware recovery', () => {
  const member = 'users/u1/atlas/m1/original.jpg';
  const pending = 'inbox/i1/s1';
  const accepted = 'inbox/i1/s2';
  const media = (key: string, owner_id: string) => ({
    id: 'm1', owner_id, original: key, thumbnail: key, preview: key,
  });
  const query = (owner = 'u1', invite = 'i1') => (sql: string) => {
    if (sql.includes('sqlite_schema')) return ['media', 'inbox_submissions'].map((name) => ({ name }));
    if (sql.includes('inbox_submissions')) return [
      { invite_id: invite, r2_key: pending, state: 'pending' },
      { invite_id: invite, r2_key: accepted, state: 'accepted' },
      { invite_id: invite, r2_key: 'inbox/i1/deleted', state: 'rejected' },
    ];
    if (sql.includes('FROM media')) return [media(member, owner), media(accepted, '')];
    throw new Error('unexpected query');
  };

  it('deduplicates accepted media, skips rejected payloads and checks both owner prefixes', async () => {
    const keys = await collectR2Keys(query());
    expect(keys).toEqual([pending, accepted, member]);
    await expect(collectR2Keys(query('u2'))).rejects.toThrow();
    await expect(collectR2Keys(query('u1', 'i2'))).rejects.toThrow();
    const entries = [{ kind: 'd1-sql', path: 'backup.sql' },
      ...keys.map((r2Key: string) => ({ kind: 'r2-object', r2Key, path: 'r2/' + r2Key }))];
    const full = { skippedR2: false, r2Keys: keys, entries };
    expect(() => verifyInventory(full, keys, keys)).not.toThrow();
    expect(() => verifyInventory(full, keys, [pending, member])).toThrow();
    for (const bad of ['users/../x', 'inbox/i1/a & b', 'users//x', 'users/a/CON', 'inbox/i1/..\\x']) {
      expect(isSafeR2Key(bad)).toBe(false);
    }
  });
});
