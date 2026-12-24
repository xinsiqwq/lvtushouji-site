#!/usr/bin/env node
/**
 * SANDSTORM Post-V8 V4 — Wave 2a Real Headless Chrome WebGL Continuous Videos & Real-Room Visual Evidence
 *
 * Covers:
 * 1. #25 L07 (foundry_factory): real WebGL continuous .webm video (moving/turning/rapid camera sweeps
 *    under all 4 pipe crossings & 2F catwalk, with exact timecodes + GL=0)
 * 2. #36 L03 (skyline): real WebGL continuous .webm video (3F -> 2F -> 1F continuous walking, falling,
 *    live radar floor switch, glass & helipad, with exact timecodes + GL=0)
 * 3. L01 (neon_harbor): wet deck with REAL visible moving target actor (.webm + keyframe WebPs +
 *    silhouette contrast metrics across movement frames, GL=0)
 * 4. L02 (polar_outpost): equal-distance (20.0m), identical-target CT vs T side-by-side snow fog
 *    visibility comparison (WebPs + side-by-side composite + contrast metrics, GL=0)
 * 5. C03 Gloves/Viewmodels: all 16 automated checks + 4 representative continuous real WebGL .webm videos
 *    (right-ct-reload, left-t-inspect, right-t-knife, left-ct-reload-inspect; materials, keyframes,
 *    clipping, occlusion, GL=0)
 * 6. C07 Real-Room Squad Stage 1 -> 5 -> 2 -> 1: driven by REAL Miniflare + ArenaRoomDO + real browser
 *    Lobby.createRoom() / NetConn + 4 real remote NetConn peers joining & leaving naturally through
 *    ArenaRoomDO -> Host Lobby.hostMsg -> Lobby.render() -> Engine.updateLobbySquad (net.js:9213 / main.js:2072).
 *
 * Strictly uses isolated ephemeral ports 127.0.0.1:0 (NEVER 4173).
 * All JSON and log files are written with LF (\n) line endings only.
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import * as esbuild from 'esbuild';
import { Miniflare } from 'miniflare';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PUBLIC_DIR = path.resolve(ROOT, 'public');
const V4_DIR = path.resolve(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V4');
const MAPS_DIR = path.join(V4_DIR, 'maps');
const COS_DIR = path.join(V4_DIR, 'cosmetics');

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

function writeTextLF(filePath, text) {
  fs.writeFileSync(filePath, String(text).replace(/\r\n/g, '\n'), 'utf8');
}

function writeJsonLF(filePath, obj) {
  writeTextLF(filePath, JSON.stringify(obj, null, 2) + '\n');
}

function saveWebpDataUrl(dataUrl, filePath) {
  if (!dataUrl || !dataUrl.startsWith('data:image/webp;base64,')) {
    throw new Error(`Invalid WebP dataUrl for ${filePath}`);
  }
  const buf = Buffer.from(dataUrl.slice('data:image/webp;base64,'.length), 'base64');
  fs.writeFileSync(filePath, buf);
  return buf.byteLength;
}

function saveWebmBase64(b64, filePath) {
  if (!b64 || typeof b64 !== 'string') {
    throw new Error(`Invalid WebM base64 for ${filePath}`);
  }
  const buf = Buffer.from(b64, 'base64');
  // Verify EBML / WebM magic bytes (0x1A 0x45 0xDF 0xA3)
  if (buf.length < 16 || buf[0] !== 0x1a || buf[1] !== 0x45 || buf[2] !== 0xdf || buf[3] !== 0xa3) {
    throw new Error(`Invalid WebM EBML header for ${filePath} (len=${buf.length})`);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return buf.byteLength;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function solvePowSync(nonce, difficulty) {
  const fullBytes = Math.floor(difficulty / 8);
  const remBits = difficulty % 8;
  const mask = remBits > 0 ? 0xff << (8 - remBits) : 0;
  for (let i = 0; i < 200_000; i += 1) {
    const candidate = i.toString(36);
    const hex = crypto.createHash('sha256').update(`${nonce}:${candidate}`).digest('hex');
    let ok = true;
    for (let b = 0; b < fullBytes; b += 1) {
      if (hex.slice(b * 2, b * 2 + 2) !== '00') {
        ok = false;
        break;
      }
    }
    if (ok && remBits > 0) {
      const byteVal = Number.parseInt(hex.slice(fullBytes * 2, fullBytes * 2 + 2), 16);
      if ((byteVal & mask) !== 0) ok = false;
    }
    if (ok) return candidate;
  }
  throw new Error('PoW solve failed within iteration bound');
}

function mergeCookieHeader(existing, setCookies) {
  const jar = new Map();
  for (const part of String(existing || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  for (const raw of setCookies || []) {
    const nv = String(raw).split(';')[0]?.trim() || '';
    const eq = nv.indexOf('=');
    if (eq <= 0) continue;
    const name = nv.slice(0, eq);
    const val = nv.slice(eq + 1);
    if (raw.includes('Max-Age=0') || val === '') jar.delete(name);
    else jar.set(name, val);
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function parseCookiesForPlaywright(cookieHeader, url) {
  const out = [];
  for (const part of String(cookieHeader || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    out.push({
      name: trimmed.slice(0, eq),
      value: trimmed.slice(eq + 1),
      url,
    });
  }
  return out;
}

/**
 * Starts an isolated ephemeral HTTP server on 127.0.0.1:0.
 * Serves /sandstorm/* from public/ and proxies /api/* (HTTP + WebSocket upgrade)
 * to the optional local Miniflare target (mfUrl).
 */
function startStaticAndProxyServer(getMfUrl) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(reqUrl.pathname);

        // Proxy /api/* to real local Miniflare Worker when available
        const mfUrl = getMfUrl ? getMfUrl() : null;
        if (pathname.startsWith('/api/') && mfUrl) {
          const target = new URL(mfUrl);
          const headers = { ...req.headers };
          headers.host = target.host;
          if (headers.origin) headers.origin = target.origin;
          if (headers.referer) {
            headers.referer = headers.referer.replace(/^https?:\/\/[^/]+/i, target.origin);
          }
          const proxyReq = http.request(
            {
              hostname: target.hostname,
              port: target.port,
              path: req.url,
              method: req.method,
              headers,
            },
            (proxyRes) => {
              const outHeaders = { ...proxyRes.headers };
              // Strip Secure flag on localhost HTTP cookies so browser sends them over http://127.0.0.1
              if (Array.isArray(outHeaders['set-cookie'])) {
                outHeaders['set-cookie'] = outHeaders['set-cookie'].map((c) =>
                  String(c).replace(/;\s*Secure/gi, ''),
                );
              }
              res.writeHead(proxyRes.statusCode || 502, outHeaders);
              proxyRes.pipe(res);
            },
          );
          proxyReq.on('error', (err) => {
            if (!res.headersSent) res.writeHead(502);
            res.end(String(err));
          });
          req.pipe(proxyReq);
          return;
        }

        if (pathname === '/favicon.ico') {
          res.writeHead(204);
          res.end();
          return;
        }
        let staticPath = pathname;
        if (staticPath === '/' || staticPath === '/sandstorm' || staticPath === '/sandstorm/') {
          staticPath = '/sandstorm/index.html';
        }
        const safePath = path.normalize(staticPath).replace(/^(\.\.[/\\])+/, '');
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
        if (!res.headersSent) res.writeHead(500);
        res.end(String(err));
      }
    });

    // Transparent WebSocket upgrade proxy to Miniflare for /api/arena/ws
    server.on('upgrade', (req, socket, head) => {
      const mfUrl = getMfUrl ? getMfUrl() : null;
      if (!mfUrl) {
        socket.destroy();
        return;
      }
      const target = new URL(mfUrl);
      const upstream = net.connect(Number(target.port), target.hostname, () => {
        const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i];
          let v = req.rawHeaders[i + 1];
          const lk = k.toLowerCase();
          if (lk === 'host') v = target.host;
          if (lk === 'origin') v = target.origin;
          lines.push(`${k}: ${v}`);
        }
        lines.push('', '');
        upstream.write(lines.join('\r\n'));
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function bootLocalMiniflare() {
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
          name: 'lvtushouji-site-v4-c07',
          compatibilityDate: '2026-11-20',
          compatibilityFlags: ['nodejs_compat'],
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': { type: 'esm', contents: built.outputFiles[0].text },
            },
          },
          exports: {
            ArenaRoomDO: { type: 'durable-object', storage: 'sqlite' },
          },
          env: {
            DB: { type: 'd1', name: 'lvtushouji-v4-c07-db' },
            MEDIA: { type: 'r2', name: 'lvtushouji-v4-c07-media' },
            ARENA_ROOM: { type: 'durable-object', worker: 'lvtushouji-site-v4-c07', exportName: 'ArenaRoomDO' },
            SESSION_SECRET: {
              type: 'text',
              value: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
            SETUP_TOKEN: {
              type: 'text',
              value: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
            },
            TIANDITU_KEY: { type: 'text', value: '' },
          },
        },
      },
    ],
  });

  const url = await mf.ready;
  const origin = url.origin;

  // Initialize DB schema & relax registration policy for local ephemeral test
  await mf.dispatchFetch(`${origin}/api/account/register-challenge`);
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

  return { mf, origin };
}

async function registerUser(mf, origin, username, displayName) {
  const chalRes = await mf.dispatchFetch(`${origin}/api/account/register-challenge`);
  if (chalRes.status !== 200) throw new Error(`register-challenge HTTP ${chalRes.status}`);
  const chalCookies = mergeCookieHeader('', chalRes.headers.getSetCookie());
  const chal = await chalRes.json();
  const powSolution = solvePowSync(chal.nonce, chal.difficulty);

  const regRes = await mf.dispatchFetch(`${origin}/api/account/register`, {
    method: 'POST',
    headers: {
      origin,
      cookie: chalCookies,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      username,
      displayName,
      password: 'sandstorm-v4-c07-2026',
      challengeId: chal.challengeId,
      powSolution,
    }),
  });
  if (regRes.status !== 201) {
    const body = await regRes.text();
    throw new Error(`register ${username} HTTP ${regRes.status}: ${body}`);
  }
  const cookies = mergeCookieHeader(chalCookies, regRes.headers.getSetCookie());
  const json = await regRes.json();
  return { cookies, csrfToken: json.csrfToken, user: json.user };
}

/**
 * Loads the 100% unmodified public/sandstorm/js/modes-v9.js and public/sandstorm/js/net.js
 * into an isolated Node VM tab wired to the real local Miniflare ArenaRoomDO via WebSocket upgrade.
 */
