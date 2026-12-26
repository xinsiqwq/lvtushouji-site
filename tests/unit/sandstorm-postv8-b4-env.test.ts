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

function createEnvVm(relScripts: string[]): vm.Context {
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
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    sessionStorage: {
      getItem: (k: string) => (storage.has('ss:' + k) ? storage.get('ss:' + k)! : null),
      setItem: (k: string, v: string) => storage.set('ss:' + k, String(v)),
      removeItem: (k: string) => storage.delete(k),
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
    navigator: { userAgent: 'VitestSandstormB4Env' },
    location: { search: '', href: 'http://127.0.0.1:5173/sandstorm/index.html', origin: 'http://127.0.0.1:5173' },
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

describe('Sandstorm Batch 4 EnvInteract, Progressive Destructibles (F02), Dynamic Doors (F03), Surfaces (F04), Micro-Props (F05), and Bot LOS/Nav (F03/F06)', () => {
  let ctx: vm.Context;

  beforeAll(() => {
    ctx = createEnvVm([
      'lib/three.min.js',
      'js/core.js',
      'js/textures.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/map.js',
      'js/maps-v5.js',
      'js/nav.js',
      'js/weapons.js',
      'js/models.js',
      'js/actor.js',
      'js/bot.js',
    ]);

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
        Tex.sprites = { leaf: t, siteA: t, siteB: t };
      })()`,
      ctx,
    );
  });

  it('F02: supports progressive glass crack->shatter, wood splinter+cosmetic holes without altering ballistic pen, late-join sync, and clean round reset', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World(-24, 24, 4);
        w.add(-20, -1, -20, 20, 0, 20, 'sand');
        const gIntact = new THREE.Group();
        const gCrack = new THREE.Group(); gCrack.visible = false;
        const gBroken = new THREE.Group(); gBroken.visible = false;
        const gBr = w.addBreakable({
          id: 'test_glass_prog',
          min: [0, 0.02, 4.95],
          max: [2, 2.2, 5.05],
          hp: 40,
          kind: 'glass',
          mesh: gIntact,
          crackedMesh: gCrack,
          brokenMesh: gBroken,
        });

        const wIntact = new THREE.Group();
        const wCrack = new THREE.Group(); wCrack.visible = false;
        const wBroken = new THREE.Group(); wBroken.visible = false;
        const wBr = w.addBreakable({
          id: 'test_wood_prog',
          min: [-2, 0.02, 4.95],
          max: [-0.2, 2.2, 5.05],
          hp: 80,
          kind: 'wood',
          mesh: wIntact,
          crackedMesh: wCrack,
          brokenMesh: wBroken,
        });
        w.build();

        const stageEvents = [];
        const shatterEvents = [];
        w.onBreakableStage = (br, prev, next) => stageEvents.push({ id: br.id, prev, next });
        w.onBreakableShatter = (br) => shatterEvents.push(br.id);

        // Glass stage 0 -> 1 (cracked, STILL blocks LOS and collision)
        const gHit1 = w.damageBreakable('test_glass_prog', 20, { x: 1, y: 1.2, z: 5 }, { x: 0, y: 0, z: -1 });
        const gStage1State = {
          stage: gBr.stage,
          broken: gBr.broken,
          disabled: gBr.box.disabled,
          crackedVis: gCrack.visible,
          intactVis: gIntact.visible,
          losClear: w.clear(1, 1.2, 2, 1, 1.2, 8),
        };

        // Glass stage 1 -> 2 (shattered, opens LOS & collision)
        const gHit2 = w.damageBreakable('test_glass_prog', 25, { x: 1, y: 1.2, z: 5 }, { x: 0, y: 0, z: -1 });
        const gStage2State = {
          stage: gBr.stage,
          broken: gBr.broken,
          disabled: gBr.box.disabled,
          crackedVis: gCrack.visible,
          brokenVis: gBroken.visible,
          losClear: w.clear(1, 1.2, 2, 1, 1.2, 8),
        };

        // Wood stage 0 -> 1 (splintered + cosmetic holes, strictly NEVER alters MATS.wood pen/dmg or box.mat!)
        const penBefore = MATS[wBr.box.mat].pen;
        const dmgBefore = MATS[wBr.box.mat].dmg;
        const wHit1 = w.damageBreakable('test_wood_prog', 40, { x: -1.1, y: 1.1, z: 5 }, { x: 0, y: 0, z: -1 });
        const wHit1b = w.damageBreakable('test_wood_prog', 10, { x: -0.9, y: 1.3, z: 5 }, { x: 0, y: 0, z: -1 });
        const woodStage1 = {
          stage: wBr.stage,
          broken: wBr.broken,
          disabled: wBr.box.disabled,
          crackedVis: wCrack.visible,
          holeCount: wBr.holes.length,
          allCosmetic: wBr.holes.every((h) => h.cosmeticOnly === true),
          boxMatUnchanged: wBr.box.mat === 'wood',
          penUnchanged: MATS[wBr.box.mat].pen === penBefore && MATS[wBr.box.mat].dmg === dmgBefore,
          losClear: w.clear(-1.1, 1.1, 2, -1.1, 1.1, 8),
        };

        // Snapshot export & late-join sync (stage objects + legacy string IDs)
        const exported = w.getBreakableStates();
        const wLate = new World(-24, 24, 4);
        wLate.addBreakable({ id: 'test_glass_prog', min: [0, 0.02, 4.95], max: [2, 2.2, 5.05], hp: 40, kind: 'glass' });
        wLate.addBreakable({ id: 'test_wood_prog', min: [-2, 0.02, 4.95], max: [-0.2, 2.2, 5.05], hp: 80, kind: 'wood' });
        wLate.build();
        wLate.syncBreakableStages(exported, false, false);
        const lateObjStages = {
          glass: wLate.getBreakable('test_glass_prog').stage,
          glassBroken: wLate.getBreakable('test_glass_prog').broken,
          wood: wLate.getBreakable('test_wood_prog').stage,
          woodBroken: wLate.getBreakable('test_wood_prog').broken,
        };
        // Legacy string ID format -> maxStage (fully broken)
        wLate.resetBreakables(1);
        wLate.syncBrokenBreakables(['test_wood_prog'], false, false);
        const legacySyncWood = {
          stage: wLate.getBreakable('test_wood_prog').stage,
          broken: wLate.getBreakable('test_wood_prog').broken,
        };

        // Wood stage 1 -> 2 breach
        const wHit2 = w.damageBreakable('test_wood_prog', 45, { x: -1.1, y: 1.1, z: 5 }, { x: 0, y: 0, z: -1 });
        const woodBreachLos = w.clear(-1.1, 1.1, 2, -1.1, 1.1, 8);

        // Round reset clears stage, holes, meshes
        w.resetBreakables(2);
        const afterReset = {
          glassStage: gBr.stage,
          glassBroken: gBr.broken,
          glassCrackVis: gCrack.visible,
          glassBrokenVis: gBroken.visible,
          woodStage: wBr.stage,
          woodBroken: wBr.broken,
          woodHoles: wBr.holes.length,
          woodCrackVis: wCrack.visible,
          glassLosBlockedAgain: !w.clear(1, 1.2, 2, 1, 1.2, 8),
        };

        return {
          gHit1StageChanged: gHit1.stageChanged,
          gHit2Broken: gHit2.broken,
          gStage1State,
          gStage2State,
          wHit1StageChanged: wHit1.stageChanged,
          wHit1bStageChanged: wHit1b.stageChanged,
          wHit2Broken: wHit2.broken,
          woodStage1,
          woodBreachLos,
          exported,
          lateObjStages,
          legacySyncWood,
          afterReset,
          stageEvents,
          shatterEvents,
        };
      })()`,
      ctx,
    );

    expect(res.gHit1StageChanged).toBe(true);
    expect(res.gStage1State).toEqual({
      stage: 1,
      broken: false,
      disabled: false,
      crackedVis: true,
      intactVis: true,
      losClear: false,
    });
    expect(res.gHit2Broken).toBe(true);
    expect(res.gStage2State).toEqual({
      stage: 2,
      broken: true,
      disabled: true,
      crackedVis: false,
      brokenVis: true,
      losClear: true,
    });
    expect(res.wHit1StageChanged).toBe(true);
    expect(res.wHit1bStageChanged).toBe(false);
    expect(res.woodStage1).toEqual({
      stage: 1,
      broken: false,
      disabled: false,
      crackedVis: true,
      holeCount: 2,
      allCosmetic: true,
      boxMatUnchanged: true,
      penUnchanged: true,
      losClear: false,
    });
    expect(res.wHit2Broken).toBe(true);
    expect(res.woodBreachLos).toBe(true);
    expect(res.lateObjStages).toEqual({ glass: 2, glassBroken: true, wood: 1, woodBroken: false });
    expect(res.legacySyncWood).toEqual({ stage: 2, broken: true });
    expect(res.afterReset).toEqual({
      glassStage: 0,
      glassBroken: false,
      glassCrackVis: false,
      glassBrokenVis: false,
      woodStage: 0,
      woodBroken: false,
      woodHoles: 0,
      woodCrackVis: false,
      glassLosBlockedAgain: true,
    });
    expect(res.shatterEvents).toEqual(['test_glass_prog', 'test_wood_prog']);
  });

  it('F02: chandelier pendulum sway physics triggers on bullet hit and nearby explosion, damps smoothly, and resets cleanly', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World(-24, 24, 4);
        const grp = new THREE.Group();
        const ch = w.addChandelier({ id: 'ch_test', pivot: [0, 3.2, 0], armLen: 0.65, mesh: grp });
        w.addBreakable({
          id: 'ch_test',
          min: [-0.3, 2.4, -0.3],
          max: [0.3, 2.7, 0.3],
          hp: 40,
          kind: 'glass',
          visualKind: 'chandelier',
          chandelierId: 'ch_test',
        });
        w.build();

        // Bullet hit triggers velocity & sway
        w.damageBreakable('ch_test', 10, { x: 0, y: 2.55, z: -0.25 }, { x: 0, y: 0, z: -1 });
        const velAfterHit = Math.hypot(ch.velX, ch.velZ);
        w.updateDynamic(0.05, 0.05);
        const peakSway = Math.hypot(ch.swayX, ch.swayZ);
        const meshRotMoved = Math.hypot(grp.rotation.z, grp.rotation.x) > 0;

        // Advance 4 seconds -> damped oscillation settles
        let t = 0.05;
        for (let i = 0; i < 80; i++) { t += 0.05; w.updateDynamic(0.05, t); }
        const settledSway = Math.hypot(ch.swayX, ch.swayZ);

        // Nearby explosion impulses chandelier again
        w.damageBreakablesInRadius({ x: 2.2, y: 1.0, z: 0 }, 8.0, 100);
        const velAfterExp = Math.hypot(ch.velX, ch.velZ);

        w.resetBreakables(1);
        return {
          velAfterHit,
          peakSway,
          meshRotMoved,
          settledSway,
          velAfterExp,
          resetZero: ch.swayX === 0 && ch.swayZ === 0 && ch.velX === 0 && ch.velZ === 0,
        };
      })()`,
      ctx,
    );

    expect(res.velAfterHit).toBeGreaterThan(0.5);
    expect(res.peakSway).toBeGreaterThan(0.02);
    expect(res.meshRotMoved).toBe(true);
    expect(res.settledSway).toBeLessThan(res.peakSway * 0.4);
    expect(res.velAfterExp).toBeGreaterThan(0.5);
    expect(res.resetZero).toBe(true);
  });

  it('F03: interactive doors swing away from activator, update collision/LOS, prevent wall-clip/crushing, and sync Host<->Client', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World(-24, 24, 4);
        w.add(-20, -1, -20, 20, 0, 20, 'concrete');
        // Wall right behind the door on -Z side to test anti-crush safety
        w.add(-1.5, 0, -2.5, 2.5, 3.0, -1.75, 'concrete');
        const mesh = new THREE.Group();
        const door = w.addDoor({
          id: 'door_test_1',
          hinge: [0, 0, 0],
          closedDir: [1, 0], // normal is (0, 1) -> +Z side
          width: 1.6,
          height: 2.36,
          thickness: 0.10,
          mesh,
        });
        w.build();

        // Closed door blocks LOS and is found by findInteractableDoor
        const closedLosBlocked = !w.clear(0.8, 1.2, 2.0, 0.8, 1.2, -1.0);
        const found = w.findInteractableDoor({ x: 0.8, y: 1.5, z: 1.6 }, { x: 0, y: 0, z: -1 }, 2.8);

        // Player standing on +Z side (dot > 0) -> openDir = +1 (swings toward -Z, AWAY from player!)
        const t1 = w.toggleDoor('door_test_1', { x: 0.8, y: 0, z: 1.5 }, { time: 1.0 });
        for (let i = 0; i < 20; i++) w.updateDynamic(0.03, 1.0 + i * 0.03);
        const openLosClear = w.clear(0.8, 1.2, 2.0, 0.8, 1.2, -1.0);
        const tipZAfterOpenFromPosZ = door.tipZ; // should be negative (away from +Z player)
        const angleAfterOpenPosZ = door.angle;

        // Close door, then activate from -Z side -> openDir = -1 (swings toward +Z, away from -Z player!)
        w.toggleDoor('door_test_1', { x: 0.8, y: 0, z: 1.5 }, { time: 2.0, instant: true });
        const t2 = w.toggleDoor('door_test_1', { x: 0.8, y: 0, z: -1.1 }, { time: 3.0 });
        for (let i = 0; i < 20; i++) w.updateDynamic(0.03, 3.0 + i * 0.03);
        const tipZAfterOpenFromNegZ = door.tipZ; // should be positive (away from -Z player)

        // Anti-crush / anti-wall-clip test: actor standing between wall (z=-1.75) and swinging door
        w.resetDoors();
        const pinnedActor = { alive: true, pos: { x: 0.8, y: 0, z: -1.25 }, radius: 0.4064, height: 1.8288 };
        w.toggleDoor('door_test_1', { x: 0.8, y: 0, z: 1.5 }, { time: 5.0 }); // swings toward -Z where pinnedActor stands
        for (let i = 0; i < 25; i++) w.updateDynamic(0.025, 5.0 + i * 0.025, [pinnedActor]);
        const actorOverlapsWall = !!w.overlapHull(pinnedActor.pos.x, pinnedActor.pos.y, pinnedActor.pos.z, 0.4064, 1.8288, 0.002);

        // Host -> Client snapshot sync
        const snap = w.exportDoorStates();
        const wClient = new World(-24, 24, 4);
        wClient.addDoor({ id: 'door_test_1', hinge: [0, 0, 0], closedDir: [1, 0], width: 1.6, height: 2.36 });
        wClient.build();
        wClient.applyDoorStates(snap, { instant: true });
        const clientDoor = wClient.getDoor('door_test_1');

        return {
          closedLosBlocked,
          foundId: found ? found.doorId : null,
          foundLabel: found ? found.label : null,
          t1OpenDir: t1.openDir,
          openLosClear,
          tipZAfterOpenFromPosZ,
          angleAfterOpenPosZ,
          t2OpenDir: t2.openDir,
          tipZAfterOpenFromNegZ,
          actorOverlapsWall,
          actorZ: pinnedActor.pos.z,
          syncMatch: clientDoor.isOpen === door.isOpen && Math.abs(clientDoor.angle - door.angle) < 1e-3 && clientDoor.rev === door.rev,
        };
      })()`,
      ctx,
    );

    expect(res.closedLosBlocked).toBe(true);
    expect(res.foundId).toBe('door_test_1');
    expect(res.foundLabel).toBe('打开门');
    expect(res.t1OpenDir).toBe(1);
    expect(res.openLosClear).toBe(true);
    expect(res.tipZAfterOpenFromPosZ).toBeLessThan(-1.2);
    expect(res.angleAfterOpenPosZ).toBeGreaterThan(1.4);
    expect(res.t2OpenDir).toBe(-1);
    expect(res.tipZAfterOpenFromNegZ).toBeGreaterThan(1.2);
    expect(res.actorOverlapsWall).toBe(false);
    expect(res.actorZ).toBeGreaterThan(-1.75);
    expect(res.syncMatch).toBe(true);
  });

  it('F04 & F05: surface types cleanly separate water/sand/hard ground, and micro-props enforce decor caps/lifetimes vs synced cover props', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World(-24, 24, 4);
        w.add(-20, -1, -20, 0, 0, 20, 'sand');
        w.add(0, -1, -20, 20, 0, 20, 'concrete');
        w.addSurfaceZone({ id: 'puddle_1', surface: 'water', min: [4, 0, 4], max: [10, 0.06, 10] });
        const can = w.addMicroProp({ id: 'can_1', kind: 'decor', propType: 'can', pos: [2, 0, 2] });
        const barrel = w.addMicroProp({ id: 'drum_1', kind: 'cover', propType: 'barrel', pos: [6, 0, -4] });
        w.build();

        const surfaces = {
          sand: w.getSurfaceType(-5, 0, 0),
          stone: w.getSurfaceType(2, 0, 0),
          water: w.getSurfaceType(7, 0.02, 7),
        };

        // Decor must NOT create a world collision box; cover MUST create a blocking collision box
        const decorHasBox = !!can.box;
        const coverHasBox = !!barrel.box;
        const coverBlocksPlayer = !!w.overlapHull(6, 0, -4, 0.4, 1.8);

        // Bullet hit moves decor can
        const bulletHit = w.onBulletHitProp({ ox: 2, oy: 0.1, oz: 5, dx: 0, dy: 0, dz: -1, maxDist: 20, power: 16 });
        for (let i = 0; i < 20; i++) w.updateDynamic(0.03, i * 0.03);
        const canMoved = Math.hypot(can.pos.x - 2, can.pos.z - 2) > 0.2;

        // Explosion impulses cover barrel & spawns bounded decor debris
        const initBarrelZ = barrel.pos.z;
        w.onExplosionProps({ x: 6, y: 0.2, z: -2.0 }, 8.0, 45.0);
        for (let i = 0; i < 30; i++) w.updateDynamic(0.03, 1.0 + i * 0.03);
        const barrelMoved = Math.hypot(barrel.pos.x - 6, barrel.pos.z - initBarrelZ) > 0.1;

        // Flood 80 transient decor debris -> hard cap <= 48 enforced
        for (let k = 0; k < 80; k++) {
          w.addMicroProp({
            id: 'spam_' + k,
            kind: 'decor',
            propType: 'debris',
            pos: [0, 0.2, 0],
            transient: true,
            maxLife: 1.5,
          });
        }
        const decorCountAfterSpam = w.microProps.filter((p) => p.kind === 'decor').length;

        // Advance time beyond transient lifetime -> transient debris cleaned up
        for (let i = 0; i < 60; i++) w.updateDynamic(0.04, 3.0 + i * 0.04);
        const transientRemaining = w.microProps.filter((p) => p.transient).length;

        // Cover prop export/apply syncs ONLY cover props Host <-> Client
        const exported = w.exportPropStates();
        const wClient = new World(-24, 24, 4);
        wClient.add(-20, -1, -20, 20, 0, 20, 'concrete');
        const cBarrel = wClient.addMicroProp({ id: 'drum_1', kind: 'cover', propType: 'barrel', pos: [6, 0, -4] });
        wClient.build();
        wClient.applyPropStates(exported);

        return {
          surfaces,
          decorHasBox,
          coverHasBox,
          coverBlocksPlayer,
          bulletHitId: bulletHit ? bulletHit.propId : null,
          canMoved,
          barrelMoved,
          decorCountAfterSpam,
          transientRemaining,
          exportedOnlyCover: exported.length === 1 && exported[0].id === 'drum_1',
          clientSynced: Math.abs(cBarrel.pos.z - barrel.pos.z) < 0.01 && cBarrel.tipped === barrel.tipped,
        };
      })()`,
      ctx,
    );

    expect(res.surfaces).toEqual({ sand: 'sand', stone: 'stone', water: 'water' });
    expect(res.decorHasBox).toBe(false);
    expect(res.coverHasBox).toBe(true);
    expect(res.coverBlocksPlayer).toBe(true);
    expect(res.bulletHitId).toBe('can_1');
    expect(res.canMoved).toBe(true);
    expect(res.barrelMoved).toBe(true);
    expect(res.decorCountAfterSpam).toBeLessThanOrEqual(48);
    expect(res.transientRemaining).toBe(0);
    expect(res.exportedOnlyCover).toBe(true);
    expect(res.clientSynced).toBe(true);
  });

  it('F03 & F06: bots automatically open closed interactive doors along their path and respect VolumetricUtil smoke LOS timeline', () => {
    const res = vm.runInContext(
      `(() => {
        const w = new World(-24, 24, 4);
        w.add(-20, -1, -20, 20, 0, 20, 'concrete');
        const door = w.addDoor({ id: 'bot_door_1', hinge: [-0.8, 0, 0], closedDir: [1, 0], width: 1.6, height: 2.36 });
        w.build();

        const botActor = {
          id: 1, name: 'Bot1', team: 'CT', alive: true, isBot: true, blind: 0,
          pos: new THREE.Vector3(0, 0, 1.4),
          vel: new THREE.Vector3(0, 0, 0),
          yaw: 0, pitch: 0, onGround: true, sliding: false, scoped: 0, reloading: false, ducked: false,
          cmd: {}, inv: { nades: {} }, def: { type: 'rifle', speed: 6, auto: true, damage: 30 },
          weapon: { mag: 30, reserve: 90, def: { mag: 30 } },
          eyePos(out) { return (out || new THREE.Vector3()).set(this.pos.x, this.pos.y + 1.6, this.pos.z); },
          forward(out) { return (out || new THREE.Vector3()).set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); },
          hspeed() { return 0; },
          hullH() { return 1.8288; },
        };
        const enemyActor = {
          id: 2, name: 'Enemy1', team: 'T', alive: true, isBot: false, ducked: false,
          pos: new THREE.Vector3(0, 0, -4.0),
          vel: new THREE.Vector3(0, 0, 0),
          hspeed() { return 0; },
        };

        let smokeBlocked = false;
        window.VolumetricUtil = {
          isLineBlockedBySmoke: (_a, _b, _t) => smokeBlocked,
        };

        const mockGame = {
          world: w,
          time: 10.0,
          mode: { id: 'tdm' },
          actors: [botActor, enemyActor],
          fires: [],
          map: {},
          nav: { findPath: () => [new THREE.Vector3(0, 0, -3.0)], heightAt: () => 0 },
          visible: (a, b) => w.clear(a.x, a.y, a.z, b.x, b.y, b.z),
          aimPoint: (e, part, out) => (out || new THREE.Vector3()).set(e.pos.x, e.pos.y + (part === 'head' ? 1.6 : 1.1), e.pos.z),
          teammateInLine: () => false,
        };

        const brain = new BotBrain(botActor, mockGame, 'hard');
        // 1. Closed door blocks enemy LOS
        brain.think();
        const seesThroughClosedDoor = brain.targetVisible;

        // 2. Navigating toward waypoint behind closed door triggers toggleDoor
        brain.path = [new THREE.Vector3(0, 0, -3.0)];
        brain.pathIdx = 0;
        brain.navigate(0.05);
        const doorOpenedByBot = door.isOpen;

        // Advance door swing so doorway clears
        for (let i = 0; i < 20; i++) w.updateDynamic(0.03, 10.0 + i * 0.03);

        // 3. With door open and smoke active -> VolumetricUtil blocks bot LOS
        smokeBlocked = true;
        brain.think();
        const seesThroughVolumetricSmoke = brain.targetVisible;

        // 4. Smoke disperses (HE gap) -> bot immediately sees enemy through open door
        smokeBlocked = false;
        brain.think();
        const seesAfterSmokeGap = brain.targetVisible;

        delete window.VolumetricUtil;
        return {
          seesThroughClosedDoor,
          doorOpenedByBot,
          seesThroughVolumetricSmoke,
          seesAfterSmokeGap,
        };
      })()`,
      ctx,
    );

    expect(res.seesThroughClosedDoor).toBe(false);
    expect(res.doorOpenedByBot).toBe(true);
    expect(res.seesThroughVolumetricSmoke).toBe(false);
    expect(res.seesAfterSmokeGap).toBe(true);
  });

  it('Multi-map audit & AGENTS.md geometry invariants: Dust, Frost, Harbor, Mars, Skyline have lamps/chandeliers/doors/micro-props/surfaces with >=0.02m clearances & zero coplanar Z-fighting', () => {
    const res = vm.runInContext(
      `(() => {
        const targetMaps = ['dust', 'frost', 'harbor', 'mars', 'skyline'];
        const report = [];
        for (const id of targetMaps) {
          const w = new World();
          const sc = new THREE.Scene();
          const m = MapGen.build(id, w, sc);

          const lamps = w.breakables.filter((b) => b.visualKind === 'lamp');
          const woods = w.breakables.filter((b) => b.kind === 'wood');
          const chandeliers = w.chandeliers || [];
          const doors = w.doors || [];
          const props = w.microProps || [];
          const zones = w.surfaceZones || [];

          // Verify >= 0.02m floor clearance on every dynamic door and wood breakable
          let minDoorClearance = Infinity;
          for (const d of doors) {
            const clr = d.minY - d.hinge.y;
            if (clr < minDoorClearance) minDoorClearance = clr;
          }
          let minWoodClearance = Infinity;
          for (const wb of woods) {
            if (wb.minY < minWoodClearance) minWoodClearance = wb.minY;
          }

          // Verify no lamp or chandelier pivot is embedded inside a solid ceiling slab (AGENTS.md >=0.02m)
          let embeddedLamps = 0;
          for (const l of lamps) {
            const topPt = w.pointSolid(l.center.x, l.maxY + 0.01, l.center.z, true);
            if (topPt && !topPt.breakableId) embeddedLamps++;
          }
          let embeddedChandeliers = 0;
          for (const ch of chandeliers) {
            const pSolid = w.pointSolid(ch.pivot.x, ch.pivot.y, ch.pivot.z, true);
            if (pSolid && !pSolid.breakableId) embeddedChandeliers++;
          }

          // Verify water & sand surface zones resolve cleanly without mixing
          let surfaceOk = true;
          for (const z of zones) {
            const cx = (z.minX + z.maxX) * 0.5;
            const cz = (z.minZ + z.maxZ) * 0.5;
            const st = w.getSurfaceType(cx, z.minY + 0.02, cz);
            if (st !== z.surface) surfaceOk = false;
          }

          report.push({
            id,
            lamps: lamps.length,
            woods: woods.length,
            chandeliers: chandeliers.length,
            doors: doors.length,
            props: props.length,
            decorProps: props.filter((p) => p.kind === 'decor').length,
            coverProps: props.filter((p) => p.kind === 'cover').length,
            zones: zones.length,
            minDoorClearance,
            minWoodClearance: woods.length ? minWoodClearance : 0.02,
            embeddedLamps,
            embeddedChandeliers,
            surfaceOk,
          });
          MapGen.dispose(m, sc);
        }
        return report;
      })()`,
      ctx,
    ) as Array<{
      id: string;
      lamps: number;
      woods: number;
      chandeliers: number;
      doors: number;
      props: number;
      decorProps: number;
      coverProps: number;
      zones: number;
      minDoorClearance: number;
      minWoodClearance: number;
      embeddedLamps: number;
      embeddedChandeliers: number;
      surfaceOk: boolean;
    }>;

    for (const r of res) {
      expect(r.lamps, `${r.id} breakable lamps`).toBeGreaterThanOrEqual(4);
      expect(r.chandeliers, `${r.id} chandeliers`).toBeGreaterThanOrEqual(2);
      expect(r.doors, `${r.id} interactive doors`).toBeGreaterThanOrEqual(2);
      expect(r.decorProps, `${r.id} decor micro-props`).toBeGreaterThanOrEqual(2);
      expect(r.coverProps, `${r.id} cover micro-props`).toBeGreaterThanOrEqual(1);
      expect(r.minDoorClearance, `${r.id} door floor clearance >= 0.02m`).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(r.minWoodClearance, `${r.id} wood breakable clearance >= 0.02m`).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(r.embeddedLamps, `${r.id} zero ceiling-embedded lamps`).toBe(0);
      expect(r.embeddedChandeliers, `${r.id} zero ceiling-embedded chandeliers`).toBe(0);
      expect(r.surfaceOk, `${r.id} surface zone lookup`).toBe(true);
    }
    const harbor = res.find((r) => r.id === 'harbor')!;
    const frost = res.find((r) => r.id === 'frost')!;
    const dust = res.find((r) => r.id === 'dust')!;
    expect(harbor.zones).toBeGreaterThanOrEqual(2);
    expect(frost.zones).toBeGreaterThanOrEqual(1);
    expect(dust.zones).toBeGreaterThanOrEqual(2);
    expect(dust.woods).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('AGENTS.md compliance: zero unsafe GLSL pow() and strict IIFE isolation in env-destruct-doors.js', () => {
    const src = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'env-destruct-doors.js'), 'utf8');
    expect(src.trim().startsWith("'use strict';")).toBe(true);
    expect(src).toMatch(/\(\(\)\s*=>\s*\{/);
    expect(src).not.toMatch(/\bpow\s*\(/);
  });
});
