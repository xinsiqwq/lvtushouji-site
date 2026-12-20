import { chromium } from 'playwright';
import fs from 'node:fs';
fs.mkdirSync('.cache', { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
try {
  for (const [width, height, quality, leftHand, mode] of [
    [1366, 768, 'low', false, 'comp'],
    [1920, 1080, 'high', true, 'retake'],
    [844, 390, 'low', true, 'wingman'],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: width < 900,
      hasTouch: width < 900,
    });
    page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
    await page.goto('http://127.0.0.1:4173/sandstorm/?test=1&map=dust');
    await page.waitForFunction(
      () =>
        typeof Engine !== 'undefined' &&
        Engine.last > 0 &&
        Engine.vm &&
        document.getElementById('loading').classList.contains('hidden'),
    );
    await page.evaluate(
      async ({ quality, leftHand, mode }) => {
        Object.assign(Engine.opts, {
          mode,
          size: 5,
          map: 'dust',
          sameLoadout: true,
          mutators: [],
          halftimeSwap: true,
          roundsToWin: 2,
        });
        Object.assign(Settings.data, { quality, leftHand, scopeMode: 'toggle' });
        Engine.applySettings(true);
        await Engine.startGame();
        Engine.game.mode.t = 120;
      },
      { quality, leftHand, mode },
    );
    await page.waitForTimeout(500);
    console.log(
      width,
      await page.evaluate(() => {
        const g = Engine.game,
          md = g.mode;
        return {
          mode: md.id,
          kit: md.sameLoadout,
          actors: g.actors.length,
          gear: [
            ...new Set(
              g.actors.map((a) =>
                [a.inv.primary?.id, a.inv.secondary?.id, a.weapon?.mag, a.armor, a.helmet].join('/'),
              ),
            ),
          ],
          buy: md.canBuy(g.player),
          card: document.getElementById('v8KitReveal')?.innerText,
          glass: g.world.breakables.filter((b) => b.id.startsWith('dust_')).length,
        };
      }),
    );
    await page.screenshot({ path: '.cache/astra-' + width + '.png' });
    console.log(
      'swap',
      await page.evaluate(() => {
        const g = Engine.game,
          p = g.player,
          md = g.mode,
          team = p.team,
          old = md.sameLoadout.kitId;
        md.startRound();
        md.t = 120;
        return [team, p.team, old, md.sameLoadout.kitId, md.round];
      }),
    );
    const ids = await page.evaluate(() =>
      Object.values(WEAPONS)
        .filter((d) => d.scope)
        .flatMap((d) => d.zoom.map((_, i) => [d.id, i + 1])),
    );
    for (const [id, stage] of ids) {
      await page.evaluate(
        ({ id, stage }) => {
          const g = Engine.game,
            p = g.player;
          p.giveWeapon(id);
          p.drawEnd = 0;
          p.nextFire = 0;
          p.scoped = stage;
          p.adsAmount = 1;
          p.zoomT = 1;
        },
        { id, stage },
      );
      await page.waitForTimeout(340);
      console.log(
        'optic',
        width,
        id,
        stage,
        await page.evaluate(() => {
          const g = Engine.game,
            p = g.player;
          return [
            p.weapon.id,
            p.scoped,
            Engine.camera.fov.toFixed(2),
            !document.getElementById('scope').classList.contains('hidden'),
            Engine.renderer.getContext().getError(),
          ];
        }),
      );
      if ((id === 'awp' && stage === 2) || id === 'aug')
        await page.screenshot({ path: '.cache/astra-' + width + '-' + id + '.png' });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
