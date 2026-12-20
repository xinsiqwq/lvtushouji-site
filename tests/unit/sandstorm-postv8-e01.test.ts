import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

interface WeakNetConfig {
  preset: string;
  seed: number;
  upMs: number;
  downMs: number;
  jitterMs: number;
  loss: number;
  reorder: number;
  dup: number;
  disconnectMs: number;
  disconnectDurMs: number;
  json: boolean;
}

interface WeakNetReport {
  tool: string;
  version: number;
  seed: number;
  preset: string;
  transport: {
    upMs: number;
    downMs: number;
    jitterMs: number;
    loss: number;
    reorder: number;
    dup: number;
    disconnectMs: number;
    disconnectDurMs: number;
    measuredRttMs: number | null;
  };
  metrics: {
    firstShotHostMs: number | null;
    firstShotClientMs: number | null;
    firstShotDeltaMs: number | null;
    finalAmmoHost: number;
    finalAmmoClient: number;
    finalAmmoDiff: number;
    positionCorrection: {
      count: number;
      avgMeters: number;
      maxMeters: number;
      finalDriftMeters: number;
    };
    events: {
      duplicateEventCount: number;
      duplicateEventsSuppressed: number;
      rawDelivered: { kill: number; medal: number; brk: number };
      accepted: { kills: number; medals: number; breakables: number };
    };
    packets: {
      sent: number;
      delivered: number;
      dropped: number;
      blackoutDropped: number;
      reordered: number;
      duplicated: number;
      reliableRetransmits: number;
      byDir: Record<
        'up' | 'down',
        { sent: number; delivered: number; dropped: number; reordered: number; duplicated: number }
      >;
    };
  };
  assertions: {
    firstShotRecorded: boolean;
    shotsFired: boolean;
    finalAmmoConverged: boolean;
    zeroDuplicateEvents: boolean;
    breakablesSynced: boolean;
    positionCorrectionBounded: boolean;
    reconnectRecovered: boolean;
  };
  pass: boolean;
}

interface WeakNetBenchModule {
  PRESETS: Record<string, Omit<WeakNetConfig, 'preset' | 'seed' | 'json'>>;
  mulberry32: (seed: number) => () => number;
  parseCliArgs: (argv: string[]) => WeakNetConfig | { help: true };
  runWeakNetBench: (overrides?: Partial<WeakNetConfig>) => WeakNetReport;
  formatReport: (report: WeakNetReport) => string;
}

const BENCH_SCRIPT = path.resolve(process.cwd(), 'scripts/sandstorm-weaknet-bench.mjs');
const { PRESETS, formatReport, mulberry32, parseCliArgs, runWeakNetBench } = (await import(
  pathToFileURL(BENCH_SCRIPT).href,
)) as WeakNetBenchModule;

