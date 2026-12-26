import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeCanvas(w = 64, h = 64) {
  const ctx2d: Record<string, unknown> = {
    canvas: null,
    createImageData: (cw: number, ch: number) => ({
      width: cw,
      height: ch,
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    putImageData: () => {},
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    setLineDash: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    drawImage: () => {},
    fillText: () => {},
    measureText: (t: unknown) => ({ width: String(t).length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const canvas = {
    width: w,
    height: h,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getContext: () => ctx2d,
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus: () => {},
    tabIndex: 0,
  };
  ctx2d.canvas = canvas;
  return canvas;
}

function createSandbox(relScripts: string[], extraGlobals: Record<string, unknown> = {}) {
  const storage = new Map<string, string>();
  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Date,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance: { now: () => Date.now() },
    innerWidth: 1366,
    innerHeight: 768,
    devicePixelRatio: 1,
    Settings: { data: { quality: 'high', motionFx: true, fxWeather: true, radarZoom: 1 } },
    HUD: {
      setPrompt() {},
      setContextTarget() {},
      showPickupToast() {},
      radioToast() {},
      radioStatus() {},
      kill() {},
      update() {},
    },
    Input: { codeFor: () => 'KeyE', bindDown: () => false, isDown: () => false },
    formatKeyCode: () => 'E',
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    sessionStorage: {
      getItem: (k: string) => (storage.has('ss:' + k) ? storage.get('ss:' + k)! : null),
      setItem: (k: string, v: string) => storage.set('ss:' + k, String(v)),
      removeItem: (k: string) => storage.delete('ss:' + k),
    },
    document: {
      createElement: (tag: string) =>
        tag === 'canvas'
          ? makeFakeCanvas()
          : {
              tagName: tag.toUpperCase(),
              style: {},
              dataset: {},
              children: [],
              classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
              appendChild() {},
              prependChild() {},
              remove() {},
              setAttribute() {},
              addEventListener() {},
              querySelectorAll: () => [],
              querySelector: () => null,
            },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      documentElement: { dataset: {}, style: { setProperty() {} } },
      body: { classList: { add() {}, remove() {}, toggle() {} } },
    },
    navigator: { userAgent: 'VitestRW1WorldUtil' },
    location: { search: '', href: 'http://127.0.0.1:5173/sandstorm/index.html', origin: 'http://127.0.0.1:5173' },
    requestAnimationFrame: () => 0,
    ...extraGlobals,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const rel of relScripts) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  return {
    ctx,
    run: <T = unknown>(code: string): T => vm.runInContext(code, ctx) as T,
  };
}

describe('RW1 World/Util Rework — Findings #04, #05, #06, #07, #08, #09, #30', () => {
  it('Finding #04 (Q03): wping separates ammoMag/ammoRes/ammoKnown from matchGen mg across 0/1/30/unknown ammo and snapshots', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/qol-tactics.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/game.js',
    ]);

    const res = run<{
      sentToTeammate: Array<Record<string, unknown>>;
      sentToEnemy: number;
      formattedLocal: string[];
      formattedSnap: string[];
      enemySnapPings: number;
    }>(`
      globalThis.Sound = { has: () => true, play() {} };
      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();

      const hostPlayer = {
        id: 1, pid: 1, name: 'HostCT', team: 'CT', alive: true, remote: false, disconnected: false,
        pos: new THREE.Vector3(0, 0, 0),
        eyePos: (out) => (out || new THREE.Vector3()).set(0, 1.62, 0),
        forward: (out) => (out || new THREE.Vector3()).set(0, 0, -1),
      };
      const mateCT = { id: 2, pid: 2, name: 'MateCT', team: 'CT', alive: true, remote: true, disconnected: false };
      const enemyT = { id: 3, pid: 3, name: 'EnemyT', team: 'T', alive: true, remote: true, disconnected: false };

      const sentToTeammate = [];
      let sentToEnemy = 0;

      const makeDrop = (nid, mag, reserve, ammoKnown, z) => ({
        nid,
        c4: false,
        ammoKnown,
        pos: new THREE.Vector3(0, 0.08, z),
        inst: { id: 'ak47', mag, reserve, def: { id: 'ak47', name: 'AK-47' } },
      });

      const hostGame = Object.assign(Object.create(Game.prototype), {
        world: w,
        time: 12.0,
        client: false,
        matchGen: 1,
        matchId: 'm_q03',
        combatSeq: 0,
        player: hostPlayer,
        actors: [hostPlayer, mateCT, enemyT],
        drops: [
          makeDrop(101, 0, 90, true, -4),
          makeDrop(102, 1, 30, true, -5),
          makeDrop(103, 30, 90, true, -6),
          makeDrop(104, null, null, false, -7),
        ],
        pings: [],
        fires: [],
        mode: { round: 1, bomb: null },
        opts: { weatherPreset: 'default' },
        net: {
          host: true,
          tell(actor, msg) {
            if (actor === mateCT) sentToTeammate.push(msg);
            else if (actor === enemyT) sentToEnemy++;
          },
        },
        encodeDrop: (d) => ({ n: d.nid, w: d.inst.id, p: [d.pos.x, d.pos.y, d.pos.z] }),
      });

      const formattedLocal = [];
      for (const did of [101, 102, 103, 104]) {
        const p = hostGame.pingGroundWeapon(hostPlayer, { dropId: did });
        const fmt = QolTactics.formatWeaponPing(p, hostPlayer.pos);
        formattedLocal.push(fmt.ammoText);
      }

      // Snapshot to CT teammate vs T enemy
      const snapCT = hostGame.worldSnapshot('CT');
      const snapT = hostGame.worldSnapshot('T');

      // Reconnect CT client applies snapshot
      const clientGame = Object.assign(Object.create(Game.prototype), {
        world: w,
        time: 12.5,
        client: true,
        spectatorOnly: false,
        player: { id: 2, team: 'CT', pos: new THREE.Vector3(0, 0, 0) },
        viewTarget: null,
        drops: [],
        pings: [],
        fires: [],
        mode: { round: 1, bomb: null },
        opts: {},
        restoreDrop() {},
      });
      clientGame.applyWorldSnapshot(snapCT);
      const formattedSnap = clientGame.pings.map((p) => QolTactics.formatWeaponPing(p, clientGame.player.pos).ammoText);

      ({
        sentToTeammate,
        sentToEnemy,
        formattedLocal,
        formattedSnap,
        enemySnapPings: snapT.pings.length,
      });
    `);

    expect(res.sentToEnemy).toBe(0);
    expect(res.enemySnapPings).toBe(0);
    expect(res.sentToTeammate).toHaveLength(4);
    for (const msg of res.sentToTeammate) {
      expect(msg.t).toBe('wping');
      // Critical Finding #04: mg MUST NEVER hold magazine ammo!
      expect(msg.mg).toBeUndefined();
    }
    expect(res.sentToTeammate[0]).toMatchObject({ ak: 1, ammoKnown: true, am: 0, ammoMag: 0, ar: 90, ammoRes: 90 });
    expect(res.sentToTeammate[1]).toMatchObject({ ak: 1, ammoKnown: true, am: 1, ammoMag: 1, ar: 30, ammoRes: 30 });
    expect(res.sentToTeammate[2]).toMatchObject({ ak: 1, ammoKnown: true, am: 30, ammoMag: 30, ar: 90, ammoRes: 90 });
    expect(res.sentToTeammate[3]).toMatchObject({ ak: 0, ammoKnown: false, am: null, ammoMag: null, ar: null, ammoRes: null });
    expect(res.formattedLocal).toEqual(['0/90', '1/30', '30/90', '未知']);
    expect(res.formattedSnap).toEqual(['0/90', '1/30', '30/90', '未知']);
  });

  it('Finding #05 (F02): cracked glass st=1 stays solid/LOS-blocking across reconnect sync, shatters ONCE at st=2, and resets cleanly on next round', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/game.js',
    ]);

    const res = run<{
      afterSyncSt1: { stage: number; broken: boolean; disabled: boolean; crackedVis: boolean; brokenVis: boolean; losBlocked: boolean };
      afterSnapMixed: { g1Stage: number; g1Disabled: boolean; g2Stage: number; g2Disabled: boolean };
      shatterCountAfterHit2: number;
      shatterCountAfterHit3: number;
      losOpenAfterShatter: boolean;
      afterReset: { stage: number; broken: boolean; disabled: boolean; crackedVis: boolean; brokenVis: boolean; losBlocked: boolean };
    }>(`
      const makeGlassWorld = () => {
        const w = new World(-24, 24, 4);
        w.add(-20, -1, -20, 20, 0, 20, 'concrete');
        const g1Mesh = new THREE.Group();
        const g1Crack = new THREE.Group(); g1Crack.visible = false;
        const g1Broken = new THREE.Group(); g1Broken.visible = false;
        w.addBreakable({ id: 'glass_a', min: [0, 0.02, 4.95], max: [2, 2.2, 5.05], hp: 40, kind: 'glass', mesh: g1Mesh, crackedMesh: g1Crack, brokenMesh: g1Broken });
        w.addBreakable({ id: 'glass_b', min: [4, 0.02, 4.95], max: [6, 2.2, 5.05], hp: 40, kind: 'glass' });
        w.build();
        return { w, g1Mesh, g1Crack, g1Broken };
      };

      // 1) Direct syncBreakableStages with { id, st: 1 } (DO / net payload format)
      const c1 = makeGlassWorld();
      c1.w.mergeBreakableStages([{ id: 'glass_a', st: 1 }], 1, false);
      const br1 = c1.w.getBreakable('glass_a');
      const afterSyncSt1 = {
        stage: br1.stage,
        broken: br1.broken,
        disabled: br1.box.disabled,
        crackedVis: c1.g1Crack.visible,
        brokenVis: c1.g1Broken.visible,
        losBlocked: !c1.w.clear(1, 1.2, 2, 1, 1.2, 8),
      };

      // 2) Full Game.applyWorldSnapshot where glass_a is cracked (st=1) and glass_b is shattered (st=2)
      const c2 = makeGlassWorld();
      let shatterCount = 0;
      c2.w.onBreakableShatter = () => { shatterCount++; };
      const gClient = Object.assign(Object.create(Game.prototype), {
        world: c2.w,
        time: 10,
        client: true,
        drops: [],
        pings: [],
        fires: [],
        mode: { round: 1, bomb: null },
        opts: {},
      });
      // Even if a legacy broken array accidentally includes glass_a, breakableStages wins for st=1!
      gClient.applyWorldSnapshot({
        round: 1,
        breakableStages: [{ id: 'glass_a', st: 1 }, { id: 'glass_b', st: 2 }],
        broken: ['glass_a', 'glass_b'],
      });
      const brA = c2.w.getBreakable('glass_a');
      const brB = c2.w.getBreakable('glass_b');
      const afterSnapMixed = {
        g1Stage: brA.stage,
        g1Disabled: brA.box.disabled,
        g2Stage: brB.stage,
        g2Disabled: brB.box.disabled,
      };

      // 3) Subsequent damage on cracked glass_a shatters ONCE
      c2.w.damageBreakable('glass_a', 30, { x: 1, y: 1.2, z: 5 }, { x: 0, y: 0, z: -1 });
      const shatterCountAfterHit2 = shatterCount;
      const losOpenAfterShatter = c2.w.clear(1, 1.2, 2, 1, 1.2, 8);
      // Repeated damage after shattered must NOT shatter a second time
      c2.w.damageBreakable('glass_a', 30, { x: 1, y: 1.2, z: 5 }, { x: 0, y: 0, z: -1 });
      const shatterCountAfterHit3 = shatterCount;

      // 4) Next round reset cleanly restores stage 0, solid collision, no residue
      c2.w.resetBreakables(2);
      const afterReset = {
        stage: brA.stage,
        broken: brA.broken,
        disabled: brA.box.disabled,
        crackedVis: c2.g1Crack.visible,
        brokenVis: c2.g1Broken.visible,
        losBlocked: !c2.w.clear(1, 1.2, 2, 1, 1.2, 8),
      };

      ({ afterSyncSt1, afterSnapMixed, shatterCountAfterHit2, shatterCountAfterHit3, losOpenAfterShatter, afterReset });
    `);

    expect(res.afterSyncSt1).toEqual({
      stage: 1,
      broken: false,
      disabled: false,
      crackedVis: true,
      brokenVis: false,
      losBlocked: true,
    });
    expect(res.afterSnapMixed).toEqual({
      g1Stage: 1,
      g1Disabled: false,
      g2Stage: 2,
      g2Disabled: true,
    });
    expect(res.shatterCountAfterHit2).toBe(1);
    expect(res.shatterCountAfterHit3).toBe(1);
    expect(res.losOpenAfterShatter).toBe(true);
    expect(res.afterReset).toEqual({
      stage: 0,
      broken: false,
      disabled: false,
      crackedVis: false,
      brokenVis: false,
      losBlocked: true,
    });
  });

  it('Finding #06 (F03): Host handleDoorInteractRequest enforces 2.8m/LOS/doorId/C4/pickup priority and remote emitAudio plays ONCE', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/game.js',
    ]);

    const res = run<{
      okToggle: { ok: boolean; changed: boolean; isOpen: boolean };
      outOfRange: { ok: boolean; rejected: boolean; reason: string };
      turnedAway: { ok: boolean; rejected: boolean; reason: string };
      wallOccluded: { ok: boolean; rejected: boolean; reason: string };
      wrongDoorId: { ok: boolean; rejected: boolean; reason: string };
      priorityBomb: { ok: boolean; rejected: boolean; reason: string };
      priorityPickup: { ok: boolean; rejected: boolean; reason: string };
      hostAudioPlays: string[];
      hostNetEmits: Array<Record<string, unknown>>;
      remoteAudioPlays: string[];
      remoteNetEmits: number;
      fallbackAudioPlays: string[];
    }>(`
      const playedHost = [];
      const playedRemote = [];
      const playedFallback = [];

      const wHost = new World(-24, 24, 4);
      wHost.add(-20, -1, -20, 20, 0, 20, 'concrete');
      // Solid wall at x = 8 blocking door_walled at x = 10
      wHost.add(7.8, 0, -2, 8.2, 3, 2, 'concrete');
      wHost.addDoor({ id: 'door_main', hinge: [-0.8, 0, 0], closedDir: [1, 0], width: 1.6, height: 2.36 });
      wHost.addDoor({ id: 'door_walled', hinge: [10, 0, -0.8], closedDir: [0, 1], width: 1.6, height: 2.36 });
      wHost.build();

      globalThis.Sound = {
        has: (name) => name === 'door_open' || name === 'door_close',
        playAt(name) { playedFallback.push(name); },
        play(name) { playedFallback.push(name); },
      };

      const hostNetEmits = [];
      const hostGame = Object.assign(Object.create(Game.prototype), {
        world: wHost,
        time: 5.0,
        client: false,
        camera: { position: new THREE.Vector3(0, 1.6, 2) },
        actors: [],
        drops: [],
        mode: { id: 'comp', round: 2, phase: 'live', bomb: null },
        mut: {},
        map: { inSite: () => null },
        net: { host: true },
        emit(ev) { hostNetEmits.push(ev); },
        playAt(name) { playedHost.push(name); },
      });
      // Wire the exact onDoorToggle handler from Game constructor semantics
      wHost.onDoorToggle = (door, _actorPos, opts) => {
        const sndName = door.isOpen ? 'door_open' : 'door_close';
        hostGame.playAt(sndName, door.center, { net: false });
        if (!(opts && opts.fromNet) && hostGame.net && hostGame.net.host) {
          const rd = hostGame._currentRound();
          hostGame.emit({ t: 'door', id: door.id, o: door.isOpen ? 1 : 0, d: door.openDir || 1, r: door.rev || 0, rd, round: rd });
        }
      };

      const makeActor = (x, z, yaw, overrides = {}) => Object.assign({
        id: 2, alive: true, disconnected: false, onGround: true, team: 'CT',
        planting: false, defusing: false, isZombie: false, canBecomeHero: false,
        pos: new THREE.Vector3(x, 0, z),
        yaw, pitch: 0,
        inv: { primary: null, secondary: null, c4: false },
        eyePos(out) { return (out || new THREE.Vector3()).set(this.pos.x, this.pos.y + 1.62, this.pos.z); },
        forward(out) { return (out || new THREE.Vector3()).set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); },
      }, overrides);

      // 1) Valid interact: standing at (0, 1.5) looking at door_main (yaw=0 -> -Z)
      const actorOk = makeActor(0, 1.5, 0);
      const okToggle = hostGame.handleDoorInteractRequest(actorOk, 'door_main');

      // 2) Out of range (> 2.8m)
      const outOfRange = hostGame.handleDoorInteractRequest(makeActor(0, 4.2, 0), 'door_main');

      // 3) Turned away (yaw = PI -> +Z away from door)
      const turnedAway = hostGame.handleDoorInteractRequest(makeActor(0, 1.5, Math.PI), 'door_main');

      // 4) Occluded by solid wall at x = 8
      const wallOccluded = hostGame.handleDoorInteractRequest(makeActor(7.2, 0, -Math.PI / 2), 'door_walled');

      // 5) Wrong doorId while facing door_main
      const wrongDoorId = hostGame.handleDoorInteractRequest(makeActor(0, 1.5, 0), 'door_walled');

      // 6) Higher-priority action: planting/defusing C4
      const priorityBomb = hostGame.handleDoorInteractRequest(makeActor(0, 1.5, 0, { defusing: true }), 'door_main');

      // 7) Higher-priority action: eligible gun pickup within reach
      hostGame.drops.push({
        nid: 77, c4: false, pos: new THREE.Vector3(0, 0.05, 1.2),
        inst: { id: 'm4a1', def: { id: 'm4a1', slot: 1, type: 'rifle' } },
      });
      const priorityPickup = hostGame.handleDoorInteractRequest(makeActor(0, 1.5, 0), 'door_main');
      hostGame.drops.length = 0;

      // 8) Remote client applyDoorStates with emitAudio: true plays ONCE, ignores duplicate rev, and plays door_close on close
      const wRemote = new World(-24, 24, 4);
      wRemote.add(-20, -1, -20, 20, 0, 20, 'concrete');
      wRemote.addDoor({ id: 'door_main', hinge: [-0.8, 0, 0], closedDir: [1, 0], width: 1.6, height: 2.36 });
      wRemote.build();
      let remoteNetEmits = 0;
      wRemote.onDoorToggle = (door, _ap, opts) => {
        playedRemote.push(door.isOpen ? 'door_open' : 'door_close');
        if (!(opts && opts.fromNet)) remoteNetEmits++;
      };
      wRemote.applyDoorStates([{ id: 'door_main', isOpen: true, openDir: 1, rev: 1 }], { emitAudio: true, round: 2 });
      // Duplicate packet (e.g. WS + P2P) must NOT replay audio!
      wRemote.applyDoorStates([{ id: 'door_main', isOpen: true, openDir: 1, rev: 1 }], { emitAudio: true, round: 2 });
      // Close event plays door_close ONCE
      wRemote.applyDoorStates([{ id: 'door_main', isOpen: false, openDir: 1, rev: 2 }], { emitAudio: true, round: 2 });
      // Silent reconnect snapshot must play ZERO sounds
      wRemote.applyDoorStates([{ id: 'door_main', isOpen: true, openDir: 1, rev: 3 }], { immediate: true, round: 2 });

      // 9) Standalone fallback audio when world.onDoorToggle is unset
      const wPlain = new World(-24, 24, 4);
      wPlain.addDoor({ id: 'door_main', hinge: [-0.8, 0, 0], closedDir: [1, 0], width: 1.6, height: 2.36 });
      wPlain.build();
      wPlain.applyDoorStates([{ id: 'door_main', isOpen: true, openDir: 1, rev: 1 }], { emitAudio: true });

      ({
        okToggle: { ok: okToggle.ok, changed: okToggle.changed, isOpen: okToggle.isOpen },
        outOfRange,
        turnedAway,
        wallOccluded,
        wrongDoorId,
        priorityBomb,
        priorityPickup,
        hostAudioPlays: playedHost,
        hostNetEmits,
        remoteAudioPlays: playedRemote,
        remoteNetEmits,
        fallbackAudioPlays: playedFallback,
      });
    `);

    expect(res.okToggle).toEqual({ ok: true, changed: true, isOpen: true });
    expect(res.outOfRange).toMatchObject({ ok: false, rejected: true, reason: 'no_door_in_range' });
    expect(res.turnedAway).toMatchObject({ ok: false, rejected: true, reason: 'no_door_in_range' });
    expect(res.wallOccluded).toMatchObject({ ok: false, rejected: true, reason: 'no_door_in_range' });
    expect(res.wrongDoorId).toMatchObject({ ok: false, rejected: true, reason: 'door_mismatch' });
    expect(res.priorityBomb).toMatchObject({ ok: false, rejected: true, reason: 'priority_bomb' });
    expect(res.priorityPickup).toMatchObject({ ok: false, rejected: true, reason: 'priority_pickup' });
    expect(res.hostAudioPlays).toEqual(['door_open']);
    expect(res.hostNetEmits).toHaveLength(1);
    expect(res.hostNetEmits[0]).toMatchObject({ t: 'door', id: 'door_main', o: 1, r: 1, rd: 2, round: 2 });
    expect(res.remoteAudioPlays).toEqual(['door_open', 'door_close']);
    expect(res.remoteNetEmits).toBe(0);
    expect(res.fallbackAudioPlays).toEqual(['door_open']);
  });

  it('Finding #07 (F03/F05/F07): round epoch guards block stale cross-round door/prop/fire/ext/smoke_disrupt events while supporting legacy round==null', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
    ]);

    const res = run<{
      doorStaleApplied: number;
      doorAfterStaleOpen: boolean;
      doorCurrentApplied: number;
      doorAfterCurrentOpen: boolean;
      doorLegacyApplied: number;
      propStaleApplied: number;
      propPosAfterStaleX: number;
      propCurrentApplied: number;
      propPosAfterCurrentX: number;
      propLegacyApplied: number;
      staleFirePatch: boolean;
      currentFirePatch: boolean;
      staleExtCells: number;
      staleDisruptCount: number;
    }>(`
      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      const door = w.addDoor({ id: 'd_ep', hinge: [-0.8, 0, 0], closedDir: [1, 0], width: 1.6, height: 2.36 });
      const barrel = w.addMicroProp({ id: 'b_ep', kind: 'cover', propType: 'barrel', pos: [4, 0, 0] });
      w.build();

      // Round 1 -> Round 2 transition resets rev=0 and advances epoch to round 2
      w.resetDoors(2);
      w.resetMicroProps(2);
      VolumetricUtil.clearAll();
      VolumetricUtil.beginRound(2);

      // Stale Round-1 door event with rev=1 (which exceeds round-2 rev=0!) MUST be rejected
      const doorStaleApplied = w.applyDoorStates([{ id: 'd_ep', isOpen: true, openDir: 1, rev: 1, round: 1 }], { round: 1 });
      const doorAfterStaleOpen = door.isOpen;

      // Current Round-2 door event applies
      const doorCurrentApplied = w.applyDoorStates([{ id: 'd_ep', isOpen: true, openDir: 1, rev: 1, round: 2 }], { round: 2 });
      const doorAfterCurrentOpen = door.isOpen;

      // Legacy door packet with round == null still works when rev advances
      const doorLegacyApplied = w.applyDoorStates([{ id: 'd_ep', isOpen: false, openDir: 1, rev: 2 }]);

      // Stale Round-1 prop event MUST be rejected
      const propStaleApplied = w.applyPropStates([{ id: 'b_ep', pos: [7.5, 0, 0], rot: [0, 0, 0], vel: [0, 0, 0], tipped: true, rev: 3, round: 1 }], { round: 1 });
      const propPosAfterStaleX = barrel.pos.x;

      // Current Round-2 prop event applies
      const propCurrentApplied = w.applyPropStates([{ id: 'b_ep', pos: [5.2, 0, 0], rot: [0, 0, 0], vel: [0, 0, 0], tipped: false, rev: 1, round: 2 }], { round: 2 });
      const propPosAfterCurrentX = barrel.pos.x;

      // Legacy prop packet with round == null still applies when rev >= current
      const propLegacyApplied = w.applyPropStates([{ id: 'b_ep', pos: [5.6, 0, 0], rot: [0, 0, 0], vel: [0, 0, 0], tipped: false, rev: 2 }]);

      // VolumetricUtil round-epoch guard on fire, extinguish, and smoke_disrupt
      const staleFire = VolumetricUtil.createFirePatch({ id: 'f_old', pos: { x: 0, y: 0, z: 0 }, createdAt: 1, life: 7.5, round: 1 });
      const currentFire = VolumetricUtil.createFirePatch({ id: 'f_cur', pos: { x: 0, y: 0, z: 0 }, createdAt: 10, life: 7.5, round: 2 });
      const staleExt = VolumetricUtil.extinguishFireBySmoke({ x: 0, y: 0, z: 0 }, 4.5, w, { round: 1 });
      VolumetricUtil.createSmokeVolume({ id: 's_cur', pos: { x: 0, y: 0, z: 0 }, createdAt: 10, life: 18, maxR: 3.6 });
      const staleDis = VolumetricUtil.applyExplosionDisruption({ smokeId: 's_cur', pos: { x: 0, y: 1, z: 0 }, radius: 4.8, now: 12, openAt: 12, round: 1 });

      ({
        doorStaleApplied,
        doorAfterStaleOpen,
        doorCurrentApplied,
        doorAfterCurrentOpen,
        doorLegacyApplied,
        propStaleApplied,
        propPosAfterStaleX,
        propCurrentApplied,
        propPosAfterCurrentX,
        propLegacyApplied,
        staleFirePatch: !!staleFire,
        currentFirePatch: !!currentFire,
        staleExtCells: staleExt.totalExtinguishedCells,
        staleDisruptCount: staleDis.length,
      });
    `);

    expect(res.doorStaleApplied).toBe(0);
    expect(res.doorAfterStaleOpen).toBe(false);
    expect(res.doorCurrentApplied).toBe(1);
    expect(res.doorAfterCurrentOpen).toBe(true);
    expect(res.doorLegacyApplied).toBe(1);
    expect(res.propStaleApplied).toBe(0);
    expect(res.propPosAfterStaleX).toBe(4);
    expect(res.propCurrentApplied).toBe(1);
    expect(res.propPosAfterCurrentX).toBeCloseTo(5.2, 2);
    expect(res.propLegacyApplied).toBe(1);
    expect(res.staleFirePatch).toBe(false);
    expect(res.currentFirePatch).toBe(true);
    expect(res.staleExtCells).toBe(0);
    expect(res.staleDisruptCount).toBe(0);
  });

  it('Finding #08 (F06): reconnect age-5s smoke spawns full opaque core puffs identically at T0/T2/T3, HE clears & refills visual puffs in sync with VolumetricUtil & BotBrain across mismatched clocks', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/adaptive-gfx.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
      'js/effects.js',
      'js/bot.js',
      'js/game.js',
    ]);

    const res = run<{
      tierCoreCounts: { T0: number; T2: number; T3: number };
      tierVisibleCounts: { T0: number; T2: number; T3: number };
      tierAvgAlpha: { T0: number; T2: number; T3: number };
      mismatchedClockBlockedPreHe: boolean;
      mismatchedClockBotSeesPreHe: boolean;
      hePeak: {
        losBlockedHost: boolean;
        losBlockedClient: boolean;
        botSeesClient: boolean;
        visibleCoreInside: number;
        clearedCoreInside: number;
      };
      heRefill: {
        losBlockedHost: boolean;
        losBlockedClient: boolean;
        botSeesClient: boolean;
        visibleCoreInside: number;
        clearedCoreInside: number;
      };
    }>(`
      const t = new THREE.Texture();
      globalThis.Tex = { sprites: { atlas: t, hole: t, blood: t, scorch: t, slashMark: t, tracer: t, flash: t, ring: t } };
      globalThis.Sound = { has: () => true, play() {} };

      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();

      const cam = new THREE.PerspectiveCamera();
      cam.position.set(0, 1.6, 8);
      const lineA = new THREE.Vector3(-6, 1.2, 0);
      const lineB = new THREE.Vector3(6, 1.2, 0);

      // 1) Compare T0 (decorScale=1.0), T2 (0.25), T3 (0.20) on reconnect age=5.0s smoke!
      const runReconnectAtTier = (decorScale) => {
        const sc = new THREE.Scene();
        VolumetricUtil.clearAll();
        Effects.init(sc, w);
        globalThis.AdaptiveGfx = { getDecorScale: () => decorScale };

        // Host threw smoke at t=100, snapshot taken at t=105 (age = 5.0s > 2.4s)
        VolumetricUtil.createSmokeVolume({ id: 'smk_t', pos: { x: 0, y: 0, z: 0 }, createdAt: 100, life: 18, maxR: 3.6, world: w });
        const snapSmokes = VolumetricUtil.exportSmokeSnapshots(105.0);

        // Reconnect client with clean Effects + different clock origin (client.time = 12.0)
        VolumetricUtil.clearAll();
        Effects.clearRound();
        const gClient = Object.assign(Object.create(Game.prototype), {
          world: w, time: 12.0, client: true, drops: [], pings: [], fires: [], mode: { round: 1, bomb: null }, opts: {},
        });
        gClient.applyWorldSnapshot({ round: 1, smokes: snapSmokes });
        Effects.update(0.016, cam, 12.016);
        return Effects.getSmokeVisualStats('smk_t');
      };

      const stT0 = runReconnectAtTier(1.0);
      const stT2 = runReconnectAtTier(0.25);
      const stT3 = runReconnectAtTier(0.20);

      // 2) Full HE dispersion & refill visual-vs-LOS-vs-Bot parity across mismatched clocks (Host=105 vs Client=20)
      const sc2 = new THREE.Scene();
      VolumetricUtil.clearAll();
      Effects.init(sc2, w);
      globalThis.AdaptiveGfx = { getDecorScale: () => 0.20 }; // worst-case T3!

      // Host spawns smoke at 100, HE detonates at 106.0 (peakDur=1.45, refillDur=1.25)
      VolumetricUtil.createSmokeVolume({ id: 'smk_he_vis', pos: { x: 0, y: 0, z: 0 }, createdAt: 100, life: 18, maxR: 3.6, world: w });
      const snapPreHe = VolumetricUtil.exportSmokeSnapshots(105.5);

      VolumetricUtil.applyExplosionDisruption({
        smokeId: 'smk_he_vis',
        pos: { x: 0, y: 1.0, z: 0 },
        radius: 5.0,
        now: 106.0,
        openAt: 106.0,
        peakDur: 1.45,
        refillDur: 1.25,
      });
      const losBlockedHostPeak = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 106.5);
      const losBlockedHostRefill = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 109.2);
      const snapDuringPeak = VolumetricUtil.exportSmokeSnapshots(106.5);

      // Client reconnects PRE-HE at local clock 19.0
      VolumetricUtil.clearAll();
      Effects.clearRound();
      const botActor = {
        id: 1, name: 'Bot1', team: 'CT', alive: true, isBot: true, blind: 0,
        pos: new THREE.Vector3(-6, 0, 0), vel: new THREE.Vector3(), yaw: -Math.PI / 2, pitch: 0,
        onGround: true, sliding: false, scoped: 0, reloading: false, ducked: false,
        cmd: {}, inv: { nades: {} }, def: { type: 'rifle', speed: 6, auto: true, damage: 30 },
        weapon: { mag: 30, reserve: 90, def: { mag: 30 } },
        eyePos: (out) => (out || new THREE.Vector3()).set(-6, 1.2, 0),
        forward: (out) => (out || new THREE.Vector3()).set(1, 0, 0),
        hspeed: () => 0, hullH: () => 1.8288,
      };
      const enemyActor = {
        id: 2, name: 'Enemy1', team: 'T', alive: true, isBot: false, ducked: false,
        pos: new THREE.Vector3(6, 0, 0), vel: new THREE.Vector3(), hspeed: () => 0,
      };
      const gClient2 = Object.assign(Object.create(Game.prototype), {
        world: w, time: 19.0, client: true, drops: [], pings: [], fires: [],
        mode: { id: 'tdm', round: 1, bomb: null }, opts: {},
        actors: [botActor, enemyActor], map: {},
        nav: { findPath: () => [], heightAt: () => 0 },
        aimPoint: (e, _p, out) => (out || new THREE.Vector3()).set(e.pos.x, 1.2, e.pos.z),
        teammateInLine: () => false,
      });
      const brain = new BotBrain(botActor, gClient2, 'hard');

      gClient2.applyWorldSnapshot({ round: 1, smokes: snapPreHe });
      Effects.update(0.016, cam, 19.016);
      const mismatchedClockBlockedPreHe = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, gClient2.time);
      brain.think();
      const mismatchedClockBotSeesPreHe = brain.targetVisible;

      // Now import the HE-peak snapshot at client clock 20.0 (equivalent to Host 106.5!)
      gClient2.time = 20.0;
      gClient2.applyWorldSnapshot({ round: 1, smokes: snapDuringPeak });
      Effects.update(0.016, cam, 20.0);
      const peakStats = Effects.getSmokeVisualStats('smk_he_vis', { x: 0, y: 1.0, z: 0, radius: 5.0 });
      const losBlockedClientPeak = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, gClient2.time);
      brain.think();
      const botSeesClientPeak = brain.targetVisible;

      // Advance client clock by +2.7s to 22.7 (equivalent to Host 109.2, after peak+refill complete!)
      gClient2.time = 22.7;
      Effects.update(0.016, cam, 22.7);
      const refillStats = Effects.getSmokeVisualStats('smk_he_vis', { x: 0, y: 1.0, z: 0, radius: 5.0 });
      const losBlockedClientRefill = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, gClient2.time);
      brain.think();
      const botSeesClientRefill = brain.targetVisible;

      ({
        tierCoreCounts: { T0: stT0.corePuffs, T2: stT2.corePuffs, T3: stT3.corePuffs },
        tierVisibleCounts: { T0: stT0.visibleCorePuffs, T2: stT2.visibleCorePuffs, T3: stT3.visibleCorePuffs },
        tierAvgAlpha: { T0: stT0.avgCoreAlpha, T2: stT2.avgCoreAlpha, T3: stT3.avgCoreAlpha },
        mismatchedClockBlockedPreHe,
        mismatchedClockBotSeesPreHe,
        hePeak: {
          losBlockedHost: losBlockedHostPeak,
          losBlockedClient: losBlockedClientPeak,
          botSeesClient: botSeesClientPeak,
          visibleCoreInside: peakStats.visibleCoreInside,
          clearedCoreInside: peakStats.clearedCoreInside,
        },
        heRefill: {
          losBlockedHost: losBlockedHostRefill,
          losBlockedClient: losBlockedClientRefill,
          botSeesClient: botSeesClientRefill,
          visibleCoreInside: refillStats.visibleCoreInside,
          clearedCoreInside: refillStats.clearedCoreInside,
        },
      });
    `);

    // 8a & 8b: Reconnect age-5s smoke has full core puffs & T0 == T2 == T3 parity
    expect(res.tierCoreCounts.T0).toBeGreaterThanOrEqual(96);
    expect(res.tierCoreCounts.T2).toBe(res.tierCoreCounts.T0);
    expect(res.tierCoreCounts.T3).toBe(res.tierCoreCounts.T0);
    expect(res.tierVisibleCounts.T0).toBe(res.tierCoreCounts.T0);
    expect(res.tierVisibleCounts.T2).toBe(res.tierCoreCounts.T2);
    expect(res.tierVisibleCounts.T3).toBe(res.tierCoreCounts.T3);
    expect(res.tierAvgAlpha.T0).toBeGreaterThan(0.7);
    expect(res.tierAvgAlpha.T3).toBeGreaterThan(0.7);

    // 8c: Mismatched clock + HE peak visual clearing + refill + BotBrain parity
    expect(res.mismatchedClockBlockedPreHe).toBe(true);
    expect(res.mismatchedClockBotSeesPreHe).toBe(false);
    expect(res.hePeak.losBlockedHost).toBe(false);
    expect(res.hePeak.losBlockedClient).toBe(false);
    expect(res.hePeak.botSeesClient).toBe(true);
    expect(res.hePeak.visibleCoreInside).toBe(0);
    expect(res.hePeak.clearedCoreInside).toBeGreaterThan(40);
    expect(res.heRefill.losBlockedHost).toBe(true);
    expect(res.heRefill.losBlockedClient).toBe(true);
    expect(res.heRefill.botSeesClient).toBe(false);
    expect(res.heRefill.visibleCoreInside).toBeGreaterThan(40);
    expect(res.heRefill.clearedCoreInside).toBe(0);
  });

  it('Finding #09 (F07): reconnect fire at age 0s, 4s, and 7s preserves exact remaining visual & damage duration and partial extinguish cells', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
      'js/effects.js',
      'js/game.js',
    ]);

    const res = run<{
      age0: { aliveEarly: boolean; aliveNearEnd: boolean; expiredAfter: boolean };
      age4: { aliveAfter1Frame: boolean; aliveAt34: boolean; damageAliveAt34: boolean; expiredAt36: boolean; damageExpiredAt36: boolean };
      age7: { aliveAt04: boolean; expiredAt06: boolean };
      partial: { burnsSmokeSide: boolean; burnsDrySide: boolean; visualActive: boolean; remainingCells: number };
    }>(`
      const t = new THREE.Texture();
      globalThis.Tex = { sprites: { atlas: t, hole: t, blood: t, scorch: t, slashMark: t, tracer: t, flash: t, ring: t } };
      globalThis.Sound = { has: () => true, play() {} };
      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();
      const cam = new THREE.PerspectiveCamera();
      cam.position.set(0, 1.6, 8);

      const testAge = (ageSec, clientClock) => {
        const sc = new THREE.Scene();
        VolumetricUtil.clearAll();
        Effects.init(sc, w);
        VolumetricUtil.createFirePatch({ id: 'f_' + ageSec, pos: { x: 0, y: 0, z: 0 }, createdAt: 100 - ageSec, life: 7.5, maxR: 3.3, world: w });
        const snapFires = VolumetricUtil.exportFireSnapshots(100);

        VolumetricUtil.clearAll();
        Effects.clearRound();
        const gClient = Object.assign(Object.create(Game.prototype), {
          world: w, time: clientClock, client: true, drops: [], pings: [], fires: [], actors: [],
          mode: { round: 1, bomb: null }, opts: {}, playAt() {},
        });
        gClient.applyWorldSnapshot({ round: 1, fires: snapFires });
        return { gClient, fx: Effects.fires[0], df: gClient.fires[0] };
      };

      // Age 0s (full 7.5s remaining)
      const r0 = testAge(0, 5.0);
      Effects.update(0.1, cam, 5.1);
      r0.gClient.updateFires(0.1);
      const age0Early = Effects.fires.length === 1 && r0.gClient.fires.length === 1;
      for (let i = 0; i < 73; i++) { Effects.update(0.1, cam); r0.gClient.updateFires(0.1); }
      const age0NearEnd = Effects.fires.length === 1 && r0.gClient.fires.length === 1;
      Effects.update(0.2, cam); r0.gClient.updateFires(0.2);
      const age0Expired = Effects.fires.length === 0 && r0.gClient.fires.length === 0;

      // Age 4.0s (exact 3.5s remaining, mismatched client clock = 12.0)
      const r4 = testAge(4.0, 12.0);
      Effects.update(0.016, cam, 12.016);
      r4.gClient.updateFires(0.016);
      const aliveAfter1Frame = Effects.fires.length === 1 && r4.fx.active === true;
      for (let i = 0; i < 33; i++) { Effects.update(0.1, cam); r4.gClient.updateFires(0.1); }
      // elapsed = 4.0 + 3.316 = 7.316 < 7.5
      const aliveAt34 = Effects.fires.length === 1;
      const damageAliveAt34 = r4.gClient.fires.length === 1;
      Effects.update(0.25, cam); r4.gClient.updateFires(0.25);
      // elapsed = 7.566 >= 7.5
      const expiredAt36 = Effects.fires.length === 0;
      const damageExpiredAt36 = r4.gClient.fires.length === 0;

      // Age 7.0s (near expiry, 0.5s remaining)
      const r7 = testAge(7.0, 2.0);
      for (let i = 0; i < 4; i++) { Effects.update(0.1, cam); r7.gClient.updateFires(0.1); }
      const age7At04 = Effects.fires.length === 1 && r7.gClient.fires.length === 1;
      Effects.update(0.2, cam); r7.gClient.updateFires(0.2);
      const age7Expired = Effects.fires.length === 0 && r7.gClient.fires.length === 0;

      // Partially smoke-extinguished fire preserved across reconnect
      const scP = new THREE.Scene();
      VolumetricUtil.clearAll();
      Effects.init(scP, w);
      VolumetricUtil.createFirePatch({ id: 'f_part', pos: { x: 0, y: 0, z: 0 }, createdAt: 10, life: 7.5, maxR: 3.2, world: w });
      VolumetricUtil.extinguishFireBySmoke({ x: 3.6, y: 0, z: 0 }, 2.4, w);
      const snapPart = VolumetricUtil.exportFireSnapshots(13.0);

      VolumetricUtil.clearAll();
      Effects.clearRound();
      const gPart = Object.assign(Object.create(Game.prototype), {
        world: w, time: 30.0, client: true, drops: [], pings: [], fires: [], actors: [],
        mode: { round: 1, bomb: null }, opts: {}, playAt() {},
      });
      gPart.applyWorldSnapshot({ round: 1, fires: snapPart });
      Effects.update(0.05, cam, 30.05);
      const restoredPatch = VolumetricUtil.getFires()[0];
      const partial = {
        burnsSmokeSide: VolumetricUtil.isActorInFire(restoredPatch, { x: 2.5, y: 0, z: 0 }, w),
        burnsDrySide: VolumetricUtil.isActorInFire(restoredPatch, { x: -2.0, y: 0, z: 0 }, w),
        visualActive: Effects.fires.length === 1 && Effects.fires[0].active === true,
        remainingCells: restoredPatch.cells.filter((c) => c.active).length,
      };

      ({
        age0: { aliveEarly: age0Early, aliveNearEnd: age0NearEnd, expiredAfter: age0Expired },
        age4: { aliveAfter1Frame, aliveAt34, damageAliveAt34, expiredAt36, damageExpiredAt36 },
        age7: { aliveAt04: age7At04, expiredAt06: age7Expired },
        partial,
      });
    `);

    expect(res.age0).toEqual({ aliveEarly: true, aliveNearEnd: true, expiredAfter: true });
    expect(res.age4).toEqual({
      aliveAfter1Frame: true,
      aliveAt34: true,
      damageAliveAt34: true,
      expiredAt36: true,
      damageExpiredAt36: true,
    });
    expect(res.age7).toEqual({ aliveAt04: true, expiredAt06: true });
    expect(res.partial.burnsSmokeSide).toBe(false);
    expect(res.partial.burnsDrySide).toBe(true);
    expect(res.partial.visualActive).toBe(true);
    expect(res.partial.remainingCells).toBeGreaterThan(0);
  });

  it('Finding #30 (F05): micro-prop front-surface raycast hits 5m/r=0.30/maxDist=4.85 barrel, respects impulse scaling, rejects occluded shots, and prevents client double-push', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/game.js',
    ]);

    const res = run<{
      frontalHit: boolean;
      frontalT: number;
      obliqueHit: boolean;
      occludedHit: boolean;
      vxPistolImp: number;
      vxSniperImp: number;
      powerEqualsImpulse: boolean;
      hostCoverVelX: number;
      hostEmittedProps: number;
      clientCoverVelX: number;
      clientDecorVelX: number;
      clientExplosionCoverVelX: number;
      clientExplosionDecorVelX: number;
    }>(`
      globalThis.Sound = { has: () => true, play() {} };
      globalThis.Effects = { impact() {}, tracer() {}, blood() {}, smokeBlocks: () => false };

      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      const barrel = w.addMicroProp({ id: 'barrel_5m', kind: 'cover', propType: 'barrel', pos: [5.0, 0, 0], radius: 0.30, height: 0.90 });
      w.build();

      // 1) Exact audit repro: frontal shot on center 5.0m, r=0.30m (front face 4.70m), maxDist=4.85m
      const fHit = w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0, dx: 1, dy: 0, dz: 0, maxDist: 4.85, impulse: 6 });
      const frontalHit = !!fHit && fHit.propId === 'barrel_5m';
      const frontalT = fHit ? fHit.t : -1;

      // Reset barrel for oblique grazing shot (z = 0.25 within r = 0.30)
      w.resetMicroProps(0);
      const oHit = w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0.25, dx: 1, dy: 0, dz: 0, maxDist: 4.85, impulse: 6 });
      const obliqueHit = !!oHit && oHit.propId === 'barrel_5m';

      // Occluded shot (wall at x = 4.5 -> maxDist = 4.52 < front 4.70) MUST reject
      w.resetMicroProps(0);
      const occHit = w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0, dx: 1, dy: 0, dz: 0, maxDist: 4.52, impulse: 6 });
      const occludedHit = !!occHit;

      // 2) Impulse parameter scaling parity (pistol vs sniper) & impulse == power
      w.resetMicroProps(0);
      w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0, dx: 1, dy: 0, dz: 0, maxDist: 4.85, impulse: 3 });
      const vxPistolImp = barrel.vel.x;
      w.resetMicroProps(0);
      w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0, dx: 1, dy: 0, dz: 0, maxDist: 4.85, impulse: 18 });
      const vxSniperImp = barrel.vel.x;
      w.resetMicroProps(0);
      w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0, dx: 1, dy: 0, dz: 0, maxDist: 4.85, power: 12 });
      const vxByPower = barrel.vel.x;
      w.resetMicroProps(0);
      w.onBulletHitProp({ ox: 0, oy: 0.45, oz: 0, dx: 1, dy: 0, dz: 0, maxDist: 4.85, impulse: 12 });
      const vxByImpulse = barrel.vel.x;
      const powerEqualsImpulse = Math.abs(vxByPower - vxByImpulse) < 1e-6;

      // 3) Formal Game.fireBullet call chain: Host pushes cover barrel & emits props; Client NEVER double-pushes cover barrel!
      const makeGameWorld = (isClient) => {
        const gw = new World(-24, 24, 4);
        gw.add(-20, -1, -20, 20, 0, 20, 'concrete');
        gw.add(8, 0, -4, 9, 3, 4, 'concrete'); // backstop wall behind decor can
        const cov = gw.addMicroProp({ id: 'cov_1', kind: 'cover', propType: 'barrel', pos: [5.0, 0, 0], radius: 0.30, height: 0.90 });
        const dec = gw.addMicroProp({ id: 'dec_1', kind: 'decor', propType: 'can', pos: [5.0, 0, 3.0] });
        gw.build();
        const emitted = [];
        const g = Object.assign(Object.create(Game.prototype), {
          world: gw,
          client: isClient,
          time: 10,
          camera: { position: new THREE.Vector3(0, 1.6, 0) },
          player: {
            id: 99, alive: true, pos: new THREE.Vector3(0, 0, -5), team: 'CT',
            eyePos: (out) => (out || new THREE.Vector3()).set(0, 1.62, -5),
          },
          actors: [],
          mut: {},
          opts: {},
          mode: { round: 1 },
          _rh: {},
          net: isClient ? { client: true } : { host: true },
          emit(ev) { emitted.push(ev); },
          playAt() {},
        });
        return { gw, cov, dec, g, emitted };
      };

      const shooter = { id: 1, alive: true, onGround: true, isPlayer: false, team: 'CT' };
      const rifleDef = { id: 'ak47', damage: 36, pen: 0, rangeMod: 1, type: 'rifle' };

      const hostEnv = makeGameWorld(false);
      hostEnv.g.fireBullet(shooter, new THREE.Vector3(0, 0.45, 0), new THREE.Vector3(1, 0, 0), rifleDef, {});
      const hostCoverVelX = hostEnv.cov.vel.x;
      const hostEmittedProps = hostEnv.emitted.filter((e) => e.t === 'props').length;

      const clientEnv = makeGameWorld(true);
      clientEnv.g.fireBullet(shooter, new THREE.Vector3(0, 0.45, 0), new THREE.Vector3(1, 0, 0), rifleDef, {});
      clientEnv.g.fireBullet(shooter, new THREE.Vector3(0, 0.12, 3.0), new THREE.Vector3(1, 0, 0), rifleDef, {});
      const clientCoverVelX = clientEnv.cov.vel.x;
      const clientDecorVelX = clientEnv.dec.vel.x;

      // Client-side HE explosion with decorOnly: true pushes decor can but NEVER double-pushes cover barrel!
      clientEnv.gw.resetMicroProps(1);
      clientEnv.gw.onExplosionProps({ x: 4.2, y: 0.2, z: 1.5 }, 8.5, 11.0, { decorOnly: true });
      const clientExplosionCoverVelX = clientEnv.cov.vel.x;
      const clientExplosionDecorVelX = clientEnv.dec.vel.x;

      ({
        frontalHit,
        frontalT,
        obliqueHit,
        occludedHit,
        vxPistolImp,
        vxSniperImp,
        powerEqualsImpulse,
        hostCoverVelX,
        hostEmittedProps,
        clientCoverVelX,
        clientDecorVelX,
        clientExplosionCoverVelX,
        clientExplosionDecorVelX,
      });
    `);

    expect(res.frontalHit).toBe(true);
    expect(res.frontalT).toBeCloseTo(4.70, 2);
    expect(res.obliqueHit).toBe(true);
    expect(res.occludedHit).toBe(false);
    expect(res.vxSniperImp).toBeGreaterThan(res.vxPistolImp * 4);
    expect(res.powerEqualsImpulse).toBe(true);
    expect(res.hostCoverVelX).toBeGreaterThan(0.2);
    expect(res.hostEmittedProps).toBe(1);
    expect(res.clientCoverVelX).toBe(0);
    expect(res.clientDecorVelX).toBeGreaterThan(1.0);
    expect(res.clientExplosionCoverVelX).toBe(0);
    expect(res.clientExplosionDecorVelX).toBeGreaterThan(0.5);
  });
});
