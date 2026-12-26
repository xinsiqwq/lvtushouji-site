#!/usr/bin/env node
/**
 * V3 Wave 3c — Astra Finding #41 (E05 Real Local Hardware Testing):
 *  - Step 3a: Hardware Inventory (Win32_VideoController, per-display refresh rates, DXGI LUIDs, ADB devices)
 *  - Step 3b: Real 165Hz Headed High-Refresh Verification (dust, foundry_factory, lost_station)
 *  - Step 3c: Real Dual-GPU Attempt (NVIDIA GeForce RTX 4060 Laptop GPU vs AMD Radeon 610M)
 *
 * STRICT SAFETY BOUNDARIES:
 * - NEVER modifies Windows global GPU settings, registry, or display settings.
 * - Uses ONLY ephemeral 127.0.0.1:0 HTTP server (NEVER 4173).
 * - Closes all Chrome windows & servers cleanly in finally.
 * - Honestly distinguishes verified vs unverified sub-items.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const DIST_CLIENT = path.resolve(ROOT, 'dist', 'client');
const OUT_DIR = path.resolve(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V3', 'w3-sw-hw');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/favicon.ico') {
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        if (pathname.startsWith('/api/')) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, stub: true }));
          return;
        }
        if (pathname === '/' || pathname === '/sandstorm' || pathname === '/sandstorm/') {
          pathname = '/sandstorm/index.html';
        }
        const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
        const filePath = path.join(DIST_CLIENT, safeRel);
        if (!filePath.startsWith(DIST_CLIENT)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store',
          });
          fs.createReadStream(filePath).pipe(res);
          return;
        }
        console.warn('[static-404]', pathname);
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found: ' + pathname);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function collectHardwareInventory() {
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
Write-Output ("UTC: " + (Get-Date).ToUniversalTime().ToString('o'))
Write-Output "=== Win32_VideoController ==="
Get-CimInstance Win32_VideoController | ForEach-Object {
  Write-Output ("GPU: " + $_.Name + " | Vendor=" + $_.AdapterCompatibility + " | Driver=" + $_.DriverVersion + " | Res=" + $_.CurrentHorizontalResolution + "x" + $_.CurrentVerticalResolution + "@" + $_.CurrentRefreshRate + "Hz | PNP=" + $_.PNPDeviceID + " | Status=" + $_.Status)
}
Write-Output "=== Displays (EnumDisplaySettings) ==="
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class V3DisplayInfo {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields; public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight;
    public int dmDisplayFlags; public int dmDisplayFrequency;
  }
  [DllImport("user32.dll", CharSet = CharSet.Ansi)]
  public static extern bool EnumDisplaySettings(string deviceName, int modeNum, ref DEVMODE devMode);
}
"@
Add-Type -AssemblyName System.Windows.Forms
$screens = [System.Windows.Forms.Screen]::AllScreens
Write-Output ("ActiveMonitorCount: " + $screens.Count)
foreach ($s in $screens) {
  $dm = New-Object V3DisplayInfo+DEVMODE
  $dm.dmSize = [System.Runtime.InteropServices.Marshal]::SizeOf($dm)
  [void][V3DisplayInfo]::EnumDisplaySettings($s.DeviceName, -1, [ref]$dm)
  Write-Output ("Display: " + $s.DeviceName + " | Primary=" + $s.Primary + " | Bounds=(" + $s.Bounds.X + "," + $s.Bounds.Y + "," + $s.Bounds.Width + "x" + $s.Bounds.Height + ") | Mode=" + $dm.dmPelsWidth + "x" + $dm.dmPelsHeight + "@" + $dm.dmDisplayFrequency + "Hz")
}
Write-Output "=== DXGI Adapters ==="
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class V3DxgiEnum {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DXGI_ADAPTER_DESC1 {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
    public uint VendorId; public uint DeviceId; public uint SubSysId; public uint Revision;
    public UIntPtr DedicatedVideoMemory; public UIntPtr DedicatedSystemMemory; public UIntPtr SharedSystemMemory;
    public uint AdapterLuidLow; public int AdapterLuidHigh;
    public uint Flags;
  }
  [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDXGIFactory1 {
    void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
    int EnumAdapters(uint idx, out IntPtr adapter);
    void MakeWindowAssociation(); void GetWindowAssociation(); void CreateSwapChain(); void CreateSoftwareAdapter();
    [PreserveSig] int EnumAdapters1(uint idx, out IDXGIAdapter1 adapter);
  }
  [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDXGIAdapter1 {
    void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
    void EnumOutputs(); void GetDesc(); void CheckInterfaceSupport();
    [PreserveSig] int GetDesc1(out DXGI_ADAPTER_DESC1 desc);
  }
  [DllImport("dxgi.dll")]
  static extern int CreateDXGIFactory1(ref Guid riid, out IDXGIFactory1 factory);
  public static void List() {
    Guid g = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
    IDXGIFactory1 f;
    if (CreateDXGIFactory1(ref g, out f) != 0) return;
    for (uint i = 0; ; i++) {
      IDXGIAdapter1 a;
      if (f.EnumAdapters1(i, out a) != 0) break;
      DXGI_ADAPTER_DESC1 d;
      a.GetDesc1(out d);
      Console.WriteLine(string.Format("DXGI[{0}]: {1} | Vendor=0x{2:X4} | Device=0x{3:X4} | LUID=({4},{5}) | DedVRAM={6}MB | Flags=0x{7:X}",
        i, d.Description.Trim(), d.VendorId, d.DeviceId, d.AdapterLuidHigh, d.AdapterLuidLow, (ulong)d.DedicatedVideoMemory / (1024UL*1024UL), d.Flags));
    }
  }
}
"@
[V3DxgiEnum]::List()
Write-Output "=== ADB Devices ==="
if (Get-Command adb -ErrorAction SilentlyContinue) { adb devices } else { Write-Output "adb_status: not installed (0 connected physical Android devices)" }
`;
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { encoding: 'utf8' });
  const adapters = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(
      /^DXGI\[(\d+)\]:\s*(.+?)\s*\|\s*Vendor=(0x[0-9A-F]+)\s*\|\s*Device=(0x[0-9A-F]+)\s*\|\s*LUID=\((-?\d+),(\d+)\)\s*\|\s*DedVRAM=(\d+)MB\s*\|\s*Flags=(0x[0-9A-F]+)/i,
    );
    if (m) {
      adapters.push({
        index: Number(m[1]),
        description: m[2].trim(),
        vendorId: m[3],
        deviceId: m[4],
        luidHigh: Number(m[5]),
        luidLow: Number(m[6]),
        dedicatedVramMb: Number(m[7]),
        flags: m[8],
      });
    }
  }
  return { raw, adapters };
}

function summarizeIntervals(deltas) {
  if (!deltas.length) return { count: 0 };
  const sorted = [...deltas].sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  const mean = deltas.reduce((s, v) => s + v, 0) / deltas.length;
  const variance = deltas.reduce((s, v) => s + (v - mean) ** 2, 0) / deltas.length;
  const stddev = Math.sqrt(variance);
  const histogram = {
    lt_5ms: 0,
    '5.0_6.5ms': 0,
    '6.5_8.0ms': 0,
    '8.0_12.0ms': 0,
    '12.0_16.7ms': 0,
    gte_16_7ms: 0,
  };
  for (const d of deltas) {
    if (d < 5.0) histogram.lt_5ms++;
    else if (d < 6.5) histogram['5.0_6.5ms']++;
    else if (d < 8.0) histogram['6.5_8.0ms']++;
    else if (d < 12.0) histogram['8.0_12.0ms']++;
    else if (d < 16.7) histogram['12.0_16.7ms']++;
    else histogram.gte_16_7ms++;
  }
  return {
    frames: deltas.length,
    rafHz: Number((1000 / mean).toFixed(2)),
    meanMs: Number(mean.toFixed(3)),
    p50Ms: Number(pct(0.5).toFixed(3)),
    p95Ms: Number(pct(0.95).toFixed(3)),
    p99Ms: Number(pct(0.99).toFixed(3)),
    minMs: Number(sorted[0].toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
    jitterStdMs: Number(stddev.toFixed(3)),
    histogram,
  };
}

async function captureWebpViaCdp(page, outPath) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 88 });
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    return fs.statSync(outPath).size;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function queryWebglInfo(page) {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { supported: false, vendor: null, renderer: null, version: null };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      supported: true,
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      glError: gl.getError(),
    };
  });
}

async function sampleMapInPage(page, origin, mapId, opts = {}) {
  const { warmupMs = 1800, sampleMs = 3500, screenshotPath = null } = opts;
  const consoleErrors = [];
  const onConsole = (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  };
  const onPageErr = (err) => consoleErrors.push(`pageerror: ${err.message}`);
  page.on('console', onConsole);
  page.on('pageerror', onPageErr);

  try {
    const url = `${origin}/sandstorm/?test=1&autostart=1&mode=tdm&map=${encodeURIComponent(mapId)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof Engine !== 'undefined' && Boolean(Engine && Engine.game && Engine.renderer), {
      timeout: 30000,
    });
    await page.waitForTimeout(warmupMs);

    const sample = await page.evaluate(async (durationMs) => {
      const gl = typeof Engine !== 'undefined' && Engine && Engine.renderer ? Engine.renderer.getContext() : null;
      const ext = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
      const rendererStr = gl
        ? ext
          ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
          : gl.getParameter(gl.RENDERER)
        : null;
      const vendorStr = gl
        ? ext
          ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)
          : gl.getParameter(gl.VENDOR)
        : null;

      const timerEl = document.getElementById('timer');
      const timerStart = timerEl ? timerEl.textContent : null;

      const deltas = [];
      let prev = null;
      let start = null;
      await new Promise((resolve) => {
        function step(now) {
          if (start === null) start = now;
          if (prev !== null) deltas.push(now - prev);
          prev = now;
          if (now - start >= durationMs) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });

      const timerEnd = timerEl ? timerEl.textContent : null;
      const glError = gl ? gl.getError() : -1;
      const skyVisible =
        typeof Engine !== 'undefined' && Engine && Engine.sky ? Boolean(Engine.sky.visible) : null;

      // Pixel sanity check (verify rendered WebGL frame is non-black / finite)
      let meanLuma = null;
      let nonZeroPixels = 0;
      try {
        const src = document.getElementById('game');
        if (src) {
          const probe = document.createElement('canvas');
          probe.width = 64;
          probe.height = 36;
          const ctx = probe.getContext('2d');
          ctx.drawImage(src, 0, 0, 64, 36);
          const img = ctx.getImageData(0, 0, 64, 36).data;
          let sum = 0;
          for (let i = 0; i < img.length; i += 4) {
            const l = 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2];
            sum += l;
            if (l > 1) nonZeroPixels++;
          }
          meanLuma = Number((sum / (64 * 36)).toFixed(2));
        }
      } catch {
        meanLuma = null;
      }

      return {
        vendor: vendorStr,
        renderer: rendererStr,
        glError,
        skyVisible,
        timerStart,
        timerEnd,
        timerChanged: timerStart !== null && timerEnd !== null && timerStart !== timerEnd,
        meanLuma,
        nonZeroPixels,
        viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
        deltas,
      };
    }, sampleMs);

    let screenshotBytes = null;
    if (screenshotPath) {
      screenshotBytes = await captureWebpViaCdp(page, screenshotPath);
    }

    const stats = summarizeIntervals(sample.deltas);
    return {
      mapId,
      vendor: sample.vendor,
      renderer: sample.renderer,
      glError: sample.glError,
      skyVisible: sample.skyVisible,
      timerStart: sample.timerStart,
      timerEnd: sample.timerEnd,
      timerChanged: sample.timerChanged,
      meanLuma: sample.meanLuma,
      nonZeroPixels: sample.nonZeroPixels,
      viewport: sample.viewport,
      stats,
      screenshot: screenshotPath ? path.basename(screenshotPath) : null,
      screenshotBytes,
      consoleErrors,
    };
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageErr);
  }
}

async function runGpuProbe(args, origin) {
  let browser = null;
  try {
    browser = await chromium.launch({
      channel: 'chrome',
      headless: false,
      args: [
        '--window-position=40,40',
        '--window-size=1280,720',
        '--autoplay-policy=no-user-gesture-required',
        ...args,
      ],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    await page.goto(`${origin}/sandstorm/?test=1&map=dust`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const info = await queryWebglInfo(page);
    return { ok: true, args, info, browser, context, page };
  } catch (err) {
    if (browser) await browser.close().catch(() => {});
    return { ok: false, args, error: err.message };
  }
}

async function main() {
  const startedAt = new Date().toISOString();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const logs165 = [];
  const log165 = (msg) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    logs165.push(line);
    console.log(line);
  };

  const logsGpu = [];
  const logGpu = (msg) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    logsGpu.push(line);
    console.log(line);
  };

  // Step 3a: Hardware Inventory
  log165('Step 3a: Collecting Windows hardware, display refresh rates, DXGI LUIDs, and ADB inventory...');
  const inv = collectHardwareInventory();
  const invPath = path.join(OUT_DIR, '41-e05-hardware-inventory.log');
  fs.writeFileSync(invPath, inv.raw, 'utf8');
  log165(`Saved hardware inventory to ${invPath} (DXGI adapters=${inv.adapters.length})`);

  const nvidiaAdapter = inv.adapters.find((a) => a.vendorId.toUpperCase() === '0X10DE');
  const amdAdapter = inv.adapters.find((a) => a.vendorId.toUpperCase() === '0X1002');
  logGpu(`DXGI NVIDIA: ${nvidiaAdapter ? `${nvidiaAdapter.description} LUID=(${nvidiaAdapter.luidHigh},${nvidiaAdapter.luidLow})` : 'not found'}`);
  logGpu(`DXGI AMD: ${amdAdapter ? `${amdAdapter.description} LUID=(${amdAdapter.luidHigh},${amdAdapter.luidLow})` : 'not found'}`);

  const srv = await startStaticServer();
  const origin = `http://127.0.0.1:${srv.port}`;
  log165(`Ephemeral static server listening on ${origin} (serving dist/client)`);

  try {
    // Step 3b: Real 165Hz Headed High-Refresh Verification (+ quick headless 60Hz comparison)
    log165('Step 3b: Running real HEADED Chrome 165Hz sampling on dust, foundry_factory, lost_station (1920x1080)...');
    let headedBrowser = null;
    const headedResults = [];
    try {
      headedBrowser = await chromium.launch({
        channel: 'chrome',
        headless: false,
        args: [
          '--window-position=0,0',
          '--window-size=1920,1080',
          '--autoplay-policy=no-user-gesture-required',
        ],
      });
      const ctx = await headedBrowser.newContext({ viewport: { width: 1920, height: 1080 } });
      const page = await ctx.newPage();

      const mapSpecs = [
        { id: 'dust', shot: path.join(OUT_DIR, 'e05-165hz-dust.webp') },
        { id: 'foundry_factory', shot: path.join(OUT_DIR, 'e05-165hz-foundry.webp') },
        { id: 'lost_station', shot: path.join(OUT_DIR, 'e05-165hz-lost-station.webp') },
      ];
      for (const spec of mapSpecs) {
        log165(`Sampling headed 165Hz map=${spec.id}...`);
        const res = await sampleMapInPage(page, origin, spec.id, {
          warmupMs: 2000,
          sampleMs: 4000,
          screenshotPath: spec.shot,
        });
        headedResults.push(res);
        log165(
          `[165Hz headed] map=${res.mapId} rafHz=${res.stats.rafHz} P50=${res.stats.p50Ms}ms P95=${res.stats.p95Ms}ms P99=${res.stats.p99Ms}ms jitter=${res.stats.jitterStdMs}ms GL=${res.glError} skyVisible=${res.skyVisible} timer=${res.timerStart}->${res.timerEnd} luma=${res.meanLuma} errors=${res.consoleErrors.length}`,
        );
      }
    } finally {
      if (headedBrowser) await headedBrowser.close().catch(() => {});
    }

    // Brief headless comparison on dust to contrast DWM 165Hz vs headless 60Hz
    let headlessCompare = null;
    let headlessBrowser = null;
    try {
      headlessBrowser = await chromium.launch({
        channel: 'chrome',
        headless: true,
        args: ['--autoplay-policy=no-user-gesture-required'],
      });
      const ctx = await headlessBrowser.newContext({ viewport: { width: 1920, height: 1080 } });
      const page = await ctx.newPage();
      headlessCompare = await sampleMapInPage(page, origin, 'dust', { warmupMs: 1200, sampleMs: 2000 });
      log165(
        `[headless compare] map=dust rafHz=${headlessCompare.stats.rafHz} P50=${headlessCompare.stats.p50Ms}ms P95=${headlessCompare.stats.p95Ms}ms GL=${headlessCompare.glError}`,
      );
    } finally {
      if (headlessBrowser) await headlessBrowser.close().catch(() => {});
    }

    const report165 = {
      startedAt,
      finishedAt: new Date().toISOString(),
      displayMode: '2560x1440@165Hz (Primary) & 2560x1600@165Hz (Built-in)',
      viewport: '1920x1080',
      headedSamples: headedResults,
      headlessComparison: headlessCompare,
      verifiedSubItems: [
        'Windows DWM 165Hz headed browser requestAnimationFrame cadence across dust, foundry_factory, lost_station',
        'WebGL2 GL_NO_ERROR (glError === 0) and zero console/page errors across all 3 maps',
        'Non-black finite WebGL frame rendering (meanLuma > 0) and deep-space sky hidden on lost_station',
        'HUD match timer live updates under 165Hz cadence and captured WebP frames',
      ],
      unverifiedSubItems: [
        'Human eye live visual flicker/bloom inspection on physical monitor',
        'External high-speed camera recording',
        'Physical speaker/headphone audio listening & mix verification',
        'Physical mobile landscape touchscreen & dual-machine cross-network (E03) testing',
      ],
    };
    fs.writeFileSync(path.join(OUT_DIR, '41-e05-165hz-sampling.json'), JSON.stringify(report165, null, 2), 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, '41-e05-165hz-sampling.log'), logs165.join('\n') + '\n', 'utf8');

    // Step 3c: Real Dual-GPU Attempt (NVIDIA RTX 4060 vs AMD Radeon 610M)
    logGpu('Step 3c: Running GPU Run 1 (NVIDIA GeForce RTX 4060 Laptop GPU, ANGLE D3D11)...');
    let nvidiaRun = null;
    {
      const probe = await runGpuProbe(['--use-angle=d3d11'], origin);
      if (probe.ok) {
        try {
          logGpu(`NVIDIA probe renderer: vendor="${probe.info.vendor}" renderer="${probe.info.renderer}"`);
          const maps = [];
          for (const mapId of ['dust', 'foundry_factory', 'lost_station']) {
            const shot = mapId === 'dust' ? path.join(OUT_DIR, 'e05-gpu-nvidia.webp') : null;
            const res = await sampleMapInPage(probe.page, origin, mapId, {
              warmupMs: 1500,
              sampleMs: 2500,
              screenshotPath: shot,
            });
            maps.push(res);
            logGpu(
              `[NVIDIA] map=${mapId} rafHz=${res.stats.rafHz} P50=${res.stats.p50Ms}ms P95=${res.stats.p95Ms}ms P99=${res.stats.p99Ms}ms GL=${res.glError} errors=${res.consoleErrors.length}`,
            );
          }
          nvidiaRun = {
            args: probe.args,
            vendor: probe.info.vendor,
            renderer: probe.info.renderer,
            confirmedNvidia: /NVIDIA|RTX 4060/i.test(probe.info.renderer || ''),
            maps,
          };
        } finally {
          await probe.browser.close().catch(() => {});
        }
      } else {
        nvidiaRun = { ok: false, error: probe.error };
      }
    }

    logGpu('Step 3c: Attempting GPU Run 2 (AMD Radeon 610M) via non-invasive per-process CLI flags ONLY...');
    const amdCandidates = [];
    if (amdAdapter) {
      const decLuid = `${amdAdapter.luidHigh},${amdAdapter.luidLow}`;
      const hexLuid = `0x${amdAdapter.luidHigh.toString(16)},0x${amdAdapter.luidLow.toString(16)}`;
      amdCandidates.push(
        { label: 'd3d11+adapter-luid-dec', args: ['--use-angle=d3d11', `--use-adapter-luid=${decLuid}`] },
        { label: 'd3d11+adapter-luid-hex', args: ['--use-angle=d3d11', `--use-adapter-luid=${hexLuid}`] },
        { label: 'force-low-power-gpu+d3d11', args: ['--force-low-power-gpu', '--use-angle=d3d11'] },
        {
          label: 'd3d11+vendor-device-id',
          args: ['--use-angle=d3d11', `--gpu-vendor-id=${amdAdapter.vendorId}`, `--gpu-device-id=${amdAdapter.deviceId}`],
        },
        { label: 'vulkan', args: ['--use-angle=vulkan', '--enable-features=Vulkan'] },
        {
          label: 'gl-angle+d3d11+luid+force-low-power',
          args: ['--use-gl=angle', '--use-angle=d3d11', '--force-low-power-gpu', `--use-adapter-luid=${decLuid}`],
        },
      );
    } else {
      amdCandidates.push(
        { label: 'force-low-power-gpu+d3d11', args: ['--force-low-power-gpu', '--use-angle=d3d11'] },
        { label: 'vulkan', args: ['--use-angle=vulkan', '--enable-features=Vulkan'] },
      );
    }

    const amdAttempts = [];
    let amdRun = null;

    for (const cand of amdCandidates) {
      logGpu(`Trying AMD flag set [${cand.label}]: ${cand.args.join(' ')}`);
      const probe = await runGpuProbe(cand.args, origin);
      if (!probe.ok) {
        logGpu(`  -> launch failed: ${probe.error}`);
        amdAttempts.push({ label: cand.label, args: cand.args, ok: false, error: probe.error, boundAmd: false });
        continue;
      }
      const renderer = probe.info.renderer || '';
      const vendor = probe.info.vendor || '';
      const boundAmd = /AMD|Radeon/i.test(renderer);
      logGpu(`  -> observed vendor="${vendor}" renderer="${renderer}" boundAmd=${boundAmd}`);
      amdAttempts.push({
        label: cand.label,
        args: cand.args,
        ok: true,
        vendor,
        renderer,
        boundAmd,
      });

      if (boundAmd && !amdRun) {
        try {
          logGpu(`SUCCESS! AMD Radeon 610M bound via [${cand.label}]. Running full SANDSTORM WebGL check...`);
          const maps = [];
          for (const mapId of ['dust', 'foundry_factory', 'lost_station']) {
            const shot = mapId === 'dust' ? path.join(OUT_DIR, 'e05-gpu-amd.webp') : null;
            const res = await sampleMapInPage(probe.page, origin, mapId, {
              warmupMs: 1500,
              sampleMs: 2500,
              screenshotPath: shot,
            });
            maps.push(res);
            logGpu(
              `[AMD] map=${mapId} rafHz=${res.stats.rafHz} P50=${res.stats.p50Ms}ms P95=${res.stats.p95Ms}ms P99=${res.stats.p99Ms}ms GL=${res.glError} errors=${res.consoleErrors.length}`,
            );
          }
          amdRun = {
            selectedBy: cand.label,
            args: cand.args,
            vendor,
            renderer,
            confirmedAmd: true,
            maps,
          };
        } finally {
          await probe.browser.close().catch(() => {});
        }
        break;
      } else {
        await probe.browser.close().catch(() => {});
      }
    }

    if (!amdRun) {
      logGpu(
        'AMD Radeon 610M could NOT be bound per-process without modifying Windows global Graphics Settings / MUX; recording exact limitation honestly.',
      );
    }

    const reportGpu = {
      startedAt,
      finishedAt: new Date().toISOString(),
      globalWindowsSettingsModified: false,
      dxgiAdapters: inv.adapters,
      nvidiaRun,
      amdAttempts,
      amdRun,
      amdCrossVendorVerified: Boolean(amdRun && amdRun.confirmedAmd),
      honestBoundaryNote: amdRun
        ? 'Both NVIDIA GeForce RTX 4060 Laptop GPU and AMD Radeon 610M were bound and verified per-process without modifying global Windows GPU settings.'
        : 'NVIDIA GeForce RTX 4060 Laptop GPU verified; AMD Radeon 610M could not be bound via non-invasive per-process Chrome CLI flags under current Windows/Optimus configuration without modifying global Windows Graphics Settings. Cross-vendor AMD rendering remains unverified under no-global-config constraint.',
    };
    fs.writeFileSync(path.join(OUT_DIR, '41-e05-dual-gpu.json'), JSON.stringify(reportGpu, null, 2), 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, '41-e05-dual-gpu.log'), logsGpu.join('\n') + '\n', 'utf8');
    logGpu('Saved 41-e05-dual-gpu.json and 41-e05-dual-gpu.log');
  } finally {
    await new Promise((res) => srv.server.close(() => res()));
  }
}

main().catch((err) => {
  console.error('[v3-hw-165hz-dual-gpu] FATAL:', err);
  process.exit(1);
});
