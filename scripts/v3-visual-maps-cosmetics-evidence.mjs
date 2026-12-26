#!/usr/bin/env node
/**
 * SANDSTORM Post-V8 V3 — Wave 3b Real Headless Chrome WebGL Evidence Script
 *
 * Covers:
 * 1. #25 L07 (foundry_factory) Moving-Camera Sequence (6 waypoints below all 4 pipe crossings + catwalk + furnaces)
 * 2. #36 L03 (skyline) 2F/3F Movement & Fall Radar Floor Switch (3F -> 2F -> 1F captures + radar DOM state)
 * 3. #38 Map Visual Specifics & 19-Map Repeated Map-Switch GPU Memory Trend (2 full loops = 38 switches):
 *    - L01 wet deck silhouette capture
 *    - L02 dual-end snow fog visibility comparison (CT vs T)
 *    - L09 real WebGL transparent overdraw render frame timing vs opaque wall baseline
 * 4. C03 All 16 Combos Continuous Visual Animation Frames ({right,left} x {CT,T} x {idle,reload,inspect,knife})
 * 5. C07 Real WebGL Lobby Squad 1 -> 5 -> 2 -> 1 + Low-Spec Rapid Map-Switch GPU Trend (browser_webgl_simulation)
 *
 * Strictly uses an isolated ephemeral static HTTP server on 127.0.0.1:0 (NEVER 4173).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PUBLIC_DIR = path.resolve(ROOT, 'public');
const OUT_DIR = path.resolve(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V3', 'w3-maps-vis');
const C03_DIR = path.join(OUT_DIR, 'c03-combos');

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

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/' || pathname === '/sandstorm' || pathname === '/sandstorm/') {
          pathname = '/sandstorm/index.html';
        }
        const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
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

function saveWebpDataUrl(dataUrl, filePath) {
  if (!dataUrl || !dataUrl.startsWith('data:image/webp;base64,')) {
    throw new Error(`Invalid WebP dataUrl for ${filePath}`);
  }
  const buf = Buffer.from(dataUrl.slice('data:image/webp;base64,'.length), 'base64');
  fs.writeFileSync(filePath, buf);
  return buf.byteLength;
}

function writeJson(filePath, obj) {
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(C03_DIR, { recursive: true });

  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}/sandstorm/?test=1&map=dust`;
  console.log(`[v3-vis] Ephemeral static server on http://127.0.0.1:${port} (isolated, not 4173)`);

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
  });

  const pageErrors = [];
  const consoleErrors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => {
      pageErrors.push(e.message);
      console.error('[v3-vis] PAGEERROR:', e.message);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const txt = msg.text();
        // Ignore expected static-server /api/ 404s
        if (!txt.includes('/api/') && !txt.includes('404')) {
          consoleErrors.push(txt);
          console.error('[v3-vis] CONSOLE ERROR:', txt);
        }
      }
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

    // Install deterministic WebGL capture helper on window
    const gpuMeta = await page.evaluate(() => {
      Settings.data.quality = 'high';
      Settings.data.renderScale = 1;
      Settings.data.fxVig = true;
      Settings.data.sharpness = 0.35;
      Engine.applySettings(true);

      Engine.renderer.setPixelRatio(1);
      Engine.renderer.setSize(1280, 720, false);
      if (Engine.composer) Engine.composer.setSize(1280, 720);
      if (Engine.final && Engine.final.uniforms && Engine.final.uniforms.res) {
        Engine.final.uniforms.res.value.set(1280, 720);
      }

      // Pause background rAF loop so captures are deterministic
      Engine._v3OrigLoop = Engine.loop;
      Engine.loop = function () {};
      Engine.game = null;
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.armory) Engine.armory.open = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;

      const gl = Engine.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererStr = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const vendorStr = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);

      window.__v3RenderAndSample = (frames = 4, quality = 0.85, includeWebp = true) => {
        const fu = Engine.final && Engine.final.uniforms;
        if (fu) {
          fu.flash.value = 0;
          fu.damage.value = 0;
          fu.lowhp.value = 0;
          fu.blur.value = 0;
          fu.chroma.value = 0;
          fu.vignette.value = 0.14;
          fu.grain.value = 0;
        }
        let lastRenderMs = 0;
        for (let i = 0; i < frames; i++) {
          if (Engine.lobbyStage) Engine.lobbyStage.visible = !!window.__v3ShowLobbyStage;
          if (typeof Effects !== 'undefined' && Effects.update) Effects.update(0.016, Engine.camera);
          if (fu && fu.time) fu.time.value += 0.016;
          const t0 = performance.now();
          const prevGame = Engine.game;
          if (!prevGame && window.__v3ForceVMPass) Engine.game = { _c03VisualAudit: true };
          try {
            Engine.composer.readBuffer = Engine.composer.renderTarget1;
            Engine.composer.writeBuffer = Engine.composer.renderTarget2;
            Engine.composer.render(0.016);
          } finally {
            if (!prevGame && window.__v3ForceVMPass) Engine.game = null;
          }
          lastRenderMs = performance.now() - t0;
        }
        const glErr = gl.getError();
        const canvas = Engine.renderer.domElement;

        const tmp = document.createElement('canvas');
        tmp.width = 1280;
        tmp.height = 720;
        const ctx = tmp.getContext('2d');
        ctx.drawImage(canvas, 0, 0, 1280, 720);

        const sm = document.createElement('canvas');
        sm.width = 160;
        sm.height = 90;
        const sctx = sm.getContext('2d');
        sctx.drawImage(tmp, 0, 0, 160, 90);
        const px = sctx.getImageData(0, 0, 160, 90).data;

        let sum = 0, sumSq = 0, pureBlack = 0, bright = 0;
        const n = 160 * 90;
        // Detect contiguous pure-black 8x8 blocks (NaN bloom corruption signature)
        const blackGrid = new Uint8Array(n);
        for (let i = 0, p = 0; i < px.length; i += 4, p++) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sum += lum;
          sumSq += lum * lum;
          if (r === 0 && g === 0 && b === 0) { pureBlack++; blackGrid[p] = 1; }
          if (lum > 245) bright++;
        }
        let maxBlackBlock8x8 = 0;
        for (let y = 0; y <= 90 - 8; y += 4) {
          for (let x = 0; x <= 160 - 8; x += 4) {
            let cnt = 0;
            for (let dy = 0; dy < 8; dy++) {
              for (let dx = 0; dx < 8; dx++) {
                cnt += blackGrid[(y + dy) * 160 + (x + dx)];
              }
            }
            if (cnt > maxBlackBlock8x8) maxBlackBlock8x8 = cnt;
          }
        }
        const meanLum = sum / n;
        const stdLum = Math.sqrt(Math.max(0, sumSq / n - meanLum * meanLum));
        const info = Engine.renderer.info;
        return {
          glError: glErr,
          renderMs: Number(lastRenderMs.toFixed(2)),
          meanLum: Number(meanLum.toFixed(1)),
          stdLum: Number(stdLum.toFixed(1)),
          pureBlackPct: Number(((pureBlack / n) * 100).toFixed(2)),
          brightPct: Number(((bright / n) * 100).toFixed(2)),
          maxBlackBlock8x8,
          nanBlackBlockSuspect: maxBlackBlock8x8 >= 64 && pureBlack / n > 0.08 && meanLum > 12,
          memory: {
            geometries: info.memory.geometries,
            textures: info.memory.textures,
            programs: Array.isArray(info.programs) ? info.programs.length : -1,
            calls: info.render.calls,
            triangles: info.render.triangles,
            jsHeapMB: (performance.memory && performance.memory.usedJSHeapSize)
              ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2))
              : null,
          },
          dataUrl: includeWebp ? tmp.toDataURL('image/webp', quality) : null,
        };
      };

      return { rendererStr, vendorStr, mapIds: MapGen.MAPS.map((m) => m.id) };
    });

    console.log(`[v3-vis] GPU: ${gpuMeta.rendererStr} (${gpuMeta.vendorStr}) | Maps: ${gpuMeta.mapIds.length}`);

    // =========================================================================
    // 1. #25 L07 (foundry_factory) Moving-Camera Sequence (6 waypoints)
    // =========================================================================
    console.log('[v3-vis] Section 1: #25 L07 foundry_factory moving-camera sequence...');
    const l07Waypoints = [
      { id: 'l07-cam-01', desc: 'Below West-North overhead pipe crossing (-14, -10)', pos: [-18.0, 2.2, -16.0], look: [-10.0, 6.2, -8.0] },
      { id: 'l07-cam-02', desc: 'Below East-North overhead pipe crossing (+14, -10)', pos: [18.0, 2.2, -16.0], look: [10.0, 6.2, -8.0] },
      { id: 'l07-cam-03', desc: 'Below East-South overhead pipe crossing (+14, +10)', pos: [18.0, 2.2, 16.0], look: [10.0, 6.2, 8.0] },
      { id: 'l07-cam-04', desc: 'Below West-South overhead pipe crossing (-14, +10)', pos: [-18.0, 2.2, 16.0], look: [-10.0, 6.2, 8.0] },
      { id: 'l07-cam-05', desc: '2F North catwalk sweeping across furnaces and pipes', pos: [-8.0, 5.22, -11.5], look: [4.0, 3.4, 0.0] },
      { id: 'l07-cam-06', desc: 'Central furnaces & overhead pipe grid wide view', pos: [0.0, 3.0, 12.0], look: [0.0, 3.2, -2.0] },
    ];
    await page.evaluate(async () => {
      await Engine.ensureMap('foundry_factory', false);
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
    });

    const l07Frames = [];
    let prevWp = l07Waypoints[0];
    const t0L07 = Date.now();
    for (let i = 0; i < l07Waypoints.length; i++) {
      const wp = l07Waypoints[i];
      const frameRes = await page.evaluate(({ prev, cur }) => {
        const cam = Engine.camera;
        cam.aspect = 1280 / 720;
        cam.fov = 62;
        cam.updateProjectionMatrix();
        // Smoothly sweep 6 intermediate frames between waypoints to test continuous camera motion
        const steps = 6;
        let maxGlErr = 0;
        let anyNan = false;
        for (let s = 1; s <= steps; s++) {
          const k = s / steps;
          cam.position.set(
            prev.pos[0] + (cur.pos[0] - prev.pos[0]) * k,
            prev.pos[1] + (cur.pos[1] - prev.pos[1]) * k,
            prev.pos[2] + (cur.pos[2] - prev.pos[2]) * k,
          );
          cam.lookAt(
            prev.look[0] + (cur.look[0] - prev.look[0]) * k,
            prev.look[1] + (cur.look[1] - prev.look[1]) * k,
            prev.look[2] + (cur.look[2] - prev.look[2]) * k,
          );
          cam.updateMatrixWorld(true);
          const samp = window.__v3RenderAndSample(1, 0.85, s === steps);
          if (samp.glError !== 0) maxGlErr = samp.glError;
          if (samp.nanBlackBlockSuspect) anyNan = true;
          if (s === steps) return { ...samp, sweepMaxGlErr: maxGlErr, sweepAnyNan: anyNan };
        }
        return null;
      }, { prev: prevWp, cur: wp });

      const outPath = path.join(OUT_DIR, `${wp.id}.webp`);
      const bytes = saveWebpDataUrl(frameRes.dataUrl, outPath);
      const timecodeSec = Number(((Date.now() - t0L07) / 1000).toFixed(3));
      l07Frames.push({
        frame: i + 1,
        file: `${wp.id}.webp`,
        bytes,
        timecodeSec,
        desc: wp.desc,
        pos: wp.pos,
        look: wp.look,
        glError: frameRes.glError,
        sweepMaxGlErr: frameRes.sweepMaxGlErr,
        meanLum: frameRes.meanLum,
        stdLum: frameRes.stdLum,
        pureBlackPct: frameRes.pureBlackPct,
        nanBlackBlockSuspect: frameRes.sweepAnyNan,
        renderMs: frameRes.renderMs,
      });
      prevWp = wp;
      console.log(`[v3-vis]   ${wp.id}.webp (${(bytes / 1024).toFixed(1)} KiB) GL=${frameRes.glError} lum=${frameRes.meanLum} nan=${frameRes.sweepAnyNan}`);
    }
    writeJson(path.join(OUT_DIR, '25-l07-camera.json'), {
      generatedAt: new Date().toISOString(),
      gpu: gpuMeta.rendererStr,
      mapId: 'foundry_factory',
      waypointCount: l07Frames.length,
      allGlZero: l07Frames.every((f) => f.glError === 0 && f.sweepMaxGlErr === 0),
      zeroNanBlackBlocks: l07Frames.every((f) => !f.nanBlackBlockSuspect),
      frames: l07Frames,
    });

    // =========================================================================
    // 2. #36 L03 (skyline) 2F/3F Movement & Fall Radar Switch
    // =========================================================================
    console.log('[v3-vis] Section 2: #36 L03 skyline 3F -> 2F -> 1F movement & radar switch...');
    const l03Res = await page.evaluate(async () => {
      // Start a real local match on skyline (0 bots so player movement is unobstructed)
      await Engine.startGame(null, {
        prelocked: true,
        overrideOpts: {
          map: 'skyline',
          mode: 'comp',
          size: 1,
          bots: 0,
          team: 'CT',
          name: 'V3AuditPlayer',
        },
      });
      const g = Engine.game;
      const p = g && g.player;
      if (!g || !p) throw new Error('Failed to start skyline match');
      g.frozen = false;
      if (g.mode) g.mode.freezeLeft = 0;

      // Ensure HUD is visible
      const hudEl = document.getElementById('hud');
      if (hudEl) hudEl.classList.remove('hidden');
      const menuEl = document.getElementById('menu');
      if (menuEl) menuEl.classList.add('hidden');
      const lobbyEl = document.getElementById('lobby');
      if (lobbyEl) lobbyEl.classList.add('hidden');

      const DT = 1 / 128;
      const renderAndCompositeWithRadar = () => {
        const eyeH = p.eyeH ? p.eyeH() : 1.62;
        Engine.camera.aspect = 1280 / 720;
        Engine.camera.fov = 74;
        Engine.camera.position.set(p.pos.x, p.pos.y + eyeH, p.pos.z);
        Engine.camera.rotation.order = 'YXZ';
        Engine.camera.rotation.set(p.pitch || -0.12, p.yaw || 0, 0);
        Engine.camera.updateProjectionMatrix();
        Engine.camera.updateMatrixWorld(true);
        if (typeof HUD !== 'undefined' && HUD.drawRadar) HUD.drawRadar(g, p);
        const samp = window.__v3RenderAndSample(3, 0.85, false);
        const out = document.createElement('canvas');
        out.width = 1280;
        out.height = 720;
        const ctx = out.getContext('2d');
        ctx.drawImage(Engine.renderer.domElement, 0, 0, 1280, 720);
        const radarCanvas = document.getElementById('radar');
        if (radarCanvas && radarCanvas.width > 0) {
          ctx.save();
          ctx.fillStyle = 'rgba(10,14,22,0.82)';
          ctx.fillRect(16, 16, 224, 252);
          ctx.strokeStyle = 'rgba(56,189,248,0.85)';
          ctx.lineWidth = 2;
          ctx.strokeRect(16, 16, 224, 252);
          ctx.drawImage(radarCanvas, 24, 24, 208, 208);
          const lbl = document.getElementById('radarLabel')?.textContent || '';
          ctx.fillStyle = '#e2e8f0';
          ctx.font = 'bold 13px sans-serif';
          ctx.fillText(lbl, 24, 254);
          ctx.restore();
        }
        const fl = MapsV9.resolveFloor('skyline', p.pos.y);
        const radarLabel = document.getElementById('radarLabel')?.textContent || '';
        return {
          pos: [Number(p.pos.x.toFixed(2)), Number(p.pos.y.toFixed(2)), Number(p.pos.z.toFixed(2))],
          floorId: fl ? fl.id : 'UNKNOWN',
          floorLabel: fl ? fl.label : '',
          radarLabel,
          glError: samp.glError,
          meanLum: samp.meanLum,
          nanBlackBlockSuspect: samp.nanBlackBlockSuspect,
          dataUrl: out.toDataURL('image/webp', 0.86),
        };
      };

      // Stage 1: On 3F helipad (-28, 7.4, -12), facing south (+Z)
      p.spawnAt(new THREE.Vector3(-28, 7.4, -12.0), Math.PI);
      p.slot = 'knife';
      p.pitch = -0.18;
      for (let i = 0; i < 16; i++) {
        g.time += DT;
        p.cmd = newCmd();
        p.simulate(DT);
      }
      const state3F = renderAndCompositeWithRadar();

      // Stage 2: Walk south off 3F edge onto 2F west helipad
      for (let i = 0; i < 420; i++) {
        g.time += DT;
        p.yaw = Math.PI;
        p.cmd = newCmd();
        p.cmd.fwd = 1;
        p.cmd.sprint = true;
        p.simulate(DT);
        if (p.pos.z >= 7.5 && p.onGround && Math.abs(p.pos.y - 4.2) < 0.2) break;
      }
      p.yaw = -Math.PI / 2;
      p.pitch = -0.15;
      const state2F = renderAndCompositeWithRadar();

      // Stage 3: Walk east off 2F edge (z~8) falling down to 1F
      for (let i = 0; i < 420; i++) {
        g.time += DT;
        p.yaw = -Math.PI / 2;
        p.cmd = newCmd();
        p.cmd.fwd = 1;
        p.cmd.sprint = true;
        p.simulate(DT);
        if (p.pos.x >= -15.0 && p.onGround && Math.abs(p.pos.y) < 0.2) break;
      }
      p.yaw = -Math.PI / 2;
      p.pitch = -0.08;
      const state1F = renderAndCompositeWithRadar();

      if (g.dispose) g.dispose();
      Engine.game = null;
      if (hudEl) hudEl.classList.add('hidden');
      return { state3F, state2F, state1F };
    });

    const bytes3F = saveWebpDataUrl(l03Res.state3F.dataUrl, path.join(OUT_DIR, 'l03-floor-3f.webp'));
    const bytes2F = saveWebpDataUrl(l03Res.state2F.dataUrl, path.join(OUT_DIR, 'l03-floor-2f.webp'));
    const bytes1F = saveWebpDataUrl(l03Res.state1F.dataUrl, path.join(OUT_DIR, 'l03-floor-1f.webp'));
    const { dataUrl: _d3, ...clean3F } = l03Res.state3F;
    const { dataUrl: _d2, ...clean2F } = l03Res.state2F;
    const { dataUrl: _d1, ...clean1F } = l03Res.state1F;
    console.log(`[v3-vis]   l03-floor-3f.webp (${(bytes3F / 1024).toFixed(1)} KiB) floor=${clean3F.floorId} radar="${clean3F.radarLabel}" GL=${clean3F.glError}`);
    console.log(`[v3-vis]   l03-floor-2f.webp (${(bytes2F / 1024).toFixed(1)} KiB) floor=${clean2F.floorId} radar="${clean2F.radarLabel}" GL=${clean2F.glError}`);
    console.log(`[v3-vis]   l03-floor-1f.webp (${(bytes1F / 1024).toFixed(1)} KiB) floor=${clean1F.floorId} radar="${clean1F.radarLabel}" GL=${clean1F.glError}`);

    writeJson(path.join(OUT_DIR, '36-l03-radar.json'), {
      generatedAt: new Date().toISOString(),
      gpu: gpuMeta.rendererStr,
      mapId: 'skyline',
      sequence: [
        { file: 'l03-floor-3f.webp', bytes: bytes3F, ...clean3F },
        { file: 'l03-floor-2f.webp', bytes: bytes2F, ...clean2F },
        { file: 'l03-floor-1f.webp', bytes: bytes1F, ...clean1F },
      ],
      floorSwitchVerified:
        clean3F.floorId === '3F' &&
        clean2F.floorId === '2F' &&
        clean1F.floorId === '1F' &&
        clean3F.radarLabel.includes('3F') &&
        clean2F.radarLabel.includes('2F') &&
        clean1F.radarLabel.includes('1F'),
    });

    // =========================================================================
    // 3. #38 Map Visual Specifics (L01 wet silhouette, L02 snow fog CT/T, L09 overdraw)
    //    + 19-Map Repeated Switching GPU Memory Trend (2 full loops = 38 switches)
    // =========================================================================
    console.log('[v3-vis] Section 3: #38 L01/L02/L09 visual specifics & 38-switch GPU memory trend...');

    // L01 neon_harbor wet silhouette
    const l01Shot = await page.evaluate(async () => {
      await Engine.ensureMap('neon_harbor', false);
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.fov = 62;
      Engine.camera.position.set(14.0, 2.6, 15.0);
      Engine.camera.lookAt(3.0, 1.2, 7.0);
      Engine.camera.updateProjectionMatrix();
      Engine.camera.updateMatrixWorld(true);
      return window.__v3RenderAndSample(6, 0.86, true);
    });
    const l01Bytes = saveWebpDataUrl(l01Shot.dataUrl, path.join(OUT_DIR, 'l01-wet-silhouette.webp'));
    console.log(`[v3-vis]   l01-wet-silhouette.webp (${(l01Bytes / 1024).toFixed(1)} KiB) lum=${l01Shot.meanLum} std=${l01Shot.stdLum} GL=${l01Shot.glError}`);

    // L02 polar_outpost dual-end snow fog visibility (CT vs T)
    const l02Shots = await page.evaluate(async () => {
      await Engine.ensureMap('polar_outpost', false);
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.fov = 62;
      // CT end looking South toward mid
      Engine.camera.position.set(6.0, 2.2, -26.0);
      Engine.camera.lookAt(0.0, 1.8, 4.0);
      Engine.camera.updateProjectionMatrix();
      Engine.camera.updateMatrixWorld(true);
      const ct = window.__v3RenderAndSample(6, 0.86, true);
      // T end looking North toward mid
      Engine.camera.position.set(-6.0, 2.2, 26.0);
      Engine.camera.lookAt(0.0, 1.8, -4.0);
      Engine.camera.updateMatrixWorld(true);
      const t = window.__v3RenderAndSample(6, 0.86, true);
      return { ct, t, fogDensity: Engine.map?.lighting?.fogDensity || 0 };
    });
    const l02CtBytes = saveWebpDataUrl(l02Shots.ct.dataUrl, path.join(OUT_DIR, 'l02-snow-fog-ct.webp'));
    const l02TBytes = saveWebpDataUrl(l02Shots.t.dataUrl, path.join(OUT_DIR, 'l02-snow-fog-t.webp'));
    console.log(`[v3-vis]   l02-snow-fog-ct.webp lum=${l02Shots.ct.meanLum} | l02-snow-fog-t.webp lum=${l02Shots.t.meanLum} fog=${l02Shots.fogDensity}`);

    // L09 abyssal_base transparent overdraw render timing vs opaque wall baseline
    const l09Overdraw = await page.evaluate(async () => {
      await Engine.ensureMap('abyssal_base', false);
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.fov = 64;
      Engine.camera.updateProjectionMatrix();

      const measureView = (pos, look, samples = 45) => {
        Engine.camera.position.set(pos[0], pos[1], pos[2]);
        Engine.camera.lookAt(look[0], look[1], look[2]);
        Engine.camera.updateMatrixWorld(true);
        // Warmup 10 frames
        for (let i = 0; i < 10; i++) window.__v3RenderAndSample(1, 0.8, false);
        const times = [];
        let calls = 0, triangles = 0, glErr = 0;
        for (let i = 0; i < samples; i++) {
          const r = window.__v3RenderAndSample(1, 0.8, false);
          times.push(r.renderMs);
          calls = r.memory.calls;
          triangles = r.memory.triangles;
          if (r.glError !== 0) glErr = r.glError;
        }
        times.sort((a, b) => a - b);
        const mean = times.reduce((a, b) => a + b, 0) / times.length;
        return {
          samples,
          meanMs: Number(mean.toFixed(3)),
          p50Ms: Number(times[Math.floor(times.length * 0.5)].toFixed(3)),
          p95Ms: Number(times[Math.floor(times.length * 0.95)].toFixed(3)),
          calls,
          triangles,
          glError: glErr,
        };
      };

      const transparentView = measureView([-26.0, 2.0, -4.0], [14.0, 1.8, 4.0], 45);
      const opaqueBaseline = measureView([-26.0, 2.0, -34.0], [-41.5, 2.0, -34.0], 45);
      return {
        mapId: 'abyssal_base',
        transparentView,
        opaqueBaseline,
        overdrawDeltaMeanMs: Number((transparentView.meanMs - opaqueBaseline.meanMs).toFixed(3)),
        overdrawDeltaP95Ms: Number((transparentView.p95Ms - opaqueBaseline.p95Ms).toFixed(3)),
      };
    });
    writeJson(path.join(OUT_DIR, 'l09-overdraw-timing.json'), {
      generatedAt: new Date().toISOString(),
      gpu: gpuMeta.rendererStr,
      ...l09Overdraw,
    });
    console.log(`[v3-vis]   l09-overdraw: transparent mean=${l09Overdraw.transparentView.meanMs}ms (p95=${l09Overdraw.transparentView.p95Ms}ms) vs opaque mean=${l09Overdraw.opaqueBaseline.meanMs}ms`);

    // 19-Map Repeated Switching GPU Memory Trend (2 full loops = 38 switches)
    const switchTrend = [];
    for (let loop = 1; loop <= 2; loop++) {
      for (let idx = 0; idx < gpuMeta.mapIds.length; idx++) {
        const mapId = gpuMeta.mapIds[idx];
        const snap = await page.evaluate(async (id) => {
          await Engine.ensureMap(id, false);
          if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
          if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
          Engine.camera.position.set(14, 8, 14);
          Engine.camera.lookAt(0, 2, 0);
          Engine.camera.updateMatrixWorld(true);
          const s = window.__v3RenderAndSample(2, 0.8, false);
          return {
            glError: s.glError,
            geometries: s.memory.geometries,
            textures: s.memory.textures,
            programs: s.memory.programs,
            jsHeapMB: s.memory.jsHeapMB,
          };
        }, mapId);
        switchTrend.push({
          switchNum: (loop - 1) * gpuMeta.mapIds.length + idx + 1,
          loop,
          mapId,
          ...snap,
        });
      }
    }
    const loop1End = switchTrend[gpuMeta.mapIds.length - 1];
    const loop2End = switchTrend[switchTrend.length - 1];
    const maxGeosLoop1 = Math.max(...switchTrend.slice(0, 19).map((s) => s.geometries));
    const maxGeosLoop2 = Math.max(...switchTrend.slice(19).map((s) => s.geometries));
    const maxTexLoop1 = Math.max(...switchTrend.slice(0, 19).map((s) => s.textures));
    const maxTexLoop2 = Math.max(...switchTrend.slice(19).map((s) => s.textures));
    writeJson(path.join(OUT_DIR, '38-map-switch-gpu-trend.json'), {
      generatedAt: new Date().toISOString(),
      gpu: gpuMeta.rendererStr,
      totalSwitches: switchTrend.length,
      loops: 2,
      allGlZero: switchTrend.every((s) => s.glError === 0),
      summary: {
        loop1EndGeos: loop1End.geometries,
        loop2EndGeos: loop2End.geometries,
        geoDeltaLoop1ToLoop2: loop2End.geometries - loop1End.geometries,
        loop1EndTex: loop1End.textures,
        loop2EndTex: loop2End.textures,
        texDeltaLoop1ToLoop2: loop2End.textures - loop1End.textures,
        maxGeosLoop1,
        maxGeosLoop2,
        maxTexLoop1,
        maxTexLoop2,
        boundedNoUnboundedLeak:
          (loop2End.geometries - loop1End.geometries) <= 10 &&
          (loop2End.textures - loop1End.textures) <= 10,
      },
      l01Visual: { file: 'l01-wet-silhouette.webp', bytes: l01Bytes, meanLum: l01Shot.meanLum, stdLum: l01Shot.stdLum, glError: l01Shot.glError },
      l02Visual: {
        fogDensity: l02Shots.fogDensity,
        ct: { file: 'l02-snow-fog-ct.webp', bytes: l02CtBytes, meanLum: l02Shots.ct.meanLum, stdLum: l02Shots.ct.stdLum, glError: l02Shots.ct.glError },
        t: { file: 'l02-snow-fog-t.webp', bytes: l02TBytes, meanLum: l02Shots.t.meanLum, stdLum: l02Shots.t.stdLum, glError: l02Shots.t.glError },
      },
      switches: switchTrend,
    });
    console.log(
      `[v3-vis]   38-switch GPU trend: L1 end geos=${loop1End.geometries}/tex=${loop1End.textures} -> ` +
      `L2 end geos=${loop2End.geometries}/tex=${loop2End.textures} (delta geo=${loop2End.geometries - loop1End.geometries}, tex=${loop2End.textures - loop1End.textures})`,
    );

    // =========================================================================
    // 4. C03 All 16 Combos Continuous Visual Animation Frames
    //    { right, left } x { CT, T } x { idle, reload, inspect, knife }
    // =========================================================================
    console.log('[v3-vis] Section 4: C03 all 16 combinations continuous visual animation frames...');
    await page.evaluate(async () => {
      await Engine.ensureMap('dust', false);
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.fov = 72;
      Engine.camera.position.set(16, 2.0, 12);
      Engine.camera.lookAt(-6, 1.8, -10);
      Engine.camera.updateProjectionMatrix();
      Engine.camera.updateMatrixWorld(true);
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = true;
      window.__v3ForceVMPass = true;
    });

    const hands = [
      { key: 'right', leftHand: false },
      { key: 'left', leftHand: true },
    ];
    const teams = [
      { team: 'CT', gloveId: 'cyber_carbon', wear: 0.15, rifle: 'm4a4' },
      { team: 'T', gloveId: 'crimson_weave', wear: 0.55, rifle: 'ak47' },
    ];
    const poses = ['idle', 'reload', 'inspect', 'knife'];
    const c03Combos = [];
    const c03Logs = [];

    for (const h of hands) {
      for (const tm of teams) {
        for (const pose of poses) {
          const comboId = `c03-${h.key}-${tm.team.toLowerCase()}-${pose}`;
          const comboRes = await page.evaluate(({ h, tm, pose }) => {
            Settings.data.leftHand = h.leftHand;
            const vm = Engine.vm;
            const wid = pose === 'knife' ? 'knife' : tm.rifle;
            const def = WEAPONS[wid] || WEAPONS.m4a4;

            vm.root.visible = true;
            vm.setTeam(tm.team);
            const gloveRes = vm.setGloves(tm.gloveId, tm.wear, tm.team);
            vm.setWeapon(wid, 'default', 0.08, 'none');
            vm.drawT = 1;
            vm.knifeDrawT = 1;
            vm.m9DrawT = 1;
            vm.katanaDrawT = 1;
            vm.tomahawkDrawT = 1;
            vm.bfAnim = null;
            vm.kbAnim = null;
            vm.reload = null;
            vm.inspect = -1;
            vm.knife = null;
            vm.nade = null;
            vm.plant = -1;
            vm.t = 0;

            const actor = {
              alive: true,
              team: tm.team,
              isPlayer: true,
              onGround: true,
              duckAmt: 0,
              slideAmt: 0,
              sprinting: false,
              sliding: false,
              scoped: 0,
              zoom: 0,
              yaw: 0,
              vel: { x: 0, y: 0, z: 0 },
              pos: { x: 0, y: 0, z: 0 },
              weapon: { id: wid, mag: pose === 'reload' ? 0 : 30 },
              def,
              events: [],
              hspeed: () => 0,
              skinOf: () => 'default',
              wearOf: () => 0.08,
              charmOf: () => 'none',
            };
            const q = new THREE.Quaternion();

            // Trigger continuous pose animation
            const totalDur = pose === 'reload' ? 2.0 : (pose === 'inspect' ? 2.2 : (pose === 'knife' ? 0.6 : 1.0));
            if (pose === 'reload') vm.handle({ t: 'reload', id: wid, dur: totalDur, empty: true }, actor);
            else if (pose === 'inspect') vm.handle({ t: 'inspect', id: wid }, actor);
            else if (pose === 'knife') vm.handle({ t: 'knife', id: wid, heavy: false }, actor);

            const normTs = [0.0, 0.25, 0.5, 0.75];
            const frameMetrics = [];
            let prevT = 0;
            let bestDataUrl = null;

            for (let i = 0; i < normTs.length; i++) {
              const targetT = normTs[i] * totalDur;
              const dtStep = Math.max(0.016, targetT - prevT);
              prevT = targetT;
              vm.update(dtStep, actor, q, 0, 0, 1);
              vm.scene.updateMatrixWorld(true);

              const primaryMesh = h.leftHand ? vm.fistL : vm.fistR;
              const pBox = primaryMesh ? new THREE.Box3().setFromObject(primaryMesh) : null;
              const wBox = (vm.cur && vm.cur.group) ? new THREE.Box3().setFromObject(vm.cur.group) : null;
              const nearClear = pBox ? Number((-pBox.max.z - 0.03).toFixed(4)) : 0;
              const centerX = pBox ? Number((((pBox.min.x + pBox.max.x) * 0.5)).toFixed(4)) : 0;

              // Capture WebP at peak pose frame (t = 0.5 for reload/inspect, t = 0.25 for knife, t = 0.25 for idle)
              const captureNow = (pose === 'reload' || pose === 'inspect') ? (i === 2) : (i === 1);
              const samp = window.__v3RenderAndSample(1, 0.85, captureNow);
              if (captureNow) bestDataUrl = samp.dataUrl;

              frameMetrics.push({
                tNorm: normTs[i],
                tSec: Number(targetT.toFixed(3)),
                glError: samp.glError,
                meanLum: samp.meanLum,
                nanBlackBlockSuspect: samp.nanBlackBlockSuspect,
                primaryHandCenterX: centerX,
                nearPlaneClearanceM: nearClear,
                weaponVisible: !!(wBox && !wBox.isEmpty()),
              });
            }

            return {
              leftHand: h.leftHand,
              team: tm.team,
              pose,
              weaponId: wid,
              gloveId: tm.gloveId,
              wear: tm.wear,
              appliedMeshes: gloveRes ? gloveRes.appliedMeshes : 0,
              handednessSignOk: h.leftHand
                ? frameMetrics.every((f) => f.primaryHandCenterX < 0)
                : frameMetrics.every((f) => f.primaryHandCenterX > 0),
              zeroNearClip: frameMetrics.every((f) => f.nearPlaneClearanceM > 0.02),
              allGlZero: frameMetrics.every((f) => f.glError === 0),
              frames: frameMetrics,
              dataUrl: bestDataUrl,
            };
          }, { h, tm, pose });

          const imgPath = path.join(C03_DIR, `${comboId}.webp`);
          const bytes = saveWebpDataUrl(comboRes.dataUrl, imgPath);
          const { dataUrl: _unused, ...cleanCombo } = comboRes;
          c03Combos.push({ id: comboId, file: `c03-combos/${comboId}.webp`, bytes, ...cleanCombo });
          const line =
            `[c03] ${comboId.padEnd(26)} (${(bytes / 1024).toFixed(1).padStart(5)} KiB) ` +
            `gloves=${cleanCombo.gloveId} meshes=${cleanCombo.appliedMeshes} ` +
            `handOk=${cleanCombo.handednessSignOk} nearOk=${cleanCombo.zeroNearClip} GL0=${cleanCombo.allGlZero}`;
          c03Logs.push(line);
          console.log('[v3-vis]  ', line);
        }
      }
    }
    // Restore default right-hand setting
    await page.evaluate(() => {
      window.__v3ForceVMPass = false;
      Settings.data.leftHand = false;
      Engine.game = null;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
    });

    writeJson(path.join(OUT_DIR, 'c03-16-combos.json'), {
      generatedAt: new Date().toISOString(),
      gpu: gpuMeta.rendererStr,
      totalCombos: c03Combos.length,
      allGlZero: c03Combos.every((c) => c.allGlZero),
      allHandednessOk: c03Combos.every((c) => c.handednessSignOk),
      allNearPlaneClear: c03Combos.every((c) => c.zeroNearClip),
      combos: c03Combos,
    });
    fs.writeFileSync(path.join(OUT_DIR, 'c03-16-combos.log'), c03Logs.join('\n') + '\n', 'utf8');

    // =========================================================================
    // 5. C07 Real WebGL Lobby Squad 1 -> 5 -> 2 -> 1 + Low-Spec Rapid Map-Switch GPU Trend
    // =========================================================================
    console.log('[v3-vis] Section 5: C07 real WebGL lobby squad 1->5->2->1 & low-spec rapid map switches...');
    const c07Logs = [];
    const squadStages = [
      { key: 'c07-squad-1', count: 1 },
      { key: 'c07-squad-5', count: 5 },
      { key: 'c07-squad-2', count: 2 },
      { key: 'c07-squad-1-leave', count: 1 },
    ];

    await page.evaluate(() => {
      Settings.data.quality = 'high';
      Engine.applySettings(true);
      Engine.game = null;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
      window.__v3ShowLobbyStage = true;
      if (Engine.lobbyStage) Engine.lobbyStage.visible = true;
      Engine.setLobbyMapBackdrop('neon_harbor', { immediate: true });
      // Position camera cleanly in front of lobby stage
      if (Engine.lobbyStage && Engine.lobbyStage.camPos) {
        Engine.camera.position.copy(Engine.lobbyStage.camPos);
      } else {
        Engine.camera.position.set(0, 1.55, 4.4);
      }
      Engine.camera.fov = 44;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.lookAt(0, 1.25, 0);
      Engine.camera.updateProjectionMatrix();
      Engine.camera.updateMatrixWorld(true);
    });

    const squadResults = [];
    for (const st of squadStages) {
      const res = await page.evaluate((count) => {
        const members = [];
        for (let i = 1; i <= count; i++) {
          members.push({
            id: `v3_op_${i}`,
            name: `Operative_${i}`,
            team: i % 2 === 0 ? 'T' : 'CT',
            ready: true,
          });
        }
        Engine.updateLobbySquad(members);
        // Step lobby stage animation & render
        const stats = Engine.getLobbyStageStats();
        let pivotMeshCount = 0;
        if (Engine.lobbyStage && Engine.lobbyStage.pivot) {
          Engine.lobbyStage.pivot.traverse((o) => { if (o.isMesh) pivotMeshCount++; });
        }
        const stripEl = document.getElementById('showcaseSquadStrip');
        const stripText = stripEl ? stripEl.textContent.trim() : '';
        const samp = window.__v3RenderAndSample(6, 0.86, true);
        return {
          requestedMembers: count,
          activeSquadSlots: stats.activeSquadSlots,
          activeMeshes: stats.activeMeshes,
          disposedSquadMeshes: stats.disposedSquadMeshes,
          pivotMeshCount,
          staticFallback: stats.staticFallback,
          rosterStripLength: stripText.length,
          glError: samp.glError,
          meanLum: samp.meanLum,
          memory: samp.memory,
          dataUrl: samp.dataUrl,
        };
      }, st.count);

      const bytes = saveWebpDataUrl(res.dataUrl, path.join(OUT_DIR, `${st.key}.webp`));
      const { dataUrl: _u, ...cleanRes } = res;
      squadResults.push({ step: st.key, file: `${st.key}.webp`, bytes, ...cleanRes });
      const line =
        `[c07-squad] ${st.key.padEnd(18)} members=${st.count} slots=${cleanRes.activeSquadSlots} ` +
        `activeMeshes=${cleanRes.activeMeshes} pivotMeshes=${cleanRes.pivotMeshCount} ` +
        `disposed=${cleanRes.disposedSquadMeshes} geos=${cleanRes.memory.geometries} tex=${cleanRes.memory.textures} GL=${cleanRes.glError}`;
      c07Logs.push(line);
      console.log('[v3-vis]  ', line);
    }

    // Low-spec ('low' / T3 setting) rapid 10 map switches in browser WebGL simulation
    const lowSpecMaps = [
      'dust', 'skyline', 'neon_harbor', 'polar_outpost', 'abandoned_mall',
      'subway_station', 'island_resort', 'foundry_factory', 'abyssal_base', 'lost_station',
    ];
    const lowSpecBefore = await page.evaluate(() => {
      Settings.data.quality = 'low';
      Engine.applySettings(true);
      const s = window.__v3RenderAndSample(2, 0.8, false);
      return {
        quality: Settings.data.quality,
        lobbyStats: Engine.getLobbyStageStats(),
        memory: s.memory,
        glError: s.glError,
      };
    });

    const lowSpecSwitches = [];
    for (let i = 0; i < lowSpecMaps.length; i++) {
      const mapId = lowSpecMaps[i];
      const sw = await page.evaluate(async (id) => {
        Engine.setLobbyMapBackdrop(id, { immediate: true });
        await Engine.ensureMap(id, false);
        const s = window.__v3RenderAndSample(2, 0.8, false);
        const st = Engine.getLobbyStageStats();
        return {
          mapId: id,
          staticFallback: st.staticFallback,
          activeSquadSlots: st.activeSquadSlots,
          glError: s.glError,
          geometries: s.memory.geometries,
          textures: s.memory.textures,
          programs: s.memory.programs,
          jsHeapMB: s.memory.jsHeapMB,
        };
      }, mapId);
      lowSpecSwitches.push({ switchIndex: i + 1, ...sw });
      c07Logs.push(
        `[c07-lowspec] #${String(i + 1).padStart(2, '0')} map=${mapId.padEnd(18)} fallback=${sw.staticFallback} ` +
        `geos=${sw.geometries} tex=${sw.textures} progs=${sw.programs} GL=${sw.glError}`,
      );
    }

    writeJson(path.join(OUT_DIR, 'c07-squad-webgl.json'), {
      generatedAt: new Date().toISOString(),
      evidenceTier: 'browser_webgl_simulation',
      physicalLowSpecHardwareClaimed: false,
      gpu: gpuMeta.rendererStr,
      squadTransition: squadResults,
      squadCleanupVerified:
        squadResults[0].activeSquadSlots === 0 &&
        squadResults[1].activeSquadSlots === 4 &&
        squadResults[2].activeSquadSlots === 1 &&
        squadResults[3].activeSquadSlots === 0 &&
        squadResults[3].disposedSquadMeshes > 0,
      lowSpecRapidMapSwitch: {
        qualitySetting: 'low',
        before: lowSpecBefore,
        switchCount: lowSpecSwitches.length,
        allGlZero: lowSpecSwitches.every((s) => s.glError === 0),
        staticFallbackActive: lowSpecSwitches.every((s) => s.staticFallback === true),
        switches: lowSpecSwitches,
      },
    });
    fs.writeFileSync(path.join(OUT_DIR, 'c07-squad-webgl.log'), c07Logs.join('\n') + '\n', 'utf8');

    console.log(`[v3-vis] ALL SECTIONS COMPLETED. pageErrors=${pageErrors.length}, consoleErrors=${consoleErrors.length}`);
    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      throw new Error(`Encountered runtime errors: pageErrors=${JSON.stringify(pageErrors)}, consoleErrors=${JSON.stringify(consoleErrors)}`);
    }
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}

main().catch((err) => {
  console.error('[v3-vis] FATAL:', err);
  process.exit(1);
});