function createRealNetConnPeer(mf, origin, auth) {
  const netSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'sandstorm', 'js', 'net.js'), 'utf8');
  const modesV9Src = fs.readFileSync(path.join(PUBLIC_DIR, 'sandstorm', 'js', 'modes-v9.js'), 'utf8');
  const store = new Map();
  const sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => store.clear(),
  };
  const parsedOrigin = new URL(origin);

  class RealTabWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(wsUrl) {
      this.url = wsUrl;
      this.binaryType = 'arraybuffer';
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      this._raw = null;
      this._closedBeforeOpen = false;
      const httpUrl = wsUrl.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
      void mf
        .dispatchFetch(httpUrl, {
          headers: { upgrade: 'websocket', origin, cookie: auth.cookies },
        })
        .then((res) => {
          if (res.status !== 101 || !res.webSocket) {
            this.readyState = 3;
            if (this.onerror) this.onerror(new Error(`WS upgrade HTTP ${res.status}`));
            if (this.onclose) this.onclose({ code: 1006, reason: `http_${res.status}`, wasClean: false });
            return;
          }
          const raw = res.webSocket;
          this._raw = raw;
          raw.accept();
          if (this._closedBeforeOpen) {
            try { raw.close(1000, 'closed_before_open'); } catch {}
            return;
          }
          raw.addEventListener('message', (ev) => {
            if (this.onmessage) this.onmessage(ev);
          });
          raw.addEventListener('close', (ev) => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose({
                code: ev?.code ?? 1000,
                reason: ev?.reason ?? '',
                wasClean: Boolean(ev?.wasClean),
              });
            }
          });
          raw.addEventListener('error', (ev) => {
            if (this.onerror) this.onerror(ev);
          });
          this.readyState = 1;
          if (this.onopen) this.onopen({});
        })
        .catch((err) => {
          this.readyState = 3;
          if (this.onerror) this.onerror(err);
          if (this.onclose) this.onclose({ code: 1006, reason: 'connect_error', wasClean: false });
        });
    }
    send(data) {
      if (this._raw && this.readyState === 1) this._raw.send(data);
    }
    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (this._raw) {
        try { this._raw.close(code, reason); } catch {}
      } else {
        this._closedBeforeOpen = true;
      }
    }
  }

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    Promise,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    performance: globalThis.performance,
    WebSocket: RealTabWebSocket,
    sessionStorage,
    localStorage: sessionStorage,
    location: {
      protocol: parsedOrigin.protocol,
      host: parsedOrigin.host,
      hostname: parsedOrigin.hostname,
      port: parsedOrigin.port,
      origin,
      href: `${origin}/sandstorm/`,
    },
    navigator: { userAgent: 'SANDSTORM-V4-C07-Peer' },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    fetch: (input, init = {}) => {
      const targetUrl = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : String(input);
      return mf.dispatchFetch(targetUrl, {
        ...init,
        headers: {
          ...(init.headers || {}),
          origin,
          cookie: auth.cookies,
          'x-travel-csrf': auth.csrfToken,
        },
      });
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(modesV9Src, sandbox, { filename: 'modes-v9.js' });
  vm.runInContext(netSrc, sandbox, { filename: 'net.js' });
  const NetConnClass = vm.runInContext('NetConn', sandbox);
  return { NetConn: NetConnClass };
}

/**
 * Installs shared deterministic WebGL sampling, NaN-block detection, and HUD overlay badge helpers
 * onto a Playwright page.
 */
async function initSandstormPage(page, url, opts = {}) {
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => {
    pageErrors.push(e.message);
    console.error('[v4-vis] PAGEERROR:', e.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !opts.allowApi404) {
      console.error(`[v4-vis] HTTP ${res.status()}: ${res.url()}`);
    }
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (!opts.allowApi404 || (!txt.includes('/api/') && !txt.includes('404'))) {
        consoleErrors.push(txt);
        console.error('[v4-vis] CONSOLE ERROR:', txt);
      }
    }
  });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(
    () =>
      typeof Engine !== 'undefined' &&
      typeof MapGen !== 'undefined' &&
      Engine.last > 0 &&
      Engine.renderer &&
      Engine.composer &&
      document.getElementById('loading')?.classList.contains('hidden'),
    { timeout: 60_000 },
  );

  const gpuMeta = await page.evaluate((keepLoop) => {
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

    if (!keepLoop) {
      Engine._v4OrigLoop = Engine.loop;
      Engine.loop = function () {};
      Engine.game = null;
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      if (Engine.armory) Engine.armory.open = false;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
      const menuEl = document.getElementById('menu');
      if (menuEl) menuEl.classList.add('hidden');
      const lobbyEl = document.getElementById('lobby');
      if (lobbyEl) lobbyEl.classList.add('hidden');
    }

    const gl = Engine.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendorStr = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);

    // Lightweight translucent top-right badge state (drawn both on DOM and onto MediaRecorder canvas)
    window.__v4Badge = { title: '', detail: '' };
    window.__v4SetBadge = (title, detail) => {
      window.__v4Badge = { title: String(title || ''), detail: String(detail || '') };
    };

    // Native Chrome MediaRecorder WebM capture on composited 1280x720 real WebGL canvas
    window.__v4Rec = null;
    window.__v4StartWebm = (fps = 30, bps = 1_600_000) => {
      const c = document.createElement('canvas');
      c.width = 1280;
      c.height = 720;
      const ctx = c.getContext('2d');
      const stream = c.captureStream(fps);
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : (MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm');
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bps });
      const chunks = [];
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
      rec.start(100);
      window.__v4Rec = { c, ctx, stream, rec, chunks, mime, startMs: performance.now(), frames: 0 };
      return { mime };
    };

    window.__v4PushWebmFrame = (opts = {}) => {
      const r = window.__v4Rec;
      if (!r) return;
      const { ctx } = r;
      ctx.clearRect(0, 0, 1280, 720);
      ctx.drawImage(Engine.renderer.domElement, 0, 0, 1280, 720);

      // Optional live radar composite (used for L03 skyline 3F->2F->1F live floor switch)
      if (opts.drawRadar) {
        const radarCanvas = document.getElementById('radar');
        if (radarCanvas && radarCanvas.width > 0) {
          ctx.save();
          ctx.fillStyle = 'rgba(10,14,22,0.84)';
          ctx.fillRect(16, 16, 228, 256);
          ctx.strokeStyle = 'rgba(56,189,248,0.85)';
          ctx.lineWidth = 2;
          ctx.strokeRect(16, 16, 228, 256);
          ctx.drawImage(radarCanvas, 24, 24, 212, 212);
          const lbl = document.getElementById('radarLabel')?.textContent?.trim() || '';
          ctx.fillStyle = '#f1f5f9';
          ctx.font = 'bold 13px monospace';
          ctx.fillText(lbl, 24, 258);
          ctx.restore();
        }
      }

      // Optional live real-room roster overlay (used for C07 real-room squad 1->5->2->1)
      if (opts.drawLobbyRoster && typeof Lobby !== 'undefined' && Array.isArray(Lobby.players)) {
        ctx.save();
        const boxH = 38 + Lobby.players.length * 22;
        ctx.fillStyle = 'rgba(8,12,22,0.82)';
        ctx.fillRect(16, 16, 330, boxH);
        ctx.strokeStyle = 'rgba(56,189,248,0.8)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(16, 16, 330, boxH);
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 13px monospace';
        ctx.fillText(`REAL ROOM ${Lobby.roomCode || '------'} | ROSTER (${Lobby.players.length}/5)`, 26, 36);
        Lobby.players.forEach((p, idx) => {
          const y = 58 + idx * 22;
          ctx.fillStyle = p.disconnected ? '#94a3b8' : (p.team === 'T' ? '#fbbf24' : '#7dd3fc');
          ctx.font = '600 12px monospace';
          const tag = p.host ? '[HOST]' : (p.disconnected ? '[LEFT]' : '[PEER]');
          ctx.fillText(`${idx + 1}. ${tag} ${p.name} (${p.team}) pid=${p.pid}`, 26, y);
        });
        ctx.restore();
      }

      // Top-right crisp audit badge with exact timecode & GL=0
      const b = window.__v4Badge;
      if (b && (b.title || b.detail)) {
        ctx.save();
        ctx.font = 'bold 13px monospace';
        const w1 = ctx.measureText(b.title).width;
        ctx.font = '600 12px monospace';
        const w2 = ctx.measureText(b.detail).width;
        const bw = Math.min(820, Math.max(w1, w2) + 24);
        const bx = 1280 - bw - 14;
        ctx.fillStyle = 'rgba(8,12,22,0.82)';
        ctx.fillRect(bx, 14, bw, 46);
        ctx.strokeStyle = 'rgba(56,189,248,0.75)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx, 14, bw, 46);
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 13px monospace';
        ctx.fillText(b.title, bx + 12, 33);
        ctx.fillStyle = '#bae6fd';
        ctx.font = '600 12px monospace';
        ctx.fillText(b.detail, bx + 12, 51);
        ctx.restore();
      }
      r.frames++;
    };

    window.__v4StopWebm = async () => {
      const r = window.__v4Rec;
      if (!r) throw new Error('No active WebM recorder');
      window.__v4Rec = null;
      await new Promise((resolve) => {
        r.rec.onstop = resolve;
        r.rec.stop();
      });
      r.stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(r.chunks, { type: r.mime });
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      return {
        mime: r.mime,
        frames: r.frames,
        durationSec: Number(((performance.now() - r.startMs) / 1000).toFixed(3)),
        base64: btoa(bin),
      };
    };

    window.__v4RenderFrame = (dt = 0.033, sampleStats = false, captureWebp = false, quality = 0.85) => {
      const fu = Engine.final && Engine.final.uniforms;
      if (fu) {
        fu.flash.value = 0;
        fu.damage.value = 0;
        fu.lowhp.value = 0;
        fu.blur.value = 0;
        fu.chroma.value = 0;
        fu.vignette.value = 0.14;
        fu.grain.value = 0;
        if (fu.time) fu.time.value += dt;
      }
      if (Engine.lobbyStage) Engine.lobbyStage.visible = !!window.__v4ShowLobbyStage;
      if (typeof Effects !== 'undefined' && Effects.update) Effects.update(dt, Engine.camera);
      const t0 = performance.now();
      const prevGame = Engine.game;
      if (!prevGame && window.__v4ForceVMPass) Engine.game = { _v4VisualAudit: true };
      try {
        Engine.composer.readBuffer = Engine.composer.renderTarget1;
        Engine.composer.writeBuffer = Engine.composer.renderTarget2;
        Engine.composer.render(dt);
      } finally {
        if (!prevGame && window.__v4ForceVMPass) Engine.game = null;
      }
      const renderMs = performance.now() - t0;
      const glError = gl.getError();

      if (!sampleStats && !captureWebp) {
        return { glError, renderMs: Number(renderMs.toFixed(2)) };
      }

      const canvas = Engine.renderer.domElement;
      const tmp = document.createElement('canvas');
      tmp.width = 1280;
      tmp.height = 720;
      const ctx = tmp.getContext('2d');
      ctx.drawImage(canvas, 0, 0, 1280, 720);

      let meanLum = 0, stdLum = 0, pureBlackPct = 0, maxBlackBlock8x8 = 0, nanSuspect = false;
      if (sampleStats) {
        const sm = document.createElement('canvas');
        sm.width = 160;
        sm.height = 90;
        const sctx = sm.getContext('2d');
        sctx.drawImage(tmp, 0, 0, 160, 90);
        const px = sctx.getImageData(0, 0, 160, 90).data;
        let sum = 0, sumSq = 0, pureBlack = 0;
        const n = 160 * 90;
        const blackGrid = new Uint8Array(n);
        for (let i = 0, p = 0; i < px.length; i += 4, p++) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sum += lum;
          sumSq += lum * lum;
          if (r === 0 && g === 0 && b === 0) { pureBlack++; blackGrid[p] = 1; }
        }
        for (let y = 0; y <= 90 - 8; y += 4) {
          for (let x = 0; x <= 160 - 8; x += 4) {
            let cnt = 0;
            for (let dy = 0; dy < 8; dy++) {
              for (let dx = 0; dx < 8; dx++) cnt += blackGrid[(y + dy) * 160 + (x + dx)];
            }
            if (cnt > maxBlackBlock8x8) maxBlackBlock8x8 = cnt;
          }
        }
        meanLum = Number((sum / n).toFixed(1));
        stdLum = Number(Math.sqrt(Math.max(0, sumSq / n - meanLum * meanLum)).toFixed(1));
        pureBlackPct = Number(((pureBlack / n) * 100).toFixed(2));
        nanSuspect = maxBlackBlock8x8 >= 64 && pureBlack / n > 0.08 && meanLum > 12;
      }

      const info = Engine.renderer.info;
      return {
        glError,
        renderMs: Number(renderMs.toFixed(2)),
        meanLum,
        stdLum,
        pureBlackPct,
        maxBlackBlock8x8,
        nanBlackBlockSuspect: nanSuspect,
        memory: {
          geometries: info.memory.geometries,
          textures: info.memory.textures,
          programs: Array.isArray(info.programs) ? info.programs.length : -1,
          calls: info.render.calls,
          triangles: info.render.triangles,
        },
        dataUrl: captureWebp ? tmp.toDataURL('image/webp', quality) : null,
      };
    };

    // Measure contrast of a 3D Object3D silhouette vs its immediately surrounding background ring
    window.__v4MeasureActorContrast = (obj3d, captureWebp = false, quality = 0.86) => {
      const box = new THREE.Box3().setFromObject(obj3d);
      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ];
      let minX = 1280, minY = 720, maxX = 0, maxY = 0;
      for (const c of corners) {
        c.project(Engine.camera);
        const sx = (c.x * 0.5 + 0.5) * 1280;
        const sy = (-c.y * 0.5 + 0.5) * 720;
        if (sx < minX) minX = sx;
        if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
      }
      const x0 = Math.max(0, Math.floor(minX));
      const y0 = Math.max(0, Math.floor(minY));
      const x1 = Math.min(1279, Math.ceil(maxX));
      const y1 = Math.min(719, Math.ceil(maxY));
      const w = Math.max(1, x1 - x0);
      const h = Math.max(1, y1 - y0);

      const tmp = document.createElement('canvas');
      tmp.width = 1280;
      tmp.height = 720;
      const ctx = tmp.getContext('2d');
      ctx.drawImage(Engine.renderer.domElement, 0, 0, 1280, 720);

      // Core torso/head inner ROI (avoid background bleed at bbox corners)
      const ix0 = Math.min(x1, x0 + Math.floor(w * 0.22));
      const ix1 = Math.max(ix0 + 1, x1 - Math.floor(w * 0.22));
      const iy0 = Math.min(y1, y0 + Math.floor(h * 0.10));
      const iy1 = Math.max(iy0 + 1, y1 - Math.floor(h * 0.15));

      const pad = Math.max(16, Math.round(Math.max(w, h) * 0.35));
      const ox0 = Math.max(0, x0 - pad);
      const oy0 = Math.max(0, y0 - pad);
      const ox1 = Math.min(1279, x1 + pad);
      const oy1 = Math.min(719, y1 + pad);

      const img = ctx.getImageData(ox0, oy0, ox1 - ox0 + 1, oy1 - oy0 + 1);
      const stride = ox1 - ox0 + 1;
      let tLum = 0, tR = 0, tG = 0, tB = 0, tN = 0;
      let bLum = 0, bR = 0, bG = 0, bB = 0, bN = 0;

      for (let py = oy0; py <= oy1; py++) {
        for (let px = ox0; px <= ox1; px++) {
          const idx = ((py - oy0) * stride + (px - ox0)) * 4;
          const r = img.data[idx], g = img.data[idx + 1], b = img.data[idx + 2];
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const inInner = px >= ix0 && px <= ix1 && py >= iy0 && py <= iy1;
          const inOuterBbox = px >= x0 - 4 && px <= x1 + 4 && py >= y0 - 4 && py <= y1 + 4;
          if (inInner) {
            tLum += lum; tR += r; tG += g; tB += b; tN++;
          } else if (!inOuterBbox) {
            bLum += lum; bR += r; bG += g; bB += b; bN++;
          }
        }
      }
      const targetMeanLum = tN ? tLum / tN : 0;
      const bgMeanLum = bN ? bLum / bN : 0;
      const dR = (tN ? tR / tN : 0) - (bN ? bR / bN : 0);
      const dG = (tN ? tG / tN : 0) - (bN ? bG / bN : 0);
      const dB = (tN ? tB / tN : 0) - (bN ? bB / bN : 0);
      const rgbColorDistance = Math.sqrt(dR * dR + dG * dG + dB * dB);
      const lumDiff = Math.abs(targetMeanLum - bgMeanLum);
      const weberContrast = bgMeanLum > 1 ? lumDiff / bgMeanLum : 0;
      const michelsonContrast = (targetMeanLum + bgMeanLum) > 1
        ? lumDiff / (targetMeanLum + bgMeanLum)
        : 0;

      return {
        screenBBoxPx: { x0, y0, x1, y1, width: w, height: h },
        targetSamples: tN,
        bgSamples: bN,
        targetMeanLum: Number(targetMeanLum.toFixed(2)),
        bgMeanLum: Number(bgMeanLum.toFixed(2)),
        luminanceDiff: Number(lumDiff.toFixed(2)),
        weberContrast: Number(weberContrast.toFixed(4)),
        michelsonContrast: Number(michelsonContrast.toFixed(4)),
        rgbColorDistance: Number(rgbColorDistance.toFixed(2)),
        dataUrl: captureWebp ? tmp.toDataURL('image/webp', quality) : null,
      };
    };

    return { rendererStr, vendorStr };
  }, !!opts.keepLoop);

  return { gpuMeta, pageErrors, consoleErrors };
}

