import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

// Usage: node scripts/v3-bench-substeps.mjs <label> <publicSandstormDir> [rounds=3]
// Samples REAL physics substeps BEFORE main.js:1748-1749 clears Engine._lastCatchupSteps
// by wrapping AdaptiveGfx.tick(frameMs, catchup, meta) AND Engine.game.advance!
const label = process.argv[2] || 'cand';
const sandstormRoot = path.resolve(process.argv[3] || path.join('public', 'sandstorm'));
const rounds = Math.max(1, Number(process.argv[4]) || 3);
const fontsRoot = path.resolve('public');

const MIME = {
  '.js': 'application/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const srv = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/') || url.pathname === '/favicon.ico') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  }
  const scope = url.pathname.startsWith('/fonts/') ? fontsRoot : sandstormRoot;
  const rel = url.pathname.startsWith('/fonts/')
    ? '.' + url.pathname
    : '.' + url.pathname.replace(/^\/sandstorm/, '').replace(/\/$/, '/index.html');
  const f = path.resolve(scope, rel);
  if (!f.startsWith(scope + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
    return res.writeHead(404).end();
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
});

const summaries = [];
try {
  for (let i = 0; i < rounds; i++) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.addInitScript(() => {
      let seed = 19542;
      Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    });

    await page.goto(`http://127.0.0.1:${port}/sandstorm/?test=1&map=dust`);
    await page.waitForFunction(
      () =>
        typeof Engine !== 'undefined' &&
        Engine.last > 0 &&
        Engine.vm &&
        document.getElementById('loading').classList.contains('hidden'),
    );

    const meta = await page.evaluate(async () => {
      Object.assign(Engine.opts, { mode: 'tdm', size: 5, map: 'dust' });
      Settings.data.quality = 'high';
      Engine.applySettings(true);
      await Engine.startGame();
      return {
        gpu: Engine.gpu,
        mode: Engine.game.mode.id,
        actors: Engine.game.actors.length,
        quality: Settings.data.quality,
        map: Engine.map.id,
      };
    });

    const result = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const g = Engine.game;
          const p = g.player;
          const start = performance.now();

          // Hook AdaptiveGfx.tick BEFORE main.js clears _lastCatchupSteps, AND hook g.advance for ground truth
          const stepHist = {};
          let sampledSubstepFrames = 0;
          let extraSubsteps = 0;
          let peakSubsteps = 0;
          let totalAdvanceCalls = 0;
          let samplingActive = false;

          const origTick = typeof AdaptiveGfx !== 'undefined' && AdaptiveGfx.tick
            ? AdaptiveGfx.tick.bind(AdaptiveGfx)
            : null;
          if (origTick) {
            AdaptiveGfx.tick = (frameMs, catchupSteps, metaArg) => {
              if (samplingActive) {
                const s = Math.max(0, Math.round(Number(catchupSteps) || 0));
                stepHist[s] = (stepHist[s] || 0) + 1;
                sampledSubstepFrames++;
                extraSubsteps += Math.max(0, s - 1);
                if (s > peakSubsteps) peakSubsteps = s;
              }
              return origTick(frameMs, catchupSteps, metaArg);
            };
          }
          const origAdvance = g.advance.bind(g);
          g.advance = (...args) => {
            if (samplingActive) totalAdvanceCalls++;
            return origAdvance(...args);
          };

          let last = null;
          let cycle = -1;
          const times = [];
          let bursts = 0;
          let reloads = 0;
          let shots = 0;
          let prev = 0;

          function step() {
            const now = performance.now();
            const t = now - start;
            const n = Math.floor(t / 2500);
            if (t >= 15000) {
              samplingActive = true;
              if (last !== null) times.push(now - last);
              last = now;
            }
            if (p.alive && n !== cycle) {
              cycle = n;
              if (p.weapon?.id !== 'ak47') p.giveWeapon('ak47');
              if (p.weapon.id === 'ak47') {
                p.weapon.mag = n % 3 === 2 ? 8 : 30;
                p.weapon.reserve = 90;
                prev = p.weapon.mag;
                bursts++;
              }
            }
            if (p.alive && p.weapon?.id === 'ak47') {
              const w = p.weapon;
              if (prev > w.mag) shots += prev - w.mag;
              prev = w.mag;
              Input.mouse[0] = w.mag > (cycle % 3 === 2 ? 0 : 22);
              if (w.mag === 0 && !p.reloading && !w.reloading) {
                p.startReload();
                reloads++;
              }
            } else {
              Input.mouse[0] = false;
            }
            if (t < 75000) return requestAnimationFrame(step);

            samplingActive = false;
            if (origTick) AdaptiveGfx.tick = origTick;
            g.advance = origAdvance;

            times.sort((a, b) => a - b);
            const pick = (q) => +times[Math.ceil(times.length * q) - 1].toFixed(3);
            resolve({
              frames: times.length,
              p50: pick(0.5),
              p95: pick(0.95),
              p99: pick(0.99),
              sampledSubstepFrames,
              totalAdvanceCalls,
              extraSubsteps,
              peakSubsteps,
              stepHist,
              gl: Engine.renderer.getContext().getError(),
              bursts,
              reloads,
              shots,
              time: +g.time.toFixed(3),
              over: g.over,
            });
          }
          step();
        }),
    );

    const row = { label, round: i + 1, ...meta, ...result, errors };
    summaries.push(row);
    console.log(JSON.stringify(row));
    await page.close();
  }
} finally {
  await browser.close();
  srv.close();
}

const p95s = summaries.map((s) => s.p95).sort((a, b) => a - b);
const p99s = summaries.map((s) => s.p99).sort((a, b) => a - b);
const mid = Math.floor(p95s.length / 2);
console.log(
  JSON.stringify({
    summary: true,
    label,
    rounds,
    medianP95: p95s[mid],
    medianP99: p99s[mid],
    allGlZero: summaries.every((s) => s.gl === 0),
    totalErrors: summaries.reduce((n, s) => n + s.errors.length, 0),
  }),
);
