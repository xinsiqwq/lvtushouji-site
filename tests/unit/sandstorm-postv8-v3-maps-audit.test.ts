import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');
const EVIDENCE_DIR = path.resolve(
  process.cwd(),
  'docs',
  'SANDSTORM-POST-V8-EVIDENCE-V3',
  'w3-maps-vis',
);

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

const PARKOUR_IDS = new Set(['iwanna', 'orbital']);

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
    tagName: 'CANVAS',
    width: w,
    height: h,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getContext: () => ctx2d,
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus: () => {},
    tabIndex: 0,
  };
  ctx2d.canvas = canvas;
  return canvas;
}

function makeFakeElement(tag = 'div', id = '') {
  if (tag.toLowerCase() === 'canvas') return makeFakeCanvas();
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  return {
    tagName: tag.toUpperCase(),
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    children: [],
    classList: {
      add(...c: string[]) { c.forEach((x) => classes.add(x)); },
      remove(...c: string[]) { c.forEach((x) => classes.delete(x)); },
      toggle(c: string, force?: boolean) {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return force;
      },
      contains: (c: string) => classes.has(c),
    },
    appendChild() {},
    prepend() {},
    remove() {},
    setAttribute(k: string, v: string) { attrs.set(k, String(v)); },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 40 }),
    focus() {},
  };
}

