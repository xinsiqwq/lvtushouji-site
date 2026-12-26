import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';
import { applySwBuildHash, applyTurnstileCspToHeaders } from '../../vite.config';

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
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() {
        return false;
      },
    },
    getContext: () => ctx2d,
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus: () => {},
    tabIndex: 0,
  };
  ctx2d.canvas = canvas;
  return canvas;
}

function makeFakeAudioCtx() {
  const mkParam = (v = 0) => ({
    value: v,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    setTargetAtTime: () => {},
    cancelScheduledValues: () => {},
  });
  const mkNode = () => ({ connect() {}, disconnect() {} });
  return {
    sampleRate: 22050,
    state: 'running',
    currentTime: 0,
    destination: mkNode(),
    listener: {
      positionX: mkParam(0),
      positionY: mkParam(0),
      positionZ: mkParam(0),
      forwardX: mkParam(0),
      forwardY: mkParam(0),
      forwardZ: mkParam(-1),
      upX: mkParam(0),
      upY: mkParam(1),
      upZ: mkParam(0),
    },
    resume: () => Promise.resolve(),
    createBuffer: (_ch: number, length: number, sr: number) => {
      const data = new Float32Array(length);
      return { length, sampleRate: sr, getChannelData: () => data };
    },
    createBufferSource: () => ({
      ...mkNode(),
      buffer: null,
      loop: false,
      playbackRate: mkParam(1),
      start() {},
      stop() {},
      onended: null,
    }),
    createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
    createBiquadFilter: () => ({
      ...mkNode(),
      type: 'lowpass',
      frequency: mkParam(20000),
      Q: mkParam(1),
    }),
    createDynamicsCompressor: () => ({
      ...mkNode(),
      threshold: mkParam(-12),
      knee: mkParam(10),
      ratio: mkParam(5),
      attack: mkParam(0.002),
      release: mkParam(0.2),
    }),
    createConvolver: () => ({ ...mkNode(), buffer: null }),
    createPanner: () => ({
      ...mkNode(),
      panningModel: 'HRTF',
      distanceModel: 'inverse',
      refDistance: 3,
      rolloffFactor: 1,
      maxDistance: 10000,
      positionX: mkParam(0),
      positionY: mkParam(0),
      positionZ: mkParam(0),
    }),
    createOscillator: () => ({
      ...mkNode(),
      type: 'sine',
      frequency: mkParam(3700),
      start() {},
      stop() {},
    }),
  };
}

function createSandstormVm(relScripts: string[]): vm.Context {
  const storage = new Map<string, string>();
  const sandbox: Record<string, unknown> = {
    console,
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
    ImageData: class FakeImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, w: number, h?: number) {
        this.data = data;
        this.width = w;
        this.height = h || w;
      }
    },
    AudioContext: function FakeAudioContext() {
      return makeFakeAudioCtx();
    },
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
              classList: {
                add() {},
                remove() {},
                toggle() {},
                contains() {
                  return false;
                },
              },
              appendChild() {},
              prepend() {},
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
      activeElement: null,
      pointerLockElement: null,
      fullscreenElement: null,
    },
    navigator: { userAgent: 'VitestSandstormCore' },
    location: {
      search: '',
      href: 'http://127.0.0.1:5173/sandstorm/index.html',
      origin: 'http://127.0.0.1:5173',
    },
    requestAnimationFrame: () => 0,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const rel of relScripts) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  return ctx;
}

