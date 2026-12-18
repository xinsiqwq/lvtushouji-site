import { afterEach, describe, expect, it } from 'vitest';
import { detectAppleBrowserAdvice } from '../../src/shared/in-app-browser';
import {
  buildDownloadUrlForRoute,
  buildStripeUrlsForRoute,
  clearDownloadAccelClientCache,
  isOriginOnCooldown,
  markOriginUnhealthy,
  probeOriginDownloadSpeed,
  selectBestDownloadRoute,
} from '../../src/client/lib/download-accel';
import {
  buildChunkPlan,
  createMemoryBlobWriter,
  parseTotalSizeFromContentRange,
  recommendDownloadMode,
  resolveTurboDownloadPlan,
  runMultiRangeDownloadToWriter,
  sanitizeAndroidSafFilename,
  sanitizePickerFilename,
  supportsMultiRangeDiskDownload,
  type DiskWriter,
} from '../../src/client/lib/multi-range-download';
import { checkOpfsQuota, OpfsQuotaError } from '../../src/client/lib/opfs-download';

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
    const originalWorker = globalThis.Worker;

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
      Object.defineProperty(globalThis, 'Worker', {
        value: originalWorker,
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
      hasOpfs?: boolean;
      storageEstimate?: { quota: number; usage: number };
      isSecureContext?: boolean;
    }) {
      Object.defineProperty(globalThis, 'Worker', {
        configurable: true,
        writable: true,
        value: opts.hasOpfs ? class MockWorker {} : undefined,
      });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          isSecureContext: opts.isSecureContext ?? true,
          location: { origin: 'https://lvtushouji.xyz' },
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
          storage: opts.hasOpfs || opts.storageEstimate
            ? {
                getDirectory: opts.hasOpfs ? async () => ({}) : undefined,
                estimate: opts.storageEstimate ? async () => opts.storageEstimate! : undefined,
              }
            : undefined,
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

    it('resolves adaptive mobile/desktop turbo plans by device capability and file size', () => {
      const MB = 1024 * 1024;

      // Desktop Chrome: unlimited disk streaming for >= 8 MB
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36',
        platform: 'MacIntel',
        maxTouchPoints: 0,
        coarseTouchOnly: false,
        hasSavePicker: true,
      });
      expect(resolveTurboDownloadPlan(5 * MB)).toBeNull();
      expect(resolveTurboDownloadPlan(50 * MB)?.mode).toBe('disk');
      expect(resolveTurboDownloadPlan(2_000 * MB)?.mode).toBe('disk');
      expect(resolveTurboDownloadPlan(2_000 * MB)?.concurrency).toBe(6);

      // Android Chrome (even in Desktop Site mode): <= 200 MB zero-picker memory-auto; > 200 MB disk picker
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: true,
      });
      const androidSmall = resolveTurboDownloadPlan(120 * MB);
      expect(androidSmall?.mode).toBe('memory-auto');
      expect(androidSmall?.requiresSavePicker).toBe(false);
      expect(androidSmall?.concurrency).toBe(5);
      const androidLarge = resolveTurboDownloadPlan(450 * MB);
      expect(androidLarge?.mode).toBe('disk');
      expect(androidLarge?.requiresSavePicker).toBe(true);
      expect(androidLarge?.isAndroid).toBe(true);

      // Android browser without showSaveFilePicker: <= 200 MB memory-auto, > 200 MB unsupported
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: false,
      });
      expect(resolveTurboDownloadPlan(120 * MB)?.mode).toBe('memory-auto');
      expect(resolveTurboDownloadPlan(250 * MB)).toBeNull();

      // iPhone Safari: <= 150 MB memory-manual (explicit tap save), > 150 MB null (OOM safety)
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: false,
      });
      const iosSmall = resolveTurboDownloadPlan(100 * MB);
      expect(iosSmall?.mode).toBe('memory-manual');
      expect(iosSmall?.requiresManualSaveTap).toBe(true);
      expect(iosSmall?.concurrency).toBe(4);
      expect(resolveTurboDownloadPlan(180 * MB)).toBeNull();

      // macOS Safari: <= 200 MB memory-auto, > 200 MB null (recommends Chrome/Edge)
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
        coarseTouchOnly: false,
        hasSavePicker: false,
      });
      expect(resolveTurboDownloadPlan(150 * MB)?.mode).toBe('memory-auto');
      expect(resolveTurboDownloadPlan(260 * MB)).toBeNull();

      // Blocked WeChat/QQ in-app browser: always null
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 MicroMessenger/8.0.50',
        platform: 'iPhone',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: false,
      });
      expect(resolveTurboDownloadPlan(50 * MB)).toBeNull();
    });

    it('sanitizes Android SAF filenames to avoid Chromium non-ASCII bug and enforces memory writer integrity + ceiling', async () => {
      expect(sanitizeAndroidSafFilename('15.mp4')).toBe('15.mp4');
      expect(sanitizeAndroidSafFilename('朝朝.mp4')).toBe('朝朝.mp4');
      expect(sanitizeAndroidSafFilename('朝朝办公室无雾原片.mp4')).toBe('download.mp4');
      expect(sanitizeAndroidSafFilename('朝朝_clip01_高清版.mp4')).toBe('clip01.mp4');

      // Out-of-order chunk assembly into Blob with exact byte verification
      const source = makePatternBytes(18_432);
      const memWriter = createMemoryBlobWriter();
      const mockFetch: typeof fetch = async (_input, init) => {
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);
        await new Promise((r) => setTimeout(r, start === 0 ? 15 : 2));
        const slice = source.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const okRes = await runMultiRangeDownloadToWriter({
        url: 'https://lvtushouji.xyz/api/vault/download/vt_mem_ok',
        writer: memWriter.writer,
        concurrency: 4,
        chunkSizeBytes: 4096,
        maxTotalBytes: 20_000,
        fetchImpl: mockFetch,
      });
      expect(okRes.status).toBe('completed');
      const blob = memWriter.getBlob();
      expect(blob).not.toBeNull();
      expect(blob!.type).toBe('application/octet-stream');
      expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(source);

      // Server-probed size exceeding maxTotalBytes fails fast before downloading chunks
      const memTooBig = createMemoryBlobWriter();
      await expect(
        runMultiRangeDownloadToWriter({
          url: 'https://lvtushouji.xyz/api/vault/download/vt_too_big',
          writer: memTooBig.writer,
          maxTotalBytes: 10_000,
          fetchImpl: mockFetch,
        }),
      ).rejects.toThrow('上限');
      expect(memTooBig.getBlob()).toBeNull();
    });

    it('detects Apple browser variants accurately for tailored recommendations', () => {
      const macSafari = detectAppleBrowserAdvice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
        { platform: 'MacIntel', maxTouchPoints: 0 },
      );
      expect(macSafari.isMacSafari).toBe(true);
      expect(macSafari.isIos).toBe(false);

      const macChrome = detectAppleBrowserAdvice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36',
        { platform: 'MacIntel', maxTouchPoints: 0 },
      );
      expect(macChrome.isMacSafari).toBe(false);
      expect(macChrome.isApple).toBe(true);

      const iosChrome = detectAppleBrowserAdvice(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 CriOS/136.0.0.0 Mobile/15E148 Safari/604.1',
        { platform: 'iPhone', maxTouchPoints: 5 },
      );
      expect(iosChrome.isIos).toBe(true);
      expect(iosChrome.isIosThirdParty).toBe(true);
      expect(iosChrome.browserLabel).toBe('Chrome (iOS)');

      const ipadSafari = detectAppleBrowserAdvice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
        { platform: 'MacIntel', maxTouchPoints: 5 },
      );
      expect(ipadSafari.isIos).toBe(true);
      expect(ipadSafari.isIosSafari).toBe(true);
      expect(ipadSafari.isMacSafari).toBe(false);
    });

    it('unlocks OPFS flash streaming up to 1 GB on iPhone/Android and 2 GB on macOS Safari/Firefox with quota guard', async () => {
      const MB = 1024 * 1024;

      // iPhone Safari with OPFS: 600 MB -> opfs-manual (4 threads), > 1 GB -> null
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: false,
        hasOpfs: true,
        storageEstimate: { quota: 500 * MB, usage: 100 * MB },
      });
      const iosOpfs = resolveTurboDownloadPlan(600 * MB);
      expect(iosOpfs?.mode).toBe('opfs-manual');
      expect(iosOpfs?.usesOpfs).toBe(true);
      expect(iosOpfs?.concurrency).toBe(4);
      expect(resolveTurboDownloadPlan(1_200 * MB)).toBeNull();
      // 400 MB free < 600 * 2.1 MB -> quota guard rejects before downloading
      await expect(checkOpfsQuota(600 * MB)).rejects.toBeInstanceOf(OpfsQuotaError);
      await expect(checkOpfsQuota(100 * MB)).resolves.toBeUndefined();

      // Android Chrome with OPFS: 600 MB -> opfs-auto (zero folder picker!), 1.5 GB -> disk picker
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Linux; Android 15; V2454A) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        coarseTouchOnly: true,
        hasSavePicker: true,
        hasOpfs: true,
      });
      expect(resolveTurboDownloadPlan(600 * MB)?.mode).toBe('opfs-auto');
      expect(resolveTurboDownloadPlan(600 * MB)?.requiresSavePicker).toBe(false);
      expect(resolveTurboDownloadPlan(1_500 * MB)?.mode).toBe('disk');

      // macOS Safari with OPFS: 1.5 GB -> opfs-auto (6 threads), 2.5 GB -> null
      mockBrowserEnv({
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
        coarseTouchOnly: false,
        hasSavePicker: false,
        hasOpfs: true,
      });
      expect(resolveTurboDownloadPlan(1_500 * MB)?.mode).toBe('opfs-auto');
      expect(resolveTurboDownloadPlan(1_500 * MB)?.concurrency).toBe(6);
      expect(resolveTurboDownloadPlan(2_500 * MB)).toBeNull();
    });

    it('auto-races acceleration origins and seamlessly fails over to primary origin when an accel node breaks', async () => {
      const pickedFast = selectBestDownloadRoute({
        primaryOrigin: 'https://lvtushouji.xyz',
        primaryProbe: { origin: 'https://lvtushouji.xyz', ok: true, latencyMs: 220, colo: 'LAX' },
        accelProbes: [
          { origin: 'https://dl1.example.xyz', ok: false, latencyMs: null, colo: null, error: 'timeout' },
          { origin: 'https://dl2.example.xyz', ok: true, latencyMs: 65, colo: 'HKG' },
        ],
        edgeChunkCacheEnabled: true,
      });
      expect(pickedFast.isAccelerated).toBe(true);
      expect(pickedFast.activeOrigin).toBe('https://dl2.example.xyz');
      expect(pickedFast.colo).toBe('HKG');
      expect(buildDownloadUrlForRoute('/api/gdrive/tickets/t1/download', pickedFast)).toBe(
        'https://dl2.example.xyz/api/gdrive/tickets/t1/download',
      );

      // Dead or slower accel origin stays on primary
      const pickedPrimary = selectBestDownloadRoute({
        primaryOrigin: 'https://lvtushouji.xyz',
        primaryProbe: { origin: 'https://lvtushouji.xyz', ok: true, latencyMs: 90, colo: 'SIN' },
        accelProbes: [
          { origin: 'https://dl1.example.xyz', ok: false, latencyMs: null, colo: null },
          { origin: 'https://dl2.example.xyz', ok: true, latencyMs: 110, colo: 'LAX' },
        ],
        edgeChunkCacheEnabled: true,
      });
      expect(pickedPrimary.isAccelerated).toBe(false);
      expect(buildDownloadUrlForRoute('/api/gdrive/tickets/t1/download', pickedPrimary)).toBe(
        '/api/gdrive/tickets/t1/download',
      );

      // Mid-probe failover: accel origin throws network error -> auto-switches to fallbackUrl
      const source = makePatternBytes(8192);
      const mem = createMemoryDiskWriter(source.byteLength);
      const seenUrls: string[] = [];
      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        seenUrls.push(urlStr);
        if (urlStr.startsWith('https://dl-dead.example.xyz')) {
          throw new TypeError('Failed to fetch');
        }
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);
        const slice = source.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const res = await runMultiRangeDownloadToWriter({
        url: 'https://dl-dead.example.xyz/api/gdrive/tickets/t9/download',
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t9/download',
        writer: mem.writer,
        concurrency: 2,
        chunkSizeBytes: 4096,
        fetchImpl: mockFetch,
      });
      expect(res.status).toBe('completed');
      expect(res.usedFallbackUrl).toBe(true);
      expect(seenUrls[0]).toContain('dl-dead.example.xyz');
      expect(seenUrls.some((u) => u.startsWith('https://lvtushouji.xyz/'))).toBe(true);
      expect(mem.output).toEqual(source);
    });

    it('stripes concurrent chunks across multiple fast origins, prunes a failing secondary origin, and keeps disk writes strictly serialized', async () => {
      const source = makePatternBytes(32_768);
      const mem = createMemoryDiskWriter(source.byteLength);
      const hitOrigins = new Set<string>();

      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        hitOrigins.add(new URL(urlStr).origin);
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);
        await new Promise((r) => setTimeout(r, 4));
        const slice = source.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const res = await runMultiRangeDownloadToWriter({
        url: 'https://lvtushouji.xyz/api/gdrive/tickets/t11/download',
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t11/download',
        stripeUrls: [
          'https://lvtushouji.xyz/api/gdrive/tickets/t11/download',
          'https://dl2.lvtushouji.dpdns.org/api/gdrive/tickets/t11/download',
        ],
        writer: mem.writer,
        concurrency: 4,
        chunkSizeBytes: 4096,
        fetchImpl: mockFetch,
      });
      expect(res.status).toBe('completed');
      expect(hitOrigins.has('https://lvtushouji.xyz')).toBe(true);
      expect(hitOrigins.has('https://dl2.lvtushouji.dpdns.org')).toBe(true);
      expect(mem.getStats()).toEqual({ maxConcurrentWrites: 1, closed: true, aborted: false });
      expect(mem.output).toEqual(source);
    });

    it('runs time-boxed 3-stream concurrent speed probe and caps transfer cleanly', async () => {
      const requestedUrls: string[] = [];
      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        requestedUrls.push(urlStr);
        const chunk = new Uint8Array(64 * 1024);
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (init?.signal?.aborted || sent >= 4) {
              try {
                controller.close();
              } catch {
                /* already closed */
              }
              return;
            }
            await new Promise((r) => setTimeout(r, 15));
            if (init?.signal?.aborted) {
              try {
                controller.close();
              } catch {
                /* already closed */
              }
              return;
            }
            sent += 1;
            controller.enqueue(chunk);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'x-edge-colo': 'HKG',
          },
        });
      };

      const res = await probeOriginDownloadSpeed(
        'https://dl1.lvtushouji.dpdns.org',
        256 * 1024,
        1_200,
        mockFetch,
      );
      expect(requestedUrls.length).toBe(3);
      expect(requestedUrls.every((u) => u.includes('/api/gdrive/accel-speed?bytes=262144'))).toBe(true);
      expect(res.ok).toBe(true);
      expect(res.colo).toBe('HKG');
      expect(res.bytesTransferred).toBe(3 * 4 * 64 * 1024);
      expect(res.speedBytesPerSec).not.toBeNull();
      expect((res.speedBytesPerSec ?? 0) > 0).toBe(true);
    });

    it('rejects low-ping throttled accel nodes via throughput-first routing and switches to faster accel during peak slowdown', () => {
      // Off-peak case: dl1 has lower ping (214ms) than primary (471ms) but is throttled to 210 KB/s vs 11.46 MB/s
      const offPeak = selectBestDownloadRoute({
        primaryOrigin: 'https://lvtushouji.xyz',
        primaryProbe: {
          origin: 'https://lvtushouji.xyz',
          ok: true,
          latencyMs: 471,
          colo: 'SEA',
          speedBytesPerSec: 11.46 * 1024 * 1024,
        },
        accelProbes: [
          {
            origin: 'https://dl1.lvtushouji.dpdns.org',
            ok: true,
            latencyMs: 214,
            colo: 'HKG',
            speedBytesPerSec: 210 * 1024,
          },
          {
            origin: 'https://dl2.lvtushouji.dpdns.org',
            ok: true,
            latencyMs: 273,
            colo: 'LHR',
            speedBytesPerSec: 6.05 * 1024 * 1024,
          },
        ],
        edgeChunkCacheEnabled: true,
      });
      expect(offPeak.isAccelerated).toBe(false);
      expect(offPeak.activeOrigin).toBe('https://lvtushouji.xyz');
      // Both primary (11.46 MB/s) and dl2 (6.05 MB/s >= 30%) are included for multi-origin striping, while slow dl1 (210 KB/s) is excluded!
      expect(offPeak.stripeOrigins?.map((s) => s.origin)).toEqual([
        'https://lvtushouji.xyz',
        'https://dl2.lvtushouji.dpdns.org',
      ]);
      expect(buildStripeUrlsForRoute('/api/gdrive/tickets/t1/download', offPeak)).toEqual([
        'https://lvtushouji.xyz/api/gdrive/tickets/t1/download',
        'https://dl2.lvtushouji.dpdns.org/api/gdrive/tickets/t1/download',
      ]);

      // Evening peak case: primary slows to 800 KB/s, dl1 still throttled (210 KB/s), dl2 delivers 6.05 MB/s -> picks dl2!
      const eveningPeak = selectBestDownloadRoute({
        primaryOrigin: 'https://lvtushouji.xyz',
        primaryProbe: {
          origin: 'https://lvtushouji.xyz',
          ok: true,
          latencyMs: 520,
          colo: 'SEA',
          speedBytesPerSec: 800 * 1024,
        },
        accelProbes: [
          {
            origin: 'https://dl1.lvtushouji.dpdns.org',
            ok: true,
            latencyMs: 214,
            colo: 'HKG',
            speedBytesPerSec: 210 * 1024,
          },
          {
            origin: 'https://dl2.lvtushouji.dpdns.org',
            ok: true,
            latencyMs: 273,
            colo: 'LHR',
            speedBytesPerSec: 6.05 * 1024 * 1024,
          },
        ],
        edgeChunkCacheEnabled: true,
      });
      expect(eveningPeak.isAccelerated).toBe(true);
      expect(eveningPeak.activeOrigin).toBe('https://dl2.lvtushouji.dpdns.org');
      expect(eveningPeak.colo).toBe('LHR');
    });

    it('fails over seamlessly to primary mid-download when an accel node stalls or crawls slowly', async () => {
      const source = makePatternBytes(16_384);
      const mem = createMemoryDiskWriter(source.byteLength);
      const seenUrls: string[] = [];

      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        seenUrls.push(urlStr);
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);
        const slice = source.slice(start, end + 1);
        // Simulate crawling accel node (~50 KB/s -> 4 KiB takes 80ms), fast primary (2ms)
        if (urlStr.startsWith('https://dl-slow.example.xyz') && end > 0) {
          await new Promise((r) => setTimeout(r, 85));
        }
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const res = await runMultiRangeDownloadToWriter({
        url: 'https://dl-slow.example.xyz/api/gdrive/tickets/t10/download',
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t10/download',
        writer: mem.writer,
        concurrency: 1,
        chunkSizeBytes: 4096,
        slowFailoverWindowMs: 60,
        slowFailoverBytesPerSec: 200 * 1024,
        fetchImpl: mockFetch,
      });
      expect(res.status).toBe('completed');
      expect(res.usedFallbackUrl).toBe(true);
      expect(seenUrls[0]).toContain('dl-slow.example.xyz');
      expect(seenUrls.some((u) => u.startsWith('https://lvtushouji.xyz/'))).toBe(true);
      expect(mem.output).toEqual(source);
    });

    it('accurately recommends turbo vs direct download across single-origin, multi-origin, weak-link, and iOS scenarios', () => {
      const MB = 1024 * 1024;
      const androidOpfs = {
        mode: 'opfs-auto' as const,
        concurrency: 5,
        maxTotalBytes: 1024 * MB,
        memoryFallbackMaxBytes: 200 * MB,
        isAndroid: true,
        isIos: false,
        usesOpfs: true,
        requiresSavePicker: false,
        requiresManualSaveTap: false,
      };
      const iosManual = {
        mode: 'opfs-manual' as const,
        concurrency: 4,
        maxTotalBytes: 1024 * MB,
        memoryFallbackMaxBytes: 150 * MB,
        isAndroid: false,
        isIos: true,
        usesOpfs: true,
        requiresSavePicker: false,
        requiresManualSaveTap: true,
      };
      const desktopDisk = {
        mode: 'disk' as const,
        concurrency: 6,
        maxTotalBytes: Number.MAX_SAFE_INTEGER,
        memoryFallbackMaxBytes: 0,
        isAndroid: false,
        isIos: false,
        usesOpfs: false,
        requiresSavePicker: true,
        requiresManualSaveTap: false,
      };

      // 1. Probing in progress -> neutral pending (never guesses prematurely!)
      expect(
        recommendDownloadMode({ fileSizeBytes: 120 * MB, plan: androidOpfs, isProbing: true })
          .preferred,
      ).toBe('pending');

      // 2. Single fast OR medium origin (2.5 MB/s or 11.46 MB/s, high RTT 450ms, stripeCount=1) -> DIRECT!
      // Single-origin HTTP/2 coalesces fetch streams onto 1 pipe, so direct download is faster/cleaner.
      expect(
        recommendDownloadMode({
          fileSizeBytes: 120 * MB,
          plan: androidOpfs,
          stripeCount: 1,
          measuredSpeedBytesPerSec: 3.5 * MB,
          latencyMs: 450,
        }).preferred,
      ).toBe('direct');
      expect(
        recommendDownloadMode({
          fileSizeBytes: 120 * MB,
          plan: desktopDisk,
          stripeCount: 1,
          measuredSpeedBytesPerSec: 11.46 * MB,
          latencyMs: 471,
        }).preferred,
      ).toBe('direct');

      // 3. Multi-origin striping (>= 2 fast origins, +53% combined gain) on large files -> TURBO!
      const multiAndroid = recommendDownloadMode({
        fileSizeBytes: 120 * MB,
        plan: androidOpfs,
        stripeCount: 2,
        measuredSpeedBytesPerSec: 11.46 * MB,
        combinedStripeSpeedBytesPerSec: 17.51 * MB,
      });
      expect(multiAndroid.preferred).toBe('turbo');
      expect(multiAndroid.reason).toContain('2 个高速节点');

      // 4. Even with 2 fast origins, a small 20 MB file (or 40 MB on iOS manual) -> DIRECT (faster than picker/OPFS tap)
      expect(
        recommendDownloadMode({
          fileSizeBytes: 20 * MB,
          plan: desktopDisk,
          stripeCount: 2,
          measuredSpeedBytesPerSec: 11.46 * MB,
          combinedStripeSpeedBytesPerSec: 17.51 * MB,
        }).preferred,
      ).toBe('direct');
      expect(
        recommendDownloadMode({
          fileSizeBytes: 40 * MB,
          plan: iosManual,
          stripeCount: 2,
          measuredSpeedBytesPerSec: 10 * MB,
          combinedStripeSpeedBytesPerSec: 16 * MB,
        }).preferred,
      ).toBe('direct');
      expect(
        recommendDownloadMode({
          fileSizeBytes: 120 * MB,
          plan: iosManual,
          stripeCount: 2,
          measuredSpeedBytesPerSec: 10 * MB,
          combinedStripeSpeedBytesPerSec: 16 * MB,
        }).preferred,
      ).toBe('turbo');

      // 5. Fragile slow single link (< 1.2 MB/s) on large file (>= 50 MB) -> TURBO for chunk retry safety
      expect(
        recommendDownloadMode({
          fileSizeBytes: 150 * MB,
          plan: androidOpfs,
          stripeCount: 1,
          measuredSpeedBytesPerSec: 700 * 1024,
        }).preferred,
      ).toBe('turbo');

      // 6. Small file (< 8 MB, plan=null) -> DIRECT immediately even while probing
      expect(
        recommendDownloadMode({ fileSizeBytes: 4 * MB, plan: null, isProbing: true }).preferred,
      ).toBe('direct');

      // 7. Chrome RTT-derived effectiveType='3g' MUST NOT override real measured speed (3.02 MB/s) -> DIRECT!
      expect(
        recommendDownloadMode({
          fileSizeBytes: 572 * MB,
          plan: androidOpfs,
          stripeCount: 1,
          measuredSpeedBytesPerSec: 3.02 * MB,
          latencyMs: 836,
          effectiveConnectionType: '3g',
        }).preferred,
      ).toBe('direct');
    });

    it('actively aborts a hung/crawling in-flight accel stream and finishes seamlessly on primary fallback', async () => {
      const source = makePatternBytes(12_288);
      const mem = createMemoryDiskWriter(source.byteLength);
      let hungAborted = false;
      const seenOrigins: string[] = [];

      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        seenOrigins.push(new URL(urlStr).origin);
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);

        // Probe on dl1 succeeds; actual chunk on dl1 hangs at 1 byte forever until actively aborted by watchdog!
        if (urlStr.startsWith('https://dl1.hung.example') && end > 0) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(source.slice(start, start + 1));
              init?.signal?.addEventListener(
                'abort',
                () => {
                  hungAborted = true;
                  try {
                    controller.error(new DOMException('Aborted', 'AbortError'));
                  } catch {
                    /* ignore */
                  }
                },
                { once: true },
              );
            },
          });
          return new Response(stream, {
            status: 206,
            headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
          });
        }

        const slice = source.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const degradedOrigins: string[] = [];
      const res = await runMultiRangeDownloadToWriter({
        url: 'https://dl1.hung.example/api/gdrive/tickets/t12/download',
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t12/download',
        writer: mem.writer,
        concurrency: 2,
        chunkSizeBytes: 6144,
        slowFailoverWindowMs: 80,
        slowFailoverBytesPerSec: 100 * 1024,
        retryDelaysMs: [10, 20],
        fetchImpl: mockFetch,
        onOriginDegraded: (badOrigin) => {
          degradedOrigins.push(badOrigin);
        },
      });

      expect(hungAborted).toBe(true);
      expect(res.status).toBe('completed');
      expect(res.usedFallbackUrl).toBe(true);
      expect(degradedOrigins).toContain('https://dl1.hung.example');
      expect(seenOrigins).toContain('https://lvtushouji.xyz');
      expect(mem.output).toEqual(source);
    });

    it('puts unhealthy acceleration origins on a 3-minute cooldown so subsequent selections skip them', () => {
      clearDownloadAccelClientCache();
      expect(isOriginOnCooldown('https://dl1.lvtushouji.dpdns.org')).toBe(false);
      markOriginUnhealthy('https://dl1.lvtushouji.dpdns.org/', '实测掉速至 20 KB/s');
      expect(isOriginOnCooldown('https://dl1.lvtushouji.dpdns.org')).toBe(true);
      expect(isOriginOnCooldown('https://dl2.lvtushouji.dpdns.org')).toBe(false);
      clearDownloadAccelClientCache();
      expect(isOriginOnCooldown('https://dl1.lvtushouji.dpdns.org')).toBe(false);
    });

    it('never falsely blacklists a healthy accel node during slow cold-start TTFB or moderate per-thread multi-stream throughput', async () => {
      const source = makePatternBytes(24_576);
      const mem = createMemoryDiskWriter(source.byteLength);
      const degradedOrigins: string[] = [];

      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);

        // Simulate realistic cold Google Drive TTFB (120ms > slowFailoverWindowMs=80ms, < headerTimeoutMs=320ms),
        // followed by healthy fast streaming across 3 concurrent threads.
        if (urlStr.startsWith('https://dl1.aws.example') && end > 0) {
          await new Promise((r) => setTimeout(r, 120));
        }
        const slice = source.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const res = await runMultiRangeDownloadToWriter({
        url: 'https://dl1.aws.example/api/gdrive/tickets/t13/download',
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t13/download',
        writer: mem.writer,
        concurrency: 3,
        chunkSizeBytes: 8192,
        slowFailoverWindowMs: 80,
        slowFailoverBytesPerSec: 120 * 1024,
        fetchImpl: mockFetch,
        onOriginDegraded: (origin) => degradedOrigins.push(origin),
      });

      expect(res.status).toBe('completed');
      expect(res.usedFallbackUrl).toBe(false);
      expect(degradedOrigins).toEqual([]);
      expect(mem.output).toEqual(source);
    });

    it('never abandons the last working accel origin onto an unhealthy/dead primary on temporary speed dips', async () => {
      const source = makePatternBytes(16_384);
      const mem = createMemoryDiskWriter(source.byteLength);
      const seenOrigins: string[] = [];
      const degradedOrigins: string[] = [];

      const mockFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        seenOrigins.push(new URL(urlStr).origin);
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);

        // Simulate a brief speed dip on dl1 while primary (lvtushouji.xyz) is known unhealthy (`fallbackHealthy: false`)
        if (urlStr.startsWith('https://dl1.aws.example') && end > 0) {
          await new Promise((r) => setTimeout(r, 90));
        }
        const slice = source.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
        });
      };

      const res = await runMultiRangeDownloadToWriter({
        url: 'https://dl1.aws.example/api/gdrive/tickets/t14/download',
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t14/download',
        fallbackHealthy: false,
        writer: mem.writer,
        concurrency: 2,
        chunkSizeBytes: 8192,
        slowFailoverWindowMs: 60,
        slowFailoverBytesPerSec: 200 * 1024,
        fetchImpl: mockFetch,
        onOriginDegraded: (origin) => degradedOrigins.push(origin),
      });

      expect(res.status).toBe('completed');
      expect(res.usedFallbackUrl).toBe(false);
      expect(degradedOrigins).toEqual([]);
      expect(seenOrigins.every((o) => o === 'https://dl1.aws.example')).toBe(true);
      expect(mem.output).toEqual(source);
    });

    it('P1-12/P1-42/P1-43/P2-34: enforces Content-Range & ETag validation, probe timeout stripe failover, EOF retry accounting, and close() failure cleanup', async () => {
      // 1. Probe timeout fails over to next healthy stripe origin before primary
      const source = makePatternBytes(8192);
      const mem1 = createMemoryDiskWriter(source.byteLength);
      const seenOrigins: string[] = [];
      const mockTimeoutProbeFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        seenOrigins.push(new URL(urlStr).origin);
        if (urlStr.startsWith('https://dl1.hang.example')) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Timed out', 'TimeoutError')),
              { once: true },
            );
          });
        }
        const range = new Headers(init?.headers).get('range') || '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(m[1]);
        const end = Number(m[2]);
        return new Response(source.slice(start, end + 1), {
          status: 206,
          headers: {
            'content-range': `bytes ${start}-${end}/${source.byteLength}`,
            etag: '"v1-abc"',
          },
        });
      };

      const res1 = await runMultiRangeDownloadToWriter({
        url: 'https://dl1.hang.example/api/gdrive/tickets/t15/download',
        stripeUrls: [
          'https://dl1.hang.example/api/gdrive/tickets/t15/download',
          'https://dl2.healthy.example/api/gdrive/tickets/t15/download',
        ],
        fallbackUrl: 'https://lvtushouji.xyz/api/gdrive/tickets/t15/download',
        fallbackHealthy: false,
        writer: mem1.writer,
        concurrency: 2,
        chunkSizeBytes: 4096,
        probeTimeoutMs: 60,
        fetchImpl: mockTimeoutProbeFetch,
      });
      expect(res1.status).toBe('completed');
      expect(res1.usedFallbackUrl).toBe(false);
      expect(seenOrigins).toContain('https://dl2.healthy.example');
      expect(seenOrigins).not.toContain('https://lvtushouji.xyz');
      expect(mem1.output).toEqual(source);

      // 2. Rejects mismatched ETag across chunk responses (fail fast without writing corrupt bytes)
      const mem2 = createMemoryDiskWriter(source.byteLength);
      await expect(
        runMultiRangeDownloadToWriter({
          url: 'https://lvtushouji.xyz/api/gdrive/tickets/t16/download',
          writer: mem2.writer,
          concurrency: 1,
          chunkSizeBytes: 4096,
          retryDelaysMs: [5],
          fetchImpl: async (_input, init) => {
            const range = new Headers(init?.headers).get('range') || '';
            if (range === 'bytes=0-0') {
              return new Response(source.slice(0, 1), {
                status: 206,
                headers: {
                  'content-range': `bytes 0-0/${source.byteLength}`,
                  etag: '"v1"',
                },
              });
            }
            const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
            const start = Number(m[1]);
            const end = Number(m[2]);
            return new Response(source.slice(start, end + 1), {
              status: 206,
              headers: {
                'content-range': `bytes ${start}-${end}/${source.byteLength}`,
                etag: '"v2-mutated"',
              },
            });
          },
        }),
      ).rejects.toThrow('变更');
      expect(mem2.getStats().aborted).toBe(true);

      // 3. P1-43: Chunk exactly aligned to 512 KiB that errors right after flushing all bytes
      // still increments completedChunks on retry entry instead of throwing incomplete chunk error.
      const exact512k = makePatternBytes(512 * 1024);
      const mem3 = createMemoryDiskWriter(exact512k.byteLength);
      let chunk0Attempt = 0;
      const res3 = await runMultiRangeDownloadToWriter({
        url: 'https://lvtushouji.xyz/api/gdrive/tickets/t17/download',
        writer: mem3.writer,
        concurrency: 1,
        chunkSizeBytes: 512 * 1024,
        retryDelaysMs: [5],
        fetchImpl: async (_input, init) => {
          const range = new Headers(init?.headers).get('range') || '';
          if (range === 'bytes=0-0') {
            return new Response(exact512k.slice(0, 1), {
              status: 206,
              headers: { 'content-range': `bytes 0-0/${exact512k.byteLength}` },
            });
          }
          chunk0Attempt += 1;
          let pullStep = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              pullStep += 1;
              if (pullStep === 1) {
                controller.enqueue(exact512k);
                return;
              }
              // Simulate a TCP reset right after the final byte flushed a full 512 KiB block
              controller.error(new TypeError('network reset after EOF'));
            },
          });
          return new Response(stream, {
            status: 206,
            headers: { 'content-range': `bytes 0-${exact512k.byteLength - 1}/${exact512k.byteLength}` },
          });
        },
      });
      expect(res3.status).toBe('completed');
      expect(chunk0Attempt).toBe(1);
      expect(mem3.output).toEqual(exact512k);

      // 4. P2-34: If writer.close() throws, safeAbortWriter() MUST still execute to clean up temp storage
      let closeThrewAborted = false;
      const failingCloseWriter: DiskWriter = {
        async write() {},
        async close() {
          throw new Error('disk flush failed');
        },
        async abort() {
          closeThrewAborted = true;
        },
      };
      await expect(
        runMultiRangeDownloadToWriter({
          url: 'https://lvtushouji.xyz/api/gdrive/tickets/t18/download',
          writer: failingCloseWriter,
          concurrency: 1,
          chunkSizeBytes: 4096,
          fetchImpl: async (_input, init) => {
            const range = new Headers(init?.headers).get('range') || '';
            const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
            const start = Number(m[1]);
            const end = Number(m[2]);
            return new Response(source.slice(start, end + 1), {
              status: 206,
              headers: { 'content-range': `bytes ${start}-${end}/${source.byteLength}` },
            });
          },
        }),
      ).rejects.toThrow('disk flush failed');
      expect(closeThrewAborted).toBe(true);
    });
  });
});