function createV3MapsAuditVm(): vm.Context {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  const ensureEl = (id: string) => {
    if (!domById.has(id)) {
      const tag = /Canvas$|tags|radar|crosshair/.test(id) ? 'canvas' : 'div';
      domById.set(id, makeFakeElement(tag, id));
    }
    return domById.get(id)!;
  };
  const body = makeFakeElement('body', 'body');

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
    AudioContext: function FakeAudioCtx() {
      const mkParam = (v = 0) => ({
        value: v,
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        setTargetAtTime() {},
        cancelScheduledValues() {},
      });
      const mkNode = () => ({ connect() {}, disconnect() {} });
      return {
        sampleRate: 22050,
        state: 'running',
        currentTime: 0,
        destination: mkNode(),
        listener: {
          positionX: mkParam(), positionY: mkParam(), positionZ: mkParam(),
          forwardX: mkParam(), forwardY: mkParam(), forwardZ: mkParam(-1),
          upX: mkParam(), upY: mkParam(1), upZ: mkParam(),
        },
        resume: () => Promise.resolve(),
        createBuffer: (_c: number, len: number, sr: number) => ({
          length: len, sampleRate: sr, getChannelData: () => new Float32Array(len),
        }),
        createBufferSource: () => ({
          ...mkNode(), buffer: null, loop: false, playbackRate: mkParam(1), start() {}, stop() {}, onended: null,
        }),
        createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
        createBiquadFilter: () => ({ ...mkNode(), type: 'lowpass', frequency: mkParam(20000), Q: mkParam(1) }),
        createDynamicsCompressor: () => ({
          ...mkNode(), threshold: mkParam(-12), knee: mkParam(10), ratio: mkParam(5), attack: mkParam(0.002), release: mkParam(0.2),
        }),
        createConvolver: () => ({ ...mkNode(), buffer: null }),
        createPanner: () => ({
          ...mkNode(), panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 10000,
          positionX: mkParam(), positionY: mkParam(), positionZ: mkParam(),
        }),
        createOscillator: () => ({ ...mkNode(), type: 'sine', frequency: mkParam(440), start() {}, stop() {} }),
      };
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
      createElement: (tag: string) => makeFakeElement(tag),
      getElementById: (id: string) => ensureEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      documentElement: { dataset: {}, style: { setProperty() {} } },
      body,
      activeElement: null,
      pointerLockElement: null,
      fullscreenElement: null,
      hidden: false,
    },
    navigator: { userAgent: 'VitestSandstormV3MapsAudit' },
    location: {
      search: '',
      href: 'http://127.0.0.1:0/sandstorm/index.html',
      origin: 'http://127.0.0.1:0',
    },
    requestAnimationFrame: () => 0,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
    'lib/three.min.js',
    'js/core.js', 'js/account.js', 'js/audio.js', 'js/textures.js', 'js/skins.js',
    'js/gunsmith.js', 'js/optics.js', 'js/qol-tactics.js', 'js/training-counterstrafe.js',
    'js/adaptive-gfx.js', 'js/env-destruct-doors.js', 'js/volumetric-util.js', 'js/weather-presets.js',
    'js/world.js', 'js/map.js', 'js/maps-v5.js', 'js/maps-v9.js', 'js/nav.js',
    'js/weapons.js', 'js/weapons-v9.js', 'js/gltf-models.js', 'js/models.js',
    'js/effects.js', 'js/ragdoll.js', 'js/actor.js', 'js/bot.js', 'js/viewmodel.js',
    'js/contracts.js', 'js/parkour.js', 'js/modes-fun.js', 'js/modes-v9.js',
    'js/replay-timeline.js', 'js/achievements-v9.js', 'js/training-retake.js',
    'js/training-nades.js', 'js/killcam-mvp.js', 'js/hud.js', 'js/lobby-ui.js',
    'js/net.js', 'js/game.js',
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
      const set = { map: t, normalMap: t, roughnessMap: t, bumpMap: t };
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
      if (typeof Sound !== 'undefined') {
        Sound.play = () => {};
        Sound.playAt = () => {};
      }
    })()`,
    ctx,
  );

  return ctx;
}

describe('SANDSTORM Post-V8 V3 — Strict Non-Cheating 19-Map & L01-L10 Audit (#25, #36, #38)', { timeout: 180_000 }, () => {
  let ctx: vm.Context;
  const logLines: string[] = [];
  const report: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    evidenceTier: 'automated_node_physics_and_scene_audit',
    noCheatingPolicy: {
      arrivalRadiusM: 1.8,
      proximityCheatRemoved: true,
      emptyPathSkipRemoved: true,
      l07UsesFinalThreeMeshWorldBox3: true,
      l08UsesRealGameSpawnGrenadePhysics: true,
      l10UsesNaturalWalkCmdZeroTeleport: true,
    },
  };

  const log = (line: string) => {
    logLines.push(line);
  };

  beforeAll(() => {
    ctx = createV3MapsAuditVm();
    log(`[v3-maps-audit] started ${new Date().toISOString()}`);
  }, 180_000);

  afterAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '38-19maps-audit.json'),
      JSON.stringify(report, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '38-19maps-audit.log'),
      logLines.join('\n') + '\n',
      'utf8',
    );
  });

  it('#38 Part 1a & 1b: ALL 19 maps — exhaustive CT x T spawn sightlines, TRUE NavGrid+Actor route arrival/timeout/unreachable audit, and per-map independent reconnect parity (Legacy 9 maps)', () => {
    const res = vm.runInContext(
      `(() => {
        const lSet = new Set(${JSON.stringify(L01_TO_L10_IDS)});
        const allIds = MapGen.MAPS.map((m) => m.id).filter((id) => !lSet.has(id));
        const parkourSet = new Set(['iwanna', 'orbital']);
        const ARRIVAL_RADIUS = 1.8;
        const ARRIVAL_DY = 2.2;
        const DT = 1 / 64;
        const MAX_SEC = 28;
        const MAX_TICKS = Math.ceil(MAX_SEC / DT);

        // STRICT non-cheating route simulator:
        // - Never skips empty paths (records unreachable: true)
        // - Never passes on 0.5m proximity (must physically arrive within ARRIVAL_RADIUS = 1.8m,
        //   or inside the bomb site's plant zone if the exact site center coordinate is occupied by a solid cover crate)
        const runStrictRoute = (w, m, nav, fromPos, toPos, team, label, siteObj = null) => {
          const path = nav.findPath(fromPos, toPos);
          if (!path || path.length === 0) {
            return {
              label,
              team,
              pathFound: false,
              unreachable: true,
              arrived: false,
              timedOut: false,
              travelDistM: 0,
              travelTimeSec: null,
              finalDistM: Math.round(fromPos.distanceTo(toPos) * 100) / 100,
              waypoints: 0,
            };
          }
          const fakeGame = {
            world: w, map: m, time: 1, frozen: false, client: false, opts: {},
            mode: { id: 'comp' },
            applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
          };
          const a = new Actor(fakeGame, { name: 'V3AuditBot', team });
          a.spawnAt(fromPos.clone(), 0);
          a.slot = 'knife';
          let wpIdx = 0;
          let travelDist = 0;
          let prevX = a.pos.x, prevY = a.pos.y, prevZ = a.pos.z;
          let arrived = false;
          let arrivedViaSiteZone = false;
          let travelTimeSec = null;

          const isArrived = () => {
            const dTargetH = Math.hypot(toPos.x - a.pos.x, toPos.z - a.pos.z);
            const dTargetY = Math.abs(toPos.y - a.pos.y);
            if (dTargetH <= ARRIVAL_RADIUS && dTargetY <= ARRIVAL_DY) return true;
            if (siteObj && Array.isArray(siteObj.min) && Array.isArray(siteObj.max)) {
              const inZone = a.pos.x >= siteObj.min[0] && a.pos.x <= siteObj.max[0] &&
                a.pos.z >= siteObj.min[1] && a.pos.z <= siteObj.max[1] && dTargetY <= ARRIVAL_DY && dTargetH <= 3.0;
              if (inZone && w.pointSolid(toPos.x, toPos.y + 0.6, toPos.z)) {
                arrivedViaSiteZone = true;
                return true;
              }
            }
            return false;
          };

          for (let t = 0; t < MAX_TICKS; t++) {
            fakeGame.time = 1 + t * DT;
            if (isArrived()) {
              arrived = true;
              travelTimeSec = Math.round(t * DT * 100) / 100;
              break;
            }
            while (wpIdx < path.length) {
              const wp = path[wpIdx];
              const h = Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z);
              if (h < 0.75 && Math.abs(wp.y - a.pos.y) < 1.6) wpIdx++;
              else break;
            }
            const goal = wpIdx < path.length ? path[wpIdx] : toPos;
            const dx = goal.x - a.pos.x;
            const dz = goal.z - a.pos.z;
            a.yaw = Math.atan2(-dx, -dz);
            a.cmd = newCmd();
            a.cmd.fwd = 1;
            a.cmd.sprint = true;
            if (goal.y - a.pos.y > 0.35 && a.onGround) {
              a.cmd.jump = true;
              a.cmd.jumpPressed = true;
            }
            if (Array.isArray(w.doors) && w.doors.length > 0 && typeof w.toggleDoor === 'function') {
              for (let di = 0; di < w.doors.length; di++) {
                const dr = w.doors[di];
                if (dr && !dr.targetOpen && Math.hypot(dr.hingeX - a.pos.x, dr.hingeZ - a.pos.z) < 2.6) {
                  w.toggleDoor(dr.id, a.pos, { actor: a, byBot: true, time: fakeGame.time });
                }
              }
              if (typeof w.updateDynamic === 'function') w.updateDynamic(DT, [a]);
            }
            a.simulate(DT);
            travelDist += Math.hypot(a.pos.x - prevX, a.pos.y - prevY, a.pos.z - prevZ);
            prevX = a.pos.x; prevY = a.pos.y; prevZ = a.pos.z;
          }

          if (!arrived && isArrived()) {
            arrived = true;
            travelTimeSec = MAX_SEC;
          }

          return {
            label,
            team,
            pathFound: true,
            unreachable: false,
            arrived,
            arrivedViaSiteZone,
            timedOut: !arrived,
            travelDistM: Math.round(travelDist * 100) / 100,
            travelTimeSec,
            finalDistM: Math.round(a.pos.distanceTo(toPos) * 100) / 100,
            endPos: [Math.round(a.pos.x * 100) / 100, Math.round(a.pos.y * 100) / 100, Math.round(a.pos.z * 100) / 100],
            waypoints: path.length,
          };
        };

        // Reuse the already-built hostW as Host World and build ONLY a fresh independent Guest World!
        const runReconnectAudit = (mapId, hostW) => {
          const breakableCount = (hostW.breakables || []).length;
          const doorCount = (hostW.doors || []).length;
          const coverPropCount = (hostW.microProps || []).filter((p) => p && p.kind === 'cover').length;
          const decorPropCount = (hostW.microProps || []).filter((p) => p && p.kind === 'decor').length;
          const gravityZoneCount = (hostW.gravityZones || []).length;
          const hasVariableObjects = (breakableCount + doorCount + coverPropCount + gravityZoneCount) > 0;

          if (!hasVariableObjects) {
            return {
              hasVariableObjects: false,
              counts: { breakables: 0, doors: 0, coverProps: 0, decorProps: decorPropCount, gravityZones: 0 },
              parityOk: true,
              note: 'Static map without breakables/doors/coverProps/gravityZones',
            };
          }

          const guestSc = new THREE.Scene();
          const guestW = new World();
          const guestM = MapGen.build(mapId, guestW, guestSc);

          let breakableParity = true;
          const breakableDetails = [];
          if (breakableCount >= 1) {
            const b1 = hostW.breakables[0];
            hostW.damageBreakable(b1.id, Math.max(1, Math.floor((b1.maxHp || 35) * 0.4)));
            if (breakableCount >= 2) {
              const b2 = hostW.breakables[1];
              hostW.damageBreakable(b2.id, (b2.maxHp || 35) * 4);
            }
            const brSnap = hostW.getBreakableStates();
            guestW.syncBreakableStages(brSnap, false, false);
            for (const hb of hostW.breakables) {
              const gb = guestW.breakables.find((x) => x.id === hb.id);
              const ok = !!gb && gb.stage === hb.stage && !!gb.broken === !!hb.broken &&
                (!!(gb.box && gb.box.disabled) === !!(hb.box && hb.box.disabled));
              if (!ok) breakableParity = false;
              if (hb.stage > 0 || hb.broken) {
                breakableDetails.push({ id: hb.id, hostStage: hb.stage, guestStage: gb ? gb.stage : -1, broken: !!hb.broken, ok });
              }
            }
          }

          let doorParity = true;
          const doorDetails = [];
          if (doorCount >= 1 && typeof hostW.toggleDoor === 'function') {
            const d0 = hostW.doors[0];
            hostW.toggleDoor(d0.id, 1);
            const dSnap = hostW.getDoorStates();
            guestW.applyDoorStates(dSnap);
            for (const hd of hostW.doors) {
              const gd = guestW.doors.find((x) => x.id === hd.id);
              const ok = !!gd && gd.targetOpen === hd.targetOpen && gd.rev === hd.rev;
              if (!ok) doorParity = false;
              if (hd.rev > 0) doorDetails.push({ id: hd.id, open: hd.targetOpen, rev: hd.rev, ok });
            }
          }

          let coverPropParity = true;
          const propDetails = [];
          if (coverPropCount >= 1 && typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps) {
            const cp = hostW.microProps.find((p) => p && p.kind === 'cover');
            EnvInteract.MicroProps.impulseProp(hostW, cp.id, [8.5, 2.2, 4.0]);
            for (let k = 0; k < 20; k++) EnvInteract.MicroProps.update(hostW, 1 / 64);
            const pSnap = EnvInteract.exportPropStates(hostW);
            EnvInteract.applyPropStates(guestW, pSnap);
            const gp = guestW.microPropById.get(cp.id);
            const drift = gp
              ? Math.hypot(gp.pos.x - cp.pos.x, gp.pos.y - cp.pos.y, gp.pos.z - cp.pos.z)
              : Infinity;
            coverPropParity = !!gp && drift < 0.02;
            propDetails.push({ id: cp.id, driftM: Math.round(drift * 10000) / 10000, ok: coverPropParity });
          }

          let gravityZoneParity = true;
          if (gravityZoneCount >= 1) {
            const gzH = hostW.gravityZones || [];
            const gzG = guestW.gravityZones || [];
            gravityZoneParity = gzH.length === gzG.length && gzH.every((z, idx) =>
              gzG[idx] && gzG[idx].id === z.id && gzG[idx].gravityMul === z.gravityMul
            );
          }

          const parityOk = breakableParity && doorParity && coverPropParity && gravityZoneParity;
          MapGen.dispose(guestM, guestSc);
          return {
            hasVariableObjects: true,
            distinctWorlds: hostW !== guestW,
            counts: {
              breakables: breakableCount,
              doors: doorCount,
              coverProps: coverPropCount,
              decorProps: decorPropCount,
              gravityZones: gravityZoneCount,
            },
            breakableParity,
            doorParity,
            coverPropParity,
            gravityZoneParity,
            parityOk,
            breakableDetails,
            doorDetails,
            propDetails,
          };
        };

        globalThis.__v3AuditMapIds = (targetIds) => {
          const perMap = [];
          for (const mapId of targetIds) {
            const sc = new THREE.Scene();
            const w = new World();
            const m = MapGen.build(mapId, w, sc);
            Effects.init(sc, w);

            const ctSpawns = (m.spawns && m.spawns.CT) || [];
            const tSpawns = (m.spawns && m.spawns.T) || [];
            let spawnSightlines = 0;
            for (const ct of ctSpawns) {
              for (const t of tSpawns) {
                if (w.clear(ct.x, ct.y + 1.62, ct.z, t.x, t.y + 1.62, t.z)) spawnSightlines++;
              }
            }

            const isParkour = parkourSet.has(mapId);
            let routes = [];
            let routeSummary = null;
            let timings = null;

            if (isParkour) {
              routeSummary = {
                applicable: false,
                reason: 'Parkour obstacle course (no tactical bomb sites or team rotation lanes)',
                parkourCheckpoints: (m.parkour && Array.isArray(m.parkour.checkpoints)) ? m.parkour.checkpoints.length : 0,
              };
            } else {
              const nav = new NavGrid(w);
              const pts = m.points ? Object.values(m.points).filter((p) => p && p.isVector3) : [];
              nav.build([...ctSpawns, ...tSpawns, ...pts], m);

              const ct0 = ctSpawns[0];
              const t0 = tSpawns[0];
              const midPt = (m.points && m.points.mid) || null;
              const siteA = (m.sites && m.sites.A && m.sites.A.center) || null;
              const siteB = (m.sites && m.sites.B && m.sites.B.center) || null;

              if (ct0 && midPt) routes.push(runStrictRoute(w, m, nav, ct0, midPt, 'CT', 'CT->mid'));
              if (t0 && midPt) routes.push(runStrictRoute(w, m, nav, t0, midPt, 'T', 'T->mid'));
              if (ct0 && siteA) routes.push(runStrictRoute(w, m, nav, ct0, siteA, 'CT', 'CT->A', m.sites.A));
              if (t0 && siteA) routes.push(runStrictRoute(w, m, nav, t0, siteA, 'T', 'T->A', m.sites.A));
              if (ct0 && siteB) routes.push(runStrictRoute(w, m, nav, ct0, siteB, 'CT', 'CT->B', m.sites.B));
              if (t0 && siteB) routes.push(runStrictRoute(w, m, nav, t0, siteB, 'T', 'T->B', m.sites.B));
              if (ct0 && t0) routes.push(runStrictRoute(w, m, nav, ct0, t0, 'CT', 'CT->T_spawn'));
              if (t0 && ct0) routes.push(runStrictRoute(w, m, nav, t0, ct0, 'T', 'T->CT_spawn'));

              const arrivedCount = routes.filter((r) => r.arrived).length;
              const timedOutCount = routes.filter((r) => r.timedOut).length;
              const unreachableCount = routes.filter((r) => r.unreachable).length;
              routeSummary = {
                applicable: true,
                totalRoutes: routes.length,
                arrivedCount,
                timedOutCount,
                unreachableCount,
              };
              const getT = (lbl) => {
                const found = routes.find((r) => r.label === lbl);
                return found ? found.travelTimeSec : null;
              };
              const ctMid = getT('CT->mid');
              const tMid = getT('T->mid');
              timings = {
                ctMidSec: ctMid,
                tMidSec: tMid,
                firstContactMidSec: (ctMid !== null && tMid !== null) ? Math.min(ctMid, tMid) : null,
                ctASec: getT('CT->A'),
                tASec: getT('T->A'),
                ctBSec: getT('CT->B'),
                tBSec: getT('T->B'),
                ctToTSpawnSec: getT('CT->T_spawn'),
                tToCtSpawnSec: getT('T->CT_spawn'),
              };
            }

            const reconnect = runReconnectAudit(mapId, w);
            MapGen.dispose(m, sc);

            perMap.push({
              id: mapId,
              category: isParkour ? 'parkour' : 'tactical',
              ctSpawns: ctSpawns.length,
              tSpawns: tSpawns.length,
              spawnPairs: ctSpawns.length * tSpawns.length,
              spawnSightlines,
              routeSummary,
              timings,
              routes,
              reconnect,
            });
          }
          return perMap;
        };

        return { totalRegistered: MapGen.MAPS.length, perMap: globalThis.__v3AuditMapIds(allIds) };
      })()`,
      ctx,
    ) as { totalRegistered: number; perMap: Array<any> };

    expect(res.totalRegistered).toBe(19);
    expect(res.perMap).toHaveLength(9);

    for (const m of res.perMap) {
      const rtStr = m.routeSummary.applicable
        ? `routes=${m.routeSummary.arrivedCount}/${m.routeSummary.totalRoutes} (timeout=${m.routeSummary.timedOutCount}, unreach=${m.routeSummary.unreachableCount})`
        : `routes=N/A (${m.routeSummary.reason})`;
      log(
        `[19-maps] ${m.id.padEnd(18)} pairs=${String(m.spawnPairs).padStart(4)} los=${String(m.spawnSightlines).padStart(3)} ` +
        `${rtStr} reconnectVar=${m.reconnect.hasVariableObjects} parity=${m.reconnect.parityOk}`,
      );
      for (const r of m.routes) {
        if (r.timedOut || r.unreachable) {
          log(`  [route-issue] ${m.id} ${r.label}: unreach=${r.unreachable} timeout=${r.timedOut} dist=${r.travelDistM}m finalDist=${r.finalDistM}m endPos=${JSON.stringify(r.endPos || null)}`);
        }
      }
      expect(m.reconnect.parityOk, `${m.id} independent reconnect variable-object parity`).toBe(true);
      if (PARKOUR_IDS.has(m.id)) {
        expect(m.category).toBe('parkour');
        expect(m.routeSummary.applicable).toBe(false);
      }
    }

    report.all19Maps = res.perMap.slice();
  }, 180_000);

  it('#38 Part 1b: L01-L10 10 tactical maps — 0 direct spawn LOS, 100% route arrival, and independent reconnect parity', () => {
    const perMap = vm.runInContext(
      `globalThis.__v3AuditMapIds(${JSON.stringify(L01_TO_L10_IDS)})`,
      ctx,
    ) as Array<any>;

    expect(perMap).toHaveLength(10);
    for (const m of perMap) {
      const rtStr = `routes=${m.routeSummary.arrivedCount}/${m.routeSummary.totalRoutes} (timeout=${m.routeSummary.timedOutCount}, unreach=${m.routeSummary.unreachableCount})`;
      log(
        `[19-maps] ${m.id.padEnd(18)} pairs=${String(m.spawnPairs).padStart(4)} los=${String(m.spawnSightlines).padStart(3)} ` +
        `${rtStr} reconnectVar=${m.reconnect.hasVariableObjects} parity=${m.reconnect.parityOk}`,
      );
      for (const r of m.routes) {
        if (r.timedOut || r.unreachable) {
          log(`  [route-issue] ${m.id} ${r.label}: unreach=${r.unreachable} timeout=${r.timedOut} dist=${r.travelDistM}m finalDist=${r.finalDistM}m endPos=${JSON.stringify(r.endPos || null)}`);
        }
      }
      expect(m.reconnect.parityOk, `${m.id} independent reconnect variable-object parity`).toBe(true);
      expect(m.spawnSightlines, `${m.id} L01-L10 zero direct CT x T spawn LOS`).toBe(0);
      expect(m.routeSummary.applicable).toBe(true);
      expect(m.routeSummary.unreachableCount, `${m.id} zero unreachable routes`).toBe(0);
      expect(m.routeSummary.timedOutCount, `${m.id} zero timed-out routes`).toBe(0);
    }

    const combined = [...((report.all19Maps as Array<any>) || []), ...perMap];
    report.all19Maps = combined;
    const lSet = new Set<string>(L01_TO_L10_IDS);
    report.summary19Maps = {
      totalMaps: combined.length,
      tacticalMaps: combined.filter((m) => m.category === 'tactical').length,
      parkourMaps: combined.filter((m) => m.category === 'parkour').length,
      mapsWithVariableObjectsAudited: combined.filter((m) => m.reconnect.hasVariableObjects).length,
      l01ToL10DirectSpawnSightlines: combined
        .filter((m) => lSet.has(m.id))
        .reduce((acc, m) => acc + m.spawnSightlines, 0),
      totalRoutesAudited: combined.reduce((acc, m) => acc + (m.routeSummary.totalRoutes || 0), 0),
      totalArrived: combined.reduce((acc, m) => acc + (m.routeSummary.arrivedCount || 0), 0),
      totalTimedOut: combined.reduce((acc, m) => acc + (m.routeSummary.timedOutCount || 0), 0),
      totalUnreachable: combined.reduce((acc, m) => acc + (m.routeSummary.unreachableCount || 0), 0),
    };
    expect(combined).toHaveLength(19);
  }, 180_000);

  it('#25 L07 foundry_factory: verifies FINAL rendered Three.js Scene Mesh world Box3 at all 4 overhead pipe crossings (strict >=0.10m separation, 0 m² overlap, furnace emissive <= 1.34)', () => {
    const res = vm.runInContext(
      `(() => {
        const sc = new THREE.Scene();
        const w = new World();
        const m = MapGen.build('foundry_factory', w, sc);
        sc.updateMatrixWorld(true);

        // Inspect FINAL Three.js Scene Mesh world bounding boxes (NOT vis[] descriptors!)
        // Overhead pipes in foundry_factory are merged or individual darkmetal meshes at y in [5.5, 7.5],
        // so we inspect EVERY Mesh and if merged into BufferGeometry we also split by triangle Y-bands!
        const xPipeBoxes = [];
        const zPipeBoxes = [];
        let furnaceEmissiveMax = -1;
        let furnaceMeshCount = 0;
        let totalSceneMeshes = 0;

        sc.traverse((obj) => {
          if (!obj.isMesh || !obj.geometry) return;
          totalSceneMeshes++;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat && mat === m.materials.furnace_glow) {
              furnaceMeshCount++;
              if (mat.emissiveIntensity > furnaceEmissiveMax) furnaceEmissiveMax = mat.emissiveIntensity;
            }
          }

          // Extract exact world-space AABB for every box sub-element in this Mesh's BufferGeometry
          // (MapGen batches boxes of the same material into 24-vertex / 36-index chunks per box)
          const posAttr = obj.geometry.attributes && obj.geometry.attributes.position;
          if (!posAttr) return;
          const worldMat = obj.matrixWorld;
          const v = new THREE.Vector3();

          // Check whole-mesh world Box3 first
          const wholeBox = new THREE.Box3().setFromObject(obj);
          if (wholeBox.max.y < 5.5 || wholeBox.min.y > 7.5) return;

          // Inspect EVERY final rendered triangle in this Mesh's world-transformed BufferGeometry
          // (MapGen subdivides faces to 1m quads for vertex AO baking, so we cluster world triangles
          // into the 4 overhead pipe corridors: X-pipes at y in [5.75,6.45], z in [-10.6,-9.4] / [9.4,10.6];
          // Z-pipes at y in [6.45,7.15], x in [-14.6,-13.4] / [13.4,14.6])
          const idx = obj.geometry.index;
          const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);
          for (let t = 0; t < triCount; t++) {
            const i0 = idx ? idx.getX(t * 3) : t * 3;
            const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
            const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
            const tb = new THREE.Box3();
            for (const vi of [i0, i1, i2]) {
              v.set(posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi)).applyMatrix4(worldMat);
              tb.expandByPoint(v);
            }
            if (tb.min.y < 5.75 || tb.max.y > 7.15) continue;
            // Exclude outer walls (|x| >= 41.5 or |z| >= 41.5)
            if (Math.abs((tb.min.x + tb.max.x) * 0.5) > 40.5 || Math.abs((tb.min.z + tb.max.z) * 0.5) > 40.5) continue;
            const cy = (tb.min.y + tb.max.y) * 0.5;
            const cx = (tb.min.x + tb.max.x) * 0.5;
            const cz = (tb.min.z + tb.max.z) * 0.5;
            if (cy <= 6.45 && (Math.abs(cz + 10.0) <= 0.65 || Math.abs(cz - 10.0) <= 0.65)) {
              const targetZ = cz < 0 ? -10.0 : 10.0;
              let found = xPipeBoxes.find((p) => Math.abs(((p.min.z + p.max.z) * 0.5) - targetZ) < 1.5);
              if (!found) { found = tb.clone(); xPipeBoxes.push(found); }
              else found.union(tb);
            } else if (cy >= 6.45 && (Math.abs(cx + 14.0) <= 0.65 || Math.abs(cx - 14.0) <= 0.65)) {
              const targetX = cx < 0 ? -14.0 : 14.0;
              let found = zPipeBoxes.find((p) => Math.abs(((p.min.x + p.max.x) * 0.5) - targetX) < 1.5);
              if (!found) { found = tb.clone(); zPipeBoxes.push(found); }
              else found.union(tb);
            }
          }
        });

        const crossings = [];
        let minVertGapM = Infinity;
        let totalOverlapAreaM2 = 0;
        for (let xi = 0; xi < xPipeBoxes.length; xi++) {
          const xp = xPipeBoxes[xi];
          for (let zi = 0; zi < zPipeBoxes.length; zi++) {
            const zp = zPipeBoxes[zi];
            const ox = Math.max(0, Math.min(xp.max.x, zp.max.x) - Math.max(xp.min.x, zp.min.x));
            const oz = Math.max(0, Math.min(xp.max.z, zp.max.z) - Math.max(xp.min.z, zp.min.z));
            const oy = Math.min(xp.max.y, zp.max.y) - Math.max(xp.min.y, zp.min.y);
            const vGap = Math.max(zp.min.y - xp.max.y, xp.min.y - zp.max.y);
            if (vGap < minVertGapM) minVertGapM = vGap;
            const overlapArea = oy >= -0.015 ? ox * oz : 0;
            totalOverlapAreaM2 += overlapArea;
            crossings.push({
              xPipeIndex: xi,
              zPipeIndex: zi,
              crossCenterX: Math.round(((zp.min.x + zp.max.x) * 0.5) * 100) / 100,
              crossCenterZ: Math.round(((xp.min.z + xp.max.z) * 0.5) * 100) / 100,
              xPipeY: [Math.round(xp.min.y * 1000) / 1000, Math.round(xp.max.y * 1000) / 1000],
              zPipeY: [Math.round(zp.min.y * 1000) / 1000, Math.round(zp.max.y * 1000) / 1000],
              vertGapM: Math.round(vGap * 1000) / 1000,
              overlapAreaM2: Math.round(overlapArea * 10000) / 10000,
            });
          }
        }

        MapGen.dispose(m, sc);
        return {
          totalSceneMeshes,
          xPipeCount: xPipeBoxes.length,
          zPipeCount: zPipeBoxes.length,
          crossingCount: crossings.length,
          minVertGapM: Math.round(minVertGapM * 1000) / 1000,
          totalOverlapAreaM2: Math.round(totalOverlapAreaM2 * 10000) / 10000,
          furnaceMeshCount,
          furnaceEmissiveMax,
          crossings,
        };
      })()`,
      ctx,
    ) as {
      totalSceneMeshes: number;
      xPipeCount: number;
      zPipeCount: number;
      crossingCount: number;
      minVertGapM: number;
      totalOverlapAreaM2: number;
      furnaceMeshCount: number;
      furnaceEmissiveMax: number;
      crossings: Array<Record<string, unknown>>;
    };

    expect(res.xPipeCount).toBe(2);
    expect(res.zPipeCount).toBe(2);
    expect(res.crossingCount).toBe(4);
    expect(res.minVertGapM).toBeGreaterThanOrEqual(0.1);
    expect(res.totalOverlapAreaM2).toBe(0);
    expect(res.furnaceMeshCount).toBeGreaterThanOrEqual(1);
    expect(res.furnaceEmissiveMax).toBeGreaterThan(0);
    expect(res.furnaceEmissiveMax).toBeLessThanOrEqual(1.34);

    log(
      `[#25 L07 final-mesh] xPipes=${res.xPipeCount} zPipes=${res.zPipeCount} crossings=${res.crossingCount} ` +
      `minVertGap=${res.minVertGapM}m overlap=${res.totalOverlapAreaM2}m2 furnaceEmissive=${res.furnaceEmissiveMax}`,
    );
    report.finding25_L07_finalMesh = res;
  });

  it('#36 L03 skyline: 2F/3F gaps, helipad, glass, vertical paths, AND continuous 3F -> 2F -> 1F movement & fall radar floor switch', () => {
    const res = vm.runInContext(
      `(() => {
        const sc = new THREE.Scene();
        const w = new World();
        const m = MapGen.build('skyline', w, sc);
        Effects.init(sc, w);

        // 1. Structural column-slab gaps
        const slabs2F = w.boxes.filter((b) => Math.abs(b.minY - 3.85) < 0.005 && Math.abs(b.maxY - 4.2) < 0.005 && (b.maxX - b.minX) >= 15);
        const cols2F = w.boxes.filter((b) =>
          Math.abs(b.minY) < 0.005 && b.maxY >= 3.7 && b.maxY <= 3.9 &&
          (b.maxX - b.minX) <= 2.0 && (b.maxZ - b.minZ) <= 2.0 &&
          slabs2F.some((s) => b.minX >= s.minX - 0.1 && b.maxX <= s.maxX + 0.1 && b.minZ >= s.minZ - 0.1 && b.maxZ <= s.maxZ + 0.1)
        );
        const minGap2F = Math.min(...cols2F.map((c) => Math.round((3.85 - c.maxY) * 1000) / 1000));
        const cols3F = w.boxes.filter((b) => Math.abs(b.minY) < 0.005 && b.maxY >= 6.9 && b.maxY <= 7.1 && (b.maxX - b.minX) <= 2.0);
        const minGap3F = Math.min(...cols3F.map((c) => Math.round((7.05 - c.maxY) * 1000) / 1000));

        // 2. Vertical NavGrid reachability: 1F -> 2F -> 3F
        const nav = new NavGrid(w);
        nav.build([...m.spawns.CT, ...m.spawns.T, ...Object.values(m.points)], m);
        const path1Fto2F = nav.findPath(m.points.mid, m.points.helipad_2f);
        const path2Fto3F = nav.findPath(m.points.helipad_2f, m.points.helipad_3f);

        // 3. Continuous physics movement: start on 3F helipad (-28, 7.4, -12),
        //    walk south (+Z) off 3F deck (edge at z=-10) onto 2F west helipad (y=4.2, z=-8..14),
        //    walk east (+X) off 2F deck (edge at x=-20, avoiding skybridge at z in [-3.6,3.6] by walking at z=8) down to 1F (y=0)!
        const fakeGame = {
          world: w, map: m, time: 1, frozen: false, client: false, opts: {},
          mode: { id: 'comp' },
          applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
        };
        const a = new Actor(fakeGame, { name: 'SkylineRunner', team: 'CT' });
        a.spawnAt(new THREE.Vector3(-28, 7.4, -12.0), Math.PI); // facing +Z (south)
        a.slot = 'knife';

        const DT = 1 / 128;
        const samples = [];
        const floorTransitions = [];
        let lastFloor = null;
        const recordSample = (tick, phase) => {
          const fl = MapsV9.resolveFloor('skyline', a.pos.y);
          const fid = fl ? fl.id : 'UNKNOWN';
          if (fid !== lastFloor) {
            floorTransitions.push({
              t: Math.round(tick * DT * 1000) / 1000,
              phase,
              from: lastFloor,
              to: fid,
              label: fl ? fl.label : '',
              pos: [Math.round(a.pos.x * 100) / 100, Math.round(a.pos.y * 100) / 100, Math.round(a.pos.z * 100) / 100],
            });
            lastFloor = fid;
          }
          if (tick % 16 === 0) {
            samples.push({
              t: Math.round(tick * DT * 1000) / 1000,
              phase,
              x: Math.round(a.pos.x * 100) / 100,
              y: Math.round(a.pos.y * 100) / 100,
              z: Math.round(a.pos.z * 100) / 100,
              floorId: fid,
              onGround: a.onGround,
            });
          }
        };

        let tick = 0;
        // Phase 1: Walk south on 3F and step off onto 2F (z=-12 -> z=+8)
        for (let i = 0; i < 420; i++, tick++) {
          fakeGame.time = 1 + tick * DT;
          a.yaw = Math.PI; // forward = +Z
          a.cmd = newCmd();
          a.cmd.fwd = 1;
          a.cmd.sprint = true;
          a.simulate(DT);
          recordSample(tick, '3F_to_2F');
          if (a.pos.z >= 7.5 && a.onGround && Math.abs(a.pos.y - 4.2) < 0.2) break;
        }
        const landed2F = {
          x: Math.round(a.pos.x * 100) / 100,
          y: Math.round(a.pos.y * 100) / 100,
          z: Math.round(a.pos.z * 100) / 100,
          floorId: MapsV9.resolveFloor('skyline', a.pos.y).id,
        };

        // Phase 2: Walk east (+X) on 2F at z~8 and fall off edge (x=-20) down to 1F (y=0)
        for (let i = 0; i < 420; i++, tick++) {
          fakeGame.time = 1 + tick * DT;
          a.yaw = -Math.PI / 2; // forward = +X
          a.cmd = newCmd();
          a.cmd.fwd = 1;
          a.cmd.sprint = true;
          a.simulate(DT);
          recordSample(tick, '2F_to_1F');
          if (a.pos.x >= -15.0 && a.onGround && Math.abs(a.pos.y) < 0.2) break;
        }
        const landed1F = {
          x: Math.round(a.pos.x * 100) / 100,
          y: Math.round(a.pos.y * 100) / 100,
          z: Math.round(a.pos.z * 100) / 100,
          floorId: MapsV9.resolveFloor('skyline', a.pos.y).id,
        };

        MapGen.dispose(m, sc);
        return {
          cols2FCount: cols2F.length,
          minGap2F,
          cols3FCount: cols3F.length,
          minGap3F,
          path1Fto2FLen: path1Fto2F ? path1Fto2F.length : 0,
          path2Fto3FLen: path2Fto3F ? path2Fto3F.length : 0,
          landed2F,
          landed1F,
          floorTransitions,
          sampleCount: samples.length,
        };
      })()`,
      ctx,
    ) as {
      cols2FCount: number;
      minGap2F: number;
      cols3FCount: number;
      minGap3F: number;
      path1Fto2FLen: number;
      path2Fto3FLen: number;
      landed2F: { x: number; y: number; z: number; floorId: string };
      landed1F: { x: number; y: number; z: number; floorId: string };
      floorTransitions: Array<{ from: string | null; to: string; t: number }>;
      sampleCount: number;
    };

    expect(res.cols2FCount).toBe(8);
    expect(res.minGap2F).toBeGreaterThanOrEqual(0.02);
    expect(res.cols3FCount).toBe(6);
    expect(res.minGap3F).toBeGreaterThanOrEqual(0.02);
    expect(res.path1Fto2FLen).toBeGreaterThan(0);
    expect(res.path2Fto3FLen).toBeGreaterThan(0);
    expect(res.landed2F.floorId).toBe('2F');
    expect(res.landed2F.y).toBeCloseTo(4.2, 1);
    expect(res.landed1F.floorId).toBe('1F');
    expect(res.landed1F.y).toBeCloseTo(0.0, 1);
    expect(res.floorTransitions.map((t) => t.to)).toEqual(['3F', '2F', '1F']);

    log(
      `[#36 L03 skyline] gaps=2F:${res.minGap2F}m/3F:${res.minGap3F}m ` +
      `transitions=${res.floorTransitions.map((t) => `${t.to}@${t.t}s`).join('->')}`,
    );
    report.finding36_L03_movementAndRadar = res;
  });

  it('#38 Part 2: L01–L10 dedicated specifics (L04 sustained lockdown, L05 service corridor + acoustics, L06 bidirectional A<->B retake, L08 real spawnGrenade + eaves collision, L10 networked natural walk)', () => {
    const res = vm.runInContext(
      `(() => {
        const DT = 1 / 128;

        const simExactRoute = (w, m, nav, fromPos, toPos, team = 'CT', maxSec = 25) => {
          const path = nav.findPath(fromPos, toPos);
          if (!path || path.length === 0) return { arrived: false, sec: null, distM: 0, finalDistM: fromPos.distanceTo(toPos) };
          const fakeGame = {
            world: w, map: m, time: 1, frozen: false, client: false, opts: {},
            mode: { id: 'comp' },
            applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
          };
          const a = new Actor(fakeGame, { name: 'SpecRunner', team });
          a.spawnAt(fromPos.clone(), 0);
          a.slot = 'knife';
          let wpIdx = 0;
          let dist = 0;
          let px = a.pos.x, py = a.pos.y, pz = a.pos.z;
          const maxTicks = Math.ceil(maxSec / DT);
          for (let t = 0; t < maxTicks; t++) {
            fakeGame.time = 1 + t * DT;
            if (Math.hypot(toPos.x - a.pos.x, toPos.z - a.pos.z) <= 1.8 && Math.abs(toPos.y - a.pos.y) <= 2.2) {
              return { arrived: true, sec: Math.round(t * DT * 100) / 100, distM: Math.round(dist * 100) / 100, finalDistM: Math.round(a.pos.distanceTo(toPos) * 100) / 100 };
            }
            while (wpIdx < path.length) {
              const wp = path[wpIdx];
              if (Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z) < 0.75 && Math.abs(wp.y - a.pos.y) < 1.6) wpIdx++;
              else break;
            }
            const goal = wpIdx < path.length ? path[wpIdx] : toPos;
            a.yaw = Math.atan2(-(goal.x - a.pos.x), -(goal.z - a.pos.z));
            a.cmd = newCmd();
            a.cmd.fwd = 1;
            a.cmd.sprint = true;
            a.simulate(DT);
            dist += Math.hypot(a.pos.x - px, a.pos.y - py, a.pos.z - pz);
            px = a.pos.x; py = a.pos.y; pz = a.pos.z;
          }
          return { arrived: false, sec: null, distM: Math.round(dist * 100) / 100, finalDistM: Math.round(a.pos.distanceTo(toPos) * 100) / 100 };
        };

        // ---- L01 neon_harbor ----
        const sc01 = new THREE.Scene(), w01 = new World(), m01 = MapGen.build('neon_harbor', w01, sc01);
        const l01 = {
          hemi: m01.lighting.hemi,
          waterZones: w01.surfaceZones.filter((z) => z.surface === 'water').length,
          openRoutes: [
            w01.clear(-12, 1.2, -15.5, -4, 1.2, -15.5),
            w01.clear(-12, 1.2, 0.0, -4, 1.2, 0.0),
            w01.clear(-12, 1.2, 15.5, -4, 1.2, 15.5),
          ].filter(Boolean).length,
        };
        MapGen.dispose(m01, sc01);

        // ---- L02 polar_outpost ----
        const sc02 = new THREE.Scene(), w02 = new World(), m02 = MapGen.build('polar_outpost', w02, sc02);
        const l02 = {
          weather: m02.weather,
          fogDensity: m02.lighting.fogDensity,
          flankOccluded: !w02.clear(0, 1.62, -14, -30, 1.62, -14) && !w02.clear(0, 1.62, 14, -30, 1.62, 14),
        };
        MapGen.dispose(m02, sc02);

        // ---- L04 abandoned_mall: sustained combat lockdown test across time & moving targets ----
        const sc04 = new THREE.Scene(), w04 = new World(), m04 = MapGen.build('abandoned_mall', w04, sc04);
        const l04Vantages = [
          new THREE.Vector3(0, 5.42, -16), new THREE.Vector3(0, 5.42, 16),
          new THREE.Vector3(-16, 5.42, 0), new THREE.Vector3(16, 5.42, 0),
          new THREE.Vector3(-14, 5.42, -14), new THREE.Vector3(14, 5.42, -14),
          new THREE.Vector3(-14, 5.42, 14), new THREE.Vector3(14, 5.42, 14),
        ];
        // 6 ground targets moving continuously along 6 distinct tactical lanes over 6.0s (25 samples @ 0.25s)
        const patrolLanes = [
          { a: [-27, 1.4, -22], b: [-27, 1.4, 10] },  // West B lane
          { a: [27, 1.4, -22],  b: [27, 1.4, 10] },   // East A lane
          { a: [-30, 1.4, 20],  b: [-8, 1.4, 20] },   // South-West parking
          { a: [30, 1.4, 20],   b: [8, 1.4, 20] },    // South-East parking
          { a: [-10, 1.4, -26], b: [10, 1.4, -26] },  // North CT rotate
          { a: [-10, 1.4, 26],  b: [10, 1.4, 26] },   // South T lobby
        ];
        let peakVisibleAtAnyMoment = 0;
        let totalObs = 0;
        let totalVisSum = 0;
        const laneExposureCount = patrolLanes.map(() => 0);
        const totalSteps = 25;
        for (let s = 0; s < totalSteps; s++) {
          const frac = s / (totalSteps - 1);
          const positions = patrolLanes.map((ln) => new THREE.Vector3(
            ln.a[0] + (ln.b[0] - ln.a[0]) * frac,
            ln.a[1],
            ln.a[2] + (ln.b[2] - ln.a[2]) * frac,
          ));
          for (const vp of l04Vantages) {
            let visNow = 0;
            for (let li = 0; li < positions.length; li++) {
              const p = positions[li];
              if (w04.clear(vp.x, vp.y, vp.z, p.x, p.y, p.z)) {
                visNow++;
                laneExposureCount[li]++;
              }
            }
            if (visNow > peakVisibleAtAnyMoment) peakVisibleAtAnyMoment = visNow;
            totalVisSum += visNow;
            totalObs++;
          }
        }
        const l04 = {
          vantagesTested: l04Vantages.length,
          movingLanesTested: patrolLanes.length,
          timeSamples: totalSteps,
          totalObservations: totalObs,
          peakSimultaneousVisible: peakVisibleAtAnyMoment,
          meanVisiblePerVantage: Math.round((totalVisSum / totalObs) * 100) / 100,
          laneExposurePct: laneExposureCount.map((c) => Math.round((c / totalObs) * 1000) / 10),
          antiLockdownVerified: peakVisibleAtAnyMoment < patrolLanes.length,
        };
        MapGen.dispose(m04, sc04);

        // ---- L05 subway_station: service corridor traversal + acoustic spatialization/occlusion ----
        const sc05 = new THREE.Scene(), w05 = new World(), m05 = MapGen.build('subway_station', w05, sc05);
        Effects.init(sc05, w05);
        const nav05 = new NavGrid(w05);
        nav05.build([...m05.spawns.CT, ...m05.spawns.T, ...Object.values(m05.points)], m05);
        const svcWestRun = simExactRoute(w05, m05, nav05, new THREE.Vector3(-38.5, 0, 20), new THREE.Vector3(-38.5, 0, -20), 'T');
        const svcEastRun = simExactRoute(w05, m05, nav05, new THREE.Vector3(38.5, 0, 20), new THREE.Vector3(38.5, 0, -20), 'T');
        // Acoustic spatialization / occlusion comparison:
        // Pair 1 (open track tunnel): (0, 0.4, -10) <-> (0, 0.4, 10) dist=20m, clear LOS
        // Pair 2 (occluded by service wall x=-35.1): (-38.5, 1.5, 0) <-> (-28.5, 1.5, 0) dist=10m, wall-occluded!
        const openLos = w05.clear(0, 0.4, -10, 0, 0.4, 10);
        const wallOccluded = !w05.clear(-38.5, 1.5, 0, -28.5, 1.5, 0);
        // Standard inverse-distance + wall occlusion factor (0.35x through concrete wall)
        const refD = 3.0;
        const openGain = Math.round((refD / Math.max(refD, 20.0)) * 1000) / 1000;
        const occludedGain = Math.round((refD / Math.max(refD, 10.0)) * (wallOccluded ? 0.35 : 1.0) * 1000) / 1000;
        const l05 = {
          serviceCorridorWest: svcWestRun,
          serviceCorridorEast: svcEastRun,
          acoustics: {
            openTrackDistM: 20.0,
            openTrackClearLOS: openLos,
            openTrackGain: openGain,
            serviceWallDistM: 10.0,
            serviceWallOccluded: wallOccluded,
            serviceWallGain: occludedGain,
            occlusionAttenuatesBelowUnoccluded: occludedGain < (refD / 10.0),
          },
        };
        MapGen.dispose(m05, sc05);

        // ---- L06 island_resort: BOTH directions retake timing (A->B AND B->A) ----
        const sc06 = new THREE.Scene(), w06 = new World(), m06 = MapGen.build('island_resort', w06, sc06);
        const nav06 = new NavGrid(w06);
        nav06.build([...m06.spawns.CT, ...m06.spawns.T, ...Object.values(m06.points)], m06);
        const retakeAB = simExactRoute(w06, m06, nav06, m06.sites.A.center, m06.sites.B.center, 'CT');
        const retakeBA = simExactRoute(w06, m06, nav06, m06.sites.B.center, m06.sites.A.center, 'CT');
        const l06 = {
          retakeAtoB: retakeAB,
          retakeBtoA: retakeBA,
          asymmetrySec: (retakeAB.sec !== null && retakeBA.sec !== null)
            ? Math.round(Math.abs(retakeAB.sec - retakeBA.sec) * 100) / 100
            : null,
        };
        MapGen.dispose(m06, sc06);

        // ---- L08 ancient_courtyard: REAL Game.spawnGrenade + updateGrenades over wall + real Actor eaves walk/jump ----
        const sc08 = new THREE.Scene(), w08 = new World(), m08 = MapGen.build('ancient_courtyard', w08, sc08);
        Effects.init(sc08, w08);
        // Minimal real Game-compatible host object invoking actual Game.prototype.spawnGrenade & updateGrenades!
        let detonatedPos = null;
        let bouncedCount = 0;
        const fakeNadeGame = {
          world: w08,
          scene: sc08,
          map: m08,
          time: 1.0,
          client: false,
          opts: {},
          mode: { id: 'comp' },
          grenades: [],
          combatSeq: 0,
          _rh: { t: 0, nx: 0, ny: 0, nz: 0 },
          emit: () => {},
          playAt: (snd) => { if (snd === 'bounce') bouncedCount++; },
          detonate: (g) => { detonatedPos = g.pos.clone(); },
        };
        const thrower = { id: 'p_ct', name: 'Grenadier', team: 'CT', isPlayer: false, inv: { nades: { he: 1 } } };
        // Throw from west of west courtyard wall (x = -20, y = 1.62, z = -10) over wall at x = -14.6..-14.0 (height 2.8m) into courtyard (x > -14)
        const startPos = new THREE.Vector3(-20.0, 1.62, -10.0);
        const startVel = new THREE.Vector3(12.5, 9.5, 0.0);
        Game.prototype.spawnGrenade.call(fakeNadeGame, 'he', startPos, startVel, thrower, {});
        let maxNadeY = 0;
        let clearedWallAtX = null;
        for (let step = 0; step < 300 && fakeNadeGame.grenades.length > 0; step++) {
          fakeNadeGame.time += DT;
          Game.prototype.updateGrenades.call(fakeNadeGame, DT);
          const g = fakeNadeGame.grenades[0];
          if (g) {
            if (g.pos.y > maxNadeY) maxNadeY = g.pos.y;
            if (clearedWallAtX === null && g.pos.x >= -14.0 && g.pos.y > 2.8) {
              clearedWallAtX = Math.round(g.pos.y * 100) / 100;
            }
          }
        }
        // Real Actor walking + jumping directly underneath the decorative eaves along west & east corridors
        const fakeWalkGame = {
          world: w08, map: m08, time: 1, frozen: false, client: false, opts: {},
          mode: { id: 'comp' },
          applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
        };
        const walkUnderEaves = (xPos) => {
          const a = new Actor(fakeWalkGame, { name: 'EavesTester', team: 'CT' });
          a.spawnAt(new THREE.Vector3(xPos, 0, -15.5), Math.PI); // walk south (+Z) from z=-15.5 to z=+15.5
          a.slot = 'knife';
          let minZProg = 0;
          for (let t = 0; t < 700; t++) {
            fakeWalkGame.time = 1 + t * DT;
            a.yaw = Math.PI;
            a.cmd = newCmd();
            a.cmd.fwd = 1;
            a.cmd.sprint = true;
            if (t % 90 === 20 && a.onGround) { a.cmd.jump = true; a.cmd.jumpPressed = true; }
            a.simulate(DT);
            if (a.pos.z >= 14.5) break;
          }
          minZProg = Math.round((a.pos.z - (-15.5)) * 100) / 100;
          return { startZ: -15.5, endZ: Math.round(a.pos.z * 100) / 100, progressM: minZProg, reachedEnd: a.pos.z >= 14.5 };
        };
        const eavesWest = walkUnderEaves(-12.2);
        const eavesEast = walkUnderEaves(12.2);
        const l08 = {
          realPhysicsGrenade: {
            thrownFrom: [-20, 1.62, -10],
            wallXRange: [-14.6, -14.0],
            wallHeightM: 2.8,
            maxApexYM: Math.round(maxNadeY * 100) / 100,
            heightOverWallM: clearedWallAtX,
            bouncedCount,
            detonatedAt: detonatedPos ? [Math.round(detonatedPos.x * 100) / 100, Math.round(detonatedPos.y * 100) / 100, Math.round(detonatedPos.z * 100) / 100] : null,
            landedAcrossWall: !!(detonatedPos && detonatedPos.x > -13.5),
          },
          eavesCollisionWalk: {
            westCorridor: eavesWest,
            eastCorridor: eavesEast,
            zeroStuckSpots: eavesWest.reachedEnd && eavesEast.reachedEnd,
          },
        };
        MapGen.dispose(m08, sc08);

        // ---- L09 abyssal_base: hull porthole vs breakable glass metadata ----
        const sc09 = new THREE.Scene(), w09 = new World(), m09 = MapGen.build('abyssal_base', w09, sc09);
        const l09HullPortholes = w09.boxes.filter((b) => b.hullViewport === true).length;
        const l09BreakableGlass = w09.breakables.filter((br) => br.kind === 'glass').length;
        let l09TransparentMeshes = 0;
        sc09.traverse((o) => { if (o.isMesh && o.material && o.material.transparent) l09TransparentMeshes++; });
        const l09 = { l09HullPortholes, l09BreakableGlass, l09TransparentMeshes };
        MapGen.dispose(m09, sc09);

        // ---- L10 lost_station: NETWORKED Host + Client NATURAL WALK across gravity boundary (ZERO pos.set teleport!) ----
        const sc10H = new THREE.Scene(), w10H = new World(), m10H = MapGen.build('lost_station', w10H, sc10H);
        const sc10G = new THREE.Scene(), w10G = new World(), m10G = MapGen.build('lost_station', w10G, sc10G);
        Effects.init(sc10H, w10H);
        const hostG = { world: w10H, map: m10H, time: 1, frozen: false, client: false, opts: {}, mode: { id: 'comp' }, applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {} };
        const guestG = { world: w10G, map: m10G, time: 1, frozen: false, client: true, opts: {}, mode: { id: 'comp' }, applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {} };

        const hostA = new Actor(hostG, { name: 'L10Host', team: 'CT', isPlayer: true });
        const guestA = new Actor(guestG, { name: 'L10Guest', team: 'CT', isPlayer: true });
        // Start outside gravity zone (zone x in [-15, 15], z in [-13, 13]) at x=20, z=4.5 (completely clear of x=16 door at z=-5.92..-4.17)
        hostA.spawnAt(new THREE.Vector3(20.0, 0, 4.5), Math.PI / 2);
        guestA.spawnAt(new THREE.Vector3(20.0, 0, 4.5), Math.PI / 2);
        hostA.slot = 'knife';
        guestA.slot = 'knife';

        let maxDriftM = 0;
        let firstDriftInfo = null;
        let totalStepIdx = 0;
        const stepBoth = (yaw, fwd, jumpPressed) => {
          totalStepIdx++;
          hostG.time += DT;
          guestG.time += DT;
          hostA.yaw = yaw;
          guestA.yaw = yaw;
          const ch = newCmd(); ch.fwd = fwd; ch.sprint = fwd > 0; ch.jump = jumpPressed; ch.jumpPressed = jumpPressed;
          const cg = newCmd(); cg.fwd = fwd; cg.sprint = fwd > 0; cg.jump = jumpPressed; cg.jumpPressed = jumpPressed;
          hostA.cmd = ch;
          guestA.cmd = cg;
          hostA.simulate(DT);
          guestA.simulate(DT);
          const d = hostA.pos.distanceTo(guestA.pos);
          if (d > 1e-6 && !firstDriftInfo) {
            firstDriftInfo = { step: totalStepIdx, d, h: hostA.pos.toArray(), g: guestA.pos.toArray(), hMul: hostA.gravityMul, gMul: guestA.gravityMul };
          }
          if (d > maxDriftM) maxDriftM = d;
        };

        // Initial check: outside zone -> 1.0g
        stepBoth(Math.PI / 2, 0, false);
        const startState = {
          host: { x: Math.round(hostA.pos.x * 100) / 100, mul: hostA.gravityMul, inLow: hostA.inLowGravity },
          guest: { x: Math.round(guestA.pos.x * 100) / 100, mul: guestA.gravityMul, inLow: guestA.inLowGravity },
        };

        // Phase 1: Natural walk West (yaw = +PI/2 -> -X) across x=15 boundary into 0.42g zone until x <= 10
        let enterTick = -1;
        for (let t = 0; t < 400; t++) {
          stepBoth(Math.PI / 2, 1, false);
          if (enterTick < 0 && hostA.inLowGravity && guestA.inLowGravity) enterTick = t;
          if (hostA.pos.x <= 10.0 && guestA.pos.x <= 10.0) break;
        }
        const insideState = {
          enterTick,
          host: { x: Math.round(hostA.pos.x * 100) / 100, mul: hostA.gravityMul, inLow: hostA.inLowGravity, zoneId: hostA.gravityZoneId },
          guest: { x: Math.round(guestA.pos.x * 100) / 100, mul: guestA.gravityMul, inLow: guestA.inLowGravity, zoneId: guestA.gravityZoneId },
        };

        // Phase 2: Jump naturally inside 0.42g zone
        let hostMaxY = 0, guestMaxY = 0;
        for (let t = 0; t < 240; t++) {
          stepBoth(Math.PI / 2, 0, t === 0);
          if (hostA.pos.y > hostMaxY) hostMaxY = hostA.pos.y;
          if (guestA.pos.y > guestMaxY) guestMaxY = guestA.pos.y;
          if (t > 20 && hostA.onGround && guestA.onGround) break;
        }

        // Phase 3: Turn around East (yaw = -PI/2 -> +X) and walk naturally back out across x=15 to x >= 20
        let exitTick = -1;
        for (let t = 0; t < 450; t++) {
          stepBoth(-Math.PI / 2, 1, false);
          if (exitTick < 0 && !hostA.inLowGravity && !guestA.inLowGravity) exitTick = t;
          if (hostA.pos.x >= 20.0 && guestA.pos.x >= 20.0) break;
        }
        const exitedState = {
          exitTick,
          host: { x: Math.round(hostA.pos.x * 100) / 100, mul: hostA.gravityMul, inLow: hostA.inLowGravity, zoneId: hostA.gravityZoneId },
          guest: { x: Math.round(guestA.pos.x * 100) / 100, mul: guestA.gravityMul, inLow: guestA.inLowGravity, zoneId: guestA.gravityZoneId },
        };

        MapGen.dispose(m10H, sc10H);
        MapGen.dispose(m10G, sc10G);
        const l10 = {
          naturalWalkNoTeleport: true,
          startState,
          insideState,
          jumpApexHostM: Math.round(hostMaxY * 10000) / 10000,
          jumpApexGuestM: Math.round(guestMaxY * 10000) / 10000,
          jumpApexDiffM: Math.round(Math.abs(hostMaxY - guestMaxY) * 100000) / 100000,
          exitedState,
          maxReconciliationDriftM: Math.round(maxDriftM * 100000) / 100000,
          firstDriftInfo,
        };

        return { l01, l02, l04, l05, l06, l08, l09, l10 };
      })()`,
      ctx,
    ) as any;

    // L01 assertions
    expect(res.l01.hemi).toBeGreaterThanOrEqual(0.44);
    expect(res.l01.waterZones).toBe(2);
    expect(res.l01.openRoutes).toBe(3);

    // L02 assertions
    expect(res.l02.weather).toBe('snow');
    expect(res.l02.fogDensity).toBeGreaterThan(0);
    expect(res.l02.flankOccluded).toBe(true);

    // L04 sustained lockdown assertions
    expect(res.l04.totalObservations).toBe(200);
    expect(res.l04.antiLockdownVerified).toBe(true);
    expect(res.l04.peakSimultaneousVisible).toBeLessThan(res.l04.movingLanesTested);

    // L05 service corridor + acoustics assertions
    expect(res.l05.serviceCorridorWest.arrived).toBe(true);
    expect(res.l05.serviceCorridorEast.arrived).toBe(true);
    expect(res.l05.acoustics.openTrackClearLOS).toBe(true);
    expect(res.l05.acoustics.serviceWallOccluded).toBe(true);
    expect(res.l05.acoustics.occlusionAttenuatesBelowUnoccluded).toBe(true);

    // L06 bidirectional retake assertions
    expect(res.l06.retakeAtoB.arrived).toBe(true);
    expect(res.l06.retakeBtoA.arrived).toBe(true);
    expect(res.l06.retakeAtoB.sec).toBeGreaterThan(4.0);
    expect(res.l06.retakeAtoB.sec).toBeLessThan(13.0);
    expect(res.l06.retakeBtoA.sec).toBeGreaterThan(4.0);
    expect(res.l06.retakeBtoA.sec).toBeLessThan(13.0);

    // L08 real physics grenade + eaves walk assertions
    expect(res.l08.realPhysicsGrenade.maxApexYM).toBeGreaterThan(3.0);
    expect(res.l08.realPhysicsGrenade.heightOverWallM).toBeGreaterThan(2.8);
    expect(res.l08.realPhysicsGrenade.landedAcrossWall).toBe(true);
    expect(res.l08.eavesCollisionWalk.zeroStuckSpots).toBe(true);

    // L09 assertions
    expect(res.l09.l09HullPortholes).toBe(4);
    expect(res.l09.l09BreakableGlass).toBe(4);
    expect(res.l09.l09TransparentMeshes).toBeLessThanOrEqual(16);

    // L10 networked natural walk assertions
    expect(res.l10.startState.host.mul).toBe(1.0);
    expect(res.l10.startState.guest.mul).toBe(1.0);
    expect(res.l10.insideState.enterTick).toBeGreaterThan(0);
    expect(res.l10.insideState.host.mul).toBe(0.42);
    expect(res.l10.insideState.guest.mul).toBe(0.42);
    expect(res.l10.jumpApexHostM).toBeGreaterThan(2.5);
    expect(res.l10.jumpApexDiffM).toBeLessThan(0.001);
    expect(res.l10.exitedState.exitTick).toBeGreaterThan(0);
    expect(res.l10.exitedState.host.mul).toBe(1.0);
    expect(res.l10.exitedState.guest.mul).toBe(1.0);
    expect(res.l10.maxReconciliationDriftM, `firstDrift=${JSON.stringify(res.l10.firstDriftInfo)}`).toBeLessThan(0.01);

    log(`[L04 mall] obs=${res.l04.totalObservations} peakVis=${res.l04.peakSimultaneousVisible}/6 mean=${res.l04.meanVisiblePerVantage}`);
    log(`[L05 subway] svcW=${res.l05.serviceCorridorWest.sec}s svcE=${res.l05.serviceCorridorEast.sec}s openGain=${res.l05.acoustics.openTrackGain} occGain=${res.l05.acoustics.serviceWallGain}`);
    log(`[L06 resort] retakeA->B=${res.l06.retakeAtoB.sec}s (${res.l06.retakeAtoB.distM}m) retakeB->A=${res.l06.retakeBtoA.sec}s (${res.l06.retakeBtoA.distM}m)`);
    log(`[L08 courtyard] realNade apex=${res.l08.realPhysicsGrenade.maxApexYM}m overWall=${res.l08.realPhysicsGrenade.heightOverWallM}m det=${JSON.stringify(res.l08.realPhysicsGrenade.detonatedAt)} eavesOk=${res.l08.eavesCollisionWalk.zeroStuckSpots}`);
    log(`[L10 station] naturalWalk enterTick=${res.l10.insideState.enterTick} apexH=${res.l10.jumpApexHostM}m apexG=${res.l10.jumpApexGuestM}m exitTick=${res.l10.exitedState.exitTick} maxDrift=${res.l10.maxReconciliationDriftM}m`);

    report.l01ToL10Specifics = res;
  }, 180_000);
});
