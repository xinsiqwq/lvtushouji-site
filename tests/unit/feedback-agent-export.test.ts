import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { FeedbackDetailRecord, FeedbackSummaryItem } from '../../src/shared/sandstorm-feedback';
import {
  buildAgentDiagnosticZip,
  buildFeedbackClusters,
  decodeDataUrlToBytes,
  DEFAULT_AGENT_PROMPT_OPTIONS,
  extractAnomalies,
  formatBatchReportsForAgent,
  formatSingleReportForAgent,
  inferSourceHints,
} from '../../src/client/features/admin/feedback-agent-export';

const TINY_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

function makeReport(overrides: Partial<FeedbackDetailRecord> = {}): FeedbackDetailRecord {
  return {
    id: 'FB-20261226-A1B2C3',
    createdAt: '2026-12-26T10:00:00.000Z',
    userId: 'user-1',
    playerName: 'Tester',
    category: 'render_flicker',
    severity: 'critical',
    summary: '熔炉工厂管道附近高光闪烁',
    description: '高处看向中央管道时偶发黑框闪动',
    reproSteps: '1. 进入 foundry_factory\n2. 登上二层平台俯视管道',
    mode: 'comp',
    map: 'foundry_factory',
    isOnline: true,
    roomCode: 'AB**EF',
    clientVersion: 'v10.0',
    fps: 32.4,
    rttMs: 165,
    errorCount: 1,
    status: 'open',
    adminNote: '',
    userAgent: 'Mozilla/5.0 TestBrowser',
    screenshotDataUrl: TINY_WEBP_DATA_URL,
    state: {
      match: { inMatch: true, mode: 'comp', map: 'foundry_factory', round: 3, phase: 'live', role: 'client' },
      client: {
        fps: 32.4,
        p95Ms: 28.5,
        drawCalls: 210,
        viewport: [1920, 1080],
        dpr: 1,
        contextLost: true,
        gpu: 'NVIDIA RTX 4060',
        unusedEmpty: '',
        unusedNull: null,
      },
      worldSync: {
        net: { connected: true, rtt: 165, loss: 3.5, lastRxAgeMs: 2400 },
      },
      runtimeErrors: [
        { t: '2026-12-26T09:59:58.000Z', source: 'window.error', message: 'Shader compile NaN warning' },
      ],
      recentEvents: Array.from({ length: 20 }, (_, i) => ({
        t: `2026-12-26T09:59:${String(i).padStart(2, '0')}.000Z`,
        type: 'step',
        detail: `ev_${i}`,
      })),
    },
    ...overrides,
  };
}

