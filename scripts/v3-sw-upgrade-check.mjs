#!/usr/bin/env node
/**
 * V4 Wave 1a — Astra Finding #26:
 * Isolated Old-SW (--old-ref, default f1ee594e140f3a103aec461ee4ba83db4aba7b33; also supports 6ac3b82)
 * -> New-Build (HEAD) Cache Upgrade Verification
 * + Resource 200s (HTML/JS/CSS/19 WebPs) + Zero 404s
 * + Pause / Feedback Modal / Real Screenshot / Input Lock & Resume Verification.
 *
 * Root cause of V3 60s status:"timeout":
 * - Calling reg.update() on /sandstorm/ immediately after navigation queued behind Chromium's
 *   deferred soft-update job (~60s hard ceiling), while the script's 15s timeout fired before
 *   reg.update() even issued GET /sw.js.
 * - Using navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
 *   dispatches an immediate RegisterJob (<200ms), cleanly observing
 *   installing -> installed -> activating -> activated + controllerchange with zero 60s stall.
 *
 * Safety boundaries:
 * - Ephemeral local HTTP server on 127.0.0.1:0 (NEVER 4173).
 * - Fresh temp user-data-dir for headless Chrome (channel: 'chrome').
 * - Old commit exported to OS temp dir and built with junction to existing node_modules.
 * - Zero writes to production, Desktop/html, main, or origin.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const NEW_DIST = path.resolve(ROOT, 'dist', 'client');
const DEFAULT_OLD_COMMIT = 'f1ee594e140f3a103aec461ee4ba83db4aba7b33';

function parseArgs(argv) {
  let oldRef = DEFAULT_OLD_COMMIT;
  let outDir = path.resolve(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V3', 'w3-sw-hw');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--old-ref' || arg === '--oldRef') && i + 1 < argv.length) {
      oldRef = argv[++i];
    } else if (arg.startsWith('--old-ref=')) {
      oldRef = arg.slice('--old-ref='.length);
    } else if (arg.startsWith('--oldRef=')) {
      oldRef = arg.slice('--oldRef='.length);
    } else if ((arg === '--out-dir' || arg === '--outDir') && i + 1 < argv.length) {
      outDir = path.resolve(ROOT, argv[++i]);
    } else if (arg.startsWith('--out-dir=')) {
      outDir = path.resolve(ROOT, arg.slice('--out-dir='.length));
    }
  }
  return { oldRef, outDir };
}

const { oldRef: OLD_COMMIT, outDir: OUT_DIR } = parseArgs(process.argv.slice(2));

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

function runGit(args, opts = {}) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', ...opts }).trim();
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function inspectBuild(distDir) {
  const htmlPath = path.join(distDir, 'sandstorm', 'index.html');
  const swPath = path.join(distDir, 'sw.js');
  if (!fs.existsSync(htmlPath)) throw new Error(`Missing ${htmlPath}`);
  if (!fs.existsSync(swPath)) throw new Error(`Missing ${swPath}`);
  const html = fs.readFileSync(htmlPath, 'utf8');
  const sw = fs.readFileSync(swPath, 'utf8');
  const styleMatch = html.match(/href="(css\/style\.css|bundle-style\.[a-f0-9]+\.css)"/);
  const libMatch = html.match(/src="(bundle-lib\.[a-f0-9]+\.js)"/);
  const appMatch = html.match(/src="(bundle-app\.[a-f0-9]+\.js)"/);
  const swCacheMatch = sw.match(/const CACHE_NAME = PREFIX \+ '([^']+)'/);
  const mapPreviewDir = path.join(distDir, 'sandstorm', 'assets', 'maps');
  const mapPreviewFiles = fs.existsSync(mapPreviewDir)
    ? fs.readdirSync(mapPreviewDir).filter((f) => f.endsWith('.webp')).sort()
    : [];
  return {
    distDir,
    styleRef: styleMatch ? styleMatch[1] : null,
    libRef: libMatch ? libMatch[1] : null,
    appRef: appMatch ? appMatch[1] : null,
    swBuildHash: swCacheMatch ? swCacheMatch[1] : null,
    swCacheName: swCacheMatch ? `lvtushouji-shell-${swCacheMatch[1]}` : null,
    swSha256: sha256File(swPath).slice(0, 12),
    htmlSha256: sha256File(htmlPath).slice(0, 12),
    mapPreviewWebpCount: mapPreviewFiles.length,
    mapPreviewFiles,
  };
}

function exportAndBuildOldCommit(oldCommit, tempWorkDir) {
  const oldLock = runGit(['rev-parse', `${oldCommit}:package-lock.json`]);
  const headLock = runGit(['rev-parse', 'HEAD:package-lock.json']);
  if (oldLock !== headLock) {
    throw new Error(`package-lock.json mismatch (${oldLock} vs ${headLock}); cannot safely junction node_modules`);
  }
  const tarPath = path.join(tempWorkDir, 'old.tar');
  fs.mkdirSync(tempWorkDir, { recursive: true });
  const srcDir = path.join(tempWorkDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  execFileSync('git', ['archive', '--format=tar', '-o', tarPath, oldCommit], { cwd: ROOT });
  execFileSync('tar', ['-xf', tarPath, '-C', srcDir]);
  fs.unlinkSync(tarPath);

  const nmTarget = path.resolve(ROOT, 'node_modules');
  const nmLink = path.join(srcDir, 'node_modules');
  fs.symlinkSync(nmTarget, nmLink, 'junction');

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, ['run', 'build'], {
    cwd: srcDir,
    stdio: 'pipe',
    shell: process.platform === 'win32',
    env: { ...process.env, CI: '1' },
  });
  return path.join(srcDir, 'dist', 'client');
}

function cacheControlFor(pathname) {
  if (pathname === '/sw.js') return 'no-cache, no-store, must-revalidate';
  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sandstorm' ||
    pathname === '/sandstorm/' ||
    pathname === '/sandstorm/index.html'
  ) {
    return 'public, max-age=0, must-revalidate';
  }
  if (pathname.startsWith('/sandstorm/bundle-') || pathname.startsWith('/assets/') || pathname.endsWith('.woff2')) {
    return 'public, max-age=31536000, immutable';
  }
  if (pathname.startsWith('/sandstorm/css/')) {
    return 'public, max-age=3600, stale-while-revalidate=86400';
  }
  return 'public, max-age=300';
}

function startSwitchableServer(initialRoot) {
  let activeRoot = initialRoot;
  let phaseLabel = 'old';
  const requestLog = [];

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (pathname === '/__seed') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><title>seed</title>');
        return;
      }
      if (pathname.startsWith('/api/')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, stub: true }));
        return;
      }
      if (pathname === '/' || pathname === '/index.html') {
        pathname = '/index.html';
      } else if (pathname === '/sandstorm' || pathname === '/sandstorm/') {
        pathname = '/sandstorm/index.html';
      }
      const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(activeRoot, safeRel);
      if (!filePath.startsWith(activeRoot)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const cc = cacheControlFor(pathname);
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': cc,
        });
        requestLog.push({ phase: phaseLabel, pathname, status: 200, cacheControl: cc });
        fs.createReadStream(filePath).pipe(res);
        return;
      }
      requestLog.push({ phase: phaseLabel, pathname, status: 404, cacheControl: 'no-store' });
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not Found: ' + pathname);
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        setRoot(nextRoot, label) {
          activeRoot = nextRoot;
          phaseLabel = label;
        },
        getRequestLog() {
          return requestLog;
        },
      });
    });
  });
}

async function main() {
  const tStart = Date.now();
  const startedAt = new Date().toISOString();
  const headSha = runGit(['rev-parse', 'HEAD']);
  const oldSha = runGit(['rev-parse', OLD_COMMIT]);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'sandstorm-v3-sw-'));
  const oldWorkDir = path.join(tmpBase, 'old-build');
  const profileDir = path.join(tmpBase, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const logs = [];
  const log = (msg) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    logs.push(line);
    console.log(line);
  };

  let srv = null;
  let context = null;

  try {
    log(`Exporting & building OLD commit ${OLD_COMMIT} (${oldSha.slice(0, 12)}) in isolated temp dir...`);
    const oldDist = exportAndBuildOldCommit(OLD_COMMIT, oldWorkDir);
    const oldMeta = inspectBuild(oldDist);
    const newMeta = inspectBuild(NEW_DIST);
    log(`OLD build: app=${oldMeta.appRef}, style=${oldMeta.styleRef}, swCache=${oldMeta.swCacheName}, mapWebps=${oldMeta.mapPreviewWebpCount}`);
    log(`NEW build (${headSha.slice(0, 12)}): app=${newMeta.appRef}, style=${newMeta.styleRef}, swCache=${newMeta.swCacheName}, mapWebps=${newMeta.mapPreviewWebpCount}`);

    if (oldMeta.appRef === newMeta.appRef) {
      throw new Error(`Expected distinct bundle-app hashes between OLD and NEW, got ${oldMeta.appRef}`);
    }
    if (oldMeta.swCacheName === newMeta.swCacheName) {
      throw new Error(`Expected distinct SW cache names between OLD and NEW, got ${oldMeta.swCacheName}`);
    }

    srv = await startSwitchableServer(oldDist);
    const origin = `http://127.0.0.1:${srv.port}`;
    log(`Switchable HTTP server listening on ${origin} (initially serving OLD ${OLD_COMMIT})`);

    context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chrome',
      headless: true,
      viewport: { width: 1280, height: 720 },
      args: ['--disable-gpu-sandbox', '--autoplay-policy=no-user-gesture-required'],
    });
    const page = context.pages()[0] || (await context.newPage());
    const consoleErrors = [];
    const failedResponses = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('response', (resp) => {
      if (resp.status() >= 400 && !resp.url().includes('/api/')) {
        failedResponses.push({ url: resp.url().replace(origin, ''), status: resp.status() });
      }
    });

    // Step 1a: Seed a 2-gen-old legacy cache BEFORE registering OLD SW so Chrome's creation-order
    // caches.keys() has [000000legacy, <oldBuildCache>] -> proving sw.js prunes oldest (2-gen-old)
    // and intentionally retains 1 previous-gen cache for live-tab lazy-chunk safety!
    await page.goto(`${origin}/__seed`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.evaluate(async () => {
      await caches.open('lvtushouji-shell-000000legacy');
    });

    // Visit root '/' on OLD build to register /sw.js (scope '/')
    log('Step 1a: Visiting / on OLD build to register OLD Service Worker...');
    await page.goto(`${origin}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(400);
    const oldSwState = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((res) => {
          navigator.serviceWorker.addEventListener('controllerchange', res, { once: true });
          setTimeout(res, 5000);
        });
      }
      const keys = (await caches.keys()).sort();
      return {
        scope: reg.scope,
        activeScript: reg.active ? reg.active.scriptURL : null,
        hasController: !!navigator.serviceWorker.controller,
        cacheKeys: keys,
      };
    });
    log(`OLD SW active on /: hasController=${oldSwState.hasController}, caches=${JSON.stringify(oldSwState.cacheKeys)}`);

    // Step 1b: Visit /sandstorm/?test=1&autostart=1&mode=tdm&map=dust on OLD build
    log('Step 1b: Visiting /sandstorm/?test=1&autostart=1&mode=tdm&map=dust on OLD build...');
    await page.goto(`${origin}/sandstorm/?test=1&autostart=1&mode=tdm&map=dust`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof Engine !== 'undefined' && Boolean(Engine && window.FeedbackReporter), { timeout: 25000 });
    const oldSandstormState = await page.evaluate(async () => {
      const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map((el) => el.getAttribute('href'));
      const scripts = [...document.querySelectorAll('script[src]')].map((el) => el.getAttribute('src'));
      const keys = (await caches.keys()).sort();
      return {
        links,
        scripts,
        controlledBySw: !!navigator.serviceWorker.controller,
        cacheKeys: keys,
      };
    });
    log(`OLD /sandstorm/ loaded: scripts=${JSON.stringify(oldSandstormState.scripts)}, links=${JSON.stringify(oldSandstormState.links)}, controlledBySw=${oldSandstormState.controlledBySw}`);

    // Step 2: Flip server document root to NEW build (simulating live deploy!)
    log(`Step 2: Flipping server document root to NEW build (${headSha.slice(0, 12)})...`);
    srv.setRoot(NEW_DIST, 'new');
    const newPhaseStartReqIdx = srv.getRequestLog().length;

    // Step 3: Trigger immediate SW update via register('/sw.js', { scope: '/', updateViaCache: 'none' })
    // (avoids Chromium's ~60s deferred soft-update queue stall on reg.update() right after navigation)
    log('Step 3: Triggering immediate SW update & observing installing -> installed -> activating -> activated + controllerchange...');
    const swUpgradeResult = await page.evaluate(async (expectedNewCache) => {
      const t0 = performance.now();
      const existingReg = await navigator.serviceWorker.getRegistration('/');
      if (!existingReg) throw new Error('No SW registration found');
      const prevController = navigator.serviceWorker.controller;
      const cacheKeysBefore = (await caches.keys()).sort();
      const states = [];
      const watched = new WeakSet();
      let controllerChanged = false;
      let resolveActivated;
      const activatedDone = new Promise((resolve) => {
        resolveActivated = resolve;
      });
      const timeoutHandle = setTimeout(() => resolveActivated('timeout'), 15000);

      const watch = (sw) => {
        if (!sw || watched.has(sw)) return;
        watched.add(sw);
        states.push(sw.state);
        if (sw.state === 'activated') {
          clearTimeout(timeoutHandle);
          resolveActivated('activated');
          return;
        }
        sw.addEventListener('statechange', () => {
          states.push(sw.state);
          if (sw.state === 'activated') {
            clearTimeout(timeoutHandle);
            resolveActivated('activated');
          }
        });
      };

      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          controllerChanged = true;
        },
        { once: true },
      );
      existingReg.addEventListener('updatefound', () => watch(existingReg.installing), { once: true });

      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      if (reg.installing) watch(reg.installing);
      else if (reg.waiting) watch(reg.waiting);

      const status = await activatedDone;
      let cacheKeysAfter = [];
      for (let i = 0; i < 20; i++) {
        cacheKeysAfter = (await caches.keys()).sort();
        if (cacheKeysAfter.includes(expectedNewCache) && !cacheKeysAfter.includes('lvtushouji-shell-000000legacy')) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const controllerSwitched = controllerChanged || (navigator.serviceWorker.controller !== prevController);
      return {
        status,
        updateDurationMs: Math.round(performance.now() - t0),
        states,
        controllerChanged: controllerSwitched,
        activeState: reg.active ? reg.active.state : null,
        waitingState: reg.waiting ? reg.waiting.state : null,
        installingState: reg.installing ? reg.installing.state : null,
        cachePolicy: 'retain-1-prev-gen-prune-2-gen-old',
        cacheKeysBefore,
        cacheKeys: cacheKeysAfter,
        hasController: !!navigator.serviceWorker.controller,
      };
    }, newMeta.swCacheName);
    log(`SW update result: ${JSON.stringify(swUpgradeResult)}`);

    const reloadResp = await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(
      () => typeof Engine !== 'undefined' && typeof Input !== 'undefined' && Boolean(Engine && Input && window.FeedbackReporter),
      { timeout: 25000 },
    );
    await page.waitForFunction(() => typeof Engine !== 'undefined' && Boolean(Engine && Engine.game), { timeout: 25000 });
    await page.waitForTimeout(500);

    // Verify all 19 map preview WebPs return HTTP 200 with image/webp under the upgraded SW
    const webpCheck = await page.evaluate(async (files) => {
      const results = await Promise.all(
        files.map(async (f) => {
          const res = await fetch(`/sandstorm/assets/maps/${f}`, { cache: 'no-store' });
          return {
            file: f,
            status: res.status,
            contentType: res.headers.get('content-type') || '',
          };
        }),
      );
      return {
        total: results.length,
        okCount: results.filter((r) => r.status === 200 && r.contentType.includes('image/webp')).length,
        failed: results.filter((r) => r.status !== 200 || !r.contentType.includes('image/webp')),
      };
    }, newMeta.mapPreviewFiles);
    log(`Map preview WebPs under upgraded SW: ${webpCheck.okCount}/${webpCheck.total} HTTP 200 image/webp`);

    const newSandstormState = await page.evaluate(async () => {
      const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map((el) => el.getAttribute('href'));
      const scripts = [...document.querySelectorAll('script[src]')].map((el) => el.getAttribute('src'));
      const keys = (await caches.keys()).sort();
      return {
        links,
        scripts,
        controlledBySw: !!navigator.serviceWorker.controller,
        cacheKeys: keys,
      };
    });
    const newPhaseReqs = srv.getRequestLog().slice(newPhaseStartReqIdx);
    const newPhase404s = newPhaseReqs.filter((r) => r.status === 404);
    log(`NEW /sandstorm/ reloaded: HTTP=${reloadResp ? reloadResp.status() : 'n/a'}, scripts=${JSON.stringify(newSandstormState.scripts)}, links=${JSON.stringify(newSandstormState.links)}, newPhase404s=${newPhase404s.length}`);

    // Step 4: Pause -> Open Issue Feedback -> Verify Input Lock Released -> Attach Real Screenshot -> Close -> Verify Still Paused -> Resume
    log('Step 4: Testing Pause -> Feedback Modal -> Input Lock Release -> Real Screenshot -> Close -> Resume...');
    const feedbackFlow = await page.evaluate(async () => {
      const results = {};
      // 4a. Pause match
      Engine.pause();
      await new Promise((r) => setTimeout(r, 150));
      results.afterPause = {
        paused: !!Engine.paused,
        pointerLockElement: document.pointerLockElement ? document.pointerLockElement.id : null,
        inputLocked: !!Input.locked,
      };

      // 4b. Open Issue Feedback modal from pause
      window.FeedbackReporter.open('pause');
      await new Promise((r) => setTimeout(r, 450));
      const modalEl = document.getElementById('feedbackModal');
      const modalStyle = modalEl ? getComputedStyle(modalEl) : null;
      results.afterFeedbackOpen = {
        isOpen: !!window.FeedbackReporter.isOpen(),
        modalVisible: Boolean(modalEl && !modalEl.classList.contains('hidden')),
        modalPosition: modalStyle ? modalStyle.position : null,
        pointerLockElement: document.pointerLockElement ? document.pointerLockElement.id : null,
        inputLocked: !!Input.locked,
        inputInteractive: !!Input.isInteractive(),
      };

      // 4c. Ensure real canvas screenshot capture completes
      let meta = window.FeedbackReporter.getScreenshotMeta();
      if (!meta || !meta.chars) {
        await window.FeedbackReporter.captureCanvasToPreview();
        await new Promise((r) => setTimeout(r, 400));
        meta = window.FeedbackReporter.getScreenshotMeta();
      }
      results.autoCanvasShot = meta
        ? {
            source: meta.source || 'canvas',
            width: meta.width,
            height: meta.height,
            chars: meta.chars || meta.dataUrlChars,
            decodedBytes: meta.decodedBytes,
          }
        : null;

      // 4d. Also verify attaching a real PNG File object via attachImageFile
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 360;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#1b263b';
      ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#e0a96d';
      ctx.fillRect(40, 40, 220, 120);
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      const file = new File([blob], 'v3-sw-upgrade-test.png', { type: 'image/png' });
      await window.FeedbackReporter.attachImageFile(file, 'file');
      await new Promise((r) => setTimeout(r, 250));
      const fileMeta = window.FeedbackReporter.getScreenshotMeta();
      results.fileAttachShot = fileMeta
        ? {
            source: fileMeta.source || 'file',
            width: fileMeta.width,
            height: fileMeta.height,
            chars: fileMeta.chars || fileMeta.dataUrlChars,
            decodedBytes: fileMeta.decodedBytes,
          }
        : null;

      // 4e. Close feedback modal -> must remain paused!
      window.FeedbackReporter.close();
      await new Promise((r) => setTimeout(r, 150));
      results.afterFeedbackClose = {
        isOpen: !!window.FeedbackReporter.isOpen(),
        paused: !!Engine.paused,
        pointerLockElement: document.pointerLockElement ? document.pointerLockElement.id : null,
      };

      // 4f. Resume match -> must unpause and restore normal input cleanly!
      Engine.resume();
      await new Promise((r) => setTimeout(r, 150));
      results.afterResume = {
        paused: !!Engine.paused,
        inputInteractive: !!Input.isInteractive(),
      };

      return results;
    });

    log(`Feedback flow: ${JSON.stringify(feedbackFlow)}`);

    // Assertions
    const assertions = {
      oldHasDifferentAppHash: oldMeta.appRef !== newMeta.appRef,
      oldHasDifferentSwHash: oldMeta.swCacheName !== newMeta.swCacheName,
      swActivatedWithoutTimeout: swUpgradeResult.status === 'activated' && swUpgradeResult.activeState === 'activated' && swUpgradeResult.waitingState === null,
      swLifecycleObserved:
        swUpgradeResult.states.includes('installing') &&
        swUpgradeResult.states.includes('installed') &&
        swUpgradeResult.states.includes('activating') &&
        swUpgradeResult.states.includes('activated'),
      swControllerChanged: swUpgradeResult.controllerChanged === true,
      newHtmlHttp200: reloadResp && reloadResp.status() === 200,
      newHasHashedCss: newSandstormState.links.includes(newMeta.styleRef),
      newHasHashedAppJs: newSandstormState.scripts.includes(newMeta.appRef),
      all19MapWebpsHttp200: webpCheck.total === 19 && webpCheck.okCount === 19,
      zeroStaleCssOrJs: !newSandstormState.links.includes('css/style.css') && !newSandstormState.scripts.includes(oldMeta.appRef),
      zeroNewPhase404s: newPhase404s.length === 0,
      newSwActiveAndControlling: newSandstormState.controlledBySw && newSandstormState.cacheKeys.includes(newMeta.swCacheName),
      legacyTwoGenOldCachePruned: !newSandstormState.cacheKeys.includes('lvtushouji-shell-000000legacy'),
      onePrevGenRetainedByDesign: newSandstormState.cacheKeys.includes(oldMeta.swCacheName),
      pauseReleasesPointerLock: feedbackFlow.afterPause.paused && feedbackFlow.afterPause.pointerLockElement === null && !feedbackFlow.afterPause.inputLocked,
      feedbackOpenUnlocksInput: feedbackFlow.afterFeedbackOpen.isOpen && feedbackFlow.afterFeedbackOpen.modalVisible && !feedbackFlow.afterFeedbackOpen.inputInteractive && feedbackFlow.afterFeedbackOpen.pointerLockElement === null,
      autoCanvasScreenshotAttached: Boolean(feedbackFlow.autoCanvasShot && feedbackFlow.autoCanvasShot.chars > 0 && feedbackFlow.autoCanvasShot.chars <= 348160),
      fileScreenshotAttached: Boolean(feedbackFlow.fileAttachShot && feedbackFlow.fileAttachShot.chars > 0 && feedbackFlow.fileAttachShot.chars <= 348160),
      feedbackClosePreservesPause: !feedbackFlow.afterFeedbackClose.isOpen && feedbackFlow.afterFeedbackClose.paused,
      resumeRestoresNormalInput: !feedbackFlow.afterResume.paused && feedbackFlow.afterResume.inputInteractive,
      zeroConsoleErrors: consoleErrors.length === 0,
      zeroFailedAssetResponses: failedResponses.length === 0,
    };

    const failedAssertions = Object.entries(assertions).filter(([, ok]) => !ok).map(([k]) => k);
    const elapsedSec = ((Date.now() - tStart) / 1000).toFixed(2);
    log(`Assertions summary: ${Object.keys(assertions).length - failedAssertions.length}/${Object.keys(assertions).length} passed in ${elapsedSec}s; failed=${JSON.stringify(failedAssertions)}`);

    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      elapsedSec: Number(elapsedSec),
      oldRefArg: OLD_COMMIT,
      oldCommit: oldSha,
      newCommit: headSha,
      oldBuild: oldMeta,
      newBuild: newMeta,
      oldSwState,
      oldSandstormState,
      swUpgradeResult,
      webpCheck,
      newSandstormState,
      newPhase404s,
      feedbackFlow,
      consoleErrors,
      failedResponses,
      assertions,
      passed: failedAssertions.length === 0,
    };

    const jsonPath = path.join(OUT_DIR, '26-sw-upgrade.json');
    const logPath = path.join(OUT_DIR, '26-sw-upgrade.log');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
    fs.writeFileSync(logPath, logs.join('\n') + '\n', 'utf8');
    log(`Saved ${jsonPath} and ${logPath}`);

    if (!report.passed) {
      process.exitCode = 1;
    }
  } finally {
    if (context) {
      try {
        await context.close();
      } catch { /* ignore */ }
    }
    if (srv && srv.server) {
      await new Promise((res) => srv.server.close(() => res()));
    }
    try {
      // Remove junction first on Windows so rmSync never follows into real node_modules
      const nmLink = path.join(oldWorkDir, 'src', 'node_modules');
      if (fs.existsSync(nmLink)) fs.unlinkSync(nmLink);
    } catch { /* ignore */ }
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error('[v3-sw-upgrade-check] FATAL:', err);
  process.exit(1);
});
