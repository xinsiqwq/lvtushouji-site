#!/usr/bin/env node
/**
 * C08 (#35): Reproducible headless Chrome 3D WebGL map scene preview generator.
 *
 * Renders all 19 registered maps in MapGen.MAPS using their true 3D geometry,
 * materials, lighting, sky/space dome, and weather at 1280x720 WebP into
 * `public/sandstorm/assets/maps/<mapId>.webp`.
 *
 * Strict sanitization:
 * - No match started (Engine.game === null): zero players, zero bots, zero viewmodel, zero HUD.
 * - Lobby operator showcase and armory disabled.
 * - Curated per-map scenic cameras highlighting signature landmarks/mid/architecture
 *   while avoiding enemy spawn zones and wall clipping.
 * - Uses an isolated ephemeral HTTP server on 127.0.0.1:0 (never port 4173).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PUBLIC_DIR = path.resolve(ROOT, 'public');
const SANDSTORM_DIR = path.resolve(PUBLIC_DIR, 'sandstorm');
const OUT_DIR = path.resolve(SANDSTORM_DIR, 'assets', 'maps');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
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

/**
 * Curated per-map scenic cameras (pos, lookAt, fov).
 * Framed around mid / signature landmarks / architecture; excludes enemy spawn zones.
 */
const MAP_CAMERAS = {
  dust:              { pos: [20, 12.5, 16],    look: [-6, 2.2, -10],   fov: 58 },
  frost:             { pos: [-22, 12.0, 14],   look: [6, 2.0, -10],    fov: 58 },
  harbor:            { pos: [24, 13.5, 16],    look: [-4, 2.5, -8],    fov: 58 },
  mars:              { pos: [-20, 12.0, 16],   look: [6, 2.5, -10],    fov: 58 },
  ship:              { pos: [18, 12.5, 18],    look: [-4, 2.8, -10],   fov: 58 },
  skyline:           { pos: [18, 11.5, 16],    look: [-4, 3.8, -4],    fov: 60 },
  biolab:            { pos: [16, 6.4, 12],     look: [-4, 1.8, -6],    fov: 62 },
  orbital:           { pos: [16, 17.5, 22],    look: [-14, 9.0, -4],   fov: 62 },
  citadel:           { pos: [20, 13.0, 14],    look: [-4, 3.0, -10],   fov: 58 },
  iwanna:            { pos: [14, 11.0, 18],    look: [-2, 4.5, -10],   fov: 62 },
  neon_harbor:       { pos: [24, 11.5, 16],    look: [0, 2.2, -6],     fov: 60 },
  polar_outpost:     { pos: [-22, 11.0, 16],   look: [4, 2.2, -8],     fov: 60 },
  abandoned_mall:    { pos: [0, 8.8, 17],      look: [0, 1.8, -10],    fov: 62 },
  subway_station:    { pos: [14, 7.6, 16],     look: [-2, 1.4, -8],    fov: 62 },
  island_resort:     { pos: [24, 12.5, 18],    look: [-4, 2.2, -8],    fov: 58 },
  foundry_factory:   { pos: [19, 11.2, 16],    look: [0, 2.2, -4],     fov: 60 },
  ancient_courtyard: { pos: [20, 11.5, 15],    look: [-4, 2.6, -8],    fov: 58 },
  abyssal_base:      { pos: [12, 4.4, 12],     look: [-4, 1.8, -8],    fov: 64 },
  lost_station:      { pos: [18, 10.5, 16],    look: [-4, 3.0, -8],    fov: 62 },
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/' || pathname === '/sandstorm' || pathname === '/sandstorm/') {
          pathname = '/sandstorm/index.html';
        }
        const safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
        const filePath = path.join(PUBLIC_DIR, safePath);
        if (!filePath.startsWith(PUBLIC_DIR)) {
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

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const onlySet = onlyArg ? new Set(onlyArg.slice(7).split(',').map((s) => s.trim()).filter(Boolean)) : null;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}/sandstorm/?test=1&map=dust`;
  console.log(`[c08-capture] Ephemeral static server listening on http://127.0.0.1:${port}`);

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
  });

  const results = [];
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => {
      pageErrors.push(e.message);
      console.error('[c08-capture] PAGEERROR:', e.message);
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () =>
        typeof Engine !== 'undefined' &&
        typeof MapGen !== 'undefined' &&
        Engine.last > 0 &&
        Engine.renderer &&
        Engine.composer &&
        document.getElementById('loading')?.classList.contains('hidden'),
      { timeout: 60000 },
    );

    // Prepare clean scenic capture mode: high quality, exact 1280x720, zero HUD/lobby/armory/actors
    const mapIds = await page.evaluate(() => {
      Settings.data.quality = 'high';
      Settings.data.renderScale = 1;
      Settings.data.fxVig = true;
      Settings.data.sharpness = 0.35;
      Engine.applySettings(true);

      // Lock renderer drawing buffer to exact 1280x720
      Engine.renderer.setPixelRatio(1);
      Engine.renderer.setSize(1280, 720, false);
      if (Engine.composer) Engine.composer.setSize(1280, 720);
      if (Engine.final && Engine.final.uniforms && Engine.final.uniforms.res) {
        Engine.final.uniforms.res.value.set(1280, 720);
      }
      if (Engine.fxaa && Engine.fxaa.material && Engine.fxaa.material.uniforms) {
        if (Engine.fxaa.material.uniforms.resolution) {
          Engine.fxaa.material.uniforms.resolution.value.set(1 / 1280, 1 / 720);
        }
        if (Engine.fxaa.material.uniforms.res) {
          Engine.fxaa.material.uniforms.res.value.set(1280, 720);
        }
      }

      // Ensure no match, no actors, no lobby showcase, no armory, no UI overlays
      Engine.game = null;
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.armory) Engine.armory.open = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;

      // Stop background rAF loop so our manual camera/render frames are deterministic
      Engine._c08CapturePaused = true;
      const origLoop = Engine.loop;
      Engine.loop = function () {};
      Engine._c08OrigLoop = origLoop;

      return MapGen.MAPS.map((m) => m.id);
    });

    console.log(`[c08-capture] Found ${mapIds.length} registered maps: ${mapIds.join(', ')}`);
    if (mapIds.length !== 19) {
      throw new Error(`Expected 19 maps in MapGen.MAPS, got ${mapIds.length}`);
    }

    for (const mapId of mapIds) {
      if (onlySet && !onlySet.has(mapId)) continue;
      const camCfg = MAP_CAMERAS[mapId];
      if (!camCfg) throw new Error(`Missing camera config for map: ${mapId}`);

      const capture = await page.evaluate(async ({ mapId, camCfg }) => {
        await Engine.ensureMap(mapId, false);
        if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
        if (Engine.armory) Engine.armory.open = false;
        if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;

        // Sanitize any 3D tactical/spawn/site debug markers if present
        Engine.scene.traverse((obj) => {
          const n = String(obj.name || '').toLowerCase();
          if (n.includes('spawn') || n.includes('buyzone') || n.includes('tactical_marker')) {
            obj.visible = false;
          }
        });

        const cam = Engine.camera;
        cam.aspect = 1280 / 720;
        cam.fov = camCfg.fov || 60;
        cam.position.set(camCfg.pos[0], camCfg.pos[1], camCfg.pos[2]);
        cam.lookAt(camCfg.look[0], camCfg.look[1], camCfg.look[2]);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);

        // Check if camera is inside a solid world box or has immediate wall occlusion (< 3m)
        let insideBox = false;
        let frontClearDist = 999;
        if (Engine.world && Array.isArray(Engine.world.boxes)) {
          const [cx, cy, cz] = camCfg.pos;
          for (const b of Engine.world.boxes) {
            if (!b) continue;
            if (cx >= b.minX - 0.15 && cx <= b.maxX + 0.15 &&
                cy >= b.minY - 0.15 && cy <= b.maxY + 0.15 &&
                cz >= b.minZ - 0.15 && cz <= b.maxZ + 0.15) {
              insideBox = true;
              break;
            }
          }
          const dir = new THREE.Vector3(
            camCfg.look[0] - cx,
            camCfg.look[1] - cy,
            camCfg.look[2] - cz,
          ).normalize();
          for (const b of Engine.world.boxes) {
            if (!b) continue;
            const tx1 = dir.x !== 0 ? (b.minX - cx) / dir.x : (cx >= b.minX && cx <= b.maxX ? -1e9 : 1e9);
            const tx2 = dir.x !== 0 ? (b.maxX - cx) / dir.x : (cx >= b.minX && cx <= b.maxX ? 1e9 : -1e9);
            let tmin = Math.min(tx1, tx2), tmax = Math.max(tx1, tx2);
            const ty1 = dir.y !== 0 ? (b.minY - cy) / dir.y : (cy >= b.minY && cy <= b.maxY ? -1e9 : 1e9);
            const ty2 = dir.y !== 0 ? (b.maxY - cy) / dir.y : (cy >= b.minY && cy <= b.maxY ? 1e9 : -1e9);
            tmin = Math.max(tmin, Math.min(ty1, ty2));
            tmax = Math.min(tmax, Math.max(ty1, ty2));
            const tz1 = dir.z !== 0 ? (b.minZ - cz) / dir.z : (cz >= b.minZ && cz <= b.maxZ ? -1e9 : 1e9);
            const tz2 = dir.z !== 0 ? (b.maxZ - cz) / dir.z : (cz >= b.minZ && cz <= b.maxZ ? 1e9 : -1e9);
            tmin = Math.max(tmin, Math.min(tz1, tz2));
            tmax = Math.min(tmax, Math.max(tz1, tz2));
            if (tmax >= Math.max(0, tmin) && tmin > 0 && tmin < frontClearDist) {
              frontClearDist = Number(tmin.toFixed(2));
            }
          }
        }

        // Clean post-processing uniforms
        const fu = Engine.final && Engine.final.uniforms;
        if (fu) {
          fu.flash.value = 0;
          fu.damage.value = 0;
          fu.lowhp.value = 0;
          fu.blur.value = 0;
          fu.chroma.value = 0;
          fu.vignette.value = 0.14;
          fu.grain.value = 0;
          fu.sharpness.value = 0.35;
        }
        if (Engine.fxaa && Engine.fxaa.material && Engine.fxaa.material.uniforms && Engine.fxaa.material.uniforms.grain) {
          Engine.fxaa.material.uniforms.grain.value = 0;
        }

        // Settle weather/particles/lighting over 12 deterministic frames
        for (let i = 0; i < 12; i++) {
          if (typeof Effects !== 'undefined' && Effects.update) {
            Effects.update(0.016, cam);
          }
          if (fu && fu.time) fu.time.value += 0.016;
          Engine.composer.readBuffer = Engine.composer.renderTarget1;
          Engine.composer.writeBuffer = Engine.composer.renderTarget2;
          Engine.composer.render(0.016);
        }

        const gl = Engine.renderer.getContext();
        const glError = gl.getError();
        const canvas = Engine.renderer.domElement;

        // Read back 2D copy to compute brightness/contrast stats and encode crisp 1280x720 WebP
        const tmp = document.createElement('canvas');
        tmp.width = 1280;
        tmp.height = 720;
        const ctx = tmp.getContext('2d');
        ctx.drawImage(canvas, 0, 0, 1280, 720);

        // Compute luminance stats on 160x90 downsample
        const sm = document.createElement('canvas');
        sm.width = 160;
        sm.height = 90;
        const sctx = sm.getContext('2d');
        sctx.drawImage(tmp, 0, 0, 160, 90);
        const px = sctx.getImageData(0, 0, 160, 90).data;
        let sum = 0, sumSq = 0, dark = 0, bright = 0;
        const n = 160 * 90;
        for (let i = 0; i < px.length; i += 4) {
          const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
          sum += lum;
          sumSq += lum * lum;
          if (lum < 12) dark++;
          if (lum > 245) bright++;
        }
        const meanLum = sum / n;
        const stdLum = Math.sqrt(Math.max(0, sumSq / n - meanLum * meanLum));

        const dataUrl = tmp.toDataURL('image/webp', 0.86);
        return {
          width: tmp.width,
          height: tmp.height,
          glError,
          insideBox,
          frontClearDist,
          meanLum: Number(meanLum.toFixed(1)),
          stdLum: Number(stdLum.toFixed(1)),
          darkPct: Number(((dark / n) * 100).toFixed(1)),
          brightPct: Number(((bright / n) * 100).toFixed(1)),
          dataUrl,
        };
      }, { mapId, camCfg });

      if (capture.glError !== 0) {
        throw new Error(`WebGL error on ${mapId}: ${capture.glError}`);
      }
      if (!capture.dataUrl.startsWith('data:image/webp;base64,')) {
        throw new Error(`Unexpected dataUrl prefix on ${mapId}: ${capture.dataUrl.slice(0, 32)}`);
      }
      const buf = Buffer.from(capture.dataUrl.slice('data:image/webp;base64,'.length), 'base64');
      const outPath = path.join(OUT_DIR, `${mapId}.webp`);
      fs.writeFileSync(outPath, buf);

      const kib = (buf.byteLength / 1024).toFixed(1);
      const flags = [];
      if (capture.insideBox) flags.push('INSIDE_BOX!');
      if (capture.frontClearDist < 4) flags.push(`NEAR_WALL(${capture.frontClearDist}m)!`);
      if (capture.meanLum < 18) flags.push('TOO_DARK!');
      if (capture.stdLum < 12) flags.push('LOW_CONTRAST!');

      console.log(
        `[c08-capture] ${mapId.padEnd(18)} ${capture.width}x${capture.height}  ${kib.padStart(6)} KiB  ` +
        `lum=${String(capture.meanLum).padStart(5)} std=${String(capture.stdLum).padStart(5)} ` +
        `dark=${String(capture.darkPct).padStart(4)}% clear=${String(capture.frontClearDist).padStart(5)}m ` +
        `gl=${capture.glError} ${flags.join(' ')}`,
      );
      results.push({ mapId, bytes: buf.byteLength, ...capture, dataUrl: undefined });
    }

    if (pageErrors.length > 0) {
      throw new Error(`Encountered ${pageErrors.length} page errors during capture`);
    }
    console.log(`[c08-capture] Successfully captured ${results.length} maps to ${OUT_DIR}`);
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}

