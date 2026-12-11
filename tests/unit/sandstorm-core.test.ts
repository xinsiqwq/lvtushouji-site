import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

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

describe('Sandstorm v4.0 Core Engine Invariants (Weapons, Ballistics, Maps, NavGrid, Ragdoll, Net Codec, Modes)', () => {
  let ctx: vm.Context;

  beforeAll(() => {
    ctx = createSandstormVm([
      'lib/three.min.js',
      'js/core.js',
      'js/world.js',
      'js/textures.js',
      'js/audio.js',
      'js/weapons.js',
      'js/skins.js',
      'js/gltf-models.js',
      'js/models.js',
      'js/viewmodel.js',
      'js/map.js',
      'js/effects.js',
      'js/ragdoll.js',
      'js/nav.js',
      'js/bot.js',
      'js/actor.js',
      'js/game.js',
      'js/net.js',
    ]);

    // Pre-seed lightweight CanvasTextures into Tex.sets so all 5 maps & models build in <150ms headlessly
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
        Tex.camo = { ct: t, t: t, dark: t };
        Tex.gun = { metal: t, poly: t };
        Tex.sprites = { glow: t, smoke: t, fire: t, flash: t, spark: t, ring: t, blood: t, star: t, dot: t, shell: t };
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

  it('balances M4A1-S helmet headshot under 100 while preserving 4-shot chest lethality, and exposes v4.0 weapons & wallbang material pens', () => {
    const res = vm.runInContext(
      `(() => {
        const m4s = WEAPONS.m4a1s;
        const helmetHs = m4s.damage * m4s.hsMult * m4s.armorPen;
        const chest4 = m4s.damage * m4s.armorPen * 4;
        return {
          version: VERSION,
          m4sHsMult: m4s.hsMult,
          helmetHs,
          chest4,
          woodPen: MATS.wood.pen,
          metalPen: MATS.metal.pen,
          iceFriction: MATS.ice.friction,
          hasXm1014: !!WEAPONS.xm1014,
          hasAug: !!WEAPONS.aug && WEAPONS.aug.scopeOverlay === 'dot',
          hasSg553: !!WEAPONS.sg553 && WEAPONS.sg553.scopeOverlay === 'dot',
          hasZeus: !!WEAPONS.zeus && WEAPONS.zeus.type === 'zeus' && WEAPONS.zeus.maxRange <= 6,
          hasDecoy: !!WEAPONS.decoy && GRENADE_ORDER.includes('decoy'),
          augStats: weaponStats('aug'),
          xmStats: weaponStats('xm1014'),
        };
      })()`,
      ctx,
    ) as {
      version: string;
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

    expect(res.version).toBe('4.0.0');
    expect(res.m4sHsMult).toBe(3.45);
    expect(res.helmetHs).toBeCloseTo(91.77, 1);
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

  it('validates all 5 maps for inSite Y-height guard, Wingman 2v2 spawns, ModeRetake >=10m actual CT/T spawn separation, and shadowBounds', () => {
    const results = vm.runInContext(
      `(() => {
        const out = [];
        for (const meta of MapGen.MAPS) {
          const scene = new THREE.Scene();
          const world = new World();
          const map = MapGen.build(world, scene, null, meta.id);
          Effects.init(scene, world);

          const siteAOk = map.inSite(map.sites.A.center) === 'A';
          const highA = map.sites.A.center.clone();
          highA.y += 2.75;
          const roofRejected = map.inSite(highA) === null;

          // Instantiate real ModeRetake and run 4 rounds (covering both A & B) to verify actual CT/T spawn distances >= 10m
          const g = Object.create(Game.prototype);
          g.scene = scene; g.world = world; g.map = map; g.time = 0; g.tickCount = 0;
          g.nav = new NavGrid(world);
          g.nav.build([...map.spawns.T, ...map.spawns.CT, map.sites.A.center, map.sites.B.center]);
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
          let minActualRetakeSep = Infinity;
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

          MapGen.updateWater(0.016);
          const summary = {
            id: meta.id,
            siteAOk,
            roofRejected,
            minActualRetakeSep,
            wingmanCT: map.wingmanSpawns?.CT?.length || 0,
            wingmanT: map.wingmanSpawns?.T?.length || 0,
            hasShadowBounds: !!(meta.shadowBounds && typeof meta.shadowBounds.l === 'number'),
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
    }>;

    expect(results.map((r) => r.id)).toEqual(['dust', 'frost', 'harbor', 'mars', 'ship']);
    for (const r of results) {
      expect(r.siteAOk, `${r.id} inSite(A.center)`).toBe(true);
      expect(r.roofRejected, `${r.id} inSite(+2.75m roof)`).toBe(true);
      expect(r.minActualRetakeSep, `${r.id} ModeRetake actual CT/T min distance`).toBeGreaterThanOrEqual(10);
      expect(r.wingmanCT, `${r.id} wingman CT spawns`).toBeGreaterThanOrEqual(2);
      expect(r.wingmanT, `${r.id} wingman T spawns`).toBeGreaterThanOrEqual(2);
      expect(r.hasShadowBounds, `${r.id} shadowBounds`).toBe(true);
    }
  }, 30_000);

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
  }, 20_000);

  it('supports 12 skins (preserving 0..8 + 3 sci-fi skins), all 27 weapons, FlowTextureLib 5-zone slots, and 12-bone GLTFCharacters remapping without disturbing hitboxes', () => {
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
      hitboxPreserved: boolean;
      shadowUsesOnly: boolean;
      linearizedOk: boolean;
    };

    expect(res.skinIds).toEqual([
      'default', 'asiimov', 'fade', 'dragon', 'doppler', 'printstream', 'cyber', 'arctic', 'gold',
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
    expect(res.hitboxPreserved).toBe(true);
    expect(res.shadowUsesOnly).toBe(true);
    expect(res.linearizedOk).toBe(true);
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

    // Inside active match (even without pointer lock), side buttons must be prevented across mousedown/mouseup/auxclick
    vm.runInContext('Engine.game = { over: false }; Engine.paused = false;', h.ctx);
    const activeDown = h.dispatch('canvas', 'mousedown', { button: 3 });
    const activeUp = h.dispatch('canvas', 'mouseup', { button: 4 });
    const activeAux3 = h.dispatch('canvas', 'auxclick', { button: 3 });
    const activeAux4 = h.dispatch('canvas', 'auxclick', { button: 4 });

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

    // Embedded iframe context: fullscreen() still notifies parent BEFORE requestFullscreen and skips iframe navigator.keyboard.lock
    const frame = createCoreInputHarness({ inIframe: true });
    vm.runInContext('Settings.data.kbLock = true; Input.lock();', frame.ctx);

    const postIdx = frame.opLog.indexOf('parent.postMessage:sandstorm:kblock');
    const fsIdx = frame.opLog.indexOf('documentElement.requestFullscreen');
    expect(postIdx).toBeGreaterThan(-1);
    expect(fsIdx).toBeGreaterThan(postIdx);
    expect(frame.kbLockCalls).toHaveLength(0);
    expect(frame.parentMessages[0]?.msg).toEqual({ type: 'sandstorm:kblock', enabled: true });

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
  });
});
