import { describe, expect, it } from 'vitest';
import shader from '../../src/client/features/universe/planet-shaders.ts?raw';
import gallery from '../../src/client/features/gallery/Exhibition3DView.tsx?raw';
import diagnostics from '../../public/sandstorm/js/perf-diag.js?raw';
import touch from '../../public/sandstorm/js/touch-hud.js?raw';
import stage from '../../src/client/features/yearbook/YearbookPlaybackStage.tsx?raw';
import { colorSortItem, sortByColor } from '../../src/client/features/gallery/color-sort';
import { muxVp8, videoExportSupport } from '../../src/client/features/yearbook/yearbook-video-export';
import { sharedYearbookConfig, yearbookScenes, type YearbookStory } from '../../src/client/features/yearbook/YearbookPlaybackStage';

describe('OGL visuals and public fallbacks', () => {
  it('guards every shader exponent base, including nested dot products', () => {
    expect(shader).toContain('pow(');
    for (const source of [shader, gallery]) {
      for (const match of source.matchAll(/\bpow\s*\(/g)) {
        let depth = 0, base = '';
        for (const char of source.slice(match.index! + match[0].length)) {
          if (char === ',' && !depth) break;
          if (char === '(') depth++;
          if (char === ')') depth--;
          base += char;
        }
        expect(base.trim()).toMatch(/^max\([\s\S]+,\s*0\.0001\s*\)$/);
      }
      expect(source).not.toMatch(/from ['"]three/);
    }
  });

  it('sorts saturated hues before neutrals without changing the original wall order', () => {
    const source = ['#fff', '#00f', '#0f0', '#000', '#f00'].map((dominantHex) => ({ dominantHex }));
    expect(sortByColor(source).map((i) => i.dominantHex)).toEqual(['#f00', '#0f0', '#00f', '#000', '#fff']);
    expect(source[0].dominantHex).toBe('#fff');
    expect(colorSortItem('n', 'invalid').saturation).toBe(0);
    expect(colorSortItem('b', '#0000FF').hue).toBe(240);
  });
});

describe('yearbook', () => {
  const story: YearbookStory = {
    yearbook: { title: '冬季', yearStart: '2026', yearEnd: '2026', config: {
      journeyIds: ['trip'], mediaIds: ['image'], captions: { image: '手写字幕' },
      transportSegments: [{ fromStop: '东岸', toStop: '北山', mode: 'train' }], themeTone: 'ink-paper',
    } },
    journeys: [{ id: 'trip', title: '越冬', regions: ['东岸', '北山'], subtitle: '', startDate: '2026-02-01' }],
    media: [{ id: 'image', previewUrl: '/api/files/p', name: '月升', caption: '', takenAt: null }],
  };
  it('uses visible records only and drops removed media and stale route labels', () => {
    expect(yearbookScenes(story).map((s) => s.caption)).toEqual(['', '列车', '手写字幕']);
    expect(yearbookScenes({ ...story, media: [], journeys: [] })).toEqual([]);
    expect(yearbookScenes({ ...story, journeys: [{ ...story.journeys[0], regions: ['北山'] }] })).toHaveLength(2);
  });
  it('shares playable regional routes without disclosing precise stop names or missing stops', () => {
    const stops = ['东岸', '北山'].map((region, i) => ({
      name: '私有站点' + i, region, lat: 25, lng: 121, date: '', note: '', mediaIds: [], id: String(i),
    }));
    const journeys = [{ ...story.journeys[0], regions: undefined, stops }];
    const config = sharedYearbookConfig({ ...story.yearbook.config, transportSegments: [
      { fromStop: '私有站点0', toStop: '私有站点1', mode: 'train' },
      { fromStop: '已删除', toStop: '私有站点1', mode: 'hike' },
    ] }, journeys);
    expect(config.transportSegments).toEqual(story.yearbook.config.transportSegments);
    expect(yearbookScenes({ ...story, journeys })[1].caption).toBe('列车');
    expect(sharedYearbookConfig(config, journeys)).toEqual(config);
  });
  it('disables unsupported video export and rejects missing keyframes', async () => {
    expect(await videoExportSupport()).toEqual({ codec: false, recorder: null });
    expect(() => muxVp8([], 1000)).toThrow();
    const blob = muxVp8([{ ms: 0, key: true, data: new ArrayBuffer(1) }], 1000);
    expect(blob.type).toBe('video/webm');
    expect([...new Uint8Array(await blob.slice(0, 4).arrayBuffer())]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(stage).toContain('已下载的副本无法远程撤回');
  });
});

it('keeps both HUDs isolated, throttled, bounded and free of HTML reconstruction', () => {
  for (const source of [diagnostics, touch]) {
    expect(source).toContain('(function (global)');
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    expect(source).toContain('dispose');
  }
  expect(diagnostics).toContain('global.PerfDiag');
  expect(diagnostics).toContain('1000 / 30');
  expect(diagnostics).toContain('Math.min(1, Math.max(0.65');
  expect(diagnostics).toContain('Math.ceil(count * 0.95)');
  expect(touch).toContain('global.TouchHud');
  expect(touch).toContain('pointercancel');
  expect(touch).toContain('lostpointercapture');
});