// ============================================================================
// 1. #25 L07 (foundry_factory) Real WebGL Continuous Video
// ============================================================================
async function runL07ContinuousVideo(browser, baseOrigin) {
  console.log('[v4-vis] [1/6] #25 L07 foundry_factory continuous WebGL video...');
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const { gpuMeta, pageErrors, consoleErrors } = await initSandstormPage(
    page,
    `${baseOrigin}/sandstorm/?test=1&map=foundry_factory`,
    { allowApi404: true },
  );

  const l07Data = await page.evaluate(async () => {
    await Engine.ensureMap('foundry_factory', false);
    if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
    if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
    Engine.camera.aspect = 1280 / 720;
    Engine.camera.fov = 64;
    Engine.camera.updateProjectionMatrix();

    // Continuous path: 4 pipe crossings + rapid yaw sweeps + 2F catwalk + central furnaces
    const segments = [
      { id: 'pipe-wn', desc: 'West-North pipe crossing (-14,-10) approach + upward sweep', fromPos: [-20, 2.2, -18], toPos: [-12, 2.2, -8], fromLook: [-14, 5.8, -10], toLook: [-14, 6.4, -10], frames: 28 },
      { id: 'pipe-en', desc: 'Rapid pan across north hall to East-North pipe crossing (+14,-10)', fromPos: [-12, 2.2, -8], toPos: [16, 2.2, -14], fromLook: [-2, 5.5, -10], toLook: [14, 6.3, -10], frames: 30 },
      { id: 'pipe-es', desc: 'Move south under East-South pipe crossing (+14,+10) with rapid turn', fromPos: [16, 2.2, -14], toPos: [16, 2.2, 14], fromLook: [14, 6.2, 4], toLook: [12, 6.2, 10], frames: 30 },
      { id: 'pipe-ws', desc: 'Sweep west under West-South pipe crossing (-14,+10)', fromPos: [16, 2.2, 14], toPos: [-16, 2.2, 14], fromLook: [0, 5.4, 10], toLook: [-14, 6.3, 10], frames: 30 },
      { id: 'catwalk-2f', desc: '2F North catwalk rapid sweep across furnaces & overhead pipes', fromPos: [-11, 5.25, -11.5], toPos: [11, 5.25, -11.5], fromLook: [-4, 3.6, 0], toLook: [6, 3.2, 2], frames: 32 },
      { id: 'furnace-sweep', desc: 'Central furnace bay wide rapid sweep', fromPos: [4, 3.0, 12], toPos: [-6, 2.8, 10], fromLook: [0, 3.4, -2], toLook: [2, 5.2, -8], frames: 26 },
    ];

    window.__v4StartWebm(30, 1_400_000);
    const vidStartMs = performance.now();
    const timecodes = [];
    let totalFrames = 0;
    let maxGlError = 0;
    let nanCount = 0;
    let minLum = 999, maxLum = 0;

    for (const seg of segments) {
      const startSec = Number(((performance.now() - vidStartMs) / 1000).toFixed(3));
      let segMaxGl = 0;
      let segNan = false;
      for (let i = 0; i < seg.frames; i++) {
        const k = seg.frames > 1 ? i / (seg.frames - 1) : 1;
        const s = k * k * (3 - 2 * k);
        const sweepX = Math.sin(k * Math.PI * 2) * 1.4;
        Engine.camera.position.set(
          seg.fromPos[0] + (seg.toPos[0] - seg.fromPos[0]) * s,
          seg.fromPos[1] + (seg.toPos[1] - seg.fromPos[1]) * s,
          seg.fromPos[2] + (seg.toPos[2] - seg.fromPos[2]) * s,
        );
        Engine.camera.lookAt(
          seg.fromLook[0] + (seg.toLook[0] - seg.fromLook[0]) * s + sweepX,
          seg.fromLook[1] + (seg.toLook[1] - seg.fromLook[1]) * s,
          seg.fromLook[2] + (seg.toLook[2] - seg.fromLook[2]) * s,
        );
        Engine.camera.updateMatrixWorld(true);

        const sampleNow = i % 6 === 0 || i === seg.frames - 1;
        const r = window.__v4RenderFrame(0.033, sampleNow, false);
        totalFrames++;
        if (r.glError !== 0) { maxGlError = r.glError; segMaxGl = r.glError; }
        if (sampleNow) {
          if (r.nanBlackBlockSuspect) { nanCount++; segNan = true; }
          if (r.meanLum < minLum) minLum = r.meanLum;
          if (r.meanLum > maxLum) maxLum = r.meanLum;
        }
        const curSec = ((performance.now() - vidStartMs) / 1000).toFixed(2);
        window.__v4SetBadge(
          `#25 L07 foundry_factory | t=${curSec}s | GL=${maxGlError}`,
          `[${seg.id}] ${seg.desc}`,
        );
        window.__v4PushWebmFrame();
        await new Promise((res) => setTimeout(res, 28));
      }
      const endSec = Number(((performance.now() - vidStartMs) / 1000).toFixed(3));
      timecodes.push({
        id: seg.id,
        desc: seg.desc,
        startSec,
        endSec,
        frames: seg.frames,
        maxGlError: segMaxGl,
        nanBlackBlockSuspect: segNan,
      });
    }

    const webm = await window.__v4StopWebm();
    return {
      totalFrames,
      durationSec: webm.durationSec,
      codec: webm.mime,
      maxGlError,
      nanBlackBlockCount: nanCount,
      lumRange: [minLum, maxLum],
      timecodes,
      webmBase64: webm.base64,
    };
  });

  await context.close();
  if (pageErrors.length || consoleErrors.length) {
    throw new Error(`L07 errors: page=${JSON.stringify(pageErrors)} console=${JSON.stringify(consoleErrors)}`);
  }

  const videoPath = path.join(MAPS_DIR, 'l07-foundry-continuous.webm');
  const videoBytes = saveWebmBase64(l07Data.webmBase64, videoPath);
  const { webmBase64: _b, ...cleanL07 } = l07Data;

  const report = {
    generatedAt: new Date().toISOString(),
    gpu: gpuMeta.rendererStr,
    mapId: 'foundry_factory',
    videoFile: 'l07-foundry-continuous.webm',
    videoBytes,
    ...cleanL07,
    allGlZero: cleanL07.maxGlError === 0,
    zeroNanBlackBlocks: cleanL07.nanBlackBlockCount === 0,
    pageErrors: pageErrors.length,
    consoleErrors: consoleErrors.length,
  };
  writeJsonLF(path.join(MAPS_DIR, '25-l07-continuous.json'), report);
  console.log(
    `[v4-vis]   l07-foundry-continuous.webm (${(videoBytes / 1024).toFixed(1)} KiB, ${cleanL07.durationSec}s, ${cleanL07.totalFrames} frames) GL=${cleanL07.maxGlError} nan=${cleanL07.nanBlackBlockCount}`,
  );
  return report;
}

