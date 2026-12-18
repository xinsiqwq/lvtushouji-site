import { logClientEvent } from '../../lib/logger';

const FPS = 24;
export const FRAME_WIDTH = 1280;
export const FRAME_HEIGHT = 720;
export type VideoExportSupport = { codec: boolean; recorder: string | null };
export type DrawFrame = (ctx: CanvasRenderingContext2D, seconds: number) => Promise<void>;
const config: VideoEncoderConfig = {
  codec: 'vp8', width: FRAME_WIDTH, height: FRAME_HEIGHT, bitrate: 3_000_000, framerate: FPS,
};

function isSafariOrIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|Android/i.test(ua);
  return isIos || isSafari;
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

export async function videoExportSupport(): Promise<VideoExportSupport> {
  const preferMp4 = isSafariOrIosWebKit();
  const mimeCandidates = preferMp4
    ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm']
    : ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  const recorder =
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
      ? mimeCandidates.find((type) => {
          try {
            return MediaRecorder.isTypeSupported(type);
          } catch {
            return false;
          }
        }) ?? null
      : null;
  const codec =
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    (await VideoEncoder.isConfigSupported(config).then((result) => !!result.supported, () => false));
  return { codec, recorder };
}

// Small, silent VP8 WebM muxer. EBML sizes use a marker bit; all-ones means
// unknown length and is reserved. Cluster-relative timestamps are milliseconds.
function uint(value: number, width = 1): ArrayBuffer {
  while (value >= 256 ** width) width++;
  const bytes = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = value & 255;
    value = Math.floor(value / 256);
  }
  return bytes.buffer;
}

function ebml(id: number, ...parts: BlobPart[]) {
  const data = new Blob(parts);
  let width = 1;
  while (data.size >= 128 ** width - 1) width++;
  return new Blob([uint(id), uint(128 ** width + data.size, width), data]);
}

export function muxVp8(frames: { ms: number; key: boolean; data: ArrayBuffer }[], durationMs: number) {
  if (!frames.length || !frames[0].key) throw new Error('未生成可播放的关键帧');
  const header = ebml(0x1a45dfa3, ebml(0x4286, uint(1)), ebml(0x42f7, uint(1)),
    ebml(0x42f2, uint(4)), ebml(0x42f3, uint(8)), ebml(0x4282, 'webm'),
    ebml(0x4287, uint(2)), ebml(0x4285, uint(2)));
  const duration = new ArrayBuffer(8);
  new DataView(duration).setFloat64(0, durationMs);
  const info = ebml(0x1549a966, ebml(0x2ad7b1, uint(1_000_000)), ebml(0x4489, duration),
    ebml(0x4d80, 'Travel'), ebml(0x5741, 'Travel'));
  const tracks = ebml(0x1654ae6b, ebml(0xae, ebml(0xd7, uint(1)), ebml(0x73c5, uint(1)),
    ebml(0x83, uint(1)), ebml(0x86, 'V_VP8'), ebml(0x23e383, uint(Math.round(1e9 / FPS))),
    ebml(0xe0, ebml(0xb0, uint(FRAME_WIDTH)), ebml(0xba, uint(FRAME_HEIGHT)))));
  const clusters: Blob[] = [];
  let blocks: Blob[] = [], start = 0;
  for (const frame of frames) {
    if (frame.key) {
      if (blocks.length) clusters.push(ebml(0x1f43b675, ...blocks));
      start = frame.ms;
      blocks = [ebml(0xe7, uint(start))];
    }
    blocks.push(ebml(0xa3, uint(0x81), uint(frame.ms - start, 2), uint(frame.key ? 0x80 : 0), frame.data));
  }
  clusters.push(ebml(0x1f43b675, ...blocks));
  return new Blob([header, ebml(0x18538067, info, tracks, ...clusters)], { type: 'video/webm' });
}

async function encode(canvas: HTMLCanvasElement, total: number, render: (i: number) => Promise<void>) {
  const frames: Parameters<typeof muxVp8>[0] = [];
  let failure: Error | undefined;
  const encoder = new VideoEncoder({
    output(chunk) {
      const data = new ArrayBuffer(chunk.byteLength);
      chunk.copyTo(data);
      frames.push({ ms: Math.round(chunk.timestamp / 1000), key: chunk.type === 'key', data });
    },
    error(err) { failure = err; },
  });
  try {
    encoder.configure(config);
    for (let i = 0; i < total; i++) {
      await render(i);
      if (failure) throw failure;
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / FPS) });
      try { encoder.encode(frame, { keyFrame: i % (2 * FPS) === 0 }); }
      finally { frame.close(); }
      if (encoder.encodeQueueSize >= 8) await encoder.flush();
    }
    await encoder.flush();
    if (failure) throw failure;
    return muxVp8(frames, total * 1000 / FPS);
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

