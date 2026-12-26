// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeThree() {
  class Vector3 {
    x: number; y: number; z: number;
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v: any) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    addScaledVector(v: any, s: number) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
    subVectors(a: any, b: any) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }
    cross(v: any) {
      const x = this.y * v.z - this.z * v.y;
      const y = this.z * v.x - this.x * v.z;
      const z = this.x * v.y - this.y * v.x;
      this.x = x; this.y = y; this.z = z;
      return this;
    }
    crossVectors(a: any, b: any) {
      this.x = a.y * b.z - a.z * b.y;
      this.y = a.z * b.x - a.x * b.z;
      this.z = a.x * b.y - a.y * b.x;
      return this;
    }
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
    length() { return Math.sqrt(this.lengthSq()); }
    normalize() { const l = this.length() || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
    multiplyScalar(s: number) { this.x *= s; this.y *= s; this.z *= s; return this; }
    dot(v: any) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    distanceTo(v: any) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
    distanceToSquared(v: any) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
  }
  class Quaternion {
    x = 0; y = 0; z = 0; w = 1;
    setFromUnitVectors() { return this; }
    setFromAxisAngle() { return this; }
    setFromEuler() { return this; }
    multiply() { return this; }
  }
  class Euler {
    x = 0; y = 0; z = 0;
    set(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; return this; }
    setFromQuaternion() { return this; }
  }
  class Color {
    r = 1; g = 1; b = 1;
    constructor(r?: any, g?: number, b?: number) {
      if (typeof g === 'number' && typeof b === 'number') { this.r = Number(r); this.g = g; this.b = b; }
    }
    set() { return this; }
    setHex() { return this; }
    setRGB(r: number, g: number, b: number) { this.r = r; this.g = g; this.b = b; return this; }
    copy(c: any) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  }
  class Matrix4 {
    set() { return this; }
    compose() { return this; }
    makeTranslation() { return this; }
  }
  class BufferAttribute {
    array: any; itemSize: number; needsUpdate = false;
    constructor(arr: any, sz: number) { this.array = arr; this.itemSize = sz; }
    setUsage() { return this; }
  }
  class BufferGeometry {
    attributes: Record<string, any> = { position: {}, uv: {} };
    index: any = null;
    drawRange = { start: 0, count: 0 };
    instanceCount = 0;
    setAttribute(k: string, v: any) { this.attributes[k] = v; }
    setDrawRange(start: number, count: number) { this.drawRange = { start, count }; }
    rotateX() { return this; }
    rotateZ() { return this; }
  }
  class Material {
    opts: any;
    uniforms: any;
    color: Color;
    opacity = 1;
    polygonOffset = false;
    polygonOffsetFactor = 0;
    polygonOffsetUnits = 0;
    constructor(opts: any = {}) {
      this.opts = opts;
      this.uniforms = opts.uniforms || {};
      this.color = opts.color instanceof Color ? opts.color : new Color();
      if (opts.opacity != null) this.opacity = opts.opacity;
      if (opts.polygonOffset != null) this.polygonOffset = opts.polygonOffset;
      if (opts.polygonOffsetFactor != null) this.polygonOffsetFactor = opts.polygonOffsetFactor;
      if (opts.polygonOffsetUnits != null) this.polygonOffsetUnits = opts.polygonOffsetUnits;
    }
  }
  class Object3D {
    position = new Vector3();
    rotation = new Euler();
    quaternion = new Quaternion();
    scale = new Vector3(1, 1, 1);
    matrix = new Matrix4();
    visible = true;
    frustumCulled = true;
    renderOrder = 0;
    children: any[] = [];
    geometry: any;
    material: any;
    count = 0;
    instanceMatrix = { needsUpdate: false };
    instanceColor = { needsUpdate: false };
    constructor(geo?: any, mat?: any) { this.geometry = geo; this.material = mat; }
    add(ch: any) { this.children.push(ch); }
    remove(ch: any) { const i = this.children.indexOf(ch); if (i >= 0) this.children.splice(i, 1); }
    setMatrixAt() {}
    setColorAt() {}
  }
  return {
    Vector3,
    Quaternion,
    Euler,
    Color,
    Matrix4,
    BufferAttribute,
    InstancedBufferAttribute: BufferAttribute,
    BufferGeometry,
    InstancedBufferGeometry: BufferGeometry,
    PlaneGeometry: BufferGeometry,
    BoxGeometry: BufferGeometry,
    CylinderGeometry: BufferGeometry,
    RingGeometry: BufferGeometry,
    ShaderMaterial: Material,
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    LineBasicMaterial: Material,
    SpriteMaterial: Material,
    Mesh: Object3D,
    InstancedMesh: Object3D,
    Line: Object3D,
    Sprite: Object3D,
    Group: Object3D,
    PointLight: class extends Object3D {
      color = new Color();
      intensity = 0;
      distance = 10;
    },
    DynamicDrawUsage: 35048,
    AdditiveBlending: 2,
    NormalBlending: 1,
    CustomBlending: 5,
    OneFactor: 201,
    DoubleSide: 2,
  };
}

