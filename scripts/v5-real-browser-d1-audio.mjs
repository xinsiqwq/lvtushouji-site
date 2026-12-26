/**
 * SANDSTORM Post-V8 V5 — Real Chrome + Real Local Miniflare Workers/D1 + Real OfflineAudioContext E2E Verifier
 *
 * Covers:
 *  1. #15 (R05/C06): Real Chrome native localStorage QuotaExceededError -> zero un-claimed send (D1 [[0,0],[0,0]],
 *     original stats intact) -> space recovery -> delayed A + switch B + retry -> real local D1 [[1,4],[0,0]].
 *  2. #10 (T01/R05): Single real browser page clicking #btnRteApplyOnly -> real page.reload() -> clicking #btnRteStart
 *     -> real Engine.game training zero-pollution -> clicking #btnQuit -> formal retake & comp -> real local D1
 *     single migration + retry idempotency + 2 isolated negative controls (broken start flag / broken quit cleanup).
 *  3. #16 (R03/C04/C06): Same-flow 3 distinct cosmetic sets (Default/CT/T across all 7 fields + locked fallback)
 *     synced to real local D1 -> brand-new empty browser context relogin restores all sets, defaults, zero override,
 *     and locked fallback cleanly.
 *  4. #38 (L05): Real Chrome OfflineAudioContext rendering of project-synthesized audio through real Sound +
 *     subway_station World occlusion -> measured L/R dB, ITD lag, 180-deg flip, FRONT vs BACK HRTF spectral diff,
 *     OPEN vs OCCLUDED lowpass spectral drop + 2 real negative controls (bypass Panner / bypass Occlusion filter).
 *
 * Output: LF-normalized JSON & logs under --out-dir (default: docs/SANDSTORM-POST-V8-EVIDENCE-V5/browser-e2e).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import * as esbuild from 'esbuild';
import { Miniflare } from 'miniflare';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, 'public');

function parseArgs(argv) {
  const out = { outDir: path.join(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V5', 'browser-e2e') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) {
      out.outDir = path.resolve(argv[i + 1]);
      i++;
    }
  }
  return out;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
};

function solvePowSync(nonce, difficulty) {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? (0xff << (8 - remBits)) & 0xff : 0;
  for (let i = 0; i < 300_000; i++) {
    const cand = i.toString(36);
    const buf = crypto.createHash('sha256').update(`${nonce}:${cand}`).digest();
    let ok = true;
    for (let b = 0; b < fullBytes; b++) {
      if (buf[b] !== 0) { ok = false; break; }
    }
    if (ok && remBits > 0 && (buf[fullBytes] & mask) !== 0) ok = false;
    if (ok) return cand;
  }
  throw new Error('PoW solve failed');
}

function parseSetCookies(setCookies) {
  const out = [];
  for (const raw of setCookies || []) {
    const first = raw.split(';')[0] || '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!raw.includes('Max-Age=0') && value !== '') {
      out.push({ name, value });
    }
  }
  return out;
}

function cookieHeader(cookies) {
  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

function writeLF(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const norm = String(content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  fs.writeFileSync(filePath, norm.endsWith('\n') ? norm : norm + '\n', 'utf8');
}

async function bootLocalBackendAndProxy() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'server', 'index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    conditions: ['workerd', 'worker', 'browser', 'import'],
    mainFields: ['module', 'main'],
    external: ['node:*', 'cloudflare:*'],
    plugins: [
      {
        name: 'raw-query',
        setup(build) {
          build.onResolve({ filter: /\?raw$/ }, (args) => ({
            path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
            namespace: 'raw-file',
          }));
          build.onLoad({ filter: /.*/, namespace: 'raw-file' }, (args) => ({
            contents: fs.readFileSync(args.path, 'utf8'),
            loader: 'text',
          }));
        },
      },
    ],
    write: false,
  });

  const mf = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    workers: [
      {
        config: {
          name: 'lvtushouji-v5-browser-e2e',
          compatibilityDate: '2026-11-20',
          compatibilityFlags: ['nodejs_compat'],
          manifest: {
            mainModule: 'index.js',
            modules: { 'index.js': { type: 'esm', contents: built.outputFiles[0].text } },
          },
          exports: { ArenaRoomDO: { type: 'durable-object', storage: 'sqlite' } },
          env: {
            DB: { type: 'd1', name: 'lvtushouji-v5-e2e-db' },
            MEDIA: { type: 'r2', name: 'lvtushouji-v5-e2e-media' },
            ARENA_ROOM: { type: 'durable-object', worker: 'lvtushouji-v5-browser-e2e', exportName: 'ArenaRoomDO' },
            SESSION_SECRET: { type: 'text', value: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' },
            SETUP_TOKEN: { type: 'text', value: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210' },
            TIANDITU_KEY: { type: 'text', value: '' },
          },
        },
      },
    ],
  });

  const mfUrl = await mf.ready;
  // Initialize D1 schema & relax registration policy
  await mf.dispatchFetch(`${mfUrl.origin}/api/account/register-challenge`);
  const db = await mf.getD1Database('DB');
  await db
    .prepare(
      `INSERT INTO security_settings (key, value) VALUES ('registration_policy', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(
      JSON.stringify({
        mode: 'open',
        dailyCap: 500,
        powBits: 8,
        maxPerIp24h: 200,
        maxPerSubnet24h: 400,
        maxPerVisitor24h: 200,
        minFormMs: 0,
      }),
    )
    .run();

  // Single same-origin HTTP server: /api/* -> real Miniflare Worker/D1, static files -> public/
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname.startsWith('/api/')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const bodyBuf = Buffer.concat(chunks);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined || k.toLowerCase() === 'host') continue;
          headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        }
        headers.set('origin', mfUrl.origin);
        const target = `${mfUrl.origin}${reqUrl.pathname}${reqUrl.search}`;
        const mfRes = await mf.dispatchFetch(target, {
          method: req.method || 'GET',
          headers: Object.fromEntries(headers.entries()),
          body: bodyBuf.length > 0 && req.method !== 'GET' && req.method !== 'HEAD' ? bodyBuf : undefined,
        });
        const outHeaders = {};
        for (const [k, v] of mfRes.headers.entries()) {
          if (k.toLowerCase() === 'set-cookie') continue;
          outHeaders[k] = v;
        }
        const sc = mfRes.headers.getSetCookie ? mfRes.headers.getSetCookie() : [];
        if (sc.length) outHeaders['set-cookie'] = sc.map((s) => s.replace(/;\s*Secure/gi, ''));
        res.writeHead(mfRes.status, outHeaders);
        res.end(Buffer.from(await mfRes.arrayBuffer()));
        return;
      }

      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === '/sandstorm' || relPath === '/sandstorm/') relPath = '/sandstorm/index.html';
      else if (relPath === '/') relPath = '/sandstorm/index.html';
      const diskPath = path.resolve(PUBLIC_DIR, '.' + relPath);
      if (!diskPath.startsWith(PUBLIC_DIR) || !fs.existsSync(diskPath) || fs.statSync(diskPath).isDirectory()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found: ' + relPath);
        return;
      }
      const ext = path.extname(diskPath).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(diskPath).pipe(res);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(String(err && err.stack ? err.stack : err));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;

  let userSeq = 0;
  async function registerUser(displayName) {
    userSeq += 1;
    const username = `v5e2e_u${userSeq}_${Date.now().toString(36)}`;
    const chalRes = await mf.dispatchFetch(`${mfUrl.origin}/api/account/register-challenge`);
    const chalCookies = parseSetCookies(chalRes.headers.getSetCookie());
    const chal = await chalRes.json();
    const powSolution = solvePowSync(chal.nonce, chal.difficulty);
    const regRes = await mf.dispatchFetch(`${mfUrl.origin}/api/account/register`, {
      method: 'POST',
      headers: {
        origin: mfUrl.origin,
        cookie: cookieHeader(chalCookies),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        username,
        displayName,
        password: 'v5-real-browser-d1-password-2026',
        challengeId: chal.challengeId,
        powSolution,
      }),
    });
    if (regRes.status !== 201) {
      throw new Error(`register failed ${regRes.status}: ${await regRes.text()}`);
    }
    const regCookies = parseSetCookies(regRes.headers.getSetCookie());
    const cookieMap = new Map();
    for (const c of [...chalCookies, ...regCookies]) cookieMap.set(c.name, c.value);
    const mergedCookies = [...cookieMap.entries()].map(([name, value]) => ({ name, value }));
    const json = await regRes.json();
    return { cookies: mergedCookies, csrfToken: json.csrfToken, user: json.user };
  }

  async function readD1Counts(userId) {
    const row = await db
      .prepare('SELECT total_matches, total_kills FROM sandstorm_profiles WHERE user_id = ?')
      .bind(userId)
      .first();
    return [Number(row?.total_matches ?? 0), Number(row?.total_kills ?? 0)];
  }

  return {
    mf,
    mfOrigin: mfUrl.origin,
    db,
    server,
    origin,
    registerUser,
    readD1Counts,
    async close() {
      await new Promise((r) => server.close(r));
      await mf.dispose();
    },
  };
}

async function applyBrowserCookies(context, origin, cookies) {
  await context.clearCookies();
  if (cookies && cookies.length) {
    await context.addCookies(
      cookies.map((c) => ({
        name: c.name,
        value: c.value,
        url: origin,
      })),
    );
  }
}

async function waitSandstormReady(page) {
  await page.waitForFunction(
    () =>
      typeof SandstormAccount !== 'undefined' &&
      typeof RetakeEditor !== 'undefined' &&
      typeof CosmeticsV9 !== 'undefined' &&
      typeof Engine !== 'undefined' &&
      Boolean(Engine._retakeEdWired),
    null,
    { timeout: 30_000 },
  );
}

// =========================================================================
//  SUITE 1: #15 Real Chrome Native localStorage Quota-Full -> Recovery -> Real Local D1
// =========================================================================
async function runSuite15NativeChromeD1(browser, backend) {
  const userA = await backend.registerUser('实机浏览器甲');
  const userB = await backend.registerUser('实机浏览器乙');
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  const capturedSyncBodies = [];
  let delayUserAFirstSync = false;
  let releaseA = null;
  let startedA = null;
  const pStartedA = new Promise((r) => { startedA = r; });
  const pDelayA = new Promise((r) => { releaseA = r; });

  await page.route('**/api/sandstorm/sync', async (route) => {
    const req = route.request();
    const rawBody = req.postData() || '{}';
    const parsed = JSON.parse(rawBody);
    const response = await route.fetch();
    const respBody = await response.body();
    const status = response.status();
    capturedSyncBodies.push({
      hasDelta: Boolean(parsed.careerDelta),
      matches: parsed.careerDelta?.matches,
      kills: parsed.careerDelta?.kills,
      guestMigrationId: parsed.guestMigrationId,
      status,
      rawBody,
    });
    if (delayUserAFirstSync && parsed.careerDelta && !releaseA._used) {
      releaseA._used = true;
      startedA();
      await pDelayA;
    }
    await route.fulfill({ response, body: respBody });
  });

  await page.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
  await waitSandstormReady(page);

  // Record real 1 match / 4 kills as guest, then fill NATIVE Chrome localStorage to QuotaExceededError
  const quotaSetup = await page.evaluate(() => {
    const k = 'sandstorm_guest_delta_v1';
    localStorage.clear();
    const ok = SandstormAccount.recordGuestDelta({ matches: 1, kills: 4, mode: 'comp' });
    const initial = localStorage.getItem(k);
    let padLen = 0;
    for (let step = 8388608; step >= 1; step >>= 1) {
      try {
        localStorage.setItem('v5_quota_pad', 'a'.repeat(padLen + step));
        padLen += step;
      } catch (e) {
        if (e.name !== 'QuotaExceededError') throw e;
      }
    }
    let writeErr = '';
    try { localStorage.setItem(k, initial + ' '); } catch (e) { writeErr = e.name; }
    return { ok, initial, padLen, writeErr };
  });

  // Phase 1 (Quota Full): Log in User A, then switch to User B against REAL local Miniflare D1
  await applyBrowserCookies(context, backend.origin, userA.cookies);
  await page.evaluate(async ({ u, csrf }) => {
    await SandstormAccount.applyAuthState({ user: u, profile: null, csrfToken: csrf }, { fromParent: true });
  }, { u: userA.user, csrf: userA.csrfToken });

  await applyBrowserCookies(context, backend.origin, userB.cookies);
  await page.evaluate(async ({ u, csrf }) => {
    await SandstormAccount.applyAuthState({ user: u, profile: null, csrfToken: csrf }, { fromParent: true });
  }, { u: userB.user, csrf: userB.csrfToken });

  const d1DuringQuota = [
    await backend.readD1Counts(userA.user.id),
    await backend.readD1Counts(userB.user.id),
  ];
  const deltaStillIntactDuringQuota = await page.evaluate((orig) => ({
    exactRawMatch: localStorage.getItem('sandstorm_guest_delta_v1') === orig,
    parsed: SandstormAccount.getGuestDelta(),
  }), quotaSetup.initial);

  // Phase 2 (Space Recovered): Remove pad, logout to guest, login User A (delay response in transit), switch User B, release A, retry A!
  await applyBrowserCookies(context, backend.origin, []);
  await page.evaluate(async () => {
    localStorage.removeItem('v5_quota_pad');
    await SandstormAccount.applyAuthState({ user: null });
  });

  const beforeRecoverySyncCount = capturedSyncBodies.length;
  delayUserAFirstSync = true;
  releaseA = () => {};
  const pDelayA2 = new Promise((r) => { releaseA = r; });
  // Re-bind route for clean Phase 2 delay
  await page.unroute('**/api/sandstorm/sync');
  let phase2StartedA = null;
  const pPhase2StartedA = new Promise((r) => { phase2StartedA = r; });
  let delayedOnce = false;
  let capturedARawForRetry = '';
  await page.route('**/api/sandstorm/sync', async (route) => {
    const req = route.request();
    const rawBody = req.postData() || '{}';
    const parsed = JSON.parse(rawBody);
    const response = await route.fetch();
    const respBody = await response.body();
    capturedSyncBodies.push({
      phase: 'recovered',
      hasDelta: Boolean(parsed.careerDelta),
      matches: parsed.careerDelta?.matches,
      kills: parsed.careerDelta?.kills,
      guestMigrationId: parsed.guestMigrationId,
      status: response.status(),
    });
    if (!delayedOnce && parsed.careerDelta) {
      delayedOnce = true;
      capturedARawForRetry = rawBody;
      phase2StartedA();
      await pDelayA2;
    }
    await route.fulfill({ response, body: respBody });
  });

  await applyBrowserCookies(context, backend.origin, userA.cookies);
  const pLoginA = page.evaluate(async ({ u, csrf }) => {
    await SandstormAccount.applyAuthState({ user: u, profile: null, csrfToken: csrf }, { fromParent: true });
  }, { u: userA.user, csrf: userA.csrfToken });
  await pPhase2StartedA;

  // Switch to User B while A's 200 response is still delayed in transit!
  await applyBrowserCookies(context, backend.origin, userB.cookies);
  await page.evaluate(async ({ u, csrf }) => {
    await SandstormAccount.applyAuthState({ user: u, profile: null, csrfToken: csrf }, { fromParent: true });
  }, { u: userB.user, csrf: userB.csrfToken });

  releaseA();
  await pLoginA;

  // Replay exact raw A body to real local D1 to verify retry idempotency
  const retryRes = await backend.mf.dispatchFetch(`${backend.mfOrigin}/api/sandstorm/sync`, {
    method: 'POST',
    headers: {
      origin: backend.mfOrigin,
      cookie: cookieHeader(userA.cookies),
      'x-travel-csrf': userA.csrfToken,
      'content-type': 'application/json',
    },
    body: capturedARawForRetry,
  });

  const d1AfterRecovery = [
    await backend.readD1Counts(userA.user.id),
    await backend.readD1Counts(userB.user.id),
  ];
  const finalBrowserState = await page.evaluate(() => ({
    userId: SandstormAccount.getUserId(),
    guestDelta: SandstormAccount.getGuestDelta(),
  }));

  await context.close();

  const phase1Reqs = capturedSyncBodies.slice(0, beforeRecoverySyncCount);
  const phase2Reqs = capturedSyncBodies.slice(beforeRecoverySyncCount);
  const ok =
    quotaSetup.writeErr === 'QuotaExceededError' &&
    phase1Reqs.length === 2 &&
    phase1Reqs.every((r) => !r.hasDelta) &&
    JSON.stringify(d1DuringQuota) === '[[0,0],[0,0]]' &&
    deltaStillIntactDuringQuota.exactRawMatch === true &&
    phase2Reqs.length === 2 &&
    phase2Reqs[0].matches === 1 &&
    phase2Reqs[0].kills === 4 &&
    !phase2Reqs[1].hasDelta &&
    retryRes.status === 200 &&
    JSON.stringify(d1AfterRecovery) === '[[1,4],[0,0]]' &&
    finalBrowserState.guestDelta === null &&
    finalBrowserState.userId === userB.user.id;

  return {
    ok,
    evidenceTier: '真实原生 Chrome localStorage 配额满 + 真实本地 Miniflare Workers/D1',
    chromeVersion: browser.version(),
    quotaSetup: { padLen: quotaSetup.padLen, writeErr: quotaSetup.writeErr },
    phase1Reqs: phase1Reqs.map(({ hasDelta, matches, kills, status }) => ({ hasDelta, matches, kills, status })),
    d1DuringQuota,
    deltaStillIntactDuringQuota: deltaStillIntactDuringQuota.exactRawMatch,
    phase2Reqs,
    retryStatus: retryRes.status,
    d1AfterRecovery,
    finalBrowserState,
  };
}

// =========================================================================
//  SUITE 2: #10 Single Real Browser Page Retake Editor -> Reload -> Training -> Exit -> Formal -> Real D1 + 2 Neg Controls
// =========================================================================
async function runSuite10RealBrowserD1(browser, backend) {
  const userA = await backend.registerUser('回防实机甲');
  const userB = await backend.registerUser('回防实机乙');

  const runSinglePageFlow = async (faultMode) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();

    if (faultMode === 'break_start_flag') {
      // Isolated test-only fault injection: sever #btnRteStart training flag propagation!
      await page.addInitScript(() => {
        const origStart = Object.getOwnPropertyDescriptor(window, 'RetakeEditor');
        window.__v5FaultBreakStart = true;
        const patch = () => {
          if (typeof RetakeEditor !== 'undefined' && !RetakeEditor.__v5Patched) {
            RetakeEditor.__v5Patched = true;
            RetakeEditor.setActive = () => false;
          }
          if (typeof Engine !== 'undefined' && Engine.startGameFromUserGesture && !Engine.__v5Patched) {
            Engine.__v5Patched = true;
            const origFn = Engine.startGameFromUserGesture.bind(Engine);
            Engine.startGameFromUserGesture = (net, opts) => {
              if (opts && opts.overrideOpts) delete opts.overrideOpts.retakeTraining;
              return origFn(net, opts);
            };
          }
        };
        setInterval(patch, 20);
      });
    } else if (faultMode === 'break_quit_cleanup') {
      // Isolated test-only fault injection: sever quitToMenu() RetakeEditor.setActive(false) cleanup!
      await page.addInitScript(() => {
        const patch = () => {
          if (typeof RetakeEditor !== 'undefined' && !RetakeEditor.__v5PatchedQuit) {
            RetakeEditor.__v5PatchedQuit = true;
            const origSet = RetakeEditor.setActive.bind(RetakeEditor);
            RetakeEditor.setActive = (active, cfg) => {
              if (active === false) return true; // intentionally break exit cleanup!
              return origSet(active, cfg);
            };
          }
        };
        setInterval(patch, 20);
      });
    }

    const arenaMatchCalls = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/arena/matches')) arenaMatchCalls.push(req.url());
    });

    await page.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
    await waitSandstormReady(page);
    await page.evaluate(() => localStorage.clear());

    // 1. Open Retake Editor modal, click real UI buttons, click #btnRteApplyOnly
    await page.evaluate(() => Engine.openRetakeEditor());
    await page.waitForSelector('#retakeEditorModal:not(.hidden)');
    await page.click('#rteSite [data-v="B"]');
    await page.click('#rteSide [data-v="T"]');
    await page.click('#rteScenario [data-v="1v3"]');
    await page.fill('#rteTimeLeft', '22');
    await page.fill('#rteSeed', '884422');
    await page.click('#btnRteApplyOnly');
    await page.waitForSelector('#retakeEditorModal.hidden', { state: 'attached' });

    const afterApplyOnly = await page.evaluate(() => ({
      cfg: RetakeEditor.getConfig(),
      active: RetakeEditor.isActive(),
      excludeRetake: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
      excludeComp: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } }),
      gameStarted: Boolean(Engine.game),
    }));

    // 2. REAL browser page reload!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitSandstormReady(page);

    const afterReload = await page.evaluate(() => ({
      cfg: RetakeEditor.getConfig(),
      active: RetakeEditor.isActive(),
      excludeRetake: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
    }));

    // 3. Open modal and click REAL #btnRteStart -> wait for REAL Engine.game constructed by main.js!
    await page.evaluate(() => Engine.openRetakeEditor());
    await page.waitForSelector('#retakeEditorModal:not(.hidden)');
    await page.click('#btnRteStart');
    await page.waitForFunction(() => Boolean(typeof Engine !== 'undefined' && Engine.game && Engine.game.player), null, { timeout: 30_000 });

    const trainingCheck = await page.evaluate(() => {
      const g = Engine.game;
      Settings.data.stattrak = { ak47: 10 };
      const contractsBefore = typeof Contracts !== 'undefined' && Contracts.list ? JSON.stringify(Contracts.list()) : '{}';
      const achBefore = JSON.stringify(AchievementsV9.exportSyncState().counts);

      const isTrainingExcluded = RetakeEditor.shouldExcludeFromFormalStats(g);
      const achAllowed = AchievementsV9.canAwardInContext({ modeId: g.mode.id, game: g });

      g.player.kills = 12;
      g.player.headshots = 6;
      g.player.damageDealt = 1400;
      g.player.mvp = 3;
      if (g.mode && g.mode.score) g.mode.score = { CT: 2, T: 6 };
      if (!isTrainingExcluded) Settings.data.stattrak.ak47 += 12;
      g.archiveMatch('T');

      const contractsAfter = typeof Contracts !== 'undefined' && Contracts.list ? JSON.stringify(Contracts.list()) : '{}';
      const achAfter = JSON.stringify(AchievementsV9.exportSyncState().counts);
      return {
        modeId: g.mode.id,
        optsRetakeTraining: Boolean(g.opts && g.opts.retakeTraining),
        retakeEditorActive: RetakeEditor.isActive(),
        isTrainingExcluded,
        achAllowed,
        statTrakAk: Settings.data.stattrak.ak47,
        contractsUnchanged: contractsBefore === contractsAfter,
        achUnchanged: achBefore === achAfter,
        summaryIsTraining: Boolean(g.matchSummary && g.matchSummary.isTraining),
        summaryXp: g.matchSummary ? g.matchSummary.xpGain : -1,
        guestDelta: SandstormAccount.getGuestDelta(),
      };
    });

    // 4. Exit training via REAL #btnQuit click (calls real Engine.quitToMenu!)
    await page.evaluate(() => {
      const p = document.getElementById('pause');
      if (p) p.classList.remove('hidden');
    });
    await page.click('#btnQuit');
    await page.waitForFunction(() => typeof Engine !== 'undefined' && Engine.game === null, null, { timeout: 10_000 });

    const afterQuit = await page.evaluate(() => ({
      gameIsNull: Engine.game === null,
      retakeActive: RetakeEditor.isActive(),
      cfgSite: RetakeEditor.getConfig().site,
      cfgSeed: RetakeEditor.getConfig().seed,
    }));

    // 5. Same page: start normal formal retake match -> archive -> #btnQuit -> normal formal comp match -> archive -> #btnQuit
    await page.evaluate(() => {
      Engine.startGameFromUserGesture(null, { overrideOpts: { mode: 'retake', team: 'CT', map: 'dust' } });
    });
    await page.waitForFunction(() => Boolean(typeof Engine !== 'undefined' && Engine.game && Engine.game.player && Engine.game.mode.id === 'retake'), null, { timeout: 30_000 });
    const formalRetake = await page.evaluate(() => {
      const g = Engine.game;
      const achAllowed = AchievementsV9.canAwardInContext({ modeId: 'retake', game: g });
      const excluded = RetakeEditor.shouldExcludeFromFormalStats(g);
      g.player.kills = 7;
      g.player.headshots = 3;
      g.player.damageDealt = 820;
      g.player.mvp = 1;
      if (g.mode && g.mode.score) g.mode.score = { CT: 5, T: 3 };
      g.archiveMatch('CT');
      return { achAllowed, excluded, deltaAfterRetake: SandstormAccount.getGuestDelta() };
    });
    await page.evaluate(() => { document.getElementById('pause')?.classList.remove('hidden'); });
    await page.click('#btnQuit');
    await page.waitForFunction(() => typeof Engine !== 'undefined' && Engine.game === null, null, { timeout: 10_000 });

    await page.evaluate(() => {
      Engine.startGameFromUserGesture(null, { overrideOpts: { mode: 'comp', team: 'CT', map: 'dust' } });
    });
    await page.waitForFunction(() => Boolean(typeof Engine !== 'undefined' && Engine.game && Engine.game.player && Engine.game.mode.id === 'comp'), null, { timeout: 30_000 });
    const formalComp = await page.evaluate(() => {
      const g = Engine.game;
      const achAllowed = AchievementsV9.canAwardInContext({ modeId: 'comp', game: g });
      g.player.kills = 9;
      g.player.headshots = 4;
      g.player.damageDealt = 1100;
      g.player.mvp = 2;
      if (g.mode && g.mode.score) g.mode.score = { CT: 8, T: 5 };
      g.archiveMatch('CT');
      return { achAllowed, deltaAfterComp: SandstormAccount.getGuestDelta() };
    });
    await page.evaluate(() => { document.getElementById('pause')?.classList.remove('hidden'); });
    await page.click('#btnQuit');
    await page.waitForFunction(() => typeof Engine !== 'undefined' && Engine.game === null, null, { timeout: 10_000 });

    let d1CountsAfterMig = null;
    let d1CountsAfterRetryAndB = null;
    if (faultMode === 'none') {
      // 6. Real login on same page -> real fetch('/api/sandstorm/sync') -> real local Miniflare D1 -> retry + switch B
      await applyBrowserCookies(context, backend.origin, userA.cookies);
      let firstSyncBody = '';
      await page.route('**/api/sandstorm/sync', async (route) => {
        if (!firstSyncBody) firstSyncBody = route.request().postData() || '';
        await route.continue();
      });
      await page.evaluate(async ({ u, csrf }) => {
        await SandstormAccount.applyAuthState({ user: u, profile: null, csrfToken: csrf }, { fromParent: true });
      }, { u: userA.user, csrf: userA.csrfToken });
      d1CountsAfterMig = [await backend.readD1Counts(userA.user.id), await backend.readD1Counts(userB.user.id)];

      // Retry exact same migration payload + login User B -> D1 MUST stay [[2,16],[0,0]]!
      await backend.mf.dispatchFetch(`${backend.mfOrigin}/api/sandstorm/sync`, {
        method: 'POST',
        headers: {
          origin: backend.mfOrigin,
          cookie: cookieHeader(userA.cookies),
          'x-travel-csrf': userA.csrfToken,
          'content-type': 'application/json',
        },
        body: firstSyncBody,
      });
      await applyBrowserCookies(context, backend.origin, userB.cookies);
      await page.evaluate(async ({ u, csrf }) => {
        await SandstormAccount.applyAuthState({ user: u, profile: null, csrfToken: csrf }, { fromParent: true });
      }, { u: userB.user, csrf: userB.csrfToken });
      d1CountsAfterRetryAndB = [await backend.readD1Counts(userA.user.id), await backend.readD1Counts(userB.user.id)];
    }

    await context.close();
    return {
      faultMode,
      afterApplyOnly,
      afterReload,
      trainingCheck,
      arenaMatchCallsDuringFlow: arenaMatchCalls.length,
      afterQuit,
      formalRetake,
      formalComp,
      d1CountsAfterMig,
      d1CountsAfterRetryAndB,
    };
  };

  const positive = await runSinglePageFlow('none');
  const negBreakStart = await runSinglePageFlow('break_start_flag');
  const negBreakQuit = await runSinglePageFlow('break_quit_cleanup');

  const positiveOk =
    positive.afterApplyOnly.active === false &&
    positive.afterApplyOnly.cfg.site === 'B' &&
    positive.afterReload.cfg.seed === 884422 &&
    positive.afterReload.active === false &&
    positive.trainingCheck.optsRetakeTraining === true &&
    positive.trainingCheck.isTrainingExcluded === true &&
    positive.trainingCheck.achAllowed === false &&
    positive.trainingCheck.statTrakAk === 10 &&
    positive.trainingCheck.contractsUnchanged === true &&
    positive.trainingCheck.achUnchanged === true &&
    positive.trainingCheck.summaryIsTraining === true &&
    positive.trainingCheck.summaryXp === 0 &&
    positive.trainingCheck.guestDelta === null &&
    positive.afterQuit.retakeActive === false &&
    positive.formalRetake.excluded === false &&
    positive.formalRetake.achAllowed === true &&
    positive.formalComp.deltaAfterComp?.matches === 2 &&
    positive.formalComp.deltaAfterComp?.kills === 16 &&
    JSON.stringify(positive.d1CountsAfterMig) === '[[2,16],[0,0]]' &&
    JSON.stringify(positive.d1CountsAfterRetryAndB) === '[[2,16],[0,0]]';

  // Negative controls MUST detect broken launch propagation and broken quit cleanup!
  const negStartDetectedFailure =
    negBreakStart.trainingCheck.isTrainingExcluded === false &&
    negBreakStart.trainingCheck.guestDelta !== null &&
    negBreakStart.trainingCheck.guestDelta.kills === 12;
  const negQuitDetectedFailure =
    negBreakQuit.afterQuit.retakeActive === true &&
    negBreakQuit.formalRetake.excluded === true &&
    negBreakQuit.formalRetake.deltaAfterRetake === null;

  return {
    ok: positiveOk && negStartDetectedFailure && negQuitDetectedFailure,
    evidenceTier: '真实单页 Chrome DOM 按钮 -> page.reload() -> 真实 Engine.game -> 真实本地 Miniflare D1 + 隔离故障注入负对照',
    positiveOk,
    negStartDetectedFailure,
    negQuitDetectedFailure,
    positive,
    negBreakStartSummary: {
      isTrainingExcluded: negBreakStart.trainingCheck.isTrainingExcluded,
      guestDeltaDuringTraining: negBreakStart.trainingCheck.guestDelta,
    },
    negBreakQuitSummary: {
      retakeActiveAfterQuit: negBreakQuit.afterQuit.retakeActive,
      formalRetakeExcluded: negBreakQuit.formalRetake.excluded,
      deltaAfterFormalRetake: negBreakQuit.formalRetake.deltaAfterRetake,
    },
  };
}

// =========================================================================
//  SUITE 3: #16 Real Chrome Cross-Context Cloud Sync & Fresh Context Relogin (Full 7 Fields + Locked Fallback)
// =========================================================================
async function runSuite16CrossContextReloginD1(browser, backend) {
  const userC = await backend.registerUser('跨端装配丙');
  // Seed User C's real D1 profile row with earned progression (150 kills, clutch_win/art_of_death achievements, unlocked skins/charms)
  // while leaving 'royal_aurora' skin intentionally LOCKED so real server+client entitlement checks keep unlocked items and fallback royal_aurora!
  await backend.mf.dispatchFetch(`${backend.mfOrigin}/api/sandstorm/sync`, {
    method: 'POST',
    headers: {
      origin: backend.mfOrigin,
      cookie: cookieHeader(userC.cookies),
      'x-travel-csrf': userC.csrfToken,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ settings: {} }),
  });
  await backend.db
    .prepare(
      `UPDATE sandstorm_profiles
       SET total_matches = 15, total_wins = 10, total_kills = 150, total_mvps = 5, total_xp = 8500,
           unlocked_items_json = ?
       WHERE user_id = ?`,
    )
    .bind(
      JSON.stringify(['desert_strike', 'prismatic', 'orbital_white', 'charm_mars', 'charm_dice']),
      userC.user.id,
    )
    .run();

  // Context 1: Configure 3 distinct FULL sets (Default, CT, T) -> match CT->T -> quit -> sync to REAL local D1
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await applyBrowserCookies(ctx1, backend.origin, userC.cookies);
  const page1 = await ctx1.newPage();
  await page1.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
  await waitSandstormReady(page1);

  const ctx1Res = await page1.evaluate(async () => {
    localStorage.clear();
    await SandstormAccount.fetchMe({ force: true });
    // Grant legitimate local achievement progress matching User C's 150-kill D1 profile so arctic_titanium/obsidian_gold/cyber_pulse are entitled
    if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.mergeCloudState === 'function') {
      AchievementsV9.mergeCloudState({
        counts: { clutch_win: 1, art_of_death: 1, one_vs_three: 1, deadeye_triple: 1 },
        dogtagStyle: 'tactical_steel',
        mvpMusicKit: 'default_sandstorm',
      }, { preferCloud: true });
    }

    // 1. Default global set (ALL 7 distinct cosmetic fields explicitly configured via real CosmeticsV9 & Settings APIs!)
    Settings.data.dogtagStyle = 'tactical_steel';
    Settings.data.mvpMusicKit = 'default_sandstorm';
    Settings.data.skins = { ak47: 'desert_strike', m4a4: 'default' };
    Settings.data.weaponCharms = { ak47: 'charm_he', m4a4: 'none' };
    CosmeticsV9.setEquippedGlove('CT', 'tactical_black', 0.08);
    CosmeticsV9.setEquippedGlove('T', 'desert_nomad', 0.12);
    CosmeticsV9.setWeaponNameTag('ak47', '默认AK铭牌');
    CosmeticsV9.setStickersCommitted('ak47', [{ stickerId: 'mars_emblem', slot: 0, x: 0.1, y: 0.1, scale: 1, rotDeg: 0, scrape: 0 }]);

    // 2. Distinct CT preset (all 7 cosmetic fields with real catalog IDs)
    CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
      skins: { m4a4: 'orbital_white', ak47: 'desert_strike' },
      charms: { m4a4: 'charm_dice' },
      stickers: { m4a4: [{ stickerId: 'sandstorm_star', slot: 0, x: 0.2, y: 0.1, scale: 1, rotDeg: 0, scrape: 0 }] },
      nameTags: { m4a4: 'CT极光M4' },
      gloves: { id: 'arctic_grip', wear: 0.05 },
      dogtagStyle: 'arctic_titanium',
      mvpMusicKit: 'cyber_pulse',
    }, { replace: true });

    // 3. Distinct T preset (all 7 cosmetic fields + REAL locked Marshal-only skin 'royal_aurora' to verify fallback!)
    CosmeticsV9.saveLoadoutPreset('T', 'comp', {
      skins: { ak47: 'prismatic', awp: 'royal_aurora' },
      charms: { ak47: 'charm_mars' },
      stickers: { ak47: [{ stickerId: 'dragon_crest', slot: 0, x: 0.3, y: 0.2, scale: 1.1, rotDeg: 15, scrape: 0.1 }] },
      nameTags: { ak47: 'T烈焰AK' },
      gloves: { id: 'crimson_weave', wear: 0.1 },
      dogtagStyle: 'obsidian_gold',
      mvpMusicKit: 'synth_overdrive',
    }, { replace: true });

    // 4. Drive REAL CompMode match -> Half 1 (CT) -> REAL CompMode.startRound() -> REAL CompMode.halftime() ->
    //    REAL NetHost.postTick() wire 's'/'ro' -> Client applySelf() -> loadout_sync -> Host sendRoster() -> Spectator wire mirror -> quit!
    const scene = new THREE.Scene();
    const world = new World();
    const map = MapGen.build('dust', world, scene);
    const nav = { findPath: () => [], randomPoint: () => new THREE.Vector3(0, 0, 0), heightAt: () => 0 };
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
    const vmStub = { setTeam() {}, setWeapon() {}, setGloves() {}, applyLoadout() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
    const makeEng = () => ({ scene: new THREE.Scene(), world, map, nav, camera, vm: vmStub, quitToMenu() {} });

    const sentTo = [];
    const broadcasts = [];
    const hostConn = {
      id: 1,
      sendTo(pid, msg) { sentTo.push({ pid, msg: JSON.parse(JSON.stringify(msg)) }); },
      sendToFast(pid, msg) { sentTo.push({ pid, msg: JSON.parse(JSON.stringify(msg)) }); },
      sendFastTo(pid, msg) { sentTo.push({ pid, msg: JSON.parse(JSON.stringify(msg)) }); },
      broadcastGame(raw, _fast, pids, packetObj, opts) {
        const payload = raw != null
          ? (typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(JSON.stringify(raw)))
          : (packetObj != null ? JSON.parse(JSON.stringify(packetObj)) : null);
        if (!payload) return;
        broadcasts.push({ msg: payload, pids: Array.isArray(pids) ? pids.slice() : [], hasSpecs: Boolean(opts && opts.hasSpecs) });
      },
      peerTransport: () => 'ws',
      isPeerP2P: () => false,
    };
    const hostNet = new NetHost(hostConn);
    const hostG = new Game(makeEng(), { mode: 'comp', size: 1, team: 'CT', net: hostNet });
    const cliSent = [];
    const cliConn = { id: 2, send(m) { cliSent.push(JSON.parse(JSON.stringify(m))); }, sendFast(m) { cliSent.push(JSON.parse(JSON.stringify(m))); } };
    const cliNet = new NetClient(cliConn, false);
    const cliG = new Game(makeEng(), { mode: 'comp', size: 1, team: 'CT', net: cliNet, spec: false });
    const specConn = { id: 3, send() {}, sendFast() {} };
    const specNet = new NetClient(specConn, true);
    const specG = new Game(makeEng(), { mode: 'comp', size: 1, team: 'CT', net: specNet, spec: true });

    hostG.matchGen = cliG.matchGen = specG.matchGen = 21;
    hostNet.matchGen = cliNet.matchGen = specNet.matchGen = 21;
    if (typeof Lobby !== 'undefined') Lobby.spectators = [{ pid: 3, name: 'SpecBrowser3' }];

    const remoteA = hostG.createActor('CT', false, 'BrowserP2', { pid: 2, dogtagStyle: 'tactical_steel', mvpMusicKit: 'default_sandstorm' });
    remoteA.remote = true; remoteA.alive = true;
    const remoteId = remoteA.id;
    cliNet.byId.delete(cliG.player.id);
    cliG.player.id = remoteId; cliG.player.team = 'CT';
    cliNet.me = cliG.player; cliNet.byId.set(remoteId, cliG.player);

    let roCount = 0;
    let snapCount = 0;
    const pumpWire = () => {
      let guard = 0;
      while ((cliSent.length || broadcasts.length || sentTo.length) && guard++ < 64) {
        while (cliSent.length) hostNet.onMessage(2, cliSent.shift());
        while (broadcasts.length) {
          const pkt = broadcasts.shift();
          if (!pkt || !pkt.msg) continue;
          if (pkt.msg.t === 'ro') roCount++;
          if (pkt.msg.t === 's') snapCount++;
          if (pkt.pids.includes(2) || pkt.pids.length === 0) cliNet.onMessage(1, pkt.msg);
          if (pkt.hasSpecs) specNet.onMessage(1, pkt.msg);
        }
        while (sentTo.length) {
          const pkt = sentTo.shift();
          if (!pkt || !pkt.msg) continue;
          if (pkt.pid === 2) cliNet.onMessage(1, pkt.msg);
          if (pkt.pid === 3) specNet.onMessage(1, pkt.msg);
        }
      }
    };
    const pumpTicks = (n) => { for (let i = 0; i < n; i++) { hostG.time += 1 / 128; hostNet.postTick(); pumpWire(); } };

    // Half 1 (CT) via real Host postTick() wire snapshot & roster
    hostNet.rosterDirty = true;
    pumpTicks(8);
    const ctApplied = CosmeticsV9.getActiveLoadout();
    const half1Wire = {
      cliTeam: cliG.player.team,
      hostRemote: { dogtag: remoteA.dogtagStyle, music: remoteA.mvpMusicKit, glove: remoteA.gloveId },
      specWire: { dogtag: specNet.byId.get(remoteId)?.dogtagStyle, music: specNet.byId.get(remoteId)?.mvpMusicKit, glove: specNet.byId.get(remoteId)?.gloveId },
    };

    // Half 2 (T) via REAL CompMode.startRound() -> REAL CompMode.halftime() -> REAL NetHost.postTick() wire snapshot & roster!
    let halftimeCalls = 0;
    const origHt = hostG.mode.halftime;
    hostG.mode.halftime = function(...args) { halftimeCalls++; return origHt.apply(this, args); };
    hostG.mode.round = hostG.mode.half;
    hostG.mode.startRound();
    pumpTicks(8);
    const tApplied = CosmeticsV9.getActiveLoadout();
    const half2Wire = {
      halftimeCalls,
      hostHalftimeDone: Boolean(hostG.mode._halftimeDone),
      cliHalftimeDone: Boolean(cliG.mode._halftimeDone),
      hostTeam: remoteA.team,
      cliTeam: cliG.player.team,
      hostRemote: { dogtag: remoteA.dogtagStyle, music: remoteA.mvpMusicKit, glove: remoteA.gloveId },
      specWire: { dogtag: specNet.byId.get(remoteId)?.dogtagStyle, music: specNet.byId.get(remoteId)?.mvpMusicKit, glove: specNet.byId.get(remoteId)?.gloveId },
    };

    // Exit match cleanly via real Game.dispose() / CosmeticsV9.clearActiveLoadout()
    hostG.dispose?.(); cliG.dispose?.(); specG.dispose?.();
    if (typeof Lobby !== 'undefined') Lobby.spectators = [];

    const afterClear = {
      activeLoadout: CosmeticsV9.getActiveLoadout(),
      defaultDogtag: Settings.data.dogtagStyle,
      defaultMusic: Settings.data.mvpMusicKit,
      defaultGlovesCT: CosmeticsV9.getEquippedGlove('CT'),
      defaultGlovesT: CosmeticsV9.getEquippedGlove('T'),
      defaultSkins: Object.assign({}, Settings.data.skins),
      defaultCharms: Object.assign({}, Settings.data.weaponCharms),
      defaultStickerAk: CosmeticsV9.getStickers('ak47')?.[0]?.stickerId || '',
      defaultNameTagAk: CosmeticsV9.getWeaponNameTag('ak47'),
    };

    // Sync exact post-match state to REAL local Miniflare D1!
    const syncResp = await SandstormAccount.syncOnLogin();
    const putOk = typeof SandstormAccount.saveProfileNow === 'function' ? await SandstormAccount.saveProfileNow() : true;
    return { roCount, snapCount, half1Wire, half2Wire, ctApplied, tApplied, afterClear, synced: Boolean(syncResp), putOk };
  });

  await ctx1.close();

  // Context 2: BRAND-NEW empty browser context (zero localStorage!) logging in as SAME user against REAL local D1
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await applyBrowserCookies(ctx2, backend.origin, userC.cookies);
  const page2 = await ctx2.newPage();
  await page2.addInitScript(() => {
    window.__initialLocalStorageCountBeforeApp = localStorage.length;
  });
  await page2.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
  await waitSandstormReady(page2);

  const ctx2Res = await page2.evaluate(async () => {
    const rawInitLsCount = window.__initialLocalStorageCountBeforeApp;
    await SandstormAccount.fetchMe({ force: true });
    // Resolve CT & T presets from REAL cloud-restored state WITHOUT any unlocked-item override (100% real entitlement checks!)
    const resolvedCT = CosmeticsV9.resolveLoadout('CT', 'comp');
    const resolvedT = CosmeticsV9.resolveLoadout('T', 'comp');
    // Also test client-side locked-item fallback in fresh Context 2 after relogin (e.g. equipping locked royal_aurora + neon_pulse)
    CosmeticsV9.saveLoadoutPreset('T', 'casual', { skins: { awp: 'royal_aurora' }, dogtagStyle: 'neon_pulse' }, { replace: true });
    const resolvedLockedCheck = CosmeticsV9.resolveLoadout('T', 'casual');
    return {
      rawInitLsCount,
      userId: SandstormAccount.getUserId(),
      activeLoadoutOnLogin: CosmeticsV9.getActiveLoadout(),
      defaults: {
        dogtagStyle: Settings.data.dogtagStyle,
        mvpMusicKit: Settings.data.mvpMusicKit,
        glovesCT: CosmeticsV9.getEquippedGlove('CT'),
        glovesT: CosmeticsV9.getEquippedGlove('T'),
        skins: Object.assign({}, Settings.data.skins),
        charms: Object.assign({}, Settings.data.weaponCharms),
        akNameTag: CosmeticsV9.getWeaponNameTag('ak47'),
        akSticker: (CosmeticsV9.getStickers ? CosmeticsV9.getStickers('ak47') : [])?.[0]?.stickerId || '',
      },
      resolvedCT,
      resolvedT,
      resolvedLockedCheck,
    };
  });

  await ctx2.close();

  // Negative control in Context 3: breaking save (blocking POST /api/sandstorm/sync) MUST fail cross-context restore!
  const userNeg = await backend.registerUser('跨端阻断丁');
  await backend.mf.dispatchFetch(`${backend.mfOrigin}/api/sandstorm/sync`, {
    method: 'POST',
    headers: { origin: backend.mfOrigin, cookie: cookieHeader(userNeg.cookies), 'x-travel-csrf': userNeg.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ settings: {} }),
  });
  const ctxNeg1 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await applyBrowserCookies(ctxNeg1, backend.origin, userNeg.cookies);
  let negBlockedSyncCount = 0;
  let negBlockedPutCount = 0;
  await ctxNeg1.route('**/api/sandstorm/sync', (route) => {
    negBlockedSyncCount++;
    return route.fulfill({ status: 503, body: 'blocked_save' });
  });
  await ctxNeg1.route('**/api/sandstorm/profile', (route) => {
    if (route.request().method() === 'PUT') {
      negBlockedPutCount++;
      return route.fulfill({ status: 503, body: 'blocked_put' });
    }
    return route.continue();
  });
  const pageNeg1 = await ctxNeg1.newPage();
  await pageNeg1.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
  await waitSandstormReady(pageNeg1);
  const negLocalBeforeBlock = await pageNeg1.evaluate(async () => {
    localStorage.clear();
    await SandstormAccount.fetchMe({ force: true });
    CosmeticsV9.setWeaponNameTag('ak47', '阻断保存铭牌');
    CosmeticsV9.saveLoadoutPreset('CT', 'comp', { nameTags: { m4a4: '阻断CT' }, dogtagStyle: 'arctic_titanium' }, { replace: true });
    const localWritten = {
      akNameTag: CosmeticsV9.getWeaponNameTag('ak47'),
      ctNameTag: CosmeticsV9.resolveLoadout('CT', 'comp')?.nameTags?.m4a4 || '',
    };
    await SandstormAccount.syncOnLogin();
    return localWritten;
  });
  await ctxNeg1.close();

  const ctxNeg2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await applyBrowserCookies(ctxNeg2, backend.origin, userNeg.cookies);
  const pageNeg2 = await ctxNeg2.newPage();
  await pageNeg2.addInitScript(() => {
    window.__initialLocalStorageCountBeforeApp = localStorage.length;
  });
  await pageNeg2.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
  await waitSandstormReady(pageNeg2);
  const negSaveRestored = await pageNeg2.evaluate(async () => {
    const rawInitLsCount = window.__initialLocalStorageCountBeforeApp;
    await SandstormAccount.fetchMe({ force: true });
    return {
      rawInitLsCount,
      akNameTag: CosmeticsV9.getWeaponNameTag('ak47'),
      ctNameTag: CosmeticsV9.resolveLoadout('CT', 'comp')?.nameTags?.m4a4 || '',
    };
  });
  await ctxNeg2.close();
  const negBlockedSaveDetected =
    negLocalBeforeBlock.akNameTag === '阻断保存铭牌' &&
    negLocalBeforeBlock.ctNameTag === '阻断CT' &&
    negBlockedSyncCount >= 1 &&
    negSaveRestored.rawInitLsCount === 0 &&
    negSaveRestored.akNameTag !== '阻断保存铭牌' &&
    negSaveRestored.ctNameTag !== '阻断CT';

  const ctx1HadLockedFallback = Boolean(
    ctx1Res.tApplied &&
      Array.isArray(ctx1Res.tApplied.fallbacks) &&
      ctx1Res.tApplied.fallbacks.some(
        (f) => f.kind === 'skin' && f.weaponId === 'awp' && f.requested === 'royal_aurora' && f.fallback === 'default',
      ),
  );
  const ctx2HadLockedFallback =
    ctx2Res.resolvedLockedCheck.skins.awp === 'default' &&
    ctx2Res.resolvedLockedCheck.dogtagStyle === 'tactical_steel' &&
    ctx2Res.resolvedLockedCheck.fallbacks.some((f) => f.kind === 'skin' && f.requested === 'royal_aurora') &&
    ctx2Res.resolvedLockedCheck.fallbacks.some((f) => f.kind === 'dogtag' && f.requested === 'neon_pulse');

  const ok =
    ctx1Res.synced === true &&
    ctx1Res.roCount >= 2 &&
    ctx1Res.snapCount >= 2 &&
    ctx1Res.half1Wire.cliTeam === 'CT' &&
    ctx1Res.half1Wire.hostRemote.dogtag === 'arctic_titanium' &&
    ctx1Res.half1Wire.specWire.dogtag === 'arctic_titanium' &&
    ctx1Res.half2Wire.halftimeCalls === 1 &&
    ctx1Res.half2Wire.hostHalftimeDone === true &&
    ctx1Res.half2Wire.cliHalftimeDone === true &&
    ctx1Res.half2Wire.hostTeam === 'T' &&
    ctx1Res.half2Wire.cliTeam === 'T' &&
    ctx1Res.half2Wire.hostRemote.dogtag === 'obsidian_gold' &&
    ctx1Res.half2Wire.specWire.dogtag === 'obsidian_gold' &&
    ctx1HadLockedFallback &&
    ctx1Res.afterClear.activeLoadout === null &&
    ctx1Res.afterClear.defaultDogtag === 'tactical_steel' &&
    ctx1Res.afterClear.defaultStickerAk === 'mars_emblem' &&
    ctx2Res.rawInitLsCount === 0 &&
    ctx2Res.userId === userC.user.id &&
    ctx2Res.activeLoadoutOnLogin === null &&
    // ALL 7 Default fields verified after fresh-context relogin!
    ctx2Res.defaults.dogtagStyle === 'tactical_steel' &&
    ctx2Res.defaults.mvpMusicKit === 'default_sandstorm' &&
    ctx2Res.defaults.glovesCT?.id === 'tactical_black' &&
    ctx2Res.defaults.glovesT?.id === 'desert_nomad' &&
    Math.abs((ctx2Res.defaults.glovesT?.wear || 0) - 0.12) < 0.005 &&
    ctx2Res.defaults.skins.ak47 === 'desert_strike' &&
    ctx2Res.defaults.charms.ak47 === 'charm_he' &&
    ctx2Res.defaults.akSticker === 'mars_emblem' &&
    ctx2Res.defaults.akNameTag === '默认AK铭牌' &&
    // ALL 7 CT fields verified after fresh-context relogin!
    ctx2Res.resolvedCT.dogtagStyle === 'arctic_titanium' &&
    ctx2Res.resolvedCT.mvpMusicKit === 'cyber_pulse' &&
    ctx2Res.resolvedCT.gloves.id === 'arctic_grip' &&
    ctx2Res.resolvedCT.skins.m4a4 === 'orbital_white' &&
    ctx2Res.resolvedCT.charms.m4a4 === 'charm_dice' &&
    ctx2Res.resolvedCT.stickers.m4a4?.[0]?.stickerId === 'sandstorm_star' &&
    ctx2Res.resolvedCT.nameTags.m4a4 === 'CT极光M4' &&
    // ALL 7 T fields + locked fallback verified after fresh-context relogin!
    ctx2Res.resolvedT.dogtagStyle === 'obsidian_gold' &&
    ctx2Res.resolvedT.mvpMusicKit === 'synth_overdrive' &&
    ctx2Res.resolvedT.gloves.id === 'crimson_weave' &&
    ctx2Res.resolvedT.skins.ak47 === 'prismatic' &&
    ctx2Res.resolvedT.skins.awp === 'default' &&
    ctx2Res.resolvedT.charms.ak47 === 'charm_mars' &&
    ctx2Res.resolvedT.stickers.ak47?.[0]?.stickerId === 'dragon_crest' &&
    ctx2Res.resolvedT.nameTags.ak47 === 'T烈焰AK' &&
    ctx2HadLockedFallback &&
    negBlockedSaveDetected;

  return {
    ok,
    evidenceTier: '真实 Chrome 真实 CompMode.halftime()+真实 NetHost/NetClient 本地模拟三端传输+云同步 -> 全新空 localStorage 上下文重新登录本地 D1 核对 3×7 代表值 + 阻断保存负对照',
    ctx1HalftimeWire: { roCount: ctx1Res.roCount, snapCount: ctx1Res.snapCount, half1: ctx1Res.half1Wire, half2: ctx1Res.half2Wire },
    ctx1AfterClear: ctx1Res.afterClear,
    ctx2InitialLocalStorageCount: ctx2Res.rawInitLsCount,
    negBlockedSaveDetected,
    negLocalBeforeBlock,
    negBlockedCounts: { sync: negBlockedSyncCount, put: negBlockedPutCount },
    negSaveRestored,
    ctx2Restored: {
      userId: ctx2Res.userId,
      activeLoadoutOnLogin: ctx2Res.activeLoadoutOnLogin,
      defaults: ctx2Res.defaults,
      ctSummary: {
        dogtag: ctx2Res.resolvedCT.dogtagStyle,
        music: ctx2Res.resolvedCT.mvpMusicKit,
        glove: ctx2Res.resolvedCT.gloves,
        skinM4: ctx2Res.resolvedCT.skins.m4a4,
        charmM4: ctx2Res.resolvedCT.charms.m4a4,
        stickerM4: ctx2Res.resolvedCT.stickers.m4a4?.[0]?.stickerId,
        nameTagM4: ctx2Res.resolvedCT.nameTags.m4a4,
      },
      tSummary: {
        dogtag: ctx2Res.resolvedT.dogtagStyle,
        music: ctx2Res.resolvedT.mvpMusicKit,
        glove: ctx2Res.resolvedT.gloves,
        skinAk: ctx2Res.resolvedT.skins.ak47,
        skinAwpFallback: ctx2Res.resolvedT.skins.awp,
        fallbacks: ctx2Res.resolvedT.fallbacks,
        charmAk: ctx2Res.resolvedT.charms.ak47,
        stickerAk: ctx2Res.resolvedT.stickers.ak47?.[0]?.stickerId,
        nameTagAk: ctx2Res.resolvedT.nameTags.ak47,
      },
    },
  };
}

// =========================================================================
//  SUITE 4: #38 / L05 Real Chrome OfflineAudioContext Audio Graph Output Rendering + 2 Negative Controls
// =========================================================================
async function runSuite38L05RealAudioGraph(browser, backend) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.goto(`${backend.origin}/sandstorm/?test=1`, { waitUntil: 'domcontentloaded' });
  await waitSandstormReady(page);

  const audioResult = await page.evaluate(async () => {
    // 1. Build REAL subway_station map geometry to compute REAL line-of-sight occlusion via World.clear()!
    const scene = new THREE.Scene();
    const world = new World();
    const builtMap = MapGen.build('subway_station', world, scene);
    const computePlayAtParams = (camArr, srcArr) => {
      const cam = new THREE.Vector3(...camArr);
      const pos = new THREE.Vector3(...srcArr);
      const d = cam.distanceTo(pos);
      const clearLos = world.clear(cam.x, cam.y, cam.z, pos.x, pos.y + 0.3, pos.z);
      let vol = 1.0;
      let lp = 20000 * Math.exp(-d / 38);
      if (d > 2.5 && !clearLos) {
        lp = Math.min(lp, 1100);
        vol *= 0.6;
      }
      return { d: Math.round(d * 1000) / 1000, clearLos, vol, lp: Math.round(Math.max(lp, 650) * 10) / 10 };
    };

    const SR = 44100;
    const DUR_SEC = 0.45;
    const N = Math.floor(SR * DUR_SEC);

    // 2. Render project's OWN original procedural shot_ak waveform (from public/sandstorm/js/audio.js)
    //    using a deterministic PRNG seed so every directional/occlusion render uses the EXACT SAME dry input!
    const audioJsResp = await fetch('/sandstorm/js/audio.js');
    const audioJsSrc = await audioJsResp.text();

    // Helper: measure real rendered 2-channel PCM (RMS, L/R dB, ITD lag, real DFT low/high band energies & spectral centroid)
    const analyzePcm = (buf) => {
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);
      let sumL2 = 0, sumR2 = 0;
      for (let i = 0; i < L.length; i++) {
        sumL2 += L[i] * L[i];
        sumR2 += R[i] * R[i];
      }
      const rmsL = Math.sqrt(sumL2 / L.length);
      const rmsR = Math.sqrt(sumR2 / R.length);
      const lrDiffDb = 20 * Math.log10((rmsL + 1e-12) / (rmsR + 1e-12));

      // Cross-correlation ITD lag within +/- 44 samples (~1ms at 44.1kHz); positive lag => L arrives earlier than R
      let bestLag = 0, bestCorr = -Infinity;
      const winLen = Math.min(L.length - 50, 8192);
      for (let lag = -40; lag <= 40; lag++) {
        let corr = 0;
        for (let i = 45; i < winLen; i++) {
          corr += L[i] * R[i + lag];
        }
        if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
      }

      // Compute real DFT magnitude spectrum on first 4096 samples (mono sum) for LF (<800Hz), HF (>2500Hz), and spectral centroid
      const M = 2048;
      // Find first onset sample > 1% peak so propagation delay doesn't push signal out of analysis window
      let peak = 0;
      for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
      let onset = 0;
      for (let i = 0; i < L.length - M; i++) {
        if (Math.abs(L[i]) > peak * 0.02 || Math.abs(R[i]) > peak * 0.02) { onset = Math.max(0, i - 16); break; }
      }
      const mono = new Float32Array(M);
      for (let i = 0; i < M; i++) {
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (M - 1)));
        mono[i] = 0.5 * (L[onset + i] + R[onset + i]) * w;
      }
      let lfEnergy = 0, hfEnergy = 0, midEnergy = 0, weightedFreqSum = 0, totalMag = 0;
      const bins = [];
      for (let k = 1; k <= 512; k += 2) {
        const freq = (k * SR) / M;
        if (freq > 12000) break;
        let re = 0, im = 0;
        const step = (2 * Math.PI * k) / M;
        for (let n = 0; n < M; n++) {
          const ang = step * n;
          re += mono[n] * Math.cos(ang);
          im -= mono[n] * Math.sin(ang);
        }
        const mag2 = re * re + im * im;
        const mag = Math.sqrt(mag2);
        bins.push({ freq, mag });
        weightedFreqSum += freq * mag;
        totalMag += mag;
        if (freq <= 800) lfEnergy += mag2;
        else if (freq >= 2500) hfEnergy += mag2;
        else midEnergy += mag2;
      }
      const hfOverLfDb = 10 * Math.log10((hfEnergy + 1e-18) / (lfEnergy + 1e-18));
      const spectralCentroidHz = totalMag > 0 ? weightedFreqSum / totalMag : 0;

      return {
        onsetSample: onset,
        rmsL: Math.round(rmsL * 1e6) / 1e6,
        rmsR: Math.round(rmsR * 1e6) / 1e6,
        rmsMono: Math.round(Math.sqrt((sumL2 + sumR2) / (2 * L.length)) * 1e6) / 1e6,
        lrDiffDb: Math.round(lrDiffDb * 1000) / 1000,
        itdLagSamples: bestLag,
        hfOverLfDb: Math.round(hfOverLfDb * 1000) / 1000,
        spectralCentroidHz: Math.round(spectralCentroidHz * 10) / 10,
        L: Array.from(L.slice(onset, onset + 2048)),
        R: Array.from(R.slice(onset, onset + 2048)),
      };
    };

    // Execute real public/sandstorm/js/audio.js inside an isolated Function backed by a REAL OfflineAudioContext!
    async function renderCondition(label, camPosArr, camFwdArr, srcPosArr, opts = {}) {
      const offline = new OfflineAudioContext(2, N, SR);
      // Allow real Sound.play/setListener running-state guard to populate the OfflineAudioContext graph before startRendering()
      Object.defineProperty(offline, 'state', { get: () => 'running', configurable: true });
      const graphNodes = { pannerModels: [], biquadFreqs: [] };

      const origCreatePanner = offline.createPanner.bind(offline);
      offline.createPanner = () => {
        if (opts.bypassPanner) {
          // Negative control: replace PannerNode with transparent unity GainNode!
          const g = offline.createGain();
          g.gain.value = 1;
          g.positionX = { value: 0 }; g.positionY = { value: 0 }; g.positionZ = { value: 0 };
          g.setPosition = () => {};
          graphNodes.pannerModels.push('BYPASSED_GAIN');
          return g;
        }
        const p = origCreatePanner();
        graphNodes.pannerModels.push('REAL_HRTF_PANNER');
        return p;
      };
      const origCreateBiquad = offline.createBiquadFilter.bind(offline);
      offline.createBiquadFilter = () => {
        const b = origCreateBiquad();
        const origFreq = b.frequency;
        // Track non-muffle per-voice occlusion filter settings
        if (opts.bypassOcclusion) {
          Object.defineProperty(b, 'frequency', {
            get: () => ({
              get value() { return origFreq.value; },
              set value(_v) { origFreq.value = 20000; },
              setValueAtTime() {},
              linearRampToValueAtTime() {},
              setTargetAtTime() {},
              cancelScheduledValues() {},
            }),
          });
        }
        return b;
      };

      // Deterministic Math.random so synthAll() generates the EXACT same dry shot_ak AudioBuffer across all runs!
      let seed = 0x13579bdf;
      const origRand = Math.random;
      Math.random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const origAC = window.AudioContext;
      window.AudioContext = function WrappedOfflineAC() { return offline; };
      try {
        const makeSound = new Function('Settings', 'clamp', 'rand', 'lerp', audioJsSrc + '\nreturn Sound;');
        const Snd = makeSound(
          { data: { muted: false, volume: 1.0, volSfx: 1.0, volAmb: 0, volUi: 1.0 }, onChange() {} },
          (v, a, b) => Math.max(a, Math.min(b, v)),
          (a, b) => a + Math.random() * (b - a),
          (a, b, t) => a + (b - a) * t,
        );
        Snd.init();
        const camPos = new THREE.Vector3(...camPosArr);
        const camFwd = new THREE.Vector3(...camFwdArr).normalize();
        const camUp = new THREE.Vector3(0, 1, 0);
        const srcPos = new THREE.Vector3(...srcPosArr);
        const pParams = computePlayAtParams(camPosArr, srcPosArr);
        graphNodes.biquadFreqs.push(pParams.lp);

        Snd.setListener(camPos, camFwd, camUp);
        // Disable reverb send (rev: 0) so directional HRTF & occlusion filter response are measured directly on the direct path
        Snd.play('shot_ak', {
          pos: srcPos,
          vol: opts.forceUnityVol ? 1.0 : pParams.vol,
          ref: 3.0,
          roll: 1.0,
          lp: opts.bypassOcclusion ? 20000 : pParams.lp,
          delay: 0.01,
          dist: pParams.d,
          rev: 0,
          noPitch: true,
        });
      } finally {
        window.AudioContext = origAC;
        Math.random = origRand;
      }

      const rendered = await offline.startRendering();
      const m = analyzePcm(rendered);
      return {
        label,
        camPos: camPosArr,
        camFwd: camFwdArr,
        srcPos: srcPosArr,
        worldParams: computePlayAtParams(camPosArr, srcPosArr),
        graphNodes,
        metrics: {
          onsetSample: m.onsetSample,
          rmsL: m.rmsL,
          rmsR: m.rmsR,
          rmsMono: m.rmsMono,
          lrDiffDb: m.lrDiffDb,
          itdLagSamples: m.itdLagSamples,
          hfOverLfDb: m.hfOverLfDb,
          spectralCentroidHz: m.spectralCentroidHz,
        },
        _L: m.L,
        _R: m.R,
      };
    }

    const computeWaveformDiff = (a, b) => {
      let diff2 = 0, ref2 = 0;
      const n = Math.min(a._L.length, b._L.length);
      for (let i = 0; i < n; i++) {
        const dL = a._L[i] - b._L[i];
        const dR = a._R[i] - b._R[i];
        diff2 += dL * dL + dR * dR;
        ref2 += a._L[i] * a._L[i] + a._R[i] * a._R[i];
      }
      return Math.round(Math.sqrt(diff2 / (ref2 + 1e-18)) * 10000) / 10000;
    };

    const stripPcm = (r) => {
      const { _L, _R, ...rest } = r;
      return rest;
    };

    // Real product graph renders on subway_station:
    // Clear-LOS center track LEFT/RIGHT/TURNED_180 (+/-5m between tracks at eye height 1.5m) + FRONT/BACK (+/-16m) + OPEN vs SERVICE-WALL OCCLUDED
    const left = await renderCondition('LEFT_west_clear_5m', [0, 1.5, 0], [0, 0, -1], [-5, 1.5, 0]);
    const right = await renderCondition('RIGHT_east_clear_5m', [0, 1.5, 0], [0, 0, -1], [5, 1.5, 0]);
    const turned180 = await renderCondition('TURNED_180_same_west_now_RIGHT', [0, 1.5, 0], [0, 0, 1], [-5, 1.5, 0]);
    const front = await renderCondition('FRONT_north_tunnel', [0, 0.42, 0], [0, 0, -1], [0, 0.42, -16]);
    const back = await renderCondition('BACK_south_tunnel', [0, 0.42, 0], [0, 0, -1], [0, 0.42, 16]);
    const openTrack = await renderCondition('OPEN_track_20m', [0, 0.42, -10], [0, 0, 1], [0, 0.42, 10]);
    const wallOccluded = await renderCondition('OCCLUDED_service_wall_10m', [-28.5, 1.5, 0], [0, 0, -1], [-38.5, 1.5, 0]);
    const frontBackWaveDiff = computeWaveformDiff(front, back);
    const frontBackCentroidDiffHz = Math.round((front.metrics.spectralCentroidHz - back.metrics.spectralCentroidHz) * 10) / 10;

    // Negative control A: bypass PannerNode
    const negLeft = await renderCondition('NEG_BYPASS_PANNER_LEFT', [0, 1.5, 0], [0, 0, -1], [-5, 1.5, 0], { bypassPanner: true });
    const negRight = await renderCondition('NEG_BYPASS_PANNER_RIGHT', [0, 1.5, 0], [0, 0, -1], [5, 1.5, 0], { bypassPanner: true });
    const negFront = await renderCondition('NEG_BYPASS_PANNER_FRONT', [0, 0.42, 0], [0, 0, -1], [0, 0.42, -16], { bypassPanner: true });
    const negBack = await renderCondition('NEG_BYPASS_PANNER_BACK', [0, 0.42, 0], [0, 0, -1], [0, 0.42, 16], { bypassPanner: true });
    const negFrontBackWaveDiff = computeWaveformDiff(negFront, negBack);

    // Negative control B: bypass Occlusion BiquadFilterNode on wallOccluded
    const negWallNoFilter = await renderCondition('NEG_BYPASS_OCCLUSION_WALL', [-28.5, 1.5, 0], [0, 0, -1], [-38.5, 1.5, 0], { bypassOcclusion: true });

    MapGen.dispose(builtMap, scene);

    return {
      inputSource: 'public/sandstorm/js/audio.js original procedural shot_ak buffer (zero external copyrighted audio)',
      graphConfig: {
        context: 'OfflineAudioContext(2ch, 44100Hz, 0.45s)',
        chain: 'AudioBufferSourceNode -> BiquadFilterNode(lowpass occlusion) -> GainNode -> PannerNode(HRTF/inverse) -> sfxBus -> muffle -> master -> DynamicsCompressorNode -> destination',
        reverbSend: 0,
      },
      humanLiveEarListeningCompleted: false,
      physicalSpeakerScopeNote: 'Real browser OfflineAudioContext PCM DSP verification; physical speakers and human-ear listening remain tracked under E05 (#41).',
      renders: {
        left: stripPcm(left),
        right: stripPcm(right),
        turned180: stripPcm(turned180),
        front: stripPcm(front),
        back: stripPcm(back),
        openTrack: stripPcm(openTrack),
        wallOccluded: stripPcm(wallOccluded),
      },
      frontBackComparison: {
        frontLrDiffDb: front.metrics.lrDiffDb,
        backLrDiffDb: back.metrics.lrDiffDb,
        frontBackNormalizedWaveformDiff: frontBackWaveDiff,
        frontCentroidHz: front.metrics.spectralCentroidHz,
        backCentroidHz: back.metrics.spectralCentroidHz,
        frontBackCentroidDiffHz,
        frontHfOverLfDb: front.metrics.hfOverLfDb,
        backHfOverLfDb: back.metrics.hfOverLfDb,
      },
      occlusionComparison: {
        openClearLos: openTrack.worldParams.clearLos,
        wallClearLos: wallOccluded.worldParams.clearLos,
        openLpHz: openTrack.worldParams.lp,
        wallLpHz: wallOccluded.worldParams.lp,
        openHfOverLfDb: openTrack.metrics.hfOverLfDb,
        wallHfOverLfDb: wallOccluded.metrics.hfOverLfDb,
        hfDropDb: Math.round((openTrack.metrics.hfOverLfDb - wallOccluded.metrics.hfOverLfDb) * 1000) / 1000,
        openCentroidHz: openTrack.metrics.spectralCentroidHz,
        wallCentroidHz: wallOccluded.metrics.spectralCentroidHz,
      },
      negativeControls: {
        bypassPanner: {
          leftLrDiffDb: negLeft.metrics.lrDiffDb,
          rightLrDiffDb: negRight.metrics.lrDiffDb,
          frontBackNormalizedWaveformDiff: negFrontBackWaveDiff,
        },
        bypassOcclusionFilter: {
          wallNoFilterHfOverLfDb: negWallNoFilter.metrics.hfOverLfDb,
          wallNoFilterCentroidHz: negWallNoFilter.metrics.spectralCentroidHz,
          hfDropVsOpenDb: Math.round((openTrack.metrics.hfOverLfDb - negWallNoFilter.metrics.hfOverLfDb) * 1000) / 1000,
        },
      },
    };
  });

  await context.close();

  const r = audioResult.renders;
  const fb = audioResult.frontBackComparison;
  const occ = audioResult.occlusionComparison;
  const negP = audioResult.negativeControls.bypassPanner;
  const negO = audioResult.negativeControls.bypassOcclusionFilter;

  // Positive assertions on REAL rendered KEMAR HRTF PCM samples (broadband gunshot thump yields ~2.92 dB ILD + ~33-sample / 0.75ms ITD)
  const leftRightOk =
    r.left.metrics.lrDiffDb > 2.5 &&
    r.right.metrics.lrDiffDb < -2.5 &&
    r.turned180.metrics.lrDiffDb < -2.5 &&
    r.left.metrics.itdLagSamples >= 20 &&
    r.right.metrics.itdLagSamples <= -20 &&
    r.turned180.metrics.itdLagSamples <= -20;

  // Front vs Back: both centered (|L/R dB| < 0.6), AND real KEMAR HRTF pinna produces non-zero spectral/waveform distinction!
  const frontBackOk =
    Math.abs(fb.frontLrDiffDb) < 0.6 &&
    Math.abs(fb.backLrDiffDb) < 0.6 &&
    fb.frontBackNormalizedWaveformDiff > 0.05 &&
    Math.abs(fb.frontBackCentroidDiffHz) > 10;

  // Wall occlusion: exact shared predicate evaluated on BOTH real occluded path and bypassed-filter negative control!
  const occlusionPredicate = (hfDropDb, wallCentroidHz, openCentroidHz) =>
    hfDropDb > 8.0 && wallCentroidHz < openCentroidHz - 200;
  const occlusionOk =
    occ.openClearLos === true &&
    occ.wallClearLos === false &&
    occlusionPredicate(occ.hfDropDb, occ.wallCentroidHz, occ.openCentroidHz);

  // Negative controls MUST FAIL the exact same directional & occlusion predicates!
  const negPannerFailsDirectional =
    !(negP.leftLrDiffDb > 2.5) &&
    !(negP.rightLrDiffDb < -2.5) &&
    !(negP.frontBackNormalizedWaveformDiff > 0.05) &&
    Math.abs(negP.leftLrDiffDb) < 0.05 &&
    negP.frontBackNormalizedWaveformDiff < 0.001;
  const negOcclusionFailsDrop = !occlusionPredicate(
    negO.hfDropVsOpenDb,
    negO.wallNoFilterCentroidHz,
    occ.openCentroidHz,
  );

  return {
    ok: leftRightOk && frontBackOk && occlusionOk && negPannerFailsDirectional && negOcclusionFailsDrop,
    evidenceTier: '真实浏览器 Chrome OfflineAudioContext 音频图 PCM 渲染输出 + 双负对照',
    checks: { leftRightOk, frontBackOk, occlusionOk, negPannerFailsDirectional, negOcclusionFailsDrop },
    ...audioResult,
  };
}

async function main() {
  const { outDir } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });
  const backend = await bootLocalBackendAndProxy();
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist'],
  });

  try {
    console.log(`[v5-e2e] Backend ready at ${backend.origin} | Chrome ${browser.version()}`);

    console.log('[v5-e2e] Running Suite 1: #15 Native Chrome Quota-Full -> Recovery -> Real Local D1...');
    const s15 = await runSuite15NativeChromeD1(browser, backend);
    writeLF(path.join(outDir, '15-native-chrome-d1.json'), JSON.stringify(s15, null, 2));
    writeLF(
      path.join(outDir, '15-native-chrome-d1.log'),
      `[#15 Native Chrome + Local D1] ok=${s15.ok} chrome=${s15.chromeVersion} padLen=${s15.quotaSetup.padLen} err=${s15.quotaSetup.writeErr} | d1DuringQuota=${JSON.stringify(s15.d1DuringQuota)} intact=${s15.deltaStillIntactDuringQuota} | d1AfterRecovery=${JSON.stringify(s15.d1AfterRecovery)} retryHttp=${s15.retryStatus} finalUser=${s15.finalBrowserState.userId}`,
    );
    console.log(`[v5-e2e] Suite 1 (#15): ok=${s15.ok} d1During=${JSON.stringify(s15.d1DuringQuota)} d1After=${JSON.stringify(s15.d1AfterRecovery)}`);

    console.log('[v5-e2e] Running Suite 2: #10 Single Real Browser Page -> Reload -> Training -> Formal -> Real Local D1 + 2 Neg Controls...');
    const s10 = await runSuite10RealBrowserD1(browser, backend);
    writeLF(path.join(outDir, '10-browser-d1-e2e.json'), JSON.stringify(s10, null, 2));
    writeLF(
      path.join(outDir, '10-browser-d1-e2e.log'),
      `[#10 Single-Page Real Browser + Local D1] ok=${s10.ok} pos=${s10.positiveOk} negStart=${s10.negStartDetectedFailure} negQuit=${s10.negQuitDetectedFailure} | d1AfterMig=${JSON.stringify(s10.positive.d1CountsAfterMig)} d1AfterRetryAndB=${JSON.stringify(s10.positive.d1CountsAfterRetryAndB)}`,
    );
    console.log(`[v5-e2e] Suite 2 (#10): ok=${s10.ok} pos=${s10.positiveOk} negStart=${s10.negStartDetectedFailure} negQuit=${s10.negQuitDetectedFailure}`);

    console.log('[v5-e2e] Running Suite 3: #16 Cross-Context Cloud Sync -> Empty-Context Relogin Real Local D1...');
    const s16 = await runSuite16CrossContextReloginD1(browser, backend);
    writeLF(path.join(outDir, '16-cross-context-relogin-d1.json'), JSON.stringify(s16, null, 2));
    writeLF(
      path.join(outDir, '16-cross-context-relogin-d1.log'),
      `[#16 Cross-Context Relogin + Local D1] ok=${s16.ok} user=${s16.ctx2Restored.userId} activeOnLogin=${s16.ctx2Restored.activeLoadoutOnLogin} CT=${JSON.stringify(s16.ctx2Restored.ctSummary)} T=${JSON.stringify(s16.ctx2Restored.tSummary)}`,
    );
    console.log(`[v5-e2e] Suite 3 (#16): ok=${s16.ok}`);

    console.log('[v5-e2e] Running Suite 4: #38/L05 Real Chrome OfflineAudioContext PCM Rendering + 2 Neg Controls...');
    const s38 = await runSuite38L05RealAudioGraph(browser, backend);
    writeLF(path.join(outDir, '38-l05-real-audio-graph.json'), JSON.stringify(s38, null, 2));
    writeLF(
      path.join(outDir, '38-l05-real-audio-graph.log'),
      `[#38 L05 Real OfflineAudioContext] ok=${s38.ok} checks=${JSON.stringify(s38.checks)} | LEFT=${s38.renders.left.metrics.lrDiffDb}dB(itd=${s38.renders.left.metrics.itdLagSamples}) RIGHT=${s38.renders.right.metrics.lrDiffDb}dB(itd=${s38.renders.right.metrics.itdLagSamples}) FLIP180=${s38.renders.turned180.metrics.lrDiffDb}dB | FB_waveDiff=${s38.frontBackComparison.frontBackNormalizedWaveformDiff} FB_centroid=${s38.frontBackComparison.frontCentroidHz}Hz/${s38.frontBackComparison.backCentroidHz}Hz | OCC_hfDrop=${s38.occlusionComparison.hfDropDb}dB (${s38.occlusionComparison.openCentroidHz}Hz->${s38.occlusionComparison.wallCentroidHz}Hz) | negPanner=${JSON.stringify(s38.negativeControls.bypassPanner)} negOcc=${JSON.stringify(s38.negativeControls.bypassOcclusionFilter)}`,
    );
    console.log(`[v5-e2e] Suite 4 (#38/L05): ok=${s38.ok} checks=${JSON.stringify(s38.checks)}`);

    const summary = {
      generatedAt: new Date().toISOString(),
      chromeVersion: browser.version(),
      allPassed: Boolean(s15.ok && s10.ok && s16.ok && s38.ok),
      suites: { s15: s15.ok, s10: s10.ok, s16: s16.ok, s38: s38.ok },
    };
    writeLF(path.join(outDir, 'v5-browser-e2e-summary.json'), JSON.stringify(summary, null, 2));
    if (!summary.allPassed) {
      console.error('[v5-e2e] FAILED:', JSON.stringify(summary));
      process.exitCode = 1;
    } else {
      console.log('[v5-e2e] ALL 4 REAL BROWSER + D1 + AUDIO SUITES PASSED!');
    }
  } finally {
    await browser.close();
    await backend.close();
  }
}

main().catch((err) => {
  console.error('[v5-e2e] FATAL:', err);
  process.exit(1);
});
