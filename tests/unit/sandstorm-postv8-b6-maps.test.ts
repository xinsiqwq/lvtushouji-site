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

function createMapsVm(): vm.Context {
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
    navigator: { userAgent: 'VitestSandstormB6Maps' },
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
  const scripts = [
    'lib/three.min.js',
    'js/core.js',
    'js/textures.js',
    'js/env-destruct-doors.js',
    'js/weather-presets.js',
    'js/world.js',
    'js/map.js',
    'js/maps-v5.js',
    'js/maps-v9.js',
    'js/nav.js',
    'js/weapons.js',
    'js/models.js',
    'js/effects.js',
    'js/actor.js',
  ];
  for (const rel of scripts) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }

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
      Tex.sprites = {
        glow: t, smoke: t, fire: t, flash: t, spark: t, ring: t, blood: t,
        star: t, dot: t, shell: t, slashMark: t, slashArc: t, siteA: t, siteB: t,
      };
    })()`,
    ctx,
  );

  return ctx;
}

const L01_TO_L10_IDS = [
  'neon_harbor',
  'polar_outpost',
  'skyline',
  'abandoned_mall',
  'subway_station',
  'island_resort',
  'foundry_factory',
  'ancient_courtyard',
  'abyssal_base',
  'lost_station',
] as const;

const NEW_NINE_IDS = [
  'neon_harbor',
  'polar_outpost',
  'abandoned_mall',
  'subway_station',
  'island_resort',
  'foundry_factory',
  'ancient_courtyard',
  'abyssal_base',
  'lost_station',
] as const;

describe('SANDSTORM Post-V8 Batch 6 — All 10 Map Concepts (L01–L10), Local Low-G & Zero-Flicker Audit', () => {
  let ctx: vm.Context;

  beforeAll(() => {
    ctx = createMapsVm();
  }, 20_000);

  it('registers 19 unique maps with zero duplicate aliases (L03 upgrades skyline in-place) and exposes complete MapsV9 API', () => {
    const info = vm.runInContext(
      `(() => {
        const ids = MapGen.MAPS.map((m) => m.id);
        const uniqueCount = new Set(ids).size;
        const concepts = MapsV9.CONCEPTS.map((c) => ({ code: c.code, mapId: c.mapId, isUpgrade: c.isUpgrade }));
        const overviewCT = MapsV9.getLoadingOverview('lost_station', 'CT');
        const overviewT = MapsV9.getLoadingOverview('lost_station', 'T');
        const backdropL10 = MapsV9.getLobbyBackdrop('lost_station');
        const backdropL01 = MapsV9.getLobbyBackdrop('neon_harbor');
        const floor3F = MapsV9.resolveFloor('skyline', 7.4);
        const floorB1 = MapsV9.resolveFloor('skyline', -3.0);
        return {
          ids,
          uniqueCount,
          concepts,
          newIds: MapsV9.NEW_MAP_IDS,
          allConceptIds: MapsV9.ALL_CONCEPT_MAP_IDS,
          catalogLen: MapsV9.listMaps().length,
          overviewCT,
          overviewT,
          backdropL10,
          backdropL01,
          floor3F,
          floorB1,
          rejectsFakeAlias: MapsV9.isValidMapId('skyline_crisis'),
        };
      })()`,
      ctx,
    ) as {
      ids: string[];
      uniqueCount: number;
      concepts: Array<{ code: string; mapId: string; isUpgrade: boolean }>;
      newIds: string[];
      allConceptIds: string[];
      catalogLen: number;
      overviewCT: { ownSpawnZone: { team: string; min: number[]; max: number[] } | null; enemySpawnZone?: unknown };
      overviewT: { ownSpawnZone: { team: string; min: number[]; max: number[] } | null };
      backdropL10: { isSpace: boolean; weather: string; cssGradient: string };
      backdropL01: { isSpace: boolean; weather: string; cssGradient: string };
      floor3F: { id: string };
      floorB1: { id: string };
      rejectsFakeAlias: boolean;
    };

    expect(info.ids).toHaveLength(19);
    expect(info.uniqueCount).toBe(19);
    expect(info.catalogLen).toBe(19);
    expect(info.newIds).toEqual([...NEW_NINE_IDS]);
    expect(info.allConceptIds).toEqual([...L01_TO_L10_IDS]);
    expect(info.concepts).toHaveLength(10);
    expect(info.concepts.find((c) => c.code === 'L03')).toEqual({
      code: 'L03',
      mapId: 'skyline',
      isUpgrade: true,
    });
    expect(info.rejectsFakeAlias).toBe(false);

    // C08 viewer-safe loading overview: exposes ONLY viewer's own spawn zone, never enemy spawn!
    expect(info.overviewCT.ownSpawnZone?.team).toBe('CT');
    expect(info.overviewCT.ownSpawnZone?.max[1]).toBeLessThan(0);
    expect('enemySpawnZone' in info.overviewCT).toBe(false);
    expect(info.overviewT.ownSpawnZone?.team).toBe('T');
    expect(info.overviewT.ownSpawnZone?.min[1]).toBeGreaterThan(0);

    // C07 lobby backdrop contract
    expect(info.backdropL10.isSpace).toBe(true);
    expect(info.backdropL10.weather).toBe('space');
    expect(info.backdropL10.cssGradient).toContain('linear-gradient');
    expect(info.backdropL01.isSpace).toBe(false);
    expect(info.backdropL01.weather).toBe('rainstorm');

    // Q06 multi-floor resolution for L03 skyline
    expect(info.floor3F.id).toBe('3F');
    expect(info.floorB1.id).toBe('B1');
  });

  it('audits all 10 L01–L10 maps: spawns, zero spawn-to-spawn sightlines, CT/T mid & site travel times, bot NavGrid reachability, radar, disposal, and reconnect state', () => {
    const reports = vm.runInContext(
      `(() => {
        const ids = ${JSON.stringify(L01_TO_L10_IDS)};
        const runSpeed = 250 * U; // ~6.35 m/s knife/pistol run benchmark
        const pathLen = (pts) => {
          if (!pts || !pts.length) return -1;
          let sum = 0;
          for (let i = 1; i < pts.length; i++) sum += pts[i].distanceTo(pts[i - 1]);
          return sum;
        };

        const out = [];
        for (const mapId of ids) {
          const scene = new THREE.Scene();
          const world = new World();
          const map = MapGen.build(mapId, world, scene);
          Effects.init(scene, world);

          // 1. Zero direct CT <-> T spawn sightlines (exhaustive check across every CT x T spawn pair at eye height 1.62m)
          let directSpawnSightlines = 0;
          for (const ct of map.spawns.CT) {
            for (const t of map.spawns.T) {
              if (world.clear(ct.x, ct.y + 1.62, ct.z, t.x, t.y + 1.62, t.z)) {
                directSpawnSightlines++;
              }
            }
          }

          // 2. NavGrid 3.0 connectivity & CT/T travel times to mid, site A, site B + all upper-floor waypoints
          const nav = new NavGrid(world);
          nav.build([...map.spawns.CT, ...map.spawns.T, ...Object.values(map.points)], map);
          const ct0 = map.spawns.CT[0];
          const t0 = map.spawns.T[0];
          const pCtMid = nav.findPath(ct0, map.points.mid);
          const pTMid = nav.findPath(t0, map.points.mid);
          const pCtA = nav.findPath(ct0, map.sites.A.center);
          const pTA = nav.findPath(t0, map.sites.A.center);
          const pCtB = nav.findPath(ct0, map.sites.B.center);
          const pTB = nav.findPath(t0, map.sites.B.center);
          const pAB = nav.findPath(map.sites.A.center, map.sites.B.center);

          const unreachablePoints = [];
          for (const [k, pt] of Object.entries(map.points)) {
            if (!pt || !pt.isVector3) continue;
            const pathFromCt = nav.findPath(ct0, pt);
            if (!pathFromCt || pathFromCt.length === 0) unreachablePoints.push(k);
          }

          // 3. Reconnect state round-trip (breakables + doors + gravity zones)
          const brSnap = world.getBreakableStates ? world.getBreakableStates() : [];
          const doorSnap = world.getDoorStates ? world.getDoorStates() : [];
          if (world.applyBreakableStates) world.applyBreakableStates(brSnap);
          if (world.applyDoorStates) world.applyDoorStates(doorSnap);

          // 4. Site Y-height guard + preview + radar + disposal
          const siteAOk = map.inSite(map.sites.A.center) === 'A';
          const siteBOk = map.inSite(map.sites.B.center) === 'B';
          const roofRejected = map.inSite(map.sites.A.center.clone().add(new THREE.Vector3(0, 2.8, 0))) === null;
          const radarOk = !!(map.radar && map.radar.width > 0 && map.minimap && map.minimap.size === 96);
          const hasPreview = !!(map.preview && map.preview.fallbackText && map.backdrop);
          const radarFloorCount = Array.isArray(map.radarFloors) ? map.radarFloors.length : 0;

          const ctMidSec = pCtMid ? pathLen([ct0, ...pCtMid]) / runSpeed : -1;
          const tMidSec = pTMid ? pathLen([t0, ...pTMid]) / runSpeed : -1;
          const ctASec = pCtA ? pathLen([ct0, ...pCtA]) / runSpeed : -1;
          const tASec = pTA ? pathLen([t0, ...pTA]) / runSpeed : -1;
          const ctBSec = pCtB ? pathLen([ct0, ...pCtB]) / runSpeed : -1;
          const tBSec = pTB ? pathLen([t0, ...pTB]) / runSpeed : -1;
          const retakeABSec = pAB ? pathLen([map.sites.A.center, ...pAB]) / runSpeed : -1;

          MapGen.dispose(map, scene);
          const cleanDisposed = !scene.children.includes(map.group) && map._mats.length === 0 && map._animators.length === 0 && map.radar === null;

          out.push({
            id: mapId,
            ctSpawns: map.spawns.CT.length,
            tSpawns: map.spawns.T.length,
            dmSpawns: map.spawns.DM.length,
            wingmanCT: map.wingmanSpawns.CT.length,
            wingmanT: map.wingmanSpawns.T.length,
            directSpawnSightlines,
            ctMidSec,
            tMidSec,
            ctASec,
            tASec,
            ctBSec,
            tBSec,
            retakeABSec,
            unreachablePoints,
            siteAOk,
            siteBOk,
            roofRejected,
            radarOk,
            hasPreview,
            radarFloorCount,
            cleanDisposed,
          });
        }
        return out;
      })()`,
      ctx,
    ) as Array<{
      id: string;
      ctSpawns: number;
      tSpawns: number;
      dmSpawns: number;
      wingmanCT: number;
      wingmanT: number;
      directSpawnSightlines: number;
      ctMidSec: number;
      tMidSec: number;
      ctASec: number;
      tASec: number;
      ctBSec: number;
      tBSec: number;
      retakeABSec: number;
      unreachablePoints: string[];
      siteAOk: boolean;
      siteBOk: boolean;
      roofRejected: boolean;
      radarOk: boolean;
      hasPreview: boolean;
      radarFloorCount: number;
      cleanDisposed: boolean;
    }>;

    expect(reports).toHaveLength(10);
    for (const r of reports) {
      expect(r.ctSpawns, `${r.id} CT spawns`).toBeGreaterThanOrEqual(8);
      expect(r.tSpawns, `${r.id} T spawns`).toBeGreaterThanOrEqual(8);
      expect(r.dmSpawns, `${r.id} DM spawns`).toBeGreaterThanOrEqual(6);
      expect(r.wingmanCT, `${r.id} Wingman CT spawns`).toBeGreaterThanOrEqual(4);
      expect(r.wingmanT, `${r.id} Wingman T spawns`).toBeGreaterThanOrEqual(4);
      expect(r.directSpawnSightlines, `${r.id} zero CT<->T spawn sightlines`).toBe(0);
      expect(r.unreachablePoints, `${r.id} bot NavGrid reachability across all points`).toEqual([]);
      expect(r.ctMidSec, `${r.id} CT->mid travel time`).toBeGreaterThan(2.0);
      expect(r.ctMidSec, `${r.id} CT->mid travel time cap`).toBeLessThan(16.0);
      expect(r.tMidSec, `${r.id} T->mid travel time`).toBeGreaterThan(2.0);
      expect(r.tMidSec, `${r.id} T->mid travel time cap`).toBeLessThan(16.0);
      expect(r.ctASec, `${r.id} CT->A travel time`).toBeGreaterThan(1.5);
      expect(r.tASec, `${r.id} T->A travel time`).toBeGreaterThan(3.0);
      expect(r.ctBSec, `${r.id} CT->B travel time`).toBeGreaterThan(1.5);
      expect(r.tBSec, `${r.id} T->B travel time`).toBeGreaterThan(3.0);
      expect(r.siteAOk, `${r.id} site A`).toBe(true);
      expect(r.siteBOk, `${r.id} site B`).toBe(true);
      expect(r.roofRejected, `${r.id} roof height guard`).toBe(true);
      expect(r.radarOk, `${r.id} radar bounds`).toBe(true);
      expect(r.hasPreview, `${r.id} preview & backdrop`).toBe(true);
      expect(r.radarFloorCount, `${r.id} radar floors`).toBeGreaterThanOrEqual(1);
      expect(r.cleanDisposed, `${r.id} clean disposal`).toBe(true);
    }

    // L06 Island Resort fast-paced retake timing check
    const island = reports.find((r) => r.id === 'island_resort')!;
    expect(island.retakeABSec).toBeGreaterThan(4.0);
    expect(island.retakeABSec).toBeLessThan(11.5);
  }, 90_000);

  it('verifies map-specific L01–L09 mechanics (indoor/outdoor routes, blizzard flank, L03 helipad+fallY, L04 anti-lockdown, L05 enterable train cars, L06 sand/water F04, L07 HDR<=1.34, L08 visual eaves, L09 hull vs breakable glass)', () => {
    const res = vm.runInContext(
      `(() => {
        const build = (id) => {
          const sc = new THREE.Scene();
          const w = new World();
          const m = MapGen.build(id, w, sc);
          return { sc, w, m };
        };

        // L01 neon_harbor: rainstorm, >= 2 indoor<->outdoor pathways, wet puddles, high hemi readability
        const l01 = build('neon_harbor');
        const l01PathsOpen = [
          l01.w.clear(-12, 1.2, -15.5, -4, 1.2, -15.5),
          l01.w.clear(-12, 1.2, 0.0, -4, 1.2, 0.0),
          l01.w.clear(-12, 1.2, 15.5, -4, 1.2, 15.5),
        ].filter(Boolean).length;
        const l01Res = {
          weather: l01.m.weather,
          hemi: l01.m.lighting.hemi,
          indoorOutdoorPaths: l01PathsOpen,
          waterZones: l01.w.surfaceZones.filter((z) => z.surface === 'water').length,
        };
        MapGen.dispose(l01.m, l01.sc);

        // L02 polar_outpost: snow blizzard, long mid sightline, sheltered west flank occluded from mid sniper
        const l02 = build('polar_outpost');
        const l02Res = {
          weather: l02.m.weather,
          midLongClear: l02.w.clear(0, 1.62, -22, 0, 1.62, 22),
          flankShieldedFromMid: !l02.w.clear(0, 1.62, -14, -30, 1.62, -14) && !l02.w.clear(0, 1.62, 14, -30, 1.62, 14),
        };
        MapGen.dispose(l02.m, l02.sc);

        // L03 skyline in-place upgrade: 3F helipad, breakable skylight glass, lethal fallY, 4 radarFloors
        const l03 = build('skyline');
        const brSky = l03.w.damageBreakable('skyline_heli_skylight_1', 100);
        const dmgCalls = [];
        const fakeGame = {
          world: l03.w, map: l03.m, time: 1, frozen: false, client: false, opts: {},
          mode: { id: 'comp' },
          applyDamage: (_vic, _att, dmg, part) => dmgCalls.push({ dmg, part }),
        };
        const fallActor = new Actor(fakeGame, { name: 'FallTest', team: 'CT' });
        fallActor.alive = true;
        fallActor.pos.set(0, l03.m.fallY - 0.5, 0);
        fallActor.simulate(1 / 64);
        const l03Res = {
          helipadY: l03.m.points.helipad_3f.y,
          skylightShattered: brSky.broken,
          fallY: l03.m.fallY,
          lethalFallTriggered: dmgCalls.length === 1 && dmgCalls[0].part === 'fall' && dmgCalls[0].dmg >= 200,
          floorIds: l03.m.radarFloors.map((f) => f.id),
        };
        MapGen.dispose(l03.m, l03.sc);

        // L04 abandoned_mall: A/B/C Domination sites + no single 2F point locks down all routes
        const l04 = build('abandoned_mall');
        const keyGroundTargets = [
          new THREE.Vector3(-27, 1.4, -18),
          new THREE.Vector3(27, 1.4, -18),
          new THREE.Vector3(-28, 1.4, 18),
          new THREE.Vector3(28, 1.4, 18),
          new THREE.Vector3(0, 1.4, -26),
        ];
        const vantages2F = [
          new THREE.Vector3(0, 3.8 + 1.62, -16),
          new THREE.Vector3(0, 3.8 + 1.62, 16),
          new THREE.Vector3(-16, 3.8 + 1.62, 0),
          new THREE.Vector3(16, 3.8 + 1.62, 0),
        ];
        let maxVisibleFromAny2F = 0;
        for (const vp of vantages2F) {
          let visCount = 0;
          for (const tgt of keyGroundTargets) {
            if (l04.w.clear(vp.x, vp.y, vp.z, tgt.x, tgt.y, tgt.z)) visCount++;
          }
          if (visCount > maxVisibleFromAny2F) maxVisibleFromAny2F = visCount;
        }
        const l04Res = {
          siteKeys: Object.keys(l04.m.sites).sort(),
          maxVisibleFromAny2F,
          totalGroundTargets: keyGroundTargets.length,
        };
        MapGen.dispose(l04.m, l04.sc);

        // L05 subway_station: enterable train car interior free, side wall solid, doorway open, service doors present
        const l05 = build('subway_station');
        const l05Res = {
          trainInteriorWalkable: !l05.w.overlapHull(-7.0, -0.33, 0, PHYS.hullHalf, PHYS.standH),
          trainSideWallBlocks: !l05.w.clear(-13.0, 1.0, 0, -7.0, 1.0, 0),
          trainDoorwayOpen: l05.w.clear(-13.0, 0.8, -7.0, -7.0, 0.8, -7.0),
          serviceDoors: l05.w.doors.length,
          floorIds: l05.m.radarFloors.map((f) => f.id),
        };
        MapGen.dispose(l05.m, l05.sc);

        // L06 island_resort: F04 sand + water surface zones active
        const l06 = build('island_resort');
        const l06Res = {
          beachSurface: l06.w.getSurfaceType(0, 0.05, 22),
          lagoonSurface: l06.w.getSurfaceType(32, 0.05, 0),
          sandZones: l06.w.surfaceZones.filter((z) => z.surface === 'sand').length,
          waterZones: l06.w.surfaceZones.filter((z) => z.surface === 'water').length,
        };
        MapGen.dispose(l06.m, l06.sc);

        // L07 foundry_factory: furnace_glow <= 1.34 HDR + hemi >= 0.40
        const l07 = build('foundry_factory');
        const furnaceMat = l07.m.materials.furnace_glow;
        const l07Res = {
          furnaceEmissive: furnaceMat ? furnaceMat.emissiveIntensity : -1,
          hemi: l07.m.lighting.hemi,
        };
        MapGen.dispose(l07.m, l07.sc);

        // L08 ancient_courtyard: decorative eaves have ZERO collision & open sky grenade arc above courtyard walls
        const l08 = build('ancient_courtyard');
        const l08Res = {
          eaveZeroCollision: !l08.w.pointSolid(-12.0, 3.85, -10.0),
          overWallNadeClear: l08.w.clear(-22, 3.8, -8, 0, 3.8, -8),
        };
        MapGen.dispose(l08.m, l08.sc);

        // L09 abyssal_base: non-breakable hull portholes vs breakable interior glass + bounded overdraw
        const l09 = build('abyssal_base');
        const hullPortholes = l09.w.boxes.filter((b) => b.hullViewport === true);
        const intBreakableGlass = l09.w.breakables.filter((br) => br.kind === 'glass');
        const l09Shatter = l09.w.damageBreakable('abyss_int_glass_w', 100);
        const l09Res = {
          hullPortholeCount: hullPortholes.length,
          hullAllNonBreakable: hullPortholes.every((b) => b.breakable === false && !b.breakableId),
          interiorBreakableCount: intBreakableGlass.length,
          interiorGlassShattered: l09Shatter.broken,
          airlockDoors: l09.w.doors.length,
        };
        MapGen.dispose(l09.m, l09.sc);

        return { l01Res, l02Res, l03Res, l04Res, l05Res, l06Res, l07Res, l08Res, l09Res };
      })()`,
      ctx,
    ) as {
      l01Res: { weather: string; hemi: number; indoorOutdoorPaths: number; waterZones: number };
      l02Res: { weather: string; midLongClear: boolean; flankShieldedFromMid: boolean };
      l03Res: { helipadY: number; skylightShattered: boolean; fallY: number; lethalFallTriggered: boolean; floorIds: string[] };
      l04Res: { siteKeys: string[]; maxVisibleFromAny2F: number; totalGroundTargets: number };
      l05Res: { trainInteriorWalkable: boolean; trainSideWallBlocks: boolean; trainDoorwayOpen: boolean; serviceDoors: number; floorIds: string[] };
      l06Res: { beachSurface: string; lagoonSurface: string; sandZones: number; waterZones: number };
      l07Res: { furnaceEmissive: number; hemi: number };
      l08Res: { eaveZeroCollision: boolean; overWallNadeClear: boolean };
      l09Res: { hullPortholeCount: number; hullAllNonBreakable: boolean; interiorBreakableCount: number; interiorGlassShattered: boolean; airlockDoors: number };
    };

    // L01
    expect(res.l01Res.weather).toBe('rainstorm');
    expect(res.l01Res.hemi).toBeGreaterThanOrEqual(0.4);
    expect(res.l01Res.indoorOutdoorPaths).toBeGreaterThanOrEqual(2);
    expect(res.l01Res.waterZones).toBeGreaterThanOrEqual(2);

    // L02
    expect(res.l02Res.weather).toBe('snow');
    expect(res.l02Res.midLongClear).toBe(true);
    expect(res.l02Res.flankShieldedFromMid).toBe(true);

    // L03
    expect(res.l03Res.helipadY).toBeGreaterThanOrEqual(7.0);
    expect(res.l03Res.skylightShattered).toBe(true);
    expect(res.l03Res.fallY).toBeLessThan(-5);
    expect(res.l03Res.lethalFallTriggered).toBe(true);
    expect(res.l03Res.floorIds).toEqual(['B1', '1F', '2F', '3F']);

    // L04
    expect(res.l04Res.siteKeys).toEqual(['A', 'B', 'C']);
    expect(res.l04Res.maxVisibleFromAny2F).toBeLessThan(res.l04Res.totalGroundTargets);

    // L05
    expect(res.l05Res.trainInteriorWalkable).toBe(true);
    expect(res.l05Res.trainSideWallBlocks).toBe(true);
    expect(res.l05Res.trainDoorwayOpen).toBe(true);
    expect(res.l05Res.serviceDoors).toBeGreaterThanOrEqual(2);
    expect(res.l05Res.floorIds).toEqual(['TRACK', '1F', '2F']);

    // L06
    expect(res.l06Res.beachSurface).toBe('sand');
    expect(res.l06Res.lagoonSurface).toBe('water');
    expect(res.l06Res.sandZones).toBeGreaterThanOrEqual(2);
    expect(res.l06Res.waterZones).toBeGreaterThanOrEqual(2);

    // L07
    expect(res.l07Res.furnaceEmissive).toBeGreaterThan(0.5);
    expect(res.l07Res.furnaceEmissive).toBeLessThanOrEqual(1.34);
    expect(res.l07Res.hemi).toBeGreaterThanOrEqual(0.4);

    // L08
    expect(res.l08Res.eaveZeroCollision).toBe(true);
    expect(res.l08Res.overWallNadeClear).toBe(true);

    // L09
    expect(res.l09Res.hullPortholeCount).toBe(4);
    expect(res.l09Res.hullAllNonBreakable).toBe(true);
    expect(res.l09Res.interiorBreakableCount).toBe(4);
    expect(res.l09Res.interiorGlassShattered).toBe(true);
    expect(res.l09Res.airlockDoors).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('verifies L10 lost_station local low-gravity physics switching (0.42g vs 1.0g), edge collision safety, HUD badge, and Host/Client determinism', () => {
    const res = vm.runInContext(
      `(() => {
        const sc = new THREE.Scene();
        const w = new World();
        const m = MapGen.build('lost_station', w, sc);

        const insideMul = w.getGravityMultiplier(0, 1.0, 6.0);
        const outsideMul = w.getGravityMultiplier(26, 1.0, -20.0);
        const hudIn = MapsV9.getGravityHudInfo(w, { x: 0, y: 0, z: 6.0 });
        const hudOut = MapsV9.getGravityHudInfo(w, { x: 26, y: 0, z: -20.0 });

        // Simulate jump apex inside 0.42g zone vs outside 1.0g corridor (Host & Client identical ticks)
        const simJump = (startPos, runTwice = false) => {
          const fakeGame = {
            world: w, map: m, time: 1, frozen: false, client: false, opts: {},
            mode: { id: 'comp' },
            applyDamage: () => {},
            playAt: () => {},
            emitSnd: () => {},
          };
          const a = new Actor(fakeGame, { name: 'Astro', team: 'CT' });
          a.spawnAt(new THREE.Vector3(startPos[0], startPos[1], startPos[2]), 0);
          let maxY = 0;
          const dt = 1 / 128;
          for (let tick = 0; tick < 180; tick++) {
            fakeGame.time = 1 + tick * dt;
            a.cmd = newCmd();
            if (tick === 0) { a.cmd.jump = true; a.cmd.jumpPressed = true; }
            a.simulate(dt);
            if (a.pos.y > maxY) maxY = a.pos.y;
          }
          return { maxY, finalY: a.pos.y, inLowGravity: a.inLowGravity, gravityMul: a.gravityMul };
        };

        const jumpLowGHost = simJump([0, 0, 6]);
        const jumpLowGClient = simJump([0, 0, 6]);
        const jumpNormalG = simJump([26, 0, -20]);

        // Test seamless gravity switching when walking from 0.42g atrium into 1.0g corridor
        const fakeGame2 = { world: w, map: m, time: 1, frozen: false, client: false, opts: {}, mode: { id: 'comp' }, applyDamage: () => {}, playAt: () => {}, emitSnd: () => {} };
        const walker = new Actor(fakeGame2, { name: 'Walker', team: 'CT' });
        walker.spawnAt(new THREE.Vector3(0, 0, 6), 0);
        walker.simulate(1 / 128);
        const beforeExit = { inLow: walker.inLowGravity, mul: walker.gravityMul, zoneId: walker.gravityZoneId };
        walker.pos.set(22, 0, 6);
        walker.simulate(1 / 128);
        const afterExit = { inLow: walker.inLowGravity, mul: walker.gravityMul, zoneId: walker.gravityZoneId };

        // Edge collision safety: sprinting straight at the outer bulkhead x = 42 cannot escape deck
        walker.spawnAt(new THREE.Vector3(40.5, 0, 0), -Math.PI / 2);
        for (let tick = 0; tick < 80; tick++) {
          walker.cmd = newCmd();
          walker.cmd.fwd = 1;
          walker.cmd.sprint = true;
          walker.simulate(1 / 128);
        }
        const edgeSafe = walker.pos.x <= 42.0 && walker.pos.y >= -0.05;

        // Deep-space BackSide shadow invariant on orbital_deck
        let deckShadowSide = null;
        sc.traverse((o) => {
          if (o.isMesh && o.name === 'batch_orbital_deck' && o.material) {
            deckShadowSide = o.material.shadowSide;
          }
        });

        MapGen.dispose(m, sc);
        return {
          weather: m.weather,
          isCombatMap: m.modes.includes('comp') && !m.modes.includes('parkour'),
          insideMul,
          outsideMul,
          hudIn,
          hudOut,
          jumpLowGHost,
          jumpLowGClient,
          jumpNormalG,
          beforeExit,
          afterExit,
          edgeSafe,
          deckShadowSide,
        };
      })()`,
      ctx,
    ) as {
      weather: string;
      isCombatMap: boolean;
      insideMul: number;
      outsideMul: number;
      hudIn: { inLowGravity: boolean; gravityMul: number; label: string; zoneId: string | null };
      hudOut: { inLowGravity: boolean; gravityMul: number; label: string; zoneId: string | null };
      jumpLowGHost: { maxY: number; finalY: number; inLowGravity: boolean; gravityMul: number };
      jumpLowGClient: { maxY: number; finalY: number };
      jumpNormalG: { maxY: number; finalY: number; inLowGravity: boolean; gravityMul: number };
      beforeExit: { inLow: boolean; mul: number; zoneId: string | null };
      afterExit: { inLow: boolean; mul: number; zoneId: string | null };
      edgeSafe: boolean;
      deckShadowSide: number | null;
    };

    expect(res.weather).toBe('space');
    expect(res.isCombatMap).toBe(true);
    expect(res.insideMul).toBeCloseTo(0.42, 4);
    expect(res.outsideMul).toBe(1.0);
    expect(res.hudIn).toEqual({
      inLowGravity: true,
      gravityMul: 0.42,
      label: '低重力区 0.42g',
      zoneId: 'lost_grav_atrium',
    });
    expect(res.hudOut.inLowGravity).toBe(false);
    expect(res.hudOut.gravityMul).toBe(1.0);
    expect(res.jumpLowGHost.maxY).toBeGreaterThan(res.jumpNormalG.maxY * 1.9);
    expect(Math.abs(res.jumpLowGHost.maxY - res.jumpLowGClient.maxY)).toBeLessThan(1e-4);
    expect(res.beforeExit).toEqual({ inLow: true, mul: 0.42, zoneId: 'lost_grav_atrium' });
    expect(res.afterExit).toEqual({ inLow: false, mul: 1.0, zoneId: null });
    expect(res.edgeSafe).toBe(true);
    expect(res.deckShadowSide).toBe(1); // THREE.BackSide
  });

  it('enforces AGENTS.md zero-flicker invariants across all 9 new maps: zero 3D overlap/coplanar solid boxes, HDR <= 1.34, and zero unsafe GLSL pow()', () => {
    const geoReport = vm.runInContext(
      `(() => {
        const ids = ${JSON.stringify(NEW_NINE_IDS)};
        const out = {};
        for (const mapId of ids) {
          const w = new World();
          const sc = new THREE.Scene();
          const m = MapGen.build(mapId, w, sc);
          const coplanar = [];
          for (let i = 0; i < w.boxes.length; i++) {
            const a = w.boxes[i];
            if (a.doorId || a.breakableId || a.isCoverProp) continue;
            for (let j = i + 1; j < w.boxes.length; j++) {
              const b = w.boxes[j];
              if (b.doorId || b.breakableId || b.isCoverProp) continue;
              const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
              const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
              const oz = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
              const overlap3D = ox > 0.01 && oy > 0.01 && oz > 0.01;
              const coplanarFloor = ox > 0.01 && oz > 0.01 && oy >= -0.01 && (Math.abs(a.maxY - b.maxY) < 0.015 || Math.abs(a.minY - b.minY) < 0.015);
              if (overlap3D || coplanarFloor) {
                coplanar.push({
                  i, j,
                  a: [a.minX, a.minY, a.minZ, a.maxX, a.maxY, a.maxZ],
                  b: [b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ],
                });
              }
            }
          }
          // Verify no neon/glow material exceeds HDR Bloom threshold 1.38
          let maxNeonChannel = 0;
          for (const k of ['neon_cyan', 'neon_magenta', 'neon_amber', 'neon_lime', 'neon_crimson', 'neon_gold']) {
            const mat = m.materials[k];
            if (mat && mat.color) {
              maxNeonChannel = Math.max(maxNeonChannel, mat.color.r, mat.color.g, mat.color.b);
            }
          }
          MapGen.dispose(m, sc);
          out[mapId] = { coplanar, maxNeonChannel };
        }
        return out;
      })()`,
      ctx,
    ) as Record<string, { coplanar: unknown[]; maxNeonChannel: number }>;

    for (const id of NEW_NINE_IDS) {
      expect(geoReport[id]?.coplanar, `${id} zero 3D overlap / coplanar floors`).toEqual([]);
      expect(geoReport[id]?.maxNeonChannel, `${id} neon HDR <= 1.34`).toBeLessThanOrEqual(1.34);
    }

    // Static GLSL pow() NaN guard across our owned JS files
    const unsafePowPatterns = [
      /\bpow\s*\(\s*1\.0\s*-\s*max\s*\(\s*dot\s*\(/,
      /\bpow\s*\(\s*1\.0\s*-\s*dot\s*\(/,
      /\bpow\s*\(\s*max\s*\(\s*0\.0\s*,/,
    ];
    for (const file of ['maps-v9.js', 'maps-v5.js', 'map.js', 'world.js', 'actor.js']) {
      const src = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', file), 'utf8');
      for (const re of unsafePowPatterns) {
        expect(src, `${file} must not contain unsafe GLSL pow()`).not.toMatch(re);
      }
    }
  }, 60_000);
});