function createTrainingSandbox(sharedStorage?: Map<string, string>) {
  const storage = sharedStorage || new Map<string, string>();
  const THREE = makeFakeThree();
  const win: any = {};
  const sandbox: any = {
    window: win,
    THREE,
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Infinity,
    NaN,
    isFinite,
    parseInt,
    console,
    lerp: (a: number, b: number, t: number) => a + (b - a) * t,
    clamp: (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v),
    rand: (a = 0, b = 1) => a + Math.random() * (b - a),
    smoothstep: (a: number, b: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    },
    easeOut: (t: number) => 1 - (1 - t) * (1 - t),
    _v1: new THREE.Vector3(),
    _v2: new THREE.Vector3(),
    _v3: new THREE.Vector3(),
    PHYS: { hullHalf: 0.4064, standH: 1.8288, crouchH: 1.3716 },
    Settings: { data: { quality: 'high', v8FeelFx: true, motionFx: true, fxWeather: false } },
    MATS: { stone: { fx: 'stone' } },
    Tex: { sprites: { atlas: {}, hole: {}, blood: {}, scorch: {}, slashMark: {}, tracer: {}, flash: {} } },
    WEAPONS: {
      ak47: { id: 'ak47', slot: 1, type: 'rifle' },
      m4a4: { id: 'm4a4', slot: 1, type: 'rifle' },
      m4a1s: { id: 'm4a1s', slot: 1, type: 'rifle' },
      awp: { id: 'awp', slot: 1, type: 'sniper' },
      deagle: { id: 'deagle', slot: 2, type: 'pistol' },
      usp: { id: 'usp', slot: 2, type: 'pistol' },
      glock: { id: 'glock', slot: 2, type: 'pistol' },
      smoke: { id: 'smoke', slot: 4, type: 'grenade' },
      flash: { id: 'flash', slot: 4, type: 'grenade' },
      he: { id: 'he', slot: 4, type: 'grenade' },
      molotov: { id: 'molotov', slot: 4, type: 'grenade' },
    },
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => { storage.set(k, String(v)); },
      removeItem: (k: string) => { storage.delete(k); },
      clear: () => { storage.clear(); },
    },
  };
  win.localStorage = sandbox.localStorage;
  const ctx = vm.createContext(sandbox);
  for (const rel of ['js/effects.js', 'js/training-retake.js', 'js/training-nades.js']) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  const scene = new THREE.Group();
  const Effects = vm.runInContext('Effects', ctx);
  Effects.init(scene, null);
  return {
    ctx,
    storage,
    scene,
    THREE,
    Effects,
    RetakeEditor: sandbox.window.RetakeEditor,
    NadeTrainer: sandbox.window.NadeTrainer,
  };
}

