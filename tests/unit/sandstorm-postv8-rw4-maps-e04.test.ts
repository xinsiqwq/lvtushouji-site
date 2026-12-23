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

function createFullMapsVm(): vm.Context {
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
    navigator: { userAgent: 'VitestSandstormRW4MapsE04' },
    location: {
      search: '',
      href: 'http://127.0.0.1:4179/sandstorm/index.html',
      origin: 'http://127.0.0.1:4179',
    },
    requestAnimationFrame: () => 0,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
    'lib/three.min.js',
    'js/core.js',
    'js/adaptive-gfx.js',
    'js/textures.js',
    'js/env-destruct-doors.js',
    'js/weather-presets.js',
    'js/world.js',
    'js/models.js',
    'js/map.js',
    'js/maps-v5.js',
    'js/maps-v9.js',
    'js/nav.js',
    'js/weapons.js',
    'js/effects.js',
    'js/actor.js',
  ];
  for (const rel of scripts) {
    let code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    // Expose generated vis list for read-only visible-mesh coplanar geometry inspection
    if (rel === 'js/map.js') {
      code = code.replace('const vis = [];', 'const vis = []; globalThis.__lastVis = vis;');
    }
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

describe('SANDSTORM Post-V8 RW4 — #25 L07 Pipes, #36 L03 Gaps, #37 E04 128Hz Recovery & #38 All-19-Map Audit', () => {
  let ctx: vm.Context;
  const auditSummary: Record<string, unknown> = {};

  beforeAll(() => {
    ctx = createFullMapsVm();
  }, 30_000);

  it('#25 L07 foundry_factory overhead pipes have 0.10m vertical separation and 0 m² visible coplanar overlap across all 9 new maps', () => {
    const res = vm.runInContext(
      `(() => {
        const ids = ${JSON.stringify(NEW_NINE_IDS)};
        const report = {};
        let l07PipeInfo = null;
        for (const mapId of ids) {
          const sc = new THREE.Scene();
          const w = new World();
          const m = MapGen.build(mapId, w, sc);
          const vis = (globalThis.__lastVis || []).slice();

          if (mapId === 'foundry_factory') {
            const xPipes = vis.filter((v) => v.mat === 'darkmetal' && v.y0 >= 5.5 && (v.x1 - v.x0) > 60);
            const zPipes = vis.filter((v) => v.mat === 'darkmetal' && v.y0 >= 5.5 && (v.z1 - v.z0) > 60);
            let minVertGap = Infinity;
            let totalOverlapArea = 0;
            for (const xp of xPipes) {
              for (const zp of zPipes) {
                const ox = Math.max(0, Math.min(xp.x1, zp.x1) - Math.max(xp.x0, zp.x0));
                const oz = Math.max(0, Math.min(xp.z1, zp.z1) - Math.max(xp.z0, zp.z0));
                const oy = Math.min(xp.y1, zp.y1) - Math.max(xp.y0, zp.y0);
                const vGap = Math.max(zp.y0 - xp.y1, xp.y0 - zp.y1);
                if (vGap < minVertGap) minVertGap = vGap;
                if (oy >= -0.015) totalOverlapArea += ox * oz;
              }
            }
            const furnaceMat = m.materials.furnace_glow;
            l07PipeInfo = {
              xPipeCount: xPipes.length,
              zPipeCount: zPipes.length,
              xPipeY: xPipes.map((p) => [p.y0, p.y1]),
              zPipeY: zPipes.map((p) => [p.y0, p.y1]),
              minVertGap: Math.round(minVertGap * 1000) / 1000,
              overlapAreaM2: Math.round(totalOverlapArea * 10000) / 10000,
              furnaceEmissive: furnaceMat ? furnaceMat.emissiveIntensity : -1,
            };
          }

          // Audit ALL visible vis/decor meshes in maps-v9.js (excluding shared map.js car() helper composite props)
          const overlaps = [];
          let overlapAreaM2 = 0;
          const isCarComposite = (v) =>
            mapId === 'abandoned_mall' &&
            v.y0 >= 0.25 && v.y1 <= 1.50 &&
            v.z0 >= 32.0 && v.z1 <= 34.0 &&
            (v.mat === 'paint' || v.mat === 'darkmetal' || v.mat === 'glass');

          for (let i = 0; i < vis.length; i++) {
            const a = vis[i];
            if (isCarComposite(a)) continue;
            for (let j = i + 1; j < vis.length; j++) {
              const b = vis[j];
              if (isCarComposite(b)) continue;
              const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
              const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
              const oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
              const overlap3D = ox > 0.01 && oy > 0.01 && oz > 0.01;
              const coplanarY = ox > 0.01 && oz > 0.01 && oy > -0.01 && (Math.abs(a.y1 - b.y1) < 0.015 || Math.abs(a.y0 - b.y0) < 0.015);
              if (overlap3D || coplanarY) {
                overlapAreaM2 += Math.max(0, ox) * Math.max(0, oz);
                overlaps.push({
                  i, j, amat: a.mat, bmat: b.mat,
                  a: [a.x0, a.y0, a.z0, a.x1, a.y1, a.z1],
                  b: [b.x0, b.y0, b.z0, b.x1, b.y1, b.z1],
                });
              }
            }
          }
          report[mapId] = { visCount: vis.length, overlapCount: overlaps.length, overlapAreaM2, overlaps };
          MapGen.dispose(m, sc);
        }
        return { l07PipeInfo, report };
      })()`,
      ctx,
    ) as {
      l07PipeInfo: {
        xPipeCount: number;
        zPipeCount: number;
        xPipeY: number[][];
        zPipeY: number[][];
        minVertGap: number;
        overlapAreaM2: number;
        furnaceEmissive: number;
      };
      report: Record<string, { visCount: number; overlapCount: number; overlapAreaM2: number; overlaps: unknown[] }>;
    };

    expect(res.l07PipeInfo.xPipeCount).toBe(2);
    expect(res.l07PipeInfo.zPipeCount).toBe(2);
    expect(res.l07PipeInfo.minVertGap).toBeGreaterThanOrEqual(0.1);
    expect(res.l07PipeInfo.overlapAreaM2).toBe(0);
    expect(res.l07PipeInfo.furnaceEmissive).toBeLessThanOrEqual(1.34);

    for (const id of NEW_NINE_IDS) {
      expect(res.report[id].overlapCount, `${id} zero visible vis/decor overlaps`).toBe(0);
      expect(res.report[id].overlapAreaM2, `${id} zero visible overlap area`).toBe(0);
    }

    auditSummary.finding25_L07 = res.l07PipeInfo;
  }, 30_000);

  it('#36 L03 skyline 2F & 3F support columns strictly satisfy >= 0.02m gap under slabs with zero duplicate map alias', () => {
    const res = vm.runInContext(
      `(() => {
        const sc = new THREE.Scene();
        const w = new World();
        const m = MapGen.build('skyline', w, sc);

        // Identify west & east 2F floor slabs (y0 = 3.85, y1 = 4.20)
        const slabs2F = w.boxes.filter((b) => Math.abs(b.minY - 3.85) < 0.005 && Math.abs(b.maxY - 4.2) < 0.005 && (b.maxX - b.minX) >= 15);
        // Identify all 8 2F support columns underneath those slabs
        const cols2F = w.boxes.filter((b) =>
          Math.abs(b.minY) < 0.005 &&
          b.maxY >= 3.7 && b.maxY <= 3.9 &&
          (b.maxX - b.minX) <= 2.0 &&
          (b.maxZ - b.minZ) <= 2.0 &&
          slabs2F.some((s) => b.minX >= s.minX - 0.1 && b.maxX <= s.maxX + 0.1 && b.minZ >= s.minZ - 0.1 && b.maxZ <= s.maxZ + 0.1)
        );
        const gaps2F = cols2F.map((c) => {
          const slab = slabs2F.find((s) => c.minX >= s.minX - 0.1 && c.maxX <= s.maxX + 0.1 && c.minZ >= s.minZ - 0.1 && c.maxZ <= s.maxZ + 0.1);
          return Math.round((slab.minY - c.maxY) * 1000) / 1000;
        });

        // Identify 3F helipad slabs (y0 = 7.05, y1 = 7.40) and 3F support columns
        const slabs3F = w.boxes.filter((b) => Math.abs(b.minY - 7.05) < 0.005 && Math.abs(b.maxY - 7.4) < 0.005);
        const cols3F = w.boxes.filter((b) =>
          Math.abs(b.minY) < 0.005 &&
          b.maxY >= 6.9 && b.maxY <= 7.1 &&
          (b.maxX - b.minX) <= 2.0
        );
        const gaps3F = cols3F.map((c) => Math.round((7.05 - c.maxY) * 1000) / 1000);

        const skylightBreakable = w.breakables.filter((br) => br.id && br.id.includes('skylight')).length;
        const floorIds = m.radarFloors.map((f) => f.id);
        const aliasRejected = !MapsV9.isValidMapId('skyline_crisis');
        const skylineCount = MapGen.MAPS.filter((x) => x.id === 'skyline').length;

        MapGen.dispose(m, sc);
        return {
          slabs2FCount: slabs2F.length,
          cols2FCount: cols2F.length,
          minGap2F: Math.min(...gaps2F),
          gaps2F,
          slabs3FCount: slabs3F.length,
          cols3FCount: cols3F.length,
          minGap3F: Math.min(...gaps3F),
          gaps3F,
          helipadY: m.points.helipad_3f.y,
          skylightBreakable,
          fallY: m.fallY,
          floorIds,
          aliasRejected,
          skylineCount,
        };
      })()`,
      ctx,
    ) as {
      slabs2FCount: number;
      cols2FCount: number;
      minGap2F: number;
      gaps2F: number[];
      slabs3FCount: number;
      cols3FCount: number;
      minGap3F: number;
      gaps3F: number[];
      helipadY: number;
      skylightBreakable: number;
      fallY: number;
      floorIds: string[];
      aliasRejected: boolean;
      skylineCount: number;
    };

    expect(res.slabs2FCount).toBe(2);
    expect(res.cols2FCount).toBe(8);
    expect(res.minGap2F).toBeGreaterThanOrEqual(0.02);
    expect(res.minGap2F).toBeCloseTo(0.03, 3);
    expect(res.cols3FCount).toBe(6);
    expect(res.minGap3F).toBeGreaterThanOrEqual(0.02);
    expect(res.helipadY).toBeGreaterThanOrEqual(7.0);
    expect(res.skylightBreakable).toBe(2);
    expect(res.fallY).toBeLessThan(-5);
    expect(res.floorIds).toEqual(['B1', '1F', '2F', '3F']);
    expect(res.aliasRejected).toBe(true);
    expect(res.skylineCount).toBe(1);

    auditSummary.finding36_L03 = {
      cols2FCount: res.cols2FCount,
      minGap2F_m: res.minGap2F,
      cols3FCount: res.cols3FCount,
      minGap3F_m: res.minGap3F,
      floorIds: res.floorIds,
    };
  }, 30_000);

  it('#37 E04 recovers cleanly from T3 -> T0 at stable 100 FPS with real 128Hz alternating 1/2 substeps, while genuine stalls still degrade', () => {
    const res = vm.runInContext(
      `(() => {
        AdaptiveGfx.reset({ resetConfig: true });
        const tickHz = Math.round(1 / TICK); // 128
        let acc = 0;

        // Helper mimicking main.js:advance(elapsed) + AdaptiveGfx.tick(frameMs, steps, { dtSec, tickHz })
        const runFrames = (count, frameMs, extraBacklog = 0) => {
          let oneStep = 0;
          let twoStep = 0;
          let multiStep = 0;
          const dt = Math.min(frameMs / 1000, 0.25);
          for (let i = 0; i < count; i++) {
            acc += dt;
            const steps = Math.floor((acc + 1e-10) / TICK) + extraBacklog;
            acc = Math.max(0, acc - Math.floor((acc + 1e-10) / TICK) * TICK);
            if (steps === 1) oneStep++;
            else if (steps === 2) twoStep++;
            else if (steps >= 3) multiStep++;
            AdaptiveGfx.tick(frameMs, steps, { dtSec: dt, tickHz });
          }
          return { oneStep, twoStep, multiStep, state: AdaptiveGfx.getState() };
        };

        // 1. Degrade all the way to T3 via real 40ms (~5 substeps/frame) stalls (7.2s total)
        const stallPhase = runFrames(180, 40.0);
        const degradedTier = stallPhase.state.tier;

        // 2. Deadband hysteresis check: 4.0s at 17ms (~58.8 FPS, 2-3 steps, between 13.5ms and 22ms) -> stays at T3
        const deadbandPhase = runFrames(235, 17.0);
        const deadbandTier = deadbandPhase.state.tier;

        // 3. Sustained 100 FPS (10ms/frame) with REAL 128Hz accumulator (alternating 1 and 2 substeps!)
        // 4.5s (< 6.0s recoveryWaitSec) -> must NOT prematurely recover
        const recEarly = runFrames(450, 10.0);
        // +2.0s (total 6.5s >= 6.0s) -> T3 -> T2
        const recToT2 = runFrames(200, 10.0);
        // +6.2s -> T2 -> T1
        const recToT1 = runFrames(620, 10.0);
        // +6.2s -> T1 -> T0
        const recToT0 = runFrames(620, 10.0);

        // 4. Genuine backlog at 100 FPS (e.g. extraBacklog = 2 -> 3-4 steps/frame) blocks recovery & degrades
        runFrames(70, 40.0); // back to T1
        const beforeBacklogTier = AdaptiveGfx.getState().tier;
        const backlogHold = runFrames(700, 10.0, 1); // 2-3 steps -> backlogSteps=1 on 3-step frames, blocks recovery!
        const afterBacklogHoldTier = backlogHold.state.tier;

        // 5. Disable toggle immediately resets to T0 and resists 40ms/5-step stalls
        AdaptiveGfx.setEnabled(false);
        const disabledImmediate = AdaptiveGfx.getState().tier;
        const disabledStall = runFrames(100, 40.0);

        return {
          tickHz,
          degradedTier,
          stallMultiStepFrames: stallPhase.multiStep,
          deadbandTier,
          recEarlyTier: recEarly.state.tier,
          recToT2Tier: recToT2.state.tier,
          recToT1Tier: recToT1.state.tier,
          recToT0Tier: recToT0.state.tier,
          oneStepFramesAt100Fps: recEarly.oneStep + recToT2.oneStep + recToT1.oneStep + recToT0.oneStep,
          twoStepFramesAt100Fps: recEarly.twoStep + recToT2.twoStep + recToT1.twoStep + recToT0.twoStep,
          backlogStepsLastAt100Fps: recToT0.state.backlogStepsLast,
          expectedStepsLastAt100Fps: recToT0.state.expectedStepsLast,
          beforeBacklogTier,
          afterBacklogHoldTier,
          disabledImmediate,
          disabledAfterStallTier: disabledStall.state.tier,
        };
      })()`,
      ctx,
    ) as {
      tickHz: number;
      degradedTier: number;
      stallMultiStepFrames: number;
      deadbandTier: number;
      recEarlyTier: number;
      recToT2Tier: number;
      recToT1Tier: number;
      recToT0Tier: number;
      oneStepFramesAt100Fps: number;
      twoStepFramesAt100Fps: number;
      backlogStepsLastAt100Fps: number;
      expectedStepsLastAt100Fps: number;
      beforeBacklogTier: number;
      afterBacklogHoldTier: number;
      disabledImmediate: number;
      disabledAfterStallTier: number;
    };

    expect(res.tickHz).toBe(128);
    expect(res.degradedTier).toBe(3);
    expect(res.stallMultiStepFrames).toBeGreaterThan(150);
    expect(res.deadbandTier).toBe(3);
    expect(res.twoStepFramesAt100Fps).toBeGreaterThan(400);
    expect(res.oneStepFramesAt100Fps).toBeGreaterThan(1000);
    expect(res.expectedStepsLastAt100Fps).toBe(2);
    expect(res.backlogStepsLastAt100Fps).toBe(0);
    expect(res.recEarlyTier).toBe(3);
    expect(res.recToT2Tier).toBe(2);
    expect(res.recToT1Tier).toBe(1);
    expect(res.recToT0Tier).toBe(0);
    expect(res.beforeBacklogTier).toBeGreaterThanOrEqual(1);
    expect(res.afterBacklogHoldTier).toBeGreaterThanOrEqual(res.beforeBacklogTier);
    expect(res.disabledImmediate).toBe(0);
    expect(res.disabledAfterStallTier).toBe(0);

    auditSummary.finding37_E04 = res;
  }, 30_000);

  it('#38 audits ALL 19 registered maps: zero duplicate aliases, GPU geometry/material dispose counts, exhaustive CT x T spawn sightlines, and bot traversal', () => {
    const res = vm.runInContext(
      `(() => {
        const allIds = MapGen.MAPS.map((m) => m.id);
        const uniqueIds = new Set(allIds).size;
        const perMap = [];

        for (const mapId of allIds) {
          const sc = new THREE.Scene();
          const w = new World();
          const m = MapGen.build(mapId, w, sc);

          // 1. Exhaustive CT x T spawn sightlines at eye height 1.62m
          const ctSpawns = (m.spawns && m.spawns.CT) || [];
          const tSpawns = (m.spawns && m.spawns.T) || [];
          let spawnSightlines = 0;
          for (const ct of ctSpawns) {
            for (const t of tSpawns) {
              if (w.clear(ct.x, ct.y + 1.62, ct.z, t.x, t.y + 1.62, t.z)) {
                spawnSightlines++;
              }
            }
          }

          // 2. NavGrid & actual Actor step-by-step bot traversal check (zero stuck bots)
          const nav = new NavGrid(w);
          const pts = m.points ? Object.values(m.points).filter((p) => p && p.isVector3) : [];
          nav.build([...ctSpawns, ...tSpawns, ...pts], m);
          let botStuck = false;
          let botWaypointsReached = 0;
          if (ctSpawns.length > 0 && pts.length > 0) {
            const start = ctSpawns[0];
            const targets = [];
            if (m.points && m.points.mid) targets.push(m.points.mid);
            if (m.sites && m.sites.A && m.sites.A.center) targets.push(m.sites.A.center);
            if (targets.length === 0) targets.push(pts[Math.min(1, pts.length - 1)]);

            const fakeGame = {
              world: w, map: m, time: 1, frozen: false, client: false, opts: {},
              mode: { id: 'comp' },
              applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
            };
            const bot = new Actor(fakeGame, { name: 'AuditBot', team: 'CT' });
            bot.spawnAt(start.clone(), 0);
            for (const tgt of targets) {
              const path = nav.findPath(bot.pos, tgt);
              if (path && path.length > 0) {
                const startDist = bot.pos.distanceTo(tgt);
                let idx = 0;
                const dt = 1 / 64;
                for (let step = 0; step < 96 && idx < path.length; step++) {
                  fakeGame.time += dt;
                  const wp = path[idx];
                  const dx = wp.x - bot.pos.x;
                  const dz = wp.z - bot.pos.z;
                  if (Math.hypot(dx, dz) < 0.75) { idx++; continue; }
                  bot.yaw = Math.atan2(-dx, -dz);
                  bot.cmd = newCmd();
                  bot.cmd.fwd = 1;
                  bot.cmd.sprint = true;
                  bot.simulate(dt);
                }
                const endDist = bot.pos.distanceTo(tgt);
                if (startDist > 2.0 && endDist < startDist - 0.5) botWaypointsReached++;
                else if (startDist <= 2.0) botWaypointsReached++;
                else botStuck = true;
              }
            }
          }

          // 3. Hook GPU geometry & material dispose() counts
          const seenGeos = new Set();
          const seenMats = new Set();
          let disposedGeos = 0;
          let disposedMats = 0;
          if (m.group && typeof m.group.traverse === 'function') {
            m.group.traverse((obj) => {
              if (obj.geometry && !seenGeos.has(obj.geometry)) {
                seenGeos.add(obj.geometry);
                const origG = obj.geometry.dispose.bind(obj.geometry);
                obj.geometry.dispose = () => { disposedGeos++; return origG(); };
              }
              const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
              for (const mat of mats) {
                if (mat && typeof mat.dispose === 'function' && !seenMats.has(mat)) {
                  seenMats.add(mat);
                  const origM = mat.dispose.bind(mat);
                  mat.dispose = () => { disposedMats++; return origM(); };
                }
              }
            });
          }

          const radarOk = !!(m.radar && m.radar.width > 0 && m.minimap && m.minimap.size === 96);
          const hasLighting = !!(m.lighting && typeof m.lighting.sun === 'number');

          MapGen.dispose(m, sc);
          const leakedChildren = sc.children.length;

          perMap.push({
            id: mapId,
            ctSpawns: ctSpawns.length,
            tSpawns: tSpawns.length,
            spawnPairsChecked: ctSpawns.length * tSpawns.length,
            spawnSightlines,
            radarOk,
            hasLighting,
            botStuck,
            botWaypointsReached,
            disposedGeos,
            disposedMats,
            leakedChildren,
          });
        }

        return { totalMaps: allIds.length, uniqueIds, allIds, perMap };
      })()`,
      ctx,
    ) as {
      totalMaps: number;
      uniqueIds: number;
      allIds: string[];
      perMap: Array<{
        id: string;
        ctSpawns: number;
        tSpawns: number;
        spawnPairsChecked: number;
        spawnSightlines: number;
        radarOk: boolean;
        hasLighting: boolean;
        botStuck: boolean;
        botWaypointsReached: number;
        disposedGeos: number;
        disposedMats: number;
        leakedChildren: number;
      }>;
    };

    expect(res.totalMaps).toBe(19);
    expect(res.uniqueIds).toBe(19);

    const l01Set = new Set<string>(L01_TO_L10_IDS);
    for (const r of res.perMap) {
      expect(r.radarOk, `${r.id} valid radar`).toBe(true);
      expect(r.hasLighting, `${r.id} valid lighting`).toBe(true);
      expect(r.disposedGeos, `${r.id} GPU geometries disposed`).toBeGreaterThan(0);
      expect(r.disposedMats, `${r.id} GPU materials disposed`).toBeGreaterThan(0);
      expect(r.leakedChildren, `${r.id} zero leaked scene children`).toBe(0);
      expect(r.botStuck, `${r.id} zero stuck bots`).toBe(false);
      if (l01Set.has(r.id)) {
        expect(r.spawnSightlines, `${r.id} L01-L10 strictly 0 CT x T spawn sightlines`).toBe(0);
        expect(r.spawnPairsChecked, `${r.id} checked all CT x T pairs`).toBeGreaterThanOrEqual(64);
      }
    }

    auditSummary.all19Maps = res.perMap.map((r) => ({
      id: r.id,
      spawnPairs: r.spawnPairsChecked,
      sightlines: r.spawnSightlines,
      disposedGeos: r.disposedGeos,
      disposedMats: r.disposedMats,
      leakedChildren: r.leakedChildren,
      botStuck: r.botStuck,
    }));
  }, 90_000);

  it('#38 measures real 128Hz Actor.simulate() travel timing across L01–L10, independent Host/Guest reconnect parity, L10 dual-instance 0.42g sync, and L01–L09 concept checks', () => {
    const res = vm.runInContext(
      `(() => {
        const lIds = ${JSON.stringify(L01_TO_L10_IDS)};

        // Real 128Hz physics runner along a NavGrid path (NOT straight-line distance estimate!)
        const simRunSec = (w, m, nav, fromPos, toPos, siteKey = null, maxSec = 25) => {
          const path = nav.findPath(fromPos, toPos);
          if (!path || path.length === 0) return -1;
          const fakeGame = {
            world: w, map: m, time: 1, frozen: false, client: false, opts: {},
            mode: { id: 'comp' },
            applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
          };
          const a = new Actor(fakeGame, { name: 'Runner', team: 'CT' });
          a.spawnAt(fromPos.clone(), 0);
          a.slot = 'knife'; // knife slot (standard fastest sprint benchmark)
          const dt = 1 / 128;
          let wpIdx = 0;
          const maxTicks = Math.ceil(maxSec * 128);
          for (let t = 0; t < maxTicks; t++) {
            fakeGame.time = 1 + t * dt;
            while (wpIdx < path.length) {
              const wp = path[wpIdx];
              const horiz = Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z);
              if (horiz < 0.9 && Math.abs(wp.y - a.pos.y) < 1.6) wpIdx++;
              else break;
            }
            if (wpIdx >= path.length || a.pos.distanceTo(toPos) < 2.6) {
              return Math.round(t * dt * 100) / 100;
            }
            const target = path[wpIdx];
            const dx = target.x - a.pos.x;
            const dz = target.z - a.pos.z;
            a.yaw = Math.atan2(-dx, -dz);
            a.cmd = newCmd();
            a.cmd.fwd = 1;
            a.cmd.sprint = true;
            a.simulate(dt);
          }
          return -1;
        };

        const travelTimings = [];
        for (const mapId of lIds) {
          const sc = new THREE.Scene();
          const w = new World();
          const m = MapGen.build(mapId, w, sc);
          Effects.init(sc, w);
          const nav = new NavGrid(w);
          nav.build([...m.spawns.CT, ...m.spawns.T, ...Object.values(m.points)], m);
          const ct0 = m.spawns.CT[0];
          const t0 = m.spawns.T[0];

          const ctMidSec = simRunSec(w, m, nav, ct0, m.points.mid);
          const tMidSec = simRunSec(w, m, nav, t0, m.points.mid);
          const ctASec = simRunSec(w, m, nav, ct0, m.sites.A.center, 'A');
          const tASec = simRunSec(w, m, nav, t0, m.sites.A.center, 'A');
          const ctBSec = simRunSec(w, m, nav, ct0, m.sites.B.center, 'B');
          const tBSec = simRunSec(w, m, nav, t0, m.sites.B.center, 'B');
          const retakeABSec = mapId === 'island_resort'
            ? simRunSec(w, m, nav, m.sites.A.center, m.sites.B.center, 'B')
            : null;
          const serviceRotateSec = mapId === 'subway_station' && m.points.service_w && m.points.service_e
            ? simRunSec(w, m, nav, m.points.service_w, m.points.service_e)
            : null;

          travelTimings.push({
            id: mapId,
            ctMidSec, tMidSec, ctASec, tASec, ctBSec, tBSec,
            ...(retakeABSec !== null ? { retakeABSec } : {}),
            ...(serviceRotateSec !== null ? { serviceRotateSec } : {}),
          });
          MapGen.dispose(m, sc);
        }

        // Independent fresh client reconnect test (Host World #1 -> Snapshot -> Brand-New Guest World #2)
        // Test on L09 abyssal_base (has both breakable interior glass & airlock doors) + L03 skyline (breakables + doors + microProps)
        const testIndependentReconnect = (mapId, breakableCrackId, breakableShatterId) => {
          const hostSc = new THREE.Scene();
          const hostW = new World();
          const hostM = MapGen.build(mapId, hostW, hostSc);

          const guestSc = new THREE.Scene();
          const guestW = new World();
          const guestM = MapGen.build(mapId, guestW, guestSc);

          // Host cracks glass #1 to st=1 (15 dmg on 35-40hp glass) and shatters glass #2 to st=2
          const crackRes = hostW.damageBreakable(breakableCrackId, 15);
          const shatterRes = hostW.damageBreakable(breakableShatterId, 120);
          // Host opens first door
          let doorToggledId = null;
          if (hostW.doors && hostW.doors.length > 0 && hostW.toggleDoor) {
            doorToggledId = hostW.doors[0].id;
            hostW.toggleDoor(doorToggledId, 1);
          }

          const brSnap = hostW.getBreakableStates();
          const doorSnap = hostW.getDoorStates();

          // Apply to completely independent fresh Guest World instance
          guestW.syncBreakableStages(brSnap, false, false);
          guestW.applyDoorStates(doorSnap);

          const hostBr1 = hostW.breakables.find((b) => b.id === breakableCrackId);
          const guestBr1 = guestW.breakables.find((b) => b.id === breakableCrackId);
          const hostBr2 = hostW.breakables.find((b) => b.id === breakableShatterId);
          const guestBr2 = guestW.breakables.find((b) => b.id === breakableShatterId);
          const hostDoor = doorToggledId ? hostW.doors.find((d) => d.id === doorToggledId) : null;
          const guestDoor = doorToggledId ? guestW.doors.find((d) => d.id === doorToggledId) : null;

          const out = {
            mapId,
            distinctWorlds: hostW !== guestW,
            crackHostStage: hostBr1 ? hostBr1.stage : -1,
            crackGuestStage: guestBr1 ? guestBr1.stage : -1,
            crackGuestStillSolid: !!(guestBr1 && !guestBr1.broken && guestBr1.box && !guestBr1.box.disabled),
            shatterHostBroken: !!(hostBr2 && hostBr2.broken),
            shatterGuestBroken: !!(guestBr2 && guestBr2.broken),
            doorMatch: !!(hostDoor && guestDoor && hostDoor.targetOpen === guestDoor.targetOpen && hostDoor.rev === guestDoor.rev),
          };
          MapGen.dispose(hostM, hostSc);
          MapGen.dispose(guestM, guestSc);
          return out;
        };

        const reconnectL09 = testIndependentReconnect('abyssal_base', 'abyss_int_glass_w', 'abyss_int_glass_e');
        const reconnectL03 = testIndependentReconnect('skyline', 'skyline_glass_a1', 'skyline_heli_skylight_1');

        // L10 lost_station: Independent Host (client=false) AND Independent Guest (client=true) 0.42g sync & boundary collision
        const simL10Instance = (isClient) => {
          const sc = new THREE.Scene();
          const w = new World();
          const m = MapGen.build('lost_station', w, sc);
          Effects.init(sc, w);
          const fakeGame = {
            world: w, map: m, time: 1, frozen: false, client: isClient, opts: {},
            mode: { id: 'comp' },
            applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
          };
          const a = new Actor(fakeGame, { name: isClient ? 'Guest' : 'Host', team: 'CT' });
          a.spawnAt(new THREE.Vector3(0, 0, 6), 0);
          let maxYLowG = 0;
          const dt = 1 / 128;
          for (let t = 0; t < 180; t++) {
            fakeGame.time = 1 + t * dt;
            a.cmd = newCmd();
            if (t === 0) { a.cmd.jump = true; a.cmd.jumpPressed = true; }
            a.simulate(dt);
            if (a.pos.y > maxYLowG) maxYLowG = a.pos.y;
          }
          const inZoneState = { inLow: a.inLowGravity, mul: a.gravityMul, zoneId: a.gravityZoneId };
          // Walk out into 1.0g corridor
          a.pos.set(22, 0, 6);
          a.simulate(dt);
          const outZoneState = { inLow: a.inLowGravity, mul: a.gravityMul, zoneId: a.gravityZoneId };
          // Sprint into outer bulkhead x=42
          a.spawnAt(new THREE.Vector3(40.5, 0, 0), -Math.PI / 2);
          for (let t = 0; t < 80; t++) {
            a.cmd = newCmd();
            a.cmd.fwd = 1;
            a.cmd.sprint = true;
            a.simulate(dt);
          }
          const boundarySafe = a.pos.x <= 42.0 && a.pos.y >= -0.05;
          MapGen.dispose(m, sc);
          return { isClient, maxYLowG: Math.round(maxYLowG * 10000) / 10000, inZoneState, outZoneState, boundarySafe };
        };
        const l10Host = simL10Instance(false);
        const l10Guest = simL10Instance(true);

        // L04 abandoned_mall multi-angle anti-lockdown sweep (8 high-ground 2F vantages vs 6 ground targets)
        const sc04 = new THREE.Scene(), w04 = new World(), m04 = MapGen.build('abandoned_mall', w04, sc04);
        const l04Targets = [
          new THREE.Vector3(-27, 1.4, -18), new THREE.Vector3(27, 1.4, -18),
          new THREE.Vector3(-28, 1.4, 18), new THREE.Vector3(28, 1.4, 18),
          new THREE.Vector3(0, 1.4, -26), new THREE.Vector3(0, 1.4, 26),
        ];
        const l04Vantages = [
          new THREE.Vector3(0, 5.42, -16), new THREE.Vector3(0, 5.42, 16),
          new THREE.Vector3(-16, 5.42, 0), new THREE.Vector3(16, 5.42, 0),
          new THREE.Vector3(-14, 5.42, -14), new THREE.Vector3(14, 5.42, -14),
          new THREE.Vector3(-14, 5.42, 14), new THREE.Vector3(14, 5.42, 14),
        ];
        let l04MaxVisible = 0;
        for (const vp of l04Vantages) {
          let visCnt = 0;
          for (const tgt of l04Targets) {
            if (w04.clear(vp.x, vp.y, vp.z, tgt.x, tgt.y, tgt.z)) visCnt++;
          }
          if (visCnt > l04MaxVisible) l04MaxVisible = visCnt;
        }
        MapGen.dispose(m04, sc04);

        // L08 ancient_courtyard: real parabolic grenade arc over courtyard wall & non-colliding decorative eaves
        const sc08 = new THREE.Scene(), w08 = new World(), m08 = MapGen.build('ancient_courtyard', w08, sc08);
        let arcClear = true;
        const g = 9.81;
        let prev = new THREE.Vector3(-22, 1.5, -8);
        const vx = 14.0, vy = 9.5;
        for (let step = 1; step <= 18; step++) {
          const t = step * 0.08;
          const cur = new THREE.Vector3(-22 + vx * t, 1.5 + vy * t - 0.5 * g * t * t, -8);
          if (cur.y < 0.2) break;
          if (!w08.clear(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z)) { arcClear = false; break; }
          prev = cur;
        }
        const l08EavesClear = !w08.pointSolid(-12.0, 3.85, -10.0) && !w08.pointSolid(12.0, 3.85, -10.0);
        MapGen.dispose(m08, sc08);

        // L09 abyssal_base: transparent glass/porthole overdraw count check
        const sc09 = new THREE.Scene(), w09 = new World(), m09 = MapGen.build('abyssal_base', w09, sc09);
        const l09HullPortholes = w09.boxes.filter((b) => b.hullViewport === true).length;
        const l09BreakableGlass = w09.breakables.filter((br) => br.kind === 'glass').length;
        let l09TransparentMeshes = 0;
        sc09.traverse((o) => {
          if (o.isMesh && o.material && o.material.transparent) l09TransparentMeshes++;
        });
        MapGen.dispose(m09, sc09);

        // L01 wet reflection silhouette + L02 symmetric snow fog check
        const sc01 = new THREE.Scene(), w01 = new World(), m01 = MapGen.build('neon_harbor', w01, sc01);
        const l01Concept = {
          hemi: m01.lighting.hemi,
          waterZones: w01.surfaceZones.filter((z) => z.surface === 'water').length,
          openRoutes: [
            w01.clear(-12, 1.2, -15.5, -4, 1.2, -15.5),
            w01.clear(-12, 1.2, 0.0, -4, 1.2, 0.0),
            w01.clear(-12, 1.2, 15.5, -4, 1.2, 15.5),
          ].filter(Boolean).length,
        };
        MapGen.dispose(m01, sc01);

        const sc02 = new THREE.Scene(), w02 = new World(), m02 = MapGen.build('polar_outpost', w02, sc02);
        const l02Concept = {
          weather: m02.weather,
          fogDensity: m02.lighting.fogDensity,
          flankOccluded: !w02.clear(0, 1.62, -14, -30, 1.62, -14) && !w02.clear(0, 1.62, 14, -30, 1.62, 14),
        };
        MapGen.dispose(m02, sc02);

        return {
          travelTimings,
          reconnectL09,
          reconnectL03,
          l10Host,
          l10Guest,
          l04AntiLockdown: { maxVisibleFromAny2F: l04MaxVisible, totalGroundTargets: l04Targets.length, vantagesTested: l04Vantages.length },
          l08Concept: { arcClear, l08EavesClear },
          l09Concept: { l09HullPortholes, l09BreakableGlass, l09TransparentMeshes },
          l01Concept,
          l02Concept,
        };
      })()`,
      ctx,
    ) as {
      travelTimings: Array<{
        id: string;
        ctMidSec: number;
        tMidSec: number;
        ctASec: number;
        tASec: number;
        ctBSec: number;
        tBSec: number;
        retakeABSec?: number;
        serviceRotateSec?: number;
      }>;
      reconnectL09: {
        distinctWorlds: boolean;
        crackHostStage: number;
        crackGuestStage: number;
        crackGuestStillSolid: boolean;
        shatterHostBroken: boolean;
        shatterGuestBroken: boolean;
        doorMatch: boolean;
      };
      reconnectL03: {
        distinctWorlds: boolean;
        crackHostStage: number;
        crackGuestStage: number;
        crackGuestStillSolid: boolean;
        shatterHostBroken: boolean;
        shatterGuestBroken: boolean;
        doorMatch: boolean;
      };
      l10Host: { isClient: boolean; maxYLowG: number; inZoneState: { inLow: boolean; mul: number }; outZoneState: { inLow: boolean; mul: number }; boundarySafe: boolean };
      l10Guest: { isClient: boolean; maxYLowG: number; inZoneState: { inLow: boolean; mul: number }; outZoneState: { inLow: boolean; mul: number }; boundarySafe: boolean };
      l04AntiLockdown: { maxVisibleFromAny2F: number; totalGroundTargets: number; vantagesTested: number };
      l08Concept: { arcClear: boolean; l08EavesClear: boolean };
      l09Concept: { l09HullPortholes: number; l09BreakableGlass: number; l09TransparentMeshes: number };
      l01Concept: { hemi: number; waterZones: number; openRoutes: number };
      l02Concept: { weather: string; fogDensity: number; flankOccluded: boolean };
    };

    // Real simulated travel timings across all 10 L01-L10 maps
    expect(res.travelTimings).toHaveLength(10);
    for (const t of res.travelTimings) {
      expect(t.ctMidSec, `${t.id} real CT->mid`).toBeGreaterThan(2.0);
      expect(t.ctMidSec, `${t.id} real CT->mid cap`).toBeLessThan(18.0);
      expect(t.tMidSec, `${t.id} real T->mid`).toBeGreaterThan(2.0);
      expect(t.tMidSec, `${t.id} real T->mid cap`).toBeLessThan(18.0);
      expect(t.ctASec, `${t.id} real CT->A`).toBeGreaterThan(1.0);
      expect(t.tASec, `${t.id} real T->A`).toBeGreaterThan(3.0);
      expect(t.ctBSec, `${t.id} real CT->B`).toBeGreaterThan(1.0);
      expect(t.tBSec, `${t.id} real T->B`).toBeGreaterThan(3.0);
    }
    const island = res.travelTimings.find((t) => t.id === 'island_resort')!;
    expect(island.retakeABSec).toBeGreaterThan(4.0);
    expect(island.retakeABSec).toBeLessThan(13.0);

    // Independent fresh client reconnect parity (st=1 cracked AND st=2 shattered + door)
    expect(res.reconnectL09.distinctWorlds).toBe(true);
    expect(res.reconnectL09.crackHostStage).toBe(1);
    expect(res.reconnectL09.crackGuestStage).toBe(1);
    expect(res.reconnectL09.crackGuestStillSolid).toBe(true);
    expect(res.reconnectL09.shatterHostBroken).toBe(true);
    expect(res.reconnectL09.shatterGuestBroken).toBe(true);
    expect(res.reconnectL09.doorMatch).toBe(true);

    expect(res.reconnectL03.distinctWorlds).toBe(true);
    expect(res.reconnectL03.crackHostStage).toBe(1);
    expect(res.reconnectL03.crackGuestStage).toBe(1);
    expect(res.reconnectL03.crackGuestStillSolid).toBe(true);
    expect(res.reconnectL03.shatterGuestBroken).toBe(true);
    expect(res.reconnectL03.doorMatch).toBe(true);

    // L10 independent Host (client=false) vs independent Guest (client=true)
    expect(res.l10Host.isClient).toBe(false);
    expect(res.l10Guest.isClient).toBe(true);
    expect(res.l10Host.inZoneState).toEqual({ inLow: true, mul: 0.42, zoneId: 'lost_grav_atrium' });
    expect(res.l10Guest.inZoneState).toEqual({ inLow: true, mul: 0.42, zoneId: 'lost_grav_atrium' });
    expect(res.l10Host.outZoneState).toEqual({ inLow: false, mul: 1.0, zoneId: null });
    expect(res.l10Guest.outZoneState).toEqual({ inLow: false, mul: 1.0, zoneId: null });
    expect(Math.abs(res.l10Host.maxYLowG - res.l10Guest.maxYLowG)).toBeLessThan(1e-4);
    expect(res.l10Host.boundarySafe).toBe(true);
    expect(res.l10Guest.boundarySafe).toBe(true);

    // L01-L09 concept checks
    expect(res.l01Concept.hemi).toBeGreaterThanOrEqual(0.4);
    expect(res.l01Concept.waterZones).toBeGreaterThanOrEqual(2);
    expect(res.l01Concept.openRoutes).toBeGreaterThanOrEqual(2);
    expect(res.l02Concept.weather).toBe('snow');
    expect(res.l02Concept.fogDensity).toBeGreaterThan(0);
    expect(res.l02Concept.flankOccluded).toBe(true);
    expect(res.l04AntiLockdown.maxVisibleFromAny2F).toBeLessThan(res.l04AntiLockdown.totalGroundTargets);
    expect(res.l08Concept.arcClear).toBe(true);
    expect(res.l08Concept.l08EavesClear).toBe(true);
    expect(res.l09Concept.l09HullPortholes).toBe(4);
    expect(res.l09Concept.l09BreakableGlass).toBe(4);
    expect(res.l09Concept.l09TransparentMeshes).toBeLessThanOrEqual(16);

    auditSummary.travelTimings = res.travelTimings;
    auditSummary.reconnectL09 = res.reconnectL09;
    auditSummary.reconnectL03 = res.reconnectL03;
    auditSummary.l10DualInstance = { host: res.l10Host, guest: res.l10Guest };
    auditSummary.concepts = {
      l01: res.l01Concept,
      l02: res.l02Concept,
      l04: res.l04AntiLockdown,
      l08: res.l08Concept,
      l09: res.l09Concept,
    };

    // Emit clean JSON summary for RW5 Astra delivery report
    console.log('[RW4_AUDIT_SUMMARY]', JSON.stringify(auditSummary));
  }, 90_000);
});