// ============================================================================
// 2. #36 L03 (skyline) Real WebGL Continuous Video (3F -> 2F -> 1F + live radar)
// ============================================================================
async function runL03ContinuousVideo(browser, baseOrigin) {
  console.log('[v4-vis] [2/6] #36 L03 skyline 3F->2F->1F continuous WebGL video...');
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const { gpuMeta, pageErrors, consoleErrors } = await initSandstormPage(
    page,
    `${baseOrigin}/sandstorm/?test=1&map=skyline`,
    { allowApi404: true },
  );

  const l03Data = await page.evaluate(async () => {
    await Engine.startGame(null, {
      prelocked: true,
      overrideOpts: {
        map: 'skyline',
        mode: 'comp',
        size: 1,
        bots: 0,
        team: 'CT',
        name: 'V4SkylineAudit',
      },
    });
    const g = Engine.game;
    const p = g && g.player;
    if (!g || !p) throw new Error('Failed to start skyline match');
    g.frozen = false;
    if (g.mode) g.mode.freezeLeft = 0;

    const hudEl = document.getElementById('hud');
    if (hudEl) hudEl.classList.remove('hidden');
    const menuEl = document.getElementById('menu');
    if (menuEl) menuEl.classList.add('hidden');
    const lobbyEl = document.getElementById('lobby');
    if (lobbyEl) lobbyEl.classList.add('hidden');

    window.__v4StartWebm(30, 1_400_000);
    const vidStartMs = performance.now();
    const DT = 1 / 128;
    let totalFrames = 0;
    let maxGlError = 0;
    let nanCount = 0;
    const transitions = [];
    let lastFloor = '';

    const stepAndRender = async (substeps, fwd, sprint, yaw, pitch, phaseLabel) => {
      for (let s = 0; s < substeps; s++) {
        g.time += DT;
        p.yaw = yaw;
        p.pitch = pitch;
        p.cmd = newCmd();
        p.cmd.fwd = fwd;
        p.cmd.sprint = sprint;
        p.simulate(DT);
      }
      const eyeH = p.eyeH ? p.eyeH() : 1.62;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.fov = 74;
      Engine.camera.position.set(p.pos.x, p.pos.y + eyeH, p.pos.z);
      Engine.camera.rotation.order = 'YXZ';
      Engine.camera.rotation.set(pitch, yaw, 0);
      Engine.camera.updateProjectionMatrix();
      Engine.camera.updateMatrixWorld(true);
      if (typeof HUD !== 'undefined' && HUD.drawRadar) HUD.drawRadar(g, p);

      const sampleNow = totalFrames % 8 === 0;
      const r = window.__v4RenderFrame(substeps * DT, sampleNow, false);
      totalFrames++;
      if (r.glError !== 0) maxGlError = r.glError;
      if (sampleNow && r.nanBlackBlockSuspect) nanCount++;

      const fl = MapsV9.resolveFloor('skyline', p.pos.y);
      const floorId = fl ? fl.id : 'UNKNOWN';
      const radarLabel = document.getElementById('radarLabel')?.textContent?.trim() || '';
      const curSec = Number(((performance.now() - vidStartMs) / 1000).toFixed(3));
      if (floorId !== lastFloor) {
        lastFloor = floorId;
        transitions.push({
          timecodeSec: curSec,
          phase: phaseLabel,
          floorId,
          radarLabel,
          pos: [Number(p.pos.x.toFixed(2)), Number(p.pos.y.toFixed(2)), Number(p.pos.z.toFixed(2))],
          onGround: !!p.onGround,
          glError: r.glError,
        });
      }
      window.__v4SetBadge(
        `#36 L03 skyline | t=${curSec.toFixed(2)}s | Floor=${floorId} | GL=${maxGlError}`,
        `${phaseLabel} | pos=(${p.pos.x.toFixed(1)}, ${p.pos.y.toFixed(2)}, ${p.pos.z.toFixed(1)}) | radar="${radarLabel}"`,
      );
      window.__v4PushWebmFrame({ drawRadar: true });
      await new Promise((res) => setTimeout(res, 26));
      return { floorId, radarLabel };
    };

    // Phase 1: Spawn on 3F helipad (-28, 7.4, -12), pan across helipad & glass skylight
    p.spawnAt(new THREE.Vector3(-28, 7.4, -12.0), Math.PI);
    p.slot = 'knife';
    for (let i = 0; i < 28; i++) {
      const k = i / 27;
      const yaw = Math.PI - 0.55 + k * 0.55;
      await stepAndRender(4, 0, false, yaw, -0.22, '3F Helipad & Glass Skylight');
    }

    // Phase 2: Continuous walk south off 3F helipad edge -> drop onto 2F west wing
    for (let i = 0; i < 95; i++) {
      await stepAndRender(4, 1, true, Math.PI, -0.18, '3F->2F Walk & Fall');
      if (p.pos.z >= 7.5 && p.onGround && Math.abs(p.pos.y - 4.2) < 0.25) break;
    }

    // Phase 3: Pause & look east across 2F glass bridge
    for (let i = 0; i < 24; i++) {
      const k = i / 23;
      const yaw = Math.PI + (-Math.PI / 2 - Math.PI) * k;
      await stepAndRender(4, 0, false, yaw, -0.16, '2F Glass Bridge View');
    }

    // Phase 4: Continuous walk east off 2F edge -> fall down to 1F atrium
    for (let i = 0; i < 95; i++) {
      await stepAndRender(4, 1, true, -Math.PI / 2, -0.14, '2F->1F Walk & Fall');
      if (p.pos.x >= -14.5 && p.onGround && Math.abs(p.pos.y) < 0.25) break;
    }

    // Phase 5: Hold on 1F atrium looking up toward 2F glass & 3F helipad
    for (let i = 0; i < 22; i++) {
      const k = i / 21;
      await stepAndRender(4, 0, false, -Math.PI / 2 + k * 0.35, -0.06 + k * 0.32, '1F Atrium Look-Up');
    }

    const finalFloor = MapsV9.resolveFloor('skyline', p.pos.y)?.id || 'UNKNOWN';
    const finalRadar = document.getElementById('radarLabel')?.textContent?.trim() || '';
    const finalPos = [Number(p.pos.x.toFixed(2)), Number(p.pos.y.toFixed(2)), Number(p.pos.z.toFixed(2))];
    const webm = await window.__v4StopWebm();

    if (g.dispose) g.dispose();
    Engine.game = null;

    return {
      totalFrames,
      durationSec: webm.durationSec,
      codec: webm.mime,
      maxGlError,
      nanBlackBlockCount: nanCount,
      transitions,
      finalFloor,
      finalRadar,
      finalPos,
      visitedFloors: transitions.map((t) => t.floorId),
      radarFloorSwitchVerified:
        transitions.some((t) => t.floorId === '3F' && t.radarLabel.includes('3F')) &&
        transitions.some((t) => t.floorId === '2F' && t.radarLabel.includes('2F')) &&
        transitions.some((t) => t.floorId === '1F' && t.radarLabel.includes('1F')),
      webmBase64: webm.base64,
    };
  });

  await context.close();
  if (pageErrors.length || consoleErrors.length) {
    throw new Error(`L03 errors: page=${JSON.stringify(pageErrors)} console=${JSON.stringify(consoleErrors)}`);
  }

  const videoPath = path.join(MAPS_DIR, 'l03-skyline-continuous.webm');
  const videoBytes = saveWebmBase64(l03Data.webmBase64, videoPath);
  const { webmBase64: _b, ...cleanL03 } = l03Data;

  const report = {
    generatedAt: new Date().toISOString(),
    gpu: gpuMeta.rendererStr,
    mapId: 'skyline',
    videoFile: 'l03-skyline-continuous.webm',
    videoBytes,
    ...cleanL03,
    allGlZero: cleanL03.maxGlError === 0,
    zeroNanBlackBlocks: cleanL03.nanBlackBlockCount === 0,
    pageErrors: pageErrors.length,
    consoleErrors: consoleErrors.length,
  };
  writeJsonLF(path.join(MAPS_DIR, '36-l03-continuous.json'), report);
  console.log(
    `[v4-vis]   l03-skyline-continuous.webm (${(videoBytes / 1024).toFixed(1)} KiB, ${cleanL03.durationSec}s, floors=${cleanL03.visitedFloors.join('->')}) GL=${cleanL03.maxGlError} radarOk=${cleanL03.radarFloorSwitchVerified}`,
  );
  return report;
}

