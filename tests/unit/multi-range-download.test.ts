import { afterEach, describe, expect, it } from 'vitest';
import {
  buildChunkPlan,
  parseTotalSizeFromContentRange,
  runMultiRangeDownloadToWriter,
  sanitizePickerFilename,
  supportsMultiRangeDiskDownload,
  type DiskWriter,
} from '../../src/client/lib/multi-range-download';

function createMemoryDiskWriter(totalSize: number) {
  const output = new Uint8Array(totalSize);
  let activeWrites = 0;
  let maxConcurrentWrites = 0;
  let closed = false;
  let aborted = false;

  const writer: DiskWriter = {
    async write(position, data) {
      activeWrites += 1;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
      // Small async yield to catch any accidental concurrent write race
      await new Promise((r) => setTimeout(r, 2));
      output.set(data, position);
      activeWrites -= 1;
    },
    async close() {
      closed = true;
    },
    async abort() {
      aborted = true;
    },
  };

  return {
    writer,
    output,
    getStats: () => ({ maxConcurrentWrites, closed, aborted }),
  };
}

function makePatternBytes(size: number): Uint8Array {
  const buf = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) {
    buf[i] = (i * 31 + 17) & 0xff;
  }
  return buf;
}

describe('multi-range concurrent disk-streaming downloader', () => {
  it('sanitizes picker filenames, parses Content-Range totals, and plans exact non-overlapping chunks', () => {
    expect(sanitizePickerFilename('朝朝:办公室/无雾*.mp4')).toBe('朝朝_办公室_无雾_.mp4');
    expect(sanitizePickerFilename('...hidden.mp4')).toBe('hidden.mp4');
    expect(sanitizePickerFilename('')).toBe('download.bin');

    expect(parseTotalSizeFromContentRange('bytes 0-0/53291002')).toBe(53291002);
    expect(parseTotalSizeFromContentRange('bytes 0-0/*')).toBeNull();
    expect(parseTotalSizeFromContentRange(null)).toBeNull();

    const plan = buildChunkPlan(10_003, 4_000);
    expect(plan).toEqual([
      { index: 0, start: 0, end: 3999, size: 4000 },
      { index: 1, start: 4000, end: 7999, size: 4000 },
      { index: 2, start: 8000, end: 10002, size: 2003 },
    ]);
    expect(plan.reduce((acc, c) => acc + c.size, 0)).toBe(10_003);
  });

  it('reconstructs exact bytes across out-of-order concurrent chunks while strictly serializing disk writes', async () => {
    const source = makePatternBytes(25_777);
    const mem = createMemoryDiskWriter(source.byteLength);

    const mockFetch: typeof fetch = async (_input, init) => {
      const range = new Headers(init?.headers).get('range') || '';
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!m) return new Response('Bad Range', { status: 416 });
      const start = Number(m[1]);
      const end = Number(m[2]);
      // Make earlier chunks slower than later chunks to force out-of-order completion
      const delayMs = start === 0 && end > 0 ? 30 : start === 4096 ? 15 : 2;
      await new Promise((r) => setTimeout(r, delayMs));
      const slice = source.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(slice.byteLength),
          'content-range': `bytes ${start}-${end}/${source.byteLength}`,
        },
      });
    };

    const result = await runMultiRangeDownloadToWriter({
      url: 'https://lvtushouji.xyz/api/gdrive/tickets/t1/download',
      writer: mem.writer,
      concurrency: 4,
      chunkSizeBytes: 4096,
      retryDelaysMs: [5, 10],
      fetchImpl: mockFetch,
    });

    expect(result.status).toBe('completed');
    expect(result.totalBytes).toBe(source.byteLength);
    expect(mem.getStats()).toEqual({ maxConcurrentWrites: 1, closed: true, aborted: false });
    expect(mem.output).toEqual(source);
  });

  it('recovers cleanly from truncated TCP streams and transient 502 responses', async () => {
    const source = makePatternBytes(12_000);
    const mem = createMemoryDiskWriter(source.byteLength);
    let probeCalls = 0;
    let chunk1Calls = 0;
    let chunk2Calls = 0;

    const mockFetch: typeof fetch = async (_input, init) => {
      const range = new Headers(init?.headers).get('range') || '';
      if (range === 'bytes=0-0') {
        probeCalls += 1;
        if (probeCalls === 1) return new Response('Bad Gateway', { status: 502 });
        return new Response(source.slice(0, 1), {
          status: 206,
          headers: { 'content-range': `bytes 0-0/${source.byteLength}` },
        });
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
      const start = Number(m[1]);
      const end = Number(m[2]);
      if (start === 4000) {
        chunk1Calls += 1;
        // First attempt returns truncated half-chunk!
        if (chunk1Calls === 1) {
          const truncated = source.slice(start, start + 1500);
          return new Response(truncated, {
            status: 206,
            headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
          });
        }
      }
      if (start === 8000) {
        chunk2Calls += 1;
        if (chunk2Calls === 1) return new Response('Gateway Timeout', { status: 504 });
      }
      const slice = source.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
      });
    };

    const result = await runMultiRangeDownloadToWriter({
      url: 'https://lvtushouji.xyz/api/gdrive/tickets/t2/download',
      writer: mem.writer,
      concurrency: 3,
      chunkSizeBytes: 4000,
      maxRetries: 3,
      retryDelaysMs: [5, 10, 15],
      fetchImpl: mockFetch,
    });

    expect(result.status).toBe('completed');
    expect(probeCalls).toBe(2);
    expect(chunk1Calls).toBe(2);
    expect(chunk2Calls).toBe(2);
    expect(mem.getStats()).toEqual({ maxConcurrentWrites: 1, closed: true, aborted: false });
    expect(mem.output).toEqual(source);
  });

  it('fails fast on 403/404 or 200-without-206 and always aborts writer cleanly', async () => {
    const mem403 = createMemoryDiskWriter(1024);
    let calls403 = 0;
    await expect(
      runMultiRangeDownloadToWriter({
        url: 'https://lvtushouji.xyz/api/gdrive/tickets/revoked/download',
        writer: mem403.writer,
        retryDelaysMs: [5],
        fetchImpl: async () => {
          calls403 += 1;
          return Response.json({ error: '该云盘分享已被撤销' }, { status: 403 });
        },
      }),
    ).rejects.toThrow('该云盘分享已被撤销');
    expect(calls403).toBe(1);
    expect(mem403.getStats()).toEqual({ maxConcurrentWrites: 0, closed: false, aborted: true });

    const mem200 = createMemoryDiskWriter(1024);
    await expect(
      runMultiRangeDownloadToWriter({
        url: 'https://lvtushouji.xyz/api/gdrive/tickets/no-range/download',
        writer: mem200.writer,
        retryDelaysMs: [5],
        fetchImpl: async () => new Response('FULL-BODY', { status: 200 }),
      }),
    ).rejects.toThrow('不支持多线程分片');
    expect(mem200.getStats()).toEqual({ maxConcurrentWrites: 0, closed: false, aborted: true });
  });

  it('cancels cleanly when AbortController aborts mid-download', async () => {
    const source = makePatternBytes(16_000);
    const mem = createMemoryDiskWriter(source.byteLength);
    const controller = new AbortController();

    const mockFetch: typeof fetch = async (_input, init) => {
      const range = new Headers(init?.headers).get('range') || '';
      if (range === 'bytes=0-0') {
        return new Response(source.slice(0, 1), {
          status: 206,
          headers: { 'content-range': `bytes 0-0/${source.byteLength}` },
        });
      }
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    };

    const result = await runMultiRangeDownloadToWriter({
      url: 'https://lvtushouji.xyz/api/gdrive/tickets/cancel/download',
      writer: mem.writer,
      signal: controller.signal,
      concurrency: 2,
      chunkSizeBytes: 4000,
      fetchImpl: mockFetch,
    });

    expect(result.status).toBe('cancelled');
    expect(mem.getStats().closed).toBe(false);
    expect(mem.getStats().aborted).toBe(true);
  });

  describe('supportsMultiRangeDiskDownload device gating', () => {
    const originalWindow = globalThis.window;
    const originalNavigator = globalThis.navigator;

    afterEach(() => {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true,
        writable: true,
      });
    });

    function mockBrowserEnv(opts: {
      ua: string;
      platform?: string;
      maxTouchPoints?: number;
      mobileHint?: boolean;
      coarseTouchOnly?: boolean;
      hasSavePicker: boolean;
      isSecureContext?: boolean;
    }) {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          isSecureContext: opts.isSecureContext ?? true,
          showSaveFilePicker: opts.hasSavePicker ? async () => ({}) : undefined,
          matchMedia: (query: string) => ({
            matches:
              query === '(pointer: coarse) and (hover: none)' ? Boolean(opts.coarseTouchOnly) : false,
          }),
        },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: {
          userAgent: opts.ua,
          platform: opts.platform ?? 'Win32',
          maxTouchPoints: opts.maxTouchPoints ?? 0,
          userAgentData:
            opts.mobileHint === undefined ? undefined : { mobile: opts.mobileHint },
        },
      });
    }

    it('enables turbo disk download on desktop Chrome/Edge (including touch laptops with trackpad)', () => {
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36',
        platform: 'Win32',
        maxTouchPoints: 10,
        coarseTouchOnly: false,
        hasSavePicker: true,
      });
      expect(supportsMultiRangeDiskDownload()).toBe(true);
    });

    it('blocks Android Chrome even in Desktop Site mode and blocks all Safari / iPadOS devices', () => {
      // Android phone with "Desktop site" enabled spoofs X11 Linux UA, still has coarse touch-only pointer
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: true,
      });
      expect(supportsMultiRangeDiskDownload()).toBe(false);

      // iPadOS Desktop Website mode reports Macintosh + MacIntel + multi-touch
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
        coarseTouchOnly: false,
        hasSavePicker: true,
      });
      expect(supportsMultiRangeDiskDownload()).toBe(false);

      // macOS Safari has no showSaveFilePicker
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
        coarseTouchOnly: false,
        hasSavePicker: false,
      });
      expect(supportsMultiRangeDiskDownload()).toBe(false);
    });
  });
});