describe('Batch 3 Training Suite — T01 Retake Editor (training-retake.js)', () => {
  it('validates & persists configurable fields and deterministically builds 1v2 / 1v3 scenarios from seed', () => {
    const { RetakeEditor } = createTrainingSandbox();
    RetakeEditor.resetForTests();

    const cfg = RetakeEditor.setConfig({
      mapId: 'dust',
      site: 'B',
      playerSide: 'CT',
      scenario: '1v3',
      timeLeftSec: 55, // clamped to 40
      hasDefuseKit: false,
      loadout: 'custom',
      weaponId: 'deagle',
      spawnPreset: 'flank',
      seed: 987654321,
    });
    expect(cfg.site).toBe('B');
    expect(cfg.playerSide).toBe('CT');
    expect(cfg.scenario).toBe('1v3');
    expect(cfg.timeLeftSec).toBe(40);
    expect(cfg.hasDefuseKit).toBe(false);
    expect(cfg.loadout).toBe('custom');
    expect(cfg.weaponId).toBe('deagle');
    expect(cfg.spawnPreset).toBe('flank');
    expect(cfg.seed).toBe(987654321);

    // Clamping lower bound as well
    const low = RetakeEditor.setConfig({ timeLeftSec: 3 });
    expect(low.timeLeftSec).toBe(10);

    const inst1 = RetakeEditor.buildScenarioInstance(RetakeEditor.getConfig());
    const inst2 = RetakeEditor.buildScenarioInstance(RetakeEditor.getConfig());
    expect(inst1.fingerprint).toBe(inst2.fingerprint);
    expect(inst1).toEqual(inst2);
    expect(inst1.bots).toHaveLength(3);
    expect(inst1.enemySide).toBe('T');
    expect(inst1.bomb.site).toBe('B');
    expect(inst1.bomb.timerSec).toBe(10);
    expect(inst1.player.loadout.primary).toBeNull();
    expect(inst1.player.loadout.secondary).toBe('deagle');
    expect(inst1.player.loadout.defuser).toBe(false);

    // Switch to 1v2 T-side hold with AWP
    const instT = RetakeEditor.buildScenarioInstance({
      mapId: 'dust',
      site: 'A',
      playerSide: 'T',
      scenario: '1v2',
      timeLeftSec: 28,
      hasDefuseKit: true,
      loadout: 'awp',
      spawnPreset: 'entry_1',
      seed: 424242,
    });
    expect(instT.player.team).toBe('T');
    expect(instT.enemySide).toBe('CT');
    expect(instT.bots).toHaveLength(2);
    expect(instT.player.loadout.primary).toBe('awp');
    expect(instT.player.loadout.defuser).toBe(false);
    expect(instT.bots[0].loadout.defuser).toBe(true);
  });

  it('retrySame replays exact seed/spawns/loadouts/timer while rerandomize generates a new seed & variant', () => {
    const { RetakeEditor } = createTrainingSandbox();
    RetakeEditor.resetForTests();

    RetakeEditor.setActive(true, {
      mapId: 'dust',
      site: 'A',
      playerSide: 'CT',
      scenario: '1v2',
      timeLeftSec: 26,
      hasDefuseKit: true,
      loadout: 'rifle',
      spawnPreset: 'auto',
      seed: 135792468,
    });

    let restarts = 0;
    const fakeGame = {
      map: null,
      world: null,
      mode: { id: 'retake', startRound: () => { restarts++; } },
    };

    const initial = RetakeEditor.buildScenarioInstance(RetakeEditor.getConfig(), fakeGame);
    const retried = RetakeEditor.retrySame(fakeGame);
    expect(restarts).toBe(1);
    expect(retried.seed).toBe(initial.seed);
    expect(retried.fingerprint).toBe(initial.fingerprint);
    expect(retried.bomb).toEqual(initial.bomb);
    expect(retried.player).toEqual(initial.player);
    expect(retried.bots).toEqual(initial.bots);
    expect(retried.attemptCount).toBeGreaterThan(initial.attemptCount);

    const rerolled = RetakeEditor.rerandomize(fakeGame);
    expect(restarts).toBe(2);
    expect(rerolled.seed).not.toBe(initial.seed);
    expect(rerolled.fingerprint).not.toBe(initial.fingerprint);
    expect(rerolled.attemptCount).toBe(1);
  });

  it('evaluateRoundOutcome computes exact unrounded early/overtime margins in seconds', () => {
    const { RetakeEditor } = createTrainingSandbox();
    RetakeEditor.resetForTests();

    const early = RetakeEditor.evaluateRoundOutcome({
      won: true,
      reason: 'defuse',
      bombTimeLeftSec: 2.453,
      defuseRequiredSec: 5.0,
    });
    expect(early.marginSec).toBeCloseTo(2.453, 6);
    expect(early.earlySec).toBeCloseTo(2.453, 6);
    expect(early.overtimeSec).toBe(0);
    expect(early.status).toBe('early_defuse');
    expect(early.label).toBe('提前 2.45s 拆除');

    const overtime = RetakeEditor.evaluateRoundOutcome({
      won: false,
      reason: 'explode',
      bombTimeLeftSec: 3.82,
      defuseRequiredSec: 5.0,
    });
    expect(overtime.marginSec).toBeCloseTo(-1.18, 6);
    expect(overtime.overtimeSec).toBeCloseTo(1.18, 6);
    expect(overtime.earlySec).toBe(0);
    expect(overtime.status).toBe('overtime_explode');
    expect(overtime.label).toBe('超时 1.18s 未拆完');

    // Negative signed bombTimeLeftSec also preserves exact overtime margin
    const signedOvertime = RetakeEditor.evaluateRoundOutcome({
      won: false,
      reason: 'explode',
      bombTimeLeftSec: -1.184,
      defuseRequiredSec: 10.0,
    });
    expect(signedOvertime.overtimeSec).toBeCloseTo(1.184, 6);
    expect(signedOvertime.marginSec).toBeCloseTo(-1.184, 6);
    expect(signedOvertime.label).toBe('超时 1.18s 未拆完');

    expect(RetakeEditor.getLastOutcome().label).toBe('超时 1.18s 未拆完');
  });

  it('strictly excludes active Retake Editor training from formal stats while allowing normal formal modes', () => {
    const { RetakeEditor } = createTrainingSandbox();
    RetakeEditor.resetForTests();

    // Inactive RetakeEditor: normal modes are NOT training
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'comp' } })).toBe(false);
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'wingman' } })).toBe(false);
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'tdm' } })).toBe(false);
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'retake' } })).toBe(false);
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'range' } })).toBe(true);

    // Active RetakeEditor: retake training is strictly excluded from formal stats/rank/achievements
    RetakeEditor.setActive(true, { site: 'A', scenario: '1v2' });
    expect(RetakeEditor.isTrainingMode()).toBe(true);
    expect(RetakeEditor.isTrainingMode('retake')).toBe(true);
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'retake' } })).toBe(true);
    expect(RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } })).toBe(true);
    // Formal comp match still returns false even if config wasn't cleared yet
    expect(RetakeEditor.isTrainingMode({ mode: { id: 'comp' } })).toBe(false);
  });
});

