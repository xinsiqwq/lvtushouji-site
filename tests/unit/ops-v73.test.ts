import { afterEach, expect, it, vi } from 'vitest';
import {
  fetchCachedJson, getCachedSnapshot, invalidateCache, setCachedSnapshot,
} from '../../src/client/lib/data-cache';

afterEach(() => {
  invalidateCache();
  vi.restoreAllMocks();
});

it('prefix invalidation suppresses stale revalidation even when fetch is allowed to finish', async () => {
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  vi.spyOn(globalThis, 'fetch').mockReturnValue(response);
  setCachedSnapshot('/plans/a', 'before');
  setCachedSnapshot('/other', 'retained');
  const onRevalidated = vi.fn();
  expect(await fetchCachedJson('/plans/a', { ttlMs: 0, onRevalidated })).toBe('before');
  const pending = fetchCachedJson('/plans/a', { ttlMs: 0 });
  invalidateCache('/plans/', { abortInflight: false });
  respond(Response.json('stale'));
  expect(await pending).toBe('stale');
  expect(onRevalidated).not.toHaveBeenCalled();
  expect(getCachedSnapshot('/plans/a')).toBeNull();
  expect(getCachedSnapshot('/other')).toBe('retained');
});

it('forced refresh wins over an older late response', async () => {
  let respond!: (response: Response) => void;
  const old = new Promise<Response>((resolve) => { respond = resolve; });
  vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(old).mockResolvedValueOnce(Response.json('new'));
  const pending = fetchCachedJson('/plans/b');
  expect(await fetchCachedJson('/plans/b', { forceRefresh: true })).toBe('new');
  respond(Response.json('old'));
  await pending;
  expect(getCachedSnapshot('/plans/b')).toBe('new');
});
