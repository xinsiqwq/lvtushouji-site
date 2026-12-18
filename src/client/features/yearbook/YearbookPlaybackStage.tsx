import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play } from 'lucide-react';
import type { Journey, Stop } from '../../../shared/types';
import type { YearbookConfig, YearbookRecord } from '../../../shared/v70-contracts';
import { triggerSafeBlobDownload } from '../../components/canvas-compat';
import { useNativeDialogLightDismiss } from '../../components/use-dialog-a11y';
import { logClientEvent } from '../../lib/logger';
import {
  exportYearbookVideo, FRAME_HEIGHT, FRAME_WIDTH, videoExportSupport, type DrawFrame,
} from './yearbook-video-export';

type Segment = YearbookConfig['transportSegments'][number];
export type YearbookJourney = Pick<Journey, 'id' | 'title' | 'startDate' | 'subtitle'> & {
  stops?: Stop[]; regions?: string[];
};
export type YearbookPhoto = { id: string; name: string; caption: string; previewUrl: string; takenAt: string | null };
export type YearbookStory = {
  yearbook: Pick<YearbookRecord, 'title' | 'yearStart' | 'yearEnd' | 'config'>;
  journeys: YearbookJourney[];
  media: YearbookPhoto[];
};
export const TRANSPORT: Record<Segment['mode'], string> = {
  flight: '飞机', train: '列车', drive: '自驾', hike: '徒步', ferry: '渡轮',
};
const PALETTES = {
  'ink-paper': ['#f6f3eb', '#172e39', '#a54732', '#d5ded9'],
  'deep-cosmos': ['#0d192b', '#eff5ff', '#92caff', '#203a55'],
  'warm-ochre': ['#39231d', '#fff4e0', '#ffbf6e', '#684735'],
};
const SECONDS = 4;
type Point = [number, number];
type MapFeature = { properties: { kind: string }; geometry: { coordinates: Point[][] } };
type Scene = { title: string; caption: string; date: string; photo?: string; segment?: Segment; journey?: YearbookJourney };

// The public API returns regions (or the stop name if a region is absent).
// Store the same labels for shared routes, without carrying stale private stops.
export function sharedYearbookConfig(config: YearbookConfig, journeys: YearbookJourney[]): YearbookConfig {
  const labels = new Map<string, string>();
  for (const trip of journeys) {
    for (const stop of trip.stops ?? []) {
      const label = (stop.region || stop.name).trim();
      labels.set(stop.name, label);
      labels.set(label, label);
    }
  }
  const transportSegments = config.transportSegments.flatMap(({ fromStop, toStop, mode }) => {
    const from = labels.get(fromStop), to = labels.get(toStop);
    return from && to ? [{ fromStop: from, toStop: to, mode }] : [];
  });
  return { ...config, transportSegments };
}

function matchesStop(stop: Stop, label: string) {
  return stop.name === label || stop.region?.trim() === label;
}

export function yearbookScenes({ yearbook, journeys, media }: YearbookStory): Scene[] {
  const { config } = yearbook;
  const scenes: Scene[] = [];
  const used = new Set<Segment>();
  for (const trip of journeys) {
    scenes.push({ title: trip.title, date: trip.startDate, caption: config.captions[trip.id] ?? trip.subtitle, journey: trip });
    const includes = (name: string) => trip.stops?.some((s) => matchesStop(s, name)) || trip.regions?.includes(name);
    for (const segment of config.transportSegments) {
      if (used.has(segment) || !includes(segment.fromStop) || !includes(segment.toStop)) continue;
      used.add(segment);
      scenes.push({ title: segment.fromStop + ' → ' + segment.toStop, caption: TRANSPORT[segment.mode],
        date: trip.title, journey: trip, segment });
    }
  }
  // Public responses contain regions only. Never re-fetch hidden stop coordinates.
  for (const segment of config.transportSegments) {
    if (!journeys.length || used.has(segment)) continue;
    const allStops = journeys.flatMap((j) => j.stops ?? []);
    const routeStops = [segment.fromStop, segment.toStop].map((name) =>
      allStops.find((s) => matchesStop(s, name))).filter((s): s is Stop => !!s);
    if (routeStops.length >= 2) {
      scenes.push({ title: segment.fromStop + ' → ' + segment.toStop, date: '旅程之间',
        caption: TRANSPORT[segment.mode], segment, journey: { ...journeys[0], stops: routeStops } });
      continue;
    }
    if (!journeys.some((j) => j.regions?.includes(segment.fromStop)) ||
        !journeys.some((j) => j.regions?.includes(segment.toStop))) continue;
    scenes.push({ title: segment.fromStop + ' → ' + segment.toStop, date: '路线示意',
      caption: TRANSPORT[segment.mode], segment });
  }
  for (const item of media) scenes.push({
    title: item.name, date: item.takenAt?.slice(0, 10) ?? '', photo: item.previewUrl,
    caption: config.captions[item.id] ?? item.caption,
  });
  return scenes;
}