async function runLoadVerification() {
  const logDir = path.resolve(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V3');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, 'c08-load-verify.log');
  const lines = [];
  const log = (msg) => {
    console.log(msg);
    lines.push(msg);
  };

  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}/sandstorm/?test=1&map=dust`;
  log(`[c08-verify] timestamp=${new Date().toISOString()}`);
  log(`[c08-verify] server=http://127.0.0.1:${port} (isolated ephemeral port, not 4173)`);

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const responses = new Map();
    const normal404s = [];
    const pageErrors = [];

    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('response', (res) => {
      const url = res.url();
      const status = res.status();
      const ct = res.headers()['content-type'] || '';
      responses.set(url, { status, contentType: ct });
      if (status === 404 && !url.includes('__broken__') && !url.includes('/api/')) {
        normal404s.push({ url, status });
      }
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () =>
        typeof HUD !== 'undefined' &&
        typeof MapsV9 !== 'undefined' &&
        typeof MapGen !== 'undefined' &&
        typeof Engine !== 'undefined' &&
        Engine.last > 0 &&
        document.getElementById('loading')?.classList.contains('hidden'),
      { timeout: 60000 },
    );

    // Instrument HTMLCanvasElement.prototype.getContext to detect ANY extra WebGL init during match loading screen
    const mapIds = await page.evaluate(() => {
      window.__c08WebglInitCount = 0;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (typeof type === 'string' && type.toLowerCase().includes('webgl')) {
          window.__c08WebglInitCount++;
        }
        return origGetCtx.call(this, type, ...rest);
      };
      return MapGen.MAPS.map((m) => m.id);
    });

    log(`[c08-verify] registered_maps=${mapIds.length}`);
    let passCount = 0;
    for (const mapId of mapIds) {
      const res = await page.evaluate(async (id) => {
        const img = document.getElementById('mlMapImg');
        const fb = document.getElementById('mlMapFallback');
        const overlay = document.getElementById('matchLoadingOverlay');
        const done = new Promise((resolve) => {
          const onLoad = () => resolve({ event: 'load' });
          const onErr = () => resolve({ event: 'error' });
          img.addEventListener('load', onLoad, { once: true });
          img.addEventListener('error', onErr, { once: true });
          setTimeout(() => resolve({ event: 'timeout' }), 8000);
        });
        const t0 = performance.now();
        HUD.showMatchLoading({
          mapId: id,
          modeLabel: '5v5 爆破竞技',
          viewerTeam: 'CT',
          rosters: {
            CT: [{ name: 'Alpha', isMe: true }, { name: 'Bravo' }],
            T: [{ name: 'Tango1' }, { name: 'Tango2' }],
          },
        });
        const ev = await done;
        const loadMs = Number((performance.now() - t0).toFixed(2));
        return {
          id,
          event: ev.event,
          loadMs,
          src: img.src,
          attrSrc: img.getAttribute('src'),
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          imgHidden: img.classList.contains('hidden'),
          fallbackActive: img.dataset.fallbackActive,
          fbClassActive: fb.classList.contains('text-fallback-active'),
          overlayVisible: !overlay.classList.contains('hidden'),
        };
      }, mapId);

      const net = responses.get(res.src) || { status: 0, contentType: '' };
      const ok =
        res.event === 'load' &&
        net.status === 200 &&
        net.contentType.includes('image/webp') &&
        res.complete &&
        res.naturalWidth === 1280 &&
        res.naturalHeight === 720 &&
        !res.imgHidden &&
        res.fallbackActive === '0' &&
        !res.fbClassActive &&
        !String(res.src).startsWith('data:image/svg+xml');
      if (ok) passCount++;
      log(
        `[c08-verify] map=${mapId.padEnd(18)} status=${net.status} mime=${net.contentType} ` +
        `dim=${res.naturalWidth}x${res.naturalHeight} fallback=${res.fallbackActive} ` +
        `loadMs=${res.loadMs} ok=${ok}`,
      );
      if (!ok) {
        throw new Error(`Load verification failed for ${mapId}: ${JSON.stringify({ res, net })}`);
      }
    }

    // Verify live roster update + synchronous hideMatchLoading (zero forced wait)
    const rosterAndHide = await page.evaluate(() => {
      HUD.updateMatchLoadingRoster({
        CT: [{ name: 'Alpha', isMe: true }, { name: 'Charlie' }, { name: 'Delta' }],
        T: [{ name: 'Viper' }, { name: 'Ghost' }],
      });
      const ctText = document.getElementById('mlRosterCT')?.textContent || '';
      const tText = document.getElementById('mlRosterT')?.textContent || '';
      const t0 = performance.now();
      HUD.hideMatchLoading();
      const hideMs = Number((performance.now() - t0).toFixed(3));
      const hiddenSync = document.getElementById('matchLoadingOverlay')?.classList.contains('hidden');
      return { ctText, tText, hideMs, hiddenSync };
    });
    const rosterOk =
      rosterAndHide.ctText.includes('Charlie') &&
      rosterAndHide.ctText.includes('Delta') &&
      rosterAndHide.tText.includes('Viper') &&
      rosterAndHide.hiddenSync === true &&
      rosterAndHide.hideMs < 50;
    log(
      `[c08-verify] roster_update=ok:${rosterOk} ct_has_delta=${rosterAndHide.ctText.includes('Delta')} ` +
      `t_has_viper=${rosterAndHide.tText.includes('Viper')} hide_sync=${rosterAndHide.hiddenSync} hideMs=${rosterAndHide.hideMs}`,
    );

    // Verify broken URL cleanly triggers #mlMapFallback
    const brokenRes = await page.evaluate(async () => {
      const img = document.getElementById('mlMapImg');
      const fb = document.getElementById('mlMapFallback');
      const done = new Promise((resolve) => {
        img.addEventListener('error', () => resolve('error'), { once: true });
        img.addEventListener('load', () => resolve('load'), { once: true });
        setTimeout(() => resolve('timeout'), 8000);
      });
      HUD.showMatchLoading({
        mapId: 'dust',
        modeLabel: '5v5 爆破竞技',
        viewerTeam: 'CT',
        imageUrl: 'assets/maps/__broken__.webp',
      });
      const ev = await done;
      // Give onerror handler microtask tick
      await new Promise((r) => setTimeout(r, 20));
      return {
        event: ev,
        src: img.src,
        imgHidden: img.classList.contains('hidden'),
        fallbackActive: img.dataset.fallbackActive,
        fbClassActive: fb.classList.contains('text-fallback-active'),
      };
    });
    const brokenNet = responses.get(brokenRes.src) || { status: 0, contentType: '' };
    const brokenOk =
      brokenRes.event === 'error' &&
      brokenNet.status === 404 &&
      brokenRes.imgHidden === true &&
      brokenRes.fallbackActive === '1' &&
      brokenRes.fbClassActive === true;
    log(
      `[c08-verify] broken_url_fallback status=${brokenNet.status} event=${brokenRes.event} ` +
      `imgHidden=${brokenRes.imgHidden} fallbackActive=${brokenRes.fallbackActive} ` +
      `fbClassActive=${brokenRes.fbClassActive} ok=${brokenOk}`,
    );

    const extraWebglInits = await page.evaluate(() => window.__c08WebglInitCount);
    log(`[c08-verify] extra_loading_screen_webgl_inits=${extraWebglInits}`);
    log(`[c08-verify] normal_404_count=${normal404s.length}`);
    log(`[c08-verify] page_error_count=${pageErrors.length}`);
    log(`[c08-verify] summary=${passCount}/19 maps HTTP 200 image/webp 1280x720, broken_fallback=${brokenOk}, roster=${rosterOk}, extra_webgl=${extraWebglInits}, normal_404s=${normal404s.length}`);

    fs.writeFileSync(logPath, lines.join('\n') + '\n', 'utf8');
    console.log(`[c08-verify] Wrote verification log to ${logPath}`);

    if (passCount !== 19 || !rosterOk || !brokenOk || extraWebglInits !== 0 || normal404s.length !== 0 || pageErrors.length !== 0) {
      throw new Error('C08 load verification failed assertions');
    }
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}

if (process.argv.includes('--verify')) {
  runLoadVerification().catch((err) => {
    console.error('[c08-verify] FATAL:', err);
    process.exit(1);
  });
} else {
  main().catch((err) => {
    console.error('[c08-capture] FATAL:', err);
    process.exit(1);
  });
}
