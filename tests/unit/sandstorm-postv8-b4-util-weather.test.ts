import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

function createSandstormVM(files: string[], extraGlobals: Record<string, unknown> = {}) {
  const ctx: Record<string, unknown> = {
    console,
    performance,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    HUD: {
      setPrompt() {},
      setContextTarget() {},
      showPickupToast() {},
      radioToast() {},
      radioStatus() {},
    },
    Input: { codeFor: () => 'KeyE' },
    formatKeyCode: () => 'E',
    ...extraGlobals,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const sandbox = vm.createContext(ctx);
  for (const file of files) {
    vm.runInContext(
      fs.readFileSync(`public/sandstorm/${file}.js`, 'utf8'),
      sandbox,
      { filename: `${file}.js` },
    );
  }
  return {
    ctx: sandbox,
    run: <T = unknown>(code: string): T => vm.runInContext(code, sandbox) as T,
  };
}

describe('Batch 4 — F06 Volumetric Space-Conforming Smoke', () => {
  it('conforms to corridors/walls and NEVER leaks across solid walls', () => {
    const { run } = createSandstormVM(['js/volumetric-util']);
    // Solid wall at x = 2.0 separating room A (x < 2) and room B (x > 2)
    const res = run<{ maxX: number; blockedAcrossWall: boolean; blockedSameRoom: boolean; cellCount: number }>(`
      const wallWorld = {
        surfaceTop: () => 0,
        pointSolid: (x) => Math.abs(x - 2.0) < 0.2,
        clear: (ax, ay, az, bx) => !((ax < 1.8 && bx > 2.2) || (ax > 2.2 && bx < 1.8)),
      };
      VolumetricUtil.clearAll();
      const s = VolumetricUtil.createSmokeVolume({
        id: 'smk_wall',
        pos: { x: 0.6, y: 0, z: 0 },
        createdAt: 10,
        life: 18,
        maxR: 3.6,
        world: wallWorld,
      });
      const maxX = Math.max(...s.cells.map((c) => c.x));
      // Line behind wall (x=2.6) must NOT be blocked by smoke
      const blockedAcrossWall = VolumetricUtil.isLineBlockedBySmoke(
        { x: 2.6, y: 1.2, z: -3 },
        { x: 2.6, y: 1.2, z: 3 },
        13.0,
      );
      // Line inside same room (x=0.6) MUST be blocked by smoke
      const blockedSameRoom = VolumetricUtil.isLineBlockedBySmoke(
        { x: 0.6, y: 1.2, z: -4 },
        { x: 0.6, y: 1.2, z: 4 },
        13.0,
      );
      ({ maxX, blockedAcrossWall, blockedSameRoom, cellCount: s.cells.length });
    `);
    expect(res.cellCount).toBeGreaterThan(4);
    expect(res.maxX).toBeLessThan(1.85);
    expect(res.blockedAcrossWall).toBe(false);
    expect(res.blockedSameRoom).toBe(true);
  });

  it('registers localized bullet perturbation (~0.35s) without breaking tactical LOS occlusion', () => {
    const { run } = createSandstormVM(['js/volumetric-util']);
    const res = run<{ hitCount: number; dur: number; stillBlocked: boolean }>(`
      VolumetricUtil.clearAll();
      VolumetricUtil.createSmokeVolume({
        id: 'smk_bullet',
        pos: { x: 0, y: 0, z: 0 },
        createdAt: 5,
        life: 18,
        maxR: 3.6,
      });
      const hits = VolumetricUtil.registerBulletDisturbance(
        { x: -6, y: 1.2, z: 0 },
        { x: 6, y: 1.2, z: 0 },
        8.0,
      );
      const stillBlocked = VolumetricUtil.isLineBlockedBySmoke(
        { x: -6, y: 1.2, z: 0 },
        { x: 6, y: 1.2, z: 0 },
        8.05,
      );
      ({ hitCount: hits.length, dur: hits[0]?.dur || 0, stillBlocked });
    `);
    expect(res.hitCount).toBe(1);
    expect(res.dur).toBeCloseTo(0.35, 2);
    expect(res.stillBlocked).toBe(true);
  });

  it('opens a deterministic unified-clock HE dispersion gap and refills identically across Host/Client/Bot', () => {
    const { run } = createSandstormVM(['js/volumetric-util']);
    const res = run<{
      beforeHe: boolean;
      duringPeakHost: boolean;
      duringPeakClient: boolean;
      afterRefillHost: boolean;
      afterRefillClient: boolean;
    }>(`
      const lineA = { x: -6, y: 1.2, z: 0 };
      const lineB = { x: 6, y: 1.2, z: 0 };
      VolumetricUtil.clearAll();
      VolumetricUtil.createSmokeVolume({
        id: 'smk_he',
        pos: { x: 0, y: 0, z: 0 },
        createdAt: 10,
        life: 18,
        maxR: 3.6,
      });
      const beforeHe = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 13.0);
      VolumetricUtil.applyExplosionDisruption({
        pos: { x: 0, y: 1.0, z: 0 },
        radius: 5.0,
        now: 14.0,
        openAt: 14.0,
        peakDur: 1.4,
        refillDur: 1.2,
      });
      const duringPeakHost = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 14.5);
      const afterRefillHost = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 17.0);
      const exported = VolumetricUtil.exportSmokeSnapshots(14.1);

      // Client reconstructs from snapshot at identical unified game clock
      VolumetricUtil.clearAll();
      VolumetricUtil.importSmokeSnapshots(exported, null, 14.1);
      const duringPeakClient = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 14.5);
      const afterRefillClient = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 17.0);
      ({ beforeHe, duringPeakHost, duringPeakClient, afterRefillHost, afterRefillClient });
    `);
    expect(res.beforeHe).toBe(true);
    expect(res.duringPeakHost).toBe(false);
    expect(res.duringPeakClient).toBe(false);
    expect(res.afterRefillHost).toBe(true);
    expect(res.afterRefillClient).toBe(true);
  });

  it('keeps tactical smoke core opaque even under low quality and AdaptiveGfx Tier 3', () => {
    const { run } = createSandstormVM(['js/volumetric-util']);
    const blocked = run<boolean>(`
      globalThis.Settings = { data: { quality: 'low' } };
      globalThis.AdaptiveGfx = { getDecorScale: () => 0.2 };
      VolumetricUtil.clearAll();
      VolumetricUtil.createSmokeVolume({
        id: 'smk_lowq',
        pos: { x: 0, y: 0, z: 0 },
        createdAt: 0,
        life: 18,
        maxR: 3.6,
      });
      VolumetricUtil.isLineBlockedBySmoke({ x: -5, y: 1.2, z: 0 }, { x: 5, y: 1.2, z: 0 }, 4.0);
    `);
    expect(blocked).toBe(true);
  });

  it('passes unified game.time into Effects.smokeBlocks inside Game.visible without relying on render-frame lastSimTime', () => {
    const { run } = createSandstormVM(['lib/three.min', 'js/core', 'js/volumetric-util', 'js/game']);
    const res = run<{ passedClock: number | null; visibleDuringPeak: boolean; visibleAfterRefill: boolean }>(`
      let passedClock = null;
      globalThis.Effects = {
        smokeBlocks: (a, b, now) => {
          passedClock = now;
          return VolumetricUtil.isLineBlockedBySmoke(a, b, now);
        },
      };
      VolumetricUtil.clearAll();
      VolumetricUtil.createSmokeVolume({ id: 'smk_vis', pos: { x: 0, y: 0, z: 0 }, createdAt: 10, life: 18, maxR: 3.6 });
      VolumetricUtil.applyExplosionDisruption({ pos: { x: 0, y: 1.0, z: 0 }, radius: 5.0, now: 14, openAt: 14, peakDur: 1.4, refillDur: 1.2 });
      const g = Object.assign(Object.create(Game.prototype), {
        time: 14.5,
        world: { clear: () => true },
      });
      const a = new THREE.Vector3(-6, 1.2, 0);
      const b = new THREE.Vector3(6, 1.2, 0);
      const visibleDuringPeak = g.visible(a, b);
      g.time = 17.0;
      const visibleAfterRefill = g.visible(a, b);
      ({ passedClock, visibleDuringPeak, visibleAfterRefill });
    `);
    expect(res.passedClock).toBe(17.0);
    expect(res.visibleDuringPeak).toBe(true);
    expect(res.visibleAfterRefill).toBe(false);
  });
});

describe('Batch 4 — F07 Terrain-Aware Molotov & Partial Smoke Extinguish', () => {
  it('isolates upper-floor fire from players below (|dy| > 1.35m) and blocks spread across cliffs/walls', () => {
    const { run } = createSandstormVM(['js/volumetric-util']);
    const res = run<{
      burnsUpstairs: boolean;
      burnsDownstairs: boolean;
      burnsBehindWall: boolean;
      maxCellX: number;
      minCellY: number;
    }>(`
      // Upper ledge at y = 3.0 for x <= 1.2, drop cliff to y = 0 for x > 1.2; wall at z = 1.4
      const terrainWorld = {
        surfaceTop: (x) => (x <= 1.2 ? 3.0 : 0.0),
        pointSolid: (x, y, z) => Math.abs(z - 1.4) < 0.15,
        clear: (ax, ay, az, bx, by, bz) => !((az < 1.25 && bz > 1.55) || (az > 1.55 && bz < 1.25)),
      };
      VolumetricUtil.clearAll();
      const patch = VolumetricUtil.createFirePatch({
        id: 'fire_upper',
        pos: { x: 0, y: 3.0, z: 0 },
        createdAt: 5,
        life: 7.5,
        maxR: 3.3,
        world: terrainWorld,
      });
      const burnsUpstairs = VolumetricUtil.isActorInFire(patch, { x: 0.2, y: 3.0, z: 0.2 }, terrainWorld);
      const burnsDownstairs = VolumetricUtil.isActorInFire(patch, { x: 0.2, y: 0.0, z: 0.2 }, terrainWorld);
      const burnsBehindWall = VolumetricUtil.isActorInFire(patch, { x: 0.0, y: 3.0, z: 2.0 }, terrainWorld);
      const maxCellX = Math.max(...patch.cells.map((c) => c.x));
      const minCellY = Math.min(...patch.cells.map((c) => c.y));
      ({ burnsUpstairs, burnsDownstairs, burnsBehindWall, maxCellX, minCellY });
    `);
    expect(res.burnsUpstairs).toBe(true);
    expect(res.burnsDownstairs).toBe(false);
    expect(res.burnsBehindWall).toBe(false);
    expect(res.maxCellX).toBeLessThanOrEqual(1.2);
    expect(res.minCellY).toBeGreaterThanOrEqual(2.5);
  });

  it('extinguishes ONLY overlapping fire cells when smoke overlaps part of a molotov', () => {
    const { run } = createSandstormVM(['js/volumetric-util']);
    const res = run<{
      beforeCount: number;
      extinguishedCount: number;
      afterCount: number;
      burnsInSmokeSide: boolean;
      burnsOnDrySide: boolean;
      stillActive: boolean;
    }>(`
      VolumetricUtil.clearAll();
      const patch = VolumetricUtil.createFirePatch({
        id: 'fire_partial',
        pos: { x: 0, y: 0, z: 0 },
        createdAt: 1,
        life: 7.5,
        maxR: 3.2,
      });
      const beforeCount = patch.cells.filter((c) => c.active).length;
      // Smoke lands offset on +X side so only positive-X fire cells intersect
      const res = VolumetricUtil.extinguishFireBySmoke({ x: 3.6, y: 0, z: 0 }, 2.4);
      const afterCount = patch.cells.filter((c) => c.active).length;
      const burnsInSmokeSide = VolumetricUtil.isActorInFire(patch, { x: 2.5, y: 0, z: 0 });
      const burnsOnDrySide = VolumetricUtil.isActorInFire(patch, { x: -2.0, y: 0, z: 0 });
      ({
        beforeCount,
        extinguishedCount: res.totalExtinguishedCells,
        afterCount,
        burnsInSmokeSide,
        burnsOnDrySide,
        stillActive: patch.active,
      });
    `);
    expect(res.beforeCount).toBeGreaterThan(8);
    expect(res.extinguishedCount).toBeGreaterThan(0);
    expect(res.afterCount).toBeGreaterThan(0);
    expect(res.extinguishedCount + res.afterCount).toBe(res.beforeCount);
    expect(res.burnsInSmokeSide).toBe(false);
    expect(res.burnsOnDrySide).toBe(true);
    expect(res.stillActive).toBe(true);
  });
});

describe('Batch 4 — F08 6 Weather Presets, Ranked Lock & Deep-Space Safety', () => {
  it('supports all 6 presets + default on Dust and modulates wet material roughness for rainstorm', () => {
    const { run } = createSandstormVM(['js/weather-presets']);
    const res = run<{
      listIds: string[];
      dustResolved: Array<{ id: string; fogDensity: number; weather: string; skyVisible: boolean; wetActive: boolean }>;
      wetRoughAfterRain: number;
      wetRoughAfterNoon: number;
    }>(`
      const dustMeta = {
        id: 'dust',
        weather: 'dust',
        lighting: { el: 44, az: 38, sunColor: 0xffe4c0, sun: 2.8, hemiSky: 0xb9cfff, hemiGround: 0x9b7e5c, hemi: 0.9, fogColor: [0.85, 0.78, 0.69], fogDensity: 0.004, turbidity: 4, rayleigh: 1.2, mie: 0.005, env: 1, ground: [0.4, 0.31, 0.2] },
      };
      const ids = ['noon', 'sunset', 'rainstorm', 'night', 'morning_fog', 'sandstorm'];
      const dustResolved = ids.map((id) => {
        const r = WeatherPresets.resolveForMap(dustMeta, id, { isRankedStandard: false });
        return { id: r.effectivePreset, fogDensity: r.lighting.fogDensity, weather: r.weather, skyVisible: r.skyVisible, wetActive: r.wetActive };
      });
      const mat = { roughness: 0.8, envMapIntensity: 0.8, needsUpdate: false };
      const fakeGroup = { traverse: (fn) => fn({ isMesh: true, material: mat }) };
      const engine = {
        map: Object.assign({}, dustMeta, { group: fakeGroup }),
        sky: { visible: true },
        sun: { intensity: 2.8, color: { setHex() {} } },
        hemi: { intensity: 0.9, color: { setHex() {} }, groundColor: { setHex() {} } },
        scene: { fog: { color: { setRGB() {} }, density: 0.004 } },
      };
      WeatherPresets.apply(engine, 'rainstorm', { isRankedStandard: false });
      const wetRoughAfterRain = mat.roughness;
      WeatherPresets.apply(engine, 'noon', { isRankedStandard: false });
      const wetRoughAfterNoon = mat.roughness;
      ({ listIds: WeatherPresets.getPresetList().map((x) => x.id), dustResolved, wetRoughAfterRain, wetRoughAfterNoon });
    `);
    expect(res.listIds).toEqual(['default', 'noon', 'sunset', 'rainstorm', 'night', 'morning_fog', 'sandstorm']);
    expect(res.dustResolved).toHaveLength(6);
    expect(res.dustResolved.every((x) => x.skyVisible && x.fogDensity > 0)).toBe(true);
    const rain = res.dustResolved.find((x) => x.id === 'rainstorm')!;
    const fog = res.dustResolved.find((x) => x.id === 'morning_fog')!;
    expect(rain.wetActive).toBe(true);
    expect(fog.fogDensity).toBeGreaterThan(0.01);
    expect(res.wetRoughAfterRain).toBeLessThan(0.5);
    expect(res.wetRoughAfterNoon).toBeCloseTo(0.8, 2);
  });

  it('strictly locks weather preset to default in ranked competitive mode and enforces AGENTS.md space sky rules', () => {
    const { run } = createSandstormVM(['js/weather-presets']);
    const res = run<{
      rankedEffective: string;
      rankedLocked: boolean;
      spaceSkyVisible: boolean;
      spaceWeather: string;
      lowQualityFogSame: boolean;
    }>(`
      const dustMeta = { id: 'dust', weather: 'dust', lighting: { fogDensity: 0.004, fogColor: [0.8, 0.75, 0.68] } };
      const ranked = WeatherPresets.resolveForMap(dustMeta, 'rainstorm', { isRankedStandard: true, mode: 'comp', online: true });
      const spaceMeta = { id: 'orbital', weather: 'space', lighting: { sun: 1.5, fogDensity: 0.002, fogColor: [0.02, 0.03, 0.06] } };
      const spaceRes = WeatherPresets.resolveForMap(spaceMeta, 'noon', { isRankedStandard: false });
      globalThis.Settings = { data: { quality: 'low' } };
      const fogLow = WeatherPresets.resolveForMap(dustMeta, 'morning_fog', { isRankedStandard: false }).lighting.fogDensity;
      globalThis.Settings = { data: { quality: 'ultra' } };
      const fogUltra = WeatherPresets.resolveForMap(dustMeta, 'morning_fog', { isRankedStandard: false }).lighting.fogDensity;
      ({
        rankedEffective: ranked.effectivePreset,
        rankedLocked: ranked.locked,
        spaceSkyVisible: spaceRes.skyVisible,
        spaceWeather: spaceRes.weather,
        lowQualityFogSame: fogLow === fogUltra,
      });
    `);
    expect(res.rankedLocked).toBe(true);
    expect(res.rankedEffective).toBe('default');
    expect(res.spaceSkyVisible).toBe(false);
    expect(res.spaceWeather).toBe('space');
    expect(res.lowQualityFogSame).toBe(true);
  });
});

describe('Batch 4 — F04 Surface FX & F02/F03/F05/F06/F07 Game/Net Sync', () => {
  it('routes water vs hard-ground surface FX strictly separately and never alters footstep detection rules', () => {
    const { run } = createSandstormVM(['lib/three.min', 'js/core', 'js/game']);
    const res = run<{ waterSteps: number; sandSteps: number; waterSoundPlayed: boolean; waterImpactUsed: boolean; holeAddedOnWater: boolean }>(`
      let waterSteps = 0, sandSteps = 0, waterSoundPlayed = false, waterImpactUsed = false, holeAddedOnWater = false;
      globalThis.Effects = {
        waterStep: () => { waterSteps++; },
        sandFootDust: () => { sandSteps++; },
        impact: (p, n, mat) => { if (mat === 'water') waterImpactUsed = true; else holeAddedOnWater = true; },
      };
      globalThis.Sound = {
        has: (n) => n === 'water_wade' || n === 'imp_water',
        play: (n) => { if (n === 'water_wade') waterSoundPlayed = true; },
      };
      const g = Object.assign(Object.create(Game.prototype), {
        actors: [{ id: 1, hspeed: () => 5.0, vel: new THREE.Vector3(3, 0, 0) }],
        world: {
          getSurfaceType: (x) => (x < 0 ? 'water' : 'sand'),
        },
        net: null,
      });
      g.emitSnd('step_stone', new THREE.Vector3(-2, 0, 0), { src: 1 });
      g.emitSnd('step_sand', new THREE.Vector3(2, 0, 0), { src: 1 });
      Effects.impact(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0), 'water');
      ({ waterSteps, sandSteps, waterSoundPlayed, waterImpactUsed, holeAddedOnWater });
    `);
    expect(res.waterSteps).toBe(1);
    expect(res.sandSteps).toBe(1);
    expect(res.waterSoundPlayed).toBe(true);
    expect(res.waterImpactUsed).toBe(true);
    expect(res.holeAddedOnWater).toBe(false);
  });

  it('enforces F03 E-key priority (plant/defuse > gun pickup > door) and syncs F02/F03/F05/F06/F07 in worldSnapshot', () => {
    const { run } = createSandstormVM(['lib/three.min', 'js/core', 'js/volumetric-util', 'js/game']);
    const res = run<{
      targetWhenDropPresent: string;
      targetWhenOnlyDoor: string;
      doorToggledCount: number;
      snapHasBreakableStages: boolean;
      snapHasDoors: boolean;
      snapHasProps: boolean;
      snapHasWeather: boolean;
      snapSmokeDisruptCount: number;
    }>(`
      let doorToggledCount = 0;
      const P = {
        id: 1, alive: true, team: 'CT', onGround: true, isPlayer: true,
        pos: new THREE.Vector3(0, 0, 0),
        eyePos: () => new THREE.Vector3(0, 1.6, 0),
        forward: () => new THREE.Vector3(0, 0, -1),
        inv: { primary: { id: 'ak47' } },
        cmd: { usePressed: true, use: true },
      };
      const nearDrop = {
        nid: 42, c4: false, rest: true, t: 0,
        pos: new THREE.Vector3(0.3, 0, 0),
        inst: { id: 'm4a4', def: { slot: 1, name: 'M4A4', mag: 30 }, mag: 20, reserve: 60 },
      };
      const fakeWorld = {
        clear: () => true,
        findInteractableDoor: () => ({ doorId: 'door_mid', isOpen: false, label: '打开门', dist: 1.5 }),
        toggleDoor: () => { doorToggledCount++; return { ok: true, changed: true, doorId: 'door_mid', isOpen: true }; },
        getBrokenBreakableIds: () => ['glass_1'],
        getBreakableStates: () => [{ id: 'glass_1', stage: 2 }, { id: 'wood_1', stage: 1 }],
        exportDoorStates: () => [{ id: 'door_mid', isOpen: true, openDir: 1, angle: 1.5, rev: 1 }],
        exportPropStates: () => [{ id: 'barrel_1', pos: [1, 0, 2], rot: [0, 0, 0], vel: [0, 0, 0], tipped: true }],
      };
      const g = Object.assign(Object.create(Game.prototype), {
        player: P,
        actors: [P],
        mode: { phase: 'live', round: 2 },
        opts: { weatherPreset: 'sunset' },
        time: 12.0,
        matchId: 'm1',
        combatSeq: 5,
        drops: [nearDrop],
        fires: [],
        pings: [],
        mut: {},
        world: fakeWorld,
      });
      g.updateContextPrompt();
      const targetWhenDropPresent = g.contextTarget?.kind || '';
      g.drops = [];
      g.updateContextPrompt();
      const targetWhenOnlyDoor = g.contextTarget?.kind || '';
      g.updateDoorInteractions();

      VolumetricUtil.clearAll();
      VolumetricUtil.createSmokeVolume({ id: 'smk_snap', pos: { x: 1, y: 0, z: 1 }, createdAt: 10, life: 18, maxR: 3.6 });
      VolumetricUtil.applyExplosionDisruption({ pos: { x: 1, y: 0.8, z: 1 }, radius: 4.5, now: 12, openAt: 12, peakDur: 1.4, refillDur: 1.2 });
      const snap = g.worldSnapshot('CT');
      ({
        targetWhenDropPresent,
        targetWhenOnlyDoor,
        doorToggledCount,
        snapHasBreakableStages: Array.isArray(snap.breakableStages) && snap.breakableStages.length === 2,
        snapHasDoors: Array.isArray(snap.doors) && snap.doors[0]?.id === 'door_mid',
        snapHasProps: Array.isArray(snap.props) && snap.props[0]?.id === 'barrel_1',
        snapHasWeather: snap.weatherPreset === 'sunset',
        snapSmokeDisruptCount: snap.smokes?.[0]?.disruptions?.length || 0,
      });
    `);
    expect(res.targetWhenDropPresent).toBe('gun');
    expect(res.targetWhenOnlyDoor).toBe('door');
    expect(res.doorToggledCount).toBe(1);
    expect(res.snapHasBreakableStages).toBe(true);
    expect(res.snapHasDoors).toBe(true);
    expect(res.snapHasProps).toBe(true);
    expect(res.snapHasWeather).toBe(true);
    expect(res.snapSmokeDisruptCount).toBe(1);
  });

  it('registers F03/F04/F08 procedural audio assets in audio.js and exposes setWeatherAudio', () => {
    const src = fs.readFileSync('public/sandstorm/js/audio.js', 'utf8');
    expect(src).toContain("reg('imp_water'");
    expect(src).toContain("reg('water_wade'");
    expect(src).toContain("reg('sand_slide'");
    expect(src).toContain("reg('door_open'");
    expect(src).toContain("reg('door_close'");
    expect(src).toContain("reg('thunder'");
    expect(src).toContain('setWeatherAudio(preset)');
  });
});