describe('Post-V8 E01 configurable weak-net regression tool', () => {
  it('parses CLI presets, overrides, and rejects invalid arguments', () => {
    expect(Object.keys(PRESETS)).toEqual(['clean', 'wifi-jitter', 'cellular', 'harsh-loss']);

    const cfg = parseCliArgs([
      '--preset',
      'cellular',
      '--seed',
      '4242',
      '--up-ms',
      '95',
      '--down-ms',
      '30',
      '--jitter-ms',
      '22',
      '--loss',
      '0.12',
      '--reorder',
      '0.2',
      '--dup',
      '0.35',
      '--disconnect-ms',
      '2100',
      '--disconnect-dur-ms',
      '700',
      '--json',
    ]);
    expect(cfg).toEqual({
      preset: 'cellular',
      seed: 4242,
      upMs: 95,
      downMs: 30,
      jitterMs: 22,
      loss: 0.12,
      reorder: 0.2,
      dup: 0.35,
      disconnectMs: 2100,
      disconnectDurMs: 700,
      json: true,
    });

    expect(() => parseCliArgs(['--preset', 'nonexistent'])).toThrow(/Unknown preset/);
    expect(() => parseCliArgs(['--loss', '1.5'])).toThrow(/must be in/);
    expect(() => parseCliArgs(['--seed', '3.14'])).toThrow(/integer/);
    expect(() => parseCliArgs(['--unknown-flag'])).toThrow(/Unknown CLI argument/);
  });

  it('produces identical reports for the same seed and distinct realizations for different seeds', () => {
    const rngA = mulberry32(19542);
    const rngB = mulberry32(19542);
    expect(Array.from({ length: 8 }, () => rngA())).toEqual(
      Array.from({ length: 8 }, () => rngB()),
    );

    const run1 = runWeakNetBench({ preset: 'harsh-loss', seed: 19542 });
    const run2 = runWeakNetBench({ preset: 'harsh-loss', seed: 19542 });
    expect(run1).toEqual(run2);
    expect(run1.pass).toBe(true);

    const differentSeed = runWeakNetBench({ preset: 'harsh-loss', seed: 88881 });
    expect(differentSeed.pass).toBe(true);
    expect(differentSeed.seed).toBe(88881);
    // Genuine stochastic pipe produces different packet telemetry on different seeds
    expect(differentSeed.metrics.packets).not.toEqual(run1.metrics.packets);
  });

  it('clean scenario: zero loss/reorder/dup, synchronized ammo and bounded first-shot delta', () => {
    const report = runWeakNetBench({ preset: 'clean', seed: 19542 });
    expect(report.pass).toBe(true);
    expect(report.metrics.packets.sent).toBeGreaterThan(200);
    expect(report.metrics.packets.dropped).toBe(0);
    expect(report.metrics.packets.reordered).toBe(0);
    expect(report.metrics.packets.duplicated).toBe(0);
    expect(report.metrics.finalAmmoHost).toBeLessThan(30);
    expect(report.metrics.finalAmmoDiff).toBe(0);
    expect(report.metrics.firstShotDeltaMs).not.toBeNull();
    expect(Math.abs(report.metrics.firstShotDeltaMs!)).toBeLessThanOrEqual(45);
    expect(report.metrics.events.duplicateEventCount).toBe(0);
    expect(report.metrics.events.accepted).toEqual({ kills: 1, medals: 1, breakables: 1 });
    expect(report.metrics.positionCorrection.finalDriftMeters).toBeLessThan(0.05);
  });

  it('asymmetric latency + jitter scenario: preserves ammo convergence and measures real RTT', () => {
    const report = runWeakNetBench({
      preset: 'clean',
      seed: 7331,
      upMs: 95,
      downMs: 25,
      jitterMs: 28,
      loss: 0,
      reorder: 0.08,
      dup: 0,
    });
    expect(report.pass).toBe(true);
    expect(report.transport.upMs).toBe(95);
    expect(report.transport.downMs).toBe(25);
    expect(report.transport.measuredRttMs).toBeGreaterThan(60);
    expect(report.metrics.packets.reordered).toBeGreaterThan(0);
    expect(report.metrics.finalAmmoDiff).toBe(0);
    expect(report.metrics.finalAmmoHost).toBeLessThan(30);
    expect(report.metrics.firstShotDeltaMs).not.toBeNull();
    // Asymmetric uplink latency > downlink latency shifts host first-shot receipt relative to client prediction
    expect(report.metrics.firstShotDeltaMs!).toBeGreaterThan(15);
    expect(report.metrics.events.duplicateEventCount).toBe(0);
  });

  it('loss + reorder + duplication scenario: deduplicates combat & breakable events cleanly', () => {
    const report = runWeakNetBench({
      preset: 'wifi-jitter',
      seed: 19542,
      upMs: 55,
      downMs: 45,
      jitterMs: 30,
      loss: 0.14,
      reorder: 0.25,
      dup: 0.85,
    });
    expect(report.pass).toBe(true);
    expect(report.metrics.packets.dropped).toBeGreaterThan(0);
    expect(report.metrics.packets.reordered).toBeGreaterThan(0);
    expect(report.metrics.packets.duplicated).toBeGreaterThan(50);
    expect(report.metrics.events.duplicateEventCount).toBe(0);
    expect(report.metrics.events.duplicateEventsSuppressed).toBeGreaterThanOrEqual(2);
    expect(report.metrics.events.accepted).toEqual({ kills: 1, medals: 1, breakables: 1 });
    expect(report.metrics.finalAmmoDiff).toBe(0);
    expect(report.metrics.positionCorrection.finalDriftMeters).toBeLessThanOrEqual(1.25);
  });

  it('mid-match disconnect + reconnect scenario: reconciles position drift, ammo, and breakables', () => {
    const report = runWeakNetBench({
      preset: 'cellular',
      seed: 19542,
      disconnectMs: 2200,
      disconnectDurMs: 850,
    });
    expect(report.pass).toBe(true);
    expect(report.assertions.reconnectRecovered).toBe(true);
    expect(report.metrics.packets.blackoutDropped).toBeGreaterThan(20);
    expect(report.metrics.positionCorrection.count).toBeGreaterThan(0);
    expect(report.metrics.positionCorrection.maxMeters).toBeGreaterThan(0.5);
    expect(report.metrics.positionCorrection.avgMeters).toBeGreaterThan(0);
    expect(report.metrics.positionCorrection.finalDriftMeters).toBeLessThan(0.25);
    expect(report.metrics.finalAmmoDiff).toBe(0);
    expect(report.metrics.events.duplicateEventCount).toBe(0);
  });

  it('runs as a standalone CLI producing deterministic JSON and formatted human summary', () => {
    const rawJson1 = execFileSync(
      process.execPath,
      [BENCH_SCRIPT, '--seed', '19542', '--preset', 'harsh-loss', '--json'],
      { encoding: 'utf8' },
    );
    const rawJson2 = execFileSync(
      process.execPath,
      [BENCH_SCRIPT, '--seed', '19542', '--preset', 'harsh-loss', '--json'],
      { encoding: 'utf8' },
    );
    expect(rawJson1).toBe(rawJson2);
    const parsed = JSON.parse(rawJson1);
    expect(parsed.tool).toBe('sandstorm-weaknet-bench');
    expect(parsed.seed).toBe(19542);
    expect(parsed.preset).toBe('harsh-loss');
    expect(parsed.pass).toBe(true);
    expect(parsed.metrics.finalAmmoDiff).toBe(0);
    expect(parsed.metrics.events.duplicateEventCount).toBe(0);

    const textOut = execFileSync(
      process.execPath,
      [BENCH_SCRIPT, '--seed', '19542', '--preset', 'clean'],
      { encoding: 'utf8' },
    );
    expect(textOut).toContain('SANDSTORM Weak-Net Regression Bench (PASS)');
    expect(textOut).toContain('FirstShot:');
    expect(textOut).toContain('FinalAmmo:');
    expect(textOut).toContain('PosCorr:');
    expect(textOut).toContain('Events:');
    expect(textOut).toContain('Packets:');
    expect(formatReport(parsed)).toContain('Preset: harsh-loss');
  });
});
