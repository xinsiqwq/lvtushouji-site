import { describe, expect, it } from 'vitest';
import {
  buildShootPlanIcs,
  computeShootOptics,
  createEmptyTerrainMask,
  evaluateShootPlan,
} from '../../src/shared/shoot-planner';
import type { ShootPlanConfig } from '../../src/shared/v70-contracts';

const BASE_CONFIG: ShootPlanConfig = {
  sensor: 'ff',
  focalLengthMm: 20,
  aperture: 1.8,
  iso: 3200,
  ndStops: 0,
  focusDistanceM: 8,
  target: 'milky_way',
  starTrailMinutes: 60,
  shareHideExactCoords: true,
};

describe('V5.2 Shoot Planner Engine (shared)', () => {
  it('computes accurate optics (FOV, hyperfocal, NPF, ND stops, star trails)', () => {
    const o = computeShootOptics({ ...BASE_CONFIG, ndStops: 6 });
    expect(o.hfovDeg).toBeGreaterThan(80);
    expect(o.hfovDeg).toBeLessThan(88);
    expect(o.hyperfocalM).toBeGreaterThan(5);
    expect(o.hyperfocalM).toBeLessThan(12);
    expect(o.npfSec).toBeGreaterThan(8);
    expect(o.npfSec).toBeLessThan(16);
    expect(o.ndFactor).toBe(64);
    expect(o.starTrailFrames).toBeGreaterThan(60);
  });

  it('finds explainable cross-midnight dark windows on a new-moon summer night in Lenghu', () => {
    // 2026-06-15 is near New Moon; Galactic Center rises cleanly in Lenghu (38.74N, 93.34E, UTC+8)
    const report = evaluateShootPlan({
      lat: 38.744,
      lng: 93.337,
      planDate: '2026-06-15',
      tzOffsetMin: 480,
      config: BASE_CONFIG,
    });
    expect(report.planDate).toBe('2026-06-15');
    expect(report.nextDate).toBe('2026-06-16');
    expect(report.windows.length).toBeGreaterThan(0);
    expect(report.blockReasons).toEqual([]);
    expect(report.windows.some((w) => w.crossesMidnight || w.startLocalLabel.startsWith('06-16'))).toBe(true);
  });

  it('returns structured TERRAIN_BLOCKED reason instead of fabricating a window when all sectors are occluded', () => {
    const blockedMask = createEmptyTerrainMask().map(() => 85);
    const report = evaluateShootPlan({
      lat: 38.744,
      lng: 93.337,
      planDate: '2026-06-15',
      tzOffsetMin: 480,
      config: BASE_CONFIG,
      terrainMask: blockedMask,
    });
    expect(report.windows).toEqual([]);
    expect(report.blockReasons).toContain('TERRAIN_BLOCKED');
    expect(report.reasonSummary).toContain('地形');
  });

  it('returns TWILIGHT_NO_DARK for Reykjavik midnight sun in June', () => {
    const report = evaluateShootPlan({
      lat: 64.1466,
      lng: -21.9426,
      planDate: '2026-06-21',
      tzOffsetMin: 0,
      config: { ...BASE_CONFIG, target: 'star_trails' },
    });
    expect(report.windows).toEqual([]);
    expect(report.blockReasons).toContain('TWILIGHT_NO_DARK');
  });

  it('builds valid RFC 5545 ICS and strips exact coords when shareHideExactCoords is true', () => {
    const report = evaluateShootPlan({
      lat: 30.0499,
      lng: 101.9624,
      planDate: '2026-06-15',
      tzOffsetMin: 480,
      config: BASE_CONFIG,
    });
    const icsHidden = buildShootPlanIcs(
      {
        id: 'plan_1',
        title: '康定银河外拍',
        placeName: '川西康定',
        lat: 30.0499,
        lng: 101.9624,
        config: { ...BASE_CONFIG, shareHideExactCoords: true },
      },
      report,
    );
    expect(icsHidden).toContain('BEGIN:VCALENDAR');
    expect(icsHidden).toContain('BEGIN:VALARM');
    expect(icsHidden).not.toContain('30.05');

    const icsVisible = buildShootPlanIcs(
      {
        id: 'plan_2',
        title: '康定银河外拍',
        placeName: '川西康定',
        lat: 30.0499,
        lng: 101.9624,
        config: { ...BASE_CONFIG, shareHideExactCoords: false },
      },
      report,
    );
    expect(icsVisible).toContain('30.05');
  });
});
