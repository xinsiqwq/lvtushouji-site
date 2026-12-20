import { chromium } from 'playwright';
// Record the host's real packets in memory, then replay on guest and spectator in the same tab.
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.text().includes('NetClient')) console.log(m.text());
  });
  await page.goto('http://127.0.0.1:4173/sandstorm/?test=1&map=dust');
  await page.waitForFunction(
    () =>
      typeof Engine !== 'undefined' &&
      Engine.last > 0 &&
      Engine.vm &&
      document.getElementById('loading').classList.contains('hidden'),
  );
  const result = await page.evaluate(async () => {
    const opts = {
      mode: 'comp',
      map: 'dust',
      team: 'CT',
      size: 2,
      sameLoadout: true,
      kitVersion: 1,
      mutators: [],
      roundsToWin: 2,
      halftimeSwap: true,
    };
    const buf = [],
      conn = {
        id: 1,
        transport: 'ws',
        send() {},
        sendFast() {},
        sendTo(pid, m) {
          if (pid === '*' || pid === 2) buf.push(m);
        },
        isPeerP2P: () => false,
        broadcastGame(raw, unreliable, pids, packet) {
          buf.push(packet || JSON.parse(raw));
        },
      };
    Settings.data.quality = 'low';
    Engine.applySettings(true);
    const server = new NetHost(conn);
    await Engine.startGame({
      ctx: server,
      opts: { ...opts, humans: [{ pid: 2, name: 'Astra', team: 'CT' }] },
    });
    const g = Engine.game,
      a = server.byPid(2),
      md = g.mode;
    const flush = () => {
      for (let i = 0; i < 12; i++) {
        g.time += TICK;
        server.postTick();
      }
      return JSON.parse(JSON.stringify(buf.splice(0)));
    };
    const status = (g, a) => [
      g.mode.round,
      g.mode.sameLoadout?.kitId,
      a.team,
      a.weapon?.id,
      a.weapon?.mag,
      g.world.getBrokenBreakableIds().length,
    ];
    const h = [],
      packets = [];
    server.sendSyncTo(2, true);
    packets.push(flush());
    h.push(status(g, a));
    md.phase = 'live';
    g.frozen = false;
    g.noFire = false;
    a.reloading = true;
    const dropped = g.dropWeapon(g.player, new WeaponInst('aug'));
    g.take(a, dropped, g.drops.indexOf(dropped));
    if (a.reloading || a.weapon.id !== 'aug') throw Error('pickup');
    a.weapon.mag = 1;
    g.world.damageBreakable('dust_glass_b_window', 100);
    g.setRemoteDisconnected(2, true);
    g.setRemoteDisconnected(2, false);
    server.sendSyncTo(2, true);
    packets.push(flush());
    h.push(status(g, a));
    // Killing a random T before planting can leave a dropped C4 that tick() tracks instead.
    const victim = md.bomb.carrier;
    victim.pos.copy(g.map.sites.A.center);
    md.plantBomb(victim, 'A');
    victim.inv.c4 = false;
    a.weapon.mag = 0;
    g.kill(victim, a, a.weapon.def, true, new THREE.Vector3(1, 0, 0), true, 'head', false, {
      lastRound: true,
    });
    a.pos.copy(md.bomb.pos);
    md.bomb.timer = 0.2;
    md.bomb.defuser = a;
    md.bomb.defuseT = 5 - TICK;
    a.cmd.use = true;
    a.onGround = true;
    a.inv.defuser = true;
    if (!g.canDefuseAt(a) || md.bomb.dropped) throw Error('invalid planted C4 state');
    md.tick(TICK);
    if (!md.bomb.defused) throw Error('defuse');
    packets.push(flush());
    h.push(status(g, a));
    md.startRound();
    server.forceStateSync();
    packets.push(flush());
    h.push(status(g, a));
    const clients = [];
    for (const spec of [false, true]) {
      const client = new NetClient({ ...conn, id: spec ? 3 : 2 }, { spec });
      await Engine.startGame({ ctx: client, opts: { ...opts, spec } });
      const mirror = Engine.game,
        out = [];
      const events = [];
      const prev = HUD.onAchievement;
      HUD.onAchievement = (e) => {
        const ok = prev(e);
        if (ok) events.push(e.type);
        return ok;
      };
      for (const group of packets) {
        for (const msg of group) {
          client._dispatchMessage(1, structuredClone(msg));
          if (msg.t === 'ev') client._dispatchMessage(1, structuredClone(msg));
        }
        client.update(0.016);
        const p = spec ? mirror.actors.find((x) => x.pid === 2) : mirror.player;
        out.push(status(mirror, p));
      }
      HUD.onAchievement = prev;
      clients.push({ out, events });
    }
    return { h, clients, counts: packets.map((p) => p.map((x) => x.t)) };
  });
  console.log(JSON.stringify(result));
  if (pageErrors.length) throw Error(pageErrors.join('\n'));
  for (const c of result.clients)
    if (JSON.stringify(c.out) !== JSON.stringify(result.h)) throw Error('mirror mismatch');
  if (result.clients[0].events.join(',') !== 'last_bullet,clutch_defuse' || result.clients[1].events.length)
    throw Error('award mismatch');
  if (result.h[0][1] === result.h[3][1] || result.h[1][4] !== 1 || result.h[3][5] !== 0)
    throw Error('round state mismatch');
} finally {
  await browser.close();
}