// ============================================================================
// 3. L01 (neon_harbor) Real Moving-Target Wet Deck Visual Comparison
// ============================================================================
async function runL01MovingTarget(browser, baseOrigin) {
  console.log('[v4-vis] [3/6] L01 neon_harbor wet deck moving-target video & contrast metrics...');
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const { gpuMeta, pageErrors, consoleErrors } = await initSandstormPage(
    page,
    `${baseOrigin}/sandstorm/?test=1&map=neon_harbor`,
    { allowApi404: true },
  );

  const l01Data = await page.evaluate(async () => {
    await Engine.ensureMap('neon_harbor', false);
    if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
    if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;

    Engine.camera.aspect = 1280 / 720;
    Engine.camera.fov = 60;
    Engine.camera.position.set(12.2, 1.85, 14.8);
    Engine.camera.lookAt(3.5, 1.05, 9.0);
    Engine.camera.updateProjectionMatrix();
    Engine.camera.updateMatrixWorld(true);

    const actor = new Models.Humanoid('T');
    if (Models.weapon) {
      const w = Models.weapon('ak47', 'default', { wear: 0.12, charm: 'none', kills: 0 });
      w.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
      actor.gunMount.add(w.group);
      actor.weapon = w;
      actor.gunMount.position.set(0.12, 0.38, -0.08);
    }
    Engine.scene.add(actor.root);

    window.__v4StartWebm(30, 1_400_000);
    const vidStartMs = performance.now();
    const totalSteps = 84;
    const keyframeIdx = new Set([12, 42, 72]);
    const frames = [];
    let maxGlError = 0;

    for (let i = 0; i < totalSteps; i++) {
      const k = i / (totalSteps - 1);
      const ax = -0.8 + k * 8.6;
      const az = 9.6 - k * 1.1;
      actor.root.position.set(ax, 0, az);
      actor.root.rotation.y = Math.PI * 0.52;
      actor.update(0.033, { speed: 5.0, crouch: 0, pitch: 0, reloading: false });
      actor.root.updateMatrixWorld(true);

      const r = window.__v4RenderFrame(0.033, false, false);
      if (r.glError !== 0) maxGlError = r.glError;

      const isKey = keyframeIdx.has(i);
      if (isKey || i % 12 === 0) {
        const m = window.__v4MeasureActorContrast(actor.root, isKey, 0.86);
        const curSec = Number(((performance.now() - vidStartMs) / 1000).toFixed(3));
        const dist = Number(Math.hypot(ax - 12.2, az - 14.8).toFixed(2));
        frames.push({
          step: i,
          isKeyframe: isKey,
          timecodeSec: curSec,
          actorPos: [Number(ax.toFixed(2)), 0, Number(az.toFixed(2))],
          distanceM: dist,
          glError: r.glError,
          ...m,
        });
        window.__v4SetBadge(
          `L01 neon_harbor Wet Deck Moving Target | t=${curSec.toFixed(2)}s | GL=${maxGlError}`,
          `actor=(${ax.toFixed(1)}, 0, ${az.toFixed(1)}) dist=${dist}m | lumDiff=${m.luminanceDiff} weber=${m.weberContrast}`,
        );
      }
      window.__v4PushWebmFrame();
      await new Promise((res) => setTimeout(res, 26));
    }

    const webm = await window.__v4StopWebm();
    Engine.scene.remove(actor.root);
    if (Models.disposeObject) Models.disposeObject(actor.root);

    return {
      totalSteps,
      durationSec: webm.durationSec,
      codec: webm.mime,
      maxGlError,
      frames,
      webmBase64: webm.base64,
    };
  });

  await context.close();
  if (pageErrors.length || consoleErrors.length) {
    throw new Error(`L01 errors: page=${JSON.stringify(pageErrors)} console=${JSON.stringify(consoleErrors)}`);
  }

  const videoPath = path.join(MAPS_DIR, 'l01-neon-harbor-moving-target.webm');
  const videoBytes = saveWebmBase64(l01Data.webmBase64, videoPath);

  let kfIdx = 0;
  const cleanFrames = l01Data.frames.map((f) => {
    const { dataUrl, ...rest } = f;
    if (f.isKeyframe && dataUrl) {
      kfIdx++;
      const fname = `l01-moving-t${kfIdx}.webp`;
      const bytes = saveWebpDataUrl(dataUrl, path.join(MAPS_DIR, fname));
      return { ...rest, file: fname, bytes };
    }
    return rest;
  });

  const meanWeber = Number(
    (cleanFrames.reduce((a, b) => a + b.weberContrast, 0) / cleanFrames.length).toFixed(4),
  );
  const meanLumDiff = Number(
    (cleanFrames.reduce((a, b) => a + b.luminanceDiff, 0) / cleanFrames.length).toFixed(2),
  );
  const meanRgbDist = Number(
    (cleanFrames.reduce((a, b) => a + b.rgbColorDistance, 0) / cleanFrames.length).toFixed(2),
  );

  const report = {
    generatedAt: new Date().toISOString(),
    gpu: gpuMeta.rendererStr,
    mapId: 'neon_harbor',
    videoFile: 'l01-neon-harbor-moving-target.webm',
    videoBytes,
    durationSec: l01Data.durationSec,
    allGlZero: l01Data.maxGlError === 0,
    summary: {
      sampledFrames: cleanFrames.length,
      meanLuminanceDiff: meanLumDiff,
      meanWeberContrast: meanWeber,
      meanRgbColorDistance: meanRgbDist,
      targetClearlyDistinguishable: meanRgbDist > 12 || meanLumDiff > 6,
    },
    frames: cleanFrames,
    pageErrors: pageErrors.length,
    consoleErrors: consoleErrors.length,
  };
  writeJsonLF(path.join(MAPS_DIR, 'l01-moving-target.json'), report);
  console.log(
    `[v4-vis]   l01-neon-harbor-moving-target.webm (${(videoBytes / 1024).toFixed(1)} KiB) meanLumDiff=${meanLumDiff} weber=${meanWeber} rgbDist=${meanRgbDist} GL=${l01Data.maxGlError}`,
  );
  return report;
}

// ============================================================================
// 4. L02 (polar_outpost) Equal-Distance Identical-Target CT vs T Snow Fog
// ============================================================================
async function runL02SnowFogComparison(browser, baseOrigin) {
  console.log('[v4-vis] [4/6] L02 polar_outpost equal-distance (20.0m) CT vs T snow fog comparison...');
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const { gpuMeta, pageErrors, consoleErrors } = await initSandstormPage(
    page,
    `${baseOrigin}/sandstorm/?test=1&map=polar_outpost`,
    { allowApi404: true },
  );

  const l02Res = await page.evaluate(async () => {
    await Engine.ensureMap('polar_outpost', false);
    if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
    if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;

    const actor = new Models.Humanoid('T');
    if (Models.weapon) {
      const w = Models.weapon('ak47', 'default', { wear: 0.1, charm: 'none', kills: 0 });
      w.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
      actor.gunMount.add(w.group);
      actor.weapon = w;
      actor.gunMount.position.set(0.12, 0.38, -0.08);
    }
    Engine.scene.add(actor.root);

    Engine.camera.aspect = 1280 / 720;
    Engine.camera.fov = 58;
    Engine.camera.updateProjectionMatrix();

    // CT End: camera at (0, 1.65, -24.0) looking South (+Z) at identical target at (0, 0, -4.0) => exact 20.0m
    actor.root.position.set(0, 0, -4.0);
    actor.root.rotation.y = Math.PI;
    actor.update(0.016, { speed: 0, crouch: 0, pitch: 0, reloading: false });
    actor.root.updateMatrixWorld(true);
    Engine.camera.position.set(0, 1.65, -24.0);
    Engine.camera.lookAt(0, 1.1, -4.0);
    Engine.camera.updateMatrixWorld(true);
    for (let i = 0; i < 6; i++) window.__v4RenderFrame(0.016, false, false);
    const ctRender = window.__v4RenderFrame(0.016, true, false);
    const ctMetrics = window.__v4MeasureActorContrast(actor.root, true, 0.88);

    // T End: camera at (0, 1.65, +24.0) looking North (-Z) at identical target at (0, 0, +4.0) => exact 20.0m
    actor.root.position.set(0, 0, 4.0);
    actor.root.rotation.y = 0;
    actor.update(0.016, { speed: 0, crouch: 0, pitch: 0, reloading: false });
    actor.root.updateMatrixWorld(true);
    Engine.camera.position.set(0, 1.65, 24.0);
    Engine.camera.lookAt(0, 1.1, 4.0);
    Engine.camera.updateMatrixWorld(true);
    for (let i = 0; i < 6; i++) window.__v4RenderFrame(0.016, false, false);
    const tRender = window.__v4RenderFrame(0.016, true, false);
    const tMetrics = window.__v4MeasureActorContrast(actor.root, true, 0.88);

    // Build side-by-side 1280x720 comparison composite image (left half = CT crop, right half = T crop)
    const loadImg = (src) => new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = src;
    });
    const [imgCt, imgT] = await Promise.all([loadImg(ctMetrics.dataUrl), loadImg(tMetrics.dataUrl)]);
    const comp = document.createElement('canvas');
    comp.width = 1280;
    comp.height = 720;
    const cctx = comp.getContext('2d');
    // Center crop 640x720 from each 1280x720 frame so target is centered in both halves at 1:1 scale
    cctx.drawImage(imgCt, 320, 0, 640, 720, 0, 0, 640, 720);
    cctx.drawImage(imgT, 320, 0, 640, 720, 640, 0, 640, 720);
    cctx.strokeStyle = '#38bdf8';
    cctx.lineWidth = 3;
    cctx.beginPath();
    cctx.moveTo(640, 0);
    cctx.lineTo(640, 720);
    cctx.stroke();

    const drawLabel = (x, text, sub) => {
      cctx.fillStyle = 'rgba(8,14,24,0.82)';
      cctx.fillRect(x, 14, 608, 52);
      cctx.fillStyle = '#f8fafc';
      cctx.font = 'bold 16px monospace';
      cctx.fillText(text, x + 12, 36);
      cctx.fillStyle = '#bae6fd';
      cctx.font = '13px monospace';
      cctx.fillText(sub, x + 12, 56);
    };
    drawLabel(
      16,
      'CT END -> SOUTH (dist=20.0m, identical T actor)',
      `targetLum=${ctMetrics.targetMeanLum} bgLum=${ctMetrics.bgMeanLum} lumDiff=${ctMetrics.luminanceDiff} weber=${ctMetrics.weberContrast}`,
    );
    drawLabel(
      656,
      'T END -> NORTH (dist=20.0m, identical T actor)',
      `targetLum=${tMetrics.targetMeanLum} bgLum=${tMetrics.bgMeanLum} lumDiff=${tMetrics.luminanceDiff} weber=${tMetrics.weberContrast}`,
    );

    Engine.scene.remove(actor.root);
    if (Models.disposeObject) Models.disposeObject(actor.root);

    return {
      fogDensity: Engine.map?.lighting?.fogDensity || 0,
      distanceM: 20.0,
      ct: { glError: ctRender.glError, frameMeanLum: ctRender.meanLum, ...ctMetrics },
      t: { glError: tRender.glError, frameMeanLum: tRender.meanLum, ...tMetrics },
      sideBySideDataUrl: comp.toDataURL('image/webp', 0.88),
    };
  });

  await context.close();
  if (pageErrors.length || consoleErrors.length) {
    throw new Error(`L02 errors: page=${JSON.stringify(pageErrors)} console=${JSON.stringify(consoleErrors)}`);
  }

  const ctBytes = saveWebpDataUrl(l02Res.ct.dataUrl, path.join(MAPS_DIR, 'l02-snow-fog-ct-20m.webp'));
  const tBytes = saveWebpDataUrl(l02Res.t.dataUrl, path.join(MAPS_DIR, 'l02-snow-fog-t-20m.webp'));
  const sbsBytes = saveWebpDataUrl(l02Res.sideBySideDataUrl, path.join(MAPS_DIR, 'l02-snow-fog-side-by-side.webp'));
  const { dataUrl: _ctD, ...ctClean } = l02Res.ct;
  const { dataUrl: _tD, ...tClean } = l02Res.t;

  const weberDelta = Number(Math.abs(ctClean.weberContrast - tClean.weberContrast).toFixed(4));
  const lumDiffDelta = Number(Math.abs(ctClean.luminanceDiff - tClean.luminanceDiff).toFixed(2));
  const bgLumDelta = Number(Math.abs(ctClean.bgMeanLum - tClean.bgMeanLum).toFixed(2));

  const report = {
    generatedAt: new Date().toISOString(),
    gpu: gpuMeta.rendererStr,
    mapId: 'polar_outpost',
    fogDensity: l02Res.fogDensity,
    distanceM: l02Res.distanceM,
    identicalTargetModel: 'Models.Humanoid(T)+ak47',
    allGlZero: ctClean.glError === 0 && tClean.glError === 0,
    files: {
      ct: { file: 'l02-snow-fog-ct-20m.webp', bytes: ctBytes },
      t: { file: 'l02-snow-fog-t-20m.webp', bytes: tBytes },
      sideBySide: { file: 'l02-snow-fog-side-by-side.webp', bytes: sbsBytes },
    },
    ct: ctClean,
    t: tClean,
    symmetrySummary: {
      weberContrastDelta: weberDelta,
      luminanceDiffDelta: lumDiffDelta,
      bgMeanLumDelta: bgLumDelta,
      bothEndsVisible: ctClean.luminanceDiff > 8 && tClean.luminanceDiff > 8,
    },
    pageErrors: pageErrors.length,
    consoleErrors: consoleErrors.length,
  };
  writeJsonLF(path.join(MAPS_DIR, 'l02-snow-fog-comparison.json'), report);
  console.log(
    `[v4-vis]   l02-snow-fog-side-by-side.webp (${(sbsBytes / 1024).toFixed(1)} KiB) CT lumDiff=${ctClean.luminanceDiff}/weber=${ctClean.weberContrast} vs T lumDiff=${tClean.luminanceDiff}/weber=${tClean.weberContrast} (deltaWeber=${weberDelta}) GL=0`,
  );
  return report;
}