function routeMap(scene: Scene, land: MapFeature[], palette: string[]) {
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const ctx = canvas.getContext('2d')!;
  const [paper, ink, accent, coast] = palette;
  const stops = scene.journey?.stops?.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng)) ?? [];
  const points = scene.segment
    ? [scene.segment.fromStop, scene.segment.toStop].map((name) => stops.find((s) => matchesStop(s, name))).filter((s): s is Stop => !!s)
    : stops;
  const geographic = points.length > 0 && (!scene.segment || points.length === 2);
  const labels = geographic ? points.map((p) => p.name) : scene.segment
    ? [scene.segment.fromStop, scene.segment.toStop] : scene.journey?.regions ?? [];
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let pixels: Point[];
  if (geographic) {
    const first = points[0].lng;
    const lon = (n: number) => ((n - first + 540) % 360) - 180;
    const xs = points.map((p) => lon(p.lng)), ys = points.map((p) => p.lat);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const aspect = Math.max(0.1, Math.cos((y0 + y1) * Math.PI / 360));
    const scale = Math.min(940 / Math.max(0.3, (x1 - x0) * aspect), 245 / Math.max(0.3, y1 - y0));
    const project = (x: number, y: number): Point =>
      [640 + (lon(x) - (x0 + x1) / 2) * scale * aspect, 294 - (y - (y0 + y1) / 2) * scale];
    pixels = points.map((p) => project(p.lng, p.lat));
    ctx.fillStyle = coast;
    ctx.strokeStyle = paper;
    for (const feature of land) {
      ctx.beginPath();
      for (const ring of feature.geometry.coordinates) {
        let last: number | undefined;
        for (const [x, y] of ring) {
          const [px, py] = project(x, y);
          if (last === undefined || Math.abs(px - last) > 180 * scale * aspect) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          last = px;
        }
      }
      ctx.fill('evenodd');
      ctx.stroke();
    }
  } else {
    pixels = labels.map((_, i) => [labels.length === 1 ? 640 : 190 + 900 * i / (labels.length - 1), 275 + (i % 2) * 65]);
    ctx.fillStyle = ink;
    ctx.font = '24px "Noto Sans SC", sans-serif';
    ctx.fillText('区域路线示意', 66, 148);
  }
  ctx.strokeStyle = ink;
  ctx.globalAlpha = 0.09;
  for (let x = 0; x < 1280; x += 80) ctx.strokeRect(x, 0, 80, 720);
  for (let y = 0; y < 720; y += 80) ctx.strokeRect(0, y, 1280, 80);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.setLineDash([10, 8]);
  ctx.beginPath();
  pixels.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.textAlign = 'center';
  ctx.font = '500 26px "Noto Sans SC",sans-serif';
  pixels.forEach(([x, y], i) => {
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = ink;
    if (pixels.length < 6 || !i || i === pixels.length - 1) ctx.fillText(labels[i], x, y + (i % 2 ? 44 : -24), 230);
  });
  return { canvas, pixels };
}