async function record(canvas: HTMLCanvasElement, total: number, render: (i: number) => Promise<void>, mimeType: string) {
  await render(0);
  const stream = canvas.captureStream(FPS);
  try {
    const recorder = new MediaRecorder(stream, { mimeType });
    const parts: Blob[] = [];
    let failed = false;
    recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    const stopped = new Promise<void>((resolve) => {
      const done = () => {
        if (stopTimer !== null) {
          clearTimeout(stopTimer);
          stopTimer = null;
        }
        resolve();
      };
      recorder.onstop = done;
      recorder.onerror = () => { failed = true; done(); };
    });
    recorder.start(250);
    try {
      const start = performance.now();
      for (let i = 0; i < total; i++) {
        if (failed || recorder.state === 'inactive') throw new Error('浏览器录制中断');
        await render(i);
        const wait = (i + 1) * 1000 / FPS - (performance.now() - start);
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, wait)));
      }
    } finally {
      if (recorder.state !== 'inactive') {
        stopTimer = setTimeout(() => { failed = true; }, 15_000);
        try {
          recorder.stop();
        } catch {
          failed = true;
        }
      }
    }
    await Promise.race([
      stopped,
      new Promise<void>((resolve) => setTimeout(() => { failed = true; resolve(); }, 15_000)),
    ]);
    if (stopTimer !== null) clearTimeout(stopTimer);
    if (failed || !parts.length) throw new Error('未收到浏览器录制结果');
    return new Blob(parts, { type: mimeType.split(';')[0] });
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

export async function exportYearbookVideo(
  seconds: number, draw: DrawFrame, signal: AbortSignal, progress: (fraction: number) => void,
) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('请先选择年度回忆内容');
  const startedAt = performance.now();
  const support = await videoExportSupport();
  const preferMp4Recorder = isSafariOrIosWebKit() && Boolean(support.recorder?.startsWith('video/mp4'));
  logClientEvent('info', 'yearbook', '开始导出年度回忆短片', {
    meta: { seconds, codec: support.codec, recorder: support.recorder, preferMp4Recorder },
  });

  const canvas = document.createElement('canvas');
  canvas.width = FRAME_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('无法创建短片画布');
  const total = Math.ceil(seconds * FPS);
  const render = async (i: number) => {
    assertNotAborted(signal);
    await draw(ctx, i / FPS);
    assertNotAborted(signal);
    if (i % 6 === 0) progress(i / total);
  };

  try {
    // On Safari/iOS prefer native MP4 via MediaRecorder because iOS Photos / QuickTime cannot play VP8 WebM.
    if (preferMp4Recorder && support.recorder) {
      const blob = await record(canvas, total, render, support.recorder);
      logClientEvent('info', 'yearbook', '年度回忆短片导出成功（MP4）', {
        durationMs: Math.round(performance.now() - startedAt),
        meta: { mime: blob.type, bytes: blob.size },
      });
      return blob;
    }

    if (support.codec) {
      try {
        const blob = await encode(canvas, total, render);
        logClientEvent('info', 'yearbook', '年度回忆短片导出成功（WebCodecs）', {
          durationMs: Math.round(performance.now() - startedAt),
          meta: { mime: blob.type, bytes: blob.size },
        });
        return blob;
      } catch (error) {
        const isAbort =
          signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError');
        if (isAbort || !support.recorder) throw error;
        logClientEvent('warn', 'yearbook', 'WebCodecs 编码失败，自动回退 MediaRecorder', {
          meta: {
            reason: error instanceof Error ? error.message.slice(0, 160) : String(error),
            fallbackMime: support.recorder,
          },
        });
      }
    }

    if (support.recorder) {
      const blob = await record(canvas, total, render, support.recorder);
      logClientEvent('info', 'yearbook', '年度回忆短片导出成功（MediaRecorder）', {
        durationMs: Math.round(performance.now() - startedAt),
        meta: { mime: blob.type, bytes: blob.size },
      });
      return blob;
    }

    throw new Error('此设备暂不支持短片导出，仍可播放网页');
  } catch (err) {
    if (!signal.aborted) {
      logClientEvent('error', 'yearbook', '年度回忆短片导出失败', {
        durationMs: Math.round(performance.now() - startedAt),
        meta: { reason: err instanceof Error ? err.message.slice(0, 200) : String(err) },
      });
    }
    throw err;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
