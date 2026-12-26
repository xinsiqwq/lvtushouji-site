import { chromium } from 'playwright';
import fs from 'node:fs';
import assert from 'node:assert/strict';

// Run against a fresh vite preview. The game renders each panel and button itself.
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=d3d11'],
});
const failures = [];
fs.mkdirSync('.cache', { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 844, height: 390 },
    isMobile: true,
    hasTouch: true,
  });
  page.on('pageerror', (error) => failures.push(error.message));
  await page.goto('http://127.0.0.1:4173/sandstorm/?test=1&map=dust');
  await page.waitForFunction(
    () =>
      typeof Engine !== 'undefined' &&
      Engine.last > 0 &&
      Engine.vm &&
      document.getElementById('loading').classList.contains('hidden'),
  );
  await page.evaluate(async () => {
    Object.assign(Engine.opts, { mode: 'comp', map: 'dust', size: 5, mutators: [], sameLoadout: true });
    Settings.data.quality = 'low';
    Engine.applySettings(true);
    await Engine.startGame();
    const g = Engine.game,
      p = g.player;
    g.mode.t = 300;
    p.giveWeapon('m4a1s');
    p.giveWeapon('deagle');
    p.giveWeapon('zeus');
    Object.assign(p.inv.nades, { flash: 2, smoke: 1, he: 1 });
    p.inv.defuser = true;
    p.switchTo('primary', true);
  });
  const session = await page.context().newCDPSession(page);
  for (const [width, height, side = 0, bottom = 0] of [
    [844, 390],
    [568, 320],
    [640, 360],
    [667, 375],
    [740, 360],
    [812, 375, 44, 21],
    [932, 430, 59, 21],
    [960, 480],
    [1024, 600],
    [844, 390, 47, 21],
  ]) {
    await page.setViewportSize({ width, height });
    await session.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { left: side, right: side, bottom, top: 0 },
    });
    for (const scale of [1, 1.35, 0.75]) {
      const name = [width, height, side, scale].join('-');
      await page.evaluate(
        (scale) => document.documentElement.style.setProperty('--hud-scale', String(scale)),
        scale,
      );
      await page.waitForTimeout(120);
      const result = await page.evaluate(() => {
        const errors = [];
        const buttons = [...document.querySelectorAll('#touch-hud > button')];
        const ids = ['radarWrap', 'buyhint', 'money', 'netgraph', 'topbar', 'hpbox', 'weaponbar', 'ammobox'];
        const boxes = [];
        const { innerWidth: w, innerHeight: h } = window;
        const panel = document.querySelector('#touch-hud').getBoundingClientRect();
        const add = (id, r) => {
          if (
            r.left < panel.left - 1 ||
            r.right > panel.right + 1 ||
            r.top < panel.top - 1 ||
            r.bottom > panel.bottom + 1
          )
            errors.push(id + ' outside safe area');
          for (const [key, b] of boxes)
            if (
              Math.min(b.right, r.right) - Math.max(b.left, r.left) > 0.5 &&
              Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 0.5
            )
              errors.push(key + ' / ' + id);
          boxes.push([id, r]);
        };
        if (buttons.length !== 10) errors.push('missing touch buttons');
        for (const b of buttons) {
          const rect = b.getBoundingClientRect(),
            key = b.getAttribute('aria-label');
          if (
            rect.width < 44 ||
            rect.height < 44 ||
            !b.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
          )
            errors.push(key + ' not tappable');
          add(key, rect);
        }
        add('aim', { left: w / 2 - 12, right: w / 2 + 12, top: h / 2 - 12, bottom: h / 2 + 12 });
        for (const id of ids) {
          const el = document.getElementById(id);
          if (!el?.offsetWidth) {
            if (id !== 'netgraph') errors.push(id + ' missing');
            continue;
          }
          add(id, el.getBoundingClientRect());
          if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
            errors.push(id + ' clipped ' + el.scrollWidth + '/' + el.clientWidth);
        }
        const kits = Object.keys(HUD.V8_KITS);
        if (kits.length !== 6) errors.push('expected six kits');
        for (const kitId of kits) {
          HUD.setSameLoadoutState(SameLoadout.state(1, kitId));
          const card = document.getElementById('v8KitReveal');
          if (!card?.offsetWidth || card.scrollWidth > card.clientWidth + 1)
            errors.push(kitId + ' missing or clipped');
          else {
            add(kitId, card.getBoundingClientRect());
            boxes.pop();
          }
        }
        HUD.setSameLoadoutState(null);
        HUD.setContextTarget(
          { kind: 'defuse', fuseSec: 4.8, requiredSec: 5, progressSec: 0 },
          { isTouch: true },
        );
        const prompt = document.getElementById('contextPrompt');
        if (!prompt.offsetWidth || document.getElementById('v8KitReveal').offsetWidth)
          errors.push('prompt priority');
        add('defuse', prompt.getBoundingClientRect());
        HUD.setContextTarget(null);
        if (!document.getElementById('v8KitReveal').offsetWidth) errors.push('kit did not return');
        return { errors, gl: Engine.renderer.getContext().getError(), panel: [panel.left, h - panel.bottom] };
      });
      if (result.gl || result.panel[0] !== side || result.panel[1] !== bottom)
        result.errors.push('GL or inset mismatch');
      if (result.errors.length) failures.push([name, result.errors]);
      console.log(name, JSON.stringify(result));
      if (scale === 1) await page.screenshot({ path: '.cache/hud-' + name + '.png' });
    }
  }
  // Exercise the actual pointer handlers on the last notched phone viewport.
  assert.equal(await page.evaluate(() => Engine.game.player.slot), 'primary');
  await page.locator('#touch-hud [data-action="switch"]').tap();
  await page.waitForFunction(() => Engine.game.player.slot === 'secondary', null, { timeout: 3000 });
  console.log('touch switch primary -> secondary');
  console.log('failures', failures.length);
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
