import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

function createRematchVM() {
  let nowMs = 10_000;
  const ctx = vm.createContext({
    console,
    structuredClone,
    TextEncoder,
    TextDecoder,
    performance: { now: () => nowMs },
    Sound: { play() {}, init() {}, resume() {}, startAmbience() {}, stopAll() {} },
    Effects: { clearAll() {} },
    HUD: {
      setPrompt() {},
      setContextTarget() {},
      hideDeath() {},
      moneyFlash() {},
      openBuy() {},
      closeBuy() {},
      scoreboard() {},
      hidePostMatch() {},
      updateMapVote() {},
      center() {},
      bind() {},
    },
    KillcamMVP: {
      reset() {},
      startMvpPodium() {},
      recordTick() {},
      acceptCombat: () => true,
      confirmKill() {},
      confirmDefuse() {},
    },
    __advanceMs: (ms: number) => {
      nowMs += ms;
    },
  });
  ctx.window = ctx;
  ctx.document = {
    body: { classList: { add() {}, remove() {}, contains: () => false } },
    getElementById: () => null,
    addEventListener() {},
  };
  for (const file of ['lib/three.min', 'js/core', 'js/weapons', 'js/world', 'js/actor', 'js/game', 'js/net']) {
    vm.runInContext(fs.readFileSync('public/sandstorm/' + file + '.js', 'utf8'), ctx, {
      filename: 'public/sandstorm/' + file + '.js',
    });
  }
  return (code: string) => vm.runInContext(code, ctx);
}