describe('Feedback Admin Agent Export & Clustering Engine', () => {
  it('infers accurate repo source path hints by category, map, mode, and online flag', () => {
    const hints = inferSourceHints({
      category: 'render_flicker',
      map: 'foundry_factory',
      mode: 'heist',
      isOnline: true,
      errorCount: 1,
    });
    expect(hints.some((h) => h.includes('AGENTS.md'))).toBe(true);
    expect(hints.some((h) => h.includes('public/sandstorm/js/main.js'))).toBe(true);
    expect(hints.some((h) => h.includes('public/sandstorm/js/maps-v9.js'))).toBe(true);
    expect(hints.some((h) => h.includes('public/sandstorm/js/modes-v9.js'))).toBe(true);
    expect(hints.some((h) => h.includes('public/sandstorm/js/net.js'))).toBe(true);
  });

  it('extracts runtime errors, WebGL context loss, low FPS, and network jitter anomalies', () => {
    const anomalies = extractAnomalies(makeReport());
    const labels = anomalies.map((a) => a.label);
    expect(labels.some((l) => l.includes('运行报错'))).toBe(true);
    expect(labels.some((l) => l.includes('WebGL 上下文丢失'))).toBe(true);
    expect(labels.some((l) => l.includes('帧率/帧耗时异常'))).toBe(true);
    expect(labels.some((l) => l.includes('联机网络质量抖动'))).toBe(true);
  });

  it('clusters recurring issues sharing category + map + mode', () => {
    const items: FeedbackSummaryItem[] = [
      { ...makeReport({ id: 'FB-20261226-000001' }), hasScreenshot: true },
      { ...makeReport({ id: 'FB-20261226-000002' }), hasScreenshot: false },
      { ...makeReport({ id: 'FB-20261226-000003', category: 'audio_ui', map: 'dust' }), hasScreenshot: false },
    ];
    const clusters = buildFeedbackClusters(items);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.ids).toEqual(['FB-20261226-000001', 'FB-20261226-000002']);
    expect(clusters[0]?.withScreenshotCount).toBe(1);
  });

  it('formats compact vs full single-report Agent prompts with denoised events and constraints', () => {
    const rep = makeReport();
    const compactMd = formatSingleReportForAgent(rep, { ...DEFAULT_AGENT_PROMPT_OPTIONS, mode: 'compact' });
    expect(compactMd).toContain('FB-20261226-A1B2C3');
    expect(compactMd).toContain('Shader compile NaN warning');
    expect(compactMd).toContain('"_omittedEarlierEvents": 5');
    expect(compactMd).not.toContain('unusedEmpty');
    expect(compactMd).toContain('AGENTS.md');
    expect(compactMd).toContain('最小复现或自动化回归单测');

    const fullMd = formatSingleReportForAgent(rep, {
      ...DEFAULT_AGENT_PROMPT_OPTIONS,
      mode: 'full',
      includeReproTestRule: false,
      includeAgentsMdRule: false,
      includeMinimalDiffRule: false,
    });
    expect(fullMd).toContain('ev_0');
    expect(fullMd).not.toContain('### 执行约束');
  });

  it('decodes base64 Data URL and packages self-contained offline Agent diagnostic ZIP with prompt, JSON, and binary screenshots', () => {
    const decoded = decodeDataUrlToBytes(TINY_WEBP_DATA_URL);
    expect(decoded).not.toBeNull();
    expect(decoded!.ext).toBe('webp');
    expect(decoded!.bytes.length).toBeGreaterThan(10);

    const r1 = makeReport({ id: 'FB-20261226-111111' });
    const r2 = makeReport({ id: 'FB-20261226-222222', screenshotDataUrl: null, summary: '第二条同图闪烁' });
    const zipBytes = buildAgentDiagnosticZip([r1, r2], DEFAULT_AGENT_PROMPT_OPTIONS);
    const unzipped = unzipSync(zipBytes);

    expect(Object.keys(unzipped).sort()).toEqual([
      'AGENT-PROMPT.md',
      'reports/FB-20261226-111111.json',
      'reports/FB-20261226-222222.json',
      'screenshots/FB-20261226-111111.webp',
    ]);

    const prompt = strFromU8(unzipped['AGENT-PROMPT.md']!);
    expect(prompt).toContain('批量玩家问题反馈排查与优化包（共 2 条）');
    expect(prompt).toContain('screenshots/FB-20261226-111111.webp');
    expect(prompt).toContain('reports/FB-20261226-111111.json');
    expect(prompt).toContain('自动聚类发现的高频共性热点');

    const json1 = JSON.parse(strFromU8(unzipped['reports/FB-20261226-111111.json']!)) as Record<string, unknown>;
    expect(json1.screenshotDataUrl).toBeUndefined();
    expect(json1.screenshotFile).toBe('screenshots/FB-20261226-111111.webp');
    expect(Array.isArray(json1.inferredSourceHints)).toBe(true);
    expect(Array.isArray(json1.detectedAnomalies)).toBe(true);
    expect(unzipped['screenshots/FB-20261226-111111.webp']!.length).toBe(decoded!.bytes.length);

    // Batch text prompt works standalone without ZIP hints too
    const batchMd = formatBatchReportsForAgent([r1, r2], DEFAULT_AGENT_PROMPT_OPTIONS);
    expect(batchMd).toContain('FB-20261226-111111');
    expect(batchMd).toContain('FB-20261226-222222');
  });
});