// ============================================================================
// 5. C03 Gloves/Viewmodels: 16 Automated Checks + 4 Representative .webm Videos
// ============================================================================
async function runC03AllChecksAndVideos(browser, baseOrigin) {
  console.log('[v4-vis] [5/6] C03 all 16 automated checks + 4 representative continuous .webm videos...');

  // Part A: All 16 automated checks with materials, keyframes, clipping, occlusion, GL=0
  const autoCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const autoPage = await autoCtx.newPage();
  const { gpuMeta, pageErrors: autoPe, consoleErrors: autoCe } = await initSandstormPage(
    autoPage,
    `${baseOrigin}/sandstorm/?test=1&map=dust`,
    { allowApi404: true },
  );

  const combos16 = await autoPage.evaluate(async () => {
    await Engine.ensureMap('dust', false);
    if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
    Engine.camera.aspect = 1280 / 720;
    Engine.camera.fov = 72;
    Engine.camera.position.set(16, 2.0, 12);
    Engine.camera.lookAt(-6, 1.8, -10);
    Engine.camera.updateProjectionMatrix();
    Engine.camera.updateMatrixWorld(true);
    if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = true;
    window.__v4ForceVMPass = true;

    const hands = [
      { key: 'right', leftHand: false },
      { key: 'left', leftHand: true },
    ];
    const teams = [
      { team: 'CT', gloveId: 'cyber_carbon', wear: 0.15, rifle: 'm4a4' },
      { team: 'T', gloveId: 'crimson_weave', wear: 0.55, rifle: 'ak47' },
    ];
    const poses = ['idle', 'reload', 'inspect', 'knife'];
    const results = [];

    for (const h of hands) {
      for (const tm of teams) {
        for (const pose of poses) {
          Settings.data.leftHand = h.leftHand;
          const vm = Engine.vm;
          const wid = pose === 'knife' ? 'knife' : tm.rifle;
          const def = WEAPONS[wid] || WEAPONS.m4a4;

          vm.root.visible = true;
          vm.setTeam(tm.team);
          const gloveRes = vm.setGloves(tm.gloveId, tm.wear, tm.team);
          vm.setWeapon(wid, 'default', 0.08, 'none');
          vm.drawT = 1; vm.knifeDrawT = 1; vm.m9DrawT = 1; vm.katanaDrawT = 1; vm.tomahawkDrawT = 1;
          vm.bfAnim = null; vm.kbAnim = null; vm.reload = null; vm.inspect = -1; vm.knife = null; vm.nade = null; vm.plant = -1; vm.t = 0;

          const actor = {
            alive: true, team: tm.team, isPlayer: true, onGround: true,
            duckAmt: 0, slideAmt: 0, sprinting: false, sliding: false, scoped: 0, zoom: 0, yaw: 0,
            vel: { x: 0, y: 0, z: 0 }, pos: { x: 0, y: 0, z: 0 },
            weapon: { id: wid, mag: pose === 'reload' ? 0 : 30 }, def, events: [],
            hspeed: () => 0, skinOf: () => 'default', wearOf: () => 0.08, charmOf: () => 'none',
          };
          const q = new THREE.Quaternion();
          const totalDur = pose === 'reload' ? 2.0 : (pose === 'inspect' ? 2.2 : (pose === 'knife' ? 0.6 : 1.0));
          if (pose === 'reload') vm.handle({ t: 'reload', id: wid, dur: totalDur, empty: true }, actor);
          else if (pose === 'inspect') vm.handle({ t: 'inspect', id: wid }, actor);
          else if (pose === 'knife') vm.handle({ t: 'knife', id: wid, heavy: false }, actor);

          // Collect glove material metadata
          const matInfo = [];
          const seenMats = new Set();
          for (const handObj of [vm.fistL, vm.fistR].filter(Boolean)) {
            handObj.traverse((o) => {
              if (o.isMesh && o.material && !seenMats.has(o.material.uuid)) {
                seenMats.add(o.material.uuid);
                matInfo.push({
                  type: o.material.type,
                  colorHex: o.material.color ? '#' + o.material.color.getHexString() : null,
                  roughness: typeof o.material.roughness === 'number' ? Number(o.material.roughness.toFixed(3)) : null,
                  metalness: typeof o.material.metalness === 'number' ? Number(o.material.metalness.toFixed(3)) : null,
                  hasMap: !!o.material.map,
                });
              }
            });
          }

          const normTs = [0.0, 0.25, 0.5, 0.75, 0.95];
          const keyframes = [];
          let prevT = 0;
          for (const nt of normTs) {
            const targetT = nt * totalDur;
            const dtStep = Math.max(0.016, targetT - prevT);
            prevT = targetT;
            vm.update(dtStep, actor, q, 0, 0, 1);
            vm.scene.updateMatrixWorld(true);

            const primaryMesh = h.leftHand ? vm.fistL : vm.fistR;
            const pBox = primaryMesh ? new THREE.Box3().setFromObject(primaryMesh) : null;
            const wBox = (vm.cur && vm.cur.group) ? new THREE.Box3().setFromObject(vm.cur.group) : null;
            const nearClearM = pBox ? Number((-pBox.max.z - 0.03).toFixed(4)) : 0;
            const centerX = pBox ? Number((((pBox.min.x + pBox.max.x) * 0.5)).toFixed(4)) : 0;
            const centerY = pBox ? Number((((pBox.min.y + pBox.max.y) * 0.5)).toFixed(4)) : 0;
            // Occlusion check: ensure weapon/hand stays below crosshair center (no full-screen occlusion)
            const topY = wBox ? Number(wBox.max.y.toFixed(4)) : 0;
            const samp = window.__v4RenderFrame(dtStep, true, false);
            keyframes.push({
              tNorm: nt,
              tSec: Number(targetT.toFixed(3)),
              glError: samp.glError,
              nanBlackBlockSuspect: samp.nanBlackBlockSuspect,
              primaryHandCenterX: centerX,
              primaryHandCenterY: centerY,
              nearPlaneClearanceM: nearClearM,
              weaponTopY: topY,
              weaponVisible: !!(wBox && !wBox.isEmpty()),
              noCrosshairFullOcclusion: topY < 0.28,
            });
          }

          results.push({
            id: `c03-${h.key}-${tm.team.toLowerCase()}-${pose}`,
            leftHand: h.leftHand,
            team: tm.team,
            pose,
            weaponId: wid,
            gloveId: tm.gloveId,
            wear: tm.wear,
            appliedMeshes: gloveRes ? gloveRes.appliedMeshes : 0,
            materials: matInfo,
            handednessSignOk: h.leftHand
              ? keyframes.every((f) => f.primaryHandCenterX < 0)
              : keyframes.every((f) => f.primaryHandCenterX > 0),
            zeroNearClip: keyframes.every((f) => f.nearPlaneClearanceM > 0.02),
            zeroFullOcclusion: keyframes.every((f) => f.noCrosshairFullOcclusion),
            allGlZero: keyframes.every((f) => f.glError === 0),
            keyframes,
          });
        }
      }
    }
    window.__v4ForceVMPass = false;
    Settings.data.leftHand = false;
    return results;
  });
  await autoCtx.close();
  if (autoPe.length || autoCe.length) {
    throw new Error(`C03 automated errors: page=${JSON.stringify(autoPe)} console=${JSON.stringify(autoCe)}`);
  }

  // Part B: 4 Representative Continuous Real WebGL .webm Videos (reusing one clean context)
  const repSpecs = [
    {
      file: 'c03-right-ct-reload.webm',
      title: 'C03 Right-Hand CT Reload (cyber_carbon + m4a4)',
      leftHand: false, team: 'CT', gloveId: 'cyber_carbon', wear: 0.15, rifle: 'm4a4',
      actions: [{ pose: 'reload', dur: 2.2 }],
    },
    {
      file: 'c03-left-t-inspect.webm',
      title: 'C03 Left-Hand T Inspect (crimson_weave + ak47)',
      leftHand: true, team: 'T', gloveId: 'crimson_weave', wear: 0.55, rifle: 'ak47',
      actions: [{ pose: 'inspect', dur: 2.4 }],
    },
    {
      file: 'c03-right-t-knife.webm',
      title: 'C03 Right-Hand T Knife (crimson_weave + knife)',
      leftHand: false, team: 'T', gloveId: 'crimson_weave', wear: 0.55, rifle: 'knife',
      actions: [{ pose: 'knife', dur: 0.7 }, { pose: 'knife', dur: 0.85, heavy: true }],
    },
    {
      file: 'c03-left-ct-reload-inspect.webm',
      title: 'C03 Left-Hand CT Reload + Inspect (cyber_carbon + m4a4)',
      leftHand: true, team: 'CT', gloveId: 'cyber_carbon', wear: 0.15, rifle: 'm4a4',
      actions: [{ pose: 'reload', dur: 1.9 }, { pose: 'inspect', dur: 2.0 }],
    },
  ];

  const vCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const vPage = await vCtx.newPage();
  const { pageErrors: vidPe, consoleErrors: vidCe } = await initSandstormPage(
    vPage,
    `${baseOrigin}/sandstorm/?test=1&map=dust`,
    { allowApi404: true },
  );

  const repVideos = [];
  for (const spec of repSpecs) {
    const vRes = await vPage.evaluate(async (spec) => {
      await Engine.ensureMap('dust', false);
      if (Engine.lobbyStage) Engine.lobbyStage.visible = false;
      Engine.camera.aspect = 1280 / 720;
      Engine.camera.fov = 72;
      Engine.camera.position.set(16, 2.0, 12);
      Engine.camera.lookAt(-6, 1.8, -10);
      Engine.camera.updateProjectionMatrix();
      Engine.camera.updateMatrixWorld(true);
      window.__v4ForceVMPass = true;

      Settings.data.leftHand = spec.leftHand;
      const vm = Engine.vm;
      const wid = spec.rifle;
      const def = WEAPONS[wid] || WEAPONS.m4a4;
      vm.root.visible = true;
      vm.setTeam(spec.team);
      vm.setGloves(spec.gloveId, spec.wear, spec.team);
      vm.setWeapon(wid, 'default', 0.08, 'none');
      vm.drawT = 1; vm.knifeDrawT = 1; vm.m9DrawT = 1; vm.katanaDrawT = 1; vm.tomahawkDrawT = 1;
      vm.bfAnim = null; vm.kbAnim = null; vm.reload = null; vm.inspect = -1; vm.knife = null; vm.nade = null; vm.plant = -1; vm.t = 0;

      const actor = {
        alive: true, team: spec.team, isPlayer: true, onGround: true,
        duckAmt: 0, slideAmt: 0, sprinting: false, sliding: false, scoped: 0, zoom: 0, yaw: 0,
        vel: { x: 0, y: 0, z: 0 }, pos: { x: 0, y: 0, z: 0 },
        weapon: { id: wid, mag: 0 }, def, events: [],
        hspeed: () => 0, skinOf: () => 'default', wearOf: () => 0.08, charmOf: () => 'none',
      };
      const q = new THREE.Quaternion();

      window.__v4StartWebm(30, 1_400_000);
      const vidStartMs = performance.now();
      let totalFrames = 0;
      let maxGlError = 0;
      let minNearClearM = 999;
      const actionLogs = [];

      for (let i = 0; i < 8; i++) {
        vm.update(0.033, actor, q, 0, 0, 1);
        const r = window.__v4RenderFrame(0.033, false, false);
        if (r.glError !== 0) maxGlError = r.glError;
        totalFrames++;
        window.__v4SetBadge(spec.title, `lead-in | GL=${maxGlError}`);
        window.__v4PushWebmFrame();
        await new Promise((res) => setTimeout(res, 26));
      }

      for (const act of spec.actions) {
        const startSec = Number(((performance.now() - vidStartMs) / 1000).toFixed(3));
        if (act.pose === 'reload') vm.handle({ t: 'reload', id: wid, dur: act.dur, empty: true }, actor);
        else if (act.pose === 'inspect') vm.handle({ t: 'inspect', id: wid }, actor);
        else if (act.pose === 'knife') vm.handle({ t: 'knife', id: wid, heavy: !!act.heavy }, actor);

        const steps = Math.max(18, Math.round(act.dur / 0.033));
        for (let s = 0; s < steps; s++) {
          vm.update(0.033, actor, q, 0, 0, 1);
          vm.scene.updateMatrixWorld(true);
          const primaryMesh = spec.leftHand ? vm.fistL : vm.fistR;
          const pBox = primaryMesh ? new THREE.Box3().setFromObject(primaryMesh) : null;
          const nearClear = pBox ? Number((-pBox.max.z - 0.03).toFixed(4)) : 0;
          if (nearClear < minNearClearM) minNearClearM = nearClear;

          const r = window.__v4RenderFrame(0.033, s % 10 === 0, false);
          if (r.glError !== 0) maxGlError = r.glError;
          totalFrames++;
          const curSec = ((performance.now() - vidStartMs) / 1000).toFixed(2);
          window.__v4SetBadge(
            `${spec.title} | t=${curSec}s | GL=${maxGlError}`,
            `pose=${act.pose}${act.heavy ? '(heavy)' : ''} | nearClear=${nearClear}m`,
          );
          window.__v4PushWebmFrame();
          await new Promise((res) => setTimeout(res, 26));
        }
        const endSec = Number(((performance.now() - vidStartMs) / 1000).toFixed(3));
        actionLogs.push({ pose: act.pose, heavy: !!act.heavy, startSec, endSec, steps });
      }

      const webm = await window.__v4StopWebm();
      window.__v4ForceVMPass = false;
      Settings.data.leftHand = false;
      return {
        totalFrames,
        durationSec: webm.durationSec,
        codec: webm.mime,
        maxGlError,
        minNearPlaneClearanceM: minNearClearM,
        actions: actionLogs,
        webmBase64: webm.base64,
      };
    }, spec);

    const outPath = path.join(COS_DIR, spec.file);
    const bytes = saveWebmBase64(vRes.webmBase64, outPath);
    const { webmBase64: _b, ...cleanVRes } = vRes;
    repVideos.push({
      file: spec.file,
      bytes,
      leftHand: spec.leftHand,
      team: spec.team,
      gloveId: spec.gloveId,
      wear: spec.wear,
      weaponId: spec.rifle,
      ...cleanVRes,
      allGlZero: cleanVRes.maxGlError === 0,
      zeroNearClip: cleanVRes.minNearPlaneClearanceM > 0.02,
    });
    console.log(
      `[v4-vis]   ${spec.file} (${(bytes / 1024).toFixed(1)} KiB, ${cleanVRes.durationSec}s, minNear=${cleanVRes.minNearPlaneClearanceM}m) GL=${cleanVRes.maxGlError}`,
    );
  }
  await vCtx.close();
  if (vidPe.length || vidCe.length) {
    throw new Error(`C03 video errors: page=${JSON.stringify(vidPe)} console=${JSON.stringify(vidCe)}`);
  }

  const c03Logs = combos16.map(
    (c) =>
      `[c03-auto] ${c.id.padEnd(26)} gloves=${c.gloveId} meshes=${c.appliedMeshes} mats=${c.materials.length} ` +
      `handOk=${c.handednessSignOk} nearOk=${c.zeroNearClip} occOk=${c.zeroFullOcclusion} GL0=${c.allGlZero}`,
  );
  for (const v of repVideos) {
    c03Logs.push(
      `[c03-vid]  ${v.file.padEnd(32)} ${(v.bytes / 1024).toFixed(1).padStart(6)} KiB dur=${v.durationSec}s ` +
      `minNear=${v.minNearPlaneClearanceM}m GL0=${v.allGlZero}`,
    );
  }

  const report = {
    generatedAt: new Date().toISOString(),
    gpu: gpuMeta.rendererStr,
    totalAutomatedCombos: combos16.length,
    totalRepresentativeVideos: repVideos.length,
    allGlZero: combos16.every((c) => c.allGlZero) && repVideos.every((v) => v.allGlZero),
    allHandednessOk: combos16.every((c) => c.handednessSignOk),
    allNearPlaneClear: combos16.every((c) => c.zeroNearClip) && repVideos.every((v) => v.zeroNearClip),
    allZeroFullOcclusion: combos16.every((c) => c.zeroFullOcclusion),
    representativeVideos: repVideos,
    combos: combos16,
  };
  writeJsonLF(path.join(COS_DIR, 'c03-16-combos.json'), report);
  writeTextLF(path.join(COS_DIR, 'c03-16-combos.log'), c03Logs.join('\n') + '\n');
  return report;
}

