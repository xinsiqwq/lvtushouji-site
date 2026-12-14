const FPS = 24;
export const FRAME_WIDTH = 1280;
export const FRAME_HEIGHT = 720;
export type VideoExportSupport = { codec: boolean; recorder: string | null };
export type DrawFrame = (ctx: CanvasRenderingContext2D, seconds: number) => Promise<void>;
const config: VideoEncoderConfig = {
  codec: 'vp8', width: FRAME_WIDTH, height: FRAME_HEIGHT, bitrate: 3_000_000, framerate: FPS,
};

export async function videoExportSupport(): Promise<VideoExportSupport> {
  const recorder = typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
    ? ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((type) => MediaRecorder.isTypeSupported(type)) ?? null
    : null;
  const codec = typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined' &&
    await VideoEncoder.isConfigSupported(config).then((result) => !!result.supported, () => false);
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
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => { failed = true; resolve(); };
    });
    recorder.start();
    try {
      const start = performance.now();
      for (let i = 0; i < total; i++) {
        if (failed || recorder.state === 'inactive') throw new Error('浏览器录制中断');
        await render(i);
        const wait = (i + 1) * 1000 / FPS - (performance.now() - start);
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, wait)));
      }
    } finally {
      if (recorder.state !== 'inactive') recorder.stop();
    }
    await stopped;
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
  const support = await videoExportSupport();
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('无法创建短片画布');
  const total = Math.ceil(seconds * FPS);
  const render = async (i: number) => {
    signal.throwIfAborted();
    await draw(ctx, i / FPS);
    signal.throwIfAborted();
    if (i % 6 === 0) progress(i / total);
  };
  if (support.codec) {
    try { return await encode(canvas, total, render); }
    catch (error) {
      if (signal.aborted || !support.recorder || !(error instanceof DOMException)) throw error;
    }
  }
  if (support.recorder) return record(canvas, total, render, support.recorder);
  throw new Error('此设备暂不支持短片导出，仍可播放网页');
}
