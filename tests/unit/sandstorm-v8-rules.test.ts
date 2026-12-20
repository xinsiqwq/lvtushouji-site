import { describe, expect, it } from 'vitest';
import replay from '../fixtures/sandstorm-v8/replay.json';

describe('A01 offline replay', () => {
  it.each(replay)('$name', ({ kills, kit, expected }) => {
    const seen = new Set<string>();
    for (const e of kills) {
      if (e.eventId && e.round === (kit?.round ?? 3)) seen.add([e.matchId, e.round, e.eventId].join('/'));
    }
    expect(seen.size).toBe(expected);
  });
});