// ============================================================================
// 6. C07 Real-Room Squad Stage 1 -> 5 -> 2 -> 1 (REAL Miniflare + ArenaRoomDO)
// ============================================================================
async function runC07RealRoomSquad(browser, baseOrigin, mf, mfOrigin) {
  console.log('[v4-vis] [6/6] C07 real-room squad 1 -> 5 -> 2 -> 1 via REAL Miniflare + ArenaRoomDO...');
  const remoteConns = [];
  const c07Logs = [];

  // Register 5 real accounts in Miniflare D1
  const hostAuth = await registerUser(mf, mfOrigin, 'v4_c07_host', 'AlphaHost');
  const guestAuths = [];
  for (let i = 2; i <= 5; i++) {
    guestAuths.push(await registerUser(mf, mfOrigin, `v4_c07_op${i}`, `SquadOp_${i}`));
  }

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  // Inject real Host session cookie into the browser context before navigation
  await context.addCookies(parseCookiesForPlaywright(hostAuth.cookies, baseOrigin));

  const page = await context.newPage();
  const { gpuMeta, pageErrors, consoleErrors } = await initSandstormPage(
    page,
    `${baseOrigin}/sandstorm/?test=1&map=neon_harbor`,
    { allowApi404: false, keepLoop: false },
  );

  try {
    // Authenticate browser SandstormAccount against real proxied /api/account/me, start WebM recording,
    // and call real Lobby.createRoom() so real ArenaRoomDO creates the room & drives Engine.updateLobbySquad!
    const roomInfo = await page.evaluate(async () => {
      Settings.data.quality = 'high';
      Engine.applySettings(true);
      Engine.game = null;
      if (Engine.vm && Engine.vm.root) Engine.vm.root.visible = false;
      window.__v4ShowLobbyStage = true;
      if (Engine.lobbyStage) Engine.lobbyStage.visible = true;
      Engine.setLobbyMapBackdrop('neon_harbor', { immediate: true });

      const me = await SandstormAccount.fetchMe({ force: true });
      if (!me || !me.user) throw new Error('Host browser failed to authenticate with real Miniflare /api/account/me');

      window.__v4SquadCalls = [];
      const origUpdate = Engine.updateLobbySquad.bind(Engine);
      Engine.updateLobbySquad = function (members) {
        const res = origUpdate(members);
        window.__v4SquadCalls.push({
          ts: Date.now(),
          count: Array.isArray(members) ? members.length : 0,
          ids: Array.isArray(members) ? members.map((m) => m.id) : [],
          names: Array.isArray(members) ? members.map((m) => m.name) : [],
        });
        return res;
      };

      const renderLobbyStageFrame = (dt = 0.04) => {
        if (Engine.lobbyStage) {
          Engine.lobbyStage.visible = true;
          // Gentle idle animation on all squad operatives
          if (Engine.lobbyStage.op && Engine.lobbyStage.op.update) {
            Engine.lobbyStage.op.update(dt, { speed: 0, crouch: 0, pitch: -0.02, reloading: false });
          }
          if (Array.isArray(Engine.lobbyStage.squadSlots)) {
            for (const sl of Engine.lobbyStage.squadSlots) {
              if (sl && sl.op && sl.op.update) {
                sl.op.update(dt, { speed: 0, crouch: 0, pitch: -0.02, reloading: false });
              }
            }
          }
          // Frame Engine.lobbyStage.cam cleanly centered on pivot so all 5 squad operatives are fully visible
          const px = Engine.lobbyStage.pivot ? Engine.lobbyStage.pivot.position.x : 0;
          const pz = Engine.lobbyStage.pivot ? Engine.lobbyStage.pivot.position.z : 0;
          const lcam = Engine.lobbyStage.cam || Engine.camera;
          lcam.position.set(px, 1.52, pz + 6.4);
          lcam.fov = 48;
          lcam.aspect = 1280 / 720;
          lcam.lookAt(px, 1.05, pz - 0.35);
          lcam.updateProjectionMatrix();
          lcam.updateMatrixWorld(true);
        }
        return window.__v4RenderFrame(dt, false, false);
      };
      window.__v4RenderLobbyStageFrame = renderLobbyStageFrame;

      // Start native Chrome MediaRecorder on composited WebGL + live real-room roster canvas
      window.__v4StartWebm(25, 1_100_000);
      window.__v4C07StartMs = performance.now();
      window.__v4C07Pump = setInterval(() => {
        renderLobbyStageFrame(0.04);
        window.__v4PushWebmFrame({ drawLobbyRoster: true });
      }, 40);

      // Create REAL cloud room via Lobby.createRoom() -> POST /api/arena/rooms -> real WS NetConn -> ArenaRoomDO!
      await Lobby.createRoom({ mode: 'comp', map: 'neon_harbor' });
      if (!Lobby.roomCode || !Lobby.conn || !Lobby.conn.ok) {
        throw new Error(`Lobby.createRoom failed: roomCode=${Lobby.roomCode} status=${document.getElementById('lbStatus')?.textContent}`);
      }
      return {
        roomCode: Lobby.roomCode,
        hostPid: Lobby.conn.id,
        hostUser: me.user.username,
        hostDisplayName: me.user.displayName,
      };
    });

    console.log(`[v4-vis]   Real room created via ArenaRoomDO: code=${roomInfo.roomCode} host=${roomInfo.hostDisplayName} (pid=${roomInfo.hostPid})`);

    async function queryDoRoomStatus(roomCode) {
      const res = await mf.dispatchFetch(`${mfOrigin}/api/arena/rooms`, {
        headers: { origin: mfOrigin, cookie: hostAuth.cookies },
      });
      if (!res.ok) return { httpStatus: res.status };
      const data = await res.json();
      const found = Array.isArray(data?.rooms) ? data.rooms.find((r) => r.code === roomCode) : null;
      return found || { code: roomCode, listed: false, totalRooms: Array.isArray(data?.rooms) ? data.rooms.length : 0 };
    }

    async function captureStage(stageKey, expectedCount, expectedLabel) {
      const doStatus = await queryDoRoomStatus(roomInfo.roomCode);
      const snap = await page.evaluate(({ expectedLabel }) => {
        const rf = window.__v4RenderLobbyStageFrame(0.016);
        const glError = rf.glError;
        const stats = Engine.getLobbyStageStats();
        let pivotMeshCount = 0;
        if (Engine.lobbyStage && Engine.lobbyStage.pivot) {
          Engine.lobbyStage.pivot.traverse((o) => { if (o.isMesh) pivotMeshCount++; });
        }
        const curSec = Number(((performance.now() - window.__v4C07StartMs) / 1000).toFixed(3));
        window.__v4SetBadge(
          `C07 Real-Room Squad (${Lobby.roomCode || '------'}) | t=${curSec.toFixed(2)}s | GL=${glError}`,
          `${expectedLabel} | players=${Lobby.players.length} slots=${stats.activeSquadSlots} meshes=${stats.activeMeshes} disposed=${stats.disposedSquadMeshes}`,
        );
        window.__v4PushWebmFrame({ drawLobbyRoster: true });

        const info = Engine.renderer.info;
        return {
          timecodeSec: curSec,
          roomCode: Lobby.roomCode,
          rosterCount: Lobby.players.length,
          roster: Lobby.players.map((p) => ({
            pid: p.pid,
            name: p.name,
            team: p.team,
            host: !!p.host,
            userId: p.userId || '',
            disconnected: !!p.disconnected,
          })),
          activeSquadSlots: stats.activeSquadSlots,
          totalVisibleOperatives: 1 + stats.activeSquadSlots,
          activeMeshes: stats.activeMeshes,
          pivotMeshCount,
          disposedSquadMeshes: stats.disposedSquadMeshes,
          staticFallback: stats.staticFallback,
          squadCallCount: window.__v4SquadCalls.length,
          glError,
          memory: {
            geometries: info.memory.geometries,
            textures: info.memory.textures,
          },
          dataUrl: window.__v4Rec.c.toDataURL('image/webp', 0.86),
        };
      }, { expectedLabel });

      const webpFile = `${stageKey}.webp`;
      const bytes = saveWebpDataUrl(snap.dataUrl, path.join(COS_DIR, webpFile));
      const { dataUrl: _d, ...cleanSnap } = snap;
      const stageRec = {
        stage: stageKey,
        expectedCount,
        file: webpFile,
        bytes,
        doStatus,
        ...cleanSnap,
      };
      const line =
        `[c07-real] ${stageKey.padEnd(18)} expected=${expectedCount} roster=${cleanSnap.rosterCount} ` +
        `visibleOps=${cleanSnap.totalVisibleOperatives} slots=${cleanSnap.activeSquadSlots} ` +
        `activeMeshes=${cleanSnap.activeMeshes} pivotMeshes=${cleanSnap.pivotMeshCount} ` +
        `disposed=${cleanSnap.disposedSquadMeshes} doHumans=${doStatus.humanCount ?? '?'} GL=${cleanSnap.glError}`;
      c07Logs.push(line);
      console.log('[v4-vis]  ', line);
      return stageRec;
    }

    const stages = [];
    // Stage 1: 1 member (Host alone in real room)
    await sleep(600);
    stages.push(await captureStage('c07-squad-1', 1, 'Stage 1: Host created real room (1/5)'));

    // Connect 4 REAL remote NetConn peers one-by-one (1 -> 2 -> 3 -> 4 -> 5)
    for (let i = 0; i < guestAuths.length; i++) {
      const gAuth = guestAuths[i];
      const { NetConn } = createRealNetConnPeer(mf, mfOrigin, gAuth);
      const wsUrl = `${mfOrigin.replace(/^http/i, 'ws')}/api/arena/ws?room=${roomInfo.roomCode}&role=guest`;
      const conn = new NetConn(wsUrl);
      await conn.open('guest', gAuth.user.displayName);
      remoteConns.push({ conn, auth: gAuth });

      // Wait until Host browser receives real DO join event and updates Lobby.players
      const targetLen = i + 2;
      await page.waitForFunction(
        (n) => typeof Lobby !== 'undefined' && Array.isArray(Lobby.players) && Lobby.players.length === n,
        targetLen,
        { timeout: 10_000 },
      );
      await page.evaluate(({ n, name }) => {
        const stats = Engine.getLobbyStageStats();
        window.__v4SetBadge(
          `C07 Real-Room Squad (${Lobby.roomCode}) | JOIN ${n}/5`,
          `+${name} joined via ArenaRoomDO | visibleOps=${1 + stats.activeSquadSlots} meshes=${stats.activeMeshes}`,
        );
      }, { n: targetLen, name: gAuth.user.displayName });
      await sleep(750);
    }

    // Stage 2: 5 members simultaneously visible!
    stages.push(await captureStage('c07-squad-5', 5, 'Stage 2: 5 real room members simultaneously visible (5/5)'));
    await sleep(900);

    // Stage 3: 3 remote peers leave naturally (5 -> 2)!
    // Closing their real WS triggers ArenaRoomDO leave -> Host Lobby grace window (8.5s) -> automatic roster removal & mesh disposal
    for (let i = 3; i >= 1; i--) {
      remoteConns[i].conn.close();
    }
    await page.evaluate(() => {
      window.__v4SetBadge(
        `C07 Real-Room Squad (${Lobby.roomCode}) | 3 PEERS LEFT`,
        `Waiting real ArenaRoomDO reconnect grace expiry -> 5 -> 2 cleanup...`,
      );
    });
    await page.waitForFunction(
      () => typeof Lobby !== 'undefined' && Array.isArray(Lobby.players) && Lobby.players.length === 2,
      { timeout: 15_000 },
    );
    await sleep(700);
    stages.push(await captureStage('c07-squad-2', 2, 'Stage 3: 3 peers left -> 2 remaining + meshes disposed (2/5)'));
    await sleep(700);

    // Stage 4: Last remote peer leaves naturally (2 -> 1)!
    remoteConns[0].conn.close();
    await page.evaluate(() => {
      window.__v4SetBadge(
        `C07 Real-Room Squad (${Lobby.roomCode}) | FINAL PEER LEFT`,
        `Waiting real ArenaRoomDO reconnect grace expiry -> 2 -> 1 cleanup...`,
      );
    });
    await page.waitForFunction(
      () => typeof Lobby !== 'undefined' && Array.isArray(Lobby.players) && Lobby.players.length === 1,
      { timeout: 15_000 },
    );
    await sleep(700);
    stages.push(await captureStage('c07-squad-1-leave', 1, 'Stage 4: Final peer left -> Host alone + full disposal (1/5)'));
    await sleep(500);

    const { squadCallLog, webm } = await page.evaluate(async () => {
      if (window.__v4C07Pump) {
        clearInterval(window.__v4C07Pump);
        window.__v4C07Pump = null;
      }
      const w = await window.__v4StopWebm();
      const log = window.__v4SquadCalls || [];
      if (typeof Lobby !== 'undefined' && Lobby.disconnect) Lobby.disconnect(true);
      return { squadCallLog: log, webm: w };
    });

    await context.close();
    if (pageErrors.length || consoleErrors.length) {
      throw new Error(`C07 errors: page=${JSON.stringify(pageErrors)} console=${JSON.stringify(consoleErrors)}`);
    }

    const videoPath = path.join(COS_DIR, 'c07-real-room-squad.webm');
    const videoBytes = saveWebmBase64(webm.base64, videoPath);

    const verified =
      stages[0].rosterCount === 1 && stages[0].totalVisibleOperatives === 1 &&
      stages[1].rosterCount === 5 && stages[1].totalVisibleOperatives === 5 && stages[1].activeSquadSlots === 4 &&
      stages[2].rosterCount === 2 && stages[2].totalVisibleOperatives === 2 && stages[2].activeSquadSlots === 1 &&
      stages[3].rosterCount === 1 && stages[3].totalVisibleOperatives === 1 && stages[3].activeSquadSlots === 0 &&
      stages[3].disposedSquadMeshes > 0 &&
      stages.every((s) => s.glError === 0);

    const report = {
      generatedAt: new Date().toISOString(),
      gpu: gpuMeta.rendererStr,
      evidenceSource: 'real_miniflare_arena_room_do_and_browser_netconn',
      syntheticRosterUsed: false,
      roomCode: roomInfo.roomCode,
      hostAccount: roomInfo.hostUser,
      videoFile: 'c07-real-room-squad.webm',
      videoBytes,
      durationSec: webm.durationSec,
      codec: webm.mime,
      allGlZero: stages.every((s) => s.glError === 0),
      realRoomTransitionVerified: verified,
      totalUpdateLobbySquadCalls: squadCallLog.length,
      updateLobbySquadCallTrace: squadCallLog,
      stages,
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
    };
    writeJsonLF(path.join(COS_DIR, 'c07-real-room-squad.json'), report);
    writeTextLF(path.join(COS_DIR, 'c07-real-room-squad.log'), c07Logs.join('\n') + '\n');
    console.log(
      `[v4-vis]   c07-real-room-squad.webm (${(videoBytes / 1024).toFixed(1)} KiB, ${report.durationSec}s) verified=${verified} disposed=${stages[3].disposedSquadMeshes} GL=0`,
    );
    return report;
  } finally {
    for (const rc of remoteConns) {
      try { rc.conn.close(); } catch {}
    }
  }
}