describe('Batch 3 Training Suite — T04 Multi-Bookmark Nade Trainer (training-nades.js)', () => {
  it('supports persistent CRUD across maps, one-click teleport/stance/weapon apply, and mapVersion recalibration warning', () => {
    const sharedStorage = new Map<string, string>();
    const env1 = createTrainingSandbox(sharedStorage);
    const { NadeTrainer } = env1;
    NadeTrainer.resetForTests();

    const mapDustV1 = {
      id: 'dust',
      sites: { A: { center: { x: 15, y: 0, z: -14 }, min: [6, -22], max: [19, -9] } },
      spawns: { CT: [{ x: 0, y: 0, z: -35 }], T: [{ x: 0, y: 0, z: 35 }] },
      boxes: new Array(120).fill(0),
    };
    const verV1 = NadeTrainer.getMapVersion(mapDustV1);
    expect(verV1).toMatch(/^v1:dust:[0-9a-f]{8}$/);

    const bk1 = NadeTrainer.saveBookmark({
      name: 'A Long Xbox Smoke',
      mapId: 'dust',
      mapVersion: verV1,
      pos: { x: 11.2, y: 0, z: 25.4 },
      yaw: 0.42,
      pitch: 0.31,
      stance: 'crouch',
      throwType: 'jumpthrow',
      nadeType: 'smoke',
    });
    const bk2 = NadeTrainer.saveBookmark({
      name: 'Frost B Molly',
      mapId: 'frost',
      pos: { x: -4.5, y: 1.2, z: 12.0 },
      yaw: -1.1,
      pitch: 0.18,
      stance: 'stand',
      throwType: 'left',
      nadeType: 'molotov',
    });
    expect(bk2.nadeType).toBe('molly');

    expect(NadeTrainer.listBookmarks()).toHaveLength(2);
    expect(NadeTrainer.listBookmarks('dust')).toHaveLength(1);
    expect(NadeTrainer.listBookmarks('frost')).toHaveLength(1);

    // Rename & verify persistence across fresh VM reload sharing localStorage
    const renamed = NadeTrainer.renameBookmark(bk1.id, 'Dust A-Short One-Way');
    expect(renamed.name).toBe('Dust A-Short One-Way');
    expect(NadeTrainer.renameBookmark(bk1.id, '   ')).toBeNull();

    const env2 = createTrainingSandbox(sharedStorage);
    const reloaded = env2.NadeTrainer.listBookmarks('dust', verV1);
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].name).toBe('Dust A-Short One-Way');
    expect(reloaded[0].compatibility.compatible).toBe(true);
    expect(reloaded[0].compatibility.needsRecalibration).toBe(false);

    // Map geometry changes -> mapVersion fingerprint changes -> triggers recalibration warning!
    const mapDustV2 = {
      ...mapDustV1,
      sites: { A: { center: { x: 16.5, y: 0, z: -13.2 }, min: [6, -22], max: [20, -8] } },
      boxes: new Array(134).fill(0),
    };
    const verV2 = env2.NadeTrainer.getMapVersion(mapDustV2);
    expect(verV2).not.toBe(verV1);
    const compat = env2.NadeTrainer.checkBookmarkCompatibility(reloaded[0], verV2);
    expect(compat.compatible).toBe(false);
    expect(compat.needsRecalibration).toBe(true);
    expect(compat.warning).toContain('重新校准');

    // Apply bookmark to player in Range mode: teleports + exact yaw/pitch/stance + equips nade
    const switched: string[] = [];
    const player: any = {
      pos: new env2.THREE.Vector3(0, 0, 0),
      vel: new env2.THREE.Vector3(3, 1, -2),
      yaw: 0,
      pitch: 0,
      ducked: false,
      duckAmt: 0,
      onGround: true,
      inv: { nades: { smoke: 0, flash: 0, he: 0, molotov: 0 } },
      switchTo: (slot: string) => { switched.push(slot); return true; },
    };
    const rangeGame = { mode: { id: 'range' }, map: mapDustV2, client: false };
    const applied = env2.NadeTrainer.applyBookmark(bk1.id, player, rangeGame);
    expect(applied.ok).toBe(true);
    expect(applied.needsRecalibration).toBe(true);
    expect(applied.warning).toContain('重新校准');
    expect(player.pos.x).toBeCloseTo(11.2, 3);
    expect(player.pos.z).toBeCloseTo(25.4, 3);
    expect(player.vel.x).toBe(0);
    expect(player.yaw).toBeCloseTo(0.42, 5);
    expect(player.pitch).toBeCloseTo(0.31, 5);
    expect(player.ducked).toBe(true);
    expect(player.duckAmt).toBe(1);
    expect(player.inv.nades.smoke).toBeGreaterThanOrEqual(1);
    expect(switched).toContain('nade:smoke');

    // Apply molly bookmark equips 'molotov' weapon id
    const appliedMolly = env2.NadeTrainer.applyBookmark(bk2.id, player, rangeGame);
    expect(appliedMolly.ok).toBe(true);
    expect(appliedMolly.weaponId).toBe('molotov');
    expect(player.inv.nades.molotov).toBeGreaterThanOrEqual(1);
    expect(switched).toContain('nade:molotov');

    // Delete bookmark
    expect(env2.NadeTrainer.deleteBookmark(bk1.id)).toBe(true);
    expect(env2.NadeTrainer.listBookmarks('dust')).toHaveLength(0);
    expect(env2.NadeTrainer.deleteBookmark('missing_id')).toBe(false);
  });

  it('matches mapVersion between captureFromPlayer(liveMap) and listBookmarks(mapId) without false recalibration, and mirrors top-level needsRecalibration', () => {
    const { NadeTrainer, THREE } = createTrainingSandbox();
    NadeTrainer.resetForTests();

    const liveMap = {
      id: 'dust',
      sites: { A: { center: { x: 15.2, y: 0, z: -14.5 }, min: [6, -22], max: [19, -9] } },
      spawns: { CT: [{ x: 0, y: 0, z: -35.5 }], T: [{ x: 0, y: 0, z: 35.5 }] },
      boxes: new Array(96).fill(0),
    };
    const fakeGame = {
      mode: { id: 'range' },
      map: liveMap,
      player: {
        pos: new THREE.Vector3(6.5, 0, 14.2),
        yaw: 0.25,
        pitch: 0.3,
        ducked: false,
        onGround: true,
        nadeHold: 1,
        weapon: { id: 'smoke' },
      },
    };

    const captured = NadeTrainer.captureFromPlayer(fakeGame, { name: 'Live Capture Smoke' });
    expect(captured).toBeTruthy();

    // Listing by string mapId after live map capture must NOT trigger false needsRecalibration
    const byId = NadeTrainer.listBookmarks('dust');
    expect(byId).toHaveLength(1);
    expect(byId[0].needsRecalibration).toBe(false);
    expect(byId[0].compatibility.needsRecalibration).toBe(false);

    // Listing by live map object directly also agrees
    const byObj = NadeTrainer.listBookmarks(liveMap);
    expect(byObj).toHaveLength(1);
    expect(byObj[0].needsRecalibration).toBe(false);

    // When map geometry changes OR setMapVersionOverride is set, both top-level and compatibility flag true
    const modifiedMap = { ...liveMap, boxes: new Array(110).fill(0) };
    const afterGeomChange = NadeTrainer.listBookmarks(modifiedMap);
    expect(afterGeomChange[0].needsRecalibration).toBe(true);
    expect(afterGeomChange[0].compatibility.needsRecalibration).toBe(true);

    // Override takes precedence over cached loaded map version
    NadeTrainer.setMapVersionOverride('dust', 'v2:dust:override1');
    const afterOverride = NadeTrainer.listBookmarks('dust');
    expect(afterOverride[0].needsRecalibration).toBe(true);
    expect(afterOverride[0].compatibility.currentVersion).toBe('v2:dust:override1');
  });

  it('preserves N key instant re-throw (rethrowLast) in practice and blocks it in competitive modes', () => {
    const { NadeTrainer } = createTrainingSandbox();
    NadeTrainer.resetForTests();

    const spawned: any[] = [];
    const rangeGame = {
      mode: { id: 'range', lastNade: null },
      map: { id: 'dust' },
      player: { id: 1, yaw: 0.5, pitch: 0.2 },
      client: false,
      spawnGrenade: (wid: string, pos: any, vel: any, owner: any) => {
        spawned.push({ wid, pos: { x: pos.x, y: pos.y, z: pos.z }, vel: { x: vel.x, y: vel.y, z: vel.z }, owner });
      },
    };

    const tid = NadeTrainer.onThrow({
      id: 'molotov',
      pos: { x: 2, y: 1.6, z: 8 },
      vel: { x: 3.5, y: 7.2, z: -11.4 },
      game: rangeGame,
      player: rangeGame.player,
    });
    expect(tid).toBeTruthy();
    const genAfterFirst = NadeTrainer.getFollowCamState().generation;

    const r = NadeTrainer.rethrowLast(rangeGame);
    expect(r.ok).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].wid).toBe('molotov');
    expect(spawned[0].pos).toEqual({ x: 2, y: 1.6, z: 8 });
    expect(spawned[0].vel).toEqual({ x: 3.5, y: 7.2, z: -11.4 });
    // Re-throw cleanly replaces prior follow-cam generation
    expect(NadeTrainer.getFollowCamState().generation).toBeGreaterThan(genAfterFirst);

    // Competitive mode strictly rejects re-throw
    const compGame = { ...rangeGame, mode: { id: 'comp' } };
    expect(NadeTrainer.rethrowLast(compGame)).toEqual({ ok: false, reason: 'practice_only' });
  });
});

