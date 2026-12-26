import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
const name = process.argv[2],
  root = path.resolve(name === 'base' ? '.cache/astra-bench/base/public' : 'public', 'sandstorm');
const srv = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const scope = url.pathname.startsWith('/fonts/') ? path.resolve('public') : root;
  const f = path.resolve(scope, '.' + url.pathname.replace(/^\/sandstorm/, '').replace(/\/$/, '/index.html'));
  if (url.pathname.startsWith('/api/') || url.pathname === '/favicon.ico')
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  if (!f.startsWith(scope + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile())
    return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type':
      {
        '.js': 'application/javascript',
        '.html': 'text/html',
        '.css': 'text/css',
        '.woff2': 'font/woff2',
        '.json': 'application/json',
      }[path.extname(f)] || 'application/octet-stream',
  });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
try {
  for (let i = 0; i < 3; i++) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    let errors = [];
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.log(e.message);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        errors.push(m.text());
        console.log(m.text(), m.location().url);
      }
    });
    await page.addInitScript(() => {
      let seed = 19542;
      Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    });
    await page.goto('http://127.0.0.1:' + srv.address().port + '/sandstorm/?test=1&map=dust');
    await page.waitForFunction(
      () =>
        typeof Engine !== 'undefined' &&
        Engine.last > 0 &&
        Engine.vm &&
        document.getElementById('loading').classList.contains('hidden'),
    );
    console.log(
      await page.evaluate(async () => {
        Object.assign(Engine.opts, { mode: 'tdm', size: 5, map: 'dust' });
        Settings.data.quality = 'high';
        Engine.applySettings(true);
        await Engine.startGame();
        return [
          Engine.gpu,
          Engine.game.mode.id,
          Engine.game.actors.length,
          Settings.data.quality,
          Engine.map.id,
        ];
      }),
    );
    const result = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const g = Engine.game,
            p = g.player,
            start = performance.now();
          let last = null,
            cycle = -1,
            times = [],
            bursts = 0,
            reloads = 0,
            shots = 0,
            prev = 0;
          function step() {
            const now = performance.now(),
              t = now - start,
              n = Math.floor(t / 2500);
            if (t >= 15000) {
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
              let w = p.weapon;
              if (prev > w.mag) shots += prev - w.mag;
              prev = w.mag;
              Input.mouse[0] = w.mag > (cycle % 3 === 2 ? 0 : 22);
              if (w.mag === 0 && !p.reloading && !w.reloading) {
                p.startReload();
                reloads++;
              }
            } else Input.mouse[0] = false;
            if (t < 75000) return requestAnimationFrame(step);
            times.sort((a, b) => a - b);
            const pick = (q) => +times[Math.ceil(times.length * q) - 1].toFixed(3);
            resolve({
              frames: times.length,
              p50: pick(0.5),
              p95: pick(0.95),
              p99: pick(0.99),
              gl: Engine.renderer.getContext().getError(),
              bursts,
              reloads,
              shots,
              time: g.time,
              over: g.over,
            });
          }
          step();
        }),
    );
    console.log(JSON.stringify({ name, i, ...result, errors }));
    await page.close();
  }
} finally {
  await browser.close();
  srv.close();
}