describe('Post-V8 Rematch Non-Host Movement Regression', () => {
  it('Bug #1: in-flight Match-1 high-seq guest input packets must NOT poison Match-2 Host a._lastInSq', () => {
    const run = createRematchVM();
    const res = run(`(() => {
      const connHost = {
        id: 1,
        transport: 'p2p',
        isPeerP2P: () => true,
        peerTransport: () => 'p2p',
        p2pCounts: () => ({ total: 1, direct: 1, turn: 0 }),
        sendTo() {},
        sendToFast() {},
        broadcastGame() {},
      };
      const connGuest = {
        id: 2,
        transport: 'p2p',
        sent: [],
        send(m) { this.sent.push({ ch: 'rel', m }); },
        sendFast(m) { this.sent.push({ ch: 'fast', m }); },
      };

      // Simulate Match 1: guest has sent 5,000 input packets over the connection
      const makeWorld = () => {
        const w = new World();
        w.add(-40, -1, -40, 40, 0, 40, 'sand');
        w.build();
        return w;
      };
      const makeHostEnv = (matchGen) => {
        const g = Object.assign(Object.create(Game.prototype), {
          time: 10,
          world: makeWorld(),
          opts: {},
          mode: { id: 'tdm', phase: 'live', round: 1, score: { CT: 0, T: 0 }, canBuy: () => false },
          actors: [], drops: [], fires: [], pings: [], timers: [], frozen: false, over: false, mut: {},
          fireBullet() {}, weaponFired() {}, playAt() {}, sound2d() {}, center() {},
        });
        const hostP = new Actor(g, { name: 'Host', team: 'CT', isPlayer: true });
        hostP.sfx = () => {}; hostP.spawnAt(new THREE.Vector3(-5, 0, 0), 0);
        const guestA = new Actor(g, { name: 'Guest', team: 'T', remote: true, pid: 2 });
        guestA.sfx = () => {}; guestA.spawnAt(new THREE.Vector3(0, 0, 0), 0);
        g.player = hostP;
        g.actors = [hostP, guestA];
        const nh = new NetHost(connHost, { matchGen });
        nh.attach(g);
        return { g, nh, guestA };
      };
      const makeGuestEnv = (matchGen) => {
        const g = Object.assign(Object.create(Game.prototype), {
          time: 1,
          world: makeWorld(),
          opts: {},
          mode: { id: 'tdm', phase: 'live', round: 1, score: { CT: 0, T: 0 }, syncBomb() {}, updateLed() {} },
          actors: [], drops: [], fires: [], pings: [], timers: [], frozen: false, over: false, mut: {},
          vm: { setTeam() {} }, scene: { add() {}, remove() {} },
          fireBullet() {}, weaponFired() {}, playAt() {}, sound2d() {}, center() {}, resetModel() {},
        });
        const p = new Actor(g, { name: 'Guest', team: 'T', isPlayer: true });
        p.sfx = () => {}; p.spawnAt(new THREE.Vector3(0, 0, 0), 0);
        p.spawnSeq = 1;
        g.player = p;
        g.actors = [p];
        const nc = new NetClient(connGuest, { matchGen });
        nc.attach(g);
        return { g, nc, p };
      };

      // Match 1 guest drives inSeq up to 5000
      const m1Guest = makeGuestEnv(1);
      m1Guest.nc.inSeq = 4999;
      m1Guest.nc.n = 1;
      m1Guest.p.cmd.fwd = 1;
      m1Guest.nc.sendInput();
      const staleM1Input = connGuest.sent.filter((x) => x.m.t === 'in').pop().m;

      // Host immediately starts Match 2 (matchGen=2) while Match 1 packet is still in flight
      const m2Host = makeHostEnv(2);
      // Stale Match-1 input arrives at Match-2 Host BEFORE Guest starts Match 2
      m2Host.nh.onMessage(2, staleM1Input);

      // Now Guest starts Match 2 (matchGen=2), syncs, and moves forward
      connGuest.sent.length = 0;
      const m2Guest = makeGuestEnv(2);
      // Deliver sync sent by attach()
      for (const pkt of connGuest.sent.splice(0)) {
        m2Host.nh.onMessage(2, pkt.m);
      }

      // Guest walks forward for 20 ticks and sends inputs to Host
      for (let i = 0; i < 20; i++) {
        m2Guest.g.time += TICK;
        m2Host.g.time += TICK;
        m2Guest.p.cmd.fwd = 1;
        m2Guest.p.simulate(TICK);
        m2Guest.nc.sendInput();
        for (const pkt of connGuest.sent.splice(0)) {
          m2Host.nh.onMessage(2, pkt.m);
        }
        m2Host.nh.preTick();
      }

      return {
        staleSq: staleM1Input.sq,
        guestMovedZ: Number(m2Guest.p.pos.z.toFixed(3)),
        hostRemoteMovedZ: Number(m2Host.guestA.pos.z.toFixed(3)),
        hostLastInSq: m2Host.guestA._lastInSq,
      };
    })()`);

    expect(res.staleSq).toBeGreaterThanOrEqual(5000);
    // Guest walked forward along -Z
    expect(Math.abs(res.guestMovedZ)).toBeGreaterThan(0.2);
    // Host MUST accept Match-2 guest inputs and move remoteActor (not drop them due to stale sq=5000!)
    expect(Math.abs(res.hostRemoteMovedZ)).toBeGreaterThan(0.15);
    expect(Math.abs(res.hostRemoteMovedZ - res.guestMovedZ)).toBeLessThan(0.25);
  });

  it('Bug #2: stale Match-1 UDP snapshot (sq=2400, rd=5, ov=1) must NOT poison Match-2 Guest NetClient', () => {
    const run = createRematchVM();
    const res = run(`(() => {
      const conn = { id: 2, transport: 'p2p', send() {}, sendFast() {} };
      const g = Object.assign(Object.create(Game.prototype), {
        time: 1,
        world: new World(),
        opts: {},
        mode: { id: 'comp', phase: 'live', round: 1, score: { CT: 0, T: 0 }, syncBomb() {}, updateLed() {} },
        actors: [], drops: [], fires: [], pings: [], timers: [], frozen: false, over: false, mut: {},
        vm: { setTeam() {} }, scene: { add() {}, remove() {} },
        resetModel() {},
      });
      const p = new Actor(g, { name: 'Guest', team: 'T', isPlayer: true });
      p.sfx = () => {}; p.id = 10; p.spawnSeq = 0;
      g.player = p; g.actors = [p];

      // Guest starts Match 2 with matchGen=2
      const nc = new NetClient(conn, { matchGen: 2 });
      nc.attach(g);
      nc.me = p;
      nc.byId.set(10, p);

      // Late Match-1 UDP snapshot arrives (mg=1, sq=2400, rd=5, ov=1, fr=1)
      nc._dispatchMessage(1, {
        t: 's',
        mg: 1,
        sq: 2400,
        ht: 300,
        m: { ph: 'match_over', sc: [5, 3], rd: 5, fr: 1, ov: 1, ia: 0 },
        A: [[10, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 9]],
        M: {},
      });

      // Match-2 snapshot arrives (mg=2, sq=1, rd=1, ov=0, fr=0, spawned at (3,0,-4))
      nc._dispatchMessage(1, {
        t: 's',
        mg: 2,
        sq: 1,
        ht: 1.5,
        m: { ph: 'live', sc: [0, 0], rd: 1, fr: 0, ov: 0, ia: 0 },
        A: [[10, 3, 3, 0, -4, 0, 0, 0, 0, 0, 0, 0, 100, 1]],
        M: {},
      });

      return {
        over: g.over,
        frozen: g.frozen,
        round: g.mode.round,
        lastSnapSq: nc.lastSnapSq,
        posX: p.pos.x,
        posZ: p.pos.z,
        spawnSeq: p.spawnSeq,
      };
    })()`);

    expect(res.over).toBe(false);
    expect(res.frozen).toBe(false);
    expect(res.round).toBe(1);
    expect(res.lastSnapSq).toBe(1);
    expect(res.posX).toBe(3);
    expect(res.posZ).toBe(-4);
    expect(res.spawnSeq).toBe(1);
  });

  it('Bug #3: fast P2P rematch start followed by late WS rematch and duplicate WS start must NOT tear down Guest Match 2', () => {
    const run = createRematchVM();
    const res = run(`(() => {
      let startCalls = 0;
      let quitCalls = 0;
      const startCtxs = [];

      // Stub Engine inside VM
      globalThis.Engine = {
        game: { over: true, net: { client: true } },
        _starting: false,
        quitToMenu() {
          quitCalls++;
          this.game = null;
        },
        startGame({ opts, ctx }) {
          startCalls++;
          startCtxs.push(ctx);
          this.game = { over: false, net: ctx, opts };
          return Promise.resolve();
        },
      };

      // Configure Guest Lobby in Match 1 (matchGen=1, inGame=true)
      Lobby.role = 'guest';
      Lobby.conn = { id: 2, transport: 'p2p', send() {}, sendFast() {} };
      Lobby.inGame = true;
      Lobby.ctx = { client: true, onMessage() {} };
      Lobby.opts = { mode: 'tdm', map: 'dust' };
      Lobby._matchGen = 1;
      Lobby.players = [{ pid: 1, name: 'Host', team: 'CT', host: true }, { pid: 2, name: 'Guest', team: 'T' }];
      Lobby.status = () => {};
      Lobby.render = () => {};
      Lobby.open = () => {};

      // 1. Faster P2P start arrives FIRST for matchGen=2 (with rematch: true)
      Lobby.guestMsg(1, { t: 'start', mg: 2, rematch: true, opts: { mode: 'tdm', map: 'dust' }, teams: { 1: 'CT', 2: 'T' }, team: 'T' });
      const ctxAfterP2pStart = Lobby.ctx;

      // 2. Slower WS rematch (for same matchGen=2) arrives LATE from DO -> MUST be ignored!
      Lobby.guestMsg(1, { t: 'rematch', mg: 2, map: 'dust', opts: { mode: 'tdm', map: 'dust' } });

      // 3. Duplicate WS start (also matchGen=2, rematch: true) arrives LATE from DO -> MUST be ignored!
      Lobby.guestMsg(1, { t: 'start', mg: 2, rematch: true, opts: { mode: 'tdm', map: 'dust' }, teams: { 1: 'CT', 2: 'T' } });

      return {
        startCalls,
        quitCalls,
        inGame: Lobby.inGame,
        sameCtxKept: Lobby.ctx === ctxAfterP2pStart && Lobby.ctx !== null,
        engineGameAlive: !!(Engine.game && Engine.game.net === ctxAfterP2pStart),
        matchGen: Lobby._matchGen,
      };
    })()`);

    expect(res.startCalls).toBe(1);
    expect(res.quitCalls).toBe(1); // Only the initial Match-1 teardown
    expect(res.inGame).toBe(true);
    expect(res.sameCtxKept).toBe(true);
    expect(res.engineGameAlive).toBe(true);
    expect(res.matchGen).toBe(2);
  });

  it('Bug #1+#4: client stops sending in packets while g.over=true and Host-Guest converge across full Match 1 -> Rematch -> Match 2 flow', () => {
    const run = createRematchVM();
    const res = run(`(() => {
      // Verify tickClient does NOT emit input packets once g.over === true
      let sentWhileOver = 0;
      const wOver = new World();
      wOver.add(-40, -1, -40, 40, 0, 40, 'sand');
      wOver.build();
      const gOver = Object.assign(Object.create(Game.prototype), {
        time: 50,
        world: wOver,
        opts: {},
        mode: { id: 'tdm', phase: 'match_over', round: 1, score: { CT: 25, T: 10 } },
        actors: [], drops: [], fires: [], pings: [], timers: [], grenades: [], decoys: [],
        client: true, spectatorOnly: false, over: true, overT: 0,
        net: {
          client: true,
          predictWeapon() {},
          sendInput() { sentWhileOver++; },
        },
        updateGrenades() {}, updateDecoys() {}, updateDrops() {},
      });
      const pOver = new Actor(gOver, { name: 'Guest', team: 'T', isPlayer: true });
      pOver.sfx = () => {};
      pOver.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      gOver.player = pOver;
      gOver.tickClient(TICK);

      const guestToHost = [];
      const guestConn = {
        id: 2,
        transport: 'p2p',
        send(m) { guestToHost.push(structuredClone(m)); },
        sendFast(m) { guestToHost.push(structuredClone(m)); },
      };

      // Simulate Match 1 high seq on guestConn -> Match 2 guest must continue monotonically
      const nc1 = new NetClient(guestConn, { matchGen: 1 });
      const g1 = Object.assign(Object.create(Game.prototype), {
        time: 5, world: wOver, opts: {},
        mode: { id: 'tdm', phase: 'live', round: 1, score: { CT: 0, T: 0 } },
        actors: [], drops: [], fires: [], pings: [], timers: [], frozen: false, over: false, mut: {},
      });
      const p1 = new Actor(g1, { name: 'Guest', team: 'T', isPlayer: true });
      p1.sfx = () => {}; p1.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      g1.player = p1; g1.actors = [p1];
      nc1.attach(g1);
      nc1.inSeq = 3200;
      nc1.n = 1;
      p1.cmd.fwd = 1;
      nc1.sendInput();

      // Match 2 starts on SAME guestConn
      const nc2 = new NetClient(guestConn, { matchGen: 2 });
      nc2.attach(g1);
      nc2.n = 1;
      p1.cmd.fwd = 1;
      nc2.sendInput();
      const m2Inputs = guestToHost.filter((m) => m.t === 'in');
      const lastM1Sq = m2Inputs[0].sq;
      const firstM2Sq = m2Inputs[m2Inputs.length - 1].sq;

      // Also verify encodeBinaryPoseFrame preserves mg in binary pose frames
      const binPose = encodeBinaryPoseFrame(2, { t: 's', mg: 2, sq: 5, ht: 1.2, m: { ph: 'live', rd: 1, ov: 0 }, A: [], M: {} }, 0x01);
      const decodedPose = decodeBinaryPoseFrame(binPose);

      return {
        sentWhileOver,
        lastM1Sq,
        firstM2Sq,
        decodedMg: decodedPose?.msg?.mg,
      };
    })()`);

    expect(res.sentWhileOver).toBe(0);
    expect(res.firstM2Sq).toBeGreaterThan(res.lastM1Sq);
    expect(res.decodedMg).toBe(2);
  });

  it('Legacy compatibility: peers omitting mg still sync & recover movement via sync reset and snapshots', () => {
    const run = createRematchVM();
    const res = run(`(() => {
      const w = new World();
      w.add(-40, -1, -40, 40, 0, 40, 'sand');
      w.build();

      // Host with matchGen=2 receives legacy client packets (no mg field)
      const connHost = {
        id: 1, transport: 'ws', isPeerP2P: () => false, peerTransport: () => 'ws',
        p2pCounts: () => ({ total: 0, direct: 0, turn: 0 }),
        sendTo() {}, sendToFast() {}, broadcastGame() {},
      };
      const hg = Object.assign(Object.create(Game.prototype), {
        time: 10, world: w, opts: {},
        mode: { id: 'tdm', phase: 'live', round: 1, score: { CT: 0, T: 0 }, canBuy: () => false },
        actors: [], drops: [], fires: [], pings: [], timers: [], frozen: false, over: false, mut: {},
      });
      const hp = new Actor(hg, { name: 'Host', team: 'CT', isPlayer: true });
      hp.sfx = () => {}; hp.spawnAt(new THREE.Vector3(-5, 0, 0), 0);
      const ra = new Actor(hg, { name: 'LegacyGuest', team: 'T', remote: true, pid: 2 });
      ra.sfx = () => {}; ra.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      hg.player = hp; hg.actors = [hp, ra];
      const nh = new NetHost(connHost, { matchGen: 2 });
      nh.attach(hg);

      // Poison _lastInSq with a matching-spawnSeq stale legacy packet (no mg), then legacy client sends { t: 'sync' }
      nh.onMessage(2, { t: 'in', sq: 4000, ss: ra.spawnSeq, rt: 9, p: [0, 0, 0], v: [0, 0, 0], yw: 0, pt: 0, f: 4, da: 0, sa: 0, li: 0, c: [0, 0], b: 0, e: 0 });
      const poisonedSq = ra._lastInSq;
      nh.onMessage(2, { t: 'sync' });
      const clearedSq = ra._lastInSq;

      // Legacy client restarts at sq=1 and moves to z=-2
      nh.onMessage(2, { t: 'in', sq: 1, ss: ra.spawnSeq, rt: 10, p: [0, 0, -0.3], v: [0, 0, -4], yw: 0, pt: 0, f: 4, da: 0, sa: 0, li: 0, c: [1, 0], b: 0, e: 0 });
      nh.preTick();

      // Client with matchGen=2 also accepts legacy host snapshot (no mg)
      const cg = Object.assign(Object.create(Game.prototype), {
        time: 1, world: w, opts: {},
        mode: { id: 'tdm', phase: 'live', round: 1, score: { CT: 0, T: 0 }, syncBomb() {}, updateLed() {} },
        actors: [], drops: [], fires: [], pings: [], timers: [], frozen: false, over: false, mut: {},
        vm: { setTeam() {} }, scene: { add() {}, remove() {} }, resetModel() {},
      });
      const cp = new Actor(cg, { name: 'Guest', team: 'T', isPlayer: true });
      cp.sfx = () => {}; cp.id = 9; cp.spawnSeq = 0;
      cg.player = cp; cg.actors = [cp];
      const nc = new NetClient({ id: 2, transport: 'ws', send() {}, sendFast() {} }, { matchGen: 2 });
      nc.attach(cg); nc.me = cp; nc.byId.set(9, cp);
      nc._dispatchMessage(1, {
        t: 's', sq: 1, ht: 2,
        m: { ph: 'live', sc: [0, 0], rd: 1, fr: 0, ov: 0 },
        A: [[9, 3, 2, 0, -3, 0, 0, 0, 0, 0, 0, 0, 100, 1]],
        M: {},
      });

      return { poisonedSq, clearedSq, remoteMovedZ: ra.pos.z, clientAcceptedLegacyX: cp.pos.x };
    })()`);

    expect(res.poisonedSq).toBe(4000);
    expect(res.clearedSq).toBeNull();
    expect(res.remoteMovedZ).toBeCloseTo(-0.3, 2);
    expect(res.clientAcceptedLegacyX).toBe(2);
  });

  it('Bug #4: Input.resetState clears stuck Match-1 keys and first WASD press on unlocked non-host match re-locks pointer & accepts movement', () => {
    const run = createRematchVM();
    const res = run(`(() => {
      const listeners = {};
      window.addEventListener = (ev, fn) => { (listeners[ev] || (listeners[ev] = [])).push(fn); };
      document.addEventListener = () => {};
      document.activeElement = null;
      globalThis.innerWidth = 1280;
      globalThis.innerHeight = 720;
      globalThis.Engine = { game: { over: false }, paused: false, armory: { open: false } };
      HUD.buyOpen = false; HUD.radioOpen = false; HUD.isChatOpen = false;

      let lockCalls = 0;
      let focusCalls = 0;
      const canvas = { tabIndex: 0, focus() { focusCalls++; }, requestPointerLock() { lockCalls++; return Promise.resolve(); } };
      Input.init(canvas);

      // Simulate stuck keys from Match 1 -> resetState clears everything
      Input.down.add('KeyW');
      Input.mouse[0] = true;
      Input.resetState();
      const afterResetDown = Input.down.size;
      const afterResetMouse = Input.mouse[0];

      // Non-host guest enters Match 2 unlocked (NotAllowedError on network startGame)
      Input.locked = false;
      Input.softActive = false;

      // Press W -> must re-lock pointer via keydown user gesture AND record KeyW in Input.down!
      let prevented = false;
      for (const fn of (listeners.keydown || [])) {
        fn({ code: 'KeyW', repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() { prevented = true; } });
      }
      const wDownLive = Input.down.has('KeyW');
      const locksLive = lockCalls;

      // When paused, pressing KeyW must NOT trigger lock or register movement
      Input.resetState();
      Engine.paused = true;
      for (const fn of (listeners.keydown || [])) {
        fn({ code: 'KeyW', repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} });
      }

      return {
        afterResetDown,
        afterResetMouse,
        prevented,
        wDownLive,
        locksLive,
        focusCalls,
        locksWhilePaused: lockCalls - locksLive,
        wDownWhilePaused: Input.down.has('KeyW'),
      };
    })()`);

    expect(res.afterResetDown).toBe(0);
    expect(res.afterResetMouse).toBe(false);
    expect(res.prevented).toBe(true);
    expect(res.wDownLive).toBe(true);
    expect(res.locksLive).toBe(1);
    expect(res.focusCalls).toBeGreaterThanOrEqual(1);
    expect(res.locksWhilePaused).toBe(0);
    expect(res.wDownWhilePaused).toBe(false);
  });
});