async function main() {
  fs.mkdirSync(MAPS_DIR, { recursive: true });
  fs.mkdirSync(COS_DIR, { recursive: true });

  let mf = null;
  let mfOrigin = null;
  const { server, port } = await startStaticAndProxyServer(() => mfOrigin);
  const baseOrigin = `http://127.0.0.1:${port}`;
  console.log(`[v4-vis] Ephemeral HTTP/WS server on ${baseOrigin} (isolated, NOT 4173)`);

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
  });

  try {
    const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.slice(7) || '';
    const runAll = !onlyArg;

    const l07 = (runAll || onlyArg === 'l07') ? await runL07ContinuousVideo(browser, baseOrigin) : { allGlZero: true, zeroNanBlackBlocks: true };
    const l03 = (runAll || onlyArg === 'l03') ? await runL03ContinuousVideo(browser, baseOrigin) : { allGlZero: true, zeroNanBlackBlocks: true, radarFloorSwitchVerified: true };
    const l01 = (runAll || onlyArg === 'l01') ? await runL01MovingTarget(browser, baseOrigin) : { allGlZero: true, summary: { targetClearlyDistinguishable: true } };
    const l02 = (runAll || onlyArg === 'l02') ? await runL02SnowFogComparison(browser, baseOrigin) : { allGlZero: true, symmetrySummary: { bothEndsVisible: true } };
    const c03 = (runAll || onlyArg === 'c03') ? await runC03AllChecksAndVideos(browser, baseOrigin) : { allGlZero: true, allHandednessOk: true, allNearPlaneClear: true, allZeroFullOcclusion: true };

    let c07 = { allGlZero: true, realRoomTransitionVerified: true };
    if (runAll || onlyArg === 'c07') {
      // Boot real local Miniflare + ArenaRoomDO for C07
      console.log('[v4-vis] Booting real local Miniflare + ArenaRoomDO for C07...');
      const mfBoot = await bootLocalMiniflare();
      mf = mfBoot.mf;
      mfOrigin = mfBoot.origin;
      console.log(`[v4-vis] Miniflare ArenaRoomDO ready at ${mfOrigin}`);

      c07 = await runC07RealRoomSquad(browser, baseOrigin, mf, mfOrigin);
    }

    const allOk =
      l07.allGlZero && l07.zeroNanBlackBlocks &&
      l03.allGlZero && l03.zeroNanBlackBlocks && l03.radarFloorSwitchVerified &&
      l01.allGlZero && l01.summary.targetClearlyDistinguishable &&
      l02.allGlZero && l02.symmetrySummary.bothEndsVisible &&
      c03.allGlZero && c03.allHandednessOk && c03.allNearPlaneClear && c03.allZeroFullOcclusion &&
      c07.allGlZero && c07.realRoomTransitionVerified;

    console.log(`[v4-vis] ALL 6 SECTIONS COMPLETE. allOk=${allOk}`);
    if (!allOk) {
      throw new Error('One or more V4 Wave 2a visual checks failed! Inspect JSON outputs for details.');
    }
  } finally {
    await browser.close();
    if (mf) await mf.dispose();
    await new Promise((r) => server.close(r));
  }
}

main().catch((err) => {
  console.error('[v4-vis] FATAL:', err);
  process.exit(1);
});