function makeRenderer(story: YearbookStory, scenes: Scene[], reduced: boolean): DrawFrame {
  const palette = PALETTES[story.yearbook.config.themeTone];
  let previous = -1, request = 0;
  let photo: HTMLImageElement | undefined;
  let map: ReturnType<typeof routeMap> | undefined;
  let land: MapFeature[] | undefined;
  return async (ctx, seconds) => {
    const generation = ++request;
    const index = Math.min(scenes.length - 1, Math.floor(seconds / SECONDS));
    const scene = scenes[index];
    if (!scene) return;
    if (index !== previous) {
      previous = -1;
      photo = undefined;
      map = undefined;
      if (scene.photo) {
        const url = new URL(scene.photo, location.origin);
        if (url.origin !== location.origin) throw new Error('图片来源不可用');
        const image = new Image();
        image.src = url.href;
        await image.decode();
        if (generation !== request) return;
        photo = image;
      } else {
        if (!land && scene.journey?.stops?.length) {
          land = await fetch('/atlas/basemap-v1.json').then((r) => r.json() as Promise<{ features: MapFeature[] }>)
            .then((geo: { features: MapFeature[] }) => geo.features.filter((f) => f.properties.kind === 'land'))
            .catch(() => []);
        }
        if (generation !== request) return;
        map = routeMap(scene, land ?? [], palette);
      }
      previous = index;
    }
    const [paper, ink, accent] = palette;
    const progress = reduced ? 1 : Math.min(1, (seconds / SECONDS - index) * 1.15);
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
    if (photo) {
      const scale = Math.min(1280 / photo.width, 530 / photo.height);
      const w = photo.width * scale, h = photo.height * scale;
      ctx.drawImage(photo, (1280 - w) / 2, (530 - h) / 2, w, h);
    }
    if (map) {
      ctx.drawImage(map.canvas, 0, 0);
      const { pixels } = map;
      if (pixels.length > 1) {
        const step = progress * (pixels.length - 1);
        const i = Math.min(pixels.length - 2, Math.floor(step));
        const [x, y] = pixels[i], [x2, y2] = pixels[i + 1];
        const t = step - i;
        ctx.save();
        ctx.translate(x + (x2 - x) * t, y + (y2 - y) * t);
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(0, 0, 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = paper;
        ctx.textAlign = 'center';
        ctx.font = 'bold 25px sans-serif';
        ctx.fillText(scene.segment ? TRANSPORT[scene.segment.mode][0] : '●', 0, 8);
        ctx.restore();
      }
    }
    ctx.fillStyle = paper;
    ctx.fillRect(0, 530, 1280, 190);
    ctx.fillStyle = ink;
    ctx.font = '500 42px "Noto Serif SC",serif';
    ctx.fillText(scene.title, 60, 603, 840);
    ctx.font = '26px "Noto Sans SC",sans-serif';
    ctx.fillText(scene.caption, 60, 665, 910);
    ctx.fillStyle = accent;
    ctx.textAlign = 'right';
    ctx.fillText(scene.date, 1220, 604, 265);
    ctx.font = '24px "JetBrains Mono",monospace';
    ctx.fillText((index + 1) + ' / ' + scenes.length, 1220, 665);
    ctx.textAlign = 'left';
    if (!photo) {
      ctx.fillStyle = ink;
      ctx.font = '500 30px "Noto Serif SC",serif';
      ctx.fillText(story.yearbook.title, 60, 70, 1120);
    }
  };
}

export function YearbookPlaybackStage({ story }: { story: YearbookStory }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bufferRef = useRef<HTMLCanvasElement | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  const closeConfirm = useCallback(() => confirm.current?.close(), []);
  useNativeDialogLightDismiss(confirm, closeConfirm);
  const [playing, setPlaying] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [available, setAvailable] = useState(false);
  const scenes = useMemo(() => yearbookScenes(story), [story]);
  const duration = scenes.length * SECONDS;
  const index = Math.min(scenes.length - 1, Math.floor(seconds / SECONDS));
  const renderer = useMemo(() => makeRenderer(story, scenes,
    matchMedia('(prefers-reduced-motion: reduce)').matches), [story, scenes]);

  useEffect(() => {
    void videoExportSupport().then((info) => setAvailable(!!(info.codec || info.recorder)));
    return () => {
      job.current?.abort();
      if (bufferRef.current) {
        bufferRef.current.width = 0;
        bufferRef.current.height = 0;
        bufferRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    setSeconds(0);
    setPlaying(false);
    setError('');
    return () => job.current?.abort();
  }, [renderer]);

  useEffect(() => {
    let live = true, frame = 0;
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !duration) return;
    if (!bufferRef.current) {
      const reusable = document.createElement('canvas');
      reusable.width = FRAME_WIDTH;
      reusable.height = FRAME_HEIGHT;
      bufferRef.current = reusable;
    }
    const buffer = bufferRef.current;
    if (buffer.width !== FRAME_WIDTH || buffer.height !== FRAME_HEIGHT) {
      buffer.width = FRAME_WIDTH;
      buffer.height = FRAME_HEIGHT;
    }
    const offscreen = buffer.getContext('2d');
    if (!offscreen) return;
    const start = performance.now();
    const from = Math.min(duration, seconds);
    const paint = async () => {
      const t = playing ? Math.min(duration, from + (performance.now() - start) / 1000) : from;
      try {
        await renderer(offscreen, t);
        if (live) ctx.drawImage(buffer, 0, 0);
      } catch {
        if (live) {
          ctx.clearRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
          setPlaying(false);
          setError('此画面暂不可用，请检查照片访问权限或切换到下一幕。');
        }
        return;
      }
      if (!live || !playing) return;
      setSeconds(t);
      if (t < duration) frame = requestAnimationFrame(paint);
      else setPlaying(false);
    };
    void paint();
    return () => { live = false; cancelAnimationFrame(frame); };
    // While playing, the animation owns the playhead. Seeking always pauses.
  }, [renderer, duration, playing, playing ? null : seconds]);

  async function download() {
    confirm.current?.close();
    const controller = new AbortController();
    job.current = controller;
    setError('');
    setProgress(0);
    try {
      const blob = await exportYearbookVideo(duration, makeRenderer(story, scenes, false), controller.signal, setProgress);
      if (controller.signal.aborted) return;
      const ext = blob.type.includes('mp4') ? '.mp4' : '.webm';
      triggerSafeBlobDownload(blob, story.yearbook.title + ext, 30_000);
    } catch (err) {
      if (!controller.signal.aborted) {
        logClientEvent('error', 'yearbook', '放映舞台短片导出异常', {
          meta: { reason: err instanceof Error ? err.message.slice(0, 180) : String(err) },
        });
        setError('短片导出失败，当前草稿已保留。可检查照片权限后重试。');
      }
    } finally {
      job.current = null;
      setProgress(null);
    }
  }

  if (!scenes.length) return <p className="rounded-3xl bg-surface px-8 py-16 text-center text-ink-muted">暂无可播放的旅程或照片。</p>;
  return (
    <section data-testid="yearbook-stage" aria-label="回忆放映" className="min-w-0">
      <canvas width={FRAME_WIDTH} height={FRAME_HEIGHT} className="block w-full rounded-2xl bg-surface" ref={canvas}
        role="img" aria-label={scenes[index]?.title} />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className="pill-cta-primary" onClick={() => {
          if (seconds >= duration) setSeconds(0);
          setPlaying(!playing);
        }}>{playing ? <Pause size={16} /> : <Play size={16} />}{playing ? '暂停' : '播放'}</button>
        <input aria-label="放映进度" type="range" min={0} max={duration} step={0.1}
          className="min-w-24 flex-1 accent-accent" value={Math.min(seconds, duration)}
          onChange={(e) => { setError(''); setPlaying(false); setSeconds(+e.currentTarget.value); }} />
        <span className="tabular-nums-mono text-xs">{Math.floor(seconds)} / {duration} 秒</span>
        {available && progress === null && (
          <button type="button" className="pill-cta-secondary" onClick={() => {
            setPlaying(false);
            confirm.current?.showModal();
          }}><Download size={16} />导出短片</button>
        )}
        {progress !== null && <button type="button" className="pill-cta-secondary" onClick={() => job.current?.abort()}>
          取消导出 · {Math.round(progress * 100)}%
        </button>}
      </div>
      <p className="text-sm text-ink-muted">{scenes[index]?.title}　{scenes[index]?.caption}</p>
      {error && <p role="alert">{error}</p>}
      <dialog
        ref={confirm}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-label="确认导出短片"
        className="m-auto max-w-[min(28rem,92vw)] rounded-3xl border border-hairline bg-page p-6 text-ink backdrop:bg-black/50"
      >
        <h2 className="font-editorial-serif text-xl">保存到这台设备？</h2>
        <p>已下载的副本无法远程撤回。请先确认照片、路线与字幕适合保存在本地。</p>
        <div className="flex justify-end gap-3">
          <button type="button" onClick={() => confirm.current?.close()} className="pill-cta-secondary">取消</button>
          <button type="button" onClick={download} className="pill-cta-primary">确认导出</button>
        </div>
      </dialog>
    </section>
  );
}

export default YearbookPlaybackStage;