describe('Batch 3 Training Suite — T05 Follow-Cam PiP, Bounce Markers, Replay & Spread Comparison', () => {
  it('strictly gates practice tracking & PiP to solo practice/range and locks out all competitive/multiplayer modes', () => {
    const { NadeTrainer, Effects } = createTrainingSandbox();
    NadeTrainer.resetForTests();

    // Allowed modes
    expect(NadeTrainer.isPracticeAllowed('range')).toBe(true);
    expect(NadeTrainer.isPracticeAllowed('practice')).toBe(true);
    expect(NadeTrainer.isPracticeAllowed('training')).toBe(true);
    expect(NadeTrainer.isPracticeAllowed({ mode: { id: 'range' }, client: false })).toBe(true);

    // Strictly forbidden modes (ZERO extra vision in matches!)
    for (const forbidden of ['comp', 'wingman', 'tdm', 'ffa', 'elim', 'armsrace', 'retake', 'zombie', 'parkour', 'iwanna']) {
      expect(NadeTrainer.isPracticeAllowed(forbidden)).toBe(false);
    }
    expect(NadeTrainer.isPracticeAllowed({ mode: { id: 'range' }, client: true })).toBe(false);
    expect(NadeTrainer.isPracticeAllowed({ mode: { id: 'range' }, net: { connected: true } })).toBe(false);
    expect(NadeTrainer.isPracticeAllowed({ mode: { id: 'range' }, opts: { multiplayer: true } })).toBe(false);

    // Attempting to start throw in comp produces no tracking and keeps PiP off
    expect(NadeTrainer.beginThrow({ modeId: 'comp', nadeType: 'smoke', startPos: { x: 0, y: 1, z: 0 } })).toBeNull();
    expect(NadeTrainer.getFollowCamState().active).toBe(false);
    expect(NadeTrainer.getFollowCamState().allowed).toBe(false);
    expect(Effects.isNadePracticeTracking()).toBe(false);

    // Active range throw immediately shuts down and clears Effects if mode switches to comp
    const tid = NadeTrainer.beginThrow({ modeId: 'range', nadeType: 'smoke', startPos: { x: 0, y: 1.6, z: 0 }, startVel: { x: 0, y: 6, z: -12 } });
    expect(tid).toBeTruthy();
    expect(NadeTrainer.getFollowCamState().active).toBe(true);
    expect(Effects.isNadePracticeTracking()).toBe(true);

    const switchedState = NadeTrainer.update(0.016, { mode: { id: 'comp' } });
    expect(switchedState.active).toBe(false);
    expect(switchedState.allowed).toBe(false);
    expect(Effects.isNadePracticeTracking()).toBe(false);
    expect(Effects.getNadePracticeTrack().active).toBe(false);
    expect(Effects.getNadePracticeTrack().bounces).toHaveLength(0);
  });

  it('records trajectory, bounce points, live follow-cam, replays last landing, and cleanly replaces consecutive throws', () => {
    const { NadeTrainer, Effects } = createTrainingSandbox();
    NadeTrainer.resetForTests();

    const t1 = NadeTrainer.beginThrow({
      modeId: 'range',
      nadeType: 'smoke',
      mapId: 'dust',
      startPos: { x: 0, y: 1.6, z: 10 },
      startVel: { x: 0, y: 6, z: -10 },
    });
    expect(t1).toBeTruthy();
    NadeTrainer.recordStep(t1, { x: 0, y: 3.1, z: 5 }, { x: 0, y: 2, z: -10 }, 0.5);
    const b1 = NadeTrainer.recordBounce(t1, { x: 0, y: 0.1, z: -1 }, { x: 0, y: 1, z: 0 }, 1.1);
    expect(b1.index).toBe(1);
    NadeTrainer.recordStep(t1, { x: 0, y: 0.8, z: -3 }, { x: 0, y: -1, z: -4 }, 1.4);
    const b2 = NadeTrainer.recordBounce(t1, { x: 0, y: 0.1, z: -4.5 }, { x: 0, y: 1, z: 0 }, 1.7);
    expect(b2.index).toBe(2);

    const liveCam = NadeTrainer.getFollowCamState();
    expect(liveCam.active).toBe(true);
    expect(liveCam.mode).toBe('live');
    expect(liveCam.bouncesCount).toBe(2);
    expect(liveCam.camPos).toBeTruthy();
    expect(liveCam.lookAt).toBeTruthy();

    // Effects mirrored the exact trajectory & bounce points
    const fxTrack1 = Effects.getNadePracticeTrack();
    expect(fxTrack1.active).toBe(true);
    expect(fxTrack1.bounces).toHaveLength(2);
    expect(fxTrack1.points.length).toBeGreaterThanOrEqual(3);

    // Final landing transitions PiP into post-landing hold
    NadeTrainer.recordLanding(t1, { x: 0, y: 0.05, z: -5.2 }, 2.0, 'detonate');
    const holdCam = NadeTrainer.getFollowCamState();
    expect(holdCam.active).toBe(true);
    expect(holdCam.mode).toBe('hold');
    expect(holdCam.landed).toBe(true);
    expect(holdCam.landPos).toEqual({ x: 0, y: 0.05, z: -5.2 });
    expect(Effects.getNadePracticeTrack().landPos).toEqual({ x: 0, y: 0.05, z: -5.2 });

    // Replay last landing in PiP
    const rep = NadeTrainer.replayLastLanding('range');
    expect(rep.ok).toBe(true);
    expect(rep.bouncesCount).toBe(2);
    const repStart = NadeTrainer.getFollowCamState();
    expect(repStart.active).toBe(true);
    expect(repStart.mode).toBe('replay');
    expect(repStart.bouncesCount).toBe(0);

    // Step replay past first bounce (t=1.2s)
    const repMid = NadeTrainer.stepReplay(1.2);
    expect(repMid.mode).toBe('replay');
    expect(repMid.bouncesCount).toBe(1);
    expect(repMid.landed).toBe(false);

    // Step replay to landing (t=2.1s)
    const repLand = NadeTrainer.stepReplay(0.9);
    expect(repLand.landed).toBe(true);
    expect(repLand.bouncesCount).toBe(2);

    // Consecutive throw cleanly replaces active replay & resets Effects markers (ZERO orphaned windows!)
    const prevGen = repLand.generation;
    const t2 = NadeTrainer.beginThrow({
      modeId: 'range',
      nadeType: 'flash',
      mapId: 'dust',
      startPos: { x: 5, y: 1.6, z: 12 },
      startVel: { x: -2, y: 5, z: -9 },
    });
    expect(t2).not.toBe(t1);
    const cam2 = NadeTrainer.getFollowCamState();
    expect(cam2.active).toBe(true);
    expect(cam2.mode).toBe('live');
    expect(cam2.throwId).toBe(t2);
    expect(cam2.generation).toBeGreaterThan(prevGen);
    expect(cam2.bouncesCount).toBe(0);
    expect(Effects.getNadePracticeTrack().throwId).toBe(t2);
    expect(Effects.getNadePracticeTrack().bounces).toHaveLength(0);
    expect(Effects.getNadePracticeTrack().landPos).toBeNull();

    // Stale events from superseded throw t1 are strictly ignored
    expect(NadeTrainer.recordStep(t1, { x: 99, y: 99, z: 99 }, { x: 0, y: 0, z: 0 }, 2.5)).toBe(false);
    expect(NadeTrainer.recordBounce(t1, { x: 99, y: 99, z: 99 }, { x: 0, y: 1, z: 0 }, 2.6)).toBeNull();
    expect(NadeTrainer.getFollowCamState().bouncesCount).toBe(0);
  });

  it('computes accurate horizontal and 3D historical landing spread deviations per bookmark', () => {
    const { NadeTrainer } = createTrainingSandbox();
    NadeTrainer.resetForTests();

    const bk = NadeTrainer.saveBookmark({
      name: 'Mid Window Smoke',
      mapId: 'dust',
      pos: { x: 0, y: 0, z: 20 },
      yaw: 0,
      pitch: 0.35,
      stance: 'stand',
      throwType: 'left',
      nadeType: 'smoke',
    });
    NadeTrainer.selectBookmark(bk.id);

    // Attempt 1: (10, 0, 10)
    const a1 = NadeTrainer.beginThrow({ modeId: 'range', nadeType: 'smoke', mapId: 'dust', bookmarkId: bk.id, startPos: { x: 0, y: 1.6, z: 20 } });
    const s1 = NadeTrainer.recordLanding(a1, { x: 10, y: 0, z: 10 }, 1.8);
    expect(s1.count).toBe(1);
    expect(s1.lastDeltaHorizM).toBe(0);
    expect(s1.lastDelta3DM).toBe(0);

    // Attempt 2: (13, 4, 10) -> horizontal delta = 3.0m, 3D delta = 5.0m (3-4-5 right triangle!)
    const a2 = NadeTrainer.beginThrow({ modeId: 'range', nadeType: 'smoke', mapId: 'dust', bookmarkId: bk.id, startPos: { x: 0, y: 1.6, z: 20 } });
    const s2 = NadeTrainer.recordLanding(a2, { x: 13, y: 4, z: 10 }, 1.85);
    expect(s2.count).toBe(2);
    expect(s2.lastDeltaHorizM).toBeCloseTo(3.0, 3);
    expect(s2.lastDelta3DM).toBeCloseTo(5.0, 3);
    expect(s2.vsBaselineHorizM).toBeCloseTo(3.0, 3);
    expect(s2.vsBaseline3DM).toBeCloseTo(5.0, 3);
    expect(s2.avgDriftHorizM).toBeCloseTo(1.5, 3);
    expect(s2.avgDrift3DM).toBeCloseTo(2.5, 3);

    // Attempt 3: (13, 4, 14) -> vs attempt 2: horiz = 4.0m, 3D = 4.0m; vs baseline (10,0,10): horiz = 5.0m, 3D = sqrt(9+16+16)=sqrt(41)=6.403m
    const a3 = NadeTrainer.beginThrow({ modeId: 'range', nadeType: 'smoke', mapId: 'dust', bookmarkId: bk.id, startPos: { x: 0, y: 1.6, z: 20 } });
    const s3 = NadeTrainer.recordLanding(a3, { x: 13, y: 4, z: 14 }, 1.9);
    expect(s3.count).toBe(3);
    expect(s3.lastDeltaHorizM).toBeCloseTo(4.0, 3);
    expect(s3.lastDelta3DM).toBeCloseTo(4.0, 3);
    expect(s3.vsBaselineHorizM).toBeCloseTo(5.0, 3);
    expect(s3.vsBaseline3DM).toBeCloseTo(Math.sqrt(41), 2);
    expect(s3.minDeltaHorizM).toBeCloseTo(3.0, 3);
    expect(s3.maxDeltaHorizM).toBeCloseTo(4.0, 3);
    expect(s3.minDelta3DM).toBeCloseTo(4.0, 3);
    expect(s3.maxDelta3DM).toBeCloseTo(5.0, 3);

    // Lookup by bookmarkId directly matches
    const fetched = NadeTrainer.getLandingDeltaStats(bk.id);
    expect(fetched.count).toBe(3);
    expect(fetched.lastDeltaHorizM).toBeCloseTo(4.0, 3);
  });

  it('preserves GLSL pow() NaN safety and anti-Z-fighting polygonOffset in effects.js', () => {
    const src = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'effects.js'), 'utf8');
    // Check no unsafe GLSL pow() was added (exclude JS Math.pow)
    const powMatches = src.match(/(?<!Math\.)\bpow\s*\([^;]+/g) || [];
    for (const m of powMatches) {
      expect(m).toMatch(/0\.0001/);
    }
    expect(src).toContain('polygonOffset: true');
    expect(src).toContain('clearNadePracticeMarkers');
  });
});