describe('Sandstorm v5.0 Core Engine Invariants (Weapons, Ballistics, Maps, NavGrid 3.0, Ragdoll, Net Codec, Modes)', () => {
  let ctx: vm.Context;

  beforeAll(() => {
    ctx = createSandstormVm([
      'lib/three.min.js',
      'js/core.js',
      'js/account.js',
      'js/audio.js',
      'js/textures.js',
      'js/skins.js',
      'js/gunsmith.js',
      'js/optics.js',
      'js/qol-tactics.js',
      'js/training-counterstrafe.js',
      'js/adaptive-gfx.js',
      'js/env-destruct-doors.js',
      'js/volumetric-util.js',
      'js/weather-presets.js',
      'js/world.js',
      'js/map.js',
      'js/maps-v5.js',
      'js/nav.js',
      'js/weapons.js',
      'js/gltf-models.js',
      'js/models.js',
      'js/effects.js',
      'js/ragdoll.js',
      'js/actor.js',
      'js/bot.js',
      'js/viewmodel.js',
      'js/contracts.js',
      'js/parkour.js',
      'js/modes-fun.js',
      'js/replay-timeline.js',
      'js/achievements-v9.js',
      'js/training-retake.js',
      'js/training-nades.js',
      'js/killcam-mvp.js',
      'js/net.js',
      'js/game.js',
    ]);

    // Pre-seed lightweight CanvasTextures into Tex.sets so all 9 maps & 32 models build fast headlessly
    vm.runInContext(
      `(() => {
        const c = document.createElement('canvas');
        c.width = 8; c.height = 8;
        const t = new THREE.CanvasTexture(c);
        const set = { map: t, normalMap: t, roughnessMap: t };
        const keys = [
          'sand', 'sandstone', 'plaster', 'concrete', 'tile', 'crate', 'metal',
          'door', 'beam', 'trim', 'rock', 'sackcloth', 'snow', 'ice', 'asphalt',
          'mars_sand', 'mars_rock', 'mars_panel', 'ship_deck', 'water',
        ];
        for (const k of keys) Tex.sets[k] = set;
        Tex.camo = { ct: set, t: set, dark: set };
        Tex.gun = { metal: set, poly: set, wood: set };
        Tex.sprites = { glow: t, smoke: t, fire: t, flash: t, spark: t, ring: t, blood: t, star: t, dot: t, shell: t, slashMark: t, slashArc: t };
        // Minimal HUD stub for headless Game/Mode unit tests
        globalThis.HUD = {
          bind() {}, update() {}, reset() {}, center() {}, killfeed() {}, hitmarker() {},
          batchHitmarker() {}, flushHitmarker() {}, damage() {}, damageFromWorld() {},
          showDeath() {}, hideDeath() {}, spectate() {}, scoreboard() {}, openBuy() {},
          closeBuy() {}, moneyFlash() {}, setPrompt() {}, radioToast() {}, openRadio() {},
          closeRadio() {}, showPostMatch() {}, hidePostMatch() {}, updatePostMatch() {},
          drawRadar() {}, areaName() { return '中路'; },
          buyOpen: false, radioOpen: false, postMatchHold: false,
        };
      })()`,
      ctx,
    );
  }, 20_000);

  it('balances M4A1-S helmet headshot under 100 while preserving 4-shot chest lethality, and exposes v5.0 weapons & wallbang material pens', () => {
    const res = vm.runInContext(
      `(() => {
        const m4s = WEAPONS.m4a1s;
        const helmetHs = m4s.damage * m4s.hsMult * m4s.armorPen;
        const chest4 = m4s.damage * m4s.armorPen * 4;
        return {
          version: VERSION,
          m4sDamage: m4s.damage,
          m4sHsMult: m4s.hsMult,
          helmetHs,
          chest4,
          woodPen: MATS.wood.pen,
          metalPen: MATS.metal.pen,
          iceFriction: MATS.ice.friction,
          hasXm1014: !!WEAPONS.xm1014,
          hasAug: !!WEAPONS.aug && WEAPONS.aug.opticType === 'aug',
          hasSg553: !!WEAPONS.sg553 && WEAPONS.sg553.opticType === 'sg553',
          hasZeus: !!WEAPONS.zeus && WEAPONS.zeus.type === 'zeus' && WEAPONS.zeus.maxRange <= 6,
          hasDecoy: !!WEAPONS.decoy && GRENADE_ORDER.includes('decoy'),
          augStats: weaponStats('aug'),
          xmStats: weaponStats('xm1014'),
        };
      })()`,
      ctx,
    ) as {
      version: string;
      m4sDamage: number;
      m4sHsMult: number;
      helmetHs: number;
      chest4: number;
      woodPen: number;
      metalPen: number;
      iceFriction: number;
      hasXm1014: boolean;
      hasAug: boolean;
      hasSg553: boolean;
      hasZeus: boolean;
      hasDecoy: boolean;
      augStats: { id: string; damage: number } | null;
      xmStats: { id: string; damage: number } | null;
    };

    expect(res.version).toBe('5.0.0');
    expect(res.m4sDamage).toBe(36);
    expect(res.m4sHsMult).toBe(3.48);
    expect(res.helmetHs).toBeCloseTo(87.7, 1);
    expect(res.helmetHs).toBeLessThan(100);
    expect(res.chest4).toBeGreaterThanOrEqual(100);
    expect(res.woodPen).toBe(4.2);
    expect(res.metalPen).toBe(0.65);
    expect(res.iceFriction).toBe(3.4);
    expect(res.hasXm1014).toBe(true);
    expect(res.hasAug).toBe(true);
    expect(res.hasSg553).toBe(true);
    expect(res.hasZeus).toBe(true);
    expect(res.hasDecoy).toBe(true);
    expect(res.augStats?.id).toBe('aug');
    expect(res.xmStats?.id).toBe('xm1014');
  });

  it('executes Game.fireBullet real multi-box wallbang across 1.2m wood crate and 0.28m metal container while blocking thick stone', () => {
    const res = vm.runInContext(
      `(() => {
        const testShot = (mat, thickness, weaponId, visualOnly = false) => {
          const scene = new THREE.Scene();
          const world = new World();
          world.add(-20, -1, -20, 20, 0, 20, 'stone');
          world.add(-2, 0, -5 - thickness, 2, 3, -5, mat);
          world.build();
          Effects.init(scene, world);

          const g = Object.create(Game.prototype);
          g.scene = scene; g.world = world; g.camera = new THREE.PerspectiveCamera();
          g.vm = { muzzleWorld: (out) => (out ? out.set(0, 1.25, 0) : new THREE.Vector3(0, 1.25, 0)) };
          g.time = 10; g.tickCount = 1;
          g.actors = []; g.smokes = []; g.fires = []; g.net = null; g.client = false;
          g.opts = { mode: 'comp', ff: false, mutators: [] };
          g.mode = { id: 'comp', phase: 'live', onKill() {} };
          g.blackboard = { CT: g._newBlackboard(), T: g._newBlackboard() };
          g.damageCalls = [];
          g.applyDamage = (vic, att, dmg, part, def, dir, hitPos, wall) => {
            g.damageCalls.push({ dmg, part, wall, wid: def.id });
          };
          g.emit = () => {};
          g.emitSnd = () => {};

          const shooter = new Actor(g, { name: 'Shooter', team: 'CT', isPlayer: true });
          const target = new Actor(g, { name: 'Target', team: 'T', isBot: true });
          g.player = shooter;
          g.actors = [shooter, target];
          shooter.alive = true; shooter.pos.set(0, 0, 0); shooter.yaw = 0; shooter.pitch = 0;
          target.alive = true; target.pos.set(0, 0, -12); target.yaw = Math.PI; target.pitch = 0;
          target.model = new Models.Humanoid('T');
          scene.add(target.model.root);
          g.syncHitbox(target, true);

          const origin = new THREE.Vector3(0, 1.25, 0);
          const dir = new THREE.Vector3(0, 0, -1);
          g.fireBullet(shooter, origin, dir, WEAPONS[weaponId], visualOnly ? { visualOnly: true } : undefined);
          return g.damageCalls;
        };

        return {
          akThroughWood120: testShot('wood', 1.2, 'ak47'),
          awpThroughMetal28: testShot('metal', 0.28, 'awp'),
          glockBlockedByStone200: testShot('stone', 2.0, 'glock'),
          visualOnlySkipsDamage: testShot('wood', 0.5, 'ak47', true),
        };
      })()`,
      ctx,
    ) as {
      akThroughWood120: Array<{ dmg: number; wall: boolean }>;
      awpThroughMetal28: Array<{ dmg: number; wall: boolean }>;
      glockBlockedByStone200: Array<{ dmg: number; wall: boolean }>;
      visualOnlySkipsDamage: Array<{ dmg: number; wall: boolean }>;
    };

    expect(res.akThroughWood120.length).toBe(1);
    expect(res.akThroughWood120[0]?.wall).toBe(true);
    expect(res.akThroughWood120[0]?.dmg).toBeGreaterThan(10);

    expect(res.awpThroughMetal28.length).toBe(1);
    expect(res.awpThroughMetal28[0]?.wall).toBe(true);
    expect(res.awpThroughMetal28[0]?.dmg).toBeGreaterThan(20);

    expect(res.glockBlockedByStone200).toHaveLength(0);
    expect(res.visualOnlySkipsDamage).toHaveLength(0);
  });

  it('enforces NavGrid STEP=0.45, 3-ray lineOK corner clearance, vertical nearest fallback, and fire-hazard A* detour', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World();
        w.add(-14, -1, -14, 14, 0, 14, 'stone');
        w.add(-0.5, 0, -0.5, 0.5, 3, 0.5, 'concrete');
        // Grazing corner pillar at x=0.1..1.5, z=-4.5..-3.5: center ray at x=-0.15 clears it, ±0.40m shoulder ray clips it
        w.add(0.1, 0, -4.5, 1.5, 3, -3.5, 'concrete');
        w.build();

        const nav = new NavGrid(w, -16, 32, 0.5);
        nav.build([new THREE.Vector3(-6, 0, 0)]);

        const stepOk = nav.STEP === 0.45 && nav.STEP < PHYS.stepHeight;
        const grazingBlocked = nav.lineOK(
          new THREE.Vector3(-0.15, 0, -8),
          new THREE.Vector3(-0.15, 0, -1),
        );
        const clearLine = nav.lineOK(
          new THREE.Vector3(-4, 0, -8),
          new THREE.Vector3(-4, 0, -1),
        );
        const highCell = nav.nearest(-4, 3.2, -4);

        const directPath = nav.findPath(new THREE.Vector3(-6, 0, 5), new THREE.Vector3(6, 0, 5));
        const detourPath = nav.findPath(
          new THREE.Vector3(-6, 0, 5),
          new THREE.Vector3(6, 0, 5),
          [{ x: 0, z: 5, r: 2.8 }],
        );
        const minDistToFire = (start, pts) => {
          const all = [start, ...pts];
          let best = Infinity;
          for (let i = 0; i < all.length - 1; i++) {
            const a = all[i], b = all[i + 1];
            const vx = b.x - a.x, vz = b.z - a.z;
            const len2 = vx * vx + vz * vz;
            const u = len2 > 1e-9 ? clamp(((0 - a.x) * vx + (5 - a.z) * vz) / len2, 0, 1) : 0;
            const px = a.x + u * vx, pz = a.z + u * vz;
            const d = Math.hypot(px - 0, pz - 5);
            if (d < best) best = d;
          }
          return best;
        };

        const pStart = new THREE.Vector3(-6, 0, 5);
        return {
          stepOk,
          grazingBlocked,
          clearLine,
          highCell,
          directMinFireDist: directPath ? minDistToFire(pStart, directPath) : -1,
          detourMinFireDist: detourPath ? minDistToFire(pStart, detourPath) : -1,
        };
      })()`,
      ctx,
    ) as {
      stepOk: boolean;
      grazingBlocked: boolean;
      clearLine: boolean;
      highCell: number;
      directMinFireDist: number;
      detourMinFireDist: number;
    };

    expect(res.stepOk).toBe(true);
    expect(res.grazingBlocked).toBe(false);
    expect(res.clearLine).toBe(true);
    expect(res.highCell).toBeGreaterThanOrEqual(0);
    expect(res.detourMinFireDist).toBeGreaterThan(res.directMinFireDist + 1.5);
  });

  it('simulates Ragdoll with framerate-independent Verlet scaling (60Hz vs 144Hz) and -Y ceiling push-out', () => {
    const res = vm.runInContext(
      `(() => {
        const runSim = (hz, withCeiling) => {
          const scene = new THREE.Scene();
          const world = new World();
          world.add(-20, -1, -20, 20, 0, 20, 'stone');
          if (withCeiling) {
            world.add(-10, 2.0, -10, 10, 3.0, 10, 'metal');
          }
          world.build();
          const h = new Models.Humanoid('CT');
          h.root.position.set(0, withCeiling ? 0.5 : 0.2, 0);
          scene.add(h.root);
          const origRand = Math.random;
          Math.random = () => 0.5;
          const vel = new THREE.Vector3(2.2, withCeiling ? 6.0 : 0.5, 0);
          const imp = new THREE.Vector3(3.0, withCeiling ? 5.0 : 0.4, 0);
          const rag = new Ragdoll(h, scene, world, vel, imp, 'chest', -18);
          Math.random = origRand;

          const totalTime = 0.6;
          const dt = 1 / hz;
          const steps = Math.round(totalTime * hz);
          let maxHeadY = -Infinity;
          for (let i = 0; i < steps; i++) {
            rag.update(dt, -18);
            if (rag.p[2].y > maxHeadY) maxHeadY = rag.p[2].y;
          }
          const finalHipX = rag.p[0].x;
          const finalHipY = rag.p[0].y;
          rag.dispose();
          return { finalHipX, finalHipY, maxHeadY };
        };

        return {
          r60: runSim(60, false),
          r144: runSim(144, false),
          tunnel: runSim(60, true),
        };
      })()`,
      ctx,
    ) as {
      r60: { finalHipX: number; finalHipY: number; maxHeadY: number };
      r144: { finalHipX: number; finalHipY: number; maxHeadY: number };
      tunnel: { finalHipX: number; finalHipY: number; maxHeadY: number };
    };

    expect(Math.abs(res.r60.finalHipX - res.r144.finalHipX)).toBeLessThan(0.28);
    expect(res.r60.finalHipY).toBeGreaterThanOrEqual(0);
    expect(res.r144.finalHipY).toBeGreaterThanOrEqual(0);
    expect(res.tunnel.maxHeadY).toBeLessThan(2.15);
    expect(res.tunnel.finalHipY).toBeLessThan(2.0);
  });

  it('encodes & decodes binary 0x01/0x02 pose snapshots, wraps Actor.spawnSeq in 1..255, and falls back when meta > 65000B', () => {
    const res = vm.runInContext(
      `(() => {
        const fakeGame = { time: 1, mode: { id: 'comp' }, map: { inSite: () => null } };
        const actor = new Actor(fakeGame, { name: 'WrapTest', team: 'CT' });
        actor.spawnSeq = 254;
        const seqs = [];
        for (let i = 0; i < 4; i++) {
          actor.spawnAt(new THREE.Vector3(0, 0, 0), 0);
          seqs.push(actor.spawnSeq);
        }

        const samplePacket = {
          t: 's',
          sq: 987,
          ht: 12.345,
          m: { ph: 'live', tm: 105.5, sc: [4, 3], rd: 8 },
          A: [
            [1, 0x05, 12.345, 0.5, -8.125, 1.5, 0, -2.25, 1.571, -0.123, 0.5, 0.0, 100, 255],
            [2, 0x01, -4.2, 2.75, 15.0, 0, 0, 0, -0.5, 0.25, 1.0, 0.75, 42, 1],
          ],
          M: { '2': { rp: 0, cb: 1, bt: 12 } },
        };

        const buf01 = encodeBinaryPoseFrame(7, samplePacket, 0x01);
        const dec01 = decodeBinaryPoseFrame(buf01);

        const buf02 = encodeBinaryPoseFrame(0xffff, samplePacket, 0x02);
        const u8_02 = new Uint8Array(buf02);
        const rawMagic02 = u8_02[0];
        const rawTarget02 = (u8_02[1] << 8) | u8_02[2];
        const rejectedBeforeRewrite = decodeBinaryPoseFrame(buf02);
        u8_02[0] = 0x01;
        u8_02[1] = 0x00;
        u8_02[2] = 0x01;
        const decAfterRewrite = decodeBinaryPoseFrame(u8_02);

        const oversized = encodeBinaryPoseFrame(0xffff, { ...samplePacket, M: { blob: 'x'.repeat(66000) } }, 0x02);

        return { seqs, dec01, rawMagic02, rawTarget02, rejectedBeforeRewrite, decAfterRewrite, oversized };
      })()`,
      ctx,
    ) as {
      seqs: number[];
      dec01: { from: number; msg: { t: string; sq: number; A: number[][] } } | null;
      rawMagic02: number;
      rawTarget02: number;
      rejectedBeforeRewrite: unknown;
      decAfterRewrite: { from: number; msg: { t: string; sq: number; A: number[][] } } | null;
      oversized: unknown;
    };

    expect(res.seqs).toEqual([255, 1, 2, 3]);
    expect(res.dec01?.from).toBe(7);
    expect(res.dec01?.msg.sq).toBe(987);
    expect(res.dec01?.msg.A).toHaveLength(2);
    expect(res.dec01?.msg.A[0]?.[12]).toBe(100);
    expect(res.dec01?.msg.A[0]?.[13]).toBe(255);
    expect(res.dec01?.msg.A[1]?.[12]).toBe(42);
    expect(res.dec01?.msg.A[1]?.[13]).toBe(1);
    expect(res.rawMagic02).toBe(0x02);
    expect(res.rawTarget02).toBe(0xffff);
    expect(res.rejectedBeforeRewrite).toBeNull();
    expect(res.decAfterRewrite?.from).toBe(1);
    expect(res.decAfterRewrite?.msg.A[0]?.[0]).toBe(1);
    expect(res.oversized).toBeNull();
  });

  it('validates all 9 maps (5 classic + 4 v5 flagship) for inSite Y-height guard, Wingman 2v2 spawns, ModeRetake >=10m separation, parkour checkpoints, and shadowBounds', () => {
    const results = vm.runInContext(
      `(() => {
        const out = [];
        for (const meta of MapGen.MAPS) {
          const scene = new THREE.Scene();
          const world = new World();
          const map = MapGen.build(world, scene, null, meta.id);
          Effects.init(scene, world);

          const isParkourOnly = meta.id === 'orbital' || meta.id === 'iwanna';
          const siteAOk = map.sites?.A?.center ? map.inSite(map.sites.A.center) === 'A' : isParkourOnly;
          let roofRejected = true;
          if (map.sites?.A?.center) {
            const highA = map.sites.A.center.clone();
            highA.y += 2.75;
            roofRejected = map.inSite(highA) === null;
          }

          let minActualRetakeSep = Infinity;
          if (!isParkourOnly && map.sites?.A?.center && map.sites?.B?.center) {
            // Instantiate real ModeRetake and run 4 rounds (covering both A & B) to verify actual CT/T spawn distances >= 10m
            const g = Object.create(Game.prototype);
            g.scene = scene; g.world = world; g.map = map; g.time = 0; g.tickCount = 0;
            g.nav = new NavGrid(world);
            g.nav.build([...map.spawns.T, ...map.spawns.CT, map.sites.A.center, map.sites.B.center], map);
            g.actors = []; g.timers = []; g.grenades = []; g.fires = []; g.decoys = [];
            g.decoyBlips = []; g.pings = []; g.drops = []; g.ragdolls = []; g.smokes = [];
            g.net = null; g.client = false; g.over = false; g.spectatorOnly = false;
            g.opts = { mode: 'retake', map: meta.id, size: 5, diff: 'normal', mutators: [] };
            g.blackboard = { CT: g._newBlackboard(), T: g._newBlackboard() };
            g.emit = () => {}; g.emitSnd = () => {}; g.broadcastCenter = () => {};
            for (let i = 0; i < 4; i++) {
              const ct = new Actor(g, { name: 'CT' + i, team: 'CT', isPlayer: i === 0, isBot: i > 0 });
              const t = new Actor(g, { name: 'T' + i, team: 'T', isBot: true });
              if (ct.isBot) ct.brain = new BotBrain(ct, g);
              t.brain = new BotBrain(t, g);
              g.actors.push(ct, t);
            }
            g.player = g.actors[0];
            const retake = new ModeRetake(g);
            g.mode = retake;
            for (let r = 0; r < 4; r++) {
              retake.startRound();
              const cts = g.actors.filter((a) => a.team === 'CT');
              const ts = g.actors.filter((a) => a.team === 'T');
              for (const c of cts) {
                for (const t of ts) {
                  const d = c.pos.distanceTo(t.pos);
                  if (d < minActualRetakeSep) minActualRetakeSep = d;
                }
              }
            }
          }

          MapGen.updateWater(0.016);
          const summary = {
            id: meta.id,
            siteAOk,
            roofRejected,
            minActualRetakeSep,
            wingmanCT: map.wingmanSpawns?.CT?.length || 0,
            wingmanT: map.wingmanSpawns?.T?.length || 0,
            hasShadowBounds: !!(meta.shadowBounds && typeof meta.shadowBounds.l === 'number'),
            parkourCheckpoints: map.parkourCheckpoints?.length || 0,
            zombieHoldSpots: map.zombieHoldSpots?.length || 0,
            supplyDropSpots: map.supplyDropSpots?.length || 0,
            surfs: world.surfs?.length || 0,
            jumpPads: world.jumpPads?.length || 0,
            ladders: world.ladders?.length || 0,
            breakables: world.breakables?.length || 0,
            movingPlatforms: world.movingPlatforms?.length || 0,
            crumbleTiles: world.crumbleTiles?.length || 0,
            hazardLasers: world.hazardLasers?.length || 0,
            hasFakeSites: !!(map.sites && (map.sites.A || map.sites.B)),
          };
          MapGen.dispose(map, scene);
          out.push(summary);
        }
        return out;
      })()`,
      ctx,
    ) as Array<{
      id: string;
      siteAOk: boolean;
      roofRejected: boolean;
      minActualRetakeSep: number;
      wingmanCT: number;
      wingmanT: number;
      hasShadowBounds: boolean;
      parkourCheckpoints: number;
      zombieHoldSpots: number;
      supplyDropSpots: number;
      surfs: number;
      jumpPads: number;
      ladders: number;
      breakables: number;
      movingPlatforms: number;
      crumbleTiles: number;
      hazardLasers: number;
      hasFakeSites: boolean;
    }>;

    expect(results.map((r) => r.id)).toEqual([
      'dust',
      'frost',
      'harbor',
      'mars',
      'ship',
      'skyline',
      'biolab',
      'orbital',
      'citadel',
      'iwanna',
    ]);
    for (const r of results) {
      expect(r.siteAOk, `${r.id} inSite(A.center)`).toBe(true);
      expect(r.roofRejected, `${r.id} inSite(+2.75m roof)`).toBe(true);
      if (r.id !== 'orbital' && r.id !== 'iwanna') {
        expect(r.minActualRetakeSep, `${r.id} ModeRetake actual CT/T min distance`).toBeGreaterThanOrEqual(10);
      }
      expect(r.wingmanCT, `${r.id} wingman CT spawns`).toBeGreaterThanOrEqual(2);
      expect(r.wingmanT, `${r.id} wingman T spawns`).toBeGreaterThanOrEqual(2);
      expect(r.hasShadowBounds, `${r.id} shadowBounds`).toBe(true);
    }

    const skyline = results.find((r) => r.id === 'skyline')!;
    const biolab = results.find((r) => r.id === 'biolab')!;
    const orbital = results.find((r) => r.id === 'orbital')!;
    const citadel = results.find((r) => r.id === 'citadel')!;
    expect(skyline.breakables).toBeGreaterThan(0);
    expect(skyline.ladders).toBeGreaterThan(0);
    expect(biolab.zombieHoldSpots).toBeGreaterThanOrEqual(3);
    expect(biolab.breakables).toBeGreaterThan(0);
    expect(biolab.jumpPads).toBeGreaterThan(0);
    expect(orbital.parkourCheckpoints).toBe(16);
    expect(orbital.surfs).toBeGreaterThanOrEqual(3);
    expect(orbital.jumpPads).toBeGreaterThanOrEqual(4);
    expect(orbital.ladders).toBeGreaterThanOrEqual(3);
    expect(orbital.movingPlatforms).toBeGreaterThanOrEqual(3);
    expect(orbital.crumbleTiles).toBeGreaterThanOrEqual(4);
    expect(orbital.hazardLasers).toBeGreaterThanOrEqual(3);
    expect(orbital.hasFakeSites).toBe(false);
    expect(citadel.jumpPads).toBeGreaterThanOrEqual(4);
    const iwanna = results.find((r) => r.id === 'iwanna')!;
    expect(iwanna.parkourCheckpoints).toBeGreaterThanOrEqual(12);
    expect(iwanna.hasFakeSites).toBe(false);
  }, 90_000);

  it('keeps combat audio click-free, HRTF-consistent across distances, cooldown-deduped, and safe when AudioContext is suspended', () => {
    const res = vm.runInContext(
      `(() => {
        Sound.init();
        const ac = Sound.ctx;
        const panners = [];
        const origCreatePanner = ac.createPanner.bind(ac);
        ac.createPanner = () => {
          const p = origCreatePanner();
          panners.push(p);
          return p;
        };

        // 1. Suspended AudioContext must never queue combat sounds
        ac.state = 'suspended';
        ac.currentTime = 1.0;
        const suspShot = Sound.play('shot_ak', { pos: { x: 5, y: 1.6, z: -5 }, dist: 7 });
        ac.state = 'running';

        // 2. Consistent HRTF at both d=10m and d=35m (no >20m equalpower hard-pan jump)
        ac.currentTime = 2.0;
        Sound.setListener({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 });
        const nearSrc = Sound.play('shot_ak', { pos: { x: -10, y: 1.6, z: 0 }, dist: 10 });
        const farSrc = Sound.play('shot_ak', { pos: { x: -35, y: 1.6, z: 0 }, dist: 35 });
        const nearModel = panners[0] ? panners[0].panningModel : null;
        const farModel = panners[1] ? panners[1].panningModel : null;

        // 3. Burst cooldown deduplicates 8 simultaneous shotgun imp_stone calls into 1
        ac.currentTime = 3.0;
        let impAccepted = 0;
        for (let i = 0; i < 8; i++) {
          if (Sound.play('imp_stone', { pos: { x: 2, y: 1.2, z: -4 }, dist: 4.5 })) impAccepted++;
        }
        ac.currentTime = 3.05;
        const impAfterCooldown = !!Sound.play('imp_stone', { pos: { x: 2, y: 1.2, z: -4 }, dist: 4.5 });

        // 4. Dedicated shell_clink exists & non-loop buffers have smooth sample-0 attack (no step clicks)
        const hasShellClink = Sound.has('shell_clink');
        const clickKeys = ['decoy', 'step_wood', 'step_metal', 'imp_ice', 'hs_helmet', 'defused', 'ui_click', 'shell_clink'];
        let maxStartJump = 0, maxEndJump = 0;
        ac.currentTime = 4.0;
        for (const k of clickKeys) {
          ac.currentTime += 0.2;
          const s = Sound.play(k, { vol: 0.5 });
          if (s && s.buffer) {
            const d = s.buffer.getChannelData(0);
            maxStartJump = Math.max(maxStartJump, Math.abs(d[0]));
            maxEndJump = Math.max(maxEndJump, Math.abs(d[d.length - 1]));
          }
        }

        // 5. Ambient loops do not zero-fade tail sample (seamless crossfade preserved)
        const ambSrc = Sound.play('amb_dust', { vol: 0.1 });
        const ambData = ambSrc && ambSrc.buffer ? ambSrc.buffer.getChannelData(0) : null;
        const ambSeamDiff = ambData ? Math.abs(ambData[0] - ambData[ambData.length - 1]) : 99;

        // 6. playAt forwards rate, noPitch, and bus to Sound.play
        let forwarded = null;
        const origPlay = Sound.play;
        Sound.play = (name, o) => { forwarded = { name, o }; return null; };
        const fakeGame = {
          camera: { position: new THREE.Vector3(0, 1.6, 0) },
          world: { clear: () => true },
          emitSnd: () => {},
        };
        Game.prototype.playAt.call(fakeGame, 'bounce', new THREE.Vector3(0, 1.6, -5), {
          vol: 0.5, rate: 1.25, noPitch: true, bus: 'sfx', net: false,
        });
        Sound.play = origPlay;

        return {
          suspShotNull: suspShot === null,
          nearPlayed: !!nearSrc,
          farPlayed: !!farSrc,
          nearModel,
          farModel,
          impAccepted,
          impAfterCooldown,
          hasShellClink,
          maxStartJump,
          maxEndJump,
          ambSeamDiff,
          forwardedRate: forwarded && forwarded.o ? forwarded.o.rate : null,
          forwardedNoPitch: forwarded && forwarded.o ? forwarded.o.noPitch : null,
          forwardedBus: forwarded && forwarded.o ? forwarded.o.bus : null,
        };
      })()`,
      ctx,
    ) as {
      suspShotNull: boolean;
      nearPlayed: boolean;
      farPlayed: boolean;
      nearModel: string | null;
      farModel: string | null;
      impAccepted: number;
      impAfterCooldown: boolean;
      hasShellClink: boolean;
      maxStartJump: number;
      maxEndJump: number;
      ambSeamDiff: number;
      forwardedRate: number | null;
      forwardedNoPitch: boolean | null;
      forwardedBus: string | null;
    };

    expect(res.suspShotNull).toBe(true);
    expect(res.nearPlayed).toBe(true);
    expect(res.farPlayed).toBe(true);
    expect(res.nearModel).toBe('HRTF');
    expect(res.farModel).toBe('HRTF');
    expect(res.impAccepted).toBe(1);
    expect(res.impAfterCooldown).toBe(true);
    expect(res.hasShellClink).toBe(true);
    expect(res.maxStartJump).toBeLessThan(0.02);
    expect(res.maxEndJump).toBeLessThan(0.01);
    expect(res.ambSeamDiff).toBeLessThan(0.05);
    expect(res.forwardedRate).toBe(1.25);
    expect(res.forwardedNoPitch).toBe(true);
    expect(res.forwardedBus).toBe('sfx');
  }, 45_000);

  it('supports 21 skins (preserving 0..17 + 3 AI PBR sci-fi skins), all 27 GLB weapons, FlowTextureLib 5-zone slots, and 12-bone GLTFCharacters remapping without disturbing hitboxes', () => {
    const res = vm.runInContext(
      `(() => {
        const skinIds = Skins.LIST.map((s) => s.id);
        const roundTripOk = skinIds.every((id, idx) => Skins.indexOf(id) === idx && Skins.byIndex(idx) === id);
        const matsOk = skinIds.slice(1).every((id) => {
          const m = Skins.mats(id);
          return !!(m && m.primary && m.accent && m.blade && m.grip);
        });

        const regIds = Object.keys(GLTFWeapons.REGISTRY);
        const expected27 = [
          'ak47', 'm4a4', 'm4a1s', 'aug', 'sg553', 'galil', 'famas',
          'awp', 'ssg08', 'p90', 'mp9', 'nova', 'xm1014',
          'deagle', 'usp', 'p250', 'glock',
          'butterfly', 'karambit', 'knife', 'zeus',
          'he', 'flash', 'smoke', 'molotov', 'decoy', 'c4',
        ];
        const all27Registered = expected27.every((id) => GLTFWeapons.hasRegistered(id));

        // Verify all 27 procedural weapons instantiate cleanly with new sci-fi skin & expected rig nodes
        const builtRig = {};
        for (const id of expected27) {
          const w = Models.weapon(id, 'mars_forge', { procedural: true });
          builtRig[id] = {
            hasGroup: !!w.group,
            hasMuzzle: !!w.muzzle,
            hasBfly: !!(w.bfly && w.bfly.piv && w.bfly.blade && w.bfly.bite),
            hasKarambit: !!w.karambit,
            hasPin: !!w.pin,
            hasFlame: !!w.flame,
            hasCharge: !!(w.charge && w.spark),
            hasPump: !!w.pump,
            hasSlide: !!w.slide,
          };
        }

        // Verify 12-bone Humanoid naming + GLTFCharacters bone-order remapping & identity bindMatrix preservation
        const ct = new Models.Humanoid('CT');
        const boneNames = ct.skeleton.bones.map((b) => b.name);
        const origInvHead = ct.skeleton.boneInverses[3].elements.slice();
        const origHitboxCount = ct.hitboxes.length;

        // Animate Humanoid into a crouched rotated pose BEFORE hot-swapping GLB mesh
        ct.root.position.set(12, 0, -8);
        ct.root.rotation.y = 1.25;
        ct.update(0.05, { speed: 4.0, crouch: true, pitch: -0.3 });

        // Inject synthetic glTF character scene whose bones are in REVERSE order to prove name-based remapping
        const fakeScene = new THREE.Group();
        const revNames = GLTFCharacters.BONE_NAMES.slice().reverse();
        const revBones = revNames.map((nm) => { const b = new THREE.Bone(); b.name = nm; fakeScene.add(b); return b; });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 0, 0.1, 1, 0, 0, 1.1, 0], 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
        // Vertex 0 weighted to revBones[8] ('head' -> canonical 3) and revBones[11] ('hips' -> canonical 0)
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([8, 11, 0, 0, 8, 11, 0, 0, 8, 11, 0, 0], 4));
        geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute([0.75, 0.25, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0], 4));
        const mat = new THREE.MeshStandardMaterial({ color: 0x334455 });
        mat.name = 'Char_Cloth_CT';
        const sm = new THREE.SkinnedMesh(geo, mat);
        sm.bind(new THREE.Skeleton(revBones), new THREE.Matrix4());
        fakeScene.add(sm);

        GLTFCharacters.setEnabled(true);
        GLTFCharacters.registerCharacterFromScene('CT', fakeScene, 4096);
        const swapped = ct.refreshBodyMesh();
        const remappedIdx = ct.meshes[0] ? [
          ct.meshes[0].geometry.attributes.skinIndex.getX(0),
          ct.meshes[0].geometry.attributes.skinIndex.getY(0),
        ] : [];
        const invHeadAfter = ct.skeleton.boneInverses[3].elements.slice();
        const invPreserved = origInvHead.every((v, i) => Math.abs(v - invHeadAfter[i]) < 1e-5);

        // Zombie/Hero material toggle & restore on 12-bone GLB mesh
        const origGlbMat = ct.meshes[0] ? ct.meshes[0].material : null;
        ct.setZombie(true, false, true);
        const zombieAppliedOnGlb = !!(ct.meshes[0] && ct.meshes[0].material !== origGlbMat);
        ct.setZombie(false, false, false);
        const zombieRestoredOnGlb = !!(ct.meshes[0] && ct.meshes[0].material === origGlbMat);

        // Shadow-only Humanoid keeps SHADOW_ONLY material even on GLB mesh
        const shadowCt = new Models.Humanoid('CT', { shadowOnly: true });
        const shadowUsesOnly = shadowCt.meshes.length > 0 && shadowCt.meshes.every((m) => m.material === Models.SHADOW_ONLY);

        // Regression guard #2: non-albedo sRGB slot hexes are linearized (never double-gamma chalky white)
        const skinMat = FlowTextureLib.getSlotMaterial('Char_Skin');
        const wrapMat = FlowTextureLib.getSlotMaterial('Char_Wrap_T');
        const molyLiqMat = FlowTextureLib.getSlotMaterial('Keep_moly_liquid');
        const clayMat = FlowTextureLib.getSlotMaterial('Primary_clay');
        const linearizedOk = !!(
          skinMat && skinMat.color.r < 0.55 && skinMat.color.g < 0.30 &&
          wrapMat && wrapMat.color.r < 0.40 && wrapMat.color.g < 0.08 &&
          molyLiqMat && molyLiqMat.color.r < 0.55 && molyLiqMat.color.g < 0.14 &&
          clayMat && clayMat.color.r < 0.50
        );

        GLTFCharacters.clearCache();

        return {
          skinIds,
          roundTripOk,
          matsOk,
          baseTexCount: FlowTextureLib.BASE_IDS.length,
          regCount: regIds.length,
          all27Registered,
          glbDefaultSetting: DEFAULT_SETTINGS.glbModels,
          builtRig,
          boneNames,
          swapped,
          ctIsGLB: ct.isGLB,
          remappedIdx,
          invPreserved,
          zombieAppliedOnGlb,
          zombieRestoredOnGlb,
          hitboxPreserved: ct.hitboxes.length === origHitboxCount && ct.hitboxes[0].group === 'head',
          shadowUsesOnly,
          linearizedOk,
        };
      })()`,
      ctx,
    ) as {
      skinIds: string[];
      roundTripOk: boolean;
      matsOk: boolean;
      baseTexCount: number;
      regCount: number;
      all27Registered: boolean;
      glbDefaultSetting: boolean;
      builtRig: Record<string, Record<string, boolean>>;
      boneNames: string[];
      swapped: boolean;
      ctIsGLB: boolean;
      remappedIdx: number[];
      invPreserved: boolean;
      zombieAppliedOnGlb: boolean;
      zombieRestoredOnGlb: boolean;
      hitboxPreserved: boolean;
      shadowUsesOnly: boolean;
      linearizedOk: boolean;
    };

    expect(res.skinIds).toEqual([
      'default', 'asiimov', 'fade', 'dragon', 'doppler', 'printstream', 'cyber', 'arctic', 'gold',
      'case_hardened', 'damascus', 'oni_crimson', 'desert_strike', 'prismatic',
      'magma', 'singularity', 'biovenom', 'royal_aurora',
      'mars_forge', 'nebula_carbon', 'orbital_white',
    ]);
    expect(res.roundTripOk).toBe(true);
    expect(res.matsOk).toBe(true);
    expect(res.baseTexCount).toBe(8);
    expect(res.regCount).toBe(27);
    expect(res.all27Registered).toBe(true);
    expect(res.glbDefaultSetting).toBe(true);
    expect(res.builtRig.butterfly?.hasBfly).toBe(true);
    expect(res.builtRig.karambit?.hasKarambit).toBe(true);
    expect(res.builtRig.he?.hasPin).toBe(true);
    expect(res.builtRig.molotov?.hasFlame).toBe(true);
    expect(res.builtRig.zeus?.hasCharge).toBe(true);
    expect(res.builtRig.nova?.hasPump).toBe(true);
    expect(res.builtRig.deagle?.hasSlide).toBe(true);
    expect(res.boneNames).toEqual(['hips', 'spine', 'neck', 'head', 'shL', 'elL', 'shR', 'elR', 'hipL', 'knL', 'hipR', 'knR']);
    expect(res.swapped).toBe(true);
    expect(res.ctIsGLB).toBe(true);
    expect(res.remappedIdx).toEqual([3, 0]);
    expect(res.invPreserved).toBe(true);
    expect(res.zombieAppliedOnGlb).toBe(true);
    expect(res.zombieRestoredOnGlb).toBe(true);
    expect(res.hitboxPreserved).toBe(true);
    expect(res.shadowUsesOnly).toBe(true);
    expect(res.linearizedOk).toBe(true);
  }, 25_000);

  it('verifies v5.0 weapons.js balance fixes, all 32 weapons / 21 skins / 6 charms, True 3D ADS optics, Gunsmith 2.0, and zero #opticScope sticker', () => {
    // Static check: #opticScope 2D sticker completely removed & exact 28-script order in index.html
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(SANDSTORM_DIR, 'css', 'style.css'), 'utf8');
    const hudJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8');
    expect(html).not.toContain('opticScope');
    expect(css).not.toContain('opticScope');
    expect(hudJs).not.toContain('opticScope');

    const loadedScripts = [...html.matchAll(/<script\s+src="(js\/[^"]+)"><\/script>/g)].map((m) => m[1]);
    expect(loadedScripts).toEqual([
      'js/core.js',
      'js/account.js',
      'js/audio.js',
      'js/textures.js',
      'js/skins.js',
      'js/cosmetics-v9.js',
      'js/gunsmith.js',
      'js/optics.js',
      'js/qol-tactics.js',
      'js/training-counterstrafe.js',
      'js/adaptive-gfx.js',
      'js/env-destruct-doors.js',
      'js/volumetric-util.js',
      'js/weather-presets.js',
      'js/world.js',
      'js/map.js',
      'js/maps-v5.js',
      'js/maps-v9.js',
      'js/nav.js',
      'js/weapons.js',
      'js/weapons-v9.js',
      'js/gltf-models.js',
      'js/models.js',
      'js/effects.js',
      'js/ragdoll.js',
      'js/actor.js',
      'js/bot.js',
      'js/viewmodel.js',
      'js/contracts.js',
      'js/parkour.js',
      'js/modes-fun.js',
      'js/modes-v9.js',
      'js/replay-timeline.js',
      'js/achievements-v9.js',
      'js/training-retake.js',
      'js/training-nades.js',
      'js/killcam-mvp.js',
      'js/perf-diag.js',
      'js/touch-hud.js',
      'js/hud.js',
      'js/lobby-ui.js',
      'js/net.js',
      'js/game.js',
      'js/feedback.js',
      'js/main.js',
    ]);

    const res = vm.runInContext(
      `(() => {
        const newWeapons = ['m249', 'negev', 'vector', 'aa12', 'scar20', 'barrett', 'elite', 'revolver', 'm9', 'katana', 'tomahawk'];
        const missingWeapons = newWeapons.filter((id) => !WEAPONS[id]);
        const builtModels = {};
        for (const wid of [...newWeapons, 'aug', 'sg553', 'p90', 'zombie_claws']) {
          const m = Models.weapon(wid, 'magma', { viewmodel: true, wear: 0.15, charm: 'charm_karambit' });
          builtModels[wid] = {
            hasRoot: !!(m && m.group),
            hasAdsAnchor: !!(m && m.adsAnchor),
            hasCharmAnchor: !!(m && m.charmAnchor),
          };
        }

        // Verify True 3D ADS alignment centers adsAnchor near x=0, y=0 for AUG / SG553 / P90 / Vector
        const adsOffsets = {};
        for (const wid of ['aug', 'sg553', 'p90', 'vector']) {
          const vmInst = new ViewModel();
          const fakeActor = {
            alive: true,
            team: 'CT',
            isPlayer: true,
            scoped: 1,
            adsAmount: 1,
            weapon: { id: wid, def: WEAPONS[wid], mag: 30, reserve: 90 },
            def: WEAPONS[wid],
            events: [],
            vel: new THREE.Vector3(),
            yaw: 0,
            pitch: 0,
            duckAmt: 0,
            sprinting: false,
            sliding: false,
            hspeed: () => 0,
            slideAmt: 0,
            onGround: true,
            crouchT: 0,
            reloading: 0,
            drawT: 0,
            inspectT: 0,
            recoilIdx: 0,
            recoilPitch: 0,
            recoilYaw: 0,
            chargeT: 0,
            dualHand: 0,
            swingT: 0,
            isZombie: false,
            isHero: false,
          };
          vmInst.setWeapon(wid, 'default', 0);
          const idQuat = new THREE.Quaternion();
          for (let i = 0; i < 60; i++) vmInst.update(1 / 60, fakeActor, idQuat, 0, 0, 1);
          vmInst.scene.updateMatrixWorld(true);
          const anchor = vmInst.cur && vmInst.cur.adsAnchor;
          const pos = anchor ? anchor.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(99, 99, 99);
          adsOffsets[wid] = { x: pos.x, y: pos.y, z: pos.z };
        }

        Skins.update(0.016, 1.5);
        Optics.updateOptics(0.016, 1.5);
        const charmsBuilt = ['charm_karambit', 'charm_mars', 'charm_he', 'charm_dice', 'charm_virus', 'charm_crown']
          .every((cid) => !!Gunsmith.buildCharm(cid));

        return {
          armoryCount: ARMORY_WEAPONS.length,
          knivesCount: KNIVES.length,
          skinsCount: Skins.LIST.length,
          charmsCount: Skins.CHARMS.length,
          missingWeapons,
          augRecover: WEAPONS.aug.recoilRecover,
          sg553Recover: WEAPONS.sg553.recoilRecover,
          xmSpread: WEAPONS.xm1014.spread,
          xmInaccStand: WEAPONS.xm1014.inaccStand,
          m4a4Price: WEAPONS.m4a4.price,
          p90Reward: WEAPONS.p90.killReward,
          p90Ads: !!WEAPONS.p90.scope && WEAPONS.p90.opticType === 'holo',
          molyDpsMin: WEAPONS.molotov.dpsMin,
          molyPen: WEAPONS.molotov.armorPen,
          allHaveKnockback: ARMORY_WEAPONS.every((id) => typeof WEAPONS[id].zombieKnockback === 'number' && WEAPONS[id].zombieKnockback > 0),
          builtModels,
          adsOffsets,
          charmsBuilt,
          hasZombieClaws: !!WEAPONS.zombie_claws,
        };
      })()`,
      ctx,
    ) as {
      armoryCount: number;
      knivesCount: number;
      skinsCount: number;
      charmsCount: number;
      missingWeapons: string[];
      augRecover: number;
      sg553Recover: number;
      xmSpread: number;
      xmInaccStand: number;
      m4a4Price: number;
      p90Reward: number;
      p90Ads: boolean;
      molyDpsMin: number;
      molyPen: number;
      allHaveKnockback: boolean;
      builtModels: Record<string, { hasRoot: boolean; hasAdsAnchor: boolean; hasCharmAnchor: boolean }>;
      adsOffsets: Record<string, { x: number; y: number; z: number }>;
      charmsBuilt: boolean;
      hasZombieClaws: boolean;
    };

    expect(res.armoryCount).toBe(32);
    expect(res.knivesCount).toBe(6);
    expect(res.skinsCount).toBe(21);
    expect(res.charmsCount).toBe(7); // 'none' + 6 charms
    expect(res.missingWeapons).toEqual([]);
    expect(res.hasZombieClaws).toBe(true);
    expect(res.augRecover).toBeGreaterThanOrEqual(48);
    expect(res.sg553Recover).toBeGreaterThanOrEqual(48);
    expect(res.xmSpread).toBeLessThanOrEqual(12);
    expect(res.xmInaccStand).toBeLessThanOrEqual(15);
    expect(res.m4a4Price).toBe(3000);
    expect(res.p90Reward).toBe(450);
    expect(res.p90Ads).toBe(true);
    expect(res.molyDpsMin).toBeGreaterThanOrEqual(45);
    expect(res.molyPen).toBeGreaterThanOrEqual(0.8);
    expect(res.allHaveKnockback).toBe(true);
    expect(res.charmsBuilt).toBe(true);

    for (const [wid, m] of Object.entries(res.builtModels)) {
      expect(m.hasRoot, `model ${wid} root`).toBe(true);
    }
    for (const [wid, pos] of Object.entries(res.adsOffsets)) {
      expect(Math.abs(pos.x), `${wid} ADS center X`).toBeLessThan(0.02);
      expect(Math.abs(pos.y), `${wid} ADS center Y`).toBeLessThan(0.02);
    }
  });

  it('executes real Game.detonate HE grenade capsule math (<=1.6m lethal vs full armor, 3m ~65, 5m ~38, >8m = 0, low-curb clearance & breakable shatter)', () => {
    const res = vm.runInContext(
      `(() => {
        const testHeAt = (distX, opts = {}) => {
          const scene = new THREE.Scene();
          const world = new World();
          world.add(-20, -1, -20, 20, 0, 20, 'stone');
          if (opts.lowCurb) {
            // 0.45m high low curb between grenade and victim feet
            world.add(distX * 0.5 - 0.15, 0, -2, distX * 0.5 + 0.15, 0.45, 2, 'concrete');
          }
          let brkMesh = null;
          if (opts.breakable) {
            brkMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1), new THREE.MeshBasicMaterial());
            world.addBreakable({ id: 'test_glass_1', min: [2, 0, -1], max: [2.2, 2, 1], hp: 40, kind: 'glass', mesh: brkMesh });
          }
          world.build();
          Effects.init(scene, world);

          const g = Object.create(Game.prototype);
          g.scene = scene; g.world = world; g.camera = new THREE.PerspectiveCamera();
          g.camera.position.set(0, 1.6, 15);
          g.time = 5; g.tickCount = 1; g.shake = 0;
          g.actors = []; g.timers = []; g.smokes = []; g.fires = []; g.ragdolls = []; g.drops = [];
          g.grenades = []; g.decoys = []; g.decoyBlips = []; g.pings = [];
          g.net = null; g.client = false;
          g.opts = { mode: 'comp', ff: false, mutators: [] };
          g.mode = { id: 'comp', phase: 'live', onKill() {} };
          g.blackboard = { CT: g._newBlackboard(), T: g._newBlackboard() };
          g.emit = () => {}; g.emitSnd = () => {}; g.playAt = () => {}; g.noise = () => {};

          const thrower = new Actor(g, { name: 'Thrower', team: 'CT', isPlayer: true });
          const victim = new Actor(g, { name: 'Victim', team: 'T', isBot: true });
          g.player = thrower;
          g.actors = [thrower, victim];
          thrower.alive = true; thrower.pos.set(-12, 0, 0);
          victim.alive = true; victim.pos.set(0, 0, 0);
          victim.hp = 100; victim.armor = 100; victim.helmet = true;
          victim.model = new Models.Humanoid('T');
          scene.add(victim.model.root);

          g.detonate({ id: 'he', owner: thrower, pos: new THREE.Vector3(distX, opts.y ?? 0.05, 0) });
          return {
            hpLeft: victim.hp,
            dmgTaken: 100 - victim.hp,
            alive: victim.alive,
            brokenIds: world.getBrokenBreakableIds(),
          };
        };

        return {
          atFeet: testHeAt(0.0, { y: 0.05 }),
          atCoreEdge: testHeAt(1.6, { y: 0.5 }),
          at3m: testHeAt(3.0, { y: 0.5 }),
          at5m: testHeAt(5.0, { y: 0.5 }),
          at8_1m: testHeAt(8.1, { y: 0.5 }),
          overCurb: testHeAt(1.2, { y: 0.05, lowCurb: true }),
          glassShatter: testHeAt(0.5, { y: 0.5, breakable: true }),
        };
      })()`,
      ctx,
    ) as {
      atFeet: { hpLeft: number; dmgTaken: number; alive: boolean };
      atCoreEdge: { hpLeft: number; dmgTaken: number; alive: boolean };
      at3m: { hpLeft: number; dmgTaken: number; alive: boolean };
      at5m: { hpLeft: number; dmgTaken: number; alive: boolean };
      at8_1m: { hpLeft: number; dmgTaken: number; alive: boolean };
      overCurb: { hpLeft: number; dmgTaken: number; alive: boolean };
      glassShatter: { brokenIds: string[] };
    };

    expect(res.atFeet.alive).toBe(false);
    expect(res.atFeet.dmgTaken).toBeGreaterThanOrEqual(100);
    expect(res.atCoreEdge.alive).toBe(false);
    expect(res.atCoreEdge.dmgTaken).toBeGreaterThanOrEqual(100);
    expect(res.at3m.alive).toBe(true);
    expect(res.at3m.dmgTaken).toBeGreaterThanOrEqual(60);
    expect(res.at3m.dmgTaken).toBeLessThanOrEqual(70);
    expect(res.at5m.alive).toBe(true);
    expect(res.at5m.dmgTaken).toBeGreaterThanOrEqual(34);
    expect(res.at5m.dmgTaken).toBeLessThanOrEqual(43);
    expect(res.at8_1m.dmgTaken).toBe(0);
    expect(res.overCurb.alive).toBe(false);
    expect(res.glassShatter.brokenIds).toContain('test_glass_1');
  });

  it('verifies v5.0 World primitives (SurfPrism/JumpPad/Ladder/Breakable), Contracts (3 daily/3 weekly), Parkour, FunModes (Zombie/KnifeArena), and KillcamMVP', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World();
        w.add(-20, -1, -20, 20, 0, 20, 'stone');
        w.addSurfPrism({ id: 'surf_1', min: [-4, 0, -10], max: [4, 4, -2], slopeAxis: 'x', slopeDir: 1, wedge: 'double' });
        w.addJumpPad({ id: 'jp_1', min: [6, 0, -2], max: [8, 0.5, 2], impulse: [0, 12, -8], cooldown: 0.4 });
        w.addLadder({ id: 'lad_1', min: [-8, 0, -1], max: [-7.5, 5, 1], normal: [1, 0] });
        const glassMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.1), new THREE.MeshBasicMaterial());
        w.addBreakable({ id: 'brk_1', min: [0, 0, 5], max: [2, 2, 5.2], hp: 30, kind: 'glass', mesh: glassMesh });
        w.build();

        const jpHit = w.checkJumpPad(new THREE.Vector3(7, 0.1, 0), 0.35, 1.75);
        const ladHit = w.checkLadder(new THREE.Vector3(-7.6, 1.5, 0), 0.35, 1.75);
        const rayBefore = w.raycast(1, 1, 3, 0, 0, 1, 6, {});
        const dmgRes = w.damageBreakable('brk_1', 50);
        const brokenList = w.getBrokenBreakableIds();
        w.resetBreakables();
        const afterReset = w.getBrokenBreakableIds();
        w.syncBrokenBreakables(['brk_1'], false);
        const afterSync = w.getBrokenBreakableIds();

        const summary = Contracts.getSummary();
        const bronze = Contracts.getMastery('ak47');

        return {
          jpOk: !!(jpHit && jpHit.id === 'jp_1'),
          ladOk: !!(ladHit && ladHit.id === 'lad_1'),
          rayHitBreakable: rayBefore ? rayBefore.breakableId : null,
          brkBroken: !!(dmgRes && dmgRes.broken),
          brokenList,
          afterReset,
          afterSync,
          dailyCount: summary.daily.length,
          weeklyCount: summary.weekly.length,
          masteryValid: !!(bronze && typeof bronze.tier === 'string'),
          hasParkourApi: typeof Parkour.getHudState === 'function' && typeof Parkour.formatTime === 'function',
          hasFunModesApi: typeof FunModes.getHudState === 'function' && typeof FunModes.createZombieMode === 'function' && typeof FunModes.createKnifeArenaMode === 'function',
          hasKillcamApi: typeof KillcamMVP.getState === 'function' && typeof KillcamMVP.startMvpPodium === 'function',
        };
      })()`,
      ctx,
    ) as {
      jpOk: boolean;
      ladOk: boolean;
      rayHitBreakable: string | null;
      brkBroken: boolean;
      brokenList: string[];
      afterReset: string[];
      afterSync: string[];
      dailyCount: number;
      weeklyCount: number;
      masteryValid: boolean;
      hasParkourApi: boolean;
      hasFunModesApi: boolean;
      hasKillcamApi: boolean;
    };

    expect(res.jpOk).toBe(true);
    expect(res.ladOk).toBe(true);
    expect(res.rayHitBreakable).toBe('brk_1');
    expect(res.brkBroken).toBe(true);
    expect(res.brokenList).toEqual(['brk_1']);
    expect(res.afterReset).toEqual([]);
    expect(res.afterSync).toEqual(['brk_1']);
    expect(res.dailyCount).toBe(3);
    expect(res.weeklyCount).toBe(3);
    expect(res.masteryValid).toBe(true);
    expect(res.hasParkourApi).toBe(true);
    expect(res.hasFunModesApi).toBe(true);
    expect(res.hasKillcamApi).toBe(true);
  });

  it('verifies v5.1 CS2/CF scope specs, dynamic Parkour primitives, Ladder top mantle, and ephemeral TestFire cosmetics without mutating Settings.data', () => {
    const res = vm.runInContext(
      `(() => {
        // 1. v5.1 CS2/CF Scope Specs
        const awpSpec = Optics.getScopeSpec('awp');
        const ssgSpec = Optics.getScopeSpec('ssg08');
        const scarSpec = Optics.getScopeSpec('scar20');
        const barrettSpec = Optics.getScopeSpec('barrett');

        // 2. Dynamic World Primitives: MovingPlatform, CrumbleTile, HazardLaser
        const w = new World();
        w.add(-20, -1, -20, 20, 0, 20, 'stone');
        const mpMesh = new THREE.Mesh(new THREE.BoxGeometry(3, 0.4, 3), new THREE.MeshBasicMaterial());
        w.addMovingPlatform({ id: 'mp_1', size: [3, 0.4, 3], startPos: [0, 1.0, 0], endPos: [4, 1.0, 0], speed: 1.5, phase: 0, mesh: mpMesh });
        const ctMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 2), new THREE.MeshBasicMaterial());
        w.addCrumbleTile({ id: 'ct_1', min: [6, 0.8, -1], max: [8, 1.0, 1], delay: 0.4, respawn: 1.0, mesh: ctMesh });
        const hlMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4), new THREE.MeshBasicMaterial());
        w.addHazardLaser({ id: 'hl_1', p0: [-4, 1.35, -4], p1: [4, 1.35, -4], moveAxis: [0, 0, 0], moveRange: 0, speed: 0, phase: 0, radius: 0.16, mesh: hlMesh });
        // Ladder leading onto an elevated roof at y=5.0
        w.add(-12, 0, -2, -8, 5.0, 2, 'concrete');
        w.addLadder({ id: 'lad_roof', min: [-8.0, 0, -1], max: [-7.55, 5.0, 1], normal: [1, 0] });
        w.build();

        w.updateDynamic(0.1, 0.1);
        const mp0 = w.movingPlatforms[0];
        const mpSupport = w.getSupportingMovingPlatform(new THREE.Vector3(mp0.pos[0], mp0.topY + 0.02, mp0.pos[2]), 0.35);

        let crumbleBrokenCount = 0;
        w.onCrumbleBreak = () => { crumbleBrokenCount++; };
        const trigRes = w.triggerCrumbleTile('ct_1');
        for (let i = 0; i < 32; i++) w.updateDynamic(1 / 64, 0.1 + (i + 1) / 64);
        const tileBroken = w.crumbleTiles[0].broken;
        for (let i = 0; i < 72; i++) w.updateDynamic(1 / 64, 0.6 + (i + 1) / 64);
        const tileRespawned = !w.crumbleTiles[0].broken;

        const laserHitStanding = !!w.checkHazardLaser(new THREE.Vector3(0, 0, -4), 0.35, 1.75);
        const laserHitCrouching = !!w.checkHazardLaser(new THREE.Vector3(0, 0, -4), 0.35, 1.05);

        // 3. Ladder top mantle test
        const g = Object.create(Game.prototype);
        g.world = w; g.time = 1; g.opts = { mode: 'parkour', mutators: [] };
        g.mode = { id: 'parkour', phase: 'live' };
        g.map = { inSite: () => null };
        g.emitSnd = () => {};
        const climber = new Actor(g, { name: 'Climber', team: 'CT', isPlayer: true });
        climber.alive = true;
        climber.pos.set(-7.62, 0.4, 0);
        climber.yaw = Math.PI * 0.5; // face -X toward ladder
        climber.pitch = 0.5;
        climber.cmd.fwd = 1;
        let sawOnLadder = false;
        let landedOnRoof = false;
        for (let i = 0; i < 180; i++) {
          climber.simulate(1 / 64);
          if (climber.onLadder) sawOnLadder = true;
          if (climber.onGround && climber.pos.y >= 4.9 && climber.pos.x < -8.05) {
            landedOnRoof = true;
            break;
          }
        }

        // 4. TestFire ephemeral overrides for rifles & knives WITHOUT mutating Settings.data
        const savedAkSkin = Settings.data.skins.ak47 || 'default';
        const savedCharm = Settings.data.weaponCharms?.ak47 || 'none';
        const savedWear = Settings.data.weaponWear?.ak47;
        climber._overrideSkinWeapon = 'ak47';
        climber.overrideSkin = 'asiimov';
        climber.overrideWear = 0.04;
        climber.overrideCharm = 'charm_crown';
        const akSkinInTestFire = climber.skinOf('ak47');
        const akWearInTestFire = climber.wearOf('ak47');
        const akCharmInTestFire = climber.charmOf('ak47');
        const otherWeaponUnaffected = climber.skinOf('m4a4') !== 'asiimov';
        const settingsMutated = (Settings.data.skins.ak47 || 'default') !== savedAkSkin
          || (Settings.data.weaponCharms?.ak47 || 'none') !== savedCharm
          || Settings.data.weaponWear?.ak47 !== savedWear;

        return {
          awpStyle: awpSpec?.reticleStyle,
          ssgStyle: ssgSpec?.reticleStyle,
          scarStyle: scarSpec?.reticleStyle,
          barrettStyle: barrettSpec?.reticleStyle,
          barrettRangefinder: !!barrettSpec?.rangefinder,
          barrettZooms: barrettSpec?.zoomLevels,
          mpSupportOk: !!(mpSupport && mpSupport.id === 'mp_1' && Math.abs(mpSupport.dx) > 0),
          crumbleOk: !!(trigRes?.triggered && tileBroken && crumbleBrokenCount === 1 && tileRespawned),
          laserHitStanding,
          laserHitCrouching,
          sawOnLadder,
          landedOnRoof,
          akSkinInTestFire,
          akWearInTestFire,
          akCharmInTestFire,
          otherWeaponUnaffected,
          settingsMutated,
        };
      })()`,
      ctx,
    ) as {
      awpStyle: string;
      ssgStyle: string;
      scarStyle: string;
      barrettStyle: string;
      barrettRangefinder: boolean;
      barrettZooms: number[];
      mpSupportOk: boolean;
      crumbleOk: boolean;
      laserHitStanding: boolean;
      laserHitCrouching: boolean;
      sawOnLadder: boolean;
      landedOnRoof: boolean;
      akSkinInTestFire: string;
      akWearInTestFire: number;
      akCharmInTestFire: string;
      otherWeaponUnaffected: boolean;
      settingsMutated: boolean;
    };

    expect(res.awpStyle).toBe('cs2_duplex');
    expect(res.ssgStyle).toBe('cs2_duplex');
    expect(res.scarStyle).toBe('scar_bdc');
    expect(res.barrettStyle).toBe('barrett_cf');
    expect(res.barrettRangefinder).toBe(true);
    expect(res.barrettZooms).toEqual([4.0, 8.0]);
    expect(res.mpSupportOk).toBe(true);
    expect(res.crumbleOk).toBe(true);
    expect(res.laserHitStanding).toBe(true);
    expect(res.laserHitCrouching).toBe(false);
    expect(res.sawOnLadder).toBe(true);
    expect(res.landedOnRoof).toBe(true);
    expect(res.akSkinInTestFire).toBe('asiimov');
    expect(res.akWearInTestFire).toBe(0.04);
    expect(res.akCharmInTestFire).toBe('charm_crown');
    expect(res.otherWeaponUnaffected).toBe(true);
    expect(res.settingsMutated).toBe(false);
  });

  it('verifies 3D I Wanna map (iwanna) 7-stage primitives, anti-skip save guard, dodge crystal, double-jump & zero hints', () => {
    const res = vm.runInContext(
      `(() => {
        const scene = new THREE.Scene();
        const world = new World();
        const map = MapGen.build(world, scene, null, 'iwanna');
        const spikes = (world.spikeTraps || []).length;
        const projs = (world.trollProjectiles || []).length;
        const fakes = (world.fakeBlocks || []).length;
        const crystals = (world.saveCrystals || []).length;
        const crushers = (world.crushers || []).length;
        const pendulumSaws = (world.pendulumSaws || []).length;
        const conveyors = (world.conveyors || []).length;
        const springTraps = (world.springTraps || []).length;
        const vanishBlocks = (world.vanishBlocks || []).length;
        const gravityZones = (world.gravityZones || []).length;

        const realCrystal = (world.saveCrystals || []).find((c) => !c.fake && !c.dodgeOffset);
        const dodgeCrystal = (world.saveCrystals || []).find((c) => !c.fake && c.dodgeOffset);
        const fakeCrystal = (world.saveCrystals || []).find((c) => c.fake);
        const invBlock = (world.fakeBlocks || []).find((b) => b.kind === 'invisible');

        let realHit = null;
        if (realCrystal) {
          const p = realCrystal.pos;
          realHit = world.hitSaveOrInvisible(p.x - 3, p.y, p.z, 1, 0, 0, 10);
        }
        let dodgeHit1 = null, dodgeHit2 = null;
        if (dodgeCrystal) {
          const p = dodgeCrystal.pos;
          dodgeHit1 = world.hitSaveOrInvisible(p.x - 3, p.y, p.z, 1, 0, 0, 10);
          const p2 = dodgeCrystal.pos;
          dodgeHit2 = world.hitSaveOrInvisible(p2.x - 3, p2.y, p2.z, 1, 0, 0, 10);
        }
        let fakeHit = null;
        if (fakeCrystal) {
          const p = fakeCrystal.pos;
          fakeHit = world.hitSaveOrInvisible(p.x - 3, p.y, p.z, 1, 0, 0, 10);
        }
        let invHit = null;
        if (invBlock) {
          const cx = invBlock.center.x, cy = invBlock.center.y, cz = invBlock.center.z;
          invHit = world.hitSaveOrInvisible(cx - 4, cy, cz, 1, 0, 0, 12);
        }

        // Verify double-jump + anti-skip save guard + zero death hint
        const gStub = {
          world, map, scene, time: 1, opts: { mode: 'parkour', map: 'iwanna', mutators: [] },
          mode: null, actors: [],
          emit() {}, emitSnd() {}, playAt() {}, noise() {},
        };
        const a = new Actor(gStub, { name: 'Kid', team: 'CT', isPlayer: true });
        gStub.player = a;
        gStub.actors = [a];
        const pk = Parkour.createMode(gStub);
        gStub.mode = pk;
        a.alive = true;

        // Anti-skip 1: shooting CP 3 while at CP 0 MUST NOT skip
        a.pos.set(22.4, 2.6, -2.2);
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 3, pos: { x: 24, y: 3.6, z: -2.2 }, dist: 2.0 });
        const cpAfterSkipAttempt = pk.cpIndex;

        // Anti-skip 2: shooting CP 1 from 20m away MUST NOT advance
        a.pos.set(0, 0, 39.0);
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 1, pos: { x: -3.6, y: 1.95, z: 18.2 }, dist: 21.0 });
        const cpAfterFarShot = pk.cpIndex;

        // Legitimate near sequential shot to CP 1 (<7.5m) MUST advance
        a.pos.set(-1.5, 0.6, 18.2);
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 1, pos: { x: -3.6, y: 1.95, z: 18.2 }, dist: 2.5 });
        const cpAfterNearShot = pk.cpIndex;

        // Trigger death -> verify zero hint reason on iwanna
        pk.triggerTrollDeath('apple', 'should be ignored');
        const deathReason = pk.trollDeath ? pk.trollDeath.reason : 'missing';
        pk.teleportBack(true);

        // Verify double-jump
        a.enableDoubleJump = true;
        a.alive = true;
        a.pos.set(0, 4.0, 0);
        a.vel.set(0, -1.5, 0);
        a.onGround = false;
        a.doubleJumpUsed = false;
        a.cmd = { fwd: 0, side: 0, jump: true, jumpPressed: true, duck: false, walk: false, fire: false, alt: false, yaw: 0, pitch: 0 };
        a.simulate(1 / 64);
        const vyAfterDoubleJump = a.vel.y;
        const djUsed = !!a.doubleJumpUsed;

        if (pk.dispose) pk.dispose();
        world.resetTroll(true);
        return {
          isIwanna: !!map.isIwanna,
          cpCount: (map.parkourCheckpoints || []).length,
          spikes, projs, fakes, crystals,
          crushers, pendulumSaws, conveyors, springTraps, vanishBlocks, gravityZones,
          realHitType: realHit && realHit.type,
          dodgeHit1Type: dodgeHit1 && dodgeHit1.type,
          dodgeHit2Type: dodgeHit2 && dodgeHit2.type,
          fakeHitType: fakeHit && fakeHit.type,
          invHitType: invHit && invHit.type,
          cpAfterSkipAttempt,
          cpAfterFarShot,
          cpAfterNearShot,
          deathReason,
          vyAfterDoubleJump,
          djUsed,
        };
      })()`,
      ctx,
    ) as {
      isIwanna: boolean;
      cpCount: number;
      spikes: number;
      projs: number;
      fakes: number;
      crystals: number;
      crushers: number;
      pendulumSaws: number;
      conveyors: number;
      springTraps: number;
      vanishBlocks: number;
      gravityZones: number;
      realHitType: string | null;
      dodgeHit1Type: string | null;
      dodgeHit2Type: string | null;
      fakeHitType: string | null;
      invHitType: string | null;
      cpAfterSkipAttempt: number;
      cpAfterFarShot: number;
      cpAfterNearShot: number;
      deathReason: string;
      vyAfterDoubleJump: number;
      djUsed: boolean;
    };

    expect(res.isIwanna).toBe(true);
    expect(res.cpCount).toBe(16);
    expect(res.spikes).toBeGreaterThanOrEqual(6);
    expect(res.projs).toBeGreaterThanOrEqual(7);
    expect(res.fakes).toBeGreaterThanOrEqual(8);
    expect(res.crystals).toBeGreaterThanOrEqual(14);
    expect(res.crushers).toBeGreaterThanOrEqual(3);
    expect(res.pendulumSaws).toBeGreaterThanOrEqual(4);
    expect(res.conveyors).toBeGreaterThanOrEqual(2);
    expect(res.springTraps).toBeGreaterThanOrEqual(2);
    expect(res.vanishBlocks).toBeGreaterThanOrEqual(4);
    expect(res.gravityZones).toBeGreaterThanOrEqual(1);
    expect(res.realHitType).toBe('save');
    expect(res.dodgeHit1Type).toBe('dodge_save');
    expect(res.dodgeHit2Type).toBe('save');
    expect(res.fakeHitType).toBe('fake_save');
    expect(res.invHitType).toBe('invisible');
    expect(res.cpAfterSkipAttempt).toBe(0);
    expect(res.cpAfterFarShot).toBe(0);
    expect(res.cpAfterNearShot).toBe(1);
    expect(res.deathReason).toBe('');
    expect(res.vyAfterDoubleJump).toBeGreaterThan(4.5);
    expect(res.djUsed).toBe(true);
  });

  it('enforces AGENTS.md anti-flicker invariants: zero unsafe GLSL pow() NaN bombs, Bloom NaN firewall, and zero coplanar parkour floors/walls', () => {
    // 1. Static GLSL shader audit across public/sandstorm/js/*.js and public/sandstorm/lib/{Sky,FXAAShader,LuminosityHighPassShader,UnrealBloomPass}.js
    const jsDir = path.join(SANDSTORM_DIR, 'js');
    const libDir = path.join(SANDSTORM_DIR, 'lib');
    const jsFiles = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'));
    const libShaderFiles = ['Sky.js', 'FXAAShader.js', 'LuminosityHighPassShader.js', 'UnrealBloomPass.js'];
    const unsafePowPatterns: Array<{ name: string; re: RegExp }> = [
      { name: 'pow(1.0 - max(dot(...), 0.0), ...)', re: /\bpow\s*\(\s*1\.0\s*-\s*max\s*\(\s*dot\s*\(/ },
      { name: 'pow(1.0 - dot(...), ...)', re: /\bpow\s*\(\s*1\.0\s*-\s*dot\s*\(/ },
      { name: 'pow(max(0.0, ...), ...)', re: /\bpow\s*\(\s*max\s*\(\s*0\.0\s*,/ },
      { name: 'pow(c, vec3(1.0 / 2.4)) without positive floor', re: /\bpow\s*\(\s*c\s*,\s*vec3\s*\(\s*1\.0\s*\/\s*2\.4\s*\)\s*\)/ },
      { name: 'pow(dist, ...) without positive floor', re: /\bpow\s*\(\s*dist\s*,/ },
      { name: 'pow(texColor, ...) without positive floor', re: /\bpow\s*\(\s*texColor\s*,/ },
    ];
    const violations: string[] = [];
    for (const file of jsFiles) {
      const src = fs.readFileSync(path.join(jsDir, file), 'utf8');
      for (const pat of unsafePowPatterns) {
        if (pat.re.test(src)) {
          violations.push(`js/${file}: ${pat.name}`);
        }
      }
    }
    for (const file of libShaderFiles) {
      const src = fs.readFileSync(path.join(libDir, file), 'utf8');
      for (const pat of unsafePowPatterns) {
        if (pat.re.test(src)) {
          violations.push(`lib/${file}: ${pat.name}`);
        }
      }
      // Every GLSL pow() call in scanned lib shaders (outside comments & Math.pow) must guard its base with max(...)
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      const powRe = /(?<!Math\.)\bpow\s*\(\s*([^,]+)/g;
      for (const match of stripped.matchAll(powRe)) {
        const baseExpr = (match[1] || '').trim();
        if (!/^max\s*\(/.test(baseExpr)) {
          violations.push(`lib/${file}: unguarded GLSL pow(${baseExpr}, ...)`);
        }
      }
    }
    expect(violations).toEqual([]);

    // 2. Verify GPU NaN/Inf firewall exists in LuminosityHighPassShader.js and FinalShader (main.js),
    //    including per-tap sanitizeHDR inside radial blur and resolvePass cleanup on composer rebuild
    const highPassSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'lib', 'LuminosityHighPassShader.js'), 'utf8');
    expect(highPassSrc).toContain('texel.r == texel.r');
    const mainSrc = fs.readFileSync(path.join(jsDir, 'main.js'), 'utf8');
    expect(mainSrc).toContain('sanitizeHDR');
    expect(mainSrc).toContain('acc += sanitizeHDR(texture2D(tDiffuse');
    expect(mainSrc).toContain('this.resolvePass = resolvePass');
    expect(mainSrc).toContain('this.resolvePass.material.dispose()');

    // 3. Verify orbital & iwanna have zero overlapping/coplanar solid WorldBoxes (floor/wall Z-fighting guard)
    //    and orbital_deck uses BackSide shadow casting to eliminate self-shadow floor striping
    const geoRes = vm.runInContext(
      `(() => {
        const report = {};
        for (const mapId of ['orbital', 'iwanna']) {
          const w = new World();
          const sc = new THREE.Scene();
          MapGen.build(mapId, w, sc);
          const coplanar = [];
          for (let i = 0; i < w.boxes.length; i++) {
            const a = w.boxes[i];
            for (let j = i + 1; j < w.boxes.length; j++) {
              const b = w.boxes[j];
              const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
              const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
              const oz = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
              const overlap3D = ox > 0.01 && oy > 0.01 && oz > 0.01;
              const coplanarFloor = ox > 0.01 && oz > 0.01 && oy >= -0.01 && (Math.abs(a.maxY - b.maxY) < 0.015 || Math.abs(a.minY - b.minY) < 0.015);
              if (overlap3D || coplanarFloor) {
                coplanar.push({ i, j, a: [a.minX, a.minY, a.minZ, a.maxX, a.maxY, a.maxZ], b: [b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ] });
              }
            }
          }
          let deckShadowSide = null;
          sc.traverse((o) => {
            if (o.isMesh && o.name === 'batch_orbital_deck' && o.material) {
              deckShadowSide = o.material.shadowSide;
            }
          });
          report[mapId] = { coplanar, deckShadowSide };
        }
        return report;
      })()`,
      ctx,
    ) as Record<string, { coplanar: unknown[]; deckShadowSide: number | null }>;

    expect(geoRes.orbital.coplanar).toEqual([]);
    expect(geoRes.iwanna.coplanar).toEqual([]);
    expect(geoRes.orbital.deckShadowSide).toBe(1);
    expect(geoRes.iwanna.deckShadowSide).toBe(1);
  });

  it('prevents fake-save auto-checkpointing, disables ghost runner, and verifies iwanna trap & spring efficacy', () => {
    const res = vm.runInContext(
      `(() => {
        const world = new World();
        const scene = new THREE.Scene();
        const map = MapGen.build('iwanna', world, scene);
        const gStub = {
          world, map, scene, time: 1, opts: { mode: 'parkour', map: 'iwanna', mutators: [] },
          mode: null, actors: [],
          emit() {}, emitSnd() {}, playAt() {}, noise() {}, center() {}, sound2d() {},
        };
        const a = new Actor(gStub, { name: 'Kid', team: 'CT', isPlayer: true });
        gStub.player = a;
        gStub.actors = [a];
        const pk = Parkour.createMode(gStub);
        gStub.mode = pk;
        pk.setup();

        // 1. Ghost runner permanently removed (no auto-running figure)
        const ghostMeshNull = pk.ghostMesh === null;
        const ghostInitOff = pk.ghostEnabled === false;
        const ghostToggleRes = pk.toggleGhost();
        const hudGhost = pk.getHudState();

        // 2. Manual E save is disabled on iwanna
        a.onGround = true;
        const manualSaveAllowed = pk.savePoint();

        // 3. Walk sequentially CP 0 -> CP 1 -> CP 2 -> Stage 2 fake-save hall without auto-saving!
        a.pos.set(0, 0.6, 18.2);
        pk.tick(1 / 60); // transitions ready -> running & marks _maxReachedCp = 1, MUST NOT save cpIndex
        const cpWalk1 = pk.cpIndex;
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 1, pos: { x: -3.6, y: 1.95, z: 18.2 }, dist: 3.6 });
        const cpShot1 = pk.cpIndex;

        a.pos.set(0, 1.4, -2.2);
        pk.tick(1 / 60);
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 2, pos: { x: 0, y: 2.75, z: -4.4 }, dist: 2.2 });
        const cpShot2 = pk.cpIndex;

        // Walk into Stage 2 fake-save hall -> MUST NOT advance cpIndex to 3!
        a.pos.set(22.4, 2.6, -2.2);
        pk.tick(1 / 60);
        const cpWalkFakeHall = pk.cpIndex;

        // Shooting real crystal CP 3 from inside fake-save hall MUST NOT save (off platform)
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 3, pos: { x: 23.6, y: 5.15, z: 5.4 }, dist: 7.8 });
        const cpSnipeReal3FromHall = pk.cpIndex;

        // Touch/shoot fake save crystal -> kills player & respawns back at CP 2 (NOT CP 3!)
        pk.onSaveBlasterHit({ type: 'fake_save', cpIndex: 3, pos: { x: 25.6, y: 3.9, z: -2.2 }, dist: 3.2 });
        const killedByFake = !!(pk.trollDeath && pk.trollDeath.active);
        pk.teleportBack(true);
        const respawnXAfterFake = Math.round(a.pos.x * 10) / 10;
        const cpAfterFakeRespawn = pk.cpIndex;

        // 4. Skipping hidden CP 3 crystal and physically reaching CP 4 MUST allow saving CP 4 (no soft-lock!)
        a.pos.set(41.4, 3.6, -2.0);
        pk.tick(1 / 60);
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 4, pos: { x: 42.8, y: 4.95, z: -2.0 }, dist: 1.4 });
        const cpAfterSkip3To4 = pk.cpIndex;

        // 5. Cross-platform snipe from CP 9 to CP 10 crystal (5.6m) MUST be rejected!
        pk.cpIndex = 9;
        pk._maxReachedCp = 9;
        a.pos.set(1.2, 13.8, 19.0);
        pk.onSaveBlasterHit({ type: 'save', cpIndex: 10, pos: { x: -4.6, y: 15.35, z: 17.4 }, dist: 5.6 });
        const cpAfterCrossPlatSnipe = pk.cpIndex;

        // 6. Walking into golden finish throne after reaching Stage 7 triggers victory without requiring iw_save_14
        pk.cpIndex = 13;
        pk._maxReachedCp = 13;
        a.pos.set(-37.0, 18.6, -48.5);
        pk.tick(1 / 60);
        const stateAfterFinish = pk.state;

        // 7. Trap & physics efficacy checks
        // 7a. iw_spring_boost1 lands inside CP 10 (x: -9.5..-3.2, y = 14.0)
        const sp = world.springTraps.find((s) => s.id === 'iw_spring_boost1');
        let x = (sp.minX + sp.maxX) / 2, y = sp.maxY, z = (sp.minZ + sp.maxZ) / 2;
        let vy = sp.impulse[1];
        const vx = sp.impulse[0], dt = 0.005;
        let springLandX = null;
        for (let i = 0; i < 600; i++) {
          const ny = y + vy * dt - 0.5 * PHYS.gravity * dt * dt;
          x += vx * dt;
          vy -= PHYS.gravity * dt;
          if (vy < 0 && y >= 13.95 && ny <= 14.02 && x >= -9.5 && x <= -3.2) {
            springLandX = x;
            break;
          }
          y = ny;
        }
        // 7b. iw_wallspike_1 extends past bridge center z = -2.2
        const ws = world.spikeTraps.find((s) => s.id === 'iw_wallspike_1');
        const wsMaxZ = ws ? (ws.maxZ + ws.dir[2] * ws.rise) : -99;
        // 7c. iw_phantom_1 sets needsUpdate (increments THREE.Material.version) on step & reset
        const ph = world.fakeBlocks.find((f) => f.id === 'iw_phantom_1');
        const vBeforeStep = ph && ph.paneMat ? ph.paneMat.version : 0;
        world.updateTroll(1 / 60, 2, { x: 0, y: -0.2, z: 28.5 }, PHYS.hullHalf, PHYS.standH);
        const phantomNeedsUpdateOnStep = !!(ph && ph.paneMat && ph.paneMat.transparent === true && ph.paneMat.version > vBeforeStep);
        const vBeforeReset = ph && ph.paneMat ? ph.paneMat.version : 0;
        // 7d. resetTroll restores broken crumble tiles
        const ct = world.crumbleTiles[0];
        if (ct) { ct.state = 'broken'; ct.broken = true; ct.box.disabled = true; }
        world.resetTroll(true, 2);
        const crumbleRestored = !!(ct && ct.state === 'intact' && !ct.box.disabled);
        const phantomNeedsUpdateOnReset = !!(ph && ph.paneMat && ph.paneMat.transparent === false && ph.paneMat.version > vBeforeReset);
        // 7e. Zero projectiles clip straight through crushers
        let projCrusherClip = false;
        for (const tp of world.trollProjectiles) {
          if (!tp.hasTrigger) continue;
          const endY = tp.startPos[1] + (tp.vel[1] / (tp.speed || 1)) * tp.maxDist;
          for (const cr of world.crushers) {
            if (tp.startPos[0] >= cr.minX && tp.startPos[0] <= cr.maxX && tp.startPos[2] >= cr.minZ && tp.startPos[2] <= cr.maxZ) {
              if (tp.startPos[1] > cr.baseMaxY && endY < cr.baseMinY) projCrusherClip = true;
            }
          }
        }

        if (pk.dispose) pk.dispose();
        return {
          ghostMeshNull, ghostInitOff, ghostToggleRes,
          hudHasGhost: hudGhost.hasGhost, hudGhostEnabled: hudGhost.ghostEnabled,
          manualSaveAllowed, cpWalk1, cpShot1, cpShot2, cpWalkFakeHall,
          cpSnipeReal3FromHall, killedByFake, respawnXAfterFake, cpAfterFakeRespawn,
          cpAfterSkip3To4, cpAfterCrossPlatSnipe, stateAfterFinish,
          springLandX, wsMaxZ, phantomNeedsUpdateOnStep, phantomNeedsUpdateOnReset,
          crumbleRestored, projCrusherClip,
        };
      })()`,
      ctx,
    ) as {
      ghostMeshNull: boolean;
      ghostInitOff: boolean;
      ghostToggleRes: boolean;
      hudHasGhost: boolean;
      hudGhostEnabled: boolean;
      manualSaveAllowed: boolean;
      cpWalk1: number;
      cpShot1: number;
      cpShot2: number;
      cpWalkFakeHall: number;
      cpSnipeReal3FromHall: number;
      killedByFake: boolean;
      respawnXAfterFake: number;
      cpAfterFakeRespawn: number;
      cpAfterSkip3To4: number;
      cpAfterCrossPlatSnipe: number;
      stateAfterFinish: string;
      springLandX: number | null;
      wsMaxZ: number;
      phantomNeedsUpdateOnStep: boolean;
      phantomNeedsUpdateOnReset: boolean;
      crumbleRestored: boolean;
      projCrusherClip: boolean;
    };

    expect(res.ghostMeshNull).toBe(true);
    expect(res.ghostInitOff).toBe(true);
    expect(res.ghostToggleRes).toBe(false);
    expect(res.hudHasGhost).toBe(false);
    expect(res.hudGhostEnabled).toBe(false);
    expect(res.manualSaveAllowed).toBe(false);
    expect(res.cpWalk1).toBe(0);
    expect(res.cpShot1).toBe(1);
    expect(res.cpShot2).toBe(2);
    expect(res.cpWalkFakeHall).toBe(2);
    expect(res.cpSnipeReal3FromHall).toBe(2);
    expect(res.killedByFake).toBe(true);
    expect(res.cpAfterFakeRespawn).toBe(2);
    expect(res.respawnXAfterFake).toBe(0);
    expect(res.cpAfterSkip3To4).toBe(4);
    expect(res.cpAfterCrossPlatSnipe).toBe(9);
    expect(res.stateAfterFinish).toBe('finished');
    expect(res.springLandX).not.toBeNull();
    expect(res.springLandX as number).toBeGreaterThan(-9.0);
    expect(res.springLandX as number).toBeLessThan(-3.5);
    expect(res.wsMaxZ).toBeGreaterThan(-2.0);
    expect(res.phantomNeedsUpdateOnStep).toBe(true);
    expect(res.phantomNeedsUpdateOnReset).toBe(true);
    expect(res.crumbleRestored).toBe(true);
    expect(res.projCrusherClip).toBe(false);
  });

  it('delivers realistic melee audio, slash decals, 1P/3P knife choreography, hitstop/bounce, and input buffering', () => {
    const res = vm.runInContext(
      `(() => {
        // 1) Synthesize melee SFX and verify click-free buffers
        Sound.init();
        const ac = Sound.ctx;
        if (ac) { ac.state = 'running'; ac.currentTime = 10.0; }
        const meleeSfx = ['knife_deploy', 'knife_swing', 'knife_heavy_swing', 'knife_wall', 'knife_wall_metal', 'knife_wall_wood', 'knife_flesh', 'knife_stab_flesh'];
        const sfxOk = {};
        for (const name of meleeSfx) {
          const ok = Sound.has(name);
          if (ac) ac.currentTime += 0.25;
          const src = Sound.play(name, { vol: 0.5 });
          const buf = src && src.buffer ? src.buffer : null;
          const ch = buf && buf.getChannelData ? buf.getChannelData(0) : null;
          const len = ch ? ch.length : 0;
          const startAmp = len ? Math.abs(ch[0]) : 1;
          const endAmp = len ? Math.abs(ch[len - 1]) : 1;
          let finite = len > 0;
          if (ch) {
            for (let i = 0; i < len; i += 17) {
              if (!Number.isFinite(ch[i])) { finite = false; break; }
            }
          }
          sfxOk[name] = ok && finite && startAmp < 0.02 && endAmp < 0.01;
        }

        // 2) Verify procedural slashMark & slashArc textures + Effects.knifeImpact / knifeBlood
        const prevSprites = Tex.sprites;
        Tex.sprites = null;
        const genSprites = Tex.makeSprites ? Tex.makeSprites() : (Tex.sprites || {});
        const hasSlashMark = !!(genSprites && genSprites.slashMark);
        const hasSlashArc = !!(genSprites && genSprites.slashArc);
        Tex.sprites = Object.assign({}, prevSprites, genSprites);

        const fxScene = new THREE.Scene();
        const fxWorld = new World();
        fxWorld.add(-4, -1, -4, 4, 0, 4, 'concrete');
        fxWorld.add(-2, 0, -3, 2, 3, -2.6, 'metal');
        fxWorld.build();
        Effects.init(fxScene, fxWorld);
        Effects.knifeImpact(new THREE.Vector3(0, 1.5, -2.5), new THREE.Vector3(0, 0, 1), 'metal', new THREE.Vector3(0, 0, -1), true, -0.56, false);
        Effects.knifeImpact(new THREE.Vector3(0, 1.5, -2.5), new THREE.Vector3(0, 0, 1), 'crate', new THREE.Vector3(0, 0, -1), false, 0.56, false);
        Effects.knifeBlood(new THREE.Vector3(0, 1.4, -1.8), new THREE.Vector3(0, 0, -1), true, true);
        Effects.clearAll();

        // 3) Exercise ViewModel across all 7 melee weapons (draw, slash, stab, hitstop, wall bounce, slashArc bloom ceiling)
        const vmInst = new ViewModel();
        const camQ = new THREE.Quaternion();
        const meleeIds = ['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk', 'zombie_claws'];
        let allMoved = true;
        let slashArcShown = false;
        let arcMaxColor = 0;
        let bflyMoved = false;
        let kbMoved = false;
        let hitstopTriggered = false;
        let bounceTriggered = false;

        for (const kid of meleeIds) {
          const fakeActor = {
            team: 'CT',
            alive: true,
            isPlayer: true,
            onGround: true,
            vel: new THREE.Vector3(),
            yaw: 0,
            duckAmt: 0,
            slideAmt: 0,
            sprinting: false,
            sliding: false,
            scoped: 0,
            adsAmount: 0,
            recoilIdx: 0,
            hspeed: () => 0,
            weapon: { id: kid, mag: 0 },
            def: WEAPONS[kid],
            events: [{ t: 'draw', id: kid }],
          };
          vmInst.update(0.016, fakeActor, camQ, 0, 0, 1);
          const restPos = vmInst.cur.group.position.clone();
          const restRot = vmInst.cur.group.rotation.clone();

          // Light slash
          fakeActor.events.push({ t: 'slash', n: 0, id: kid });
          let maxDelta = 0;
          for (let step = 0; step < 12; step++) {
            vmInst.update(0.025, fakeActor, camQ, 0, 0, 1);
            const dp = vmInst.cur.group.position.distanceTo(restPos);
            const dr = Math.abs(vmInst.cur.group.rotation.x - restRot.x) + Math.abs(vmInst.cur.group.rotation.y - restRot.y);
            const clawD = vmInst.cur.clawsR ? vmInst.cur.clawsR.position.distanceTo(vmInst.cur.clawsRBase) : 0;
            maxDelta = Math.max(maxDelta, dp + dr + clawD);
            if (vmInst.slashArc && vmInst.slashArc.visible) {
              slashArcShown = true;
              const col = vmInst.slashArcMat.color;
              arcMaxColor = Math.max(arcMaxColor, col.r, col.g, col.b);
            }
            if (kid === 'butterfly' && vmInst.cur.bfly && Math.abs(vmInst.cur.bfly.bite.rotation.x) > 0.05) bflyMoved = true;
            if (kid === 'karambit' && vmInst.cur.karambit && Math.abs(vmInst.cur.karambit.rotation.x) > 0.05) kbMoved = true;
          }
          if (!(maxDelta > 0.05)) allMoved = false;

          // Heavy stab + hitstop/bounce feedback
          fakeActor.events.push({ t: 'stab', n: 1, id: kid });
          vmInst.update(0.18, fakeActor, camQ, 0, 0, 1);
          fakeActor.events.push({ t: 'knife_hit', kind: kid === 'knife' ? 'metal' : 'backstab', heavy: true, dir: 1 });
          vmInst.update(0.016, fakeActor, camQ, 0, 0, 1);
          if (vmInst.knifeHitstop > 0) hitstopTriggered = true;
          if (kid === 'knife' && vmInst.knifeBounce > 0.2) bounceTriggered = true;
        }

        // 4) Third-person Humanoid melee choreography & clean restore
        const hum = new Models.Humanoid('CT');
        hum.setWeapon('katana', 'default', 0);
        const baseMount = hum.gunMount.position.clone();
        hum.update(0.016, { speed: 0, crouch: 0, pitch: 0, reloading: false, meleeT: 0.30, meleeType: 'slash', meleeSide: 1, meleeId: 'katana' });
        const swungDist = hum.gunMount.position.distanceTo(baseMount);
        const swungSpine = Math.abs(hum.spine.rotation.y);
        hum.update(0.016, { speed: 0, crouch: 0, pitch: 0, reloading: false, meleeT: 0, meleeType: 'slash', meleeSide: 1, meleeId: 'katana' });
        const restoredDist = hum.gunMount.position.distanceTo(baseMount);

        // 5) Actor melee input buffering + Game.knifeHit wall & flesh feedback events
        const eng = {
          scene: new THREE.Scene(),
          camera: new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200),
          vm: { setTeam() {}, update() {}, root: { visible: true }, setFov() {}, setWeapon() {} },
          world: new World(),
          map: null,
          nav: null,
          sunDir: new THREE.Vector3(0.4, 0.8, 0.4).normalize(),
          quitToMenu() {},
        };
        eng.map = MapGen.build('dust', eng.world, eng.scene);
        eng.nav = new NavGrid(eng.world);
        eng.nav.build([...eng.map.spawns.T, ...eng.map.spawns.CT]);
        Effects.init(eng.scene, eng.world);
        const g = new Game(eng, { mode: 'tdm', size: 2, diff: 'normal', team: 'CT', map: 'dust' });
        const P = g.player;
        P.switchTo('knife', true);
        P.events.length = 0;
        P.nextFire = g.time + 0.05;
        P.cmd.attackPressed = true;
        P.updateKnife(false);
        const bufferedBeforeReady = P._knifeBuf === 1 && P.events.length === 0;
        P.cmd.attackPressed = false;
        g.time += 0.06;
        P.updateKnife(false);
        const firedFromBuffer = P.events.some((e) => e.t === 'slash') && P.meleeAnimT > 0;

        // Place an enemy directly in front of player and run knifeHit
        const enemy = g.actors.find((a) => a !== P && a.team !== P.team);
        enemy.pos.set(P.pos.x, P.pos.y, P.pos.z - 1.1);
        enemy.prevPos.copy(enemy.pos);
        enemy.renderPos.copy(enemy.pos);
        enemy.spawnProtect = 0;
        P.yaw = 0; P.pitch = 0;
        if (enemy.model) {
          enemy.model.root.position.copy(enemy.pos);
          enemy.model.root.rotation.y = enemy.yaw;
          enemy.model.update(0.016, { speed: 0, crouch: 0, pitch: 0, reloading: false });
          enemy.model.root.updateMatrixWorld(true);
        }
        P.events.length = 0;
        g.shotFov = 0;
        g.knifeHit(P, true, false);
        const fleshEv = P.events.find((e) => e.t === 'knife_hit');
        const fovKicked = g.shotFov < -0.5;
        g.dispose();

        return {
          sfxAllOk: Object.values(sfxOk).every(Boolean),
          hasSlashMark,
          hasSlashArc,
          allMoved,
          slashArcShown,
          arcMaxColor,
          bflyMoved,
          kbMoved,
          hitstopTriggered,
          bounceTriggered,
          swungDist,
          swungSpine,
          restoredDist,
          bufferedBeforeReady,
          firedFromBuffer,
          fleshHitKind: fleshEv ? fleshEv.kind : null,
          fovKicked,
        };
      })()`,
      ctx,
    ) as {
      sfxAllOk: boolean;
      hasSlashMark: boolean;
      hasSlashArc: boolean;
      allMoved: boolean;
      slashArcShown: boolean;
      arcMaxColor: number;
      bflyMoved: boolean;
      kbMoved: boolean;
      hitstopTriggered: boolean;
      bounceTriggered: boolean;
      swungDist: number;
      swungSpine: number;
      restoredDist: number;
      bufferedBeforeReady: boolean;
      firedFromBuffer: boolean;
      fleshHitKind: string | null;
      fovKicked: boolean;
    };

    expect(res.sfxAllOk).toBe(true);
    expect(res.hasSlashMark).toBe(true);
    expect(res.hasSlashArc).toBe(true);
    expect(res.allMoved).toBe(true);
    expect(res.slashArcShown).toBe(true);
    expect(res.arcMaxColor).toBeLessThan(1.38);
    expect(res.bflyMoved).toBe(true);
    expect(res.kbMoved).toBe(true);
    expect(res.hitstopTriggered).toBe(true);
    expect(res.bounceTriggered).toBe(true);
    expect(res.swungDist).toBeGreaterThan(0.1);
    expect(res.swungSpine).toBeGreaterThan(0.05);
    expect(res.restoredDist).toBeLessThan(0.001);
    expect(res.bufferedBeforeReady).toBe(true);
    expect(res.firedFromBuffer).toBe(true);
    expect(res.fleshHitKind === 'flesh' || res.fleshHitKind === 'backstab').toBe(true);
    expect(res.fovKicked).toBe(true);
  }, 20_000);

  it('prevents overly fast matches via bot-vs-bot pacing moderation and mode pacing guards', () => {
    const res = vm.runInContext(
      `(() => {
        const sharedScene = new THREE.Scene();
        const sharedWorld = new World();
        const sharedMap = MapGen.build('dust', sharedWorld, sharedScene);
        const sharedNav = new NavGrid(sharedWorld);
        sharedNav.build([...sharedMap.spawns.T, ...sharedMap.spawns.CT]);
        Effects.init(sharedScene, sharedWorld);
        const makeEng = () => ({
          scene: sharedScene,
          camera: new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200),
          vm: { setTeam() {}, update() {}, root: { visible: true }, setFov() {}, setWeapon() {} },
          world: sharedWorld,
          map: sharedMap,
          nav: sharedNav,
          sunDir: new THREE.Vector3(0.4, 0.8, 0.4).normalize(),
          quitToMenu() {},
        });

        // 1) Dynamic TDM / FFA / KnifeArena limits & ModeMirror parity
        const tdm5 = new ModeTDM({ opts: { size: 5 } });
        const tdm3 = new ModeTDM({ opts: { size: 3 } });
        const tdm2 = new ModeTDM({ opts: { size: 2 } });
        const ffa = new ModeFFA({ opts: { size: 5 } });
        const ka5 = FunModes.createKnifeArenaMode({ opts: { size: 5 } });
        const ka4 = FunModes.createKnifeArenaMode({ opts: { size: 4 } });
        const ka2 = FunModes.createKnifeArenaMode({ opts: { size: 2 } });
        const mirrorTdm5 = new ModeMirror({ opts: { size: 5 } }, 'tdm');
        const mirrorFfa = new ModeMirror({ opts: { size: 5 } }, 'ffa');
        const mirrorKa5 = new ModeMirror({ opts: { size: 5 } }, 'knife_arena');

        // 2) BotBrain bot-vs-bot moderation leaves human-target reaction intact
        const eng = makeEng();
        const gComp = new Game(eng, { mode: 'comp', size: 5, diff: 'normal', team: 'CT', map: 'dust' });
        const tBots = gComp.actors.filter((a) => a.isBot && a.team === 'T');
        const ctBot = gComp.actors.find((a) => a.isBot && a.team === 'CT');
        const human = gComp.player;
        const sampleBot = tBots[0];
        let botReactSum = 0, humanReactSum = 0;
        for (let i = 0; i < 40; i++) {
          sampleBot.brain.acquire(ctBot);
          botReactSum += sampleBot.brain.acquireT - gComp.time;
          sampleBot.brain.acquire(human);
          humanReactSum += sampleBot.brain.acquireT - gComp.time;
        }
        const botVsBotSlower = (botReactSum / 40) - (humanReactSum / 40);

        // 3) ModeComp T bot task splitting + staggered delays + rear-wave C4 carrier
        const c4Bot = tBots.find((a) => a.inv.c4);
        const grps = new Set(tBots.map((a) => a.brain && a.brain.task && a.brain.task.grp));
        const maxDelay = Math.max(...tBots.map((a) => (a.brain && a.brain.task && a.brain.task.delay) || 0));
        const c4Delay = c4Bot && c4Bot.brain && c4Bot.brain.task ? c4Bot.brain.task.delay : 99;
        gComp.dispose();

        // 4) ModeArmsRace: bot-vs-bot HS advances 1 progress, human HS advances full tier
        const engAR = makeEng();
        const gAR = new Game(engAR, { mode: 'armsrace', size: 3, diff: 'normal', team: 'CT', map: 'dust' });
        const arPlayer = gAR.player;
        const arCtBot = gAR.actors.find((a) => a.isBot && a.team === 'CT');
        const arTBot = gAR.actors.find((a) => a.isBot && a.team === 'T');
        arCtBot.arLevel = 0; arCtBot.arProgress = 0;
        gAR.mode.onKill(arTBot, arCtBot, true, false);
        const botHsLvl = arCtBot.arLevel;
        const botHsProg = arCtBot.arProgress;
        const botRespawnDur = arTBot.respawnAt - gAR.time;

        arPlayer.arLevel = 0; arPlayer.arProgress = 0;
        gAR.mode.onKill(arTBot, arPlayer, true, false);
        const playerHsLvl = arPlayer.arLevel;
        gAR.dispose();

        // 5) ModeZombie: toWin === 4, awakening grace, and early sole-mother stray-HS protection
        const engZ = makeEng();
        const gZ = new Game(engZ, { mode: 'zombie', size: 3, diff: 'normal', team: 'CT', map: 'dust' });
        const zToWin = gZ.mode.toWin;
        gZ.mode._beginInfection();
        const mothers = gZ.actors.filter((a) => a.isZombie);
        const hasAwakenGrace = mothers.length > 0 && mothers.every((z) => (z.nextFire - gZ.time) >= 1.4);
        const soleMother = mothers[0];
        const humanKiller = gZ.actors.find((a) => !a.isZombie);
        // Simulate stray gun headshot within opening 25s
        gZ.mode.onKill(soleMother, humanKiller, true, false);
        const soleMotherSurvivedEarlyHs = !soleMother.permaDead && soleMother.respawnAt > gZ.time;
        // Melee kill STILL permanently purifies even early
        gZ.mode.onKill(soleMother, humanKiller, false, true);
        const meleeStillPurifies = !!soleMother.permaDead;
        gZ.dispose();

        return {
          tdmLimits: [tdm5.limit, tdm3.limit, tdm2.limit],
          ffaLimit: ffa.limit,
          kaLimits: [ka5.limit, ka4.limit, ka2.limit],
          mirrorMatches: mirrorTdm5.limit === tdm5.limit && mirrorFfa.limit === ffa.limit && mirrorKa5.limit === ka5.limit,
          botVsBotSlower,
          compSplitRoutes: grps.size >= 2,
          compMaxDelay: maxDelay,
          compC4Delay: c4Delay,
          botHsLvl,
          botHsProg,
          botRespawnDur,
          playerHsLvl,
          zToWin,
          hasAwakenGrace,
          soleMotherSurvivedEarlyHs,
          meleeStillPurifies,
        };
      })()`,
      ctx,
    ) as {
      tdmLimits: number[];
      ffaLimit: number;
      kaLimits: number[];
      mirrorMatches: boolean;
      botVsBotSlower: number;
      compSplitRoutes: boolean;
      compMaxDelay: number;
      compC4Delay: number;
      botHsLvl: number;
      botHsProg: number;
      botRespawnDur: number;
      playerHsLvl: number;
      zToWin: number;
      hasAwakenGrace: boolean;
      soleMotherSurvivedEarlyHs: boolean;
      meleeStillPurifies: boolean;
    };

    expect(res.tdmLimits).toEqual([80, 60, 50]);
    expect(res.ffaLimit).toBe(40);
    expect(res.kaLimits).toEqual([60, 50, 40]);
    expect(res.mirrorMatches).toBe(true);
    expect(res.botVsBotSlower).toBeGreaterThan(0.12);
    expect(res.compSplitRoutes).toBe(true);
    expect(res.compMaxDelay).toBeGreaterThanOrEqual(2.4);
    expect(res.compC4Delay).toBeGreaterThanOrEqual(2.4);
    expect(res.botHsLvl).toBe(0);
    expect(res.botHsProg).toBe(1);
    expect(res.botRespawnDur).toBeCloseTo(3.0, 2);
    expect(res.playerHsLvl).toBe(1);
    expect(res.zToWin).toBe(4);
    expect(res.hasAwakenGrace).toBe(true);
    expect(res.soleMotherSurvivedEarlyHs).toBe(true);
    expect(res.meleeStillPurifies).toBe(true);
  }, 20_000);

  it('guards P1/P2/P3 audit fixes: testFire explicitEsc, no inline arm-skins override, ViewModel charm sync, hero material delegation, and I Wanna mute/volume', () => {
    const htmlSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
    const previewJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/glb-preview.js'), 'utf8');
    const lobbyUiSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/lobby-ui.js'), 'utf8');
    const pkSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/parkour.js'), 'utf8');

    // 1. index.html must not contain inline <style> overriding .arm-skins to 6 columns
    expect(htmlSrc).not.toContain('.arm-skins');
    // 2. main.js Input.onUnlock must require explicitEsc before exiting Test Fire
    const tfBlock = mainSrc.match(/if\s*\(self\.game\.isTestFire\)\s*\{[\s\S]*?return;\s*\}/);
    expect(tfBlock).not.toBeNull();
    expect(tfBlock![0]).toContain('info && info.explicitEsc');
    expect(tfBlock![0]).toContain('exitArmoryTestFire');
    // 3. glb-preview hides weapon skin strip outside weapon domain, lobby-ui has no dead optParkourRow
    expect(previewJs).toContain("domain !== 'weapon'");
    expect(lobbyUiSrc).not.toContain('optParkourRow');
    // 4. parkour.js playIwannaSfx respects muted, Settings.data.volume, and Sound.uiBus
    const iwSfx = pkSrc.match(/function playIwannaSfx[\s\S]*?\n  \}/);
    expect(iwSfx).not.toBeNull();
    expect(iwSfx![0]).toContain('S.muted');
    expect(iwSfx![0]).toContain('S.volume');
    expect(iwSfx![0]).toContain('Sound.uiBus');
    expect(iwSfx![0]).not.toContain('Settings.data.vol ');

    // 5. Runtime checks: ViewModel charm update on cache hit & no TestFire charm leak; FunModes.applyHeroModelStyle keeps weapon untouched; Sound exposes uiBus
    const auditRes = vm.runInContext(
      `(() => {
        const vmInst = new ViewModel();
        Skins.setCharm('ak47', 'charm_karambit');
        vmInst.setWeapon('ak47', 'mars_forge', 0.08, 'charm_karambit');
        const firstCharm = vmInst.cur && vmInst.cur.charmId;
        vmInst.setWeapon('ak47', 'mars_forge', 0.08, 'charm_crown');
        const previewCharm = vmInst.cur && vmInst.cur.charmId;
        vmInst.setWeapon('ak47', 'mars_forge', 0.08, 'charm_karambit');
        const restoredCharm = vmInst.cur && vmInst.cur.charmId;

        const h = new Models.Humanoid('CT', { procedural: true });
        h.setWeapon('ak47', 'mars_forge', 0.08);
        const gunMatsBefore = [];
        h.gunMount.traverse((o) => { if (o.isMesh) gunMatsBefore.push(o.material); });
        FunModes.applyHeroModelStyle({ model: h });
        const gunMatsAfter = [];
        h.gunMount.traverse((o) => { if (o.isMesh) gunMatsAfter.push(o.material); });
        const weaponUntouched = gunMatsBefore.length > 0 && gunMatsBefore.every((m, idx) => m === gunMatsAfter[idx]);
        const heroModeFlag = !!h._heroMode;
        h.setZombie(false, false, false);
        const restoredNormal = !h._heroMode && !h._zombieMode;

        const hasUiBusGetter = 'uiBus' in Sound && 'masterBus' in Sound;
        return { firstCharm, previewCharm, restoredCharm, weaponUntouched, heroModeFlag, restoredNormal, hasUiBusGetter };
      })()`,
      ctx,
    ) as {
      firstCharm: string;
      previewCharm: string;
      restoredCharm: string;
      weaponUntouched: boolean;
      heroModeFlag: boolean;
      restoredNormal: boolean;
      hasUiBusGetter: boolean;
    };

    expect(auditRes.firstCharm).toBe('charm_karambit');
    expect(auditRes.previewCharm).toBe('charm_crown');
    expect(auditRes.restoredCharm).toBe('charm_karambit');
    expect(auditRes.weaponUntouched).toBe(true);
    expect(auditRes.heroModeFlag).toBe(true);
    expect(auditRes.restoredNormal).toBe(true);
    expect(auditRes.hasUiBusGetter).toBe(true);
  });

  it('prevents desktop TouchHud false-positives, enforces 3P weapon LOD & character frustum/shadow culling, keeps QUALITY.high shadow at 2048, and removes bare plastic Char_Skin from arms_t.glb', () => {
    const touchSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/touch-hud.js'), 'utf8');
    const perfSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/perf-diag.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
    const gltfSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/gltf-models.js'), 'utf8');

    // 1. TouchHud must never treat touchscreen Windows laptops (pointer: fine + maxTouchPoints > 0) as mobile touch UI
    const desktopWin: Record<string, unknown> = {
      navigator: { maxTouchPoints: 10 },
      innerWidth: 1920,
      innerHeight: 1080,
      document: { pointerLockElement: null },
      matchMedia: (q: string) => ({
        matches: q === '(any-pointer: coarse)' || q === '(pointer: fine)',
      }),
    };
    vm.runInNewContext(touchSrc, desktopWin);
    const desktopTouchHud = desktopWin.TouchHud as { isTouchDevice: () => boolean };
    expect(desktopTouchHud.isTouchDevice()).toBe(false);

    const mobileWin: Record<string, unknown> = {
      navigator: { maxTouchPoints: 5 },
      innerWidth: 844,
      innerHeight: 390,
      document: { pointerLockElement: null },
      matchMedia: (q: string) => ({
        matches: q === '(pointer: coarse) and (hover: none)',
      }),
    };
    vm.runInNewContext(touchSrc, mobileWin);
    const mobileTouchHud = mobileWin.TouchHud as { isTouchDevice: () => boolean };
    expect(mobileTouchHud.isTouchDevice()).toBe(true);
    expect(touchSrc).toContain('pointerlockchange');
    expect(touchSrc).toContain("document.getElementById('hud')");

    // 2. PerfDiag early-exits when both overlay and dynamic DPR are off
    expect(perfSrc).toContain('if (!visible && !dynamic) return;');

    // 3. QUALITY.high uses 2048 shadow map (4x lower fill-rate vs 4096)
    expect(mainSrc).toMatch(/high:\s*\{[^}]*shadow:\s*2048/);

    // 4. GLTFCharacters enables frustum culling + primary-only shadow casting, and Models.thirdPerson uses lightweight no-shadow LOD
    expect(gltfSrc).toContain('mesh.frustumCulled = true;');
    expect(gltfSrc).toContain('isSmallTrimPart');
    const lodRes = vm.runInContext(
      `(() => {
        const tp = Models.thirdPerson('ak47', 'asiimov', 0);
        let castShadowCount = 0;
        let meshCount = 0;
        tp.group.traverse((o) => {
          if (o.isMesh) {
            meshCount++;
            if (o.castShadow) castShadowCount++;
          }
        });
        return { isGLB: !!tp.isGLB, meshCount, castShadowCount };
      })()`,
      ctx,
    ) as { isGLB: boolean; meshCount: number; castShadowCount: number };
    expect(lodRes.isGLB).toBe(false);
    expect(lodRes.meshCount).toBeGreaterThan(0);
    expect(lodRes.castShadowCount).toBe(0);

    // 5. arms_t.glb uses full tactical desert camo sleeves + tactical gloves (no untextured plastic Char_Skin forearm)
    const armsBuf = fs.readFileSync(path.join(SANDSTORM_DIR, 'assets/models/arms/arms_t.glb'));
    const jsonLen = armsBuf.readUInt32LE(12);
    const armsGltf = JSON.parse(armsBuf.subarray(20, 20 + jsonLen).toString('utf8')) as {
      materials?: Array<{ name?: string }>;
    };
    const matNames = (armsGltf.materials || []).map((m) => m.name || '');
    expect(matNames).toContain('Char_Cloth_T');
    expect(matNames).toContain('Char_Glove');
    expect(matNames).not.toContain('Char_Skin');

    // 6. Edge browser anti-exit hardening: iframe beforeunload, WebGL context recovery, overscroll-behavior: none, and ArenaPage popstate/shortcut guards
    const styleSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'css/style.css'), 'utf8');
    const coreSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/core.js'), 'utf8');
    const arenaTsx = fs.readFileSync(path.resolve(process.cwd(), 'src/client/features/arena/ArenaPage.tsx'), 'utf8');
    expect(mainSrc).toContain("window.addEventListener('beforeunload'");
    expect(mainSrc).toContain("canvas.addEventListener('webglcontextlost'");
    expect(mainSrc).toContain("canvas.addEventListener('webglcontextrestored'");
    expect(styleSrc).toContain('overscroll-behavior: none;');
    expect(coreSrc).toContain("e.code === 'Backspace'");
    expect(coreSrc).toContain('e.button === 2 && this.isGameActive()');
    expect(arenaTsx).toContain("window.addEventListener('popstate', handlePopState)");
    expect(arenaTsx).toContain("overscrollBehavior = 'none'");
  });

  it('enforces V5.1 hardening: Turnstile CSP build hook, net FX allowlist/backoff/esc, parkour track, bounded Optics reticles, MVP glowRing clearance, and persistent HUD skeletons', async () => {
    // 1. Verify vite.config.ts applyTurnstileCspToHeaders with real public/_headers (Turnstile off & on)
    const publicHeaders = fs.readFileSync(path.resolve(process.cwd(), 'public', '_headers'), 'utf8');
    const offHeaders = applyTurnstileCspToHeaders(publicHeaders, '');
    const onHeaders = applyTurnstileCspToHeaders(publicHeaders, '1x00000000000000000000AA');

    const getCsp = (raw: string) => {
      const m = raw.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
      return m ? m[1]!.trim() : '';
    };
    const offCsp = getCsp(offHeaders);
    const onCsp = getCsp(onHeaders);
    expect(offCsp).toContain("media-src 'self' blob:");
    expect(offCsp).toContain("connect-src 'self' blob: https://*.tianditu.gov.cn");
    expect(offCsp).toContain("'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4='");
    expect(offCsp).not.toContain('challenges.cloudflare.com');
    expect(offCsp).not.toContain('frame-src');

    expect(onCsp).toContain("media-src 'self' blob:");
    expect(onCsp).toContain("script-src 'self' 'wasm-unsafe-eval' 'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4=' https://challenges.cloudflare.com");
    expect(onCsp).toContain("connect-src 'self' blob: https://*.tianditu.gov.cn https://challenges.cloudflare.com");
    expect(onCsp).toContain("frame-src 'self' https://challenges.cloudflare.com");

    // 2. Verify net.js FX allowlist + arg bounds, esc() single-quote escaping, Lobby backoff, account track, Optics bounds, and MVP glowRing clearance
    const runtimeRes = await vm.runInContext(
      `(async () => {
        // 2a. esc() escapes single quotes
        const escOut = esc("a'b\\"c<d>&");

        // 2b. NetClient FX allowlist + Array.isArray + <=12 args guard
        const fxCalls = [];
        const origKnifeBlood = Effects.knifeBlood;
        const origClearAll = Effects.clearAll;
        Effects.knifeBlood = (...args) => fxCalls.push(['knifeBlood', args.length, args[0] && args[0].isVector3]);
        Effects.clearAll = () => fxCalls.push(['clearAll']);

        const fakeClient = Object.create(NetClient.prototype);
        fakeClient.g = { actors: [], player: { team: 'CT' }, mode: { id: 'comp' }, time: 1 };
        fakeClient.myId = 1;
        fakeClient.isSpectator = false;
        fakeClient.byId = new Map();

        // Dangerous / invalid calls MUST be ignored
        fakeClient.event({ t: 'fx', f: 'clearAll', a: [] });
        fakeClient.event({ t: 'fx', f: 'init', a: [null, null] });
        fakeClient.event({ t: 'fx', f: 'constructor', a: [] });
        fakeClient.event({ t: 'fx', f: 'knifeBlood', a: 'not-array' });
        fakeClient.event({ t: 'fx', f: 'knifeBlood', a: new Array(13).fill(0) });
        // Valid allowlisted call MUST succeed
        fakeClient.event({ t: 'fx', f: 'knifeBlood', a: [{ V: [1, 2, 3] }, { V: [0, 1, 0] }, true, false] });

        Effects.knifeBlood = origKnifeBlood;
        Effects.clearAll = origClearAll;

        // 2c. Lobby progressive backoff: 10s -> 20s -> 45s on unchanged/error, resets to 10s on change or manual refresh
        const origFetch = globalThis.fetch;
        let mockResp = { ok: true, json: async () => ({ rooms: [{ code: 'ABC123', map: 'dust', mode: 'elimination', humanCount: 2, maxHumans: 10, inGame: false }] }) };
        globalThis.fetch = async () => mockResp;
        Lobby.stopPublicPoll();
        Lobby._lastPublicSig = null;
        Lobby.publicPollStep = 0;
        await Lobby.refreshPublicRooms({ manual: true });
        const d0 = Lobby.publicPollDelayMs();
        await Lobby.refreshPublicRooms({ auto: true }); // unchanged -> 20s
        const d1 = Lobby.publicPollDelayMs();
        await Lobby.refreshPublicRooms({ auto: true }); // unchanged -> 45s
        const d2 = Lobby.publicPollDelayMs();
        await Lobby.refreshPublicRooms({ auto: true }); // stays capped at 45s
        const d3 = Lobby.publicPollDelayMs();
        mockResp = { ok: true, json: async () => ({ rooms: [{ code: 'XYZ999', map: 'mars', mode: 'ffa', humanCount: 3, maxHumans: 10, inGame: true }] }) };
        await Lobby.refreshPublicRooms({ auto: true }); // changed -> resets to 10s
        const dChanged = Lobby.publicPollDelayMs();
        mockResp = { ok: false, status: 503, json: async () => ({}) };
        await Lobby.refreshPublicRooms({ auto: true }); // error -> 20s
        const dErr = Lobby.publicPollDelayMs();
        mockResp = { ok: true, json: async () => ({ rooms: [] }) };
        await Lobby.refreshPublicRooms({ manual: true }); // manual -> resets to 10s
        const dManual = Lobby.publicPollDelayMs();
        Lobby.stopPublicPoll();
        globalThis.fetch = origFetch;

        // 2d. SandstormAccount.submitParkourScore respects valid track ('hardcore' | 'autobhop')
        const prevUser = SandstormAccount.user;
        SandstormAccount.user = null;
        const pkAuto = await SandstormAccount.submitParkourScore({ mapId: 'orbital', track: 'autobhop', timeMs: 42000 });
        const pkHard = await SandstormAccount.submitParkourScore({ mapId: 'orbital', track: 'hardcore', timeMs: 43000 });
        const pkBad = await SandstormAccount.submitParkourScore({ mapId: 'orbital', track: 'invalid_track', timeMs: 44000 });
        SandstormAccount.user = prevUser;

        // 2e. Optics RETICLE_MATS deduplication, bounded eviction, and disposal pruning
        Optics.disposeReticleMaterials();
        const a1 = Optics.build('aug');
        const a2 = Optics.build('aug');
        const augDedupCount = Optics.getReticleMaterialCount();
        const augSameMat = a1.reticleMat === a2.reticleMat;
        for (let i = 0; i < 24; i++) {
          Optics.build('holo', null, { color: 0x100000 + i, accent: 0x200000 + i });
        }
        const boundedCount = Optics.getReticleMaterialCount();
        Optics.disposeReticleMaterials();
        const afterDisposeCount = Optics.getReticleMaterialCount();

        // 2f. KillcamMVP podium glowRing clearance (>= 0.02m above baseRing top 0.12)
        const scene = new THREE.Scene();
        const world = new World();
        world.add(-10, -1, -10, 10, 0, 10, 'stone');
        world.build();
        const fakeMvpGame = {
          scene,
          world,
          actors: [{ name: 'Ace', team: 'CT', kills: 12, deaths: 2, headshots: 6, damageDealt: 1200, mvp: 3, alive: true, pos: new THREE.Vector3(), inv: {} }],
          map: { spawns: { CT: [new THREE.Vector3(0, 0, 0)], T: [] } },
        };
        KillcamMVP.startMvpPodium(fakeMvpGame);
        let baseTop = 0;
        let glowY = 0;
        scene.traverse((o) => {
          if (o.isMesh && o.geometry && o.geometry.type === 'CylinderGeometry' && Math.abs(o.position.y - 0.06) < 0.01) {
            baseTop = o.position.y + 0.06;
          }
          if (o.isMesh && o.geometry && o.geometry.type === 'RingGeometry') {
            glowY = o.position.y;
          }
        });
        if (typeof KillcamMVP.reset === 'function') KillcamMVP.reset(scene);

        return {
          escOut,
          fxCalls,
          backoff: [d0, d1, d2, d3, dChanged, dErr, dManual],
          pkTracks: [pkAuto.track, pkHard.track, pkBad.track],
          augDedupCount,
          augSameMat,
          boundedCount,
          afterDisposeCount,
          baseTop,
          glowY,
        };
      })()`,
      ctx,
    ) as {
      escOut: string;
      fxCalls: unknown[];
      backoff: number[];
      pkTracks: string[];
      augDedupCount: number;
      augSameMat: boolean;
      boundedCount: number;
      afterDisposeCount: number;
      baseTop: number;
      glowY: number;
    };

    expect(runtimeRes.escOut).toBe('a&#39;b&quot;c&lt;d&gt;&amp;');
    expect(runtimeRes.fxCalls).toEqual([['knifeBlood', 4, true]]);
    expect(runtimeRes.backoff).toEqual([10_000, 20_000, 45_000, 45_000, 10_000, 20_000, 10_000]);
    expect(runtimeRes.pkTracks).toEqual(['autobhop', 'hardcore', 'hardcore']);
    expect(runtimeRes.augDedupCount).toBe(1);
    expect(runtimeRes.augSameMat).toBe(true);
    expect(runtimeRes.boundedCount).toBeLessThanOrEqual(16);
    expect(runtimeRes.afterDisposeCount).toBe(0);
    expect(runtimeRes.glowY - runtimeRes.baseTop).toBeGreaterThanOrEqual(0.0199);

    // 3. Verify hud.js hpbar maxHp scaling & persistent reloadBar / killcamHud DOM skeletons (zero innerHTML thrash)
    const hudSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8');
    expect(hudSrc).toContain('Math.max(100, Number(a.maxHp) || 100)');
    expect(hudSrc).toContain('E.reloadBar._rlRefs');
    expect(hudSrc).toContain('E.killcamHud._kcRefs');
    expect(hudSrc).not.toContain("setHTML('reloadBar'");
    expect(hudSrc).not.toContain("setHTML('killcamHud'");
  });

  it('verifies Sandstorm multiplayer/room-join fixes, R8 prediction, Save Blaster ammo, GPU disposal, and SandstormLog', () => {
    const simRes = vm.runInContext(
      `(() => {
        // WeaponInst unknown ID must never throw
        const badW = new WeaponInst('nonexistent_weapon_xyz');
        const badWOk = !!(badW && badW.def && typeof badW.mag === 'number');

        // P1-36: NetHost kslot calls ModeKnifeArena.selectMelee
        let selectedMelee = null;
        const fakeConn = {
          id: 1,
          sent: [],
          sendTo(to, obj, forceWs) { this.sent.push({ to, obj, forceWs: !!forceWs }); },
          sendToFast() {},
          isPeerP2P() { return false; },
          broadcastGame() {},
        };
        const nh = new NetHost(fakeConn);
        const guestActor = { id: 2, remote: true, pid: 22, disconnected: false, alive: true, inq: [], events: [], pos: new THREE.Vector3(), vel: new THREE.Vector3() };
        nh.attach({
          time: 5,
          actors: [guestActor],
          mode: { id: 'knife_arena', selectMelee(a, id) { selectedMelee = { pid: a.pid, id }; return true; } },
        });
        nh.onMessage(22, { t: 'kslot', id: 'katana' });

        // P1-合并C: NetHost.emit forwards breakable_break / round_start / zombie_* via WS even when 0 remotes
        nh.emit({ t: 'brk', id: 'glass_1' });
        nh.emit({ t: 'clr' });
        nh.emit({ t: 'zombie_infect', v: 2 });
        nh.emit({ t: 'zombie_hero', a: 2 });
        nh.emit({ t: 'zombie_supply', active: 1, p: [1, 2, 3] });
        const emittedDoTypes = fakeConn.sent.filter((x) => x.forceWs && x.to === '*').map((x) => x.obj.t);

        // P1-38: Actor.netApply rejects solid wall overlap & increments _netCorrSeq
        const wallWorld = new World();
        wallWorld.add(-20, -1, -20, 20, 0, 20, 'stone');
        wallWorld.add(2, 0, -2, 4, 3, 2, 'concrete');
        wallWorld.build();
        const corrGame = { time: 1, world: wallWorld, frozen: false, mode: { id: 'comp' }, map: { inSite: () => null } };
        const netA = new Actor(corrGame, { name: 'Guest', team: 'T' });
        netA.pos.set(1.5, 0, 0);
        netA._netInit = true;
        netA._lastNetT = 0.95;
        netA.netApply({ p: [2.1, 0, 0], v: [4, 0, 0], yw: 0, pt: 0, f: 4, da: 0, sa: 0, li: 0 });
        const blockedX = netA.pos.x;
        const flaggedCorr = !!netA._netCorrected && (netA._netCorrSeq || 0) > 0;

        // P1-38: NetClient.applySelf reconciles position on host nc/cs & survives malformed packets (P1-39)
        const nc = new NetClient({ id: 22, send() {}, sendFast() {}, transport: 'ws' }, { spec: false });
        const localP = new Actor(corrGame, { name: 'Me', team: 'T', isPlayer: true });
        localP.id = 2; localP.alive = true; localP.spawnSeq = 1; localP.pos.set(5, 0, 0); localP.vel.set(0, 0, 0);
        const mockGame = {
          time: 2, frozen: false, over: false, infiniteAmmo: false,
          player: localP, actors: [localP], drops: [], decoyBlips: [], pings: [],
          mode: { id: 'comp', phase: 'live', score: { CT: 0, T: 0 }, syncBomb() {} },
          world: wallWorld,
          vm: { setTeam() {} },
          resetModel() {},
          clearRoundFx() {},
          fireBullet() {},
          weaponFired() {},
          playAt() {},
          addPing() {},
          spawnGrenade() {},
          c4Fx() {},
        };
        nc.attach(mockGame);
        nc.me = localP;
        nc.byId.set(2, localP);
        // Malformed packets must not throw
        nc.onMessage(1, null);
        nc.onMessage(1, { t: 'ctr', a: null });
        nc.onMessage(1, { t: 's', sq: 1, ht: 2, m: null, A: null });
        nc.onMessage(1, { t: 'ev', ev: [{ t: 'shot', a: 2, w: 'bad_wep', o: null }, { t: 'snd', n: 'step_stone', p: null, o: null }, { t: 'drop', w: 'bad_wep', p: [0,0,0] }] });
        // Valid snapshot with host nc correction pulls localP toward (0,0,0)
        nc.onMessage(1, {
          t: 's', sq: 2, ht: 2.1,
          m: { ph: 'live', sc: [1, 0], tl: 90, rd: 1, fr: 0, ov: 0, ia: 0, b: null },
          A: [[2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 1]],
          M: { '22': { rp: 0, ry: 0, pp: 0, py: 0, ap: 0, ay: 0, vm: 1, pt: 0, dt: 0, ri: 0, fi: 0, zt: 0, cb: 0, bt: 0, nc: 1, cs: 1 } },
        });
        const pulledX = localP.pos.x;

        // P1-38: R8 Revolver client prediction requires 0.18s hold on LMB, instant fanFire on RMB
        let r8TapMag = -1;
        let r8FanMag = -1;
        if (WEAPONS.r8) {
          localP.weapon = new WeaponInst('r8');
          localP.weapon.mag = 8;
          localP.reloading = false;
          localP.sprinting = false;
          localP.sprintRecover = 0;
          localP.cmd = Object.assign(newCmd(), { attack: true, attackPressed: true });
          nc.predictWeapon(0.016); // single tap < 0.18s must NOT fire
          r8TapMag = localP.weapon.mag;
          localP.cmd = Object.assign(newCmd(), { attack: false, attack2: true, attack2Pressed: true });
          nc.predictWeapon(0.016); // RMB fanFire fires immediately
          r8FanMag = localP.weapon.mag;
        }

        // P2-25: ModeParkour I Wanna refills Save Blaster via sb.mag
        const pkG = {
          time: 1, over: false, opts: { map: 'iwanna', mode: 'parkour' },
          map: { id: 'iwanna', isIwanna: true, parkourCheckpoints: [{ pos: new THREE.Vector3(0, 0, 0), yaw: 0 }, { pos: new THREE.Vector3(0, 0, -20), yaw: 0 }] },
          world: wallWorld, scene: new THREE.Scene(),
          player: localP, actors: [localP],
          sound2d() {},
        };
        const pkMode = Parkour.createMode(pkG);
        localP.inv.secondary = new WeaponInst('usp');
        localP.inv.secondary.mag = 1;
        localP.inv.secondary.reserve = 10;
        pkMode.tick(0.016);
        const sbRefilled = localP.inv.secondary.mag === localP.inv.secondary.def.mag;
        if (typeof pkMode.dispose === 'function') pkMode.dispose();

        // P2-26: Lobby.publicRoomsSignature reacts to server mapId/phase/scoreBlue/scoreRed
        const sigA = Lobby.publicRoomsSignature([{ code: 'ABC123', mapId: 'dust', mode: 'elimination', humanCount: 1, maxHumans: 10, phase: 'lobby', scoreBlue: 0, scoreRed: 0 }]);
        const sigB = Lobby.publicRoomsSignature([{ code: 'ABC123', mapId: 'mars', mode: 'elimination', humanCount: 1, maxHumans: 10, phase: 'live', scoreBlue: 3, scoreRed: 2 }]);

        // SandstormLog: scrubs sensitive tokens & caps 25/min
        SandstormLog._resetForTest();
        const scrubbed = SandstormLog.sanitizeMeta({
          room: 'ABC123',
          turnToken: 'secret-turn-123',
          archiveToken: 'secret-arch-456',
          csrfToken: 'secret-csrf-789',
          password: 'pw',
          url: '/api/arena/ws?room=ABC123&token=leaked999',
        });
        for (let i = 0; i < 30; i++) {
          SandstormLog.info('arena', 'rate-check-' + i);
        }
        const recentCount = SandstormLog.recent().length;
        SandstormLog._resetForTest();

        // P2-30: Models.disposeObject disposes owned material + StatTrak CanvasTexture
        const stMod = Gunsmith.buildStatTrak(12, { forceShow: true });
        let texDisposed = false, matDisposed = false;
        const stInfo = stMod.userData.statTrak;
        const origTexDisp = stInfo.tex.dispose.bind(stInfo.tex);
        stInfo.tex.dispose = () => { texDisposed = true; origTexDisp(); };
        const origMatDisp = stInfo.scrMat.dispose.bind(stInfo.scrMat);
        stInfo.scrMat.dispose = () => { matDisposed = true; origMatDisp(); };
        Models.disposeObject(stMod);

        return {
          badWOk, selectedMelee, emittedDoTypes, blockedX, flaggedCorr, pulledX,
          r8TapMag, r8FanMag, sbRefilled, sigChanged: sigA !== sigB,
          scrubbed, recentCount, texDisposed, matDisposed,
        };
      })()`,
      ctx,
    ) as {
      badWOk: boolean;
      selectedMelee: { pid: number; id: string } | null;
      emittedDoTypes: string[];
      blockedX: number;
      flaggedCorr: boolean;
      pulledX: number;
      r8TapMag: number;
      r8FanMag: number;
      sbRefilled: boolean;
      sigChanged: boolean;
      scrubbed: Record<string, unknown>;
      recentCount: number;
      texDisposed: boolean;
      matDisposed: boolean;
    };

    expect(simRes.badWOk).toBe(true);
    expect(simRes.selectedMelee).toEqual({ pid: 22, id: 'katana' });
    expect(simRes.emittedDoTypes).toEqual(['breakable_break', 'round_start', 'zombie_infect', 'zombie_hero', 'zombie_supply']);
    expect(simRes.blockedX).toBeLessThanOrEqual(1.6);
    expect(simRes.flaggedCorr).toBe(true);
    expect(simRes.pulledX).toBeLessThan(4.0);
    if (simRes.r8TapMag >= 0) {
      expect(simRes.r8TapMag).toBe(8);
      expect(simRes.r8FanMag).toBe(7);
    }
    expect(simRes.sbRefilled).toBe(true);
    expect(simRes.sigChanged).toBe(true);
    expect(simRes.scrubbed.turnToken).toBe('[REDACTED]');
    expect(simRes.scrubbed.archiveToken).toBe('[REDACTED]');
    expect(simRes.scrubbed.csrfToken).toBe('[REDACTED]');
    expect(simRes.scrubbed.password).toBe('[REDACTED]');
    expect(String(simRes.scrubbed.url)).toContain('[REDACTED]');
    expect(simRes.recentCount).toBe(30);
    expect(simRes.texDisposed).toBe(true);
    expect(simRes.matDisposed).toBe(true);
  });

  it('V7 Net Engine: binary 0x03 input round-trip & sr JSON fallback, joinRoom transient retry, posePacket.M delta/refresh, and VoiceChat safe default-off/PTT', async () => {
    const res = await vm.runInContext(
      `(async () => {
        // 1. Binary 0x03 input frame encode/decode round-trip + sr fallback + NaN guard
        const sampleIn = {
          t: 'in', sq: 4096, ss: 19,
          c: [1.0, -0.5], b: 0x0015, e: 0x0003, pe: 0x0001, pe2: 0x0002,
          yw: 1.571, pt: -0.25,
          p: [12.5, 1.25, -8.75], v: [2.5, 0.125, -1.5],
          rt: 34.567, rtt: 42, f: 0x0007, da: 0.5, sa: 0.25, li: 1.25,
        };
        const buf = encodeBinaryInputFrame(sampleIn, 9);
        const dec = decodeBinaryInputFrame(buf);
        const srFallback = encodeBinaryInputFrame({ ...sampleIn, sr: 'primary' }, 9);
        const badBuf = new Uint8Array(buf.slice(0));
        new DataView(badBuf.buffer).setFloat32(8, NaN, true);
        const nanRejected = decodeBinaryInputFrame(badBuf);

        // 2. posePacket.M delta compression & 4th-snapshot full refresh
        const sentPayloads = [];
        const fakeConn = {
          id: 1,
          isPeerP2P: () => false,
          peerTransport: () => 'ws',
          sendTo() {},
          broadcastGame(payload, _fast, _pids, posePacket) {
            if (posePacket && posePacket.t === 's') {
              sentPayloads.push(posePacket);
            }
          },
        };
        const fakeActor = {
          id: 2, pid: 2, remote: true, alive: true, team: 'CT',
          pos: new THREE.Vector3(1, 0, 2), vel: new THREE.Vector3(0, 0, 0),
          yaw: 0, pitch: 0, duckAmt: 0, slideAmt: 0, hp: 100, armor: 50, helmet: true,
          money: 800, kills: 0, deaths: 0, assists: 0, score: 0, dmg: 0,
          recoilP: 0, recoilY: 0, punchP: 0, punchY: 0, aimPunchP: 0, aimPunchY: 0,
          velMod: 1, plantT: 0, defuseT: 0, recoilIdx: 0, fireInacc: 0, zoomT: 0,
          lossPct: 0, ping: 25, transport: 'ws', spawnSeq: 1, events: [],
          inv: { primary: null, secondary: null, knife: { id: 'knife' }, zeus: null, nades: { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }, c4: false, defuser: false },
          slot: 'knife', reloading: false, scoped: false,
          curWeapon() { return null; },
          skinOf() { return 'default'; },
        };
        const fakeHostGame = {
          time: 10, actors: [fakeActor],
          mode: { id: 'comp', phase: 'live', t: 90, round: 1, score: { CT: 0, T: 0 }, canBuy: () => false, buyTimeLeft: () => 0 },
          timeoutLeft: 0, timeoutTeam: '',
        };
        const host = new NetHost(fakeConn);
        host.attach(fakeHostGame);
        host.rosterDirty = false;
        const mSnaps = [];
        for (let i = 0; i < 20; i++) {
          if (mSnaps.length === 2) fakeActor.recoilP = 1.5; // mutate one field before 3rd snap
          sentPayloads.length = 0;
          host.postTick();
          for (const p of sentPayloads) {
            if (p && p.t === 's') mSnaps.push({ sq: p.sq, m: p.M ? p.M['2'] : undefined });
          }
        }

        // 3. VoiceChat safe default-off (no getUserMedia call) + mode/scope/PTT/mute toggles
        let gumCalls = 0;
        const origMediaDevices = navigator.mediaDevices;
        navigator.mediaDevices = {
          getUserMedia: async () => { gumCalls++; throw new Error('denied'); },
        };
        const vcDefaultEnabled = VoiceChat.enabled;
        VoiceChat.setMode('open');
        const vcModeOpen = VoiceChat.mode;
        VoiceChat.setMode('ptt');
        VoiceChat.setScope('all');
        const vcScopeAll = VoiceChat.scope;
        VoiceChat.setScope('team');
        VoiceChat.setPttActive(true);
        const vcPttOn = VoiceChat.pttActive;
        VoiceChat.setPttActive(false);
        const vcPttOff = VoiceChat.pttActive;
        VoiceChat.toggleMutePeer(7);
        const vcMuted7 = VoiceChat.isPeerMuted(7);
        VoiceChat.toggleMutePeer(7);
        const vcUnmuted7 = VoiceChat.isPeerMuted(7);
        navigator.mediaDevices = origMediaDevices;

        // 4. joinRoom transient 1006 retry (succeeds on 2nd try) & NO retry on fatal wrong_password
        const origNetConnOpen = NetConn.prototype.open;
        const origIsAuth = SandstormAccount.isAuthenticated;
        const origFetchMe = SandstormAccount.fetchMe;
        const origFetchInvite = SandstormAccount.fetchRoomInviteStatus;
        const origReqAuth = SandstormAccount.requireAuth;
        const origAccReady = SandstormAccount.ready;
        const origAccUser = SandstormAccount.user;
        const origEnsureAuth = Lobby._ensureAuthReady;
        let fetchMeCalls = 0;
        Lobby._ensureAuthReady = async () => {};
        SandstormAccount.ready = true;
        SandstormAccount.user = { id: 'u1', displayName: 'Test' };
        SandstormAccount.isAuthenticated = () => true;
        SandstormAccount.fetchMe = async () => { fetchMeCalls++; return { user: { id: 'u1', displayName: 'Test' } }; };
        SandstormAccount.fetchRoomInviteStatus = async () => ({ valid: true });
        SandstormAccount.requireAuth = () => {};
        let transientAttempts = 0;
        NetConn.prototype.open = async function() {
          transientAttempts++;
          if (transientAttempts === 1) {
            const err = new Error('ws dropped');
            err.wsCode = 1006;
            err.opened = false;
            throw err;
          }
          this.id = 2;
          this.role = 'guest';
          return { t: 'welcome', id: 2, role: 'guest', code: 'ABC234', host: 'Host' };
        };
        Lobby.conn = null; Lobby.busy = false; Lobby.inGame = false;
        await Lobby.joinRoom('ABC234', 'guest');
        const retrySucceeded = Lobby.roomCode === 'ABC234' && transientAttempts === 2 && fetchMeCalls >= 1;
        Lobby.conn = null; Lobby.roomCode = ''; Lobby.role = '';

        let fatalAttempts = 0;
        NetConn.prototype.open = async function() {
          fatalAttempts++;
          const err = new Error('房间密码错误');
          err.code = 'wrong_password';
          err.wsCode = 1008;
          err.opened = true;
          throw err;
        };
        await Lobby.joinRoom('ABC234', 'guest', { password: 'wrong' });
        const fatalNoRetry = fatalAttempts === 1;

        NetConn.prototype.open = origNetConnOpen;
        Lobby._ensureAuthReady = origEnsureAuth;
        SandstormAccount.isAuthenticated = origIsAuth;
        SandstormAccount.fetchMe = origFetchMe;
        SandstormAccount.fetchRoomInviteStatus = origFetchInvite;
        SandstormAccount.requireAuth = origReqAuth;
        SandstormAccount.ready = origAccReady;
        SandstormAccount.user = origAccUser;

        return {
          bufLen: buf.byteLength,
          dec,
          srFallback,
          nanRejected,
          mSnaps,
          gumCalls,
          vcDefaultEnabled,
          vcModeOpen,
          vcScopeAll,
          vcPttOn,
          vcPttOff,
          vcMuted7,
          vcUnmuted7,
          retrySucceeded,
          fatalNoRetry,
        };
      })()`,
      ctx,
    ) as {
      bufLen: number;
      dec: { from: number; msg: { t: string; sq: number; ss: number; rtt: number; c: number[]; p: number[]; v: number[]; f: number } } | null;
      srFallback: unknown;
      nanRejected: unknown;
      mSnaps: Array<{ sq: number; m?: Record<string, number> }>;
      gumCalls: number;
      vcDefaultEnabled: boolean;
      vcModeOpen: string;
      vcScopeAll: string;
      vcPttOn: boolean;
      vcPttOff: boolean;
      vcMuted7: boolean;
      vcUnmuted7: boolean;
      retrySucceeded: boolean;
      fatalNoRetry: boolean;
    };

    expect(res.bufLen).toBe(68);
    expect(res.dec?.from).toBe(9);
    expect(res.dec?.msg.t).toBe('in');
    expect(res.dec?.msg.sq).toBe(4096);
    expect(res.dec?.msg.ss).toBe(19);
    expect(res.dec?.msg.rtt).toBe(42);
    expect(res.dec?.msg.f).toBe(7);
    expect(res.dec?.msg.c[0]).toBeCloseTo(1.0, 2);
    expect(res.dec?.msg.c[1]).toBeCloseTo(-0.5, 2);
    expect(res.dec?.msg.p[0]).toBeCloseTo(12.5, 2);
    expect(res.srFallback).toBeNull();
    expect(res.nanRejected).toBeNull();

    // Snap 1 (sq=1) is full refresh (has rp, cb, etc.); Snap 2 (sq=2) unchanged -> omitted; Snap 3 (sq=3) after recoilP change -> only rp delta; Snap 5 (sq=5) full refresh again
    expect(res.mSnaps.length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(res.mSnaps[0]?.m || {}).length).toBeGreaterThan(8);
    expect(res.mSnaps[1]?.m).toBeUndefined();
    expect(res.mSnaps[2]?.m).toEqual({ rp: 1.5 });
    expect(Object.keys(res.mSnaps[4]?.m || {}).length).toBeGreaterThan(8);

    expect(res.vcDefaultEnabled).toBe(false);
    expect(res.gumCalls).toBe(0);
    expect(res.vcModeOpen).toBe('open');
    expect(res.vcScopeAll).toBe('all');
    expect(res.vcPttOn).toBe(true);
    expect(res.vcPttOff).toBe(false);
    expect(res.vcMuted7).toBe(true);
    expect(res.vcUnmuted7).toBe(false);

    expect(res.retrySucceeded).toBe(true);
    expect(res.fatalNoRetry).toBe(true);
  }, 20_000);

  it('V7 Lobby Governance: ready countdown, autoBalanceTeams, 3-map vote lifecycle, hostRematch, and chat team/spec filtering', () => {
    const res = vm.runInContext(
      `(() => {
        const sent = [];
        const hudVotes = [];
        const hudChats = [];
        const origHudUpdateMapVote = HUD.updateMapVote;
        const origHudAddChat = HUD.addChat;
        const origHostStart = Lobby.hostStart;
        HUD.updateMapVote = (p) => { hudVotes.push(p); };
        HUD.addChat = (m) => { hudChats.push(m); };

        Lobby.role = 'host';
        Lobby.inGame = false;
        Lobby.opts = normLobbyOpts({ mode: 'comp', map: 'dust' });
        Lobby.conn = {
          id: 1,
          sendTo(to, msg) { sent.push({ to, msg }); },
          wsSendTo(to, msg) { sent.push({ to, msg }); },
          wsSend(msg) { sent.push({ to: 'ws', msg }); },
        };
        Lobby.players = [
          { pid: 1, name: 'Host', team: 'CT', rankId: 'marshal', ready: false },
          { pid: 2, name: 'P2', team: 'CT', rankId: 'captain', ready: true },
          { pid: 3, name: 'P3', team: 'CT', rankId: 'corporal', ready: true },
          { pid: 4, name: 'P4', team: 'CT', rankId: 'private', ready: true },
        ];

        // 1. Auto-balance teams evenly across CT & T
        Lobby.autoBalanceTeams();
        const ctCount = Lobby.players.filter((p) => p.team === 'CT').length;
        const tCount = Lobby.players.filter((p) => p.team === 'T').length;

        // 2. Ready toggle triggers 3s countdown when all >=2 humans are ready
        Lobby.toggleReady();
        const countdownStarted = !!Lobby._readyTimer;
        Lobby.cancelReadyCountdown(false);
        const countdownCancelled = !Lobby._readyTimer;

        // 3. 3-Map Vote lifecycle (active: true -> cast vote -> finalize active: false & opts.map updated)
        const mv = Lobby.startMapVote();
        const voteActiveStart = mv && mv.active === true && mv.candidates.length === 3 && new Set(mv.candidates).size === 3;
        const chosenMap = mv.candidates[1];
        Lobby.castMapVote(chosenMap);
        Lobby._tallyMapVote(true);
        const voteFinalized = Lobby.mapVote.active === false && Lobby.mapVote.finalized === true && Lobby.mapVote.winner === chosenMap;
        const optsUpdated = Lobby.opts.map === chosenMap;

        // 4. hostRematch resets inGame & invokes hostStart({ rematch: true })
        let rematchStarts = 0;
        Lobby.hostStart = (arg) => { if (arg && arg.rematch) rematchStarts++; };
        Lobby.inGame = true;
        Lobby.hostRematch('frost');
        const rematchOk = rematchStarts === 1 && Lobby.opts.map === 'frost' && sent.some((s) => s.msg && s.msg.t === 'rematch');

        // 5. Chat send + team/spec filtering
        Lobby.chatMessages = [];
        Lobby.inGame = true;
        const myTeam = Lobby.players[0].team;
        const oppTeam = myTeam === 'CT' ? 'T' : 'CT';
        Lobby.sendChat('hello all', 'all');
        const chatSent = sent.some((s) => s.to === 0 && s.msg && s.msg.t === 'chat' && s.msg.text === 'hello all');
        // Receive enemy team-only chat -> filtered out; own team chat -> delivered
        Lobby._onChatMessage({ from: 9, name: 'Enemy', role: 'guest', scope: 'team', team: oppTeam, text: 'secret-strat', ts: Date.now() });
        Lobby._onChatMessage({ from: 2, name: 'Mate', role: 'guest', scope: 'team', team: myTeam, text: 'rush-b', ts: Date.now() });

        Lobby.hostStart = origHostStart;
        HUD.updateMapVote = origHudUpdateMapVote;
        HUD.addChat = origHudAddChat;
        Lobby.conn = null;
        Lobby.inGame = false;

        return {
          ctCount, tCount, countdownStarted, countdownCancelled,
          voteActiveStart, voteFinalized, optsUpdated, rematchOk,
          chatSent,
          chatTexts: Lobby.chatMessages.map((c) => c.text),
          hudChatTexts: hudChats.map((c) => c.text),
        };
      })()`,
      ctx,
    ) as {
      ctCount: number;
      tCount: number;
      countdownStarted: boolean;
      countdownCancelled: boolean;
      voteActiveStart: boolean;
      voteFinalized: boolean;
      optsUpdated: boolean;
      rematchOk: boolean;
      chatSent: boolean;
      chatTexts: string[];
      hudChatTexts: string[];
    };

    expect(res.ctCount).toBe(2);
    expect(res.tCount).toBe(2);
    expect(res.countdownStarted).toBe(true);
    expect(res.countdownCancelled).toBe(true);
    expect(res.voteActiveStart).toBe(true);
    expect(res.voteFinalized).toBe(true);
    expect(res.optsUpdated).toBe(true);
    expect(res.rematchOk).toBe(true);
    expect(res.chatSent).toBe(true);
    expect(res.chatTexts).toEqual(['rush-b']);
    expect(res.hudChatTexts).toEqual(['rush-b']);
  });

  it('V7 Gameplay Rules & Spectator OB: ModeComp custom startMoney/roundsToWin/halftimeSwap, allVsAi asymmetric spawning, requestTimeout, specXray/specFreeCam, and voicePtt bind', () => {
    const res = vm.runInContext(
      `(() => {
        const scene = new THREE.Scene();
        const world = new World();
        const map = MapGen.build(world, scene, null, 'dust');
        Effects.init(scene, world);

        const g = Object.create(Game.prototype);
        g.scene = scene; g.world = world; g.map = map; g.time = 10; g.tickCount = 0;
        g.nav = { nearest: () => -1, findPath: () => null, lineOK: () => true, heightAt: () => 0 };
        g.actors = []; g.timers = []; g.grenades = []; g.fires = []; g.decoys = [];
        g.decoyBlips = []; g.pings = []; g.drops = []; g.ragdolls = []; g.smokes = [];
        g.mut = {}; g.over = false; g.spectatorOnly = false; g.spectating = true;
        g.specXray = true; g.specFreeCam = false;
        g.specFreePos = new THREE.Vector3(0, 2, 0);
        g.camera = new THREE.PerspectiveCamera();
        g.viewTarget = null;
        g.timeoutsUsed = { CT: 0, T: 0 };
        g.timeoutLeft = 0; g.timeoutTeam = ''; g._timeoutPending = '';
        let forceSyncCalls = 0;
        g.net = { host: true, rosterDirty: false, forceStateSync() { forceSyncCalls++; } };
        g.client = false;
        g.opts = {
          mode: 'comp', map: 'dust', size: 5, diff: 'normal', team: 'CT', mutators: [],
          allVsAi: true, ctSize: 2, tSize: 5,
          startMoney: 2400, roundsToWin: 13, halftimeSwap: true, tacticalTimeout: true,
        };
        g.blackboard = { CT: g._newBlackboard(), T: g._newBlackboard() };
        g.emit = () => {}; g.emitSnd = () => {}; g.center = () => {}; g.openBuyAll = () => {};
        g.clearRoundFx = () => {}; g.resetBlackboard = () => {}; g.botBuy = () => {};
        g.resetModel = () => {};

        // 1. Asymmetric allVsAi spawning: 2 human CT allies, 0 CT bots, 5 T bots
        const p1 = g.createActor('CT', false, 'Human1');
        p1.isPlayer = true;
        g.player = p1;
        g.createActor('CT', false, 'Human2');
        const mode = new ModeComp(g);
        g.mode = mode;
        mode.setup();

        const ctHumans = g.actors.filter((a) => a.team === 'CT' && !a.isBot).length;
        const ctBots = g.actors.filter((a) => a.team === 'CT' && a.isBot).length;
        const tBots = g.actors.filter((a) => a.team === 'T' && a.isBot).length;
        const initMoney = p1.money;
        const toWin = mode.toWin;

        // 2. Halftime swap: swaps scores, actor teams, resets money to startMoney, sets net.rosterDirty & forceStateSync
        mode.score = { CT: 7, T: 5 };
        p1.money = 9500;
        mode.round = mode.half;
        mode.startRound();
        const afterHalf = {
          done: mode._halftimeDone,
          scoreCT: mode.score.CT,
          scoreT: mode.score.T,
          p1Team: p1.team,
          p1Money: p1.money,
          rosterDirty: g.net.rosterDirty,
          forceSyncCalls,
        };

        // 3. Tactical Timeout: immediate 30s in freeze, cancel, 1/team limit, queued non-overwrite
        mode.phase = 'freeze';
        const toReq1 = g.requestTimeout('CT');
        const toActive = g.timeoutLeft === 30 && g.timeoutTeam === 'CT' && g.timeoutsUsed.CT === 1;
        const toDupBlocked = g.requestTimeout('CT') === false;
        g.cancelTimeout();
        const toCancelled = g.timeoutLeft === 0 && g.timeoutTeam === '';
        mode.phase = 'live';
        const toQueuedT = g.requestTimeout('T');
        const toOverwriteBlocked = g.requestTimeout('CT') === false;

        // 4. Spectator X-Ray & FreeCam toggles + DEFAULT_BINDS.voicePtt
        const xray1 = g.toggleSpecXray();
        const xray2 = g.toggleSpecXray();
        const fc1 = g.toggleSpecFreeCam();
        const fc2 = g.toggleSpecFreeCam();
        const voiceBind = DEFAULT_BINDS.voicePtt;

        MapGen.dispose(map, scene);
        return {
          ctHumans, ctBots, tBots, initMoney, toWin, afterHalf,
          toReq1, toActive, toDupBlocked, toCancelled, toQueuedT, toOverwriteBlocked,
          xray1, xray2, fc1, fc2, voiceBind,
        };
      })()`,
      ctx,
    ) as {
      ctHumans: number;
      ctBots: number;
      tBots: number;
      initMoney: number;
      toWin: number;
      afterHalf: { done: boolean; scoreCT: number; scoreT: number; p1Team: string; p1Money: number; rosterDirty: boolean; forceSyncCalls: number };
      toReq1: boolean;
      toActive: boolean;
      toDupBlocked: boolean;
      toCancelled: boolean;
      toQueuedT: boolean;
      toOverwriteBlocked: boolean;
      xray1: boolean;
      xray2: boolean;
      fc1: boolean;
      fc2: boolean;
      voiceBind: string;
    };

    expect(res.ctHumans).toBe(2);
    expect(res.ctBots).toBe(0);
    expect(res.tBots).toBe(5);
    expect(res.initMoney).toBe(2400);
    expect(res.toWin).toBe(13);
    expect(res.afterHalf.done).toBe(true);
    expect(res.afterHalf.scoreCT).toBe(5);
    expect(res.afterHalf.scoreT).toBe(7);
    expect(res.afterHalf.p1Team).toBe('T');
    expect(res.afterHalf.p1Money).toBe(2400);
    expect(res.afterHalf.rosterDirty).toBe(true);
    expect(res.afterHalf.forceSyncCalls).toBeGreaterThanOrEqual(1);

    expect(res.toReq1).toBe(true);
    expect(res.toActive).toBe(true);
    expect(res.toDupBlocked).toBe(true);
    expect(res.toCancelled).toBe(true);
    expect(res.toQueuedT).toBe(true);
    expect(res.toOverwriteBlocked).toBe(true);

    expect(res.xray1).toBe(false);
    expect(res.xray2).toBe(true);
    expect(res.fc1).toBe(true);
    expect(res.fc2).toBe(false);
    expect(res.voiceBind).toBe('KeyV');
  }, 20_000);

  it('equips the prompted gun, swaps instances in the active slot and preserves ammo at the drop limit', () => {
    const result = vm.runInContext(`(() => {
      const g = Object.assign(Object.create(Game.prototype), {
        time: 2, actors: [], drops: [], mode: { id: 'comp' }, mut: {}, scene: new THREE.Scene(),
        world: { pointSolid: () => false, clear: () => true }, emit() {},
      });
      const a = new Actor(g, { team: 'CT', isPlayer: true });
      a.alive = true; a.sfx = () => {}; g.actors.push(a);
      const drop = (id, x) => {
        const d = { inst: new WeaponInst(id), pos: new THREE.Vector3(x, 0, 0), mesh: new THREE.Group(), rest: true, t: 3 };
        g.drops.push(d); return d;
      };
      a.inv.primary = new WeaponInst('aug');
      a.switchTo('primary', true);
      a.scoped = 1; a.adsAmount = 1; a.reloading = true; a.burstQueue = 2;
      const next = drop('ak47', 0.2);
      next.inst.mag = 7;
      for (let i = 0; i < 20; i++) drop('awp', 5);
      const far = drop('sg553', 1.09);
      const prompt = g.hasSwappableDropNear(a);
      a.cmd.usePressed = true;
      g.updateDrops(1/128);
      const swap = [prompt === next, a.weapon === next.inst, a.inv.primary === a.weapon, a.weapon.mag,
        a.scoped, a.adsAmount, a.reloading, a.burstQueue, a.nextFire > g.time, g.drops.length,
        g.drops.includes(far), g.drops.some(d => d.inst.id === 'aug'), a.cmd.usePressed];
      g.drops.length = 0;
      const pistol = drop('deagle', 0.5);
      g.updateDrops(1/128);
      const auto = [a.weapon === pistol.inst, a.slot, a.lastSlot];
      a.inv.primary = null; a.planting = true;
      drop('awp', 0.4);
      g.updateDrops(1/128);
      const protectedAction = !a.inv.primary && a.planting;
      a.planting = false; a.remote = true; a.isPlayer = false;
      g.updateDrops(1/128);
      const remote = [a.weapon.id, a.weapon === a.inv.primary, a.lastSlot];
      const client = Object.assign(Object.create(NetClient.prototype), { now: () => 1, _predSlotUntil: 2 });
      const me = new Actor(g, { team: 'CT', isPlayer: true });
      const st = NetHost.prototype.encodeState.call({}, a);
      client.syncInvFromState(me, st, true);
      return { swap, auto, protectedAction, remote, client: [me.weapon.id, me.weapon === me.inv.primary] };
    })()`, ctx);
    expect(result.swap).toEqual([true, true, true, 7, 0, 0, false, 0, true, 22, true, true, false]);
    expect(result.auto).toEqual([true, 'secondary', 'primary']);
    expect(result.protectedAction).toBe(true);
    expect(result.remote).toEqual(['awp', true, 'secondary']);
    expect(result.client).toEqual(['awp', true]);
  });

  it('advances a 40-second fuse at measured FPS and caps long stalls without extrapolating', () => {
    const main = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
    const result = vm.runInContext(`(() => {
      ${main.slice(0, main.indexOf("window.addEventListener('error'"))}
      return [8, 15, 30, 60, 144].map(rate => {
        let ticks = 0, exploded = 0, maxAlpha = 0;
        const g = Engine.game = {
          actors: [{ team: 'CT', cmd: {}, alive: true }], sound2d() {}, playAt() {},
          buildPlayerCmd() {}, idleCmd() {}, tick(dt) { ticks++; m.tick(dt); },
        };
        const m = g.mode = new ModeComp(g);
        m.phase = 'live'; m.bomb = { planted: true, timer: 40, beepT: 1 };
        m.explodeBomb = () => { exploded = ticks; m.phase = 'over'; };
        Engine.last = Engine.acc = 0; Engine.fps = 60;
        for (let i = 1; i <= 40 * rate; i++) {
          Engine.advance(Engine.sampleFrame(i * 1000 / rate), true);
          maxAlpha = Math.max(maxAlpha, Engine.acc / TICK);
        }
        const before = ticks;
        Engine.advance(3, false);
        return [Math.round(Engine.fps), exploded, before, ticks - before, maxAlpha < 1];
      });
    })()`, ctx);
    expect(result).toEqual([8, 15, 30, 60, 144].map(rate => [rate, 5120, 5120, 32, true]));
  });

  it('blocks guns, swap prompts and C4 behind a thin wall while allowing a visible alternative', () => {
    const result = vm.runInContext(`(() => {
      const world = new World();
      world.add(0.4, 0, -1, 0.45, 2.5, 1, 'wood');
      world.build();
      let bombs = 0, traces = 0;
      const clear = world.clear.bind(world);
      world.clear = (...args) => { traces++; return clear(...args); };
      const g = Object.assign(Object.create(Game.prototype), {
        world, scene: new THREE.Scene(), actors: [], drops: [], time: 1, mut: {}, emit() {},
        mode: { id: 'comp', pickupBomb: () => bombs++ },
      });
      const a = new Actor(g, { isPlayer: true, team: 'T' });
      a.alive = true; a.sfx = () => {}; g.actors.push(a);
      const add = (id, x) => {
        const d = { inst: id ? new WeaponInst(id) : null, c4: !id, rest: true, mesh: new THREE.Group(),
          pos: new THREE.Vector3(x, 0.04, 0), ry: 0, t: 3 };
        g.drops.push(d); return d;
      };
      add('ak47', 3); add('ak47', 0.8); const c4 = add(null, 0.7);
      g.updateDrops(TICK);
      const blocked = [!a.inv.primary, bombs, traces];
      a.inv.primary = new WeaponInst('aug'); a.switchTo('primary', true);
      const noPrompt = g.hasSwappableDropNear(a) === null;
      const visible = add('sg553', -1.02);
      const prompt = g.hasSwappableDropNear(a) === visible;
      a.cmd.usePressed = true; g.updateDrops(TICK);
      c4.pos.x = -0.7; add('deagle', -0.8); g.updateDrops(TICK);
      return [blocked, noPrompt, prompt, a.inv.primary.id, a.weapon.id, bombs];
    })()`, ctx);
    expect(result).toEqual([[true, 0, 2], true, true, 'sg553', 'deagle', 1]);
  });

  it('gates predicted pickup fire on authoritative deadlines across different clocks and RTTs', () => {
    const result = vm.runInContext(`(() => [80, 180].map(rtt => {
      const host = { time: 100 };
      const actor = new Actor(host, { team: 'T', remote: true });
      actor.sfx = () => {}; actor.alive = true; actor.giveWeapon('ak47');
      actor.nextFire = actor.drawEnd + 0.1;
      const packets = [];
      const server = new NetHost({
        sendTo() {}, isPeerP2P: () => false, ws: { bufferedAmount: 9000 },
        broadcastGame(raw) { const packet = JSON.parse(raw); if (packet.t === 'st') packets.push(packet); },
      });
      server.g = host; host.actors = [actor]; host.mode = { id: 'comp' };
      server.postTick();
      for (let i = 0; i < 12; i++) { host.time += TICK; server.postTick(); }
      const packet = packets[0];
      const net = new NetClient(null);
      const g = net.g = { time: 2, mode: { id: 'comp' }, fireBullet() {}, weaponFired() {} };
      const p = g.player = new Actor(g, { team: 'T', isPlayer: true });
      p.alive = true; p.cmd.attack = true; p.sfx = () => {};
      p.giveWeapon('aug');
      net.rtt = rtt; net.byId.set(actor.id, p); net._predSlotUntil = Infinity;
      net._dispatchMessage(1, packet);
      const draw = 2 + (actor.drawEnd - 100) - rtt / 2000;
      const ready = draw + 0.1;
      const deadlines = Math.abs(net._pDrawEnd - draw) < 1e-7 && Math.abs(net._pNextFire - ready) < 1e-7;
      g.time = draw - 0.001; net.predictWeapon(TICK);
      const first = p.weapon.mag;
      net._dispatchMessage(1, packet);
      g.time = ready - 0.001; net.predictWeapon(TICK);
      const second = p.weapon.mag;
      g.time = ready + 0.001; net.predictWeapon(TICK);
      return [packets.length, packet.ht, deadlines, p.weapon.id, first, second, p.weapon.mag, net._predShotTimes.length];
    }))()`, ctx);
    expect(result).toEqual([80, 180].map(() => [1, 100, true, 'ak47', 30, 30, 29, 1]));
  });

  it('restores empty and partial magazines on drop and reconnect without duplicating meshes', () => {
    const result = vm.runInContext(`(() => {
      const events = [];
      const game = () => Object.assign(Object.create(Game.prototype), {
        time: 1, scene: new THREE.Scene(), world: { pointSolid: () => false },
        drops: [], fires: [], pings: [], emit(ev) { events.push(ev); },
      });
      const host = game(), g = game(), net = g.net = new NetClient(null);
      net.g = g;
      const a = new Actor(host, { team: 'CT', isPlayer: true });
      const w = new WeaponInst('famas'); w.mag = 0; w.reserve = 0; w.burst = true;
      host.dropWeapon(a, w);
      const second = new WeaponInst('ak47'); second.mag = 7; second.reserve = 120;
      host.dropWeapon(a, second);
      host.dropWeapon(a, null, true);
      const snap = JSON.parse(JSON.stringify(host.worldSnapshot()));
      const ammo = d => d.inst ? [d.inst.mag, d.inst.reserve, d.inst.burst] : 'c4';
      net.event(JSON.parse(JSON.stringify(events[0])));
      const before = ammo(g.drops[0]);
      g.drops[0].inst.mag = 8;
      g.applyWorldSnapshot(snap); g.applyWorldSnapshot(snap);
      for (const ev of events) net.event(ev);
      const after = g.drops.map(ammo);
      const count = [net.drops.size, g.scene.children.length];
      net.event({t: 'undrop', n: events[0].n});
      net.event({ ...events[1], n: 4, ammo: undefined });
      net.event({ ...events[1], n: 5, ammo: [-3, Infinity, 1] });
      return { before, after, count, legacy: g.drops.slice(-2).map(ammo), size: g.drops.length };
    })()`, ctx);
    expect(result).toEqual({
      before: [0, 0, true], after: [[0, 0, true], [7, 120, false], 'c4'], count: [3, 3],
      legacy: [[30, 90, false], [30, 90, false]], size: 4,
    });
  });

  it('reuses topbar markers over stable frames and updates deaths, sides, FFA and departures', () => {
    const hud = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/hud.js'), 'utf8');
    const result = vm.runInContext(`(() => {
      let writes = 0;
      const document = { createElement(tag) {
        const node = { tag, classList: { toggle(_, value) { writes++; node.dead = value; } } };
        return node;
      }};
      ${hud.replace('return api;', 'return { E, updateRoster };')}
      const row = () => ({
        children: [], replaceChildren() { this.children = []; },
        appendChild(node) { this.children.push(node); return node; },
        get childElementCount() { return this.children.length; },
        get lastElementChild() { return { remove: () => this.children.pop() }; },
      });
      const ct = HUD.E.aliveCT = row(), t = HUD.E.aliveT = row();
      const actors = Array.from({length: 10}, (_, i) => ({
        team: i < 5 ? 'CT' : 'T', alive: true, kills: i, pos: { x: 0, z: 0 },
      }));
      const update = () => HUD.updateRoster(actors, false);
      update();
      const first = ct.children[0];
      writes = 0;
      for (let i = 0; i < 144; i++) update();
      const stable = writes;
      actors[0].alive = false; update();
      const death = first.dead && first === ct.children[0];
      actors[0].alive = true; actors[1].team = 'T'; update();
      const changed = [first.dead, ct.childElementCount, t.childElementCount];
      const top = HUD.updateRoster(actors, true);
      const labels = [ct.children[0].textContent, t.children[0].textContent];
      actors.pop(); update();
      return [stable, death, changed, top, labels, t.childElementCount, t.children[0].tag];
    })()`, ctx);
    expect(result).toEqual([0, true, [false, 4, 6], 9, ['个人', '榜首'], 5, 'i']);
  });

  it('refunds only the purchased instance and never duplicates a teammate’s pickup or bot donation', () => {
    const result = vm.runInContext(`(() => {
      const g = Object.assign(Object.create(Game.prototype), {
        time: 2, drops: [], mode: { id: 'comp', canBuy: () => true }, mut: {},
        scene: new THREE.Scene(), world: { pointSolid: () => false }, emit() {},
      });
      const a = g.player = new Actor(g, { team: 'CT', isPlayer: true });
      const bot = new Actor(g, { team: 'CT', isBot: true });
      a.alive = bot.alive = true; a.sfx = bot.sfx = () => {}; a.money = 8000;
      a.giveWeapon('famas');
      const original = a.weapon;
      original.mag = 6;
      g.buy(a, 'aug'); g.refund('aug', a);
      const restored = [g.drops.length, a.weapon === original, a.weapon.mag, a.money];
      g.buy(a, 'aug');
      g.take(bot, g.drops[0], 0);
      g.refund('aug', a);
      const claimed = [a.inv.primary, a.slot, bot.weapon === original, g.drops.length, a.money];
      bot.money = 1850;
      const donated = g._fulfillBotDrop(bot, a);
      return { restored, claimed, donated, stillHeld: bot.weapon === original, dropped: g.drops[0]?.inst === original };
    })()`, ctx);
    expect(result.restored).toEqual([0, true, 6, 8000]);
    expect(result.claimed).toEqual([null, 'knife', true, 0, 8000]);
    expect(result.donated && result.dropped && !result.stillHeld).toBe(true);
  });

  it('keeps the C4 fuse on live time only, clears stale mirror meshes and respects the actual defuse deadline', () => {
    const result = vm.runInContext(`(() => {
      const g = Object.assign(Object.create(Game.prototype), {
        actors: [], scene: new THREE.Scene(), world: { clear: () => true },
        bombModel: () => ({ group: new THREE.Group() }), playAt() {}, sound2d() {},
      });
      const a = new Actor(g, { team: 'CT', isPlayer: true });
      a.alive = true; a.inv.defuser = true; a.cmd.use = true; g.actors.push(a);
      const run = (fuse, progress) => {
        const m = g.mode = new ModeComp(g);
        m.phase = 'live';
        m.bomb = { pos: a.pos.clone(), planted: true, defuser: a, defuseT: progress, timer: fuse, beepT: 1 };
        let reason = '';
        m.endRound = (_, why) => { reason = why; };
        m.explodeBomb = () => { reason = 'bomb'; };
        m.tick(1/128);
        return [reason, a.defusing];
      };
      const results = [run(0.003, 4.995), run(0.006, 4.995), run(1/128, 5 - 1/128)];
      const m = new ModeMirror(g, 'retake');
      m.phase = 'freeze'; m.tl = 2;
      const b = { p: 1, st: 'B', tm: 40, x: [1, 0, 2], y: 0 };
      m.syncBomb(b); m.updateLed(1);
      const clocks = [m.timeLeft(), m.bomb.timer, C4Clock.active(m)];
      m.phase = 'live'; m.updateLed(1);
      clocks.push(m.timeLeft(), C4Clock.active(m));
      m.phase = 'post'; m.updateLed(1);
      clocks.push(m.bomb.timer, C4Clock.active(m));
      m.round++; m.syncBomb({ ...b, p: 0, st: '' });
      return { results, clocks, cleared: !m.bombMesh && !m.bomb.site,
        labels: [40, 10.01, 10, 0.001, -1, NaN].map(C4Clock.format) };
    })()`, ctx);
    expect(result.results).toEqual([['bomb', false], ['defuse', false], ['defuse', false]]);
    expect(result.clocks).toEqual([2, 40, false, 39, true, 39, false]);
    expect(result.cleared).toBe(true);
    expect(result.labels).toEqual(['0:40', '0:11', '10.0s', '0.1s', '0.0s', '--:--']);
  });

  it('keeps all eight sight axes clear and prevents crouched or just-unscoped sniper accuracy leaks', () => {
    const result = vm.runInContext(`(() => {
      const a = new Actor({ time: 0 }, { team: 'CT', isPlayer: true });
      a.alive = true; a.sfx = () => {};
      const vm = new ViewModel(), q = new THREE.Quaternion();
      const seen = [];
      for (const def of Object.values(WEAPONS).filter(d => d.scope)) {
        a.inv.primary = new WeaponInst(def.id); a.switchTo('primary', true);
        a.ducked = true; a.adsAmount = 1; a.zoomT = 1;
        if (def.type === 'sniper' && a.inaccuracy() < def.inaccStand) throw Error(def.id + ' hip accuracy');
        a.scoped = 1;
        for (let i = 0; i < 80; i++) vm.update(1/60, a, q, 0, 0, 1);
        if (def.type === 'sniper') {
          if (vm.root.visible || a.inaccuracy() > def.inaccScoped) throw Error(def.id + ' zoom');
        } else {
          vm.kickRX.v = 20; vm.land.v = 2;
          vm.update(1/60, a, q, 20, -20, 1);
          vm.scene.updateMatrixWorld(true);
          const center = vm.cur.adsAnchor.getWorldPosition(new THREE.Vector3());
          if (!vm.cur.reticleMat || Math.hypot(center.x, center.y) > 0.00001) throw Error(def.id + ' center');
          const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0,0,-1), vm.camera.near, vm.camera.far);
          const hits = ray.intersectObject(vm.cur.group, true);
          if (hits.some(h => !h.object.material.transparent) || !hits.some(h => h.object.material === vm.cur.reticleMat)) throw Error(def.id + ' obstruction');
        }
        seen.push(def.id);
      }
      return seen.sort();
    })()`, ctx);
    expect(result).toEqual(['aug', 'awp', 'barrett', 'p90', 'scar20', 'sg553', 'ssg08', 'vector']);
  });
});

describe('Sandstorm Browser Compatibility & Input Handling (Core vm)', () => {
  const THREE_SCRIPT = fs.readFileSync(path.join(SANDSTORM_DIR, 'lib/three.min.js'), 'utf8');
  function createCoreInputHarness(opts: { inIframe?: boolean } = {}) {
    type ListenerEntry = { fn: (e: Record<string, unknown>) => unknown; capture: boolean };
    const makeListenerStore = () => {
      const map = new Map<string, ListenerEntry[]>();
      return {
        add(type: string, fn: (e: Record<string, unknown>) => unknown, rawOpts?: boolean | { capture?: boolean }) {
          const capture = typeof rawOpts === 'boolean' ? rawOpts : !!(rawOpts && rawOpts.capture);
          const arr = map.get(type) || [];
          arr.push({ fn, capture });
          map.set(type, arr);
        },
        list(type: string, capture: boolean) {
          return (map.get(type) || []).filter((x) => x.capture === capture);
        },
      };
    };

    const stores = {
      window: makeListenerStore(),
      document: makeListenerStore(),
      canvas: makeListenerStore(),
    };
    const opLog: string[] = [];
    const parentMessages: Array<{ msg: unknown; origin: string }> = [];
    const kbLockCalls: unknown[] = [];
    let kbUnlockCount = 0;

    const canvas: Record<string, unknown> = {
      tagName: 'CANVAS',
      width: 1366,
      height: 768,
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener: (t: string, fn: (e: Record<string, unknown>) => unknown, o?: boolean | { capture?: boolean }) =>
        stores.canvas.add(t, fn, o),
      focus() {
        opLog.push('canvas.focus');
      },
      requestPointerLock() {
        opLog.push('canvas.requestPointerLock');
        doc.pointerLockElement = canvas;
        return Promise.resolve();
      },
      requestFullscreen() {
        opLog.push('canvas.requestFullscreen');
        doc.fullscreenElement = canvas;
        return Promise.resolve();
      },
      webkitRequestFullscreen() {
        opLog.push('canvas.webkitRequestFullscreen');
        doc.webkitFullscreenElement = canvas;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1366, height: 768 }),
      contains: (el: unknown) => el === canvas,
    };

    const buymenuEl = {
      tagName: 'DIV',
      scrollTop: 0,
      scrollHeight: 600,
      clientHeight: 300,
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains: (cls: string) => cls === 'hidden',
      },
      closest: () => null,
    };

    const doc: Record<string, unknown> = {
      pointerLockElement: null,
      fullscreenElement: null,
      webkitFullscreenElement: null,
      hidden: false,
      activeElement: null,
      documentElement: {
        dataset: {},
        style: { setProperty() {} },
        requestFullscreen() {
          opLog.push('documentElement.requestFullscreen');
          doc.fullscreenElement = doc.documentElement;
          return Promise.resolve();
        },
        webkitRequestFullscreen() {
          opLog.push('documentElement.webkitRequestFullscreen');
          doc.webkitFullscreenElement = doc.documentElement;
        },
      },
      body: { classList: { add() {}, remove() {}, toggle() {} } },
      addEventListener: (t: string, fn: (e: Record<string, unknown>) => unknown, o?: boolean | { capture?: boolean }) =>
        stores.document.add(t, fn, o),
      exitPointerLock() {
        opLog.push('document.exitPointerLock');
        doc.pointerLockElement = null;
      },
      exitFullscreen() {
        opLog.push('document.exitFullscreen');
        doc.fullscreenElement = null;
        return Promise.resolve();
      },
      webkitExitFullscreen() {
        opLog.push('document.webkitExitFullscreen');
        doc.webkitFullscreenElement = null;
      },
      elementFromPoint: () => null,
      getElementById: (id: string) => (id === 'buymenu' ? buymenuEl : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeFakeCanvas(),
    };

    const storage = new Map<string, string>();
    const sandbox: Record<string, unknown> = {
      console,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      performance: { now: () => 10_000 },
      innerWidth: 1366,
      innerHeight: 768,
      devicePixelRatio: 1,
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
      document: doc,
      navigator: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131.0.0.0',
        keyboard: {
          lock: (keys: unknown) => {
            opLog.push('navigator.keyboard.lock');
            kbLockCalls.push(keys);
            return Promise.resolve();
          },
          unlock: () => {
            opLog.push('navigator.keyboard.unlock');
            kbUnlockCount++;
          },
        },
      },
      location: {
        search: '',
        href: 'https://lvtushouji.xyz/sandstorm/index.html',
        origin: 'https://lvtushouji.xyz',
      },
      HUD: { buyOpen: false, radioOpen: false },
      Engine: { game: null, paused: false, forceRun: false },
      addEventListener: (t: string, fn: (e: Record<string, unknown>) => unknown, o?: boolean | { capture?: boolean }) =>
        stores.window.add(t, fn, o),
      postMessage: () => {},
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.parent = opts.inIframe
      ? {
          postMessage(msg: unknown, origin: string) {
            opLog.push('parent.postMessage:' + (msg as { type?: string })?.type);
            parentMessages.push({ msg, origin });
          },
        }
      : sandbox;

    const ctx = vm.createContext(sandbox);
    vm.runInContext(THREE_SCRIPT, ctx, { filename: 'lib/three.min.js' });
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/core.js'), 'utf8');
    vm.runInContext(code, ctx, { filename: 'js/core.js' });
    vm.runInContext('Settings.load();', ctx);
    (ctx as Record<string, unknown>).__testCanvas = canvas;
    vm.runInContext('Input.init(__testCanvas);', ctx);

    const dispatch = (
      target: 'window' | 'document' | 'canvas',
      type: string,
      init: Record<string, unknown> = {},
    ) => {
      let stopped = false;
      const ev: Record<string, unknown> = {
        type,
        defaultPrevented: false,
        target: init.target ?? (target === 'canvas' ? canvas : target === 'document' ? doc : sandbox),
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        ...init,
      };
      const pathOrder: Array<'window' | 'document' | 'canvas'> =
        target === 'canvas'
          ? ['window', 'document', 'canvas']
          : target === 'document'
            ? ['window', 'document']
            : ['window'];
      for (const node of pathOrder) {
        for (const h of stores[node].list(type, true)) {
          h.fn(ev);
          if (stopped) return ev;
        }
      }
      for (const node of [...pathOrder].reverse()) {
        for (const h of stores[node].list(type, false)) {
          h.fn(ev);
          if (stopped) return ev;
        }
      }
      return ev;
    };

    return { ctx, doc, canvas, opLog, parentMessages, kbLockCalls, getKbUnlockCount: () => kbUnlockCount, dispatch };
  }

  it('defaults crouch to KeyC with ControlLeft alt and resolves Left/Right modifiers symmetrically', () => {
    const h = createCoreInputHarness();
    const res = vm.runInContext(
      `(() => {
        const duckDef = DEFAULT_BINDS.duck;
        const duckAltDef = DEFAULT_BINDS.duckAlt;
        const labels = ['Backspace', 'Delete', 'Enter', 'Numpad1', 'PageUp'].map((k) => formatKeyCode(k));

        Input.down.add('ControlRight');
        const ctrlRightActivatesAlt = Input.bindDown('duckAlt');
        Input.down.clear();

        Settings.data.binds.duckAlt = 'ControlRight';
        Input.down.add('ControlLeft');
        const ctrlLeftActivatesRightBind = Input.bindDown('duckAlt');
        Input.down.clear();

        Input.down.add('ShiftRight');
        const shiftRightActivatesWalk = Input.bindDown('walk');
        Input.down.clear();

        Settings.data.binds.walk = 'ShiftRight';
        Input.down.add('ShiftLeft');
        const shiftLeftActivatesRightBind = Input.bindDown('walk');

        return {
          duckDef,
          duckAltDef,
          labels,
          ctrlRightActivatesAlt,
          ctrlLeftActivatesRightBind,
          shiftRightActivatesWalk,
          shiftLeftActivatesRightBind,
        };
      })()`,
      h.ctx,
    ) as {
      duckDef: string;
      duckAltDef: string;
      labels: string[];
      ctrlRightActivatesAlt: boolean;
      ctrlLeftActivatesRightBind: boolean;
      shiftRightActivatesWalk: boolean;
      shiftLeftActivatesRightBind: boolean;
    };

    expect(res.duckDef).toBe('KeyC');
    expect(res.duckAltDef).toBe('ControlLeft');
    expect(res.labels.every((l) => typeof l === 'string' && l.length > 0)).toBe(true);
    expect(res.ctrlRightActivatesAlt).toBe(true);
    expect(res.ctrlLeftActivatesRightBind).toBe(true);
    expect(res.shiftRightActivatesWalk).toBe(true);
    expect(res.shiftLeftActivatesRightBind).toBe(true);
  });

  it('guards IME composition, prevents Alt/F1/F2 in active match while leaving DevTools free, and cleans keyup during keyCapture', () => {
    const h = createCoreInputHarness();
    vm.runInContext('Engine.game = { over: false }; Engine.paused = false;', h.ctx);

    const compEv = h.dispatch('window', 'keydown', { code: 'KeyW', isComposing: true });
    const ime229Ev = h.dispatch('window', 'keydown', { code: 'KeyD', keyCode: 229 });
    const wDownAfterIme = vm.runInContext("Input.isDown('KeyW') || Input.isDown('KeyD')", h.ctx);

    const altDown = h.dispatch('window', 'keydown', { code: 'AltLeft' });
    const altUp = h.dispatch('window', 'keyup', { code: 'AltLeft' });
    const f1Down = h.dispatch('window', 'keydown', { code: 'F1' });
    const f2Down = h.dispatch('window', 'keydown', { code: 'F2' });
    const f12Down = h.dispatch('window', 'keydown', { code: 'F12' });
    const devtoolsDown = h.dispatch('window', 'keydown', { code: 'KeyI', ctrlKey: true, shiftKey: true });

    vm.runInContext('Input.locked = true;', h.ctx);
    h.dispatch('window', 'keydown', { code: 'KeyW' });
    const heldBefore = vm.runInContext("Input.isDown('KeyW')", h.ctx);
    vm.runInContext('Input.keyCapture = () => true;', h.ctx);
    h.dispatch('window', 'keyup', { code: 'KeyW' });
    const heldAfterCaptureKeyup = vm.runInContext("Input.isDown('KeyW')", h.ctx);

    expect(compEv.defaultPrevented).toBe(false);
    expect(ime229Ev.defaultPrevented).toBe(false);
    expect(wDownAfterIme).toBe(false);
    expect(altDown.defaultPrevented).toBe(true);
    expect(altUp.defaultPrevented).toBe(true);
    expect(f1Down.defaultPrevented).toBe(true);
    expect(f2Down.defaultPrevented).toBe(true);
    expect(f12Down.defaultPrevented).toBe(false);
    expect(devtoolsDown.defaultPrevented).toBe(false);
    expect(heldBefore).toBe(true);
    expect(heldAfterCaptureKeyup).toBe(false);
  });

  it('blocks Mouse3/4 side-button navigation in match/auxclick and avoids Edge right-drag gestures in softActive', () => {
    const h = createCoreInputHarness();

    // Outside active match, side buttons are not blocked
    const idleAux = h.dispatch('canvas', 'auxclick', { button: 3 });

    // Inside active match (even without pointer lock), side buttons and right-click gestures must be prevented
    vm.runInContext('Engine.game = { over: false }; Engine.paused = false;', h.ctx);
    const activeDown = h.dispatch('canvas', 'mousedown', { button: 3 });
    const activeUp = h.dispatch('canvas', 'mouseup', { button: 4 });
    const activeAux3 = h.dispatch('canvas', 'auxclick', { button: 3 });
    const activeAux4 = h.dispatch('canvas', 'auxclick', { button: 4 });
    const rightPointerDown = h.dispatch('document', 'pointerdown', { button: 2, buttons: 2 });
    const rightPointerMove = h.dispatch('document', 'pointermove', { button: -1, buttons: 2 });
    const rightPointerUp = h.dispatch('document', 'pointerup', { button: 2, buttons: 0 });
    const rightAux = h.dispatch('document', 'auxclick', { button: 2 });
    const matchDrag = h.dispatch('document', 'dragstart', {});
    const matchCtx = h.dispatch('document', 'contextmenu', {});
    const editableCtx = h.dispatch('document', 'contextmenu', { target: { tagName: 'INPUT' } });

    // In softActive, right-button press acts immediately as mPressed[2]/mouse[2] and never uses right-drag look
    vm.runInContext('Input.softActive = true; Input.endTick();', h.ctx);
    h.dispatch('canvas', 'mousedown', { button: 2, clientX: 600, clientY: 360 });
    h.dispatch('canvas', 'mousemove', { clientX: 680, clientY: 390, buttons: 2 });
    const rightClickState = vm.runInContext('({ down: !!Input.mouse[2], pressed: !!Input.mPressed[2], dx: Input.dx })', h.ctx) as {
      down: boolean;
      pressed: boolean;
      dx: number;
    };
    h.dispatch('canvas', 'mouseup', { button: 2 });

    // Left-drag past 6px threshold arms drag mode without a jump, then subsequent movement turns view without triggering fire
    vm.runInContext('Input.endTick();', h.ctx);
    h.dispatch('canvas', 'mousedown', { button: 0, clientX: 600, clientY: 360 });
    h.dispatch('canvas', 'mousemove', { clientX: 630, clientY: 360, buttons: 1 });
    h.dispatch('canvas', 'mousemove', { clientX: 650, clientY: 360, buttons: 1 });
    const leftDragState = vm.runInContext('({ dx: Input.dx, fireDown: !!Input.mouse[0] })', h.ctx) as {
      dx: number;
      fireDown: boolean;
    };

    expect(idleAux.defaultPrevented).toBe(false);
    expect(activeDown.defaultPrevented).toBe(true);
    expect(activeUp.defaultPrevented).toBe(true);
    expect(activeAux3.defaultPrevented).toBe(true);
    expect(activeAux4.defaultPrevented).toBe(true);
    expect(rightPointerDown.defaultPrevented).toBe(true);
    expect(rightPointerMove.defaultPrevented).toBe(true);
    expect(rightPointerUp.defaultPrevented).toBe(true);
    expect(rightAux.defaultPrevented).toBe(true);
    expect(matchDrag.defaultPrevented).toBe(true);
    expect(matchCtx.defaultPrevented).toBe(true);
    expect(editableCtx.defaultPrevented).toBe(false);
    expect(rightClickState.down).toBe(true);
    expect(rightClickState.pressed).toBe(true);
    expect(rightClickState.dx).toBe(0);
    expect(leftDragState.dx).not.toBe(0);
    expect(leftDragState.fireDown).toBe(false);
  });

  it('clamps virtual cursor inside viewport bounds and smooths precision touchpad wheel deltas', () => {
    const h = createCoreInputHarness();
    vm.runInContext('Engine.game = { over: false }; Engine.paused = false;', h.ctx);

    // Edge clamp when unlocked (softActive)
    vm.runInContext('Engine.game = { over: false }; Engine.paused = false; Input.softActive = true;', h.ctx);
    h.dispatch('canvas', 'mousemove', { clientX: 1366, clientY: 768 });
    const maxUnlocked = vm.runInContext('({ x: Input.cursorX, y: Input.cursorY })', h.ctx) as { x: number; y: number };

    // Edge clamp when locked (also verifying >1600 Chromium spike filter leaves cursor untouched)
    h.doc.pointerLockElement = h.canvas;
    vm.runInContext('Input.locked = true;', h.ctx);
    h.dispatch('canvas', 'mousemove', { movementX: -5000, movementY: -5000 });
    const afterSpike = vm.runInContext('({ x: Input.cursorX, y: Input.cursorY })', h.ctx) as { x: number; y: number };
    h.dispatch('canvas', 'mousemove', { movementX: -900, movementY: -900 });
    h.dispatch('canvas', 'mousemove', { movementX: -900, movementY: -900 });
    const minLocked = vm.runInContext('({ x: Input.cursorX, y: Input.cursorY })', h.ctx) as { x: number; y: number };
    h.dispatch('canvas', 'mousemove', { movementX: 900, movementY: 900 });
    h.dispatch('canvas', 'mousemove', { movementX: 900, movementY: 900 });
    const maxLocked = vm.runInContext('({ x: Input.cursorX, y: Input.cursorY })', h.ctx) as { x: number; y: number };

    // Micro pixel wheel events (< 28px threshold) accumulate without firing immediately
    vm.runInContext('Input.endTick();', h.ctx);
    h.dispatch('canvas', 'wheel', { deltaMode: 0, deltaY: 10 });
    h.dispatch('canvas', 'wheel', { deltaMode: 0, deltaY: 10 });
    const afterTwoMicro = vm.runInContext('({ w: Input.wheel, acc: Input.wheelAcc })', h.ctx) as {
      w: number;
      acc: number;
    };

    h.dispatch('canvas', 'wheel', { deltaMode: 0, deltaY: 10 });
    const afterThirdMicro = vm.runInContext('({ w: Input.wheel, acc: Input.wheelAcc })', h.ctx) as {
      w: number;
      acc: number;
    };

    // Firefox DOM_DELTA_LINE (deltaMode=1) normalizes line height and fires on single notch
    vm.runInContext('Input.endTick();', h.ctx);
    h.dispatch('canvas', 'wheel', { deltaMode: 1, deltaY: -1 });
    const afterLineScroll = vm.runInContext('({ w: Input.wheel })', h.ctx) as { w: number };

    expect(maxUnlocked).toEqual({ x: 1365, y: 767 });
    expect(afterSpike).toEqual({ x: 1365, y: 767 });
    expect(minLocked).toEqual({ x: 0, y: 0 });
    expect(maxLocked).toEqual({ x: 1365, y: 767 });
    expect(afterTwoMicro.w).toBe(0);
    expect(afterTwoMicro.acc).toBe(20);
    expect(afterThirdMicro.w).toBe(1);
    expect(afterLineScroll.w).toBe(-1);
  });

  it('orders pointer lock before fullscreen at top-level, avoids iframe keyboard.lock race via postMessage, and routes desktop NotAllowedError to cooldown prompt', async () => {
    // Top-level context: pointer lock MUST run before fullscreen so requestFullscreen() does not consume transient activation
    const top = createCoreInputHarness({ inIframe: false });
    vm.runInContext('Settings.data.kbLock = true; Input.lock();', top.ctx);
    await Promise.resolve();
    vm.runInContext('Input.syncKeyboardLock(false);', top.ctx);

    const fsIdxTop = top.opLog.indexOf('documentElement.requestFullscreen');
    const lockIdxTop = top.opLog.indexOf('canvas.requestPointerLock');
    expect(lockIdxTop).toBeGreaterThan(-1);
    expect(fsIdxTop).toBeGreaterThan(lockIdxTop);
    expect(top.kbLockCalls.length).toBeGreaterThanOrEqual(1);
    expect(top.getKbUnlockCount()).toBe(1);

    // Embedded iframe context: notifies parent with v5 sandstorm:kblock + sandstorm:fullscreen
    const frame = createCoreInputHarness({ inIframe: true });
    vm.runInContext('Settings.data.kbLock = true; Input.lock();', frame.ctx);

    const postIdx = frame.opLog.indexOf('parent.postMessage:sandstorm:kblock');
    const fsPostIdx = frame.opLog.indexOf('parent.postMessage:sandstorm:fullscreen');
    const fsIdx = frame.opLog.indexOf('documentElement.requestFullscreen');
    expect(postIdx).toBeGreaterThan(-1);
    expect(fsPostIdx).toBeGreaterThan(-1);
    expect(fsIdx).toBeGreaterThan(postIdx);
    expect(frame.kbLockCalls).toHaveLength(0);
    expect(frame.parentMessages[0]?.msg).toMatchObject({
      type: 'sandstorm:kblock',
      lock: true,
      enabled: true,
    });
    expect(frame.parentMessages[1]?.msg).toMatchObject({
      type: 'sandstorm:fullscreen',
      active: true,
      kbLock: true,
    });

    // _fsTransitionUntil 650ms debounce shield suppresses false pointerlockchange pause while explicit Escape still triggers onUnlock
    const shield = createCoreInputHarness({ inIframe: true });
    vm.runInContext(
      `(() => {
        globalThis.__shieldStats = { normalUnlocks: 0, fsShieldUnlocks: 0, lastExplicitEsc: false };
        Engine.game = { over: false };
        Engine.paused = false;
        Input.onUnlock = (info) => {
          globalThis.__shieldStats.normalUnlocks++;
          globalThis.__shieldStats.lastExplicitEsc = !!(info && info.explicitEsc);
        };
        Input.onFsTransitionUnlock = () => { globalThis.__shieldStats.fsShieldUnlocks++; };
        Input.locked = true;
        Input.markFsTransition(650);
      })()`,
      shield.ctx,
    );
    shield.doc.pointerLockElement = null;
    shield.dispatch('document', 'pointerlockchange');
    const afterShield = vm.runInContext(
      '({ ...globalThis.__shieldStats, fsUntil: Input._fsTransitionUntil })',
      shield.ctx,
    ) as { normalUnlocks: number; fsShieldUnlocks: number; lastExplicitEsc: boolean; fsUntil: number };
    expect(afterShield.normalUnlocks).toBe(0);
    expect(afterShield.fsShieldUnlocks).toBe(1);
    expect(afterShield.fsUntil).toBeGreaterThan(10_000);

    // Explicit Escape during fs transition MUST still reach onUnlock({ explicitEsc: true })
    vm.runInContext('Input.locked = true; Input._explicitEscT = performance.now();', shield.ctx);
    shield.doc.pointerLockElement = null;
    shield.dispatch('document', 'pointerlockchange');
    const afterEsc = vm.runInContext('globalThis.__shieldStats', shield.ctx) as {
      normalUnlocks: number;
      lastExplicitEsc: boolean;
    };
    expect(afterEsc.normalUnlocks).toBe(1);
    expect(afterEsc.lastExplicitEsc).toBe(true);

    // Fine-pointer desktop NotAllowedError goes to onLockCooldown (prompt click-to-lock), whereas coarse/unsupported goes to onLockFail
    const errHarness = createCoreInputHarness({ inIframe: true });
    const errRes = await vm.runInContext(
      `(async () => {
        let cooldownErr = null;
        let failErr = null;
        window.matchMedia = () => ({ matches: true });
        Input.onLockCooldown = (e) => { cooldownErr = e && e.name; };
        Input.onLockFail = (e) => { failErr = e && e.name; };
        __testCanvas.requestPointerLock = () => Promise.reject(Object.assign(new Error('gesture'), { name: 'NotAllowedError' }));
        Input.lock();
        await Promise.resolve();
        await Promise.resolve();

        const desktopNotAllowedCooldown = cooldownErr;
        cooldownErr = null;
        failErr = null;
        window.matchMedia = () => ({ matches: false });
        __testCanvas.requestPointerLock = () => Promise.reject(Object.assign(new Error('unsupported'), { name: 'NotSupportedError' }));
        Input.lock();
        await Promise.resolve();
        await Promise.resolve();
        return { desktopNotAllowedCooldown, coarseUnsupportedFail: failErr };
      })()`,
      errHarness.ctx,
    ) as { desktopNotAllowedCooldown: string | null; coarseUnsupportedFail: string | null };

    expect(errRes.desktopNotAllowedCooldown).toBe('NotAllowedError');
    expect(errRes.coarseUnsupportedFail).toBe('NotSupportedError');

    // Bug #19 regression: Input.isFullscreen() must NOT falsely return true when viewport == screen size while fullscreenElement is null
    const fsHarness = createCoreInputHarness({ inIframe: false });
    const fsRes = vm.runInContext(
      `(() => {
        window.screen = { width: 1366, height: 768 };
        window.innerWidth = 1366;
        window.innerHeight = 768;
        const whenNotFs = Input.isFullscreen();
        Input._hostFullscreen = true;
        const whenHostFs = Input.isFullscreen();
        Input._hostFullscreen = false;
        return { whenNotFs, whenHostFs };
      })()`,
      fsHarness.ctx,
    ) as { whenNotFs: boolean; whenHostFs: boolean };
    expect(fsRes.whenNotFs).toBe(false);
    expect(fsRes.whenHostFs).toBe(true);
  });

  it('guards against involuntary mid-game auto-pause: shields resize jitter, locks Ctrl+T, and only pauses on explicit Escape', () => {
    // 1. Static guard on main.js: Input.onUnlock MUST NOT call self.pause() without explicitEsc, and resume() must skipFullscreen
    const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
    const onUnlockMatch = mainSrc.match(/Input\.onUnlock\s*=\s*\(info\)\s*=>\s*\{[\s\S]*?\n    \};/);
    expect(onUnlockMatch).not.toBeNull();
    expect(onUnlockMatch![0]).toContain('if (info && info.explicitEsc)');
    expect(mainSrc).toContain('Input.lock({ skipFullscreen: true })');

    // 2. Runtime Input harness: resize activates fs transition shield & Ctrl+T is prevented in active match + included in KB_LOCK_KEYS
    const h = createCoreInputHarness({ inIframe: true });
    vm.runInContext(
      `(() => {
        globalThis.__pauseStats = { normalUnlocks: 0, fsShieldUnlocks: 0 };
        Engine.game = { over: false };
        Engine.paused = false;
        Input.onUnlock = () => { globalThis.__pauseStats.normalUnlocks++; };
        Input.onFsTransitionUnlock = () => { globalThis.__pauseStats.fsShieldUnlocks++; };
        Input.locked = true;
      })()`,
      h.ctx,
    );
    h.dispatch('window', 'resize');
    h.doc.pointerLockElement = null;
    h.dispatch('document', 'pointerlockchange');
    const afterResizeUnlock = vm.runInContext('globalThis.__pauseStats', h.ctx) as {
      normalUnlocks: number;
      fsShieldUnlocks: number;
    };
    expect(afterResizeUnlock.normalUnlocks).toBe(0);
    expect(afterResizeUnlock.fsShieldUnlocks).toBe(1);

    // Ctrl+T during unlocked active match must be preventDefault'd (prevents new tab stealing focus)
    const ctrlT = h.dispatch('window', 'keydown', { code: 'KeyT', ctrlKey: true });
    expect(ctrlT.defaultPrevented).toBe(true);

    // KB_LOCK_KEYS must include KeyT and Space
    const kbHasKeys = vm.runInContext("KB_LOCK_KEYS.includes('KeyT') && KB_LOCK_KEYS.includes('Space')", h.ctx) as boolean;
    expect(kbHasKeys).toBe(true);
  });

  it('verifies V6.5 build wiring (sw __BUILD_HASH__, _headers PWA rules, 30 js scripts, and persistent weekly/co-op HUD skeleton)', () => {
    // 1. Service Worker build hash replacement helper
    const swRaw = "const CACHE_NAME = 'lvtushouji-shell-__BUILD_HASH__';\n// __BUILD_HASH__";
    const swStamped = applySwBuildHash(swRaw, 'a1b2c3d4e5f6');
    expect(swStamped).not.toContain('__BUILD_HASH__');
    expect(swStamped).toContain("lvtushouji-shell-a1b2c3d4e5f6");

    // 2. public/_headers preserves CSP & adds /sw.js + /manifest.webmanifest cache headers
    const headersRaw = fs.readFileSync(path.resolve(process.cwd(), 'public', '_headers'), 'utf8');
    expect(headersRaw).toContain('Content-Security-Policy:');
    expect(headersRaw).toContain('/sw.js');
    expect(headersRaw).toContain('Cache-Control: no-cache, no-store, must-revalidate');
    expect(headersRaw).toContain('/manifest.webmanifest');
    expect(headersRaw).toContain('Cache-Control: public, max-age=3600');

    // 3. hud.js weekly/co-op HUD updates strictly in-place via persistent _pkRefs skeleton + guarded PerfDiag/TouchHud
    const hudSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8');
    expect(hudSrc).toContain('data-r="wkBar"');
    expect(hudSrc).toContain('data-r="wkDelta"');
    expect(hudSrc).toContain('data-r="coopBar"');
    expect(hudSrc).toContain("typeof PerfDiag !== 'undefined'");
    expect(hudSrc).toContain("typeof TouchHud !== 'undefined'");
    expect(hudSrc).not.toContain("setHTML('parkourHud'");

    // 4. parkour.js isolates weekly submissions from permanent leaderboard and supports co-op checkpoints
    const pkSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'parkour.js'), 'utf8');
    expect(pkSrc).toContain('SandstormAccount.startWeeklyRun');
    expect(pkSrc).toContain('SandstormAccount.submitWeeklyRun');
    expect(pkSrc).toContain('onCoopCheckpoint');
  });

  it('verifies SecurityError fallback, TouchHud hardening, safe-area CSS, bg-pump on-demand, map HDR redlines, and NetConn handshake safety', async () => {
    // 1. P1-40 + Edge cooldown guard:
    //    - Outside cooldown (sandbox iframe without allow-pointer-lock): SecurityError falls back immediately to onLockFail
    //    - Within 1.45s post-unlock cooldown on desktop fine-pointer: SecurityError routes to onLockCooldown (prevents Edge softActive right-drag gestures)
    //    - During fullscreen transition shield: SecurityError routes to onFsTransitionUnlock
    const secHarness = createCoreInputHarness({ inIframe: true });
    const secRes = await vm.runInContext(
      `(async () => {
        let cooldownErr = null;
        let failErr = null;
        let fsErr = null;
        window.matchMedia = () => ({ matches: true });
        Input.onLockCooldown = (e) => { cooldownErr = e && e.name; };
        Input.onLockFail = (e) => { failErr = e && e.name; };
        Input.onFsTransitionUnlock = (e) => { fsErr = e && e.name; };
        __testCanvas.requestPointerLock = () => Promise.reject(Object.assign(new Error('sandbox'), { name: 'SecurityError' }));
        Input.lock();
        await Promise.resolve();
        await Promise.resolve();
        const outsideCooldown = { cooldownErr, failErr, fsErr };

        cooldownErr = null;
        failErr = null;
        fsErr = null;
        Input._fsTransitionUntil = 0;
        Input._lastUnlockT = performance.now();
        Input.lock({ skipFullscreen: true });
        await Promise.resolve();
        await Promise.resolve();
        const insideCooldown = { cooldownErr, failErr, fsErr };

        cooldownErr = null;
        failErr = null;
        fsErr = null;
        Input._lastUnlockT = -1e9;
        Input.markFsTransition(650);
        Input.lock({ skipFullscreen: true });
        await Promise.resolve();
        await Promise.resolve();
        const duringFs = { cooldownErr, failErr, fsErr };

        return { outsideCooldown, insideCooldown, duringFs };
      })()`,
      secHarness.ctx,
    ) as {
      outsideCooldown: { cooldownErr: string | null; failErr: string | null; fsErr: string | null };
      insideCooldown: { cooldownErr: string | null; failErr: string | null; fsErr: string | null };
      duringFs: { cooldownErr: string | null; failErr: string | null; fsErr: string | null };
    };
    expect(secRes.outsideCooldown).toEqual({ cooldownErr: null, failErr: 'SecurityError', fsErr: null });
    expect(secRes.insideCooldown).toEqual({ cooldownErr: 'SecurityError', failErr: null, fsErr: null });
    expect(secRes.duringFs).toEqual({ cooldownErr: null, failErr: null, fsErr: 'SecurityError' });

    // 2. Static redlines & hardening checks: TouchHud z-index/controls, safe-area CSS, viewport-fit, bg-pump on-demand, map HDR/BackSide, unhandledrejection, NetConn handshake safety
    const touchSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/touch-hud.js'), 'utf8');
    expect(touchSrc).toContain('z-index:8;');
    expect(touchSrc).toContain("dataset.action = 'pause'");
    expect(touchSrc).toContain("dataset.action = 'switch'");
    expect(touchSrc).toContain("['use', '交互'");
    expect(touchSrc).toContain('Math.max(1, rect.width * 0.3)');

    const htmlSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    expect(htmlSrc).toContain('viewport-fit=cover');

    const cssSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'css/style.css'), 'utf8');
    expect(cssSrc).toContain('env(safe-area-inset-top');
    expect(cssSrc).toContain('env(safe-area-inset-bottom');

    const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
    expect(mainSrc).toContain("window.addEventListener('unhandledrejection'");
    expect(mainSrc).toContain('syncBgPump()');
    expect(mainSrc).toContain("type: 'sandstorm:ready'");

    const bgPumpSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/bg-pump.js'), 'utf8');
    expect(bgPumpSrc).toContain("cmd === 'start'");
    expect(bgPumpSrc).toContain("cmd === 'stop'");

    const netSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/net.js'), 'utf8');
    expect(netSrc).toContain('if (!welcomed)');
    expect(netSrc).toContain("'duplicate_user'");
    expect(netSrc).toContain('host_reconnecting');
    expect(netSrc).toContain('host_reconnected');
    expect(netSrc).toContain('room_full_spectate_only');
    // Preserve user's relaxed WS timeouts (15000ms / 10000ms)
    expect(netSrc).toContain('this._openSocket(role, name, 15000)');
    expect(netSrc).toContain("this._openSocket(this.role || 'guest', this.name || '火星特勤', 10000)");

    const mapSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/map.js'), 'utf8');
    expect(mapSrc).not.toContain('new THREE.Color(4.2, 3.1, 0.55)');
    expect(mapSrc).not.toContain('new THREE.Color(4.2, 0.2, 0.35)');
    expect(mapSrc).not.toContain('new THREE.Color(1.85, 0.22, 0.36)');
    expect(mapSrc).not.toContain('polygonOffsetFactor: -1');
  });

  it('splits P2P/WS snapSeq and M-delta, fixes RTT/transport accuracy, and guards sendFast/WS bufferbloat', () => {
    const netCtx = createSandstormVm(['lib/three.min.js', 'js/core.js', 'js/net.js']);
    const res = vm.runInContext(
      `(() => {
        const makeActor = (id, pid, isRemote, isPlayer) => ({
          id, pid, name: 'P' + id, team: isPlayer ? 'CT' : 'T',
          alive: true, isBot: false, isPlayer: !!isPlayer, remote: !!isRemote,
          pos: { x: id, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
          yaw: 0, pitch: 0, duckAmt: 0, slideAmt: 0, hp: 100, maxHp: 100,
          armor: 0, money: 800, kills: 0, deaths: 0, assists: 0, mvp: 0,
          headshots: 0, damageDealt: 0, arLevel: 0, arProgress: 0,
          spawnSeq: 1, ping: null, lossPct: 0, transport: 'ws',
          recoilP: 0, recoilY: 0, punchP: 0, punchY: 0, aimPunchP: 0, aimPunchY: 0,
          velMod: 1, plantT: 0, defuseT: 0, recoilIdx: 0, fireInacc: 0, zoomT: 0,
          _netCorrSeq: 0, _netCorrected: false,
          inv: { primary: null, secondary: null, knife: { id: 'knife' }, nades: { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }, c4: false, defuser: false, zeus: false },
          weapon: null, slot: 'knife', events: [], hist: [],
          skinOf: () => 'default',
        });

        const p2pSqs = [];
        const wsSqs = [];
        const wsCorrections = [];
        const p2pMKeys = [];
        const wsMKeys = [];
        const conn = new NetConn('wss://lvtushouji.xyz/api/arena/ws?room=ABCDEF');
        conn.id = 1;
        conn.role = 'host';
        const fastCh = { readyState: 'open', bufferedAmount: 0, send: () => {} };
        const relCh = { readyState: 'open', bufferedAmount: 0, send: () => {} };
        conn.peers.set(2, { pid: 2, pc: null, fast: fastCh, rel: relCh, fastOpen: true, relOpen: true, transport: 'p2p', closed: false });
        // Peer 3 has ONLY rel open (not full dual-channel P2P) -> MUST report 'ws'
        conn.peers.set(3, { pid: 3, pc: null, fast: null, rel: relCh, fastOpen: false, relOpen: true, transport: 'p2p', closed: false });
        const singleChanTr = conn.peerTransport(3);
        const counts = conn.p2pCounts();

        conn.ws = { readyState: 1, bufferedAmount: 0, send: () => {} };
        conn.broadcastGame = (_json, _unrel, _pids, pkt, opts) => {
          if (!pkt || pkt.t !== 's') return;
          if (opts && opts.p2pOnly) {
            p2pSqs.push(pkt.sq);
            p2pMKeys.push(Object.keys(pkt.M || {}));
          } else if (opts && opts.wsOnly) {
            wsSqs.push(pkt.sq);
            wsMKeys.push(Object.keys(pkt.M || {}));
            if (pkt.M && pkt.M[3] && pkt.M[3].nc === 1) wsCorrections.push(pkt.sq);
          }
        };

        const hostPlayer = makeActor(1, 1, false, true);
        const p2pRem = makeActor(2, 2, true, false);
        const wsRem = makeActor(3, 3, true, false);
        const game = {
          time: 0, frozen: false, over: false, infiniteAmmo: false, timeoutLeft: 0, timeoutTeam: '',
          player: hostPlayer,
          actors: [hostPlayer, p2pRem, wsRem],
          mode: { phase: 'live', score: { CT: 0, T: 0 }, round: 1, bomb: null, canBuy: () => false, buyTimeLeft: () => 0, timeLeft: () => 100 },
        };
        const nh = new NetHost(conn);
        nh.hasSpectators = () => true;
        nh.attach(game);
        const hostInitMeta = { rtt: nh.rtt, ping: hostPlayer.ping, transport: nh.transport, counts: nh.p2pCounts() };

        // Run 24 ticks: inject a WS-peer correction at tick 3 (P2P-only tick!) and verify tick 4 still delivers nc:1 to WS
        for (let tick = 1; tick <= 24; tick++) {
          game.time = tick * (1 / 128);
          nh.postTick();
          if (tick === 2) {
            wsRem._netCorrected = true;
            wsRem._netCorrSeq = 1;
          }
        }
        const wsHadOnlySelfM = wsMKeys.every((keys) => keys.every((k) => k === '3'));
        const p2pHadOnlySelfM = p2pMKeys.every((keys) => keys.every((k) => k === '2'));

        // sendFast MUST drop congested 'in' instead of writing to ordered 'rel'
        const gConn = new NetConn('wss://lvtushouji.xyz/api/arena/ws?room=ABCDEF');
        gConn.id = 2; gConn.role = 'guest'; gConn.hostPid = 1;
        let relSent = 0, fastSent = 0, wsSent = 0;
        gConn.ws = { readyState: 1, bufferedAmount: 0, send: () => { wsSent++; } };
        gConn.peers.set(1, {
          pid: 1, pc: null,
          fast: { readyState: 'open', bufferedAmount: 30000, send: () => { fastSent++; } },
          rel: { readyState: 'open', bufferedAmount: 0, send: () => { relSent++; } },
          fastOpen: true, relOpen: true, transport: 'p2p', closed: false,
        });
        gConn.sendFast({ t: 'in', sq: 1, ss: 1, rt: 0, p: [0,0,0], v: [0,0,0], yw: 0, pt: 0, f: 0, da: 0, sa: 0, li: 0, c: [0,0], b: 0, e: 0 });
        const dropStats = { fastSent, relSent, wsSent };

        // NetClient transport switch resets sq/loss/rtt and roster() never clobbers local player ping/transport
        gConn.transport = 'ws';
        const cPlayer = makeActor(2, 2, false, true);
        cPlayer.ping = 33; cPlayer.transport = 'ws';
        const nc = new NetClient(gConn, {});
        nc.g = { player: cPlayer, actors: [cPlayer], mode: {}, time: 1 };
        nc.me = cPlayer;
        nc.byId.set(2, cPlayer);
        nc.latest = { A: [] };
        nc.snaps = [{ ht: 0, A: [] }];
        nc.lastSnapSq = 40; nc._snapLossWin = [1, 1, 1]; nc.lossPct = 33.3; nc.rtt = 180;
        nc.roster([{ n: 2, pid: 2, name: 'Me', team: 'CT', bot: 0, ping: 999, lossPct: 88, transport: 'p2p' }]);
        const afterRoster = { ping: cPlayer.ping, transport: cPlayer.transport };
        gConn.transport = 'p2p';
        nc.update(0.016);
        const afterSwitch = { lastSnapSq: nc.lastSnapSq, winLen: nc._snapLossWin.length, lossPct: nc.lossPct, rtt: nc.rtt };

        // WS adaptive input throttling & bufferbloat drop (edge clicks still pass through)
        const tConn = new NetConn('wss://lvtushouji.xyz/api/arena/ws?room=ABCDEF');
        tConn.id = 2; tConn.role = 'guest'; tConn.transport = 'ws';
        let tWsSent = 0;
        tConn.ws = { readyState: 1, bufferedAmount: 0, send: () => { tWsSent++; } };
        const tPlayer = makeActor(2, 2, false, true);
        tPlayer.cmd = { attack: false, attack2: false, use: false, walk: false, duck: false, jump: false, sprint: false, attackPressed: false, fwd: 0, side: 0 };
        const tc = new NetClient(tConn, {});
        tc.g = { player: tPlayer, actors: [tPlayer], mode: {}, time: 1 };
        tc.rtt = 180; // high RTT WS -> throttle non-edge to every 4 ticks
        for (let i = 0; i < 8; i++) tc.sendInput();
        const highRttNonEdgeSent = tWsSent;
        tWsSent = 0;
        tConn.ws.bufferedAmount = 20000;
        tc.sendInput(); // non-edge dropped
        tPlayer.cmd.attackPressed = true;
        tc.sendInput(); // edge MUST still send
        const bufGuard = { sentWithHighBuf: tWsSent };

        return {
          singleChanTr,
          counts,
          hostInitMeta,
          p2pSqs,
          wsSqs,
          wsCorrections,
          wsHadOnlySelfM,
          p2pHadOnlySelfM,
          dropStats,
          afterRoster,
          afterSwitch,
          highRttNonEdgeSent,
          bufGuard,
        };
      })()`,
      netCtx,
    ) as {
      singleChanTr: string;
      counts: { total: number; direct: number; turn: number };
      hostInitMeta: { rtt: number; ping: number; transport: string; counts: { total: number; direct: number; turn: number } };
      p2pSqs: number[];
      wsSqs: number[];
      wsCorrections: number[];
      wsHadOnlySelfM: boolean;
      p2pHadOnlySelfM: boolean;
      dropStats: { fastSent: number; relSent: number; wsSent: number };
      afterRoster: { ping: number; transport: string };
      afterSwitch: { lastSnapSq: number; winLen: number; lossPct: number; rtt: number | null };
      highRttNonEdgeSent: number;
      bufGuard: { sentWithHighBuf: number };
    };

    expect(res.singleChanTr).toBe('ws');
    expect(res.counts).toEqual({ total: 2, direct: 1, turn: 0 });
    expect(res.hostInitMeta).toEqual({ rtt: 0, ping: 0, transport: 'p2p', counts: { total: 2, direct: 1, turn: 0 } });
    expect(res.p2pSqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(res.wsSqs).toEqual([1, 2, 3, 4, 5, 6]);
    expect(res.wsCorrections).toEqual([1]);
    expect(res.wsHadOnlySelfM).toBe(true);
    expect(res.p2pHadOnlySelfM).toBe(true);
    expect(res.dropStats).toEqual({ fastSent: 0, relSent: 0, wsSent: 0 });
    expect(res.afterRoster).toEqual({ ping: 33, transport: 'ws' });
    expect(res.afterSwitch).toEqual({ lastSnapSq: 0, winLen: 0, lossPct: 0, rtt: null });
    expect(res.highRttNonEdgeSent).toBe(2);
    expect(res.bufGuard.sentWithHighBuf).toBe(1);
  });
});
