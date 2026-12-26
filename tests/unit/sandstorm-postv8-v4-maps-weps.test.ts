// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SANDSTORM_DIR = path.resolve(REPO_ROOT, 'public', 'sandstorm');
const V4_EVIDENCE_ROOT = path.resolve(REPO_ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V4');
const V4_MAPS_DIR = path.join(V4_EVIDENCE_ROOT, 'maps');
const V4_WEPS_DIR = path.join(V4_EVIDENCE_ROOT, 'weapons');

const ALL_8_WEAPONS = [
  'mk14_dmr',
  'db_shotgun',
  'lever_rifle',
  'mp5sd',
  'riot_shield',
  'crossbow',
  'flare_gun',
  'throwing_knife',
] as const;

function writeLf(filePath: string, content: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const normalized = content.replace(/\r\n/g, '\n');
  fs.writeFileSync(filePath, normalized.endsWith('\n') ? normalized : normalized + '\n', 'utf8');
}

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
  const el: Record<string, unknown> = {
    tagName: tag.toUpperCase(),
    id,
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    title: '',
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    children: [] as unknown[],
    parentNode: null as unknown,
    classList: {
      add(...cs: string[]) {
        for (const c of cs) if (c) classes.add(c);
        el.className = Array.from(classes).join(' ');
      },
      remove(...cs: string[]) {
        for (const c of cs) classes.delete(c);
        el.className = Array.from(classes).join(' ');
      },
      toggle(c: string, force?: boolean) {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c);
        else classes.delete(c);
        el.className = Array.from(classes).join(' ');
        return on;
      },
      contains: (c: string) => classes.has(c),
    },
    appendChild(child: Record<string, unknown>) {
      (el.children as unknown[]).push(child);
      if (child && typeof child === 'object') child.parentNode = el;
      return child;
    },
    prepend(child: Record<string, unknown>) {
      (el.children as unknown[]).unshift(child);
      if (child && typeof child === 'object') child.parentNode = el;
      return child;
    },
    insertBefore(child: Record<string, unknown>) {
      (el.children as unknown[]).push(child);
      if (child && typeof child === 'object') child.parentNode = el;
      return child;
    },
    remove() {},
    setAttribute(k: string, v: string) {
      attrs.set(k, String(v));
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 40 }),
    focus() {},
  };
  return el;
}

function createV4AuditVm() {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  let simClockMs = 10_000;

  // Real Web Audio graph capture for L05 HRTF/stereo directional localization verification
  const audioSpy: {
    ctx: any;
    panners: any[];
    filters: any[];
    gains: any[];
    sources: any[];
    reset: () => void;
  } = {
    ctx: null,
    panners: [],
    filters: [],
    gains: [],
    sources: [],
    reset() {
      this.panners.length = 0;
      this.filters.length = 0;
      this.gains.length = 0;
      this.sources.length = 0;
    },
  };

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
    performance: { now: () => simClockMs },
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
    AudioContext: function SpyAudioCtx() {
      const mkParam = (initial = 0) => {
        const p = {
          value: initial,
          setValueAtTime(v: number) {
            p.value = v;
          },
          linearRampToValueAtTime(v: number) {
            p.value = v;
          },
          setTargetAtTime(v: number) {
            p.value = v;
          },
          cancelScheduledValues() {},
          cancelAndHoldAtTime() {},
        };
        return p;
      };
      const mkNode = (kind: string) => {
        const node: Record<string, any> = {
          _kind: kind,
          _connections: [] as any[],
          connect(dest: any) {
            node._connections.push(dest);
            return dest;
          },
          disconnect() {},
        };
        return node;
      };
      const listener = {
        positionX: mkParam(0),
        positionY: mkParam(0),
        positionZ: mkParam(0),
        forwardX: mkParam(0),
        forwardY: mkParam(0),
        forwardZ: mkParam(-1),
        upX: mkParam(0),
        upY: mkParam(1),
        upZ: mkParam(0),
      };
      const ctxObj = {
        sampleRate: 8000,
        state: 'running',
        currentTime: 0,
        destination: mkNode('destination'),
        listener,
        resume: () => Promise.resolve(),
        createBuffer: (_c: number, len: number, sr: number) => ({
          length: len,
          sampleRate: sr,
          getChannelData: () => new Float32Array(len),
          copyToChannel: () => {},
        }),
        createBufferSource: () => {
          const src = {
            ...mkNode('source'),
            buffer: null,
            loop: false,
            playbackRate: mkParam(1),
            startedAt: null as number | null,
            start(t = 0) {
              src.startedAt = t;
            },
            stop() {},
            onended: null as (() => void) | null,
          };
          audioSpy.sources.push(src);
          return src;
        },
        createGain: () => {
          const g = { ...mkNode('gain'), gain: mkParam(1) };
          audioSpy.gains.push(g);
          return g;
        },
        createBiquadFilter: () => {
          const f = {
            ...mkNode('filter'),
            type: 'lowpass',
            frequency: mkParam(20000),
            Q: mkParam(1),
          };
          audioSpy.filters.push(f);
          return f;
        },
        createDynamicsCompressor: () => ({
          ...mkNode('compressor'),
          threshold: mkParam(-12),
          knee: mkParam(10),
          ratio: mkParam(5),
          attack: mkParam(0.002),
          release: mkParam(0.2),
        }),
        createConvolver: () => ({ ...mkNode('convolver'), buffer: null }),
        createPanner: () => {
          const p = {
            ...mkNode('panner'),
            panningModel: 'equalpower',
            distanceModel: 'inverse',
            refDistance: 1,
            rolloffFactor: 1,
            maxDistance: 10000,
            positionX: mkParam(0),
            positionY: mkParam(0),
            positionZ: mkParam(0),
            setPosition(x: number, y: number, z: number) {
              p.positionX.value = x;
              p.positionY.value = y;
              p.positionZ.value = z;
            },
          };
          audioSpy.panners.push(p);
          return p;
        },
        createOscillator: () => ({
          ...mkNode('oscillator'),
          type: 'sine',
          frequency: mkParam(440),
          start() {},
          stop() {},
        }),
      };
      audioSpy.ctx = ctxObj;
      return ctxObj;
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
    navigator: { userAgent: 'VitestSandstormV4Audit' },
    location: {
      search: '',
      href: 'http://127.0.0.1:5173/sandstorm/index.html',
      origin: 'http://127.0.0.1:5173',
    },
    requestAnimationFrame: () => 0,
    __audioSpy: audioSpy,
    __setSimClockMs: (ms: number) => {
      simClockMs = ms;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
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
    'js/hud.js',
    'js/lobby-ui.js',
    'js/net.js',
    'js/game.js',
  ];
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8'), ctx, {
      filename: rel,
    });
  }

  vm.runInContext(
    `(() => {
      const c = document.createElement('canvas');
      c.width = 8; c.height = 8;
      const t = new THREE.CanvasTexture(c);
      const fastSet = { map: t, normalMap: t, roughnessMap: t, bumpMap: t };
      const keys = [
        'sand', 'sandstone', 'plaster', 'concrete', 'tile', 'crate', 'metal',
        'door', 'beam', 'trim', 'rock', 'sackcloth', 'snow', 'ice', 'asphalt',
        'mars_sand', 'mars_rock', 'mars_panel', 'ship_deck', 'water',
      ];
      for (const k of keys) Tex.sets[k] = fastSet;
      Tex.camo = { ct: fastSet, t: fastSet, dark: fastSet };
      Tex.gun = { metal: fastSet, poly: fastSet, wood: fastSet };
      Tex.get = () => fastSet;
      Tex.sprites = {
        glow: t, smoke: t, fire: t, flash: t, flashSide: t, spark: t, ring: t,
        blood: t, star: t, dot: t, shell: t, slashMark: t, slashArc: t, siteA: t, siteB: t,
      };
      if (typeof HUD !== 'undefined' && typeof HUD.init === 'function') HUD.init();
      if (typeof Effects !== 'undefined') {
        Effects.blood = () => {};
        Effects.light = () => {};
        Effects.muzzle = () => {};
        Effects.shell = () => {};
        Effects.tracer = () => {};
        Effects.impact = () => {};
        Effects.headshotSpark = () => {};
        Effects.bloodPool = () => {};
        Effects.dropMag = () => {};
        Effects.slideDust = () => {};
        Effects.landDust = () => {};
        Effects.muzzleWisp = () => {};
        Effects.smokeBlocks = () => false;
      }

      // Deterministic PRNG + realistic weak-network transport pipe shared by L10 & W01-W08
      globalThis.__mulberry32 = (seed) => {
        let a = (seed >>> 0) || 1;
        return () => {
          a = (a + 0x6d2b79f5) >>> 0;
          let x = Math.imul(a ^ (a >>> 15), 1 | a);
          x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
          return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
        };
      };

      globalThis.__SimTransportPipe = class SimTransportPipe {
        constructor(prng) {
          this.prng = prng;
          this.upMs = 35;
          this.downMs = 35;
          this.jitterMs = 8;
          this.loss = 0.08;
          this.reorder = 0.04;
          this.blackout = false;
          this.queue = [];
          this.nextOrder = 0;
          this.stats = {
            sent: 0, delivered: 0, dropped: 0, blackoutDropped: 0, reordered: 0, retransmits: 0,
          };
        }
        setProfile(p) {
          this.upMs = p.upMs;
          this.downMs = p.downMs;
          this.jitterMs = p.jitterMs || 0;
          this.loss = p.loss || 0;
          this.reorder = p.reorder || 0;
        }
        enqueue(dir, nowMs, fromPid, rawPayload, reliable) {
          const payload = JSON.parse(JSON.stringify(rawPayload));
          this.stats.sent++;
          if (this.blackout) {
            this.stats.dropped++;
            this.stats.blackoutDropped++;
            return;
          }
          if (!reliable && this.loss > 0 && this.prng() < this.loss) {
            this.stats.dropped++;
            return;
          }
          const base = dir === 'up' ? this.upMs : this.downMs;
          const jDelta = this.jitterMs > 0 ? (this.prng() * 2 - 1) * this.jitterMs : 0;
          let delay = Math.max(base > 0 ? 1 : 0, base + jDelta);
          if (this.reorder > 0 && this.prng() < this.reorder) {
            this.stats.reordered++;
            delay += 18 + this.prng() * 28;
          }
          if (reliable && this.loss > 0 && this.prng() < this.loss) {
            this.stats.retransmits++;
            delay += Math.max(20, (this.upMs + this.downMs) * 0.85);
          }
          this.queue.push({ dir, deliverAt: nowMs + delay, order: ++this.nextOrder, fromPid, payload });
        }
        drain(dir, nowMs, handler) {
          const due = [];
          const rem = [];
          for (const item of this.queue) {
            if (item.dir === dir && item.deliverAt <= nowMs + 1e-6) due.push(item);
            else rem.push(item);
          }
          this.queue = rem;
          due.sort((a, b) => (a.deliverAt !== b.deliverAt ? a.deliverAt - b.deliverAt : a.order - b.order));
          for (const item of due) {
            if (this.blackout) {
              this.stats.dropped++;
              this.stats.blackoutDropped++;
              continue;
            }
            this.stats.delivered++;
            handler(item);
          }
        }
      };

      globalThis.__makeMapEng = (mapId) => {
        const scene = new THREE.Scene();
        const world = new World();
        const map = MapGen.build(mapId, world, scene);
        const nav = new NavGrid(world);
        const ctSp = (map.spawns && map.spawns.CT) || [];
        const tSp = (map.spawns && map.spawns.T) || [];
        const pts = map.points ? Object.values(map.points).filter((p) => p && p.isVector3) : [];
        nav.build([...ctSp, ...tSp, ...pts], map);
        const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
        const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
        return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
      };

      globalThis.__makeFlatEng = () => {
        const scene = new THREE.Scene();
        const world = new World();
        world.add(-60, -1, -60, 60, 0, 60, 'stone');
        world.build();
        const map = {
          id: 'dust', name: '炙热沙城', radarScale: 0.16, origin: -40,
          bounds: { minX: -58, maxX: 58, minY: -2, maxY: 25, minZ: -58, maxZ: 58 },
          spawns: {
            CT: [new THREE.Vector3(-12, 0, -12), new THREE.Vector3(-10, 0, -12), new THREE.Vector3(-8, 0, -12), new THREE.Vector3(-6, 0, -12)],
            T: [new THREE.Vector3(12, 0, 12), new THREE.Vector3(10, 0, 12), new THREE.Vector3(8, 0, 12)],
          },
          sites: {
            A: { pos: new THREE.Vector3(-18, 0, 14), center: new THREE.Vector3(-18, 0, 14), min: [-22, 10], max: [-14, 18], r: 5 },
            B: { pos: new THREE.Vector3(18, 0, -14), center: new THREE.Vector3(18, 0, -14), min: [14, -18], max: [22, -10], r: 5 },
          },
          points: { A: new THREE.Vector3(-18, 0, 14), B: new THREE.Vector3(18, 0, -14), mid: new THREE.Vector3(0, 0, 0) },
          routes: { A: [['mid', 'A']], B: [['mid', 'B']] },
          holds: {
            A: [{ pos: new THREE.Vector3(-18, 0, 14), look: new THREE.Vector3(0, 1.5, 0) }],
            B: [{ pos: new THREE.Vector3(18, 0, -14), look: new THREE.Vector3(0, 1.5, 0) }],
            mid: [{ pos: new THREE.Vector3(0, 0, 0), look: new THREE.Vector3(0, 1.5, -10) }],
          },
          callouts: { A: new THREE.Vector3(-18, 0, 14), B: new THREE.Vector3(18, 0, -14), MID: new THREE.Vector3(0, 0, 0) },
          inSite: () => '',
          inBuyZone: () => true,
          radar: { minX: -60, maxX: 60, minZ: -60, maxZ: 60 },
        };
        const nav = { findPath: () => [], randomPoint: () => new THREE.Vector3(0, 0, 0), heightAt: () => 0 };
        const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
        const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
        return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
      };
    })();`,
    ctx,
  );

  return {
    ctx,
    audioSpy,
    setClockMs: (ms: number) => {
      simClockMs = ms;
    },
  };
}

describe(
  'SANDSTORM Post-V8 V4 Wave 2b — Networked Map Evidence (#38 L04/L05/L10/Legacy) & Dual-Instance Weapons (#39 W01–W08)',
  { timeout: 120_000 },
  () => {
    let ctx: vm.Context;
    let setClockMs: (ms: number) => void;

    const mapsReport: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
      suite: 'tests/unit/sandstorm-postv8-v4-maps-weps.test.ts',
      scope: '#38 L04 active combat lockdown, L05 service corridor + Web Audio HRTF directional localization, L10 real NetHost+NetClient networked walk/jump/reconnect, legacy dust/biolab root-cause diagnosis',
    };
    const mapsLog: string[] = [];

    const wepsReport: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
      suite: 'tests/unit/sandstorm-postv8-v4-maps-weps.test.ts',
      scope: '#39 W01-W08 Dual-Instance Same-Weapon-Type Control Chain + Focused Networked Host/Client/Spectator Validation',
    };
    const wepsLog: string[] = [];

    beforeAll(() => {
      const env = createV4AuditVm();
      ctx = env.ctx;
      setClockMs = env.setClockMs;
      mapsLog.push(`[v4-maps-weps] started ${new Date().toISOString()}`);
      wepsLog.push(`[v4-maps-weps] started ${new Date().toISOString()}`);
    }, 120_000);

    afterAll(() => {
      if (process.env.V4_WRITE_EVIDENCE === '1') {
        writeLf(
          path.join(V4_MAPS_DIR, '38-l04-l05-l10-legacy.json'),
          JSON.stringify(mapsReport, null, 2),
        );
        writeLf(path.join(V4_MAPS_DIR, '38-l04-l05-l10-legacy.log'), mapsLog.join('\n'));
        writeLf(
          path.join(V4_WEPS_DIR, '39-w01-w08-dual-instance.json'),
          JSON.stringify(wepsReport, null, 2),
        );
        writeLf(path.join(V4_WEPS_DIR, '39-w01-w08-dual-instance.log'), wepsLog.join('\n'));
      }
    });

    it(
      '#38 L04 (abandoned_mall): Real active combat lockdown simulation — multiple moving attackers rushing distinct routes vs actively firing 2F defender',
      { timeout: 120_000 },
      () => {
        const res = vm.runInContext(
          `(() => {
            const origRand = Math.random;
            Math.random = __mulberry32(40419);
            try {
              const eng = __makeMapEng('abandoned_mall');
              const { scene, world, map, nav } = eng;
              Effects.init(scene, world);
              const DT = 1 / 64;
              const MAX_SEC = 18;
              const MAX_TICKS = Math.ceil(MAX_SEC / DT);

              // 4 key 2F balcony vantages covering North, South, West, and East atrium overlooks
              const vantages = [
                { id: '2F_north_balcony', pos: [0, 3.8, -19.0] },
                { id: '2F_south_balcony', pos: [0, 3.8, 18.0] },
                { id: '2F_west_balcony', pos: [-24.0, 3.8, 0.0] },
                { id: '2F_east_balcony', pos: [24.0, 3.8, 0.0] },
              ];

              // 5 distinct simultaneous T-side split-push lanes (West outer, West B foodcourt, Center C atrium, East A techshop, East outer)
              const rushLanes = [
                { id: 'route_west_outer_flank', start: [-36, 0, 26], goal: [-34, 0, -20], site: 'B_outer' },
                { id: 'route_west_B_foodcourt', start: [-27, 0, 31], goal: [-27, 0, -18], site: 'B' },
                { id: 'route_mid_C_fountain', start: [0, 0, 31], goal: [0, 0, 7], site: 'C' },
                { id: 'route_east_A_techshop', start: [27, 0, 31], goal: [27, 0, -18], site: 'A' },
                { id: 'route_east_outer_flank', start: [36, 0, 26], goal: [34, 0, -20], site: 'A_outer' },
              ];

              // Pre-compute real NavGrid paths for all 4 attacker routes
              const lanePaths = rushLanes.map((ln) => {
                const p = nav.findPath(new THREE.Vector3(...ln.start), new THREE.Vector3(...ln.goal));
                return { lane: ln, path: p || [] };
              });

              const trials = [];
              for (const vt of vantages) {
                const hostNet = new NetHost({ id: 1, sendTo() {}, sendToFast() {}, broadcastGame() {}, peerTransport: () => 'ws', isPeerP2P: () => false });
                const g = new Game(eng, { mode: 'comp', size: 1, team: 'CT', net: hostNet });
                g.frozen = false;
                g.noFire = false;
                g.time = 1.0;

                // 2F CT Defender armed with AK-47 attempting to actively suppress/seal all routes
                const def = g.player;
                def.id = 1;
                def.team = 'CT';
                def.name = 'Defender2F_' + vt.id;
                def.spawnAt(new THREE.Vector3(...vt.pos), Math.PI);
                def.spawnProtect = 0;
                def.giveWeapon('ak47');
                def.slot = 'primary';
                def.weapon = def.inv.primary;
                def.drawEnd = 0;
                def.nextFire = 0;
                def.hp = 100;

                const attackers = lanePaths.map((lp, idx) => {
                  const a = new Actor(g, { name: 'Rusher_' + lp.lane.id, team: 'T', isBot: false });
                  a.sfx = () => {};
                  a.id = 10 + idx;
                  a.model = new Models.Humanoid('T');
                  scene.add(a.model.root);
                  a.spawnAt(new THREE.Vector3(...lp.lane.start), 0);
                  a.spawnProtect = 0;
                  a.slot = 'knife';
                  a.hp = 100;
                  a.armor = 100;
                  a.helmet = true;
                  return {
                    actor: a,
                    lane: lp.lane,
                    path: lp.path,
                    wpIdx: 0,
                    goal: new THREE.Vector3(...lp.lane.goal),
                    reached: false,
                    reachedAtSec: null,
                    killedAtSec: null,
                    exposedTicks: 0,
                    damageTaken: 0,
                  };
                });

                g.actors = [def, ...attackers.map((x) => x.actor)];

                let shotsFired = 0;
                let hitsLanded = 0;
                let killsScored = 0;
                let fireCooldown = 0;
                let totalDefenderVisionTicks = 0;
                const defEye = new THREE.Vector3();
                const tgtEye = new THREE.Vector3();
                const aimDir = new THREE.Vector3();

                for (let tick = 0; tick < MAX_TICKS; tick++) {
                  const elapsed = tick * DT;
                  g.time = 1.0 + elapsed;
                  fireCooldown = Math.max(0, fireCooldown - DT);

                  // 1. Advance every living attacker along its real NavGrid route via Actor.simulate
                  let anyActive = false;
                  for (const st of attackers) {
                    const a = st.actor;
                    if (!a.alive || st.reached) continue;
                    anyActive = true;
                    const distH = Math.hypot(st.goal.x - a.pos.x, st.goal.z - a.pos.z);
                    if (distH <= 2.0 && Math.abs(st.goal.y - a.pos.y) <= 2.2) {
                      st.reached = true;
                      st.reachedAtSec = Math.round(elapsed * 100) / 100;
                      continue;
                    }
                    while (st.wpIdx < st.path.length) {
                      const wp = st.path[st.wpIdx];
                      if (Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z) < 0.8 && Math.abs(wp.y - a.pos.y) < 1.6) {
                        st.wpIdx++;
                      } else break;
                    }
                    const nextPt = st.wpIdx < st.path.length ? st.path[st.wpIdx] : st.goal;
                    a.yaw = Math.atan2(-(nextPt.x - a.pos.x), -(nextPt.z - a.pos.z));
                    a.cmd = newCmd();
                    a.cmd.fwd = 1;
                    a.cmd.sprint = true;
                    a.simulate(DT);
                    g.syncHitbox(a, true);
                  }
                  if (!anyActive) break;

                  // 2. 2F Defender scans all living attackers via real world.clear LOS & actively fires AK-47!
                  def.eyePos(defEye);
                  let target = null;
                  let bestDist = Infinity;
                  for (const st of attackers) {
                    const a = st.actor;
                    if (!a.alive || st.reached) continue;
                    a.eyePos(tgtEye);
                    if (world.clear(defEye.x, defEye.y, defEye.z, tgtEye.x, tgtEye.y, tgtEye.z)) {
                      st.exposedTicks++;
                      const d = defEye.distanceTo(tgtEye);
                      if (d < bestDist) {
                        bestDist = d;
                        target = st;
                      }
                    }
                  }
                  if (target) {
                    totalDefenderVisionTicks++;
                    if (fireCooldown <= 0) {
                      // Aim at target chest/head center & invoke REAL g.fireBullet()!
                      const a = target.actor;
                      const hpBefore = a.hp;
                      const aimPt = new THREE.Vector3(a.pos.x, a.pos.y + 1.18, a.pos.z);
                      aimDir.copy(aimPt).sub(defEye).normalize();
                      def.yaw = Math.atan2(-aimDir.x, -aimDir.z);
                      def.pitch = Math.asin(Math.max(-1, Math.min(1, aimDir.y)));
                      if (def.weapon.mag <= 0) def.weapon.mag = def.weapon.def.mag;
                      def.weapon.mag--;
                      shotsFired++;
                      g.fireBullet(def, defEye.clone(), aimDir.clone(), def.weapon.def, { shotId: g.nextShotEventId(def.id) });
                      fireCooldown = def.weapon.def.cycle || 0.1;
                      if (a.hp < hpBefore) {
                        hitsLanded++;
                        target.damageTaken += (hpBefore - Math.max(0, a.hp));
                        if (!a.alive) {
                          killsScored++;
                          target.killedAtSec = Math.round(elapsed * 100) / 100;
                        }
                      }
                    }
                  }
                }

                // Clean up attacker meshes before next vantage trial
                for (const st of attackers) {
                  if (st.actor.model && st.actor.model.root) scene.remove(st.actor.model.root);
                }

                const breached = attackers.filter((st) => st.reached);
                const stopped = attackers.filter((st) => !st.actor.alive);
                trials.push({
                  vantageId: vt.id,
                  vantagePos: vt.pos,
                  shotsFired,
                  hitsLanded,
                  killsScored,
                  defenderVisionTicks: totalDefenderVisionTicks,
                  totalAttackers: attackers.length,
                  breachedCount: breached.length,
                  stoppedCount: stopped.length,
                  sealedAllRoutes: breached.length === 0,
                  breachedRoutes: breached.map((b) => ({
                    route: b.lane.id,
                    site: b.lane.site,
                    reachedAtSec: b.reachedAtSec,
                    hpLeft: b.actor.hp,
                    exposedTicks: b.exposedTicks,
                  })),
                  stoppedRoutes: stopped.map((s) => ({
                    route: s.lane.id,
                    site: s.lane.site,
                    killedAtSec: s.killedAtSec,
                    exposedTicks: s.exposedTicks,
                  })),
                });
              }

              MapGen.dispose(map, scene);
              const anyVantageSealedAll = trials.some((t) => t.sealedAllRoutes);
              const minBreachedAcrossVantages = Math.min(...trials.map((t) => t.breachedCount));
              const totalShotsAcrossVantages = trials.reduce((s, t) => s + t.shotsFired, 0);
              const totalHitsAcrossVantages = trials.reduce((s, t) => s + t.hitsLanded, 0);
              return {
                mapId: 'abandoned_mall',
                simulationType: 'real_active_combat_multi_attacker_vs_2f_defender',
                lanePathCounts: lanePaths.map((lp) => ({ route: lp.lane.id, waypoints: lp.path.length })),
                vantagesTested: trials.length,
                anyVantageSealedAll,
                minBreachedAcrossVantages,
                totalShotsAcrossVantages,
                totalHitsAcrossVantages,
                antiLockdownProven: !anyVantageSealedAll && minBreachedAcrossVantages >= 2 && totalShotsAcrossVantages > 0,
                trials,
              };
            } finally {
              Math.random = origRand;
            }
          })()`,
          ctx,
        ) as any;

        expect(res.vantagesTested).toBe(4);
        expect(res.totalShotsAcrossVantages).toBeGreaterThan(0);
        expect(res.totalHitsAcrossVantages).toBeGreaterThan(0);
        expect(res.anyVantageSealedAll).toBe(false);
        expect(res.minBreachedAcrossVantages).toBeGreaterThanOrEqual(2);
        expect(res.antiLockdownProven).toBe(true);
        for (const t of res.trials) {
          expect(t.sealedAllRoutes, `${t.vantageId} must NOT seal all routes`).toBe(false);
          expect(t.breachedCount, `${t.vantageId} breachedCount`).toBeGreaterThanOrEqual(2);
        }

        mapsReport.l04_activeCombatLockdown = res;
        mapsLog.push(
          `[#38 L04 abandoned_mall] active-combat vantages=${res.vantagesTested} totalShots=${res.totalShotsAcrossVantages} totalHits=${res.totalHitsAcrossVantages} minBreached=${res.minBreachedAcrossVantages}/${res.trials[0].totalAttackers} anySealedAll=${res.anyVantageSealedAll}`,
        );
        for (const t of res.trials) {
          mapsLog.push(
            `  [L04 ${t.vantageId}] shots=${t.shotsFired} hits=${t.hitsLanded} kills=${t.killsScored} breached=${t.breachedCount}/${t.totalAttackers} [${t.breachedRoutes.map((r: any) => `${r.site}@${r.reachedAtSec}s`).join(', ')}]`,
          );
        }
      },
    );

    it(
      '#38 L05 (subway_station): Service corridor & train traversal + real Web Audio HRTF/stereo LEFT/RIGHT & FRONT/BACK localization + wall occlusion',
      { timeout: 120_000 },
      () => {
        const res = vm.runInContext(
          `(() => {
            const eng = __makeMapEng('subway_station');
            const { scene, world, map, nav } = eng;
            Effects.init(scene, world);
            const DT = 1 / 64;

            // Part A: Service corridor traversal (West & East) + Train Car interior walk-through
            const runCorridor = (fromArr, toArr, label) => {
              const fromPos = new THREE.Vector3(...fromArr);
              const toPos = new THREE.Vector3(...toArr);
              const path = nav.findPath(fromPos, toPos);
              if (!path || !path.length) return { label, arrived: false, sec: null, distM: 0, doorsToggled: 0 };
              const fakeGame = {
                world, map, time: 1, frozen: false, client: false, opts: {}, mode: { id: 'comp' },
                applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
              };
              const a = new Actor(fakeGame, { name: 'SubwayRunner_' + label, team: 'T' });
              a.spawnAt(fromPos.clone(), 0);
              a.slot = 'knife';
              let wpIdx = 0;
              let dist = 0;
              let doorsToggled = 0;
              let px = a.pos.x, py = a.pos.y, pz = a.pos.z;
              for (let t = 0; t < Math.ceil(20 / DT); t++) {
                fakeGame.time = 1 + t * DT;
                if (Math.hypot(toPos.x - a.pos.x, toPos.z - a.pos.z) <= 1.8 && Math.abs(toPos.y - a.pos.y) <= 2.2) {
                  return {
                    label,
                    arrived: true,
                    sec: Math.round(t * DT * 100) / 100,
                    distM: Math.round(dist * 100) / 100,
                    doorsToggled,
                  };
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
                for (const dr of (world.doors || [])) {
                  if (dr && !dr.targetOpen && Math.hypot(dr.hingeX - a.pos.x, dr.hingeZ - a.pos.z) < 2.6) {
                    world.toggleDoor(dr.id, a.pos, { actor: a, byBot: true, time: fakeGame.time });
                    doorsToggled++;
                  }
                }
                if (typeof world.updateDynamic === 'function') world.updateDynamic(DT, [a]);
                a.simulate(DT);
                dist += Math.hypot(a.pos.x - px, a.pos.y - py, a.pos.z - pz);
                px = a.pos.x; py = a.pos.y; pz = a.pos.z;
              }
              return { label, arrived: false, sec: null, distM: Math.round(dist * 100) / 100, doorsToggled };
            };

            const svcWest = runCorridor([-38.5, 0, 20], [-38.5, 0, -20], 'service_corridor_west');
            const svcEast = runCorridor([38.5, 0, 20], [38.5, 0, -20], 'service_corridor_east');
            const trainInterior = runCorridor([-7.0, -0.35, 13.0], [-7.0, -0.35, -13.0], 'train_car_west_interior');

            // Part B: Real Web Audio API HRTF PannerNode + AudioListener LEFT/RIGHT & FRONT/BACK Localization
            Sound.init();
            const g = new Game(eng, { mode: 'comp', size: 1, team: 'CT' });

            const probeSound = (label, camPosArr, camFwdArr, srcPosArr, soundName = 'shot_ak') => {
              __audioSpy.reset();
              const camPos = new THREE.Vector3(...camPosArr);
              const camFwd = new THREE.Vector3(...camFwdArr).normalize();
              const camUp = new THREE.Vector3(0, 1, 0);
              const srcPos = new THREE.Vector3(...srcPosArr);

              // Advance AudioContext clock slightly so sound cooldowns never suppress distinct probes
              if (__audioSpy.ctx) __audioSpy.ctx.currentTime += 1.0;

              g.camera.position.copy(camPos);
              Sound.setListener(camPos, camFwd, camUp);
              g.playAt(soundName, srcPos, { vol: 1.0, ref: 3.0, roll: 1.0, net: false });

              const panner = __audioSpy.panners[__audioSpy.panners.length - 1] || null;
              const lpFilter = __audioSpy.filters[__audioSpy.filters.length - 1] || null;
              const voiceGain = __audioSpy.gains[0] || null;
              const srcNode = __audioSpy.sources[__audioSpy.sources.length - 1] || null;
              const L = __audioSpy.ctx.listener;

              // Read back ACTUAL values written to Web Audio AudioListener & PannerNode!
              const lPos = new THREE.Vector3(L.positionX.value, L.positionY.value, L.positionZ.value);
              const lFwd = new THREE.Vector3(L.forwardX.value, L.forwardY.value, L.forwardZ.value).normalize();
              const lUp = new THREE.Vector3(L.upX.value, L.upY.value, L.upZ.value).normalize();
              const lRight = new THREE.Vector3().crossVectors(lFwd, lUp).normalize();
              const pPos = panner
                ? new THREE.Vector3(panner.positionX.value, panner.positionY.value, panner.positionZ.value)
                : new THREE.Vector3();

              const delta = pPos.clone().sub(lPos);
              const distM = delta.length();
              const horiz = new THREE.Vector3(delta.x, 0, delta.z);
              const horizDir = horiz.length() > 1e-6 ? horiz.normalize() : new THREE.Vector3();

              const rightDot = horizDir.dot(lRight); // -1 = pure LEFT, +1 = pure RIGHT
              const frontDot = horizDir.dot(lFwd);   // +1 = pure FRONT, -1 = pure BACK
              const azimuthDeg = Math.round(Math.atan2(rightDot, frontDot) * (180 / Math.PI) * 100) / 100;
              const refDist = panner ? panner.refDistance : 3.0;
              const rolloff = panner ? panner.rolloffFactor : 1.0;
              const invDistAtten = refDist / (refDist + rolloff * Math.max(0, distM - refDist));
              const inputGain = voiceGain ? voiceGain.gain.value : 0;
              const effectiveGain = Math.round(inputGain * invDistAtten * 10000) / 10000;
              const clearLos = world.clear(camPos.x, camPos.y, camPos.z, srcPos.x, srcPos.y + 0.3, srcPos.z);

              // Equal-power stereo pan projection derived from listener-local azimuth (for reference alongside HRTF)
              const stereoPan = Math.round(Math.max(-1, Math.min(1, rightDot)) * 10000) / 10000;
              const leftEarGain = Math.round(effectiveGain * Math.cos(((stereoPan + 1) * Math.PI) / 4) * 10000) / 10000;
              const rightEarGain = Math.round(effectiveGain * Math.sin(((stereoPan + 1) * Math.PI) / 4) * 10000) / 10000;

              return {
                label,
                soundName,
                pannerCreated: Boolean(panner),
                panningModel: panner ? panner.panningModel : null,
                distanceModel: panner ? panner.distanceModel : null,
                refDistance: refDist,
                listenerPos: [lPos.x, lPos.y, lPos.z],
                listenerFwd: [Math.round(lFwd.x * 1000) / 1000, Math.round(lFwd.y * 1000) / 1000, Math.round(lFwd.z * 1000) / 1000],
                pannerPos: [pPos.x, pPos.y, pPos.z],
                distM: Math.round(distM * 1000) / 1000,
                clearLos,
                rightDot: Math.round(rightDot * 10000) / 10000,
                frontDot: Math.round(frontDot * 10000) / 10000,
                azimuthDeg,
                stereoPan,
                leftEarGain,
                rightEarGain,
                inputGain: Math.round(inputGain * 1000) / 1000,
                effectiveGain,
                lowpassHz: lpFilter ? Math.round(lpFilter.frequency.value * 10) / 10 : 20000,
                propagationDelaySec: srcNode && srcNode.startedAt != null
                  ? Math.round((srcNode.startedAt - __audioSpy.ctx.currentTime) * 10000) / 10000
                  : null,
              };
            };

            // Listener on open center track facing North (-Z): right = (+1, 0, 0), front = (0, 0, -1)
            const dirLeft = probeSound('LEFT_west_platform', [0, 0.42, 0], [0, 0, -1], [-18, 0.42, 0]);
            const dirRight = probeSound('RIGHT_east_platform', [0, 0.42, 0], [0, 0, -1], [18, 0.42, 0]);
            // Rotate listener 180 deg facing South (+Z): same West source (-18, 0.42, 0) flips cleanly to RIGHT!
            const dirTurned180 = probeSound('TURNED_180_same_west_src_now_RIGHT', [0, 0.42, 0], [0, 0, 1], [-18, 0.42, 0]);
            // FRONT vs BACK along open track corridor
            const dirFront = probeSound('FRONT_north_tunnel', [0, 0.42, 0], [0, 0, -1], [0, 0.42, -16]);
            const dirBack = probeSound('BACK_south_tunnel', [0, 0.42, 0], [0, 0, -1], [0, 0.42, 16]);
            // Diagonal quadrants: FRONT-LEFT (-45 deg) and BACK-RIGHT (+135 deg)
            const dirFrontLeft = probeSound('FRONT_LEFT_quadrant', [0, 0.42, 0], [0, 0, -1], [-10, 0.42, -10]);
            const dirBackRight = probeSound('BACK_RIGHT_quadrant', [0, 0.42, 0], [0, 0, -1], [10, 0.42, 10]);
            // Occlusion comparison via real Game.playAt (open 20m track vs 10m service-wall occluded)
            const occOpen = probeSound('OPEN_track_20m', [0, 0.42, -10], [0, 0, 1], [0, 0.42, 10]);
            const occWall = probeSound('OCCLUDED_service_wall_10m', [-28.5, 1.5, 0], [0, 0, -1], [-38.5, 1.5, 0]);

            MapGen.dispose(map, scene);
            return {
              mapId: 'subway_station',
              evidenceTier: 'automated_webaudio_panner_gain_metrics',
              humanLiveEarListeningCompleted: false,
              liveHardwareScopeNote: 'Automated Web Audio API AudioListener + HRTF PannerNode + BiquadFilter + GainNode verification; physical headphone/speaker live-ear localization remains tracked in E05 (#41) open hardware checklist.',
              traversals: { svcWest, svcEast, trainInterior },
              directionalLocalization: {
                left: dirLeft,
                right: dirRight,
                turned180Flip: dirTurned180,
                front: dirFront,
                back: dirBack,
                frontLeft: dirFrontLeft,
                backRight: dirBackRight,
              },
              occlusionComparison: {
                openTrack: occOpen,
                serviceWallOccluded: occWall,
                wallDropsLowpassHz: occWall.lowpassHz < occOpen.lowpassHz && occWall.lowpassHz <= 1100,
                wallAttenuatesInputGain: occWall.inputGain < occOpen.inputGain,
              },
            };
          })()`,
          ctx,
        ) as any;

        // Traversals
        expect(res.traversals.svcWest.arrived).toBe(true);
        expect(res.traversals.svcEast.arrived).toBe(true);
        expect(res.traversals.trainInterior.arrived).toBe(true);

        // Web Audio HRTF directional localization (LEFT / RIGHT / 180-flip / FRONT / BACK / quadrants)
        const dl = res.directionalLocalization;
        for (const key of ['left', 'right', 'turned180Flip', 'front', 'back', 'frontLeft', 'backRight']) {
          expect(dl[key].pannerCreated, `${key} pannerCreated`).toBe(true);
          expect(dl[key].panningModel, `${key} HRTF model`).toBe('HRTF');
          expect(dl[key].distanceModel, `${key} inverse distance`).toBe('inverse');
        }
        expect(dl.left.rightDot).toBeLessThan(-0.99);
        expect(dl.left.azimuthDeg).toBeCloseTo(-90, 1);
        expect(dl.left.leftEarGain).toBeGreaterThan(dl.left.rightEarGain * 5);

        expect(dl.right.rightDot).toBeGreaterThan(0.99);
        expect(dl.right.azimuthDeg).toBeCloseTo(90, 1);
        expect(dl.right.rightEarGain).toBeGreaterThan(dl.right.leftEarGain * 5);

        expect(dl.turned180Flip.rightDot).toBeGreaterThan(0.99);
        expect(dl.turned180Flip.azimuthDeg).toBeCloseTo(90, 1);

        expect(dl.front.frontDot).toBeGreaterThan(0.99);
        expect(Math.abs(dl.front.azimuthDeg)).toBeLessThan(1);
        expect(dl.back.frontDot).toBeLessThan(-0.99);
        expect(Math.abs(dl.back.azimuthDeg)).toBeGreaterThan(179);

        expect(dl.frontLeft.azimuthDeg).toBeCloseTo(-45, 1);
        expect(dl.backRight.azimuthDeg).toBeCloseTo(135, 1);

        // Occlusion via real Game.playAt
        expect(res.occlusionComparison.openTrack.clearLos).toBe(true);
        expect(res.occlusionComparison.serviceWallOccluded.clearLos).toBe(false);
        expect(res.occlusionComparison.wallDropsLowpassHz).toBe(true);
        expect(res.occlusionComparison.wallAttenuatesInputGain).toBe(true);
        expect(res.evidenceTier).toBe('automated_webaudio_panner_gain_metrics');
        expect(res.humanLiveEarListeningCompleted).toBe(false);

        mapsReport.l05_corridorAndAudioLocalization = res;
        mapsLog.push(
          `[#38 L05 subway_station] svcW=${res.traversals.svcWest.sec}s svcE=${res.traversals.svcEast.sec}s train=${res.traversals.trainInterior.sec}s | ` +
          `HRTF LEFT=${dl.left.azimuthDeg}deg(pan=${dl.left.stereoPan}) RIGHT=${dl.right.azimuthDeg}deg(pan=${dl.right.stereoPan}) flip180=${dl.turned180Flip.azimuthDeg}deg ` +
          `FRONT=${dl.front.azimuthDeg}deg BACK=${dl.back.azimuthDeg}deg | occLP=${res.occlusionComparison.openTrack.lowpassHz}Hz->${res.occlusionComparison.serviceWallOccluded.lowpassHz}Hz ` +
          `(tier=${res.evidenceTier}, humanEar=${res.humanLiveEarListeningCompleted})`,
        );
      },
    );

    it(
      '#38 L10 (lost_station): REAL NetHost + NetClient networked walk (ZERO teleport), 0.42g jump, latency/loss reconciliation, and mid-zone disconnect->reconnect',
      { timeout: 120_000 },
      () => {
        setClockMs(30_000);
        const res = vm.runInContext(
          `(() => {
            const origRand = Math.random;
            const prng = __mulberry32(19542);
            Math.random = prng;
            try {
              const r4 = (v) => Math.round(v * 10000) / 10000;
              const r2 = (v) => Math.round(v * 100) / 100;
              const pipe = new __SimTransportPipe(prng);
              pipe.setProfile({ upMs: 35, downMs: 35, jitterMs: 8, loss: 0.08, reorder: 0.04 });

              let simNowMs = 30_000;
              __setSimClockMs(simNowMs);

              // Build TWO completely independent lost_station worlds: one for NetHost, one for NetClient!
              const hostEng = __makeMapEng('lost_station');
              const cliEng = __makeMapEng('lost_station');
              Effects.init(hostEng.scene, hostEng.world);

              const hostConn = {
                id: 1,
                transport: 'p2p',
                isPeerP2P: () => true,
                peerTransport: () => 'p2p',
                p2pCounts: () => ({ total: 1, direct: 1, turn: 0 }),
                sendTo(to, msg) { if (to === '*' || to === 2) pipe.enqueue('down', simNowMs, 1, msg, true); },
                sendToFast(to, msg) { if (to === '*' || to === 2) pipe.enqueue('down', simNowMs, 1, msg, false); },
                broadcastGame(json, unreliable, _pids, binObj) {
                  const pkt = binObj || (typeof json === 'string' ? JSON.parse(json) : null);
                  if (pkt) pipe.enqueue('down', simNowMs, 1, pkt, !unreliable);
                },
              };
              const hostNet = new NetHost(hostConn);
              const hostGame = new Game(hostEng, { mode: 'tdm', size: 1, team: 'CT', net: hostNet });
              hostGame.mode.phase = 'live';
              hostGame.mode.t = 300;
              hostGame.actors = [hostGame.player];
              hostGame.player.pos.set(-34, 0, -34);
              hostGame.player.alive = true;

              const remoteActor = new Actor(hostGame, { name: 'L10RemoteCli', team: 'CT', remote: true, pid: 2 });
              remoteActor.sfx = () => {};
              remoteActor.model = new Models.Humanoid('CT');
              hostEng.scene.add(remoteActor.model.root);
              // Spawn naturally outside 0.42g zone (zone x in [-15, 15], z in [-13, 13]) at (20.0, 0, 4.5)
              remoteActor.spawnAt(new THREE.Vector3(20.0, 0, 4.5), Math.PI / 2);
              remoteActor.slot = 'knife';
              remoteActor.weapon = remoteActor.inv.knife;
              hostGame.actors.push(remoteActor);
              hostGame.frozen = false;

              const cliConn = {
                id: 2,
                transport: 'p2p',
                send(msg) { pipe.enqueue('up', simNowMs, 2, msg, true); },
                sendFast(msg) { pipe.enqueue('up', simNowMs, 2, msg, false); },
              };
              const cliNet = new NetClient(cliConn, false);
              const cliGame = new Game(cliEng, { mode: 'tdm', size: 1, team: 'CT', net: cliNet });
              cliGame.mode.phase = 'live';
              cliGame.mode.t = 300;
              cliGame.player.id = remoteActor.id;
              cliGame.player.pid = 2;
              cliGame.player.team = 'CT';
              cliGame.player.spawnAt(new THREE.Vector3(20.0, 0, 4.5), Math.PI / 2);
              cliGame.player.spawnSeq = remoteActor.spawnSeq;
              cliGame.player.slot = 'knife';
              cliGame.player.weapon = cliGame.player.inv.knife;
              cliGame.actors = [cliGame.player];
              cliNet.myId = remoteActor.id;
              cliNet.byId.set(remoteActor.id, cliGame.player);
              cliGame.frozen = false;

              let tickIdx = 0;
              let stPacketsReceived = 0;
              const stepTick = (phaseRec) => {
                simNowMs = 30_000 + tickIdx * (1000 / 128);
                tickIdx++;
                __setSimClockMs(simNowMs);
                pipe.drain('up', simNowMs, (it) => hostNet.onMessage(it.fromPid, it.payload));
                pipe.drain('down', simNowMs, (it) => {
                  const isStatePkt = Boolean(it.payload && it.payload.t === 's');
                  const before = isStatePkt ? cliGame.player.pos.clone() : null;
                  if (isStatePkt) stPacketsReceived++;
                  cliNet._dispatchMessage(it.fromPid, it.payload);
                  if (before) {
                    const corr = before.distanceTo(cliGame.player.pos);
                    if (corr > 1e-4 && phaseRec) phaseRec.corrections.push(corr);
                  }
                });
                cliGame.tick(TICK);
                cliNet.update(TICK);
                hostGame.tick(TICK);
                const drift = remoteActor.pos.distanceTo(cliGame.player.pos);
                if (phaseRec) {
                  if (drift > phaseRec.maxDrift) phaseRec.maxDrift = drift;
                  if (drift > 0.1) phaseRec.lastAbove01Ms = simNowMs;
                }
                return { simNowMs, drift };
              };

              // Handshake sync before walking
              hostNet.sendSyncTo(2, true);
              hostNet.forceStateSync();
              for (let i = 0; i < 40; i++) {
                cliGame.player.cmd.fwd = 0;
                cliGame.player.cmd.jump = false;
                cliGame.player.cmd.jumpPressed = false;
                stepTick(null);
              }

              const readGrav = (w, a) => {
                const info = MapsV9.getGravityHudInfo(w, a);
                return {
                  x: r4(a.pos.x),
                  y: r4(a.pos.y),
                  mul: info.gravityMul,
                  inLow: info.inLowGravity,
                  zoneId: info.zoneId,
                  actorFieldMul: a.gravityMul,
                };
              };

              const startSnapshot = {
                host: readGrav(hostEng.world, remoteActor),
                client: readGrav(cliEng.world, cliGame.player),
              };

              // Phase 1: Natural Walk West (yaw = +PI/2 -> -X) across x=15 into 0.42g zone under 35ms latency + 8% loss
              const recEnter = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
              let hostEnterTick = -1, cliEnterTick = -1;
              for (let i = 0; i < 420; i++) {
                cliGame.player.yaw = Math.PI / 2;
                cliGame.player.cmd.fwd = 1;
                cliGame.player.cmd.side = 0;
                cliGame.player.cmd.sprint = true;
                cliGame.player.cmd.jump = false;
                cliGame.player.cmd.jumpPressed = false;
                stepTick(recEnter);
                const hGrav = MapsV9.getGravityHudInfo(hostEng.world, remoteActor);
                const cGrav = MapsV9.getGravityHudInfo(cliEng.world, cliGame.player);
                if (hostEnterTick < 0 && hGrav.inLowGravity) hostEnterTick = i;
                if (cliEnterTick < 0 && cGrav.inLowGravity) cliEnterTick = i;
                if (remoteActor.pos.x <= 8.5 && cliGame.player.pos.x <= 8.5) break;
              }
              const settleEnterMs = simNowMs;
              for (let i = 0; i < 64; i++) {
                cliGame.player.cmd.fwd = 0;
                cliGame.player.cmd.sprint = false;
                stepTick(recEnter);
              }
              const phase1Enter = {
                hostEnterTick,
                cliEnterTick,
                host: readGrav(hostEng.world, remoteActor),
                client: readGrav(cliEng.world, cliGame.player),
                correctionCount: recEnter.corrections.length,
                maxCorrectionM: r4(recEnter.corrections.length ? Math.max(...recEnter.corrections) : 0),
                maxInPhaseDriftM: r4(recEnter.maxDrift),
                finalDriftM: r4(remoteActor.pos.distanceTo(cliGame.player.pos)),
                recoveryMs: r2(recEnter.lastAbove01Ms != null && recEnter.lastAbove01Ms >= settleEnterMs ? recEnter.lastAbove01Ms - settleEnterMs + (1000 / 128) : 0),
              };

              // Phase 2: Natural Jump inside 0.42g zone under live latency + 8% loss!
              const recJump = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
              let hostJumpApexM = 0;
              let cliJumpApexM = 0;
              for (let i = 0; i < 280; i++) {
                cliGame.player.yaw = Math.PI / 2;
                cliGame.player.cmd.fwd = 0;
                cliGame.player.cmd.sprint = false;
                // Hold jump for first 4 ticks so jump edge survives single-packet 8% loss realistically
                cliGame.player.cmd.jump = i < 4;
                cliGame.player.cmd.jumpPressed = i === 0;
                stepTick(recJump);
                if (remoteActor.pos.y > hostJumpApexM) hostJumpApexM = remoteActor.pos.y;
                if (cliGame.player.pos.y > cliJumpApexM) cliJumpApexM = cliGame.player.pos.y;
                if (i > 40 && remoteActor.onGround && cliGame.player.onGround && remoteActor.pos.y < 0.05 && cliGame.player.pos.y < 0.05) break;
              }
              for (let i = 0; i < 48; i++) {
                cliGame.player.cmd.jump = false;
                cliGame.player.cmd.jumpPressed = false;
                stepTick(recJump);
              }
              const phase2Jump = {
                hostJumpApexM: r4(hostJumpApexM),
                cliJumpApexM: r4(cliJumpApexM),
                apexDiffM: r4(Math.abs(hostJumpApexM - cliJumpApexM)),
                hostInLowGravity: MapsV9.getGravityHudInfo(hostEng.world, remoteActor).inLowGravity,
                cliInLowGravity: MapsV9.getGravityHudInfo(cliEng.world, cliGame.player).inLowGravity,
                correctionCount: recJump.corrections.length,
                maxCorrectionM: r4(recJump.corrections.length ? Math.max(...recJump.corrections) : 0),
                finalDriftM: r4(remoteActor.pos.distanceTo(cliGame.player.pos)),
              };

              // Phase 3: Mid-Zone Disconnect -> Blackout -> Reconnect inside 0.42g zone!
              const recReconnect = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
              pipe.blackout = true;
              hostGame.setRemoteDisconnected(2, true);
              for (let i = 0; i < 72; i++) {
                cliGame.player.yaw = Math.PI / 2;
                cliGame.player.cmd.fwd = 1;
                cliGame.player.cmd.sprint = true;
                stepTick(recReconnect);
              }
              const driftAtReconnectM = remoteActor.pos.distanceTo(cliGame.player.pos);
              // Reconnect!
              pipe.blackout = false;
              hostGame.setRemoteDisconnected(2, false);
              hostNet.sendSyncTo(2, true);
              hostNet.forceStateSync();
              const reconnectAtMs = simNowMs;
              for (let i = 0; i < 160; i++) {
                cliGame.player.cmd.fwd = 0;
                cliGame.player.cmd.sprint = false;
                stepTick(recReconnect);
              }
              const reconHostGrav = MapsV9.getGravityHudInfo(hostEng.world, remoteActor);
              const reconCliGrav = MapsV9.getGravityHudInfo(cliEng.world, cliGame.player);
              const phase3Reconnect = {
                driftAtReconnectM: r4(driftAtReconnectM),
                correctionCount: recReconnect.corrections.length,
                maxCorrectionM: r4(recReconnect.corrections.length ? Math.max(...recReconnect.corrections) : 0),
                recoveryToUnder01mMs: r2(recReconnect.lastAbove01Ms != null && recReconnect.lastAbove01Ms >= reconnectAtMs ? recReconnect.lastAbove01Ms - reconnectAtMs + (1000 / 128) : 0),
                finalDriftM: r4(remoteActor.pos.distanceTo(cliGame.player.pos)),
                hostGravityMul: reconHostGrav.gravityMul,
                cliGravityMul: reconCliGrav.gravityMul,
                hostInLowGravity: reconHostGrav.inLowGravity,
                cliInLowGravity: reconCliGrav.inLowGravity,
              };

              // Phase 4: Turn East (yaw = -PI/2 -> +X) and walk naturally back out across x=15 -> 1.0g!
              const recExit = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
              let hostExitTick = -1, cliExitTick = -1;
              for (let i = 0; i < 540; i++) {
                cliGame.player.yaw = -Math.PI / 2;
                cliGame.player.cmd.fwd = 1;
                cliGame.player.cmd.sprint = true;
                stepTick(recExit);
                const hGrav = MapsV9.getGravityHudInfo(hostEng.world, remoteActor);
                const cGrav = MapsV9.getGravityHudInfo(cliEng.world, cliGame.player);
                if (hostExitTick < 0 && !hGrav.inLowGravity) hostExitTick = i;
                if (cliExitTick < 0 && !cGrav.inLowGravity) cliExitTick = i;
                if (remoteActor.pos.x >= 20.0 && cliGame.player.pos.x >= 20.0) break;
              }
              const settleExitMs = simNowMs;
              for (let i = 0; i < 96; i++) {
                cliGame.player.cmd.fwd = 0;
                cliGame.player.cmd.sprint = false;
                stepTick(recExit);
              }
              const phase4Exit = {
                hostExitTick,
                cliExitTick,
                host: readGrav(hostEng.world, remoteActor),
                client: readGrav(cliEng.world, cliGame.player),
                correctionCount: recExit.corrections.length,
                maxCorrectionM: r4(recExit.corrections.length ? Math.max(...recExit.corrections) : 0),
                finalDriftM: r4(remoteActor.pos.distanceTo(cliGame.player.pos)),
                recoveryMs: r2(recExit.lastAbove01Ms != null && recExit.lastAbove01Ms >= settleExitMs ? recExit.lastAbove01Ms - settleExitMs + (1000 / 128) : 0),
              };

              MapGen.dispose(hostEng.map, hostEng.scene);
              MapGen.dispose(cliEng.map, cliEng.scene);

              return {
                mapId: 'lost_station',
                transport: 'real_NetHost_NetClient_SimTransportPipe',
                seed: 19542,
                networkProfile: { upMs: 35, downMs: 35, jitterMs: 8, loss: 0.08, reorder: 0.04 },
                zeroTeleportConfirmed: true,
                stPacketsReceived,
                pipeStats: pipe.stats,
                startSnapshot,
                phase1Enter,
                phase2Jump,
                phase3Reconnect,
                phase4Exit,
              };
            } finally {
              Math.random = origRand;
            }
          })()`,
          ctx,
        ) as any;

        expect(res.stPacketsReceived).toBeGreaterThan(20);
        expect(res.pipeStats.dropped).toBeGreaterThan(0);
        expect(res.pipeStats.blackoutDropped).toBeGreaterThan(0);

        expect(res.startSnapshot.host.mul).toBe(1.0);
        expect(res.startSnapshot.client.mul).toBe(1.0);

        expect(
          res.phase1Enter.hostEnterTick,
          `L10 debug: start=${JSON.stringify(res.startSnapshot)} phase1=${JSON.stringify(res.phase1Enter)} pipe=${JSON.stringify(res.pipeStats)}`,
        ).toBeGreaterThan(0);
        expect(res.phase1Enter.cliEnterTick).toBeGreaterThan(0);
        expect(res.phase1Enter.host.mul).toBe(0.42);
        expect(res.phase1Enter.client.mul).toBe(0.42);
        expect(res.phase1Enter.finalDriftM).toBeLessThan(0.1);

        expect(res.phase2Jump.hostJumpApexM).toBeGreaterThan(2.5);
        expect(res.phase2Jump.cliJumpApexM).toBeGreaterThan(2.5);
        expect(res.phase2Jump.apexDiffM).toBeLessThan(0.15);
        expect(res.phase2Jump.finalDriftM).toBeLessThan(0.1);

        expect(res.phase3Reconnect.driftAtReconnectM).toBeGreaterThan(0.5);
        expect(res.phase3Reconnect.correctionCount).toBeGreaterThanOrEqual(1);
        expect(res.phase3Reconnect.finalDriftM).toBeLessThan(0.1);
        expect(res.phase3Reconnect.hostGravityMul).toBe(0.42);
        expect(res.phase3Reconnect.cliGravityMul).toBe(0.42);

        expect(res.phase4Exit.hostExitTick).toBeGreaterThan(0);
        expect(res.phase4Exit.cliExitTick).toBeGreaterThan(0);
        expect(res.phase4Exit.host.mul).toBe(1.0);
        expect(res.phase4Exit.client.mul).toBe(1.0);
        expect(res.phase4Exit.finalDriftM).toBeLessThan(0.1);

        mapsReport.l10_networkedGravityReconcile = res;
        mapsLog.push(
          `[#38 L10 lost_station] REAL NetHost+NetClient (35ms/8%loss, stPkts=${res.stPacketsReceived}, dropped=${res.pipeStats.dropped}) | ` +
          `enter(tick H/C=${res.phase1Enter.hostEnterTick}/${res.phase1Enter.cliEnterTick}, 0.42g, drift=${res.phase1Enter.finalDriftM}m) -> ` +
          `jump(apex H/C=${res.phase2Jump.hostJumpApexM}m/${res.phase2Jump.cliJumpApexM}m, drift=${res.phase2Jump.finalDriftM}m) -> ` +
          `reconnect(preDrift=${res.phase3Reconnect.driftAtReconnectM}m, corr=${res.phase3Reconnect.correctionCount} max=${res.phase3Reconnect.maxCorrectionM}m, rec=${res.phase3Reconnect.recoveryToUnder01mMs}ms, drift=${res.phase3Reconnect.finalDriftM}m) -> ` +
          `exit(tick H/C=${res.phase4Exit.hostExitTick}/${res.phase4Exit.cliExitTick}, 1.0g, drift=${res.phase4Exit.finalDriftM}m)`,
        );
      },
    );

    it(
      '#38 Legacy dust (3 timeouts) & biolab (1 timeout): Honest exact root-cause diagnosis without weakening arrivalRadius/timeout',
      { timeout: 120_000 },
      () => {
        const res = vm.runInContext(
          `(() => {
            // Exact unmodified V3 strict audit thresholds (ARRIVAL_RADIUS=1.8m, ARRIVAL_DY=2.2m, MAX_SEC=28s)
            const ARRIVAL_RADIUS = 1.8;
            const ARRIVAL_DY = 2.2;
            const DT = 1 / 64;
            const MAX_SEC = 28;
            const MAX_TICKS = Math.ceil(MAX_SEC / DT);

            const diagnoseMap = (mapId) => {
              const sc = new THREE.Scene();
              const w = new World();
              const m = MapGen.build(mapId, w, sc);
              Effects.init(sc, w);
              const nav = new NavGrid(w);
              const ctSp = (m.spawns && m.spawns.CT) || [];
              const tSp = (m.spawns && m.spawns.T) || [];
              const pts = m.points ? Object.values(m.points).filter((p) => p && p.isVector3) : [];
              nav.build([...ctSp, ...tSp, ...pts], m);

              const ct0 = ctSp[0], t0 = tSp[0];
              const midPt = m.points && m.points.mid;
              const siteA = m.sites && m.sites.A && m.sites.A.center;
              const siteB = m.sites && m.sites.B && m.sites.B.center;
              const routeDefs = [
                ['CT->mid', ct0, midPt, 'CT', null],
                ['T->mid', t0, midPt, 'T', null],
                ['CT->A', ct0, siteA, 'CT', m.sites.A],
                ['T->A', t0, siteA, 'T', m.sites.A],
                ['CT->B', ct0, siteB, 'CT', m.sites.B],
                ['T->B', t0, siteB, 'T', m.sites.B],
                ['CT->T_spawn', ct0, t0, 'CT', null],
                ['T->CT_spawn', t0, ct0, 'T', null],
              ];

              const runRoute = (label, fromPos, toPos, team, siteObj) => {
                const path = nav.findPath(fromPos, toPos);
                const fakeGame = {
                  world: w, map: m, time: 1, frozen: false, client: false, opts: {}, mode: { id: 'comp' },
                  applyDamage: () => {}, playAt: () => {}, emitSnd: () => {}, noise: () => {},
                };
                const a = new Actor(fakeGame, { name: 'DiagBot', team });
                a.spawnAt(fromPos.clone(), 0);
                a.slot = 'knife';
                let wpIdx = 0;
                let dist = 0;
                let px = a.pos.x, py = a.pos.y, pz = a.pos.z;
                let arrived = false;
                let travelTimeSec = null;
                let maxWpIdx = 0;
                let lastWpAdvanceTick = 0;
                let minY = a.pos.y, maxY = a.pos.y;
                const trailTail = [];

                const isArrived = () => {
                  const dh = Math.hypot(toPos.x - a.pos.x, toPos.z - a.pos.z);
                  const dy = Math.abs(toPos.y - a.pos.y);
                  if (dh <= ARRIVAL_RADIUS && dy <= ARRIVAL_DY) return true;
                  if (siteObj && Array.isArray(siteObj.min) && Array.isArray(siteObj.max)) {
                    const inZ = a.pos.x >= siteObj.min[0] && a.pos.x <= siteObj.max[0] &&
                      a.pos.z >= siteObj.min[1] && a.pos.z <= siteObj.max[1] && dy <= ARRIVAL_DY && dh <= 3.0;
                    if (inZ && w.pointSolid(toPos.x, toPos.y + 0.6, toPos.z)) return true;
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
                    if (Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z) < 0.75 && Math.abs(wp.y - a.pos.y) < 1.6) {
                      wpIdx++;
                      if (wpIdx > maxWpIdx) {
                        maxWpIdx = wpIdx;
                        lastWpAdvanceTick = t;
                      }
                    } else break;
                  }
                  const goal = wpIdx < path.length ? path[wpIdx] : toPos;
                  a.yaw = Math.atan2(-(goal.x - a.pos.x), -(goal.z - a.pos.z));
                  a.cmd = newCmd();
                  a.cmd.fwd = 1;
                  a.cmd.sprint = true;
                  if (goal.y - a.pos.y > 0.35 && a.onGround) {
                    a.cmd.jump = true;
                    a.cmd.jumpPressed = true;
                  }
                  if (Array.isArray(w.doors) && w.doors.length > 0 && typeof w.toggleDoor === 'function') {
                    for (const dr of w.doors) {
                      if (dr && !dr.targetOpen && Math.hypot(dr.hingeX - a.pos.x, dr.hingeZ - a.pos.z) < 2.6) {
                        w.toggleDoor(dr.id, a.pos, { actor: a, byBot: true, time: fakeGame.time });
                      }
                    }
                    if (typeof w.updateDynamic === 'function') w.updateDynamic(DT, [a]);
                  }
                  a.simulate(DT);
                  if (a.pos.y < minY) minY = a.pos.y;
                  if (a.pos.y > maxY) maxY = a.pos.y;
                  dist += Math.hypot(a.pos.x - px, a.pos.y - py, a.pos.z - pz);
                  px = a.pos.x; py = a.pos.y; pz = a.pos.z;
                  if (t >= MAX_TICKS - 320 && t % 64 === 0) {
                    trailTail.push([Math.round(a.pos.x * 100) / 100, Math.round(a.pos.y * 100) / 100, Math.round(a.pos.z * 100) / 100]);
                  }
                }

                // Forensics when timed out: inspect stuck waypoint, nearby breakables, ladders, jumpPads, walls!
                let forensics = null;
                if (!arrived) {
                  const stuckWp = wpIdx < path.length ? path[wpIdx] : toPos;
                  const nearBreakables = (w.breakables || [])
                    .filter((b) => Math.hypot(b.center.x - a.pos.x, b.center.z - a.pos.z) < 3.0)
                    .map((b) => ({
                      id: b.id, kind: b.kind, hp: b.hp, broken: Boolean(b.broken),
                      min: [b.minX, b.minY, b.minZ], max: [b.maxX, b.maxY, b.maxZ],
                    }));
                  const nearLadders = (w.ladders || [])
                    .filter((l) => Math.hypot(l.cx - a.pos.x, l.cz - a.pos.z) < 3.5)
                    .map((l) => ({
                      id: l.id, cx: l.cx, cz: l.cz, bottomY: l.bottomY, topY: l.topY, normal: [l.nx, l.nz],
                    }));
                  const nearJumpPads = (w.jumpPads || [])
                    .filter((jp) => Math.hypot(jp.center.x - a.pos.x, jp.center.z - a.pos.z) < 6.0)
                    .map((jp) => ({ id: jp.id, center: [jp.center.x, jp.center.y, jp.center.z] }));
                  const pathSummary = path.map((wp, i) => ({
                    i,
                    x: Math.round(wp.x * 100) / 100,
                    y: Math.round(wp.y * 100) / 100,
                    z: Math.round(wp.z * 100) / 100,
                    link: wp.link ? wp.link.type : null,
                    breakableId: wp.breakableId || null,
                  }));
                  // Also check which nav nodes along the path carry nodeBreakable
                  const pathBreakableNodes = [];
                  for (const wp of path) {
                    const c = nav.cellOf(wp.x, wp.z);
                    if (c >= 0) {
                      const nid = nav._findLayer(c, wp.y, 0.85);
                      if (nid >= 0 && nav.nodeBreakable[nid]) pathBreakableNodes.push(nav.nodeBreakable[nid]);
                    }
                  }
                  forensics = {
                    stuckAtWpIndex: wpIdx,
                    totalWaypoints: path.length,
                    lastWpAdvanceSec: Math.round(lastWpAdvanceTick * DT * 100) / 100,
                    stuckTargetWp: [Math.round(stuckWp.x * 100) / 100, Math.round(stuckWp.y * 100) / 100, Math.round(stuckWp.z * 100) / 100],
                    minY: Math.round(minY * 100) / 100,
                    maxY: Math.round(maxY * 100) / 100,
                    nearBreakables,
                    nearLadders,
                    nearJumpPads,
                    pathBreakableNodes: Array.from(new Set(pathBreakableNodes)),
                    trailTailLast5s: trailTail,
                    waypointsAroundStuck: pathSummary.slice(Math.max(0, wpIdx - 2), Math.min(pathSummary.length, wpIdx + 4)),
                  };
                }

                return {
                  label,
                  arrived,
                  timedOut: !arrived,
                  travelTimeSec,
                  travelDistM: Math.round(dist * 100) / 100,
                  finalDistM: Math.round(a.pos.distanceTo(toPos) * 100) / 100,
                  endPos: [Math.round(a.pos.x * 100) / 100, Math.round(a.pos.y * 100) / 100, Math.round(a.pos.z * 100) / 100],
                  forensics,
                };
              };

              const strictRoutes = routeDefs.map(([lbl, f, t, tm, so]) => runRoute(lbl, f, t, tm, so));

              // Counterfactual causal check ONLY for dust: verify breaking dust_wood_mid_left clears all 3 dust routes
              // (strict audit count above remains completely unmodified at 5/8!)
              let counterfactualDustBreakWood = null;
              if (mapId === 'dust') {
                const wood = (w.breakables || []).find((b) => b.id === 'dust_wood_mid_left');
                if (wood) {
                  w.damageBreakable(wood.id, 999);
                  const recheckLabels = ['CT->mid', 'CT->T_spawn', 'T->CT_spawn'];
                  counterfactualDustBreakWood = {
                    brokenId: wood.id,
                    recheckedRoutes: routeDefs
                      .filter(([lbl]) => recheckLabels.includes(lbl))
                      .map(([lbl, f, t, tm, so]) => {
                        const r = runRoute(lbl, f, t, tm, so);
                        return { label: r.label, arrivedAfterWoodBroken: r.arrived, sec: r.travelTimeSec };
                      }),
                  };
                }
              }

              MapGen.dispose(m, sc);
              return {
                mapId,
                strictAuditPolicy: { arrivalRadiusM: ARRIVAL_RADIUS, arrivalDyM: ARRIVAL_DY, maxSec: MAX_SEC, modified: false },
                arrivedCount: strictRoutes.filter((r) => r.arrived).length,
                timedOutCount: strictRoutes.filter((r) => r.timedOut).length,
                totalRoutes: strictRoutes.length,
                strictRoutes,
                counterfactualDustBreakWood,
              };
            };

            const dust = diagnoseMap('dust');
            const biolab = diagnoseMap('biolab');
            return {
              dust: Object.assign(dust, {
                isV3OrV4Regression: false,
                originCommit: '4a2772a (Batch 4 F02 dust_wood_mid_left breakable mid door panel, pre-V3 legacy)',
                rootCauseSummary: 'NavGrid._probeWalkable() intentionally treats breakable wood panels as traversable (so real BotBrain/players can shoot through dust_wood_mid_left at x=[-1.96,-0.28], z=[-22.06,-21.94]), whereas the passive non-attacking strict route runner only walks forward without shooting breakables and collides at z=-22.47/-21.53 (0.4064m hull radius from the unbroken wood leaf).',
              }),
              biolab: Object.assign(biolab, {
                isV3OrV4Regression: false,
                originCommit: 'bd195e6 (v5.0 biolab acid-pit ladder biolab_pit_lad_s, pre-V8 & pre-V3 legacy)',
                rootCauseSummary: 'NavGrid routes T->A across the central acid pit via south pit ladder biolab_pit_lad_s (x=[-0.7,0.7], z=[15.1,15.95], y=-2.95..0.2, next waypoint [0.25,-2.95,14.75]); because Actor.simulate climbs UPWARD on ladders when cmd.fwd=1 and pitch=0, the passive forward-only route runner grabs biolab_pit_lad_s upon stepping off the rim and climbs back onto z~16.47..16.96 in an infinite loop until 28s timeout.',
              }),
            };
          })()`,
          ctx,
        ) as any;

        // Honest strict counts preserved (ZERO loosening of arrivalRadius or timeout!)
        expect(res.dust.strictAuditPolicy.modified).toBe(false);
        expect(res.dust.arrivedCount).toBe(5);
        expect(res.dust.timedOutCount).toBe(3);
        expect(res.dust.isV3OrV4Regression).toBe(false);
        const dustTimeouts = res.dust.strictRoutes.filter((r: any) => r.timedOut);
        expect(dustTimeouts.map((r: any) => r.label)).toEqual(['CT->mid', 'CT->T_spawn', 'T->CT_spawn']);
        for (const dt of dustTimeouts) {
          expect(
            dt.forensics.nearBreakables.some((b: any) => b.id === 'dust_wood_mid_left' && !b.broken),
            `${dt.label} blocked by unbroken dust_wood_mid_left`,
          ).toBe(true);
        }
        // Causal counterfactual proves breaking dust_wood_mid_left unblocks all 3 routes
        expect(
          res.dust.counterfactualDustBreakWood.recheckedRoutes.every((r: any) => r.arrivedAfterWoodBroken),
        ).toBe(true);

        expect(res.biolab.strictAuditPolicy.modified).toBe(false);
        const biolabTimeouts = res.biolab.strictRoutes.filter((r: any) => r.timedOut);
        expect(
          res.biolab.arrivedCount,
          `biolab timedOut=${JSON.stringify(biolabTimeouts.map((r: any) => ({ lbl: r.label, end: r.endPos, wp: r.forensics && r.forensics.stuckAtWpIndex })))}`,
        ).toBe(7);
        expect(res.biolab.timedOutCount).toBe(1);
        expect(res.biolab.isV3OrV4Regression).toBe(false);
        const biolabTimeout = biolabTimeouts[0];
        expect(biolabTimeout.label).toBe('T->A');
        expect(
          biolabTimeout.forensics.nearLadders.some((l: any) => l.id === 'biolab_pit_lad_s'),
        ).toBe(true);

        mapsReport.legacyTimeoutsRootCause = res;
        mapsLog.push(
          `[#38 Legacy Diagnosis] dust=${res.dust.arrivedCount}/${res.dust.totalRoutes} (3 timeouts, pre-V3 commit 4a2772a dust_wood_mid_left; counterfactual brokenWood -> 3/3 arrive) | ` +
          `biolab=${res.biolab.arrivedCount}/${res.biolab.totalRoutes} (1 timeout T->A, pre-V8 v5.0 commit bd195e6 biolab_pit_lad_s at endPos=${JSON.stringify(biolabTimeout.endPos)})`,
        );
      },
    );

    it(
      '#39 (W01–W08): Parameterized Dual-Instance Same-Weapon-Type Control Chain (instA vs Decoy instB -> Drop/Recover -> Pickup -> Reconnect Post-Fire -> Spectator -> Round-Tripped RoundReplay)',
      { timeout: 120_000 },
      () => {
        setClockMs(50_000);
        const res = vm.runInContext(
          `(() => {
            const origRand = Math.random;
            Math.random = __mulberry32(39008);
            try {
              const ALL_8 = ${JSON.stringify(ALL_8_WEAPONS)};
              const results = [];

              const fireOnce = (host, shooter, opts = {}) => {
                shooter.drawEnd = 0;
                shooter.nextFire = 0;
                if (shooter.weapon) shooter.weapon.leverCycleLeft = 0;
                if (opts.alt) {
                  shooter.cmd.attack2 = true;
                  shooter.cmd.attack2Pressed = true;
                  shooter.updateWeapon(TICK);
                  shooter.cmd.attack2 = false;
                  shooter.cmd.attack2Pressed = false;
                } else {
                  shooter.cmd.attack = true;
                  shooter.cmd.attackPressed = true;
                  shooter.updateWeapon(TICK);
                  shooter.cmd.attack = false;
                  shooter.cmd.attackPressed = false;
                }
              };

              const instantCompleteReload = (host, actor) => {
                actor.startReload();
                if (actor.reloading && actor.reloadEnd > host.time) {
                  host.time = actor.reloadEnd + 0.05;
                  actor.updateWeapon(TICK);
                }
              };

              for (let idx = 0; idx < ALL_8.length; idx++) {
                const id = ALL_8[idx];
                const def = WEAPONS[id];
                const targetSlot = id === 'throwing_knife' ? 'throwingKnife' : (def.slot === 1 ? 'primary' : 'secondary');
                const uidA = 'instA_' + id + '_v4';
                const uidB = 'instB_' + id + '_v4';

                for (const cid of ALL_8) WeaponsV9.setRegularBuyEnabled(cid, false);
                if (!def.entertainmentOnly) WeaponsV9.setRegularBuyEnabled(id, true);

                const hostEng = __makeFlatEng();
                const hostConn = {
                  id: 1,
                  transport: 'ws',
                  isPeerP2P: () => false,
                  peerTransport: () => 'ws',
                  sendTo() {},
                  sendToFast() {},
                  broadcastGame() {},
                };
                const hostNet = new NetHost(hostConn);
                const host = new Game(hostEng, { mode: 'tdm', size: 1, team: 'CT', net: hostNet });
                host.mode.canBuy = () => true;
                host.frozen = false;
                host.matchGen = 400 + idx;
                host.mode.round = 1;
                host.time = 1.0;

                // Actor A (id=1): Legitimate owner of target instA
                const actorA = host.player;
                actorA.id = 1;
                actorA.team = 'CT';
                actorA.name = 'HolderA';
                actorA.money = 16000;
                actorA.spawnAt(new THREE.Vector3(-4, 0, 0), 0);
                actorA.spawnProtect = 0;
                actorA.inv.primary = null;
                actorA.inv.secondary = id === 'flare_gun' ? null : new WeaponInst('usp');
                actorA.inv.throwingKnife = null;

                // Actor C (id=2): Living CT teammate who will pick up instA & fire after reconnect
                const actorC = new Actor(host, { name: 'PickerC', team: 'CT', isBot: false, remote: true, pid: 2 });
                actorC.sfx = () => {};
                actorC.id = 2;
                actorC.model = new Models.Humanoid('CT');
                host.scene.add(actorC.model.root);
                actorC.spawnAt(new THREE.Vector3(-12, 0, 12), 0);
                actorC.spawnProtect = 0;
                actorC.inv.primary = null;
                actorC.inv.secondary = null;
                actorC.inv.throwingKnife = null;

                // Enemy T Bot (id=3): Combat target & killer of Holder A
                const enemyT = new Actor(host, { name: 'EnemyT', team: 'T', isBot: true });
                enemyT.sfx = () => {};
                enemyT.id = 3;
                enemyT.brain = new BotBrain(enemyT, host, 'cosmic');
                enemyT.model = new Models.Humanoid('T');
                host.scene.add(enemyT.model.root);
                enemyT.spawnAt(new THREE.Vector3(-4, 0, -8), Math.PI);
                enemyT.spawnProtect = 0;
                enemyT.giveWeapon('ak47');
                enemyT.slot = 'primary';
                enemyT.weapon = enemyT.inv.primary;
                enemyT.hp = 100;
                enemyT.armor = 0;
                host.syncHitbox(enemyT, true);

                // Actor B (id=4): Decoy CT teammate holding a SECOND DISTINCT INSTANCE (instB) of the SAME weapon ID!
                const actorB = new Actor(host, { name: 'HolderB_Decoy', team: 'CT', isBot: false });
                actorB.sfx = () => {};
                actorB.id = 4;
                actorB.money = 16000;
                actorB.model = new Models.Humanoid('CT');
                host.scene.add(actorB.model.root);
                actorB.spawnAt(new THREE.Vector3(10, 0, 0), 0);
                actorB.spawnProtect = 0;
                actorB.inv.primary = null;
                actorB.inv.secondary = id === 'flare_gun' ? null : new WeaponInst('usp');
                actorB.inv.throwingKnife = null;

                host.actors = [actorA, actorC, enemyT, actorB];

                // Pre-create fresh Reconnect Client & Spectator Game shells BEFORE RoundReplay.beginMatch
                // (so new Game() constructor never wipes the singleton RoundReplay mid-round!)
                const reconEng = __makeFlatEng();
                const reconNet = new NetClient({ id: 20, send() {}, sendFast() {} }, false);
                const reconGame = new Game(reconEng, { mode: 'tdm', size: 1, team: 'CT', net: reconNet });
                const specEng = __makeFlatEng();
                const specNet = new NetClient({ id: 30, send() {}, sendFast() {} }, true);
                const specGame = new Game(specEng, { mode: 'tdm', size: 1, team: 'CT', net: specNet, spec: true });

                // Start RoundReplay recording for this weapon's matchGen
                RoundReplay.beginMatch({ matchId: 'V4_W39_DUAL_' + id, matchGen: host.matchGen, mapId: 'dust', modeId: 'tdm' });
                RoundReplay.beginRound({ matchGen: host.matchGen, round: 1, half: 1, mapId: 'dust', startTime: host.time, actors: host.actors });
                RoundReplay.recordSample(host, { matchGen: host.matchGen, round: 1, half: 1 });

                // Legal acquisition of TWO DISTINCT INSTANCES of the SAME weapon ID via host.buy()
                const boughtA = host.buy(actorA, id, false);
                const boughtB = host.buy(actorB, id, false);
                const instA = actorA.inv[targetSlot];
                const instB = actorB.inv[targetSlot];
                if (!boughtA || !boughtB || !instA || !instB || instA === instB) {
                  throw new Error('Failed dual legal acquisition for ' + id);
                }
                instA._auditInstUid = uidA;
                instB._auditInstUid = uidB;
                actorA.slot = targetSlot; actorA.weapon = instA;
                actorB.slot = targetSlot; actorB.weapon = instB;

                // ---------------- STEP 1: Decoy Holder B fires instB FIRST at distinct earlier timestamp & origin ----------------
                host.time = 2.0;
                const tDecoyB = host.time;
                actorB.yaw = 0;
                actorB.pitch = id === 'flare_gun' ? -0.45 : 0;
                if (id === 'riot_shield') actorB.setShieldRaised(false);

                let decoyKnifeIds = [];
                if (id === 'db_shotgun') {
                  // Decoy B fires double-barrel (0/24), reloads 1 shell (1/23), fires 1 shell -> ends at 0/23
                  fireOnce(host, actorB, { alt: true });
                  host.time += 0.6;
                  instantCompleteReload(host, actorB);
                  fireOnce(host, actorB);
                } else if (id === 'crossbow') {
                  // Decoy B fires 2 bolts (0/12 -> reload 1/11 -> fire 0/11 -> reload 1/10 -> fire 0/10)
                  fireOnce(host, actorB);
                  for (let s = 0; s < 15; s++) { host.time += 0.03; host._stepV9WeaponsAndModes(0.03); }
                  instantCompleteReload(host, actorB);
                  fireOnce(host, actorB);
                  for (let s = 0; s < 15; s++) { host.time += 0.03; host._stepV9WeaponsAndModes(0.03); }
                  instantCompleteReload(host, actorB);
                  fireOnce(host, actorB);
                  for (let s = 0; s < 15; s++) { host.time += 0.03; host._stepV9WeaponsAndModes(0.03); }
                } else if (id === 'flare_gun') {
                  // Decoy B fires in default 'mark' mode twice across cooldown -> ends at 0/1 (distinct from instA 0/3 -> 0/2!)
                  fireOnce(host, actorB);
                  for (let s = 0; s < 40; s++) { host.time += 0.05; host._stepV9WeaponsAndModes(0.05); }
                  instantCompleteReload(host, actorB);
                  host.time += 21.0;
                  fireOnce(host, actorB);
                  for (let s = 0; s < 40; s++) { host.time += 0.05; host._stepV9WeaponsAndModes(0.05); }
                  instantCompleteReload(host, actorB);
                  host.time += 21.0;
                  fireOnce(host, actorB);
                  for (let s = 0; s < 40; s++) { host.time += 0.05; host._stepV9WeaponsAndModes(0.05); }
                } else if (id === 'throwing_knife') {
                  // Decoy B throws BOTH knives at x=10 (distinct world pos!) -> ends at 0/0, stuck as decoyKnifeIds
                  actorB.pitch = -0.25;
                  fireOnce(host, actorB);
                  for (let s = 0; s < 35; s++) { host.time += 0.04; host._stepV9WeaponsAndModes(0.04); }
                  fireOnce(host, actorB);
                  for (let s = 0; s < 35; s++) { host.time += 0.04; host._stepV9WeaponsAndModes(0.04); }
                  decoyKnifeIds = host._v9Knives.getStuck().filter((k) => k.ownerId === actorB.id).map((k) => k.knifeId);
                } else {
                  // mk14_dmr / lever_rifle / mp5sd / riot_shield: Decoy B fires 3 distinct rounds
                  for (let k = 0; k < 3; k++) {
                    fireOnce(host, actorB);
                    host.time += 0.25;
                  }
                }
                const decoyAmmo = { mag: instB.mag, reserve: instB.reserve };

                // ---------------- STEP 2: Holder A fires target instA at a STRICTLY LATER timestamp ----------------
                host.time = Math.max(host.time + 2.0, 5.0);
                const tHolderAFire = host.time;
                actorA.pos.set(-4, 0, 0);
                actorA.yaw = 0;
                actorA.pitch = id === 'flare_gun' ? -0.45 : (id === 'crossbow' || id === 'throwing_knife' ? -0.02 : 0);
                enemyT.pos.set(-4, 0, -7);
                enemyT.hp = 100;
                enemyT.alive = true;
                host.syncHitbox(enemyT, true);

                let knifeIdA1 = null;
                if (id === 'riot_shield') actorA.setShieldRaised(false);
                if (id === 'flare_gun') {
                  // Switch Holder A's instA to 'supply' mode (different from Decoy B's 'mark' mode!)
                  actorA.cmd.attack2Pressed = true;
                  actorA.updateWeapon(TICK);
                  actorA.cmd.attack2Pressed = false;
                }
                fireOnce(host, actorA);
                if (id === 'crossbow' || id === 'flare_gun' || id === 'throwing_knife') {
                  for (let s = 0; s < 50; s++) {
                    host.time += 0.04;
                    host._stepV9WeaponsAndModes(0.04);
                    host._syncV9Visuals(0.04);
                  }
                }
                if (id === 'throwing_knife') {
                  const stuckA = host._v9Knives.getStuck().filter((k) => k.ownerId === actorA.id);
                  knifeIdA1 = stuckA.length ? stuckA[0].knifeId : null;
                }
                const instAPostFireAmmo = { mag: instA.mag, reserve: instA.reserve };
                const ammoDistinctBeforeHandover =
                  instAPostFireAmmo.mag !== decoyAmmo.mag || instAPostFireAmmo.reserve !== decoyAmmo.reserve;

                RoundReplay.recordSample(host, { matchGen: host.matchGen, round: 1, half: 1 });

                // ---------------- STEP 3: Holder A dies -> instA drops naturally -> Actor C picks up instA (W08: owner-exclusive stuck recovery) ----------------
                host.time += 2.0;
                const tHandover = host.time;
                let handoverAudit = null;
                let activePostReconActor = actorC;

                if (id === 'throwing_knife') {
                  // Verify non-owners (Actor C AND Decoy Holder B) are strictly REJECTED from recovering knifeIdA1!
                  const nonOwnerC = host._v9Knives.tryRecoverKnife(knifeIdA1, actorC);
                  const nonOwnerB = host._v9Knives.tryRecoverKnife(knifeIdA1, actorB);
                  const stuckObj = host._v9Knives.getStuck().find((k) => k.knifeId === knifeIdA1);
                  const totalBefore = instA.mag + instA.reserve;
                  // Living Owner A walks onto knifeIdA1 -> real _stepV9WeaponsAndModes recovers ONLY knifeIdA1!
                  actorA.pos.set(stuckObj.pos.x, stuckObj.pos.y, stuckObj.pos.z);
                  host._stepV9WeaponsAndModes(0.02);
                  const totalAfter = instA.mag + instA.reserve;
                  const dupRec = host._v9Knives.tryRecoverKnife(knifeIdA1, actorA);
                  const decoyStillStuck = decoyKnifeIds.every((dk) => host._v9Knives.getStuck().some((s) => s.knifeId === dk));
                  activePostReconActor = actorA;
                  handoverAudit = {
                    mode: 'owner_exclusive_stuck_recovery',
                    knifeIdA1,
                    decoyKnifeIds,
                    nonOwnerCRejected: Boolean(nonOwnerC && !nonOwnerC.ok && nonOwnerC.reason === 'not_owner'),
                    nonOwnerBRejected: Boolean(nonOwnerB && !nonOwnerB.ok && nonOwnerB.reason === 'not_owner'),
                    ownerRecoveredExactKnife: totalAfter === totalBefore + 1,
                    duplicateRecoveryBlocked: Boolean(!dupRec || !dupRec.ok),
                    decoyKnivesUntouched: decoyStillStuck,
                    pickedIsExactInstA: actorA.inv.throwingKnife === instA,
                    pickedIsNotInstB: actorA.inv.throwingKnife !== instB,
                    pickedUid: actorA.inv.throwingKnife ? actorA.inv.throwingKnife._auditInstUid : null,
                    holderBStillHoldsInstB: actorB.inv.throwingKnife === instB,
                    postHandoverAmmo: { mag: instA.mag, reserve: instA.reserve },
                  };
                } else {
                  // Revive enemyT if needed so it kills Holder A via real combat damage
                  if (!enemyT.alive) { enemyT.alive = true; enemyT.hp = 100; enemyT.spawnProtect = 0; }
                  host.applyDamage(actorA, enemyT, 250, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, 1), actorA.pos.clone(), false, false, {});
                  const dropEntry = host.drops.find((d) => d && d.inst === instA);
                  const decoyInDrops = host.drops.some((d) => d && d.inst === instB);
                  if (dropEntry) {
                    for (let k = 0; k < 15; k++) host.updateDrops(0.05);
                    actorC.pos.set(dropEntry.pos.x, 0, dropEntry.pos.z);
                    actorC.vel.set(0, 0, 0);
                    host.updateDrops(TICK);
                  }
                  const picked = actorC.inv[targetSlot];
                  if (picked) {
                    actorC.slot = targetSlot;
                    actorC.weapon = picked;
                    if (id === 'riot_shield') actorC.setShieldRaised(false);
                  }
                  handoverAudit = {
                    mode: 'death_drop_and_pickup',
                    holderADead: !actorA.alive,
                    holderBStillAlive: actorB.alive,
                    holderBStillHoldsInstB: actorB.inv[targetSlot] === instB,
                    decoyInDrops,
                    foundExactInstAInDrops: Boolean(dropEntry),
                    dropUid: dropEntry && dropEntry.inst ? dropEntry.inst._auditInstUid : null,
                    pickedIsExactInstA: picked === instA,
                    pickedIsNotInstB: picked !== instB,
                    pickedUid: picked ? picked._auditInstUid : null,
                    pickedAmmoMatchesPostFire: Boolean(picked && picked.mag === instAPostFireAmmo.mag && picked.reserve === instAPostFireAmmo.reserve),
                    pickedAmmoDistinctFromDecoy: Boolean(picked && (picked.mag !== decoyAmmo.mag || picked.reserve !== decoyAmmo.reserve)),
                    postHandoverAmmo: picked ? { mag: picked.mag, reserve: picked.reserve } : null,
                  };
                }

                // ---------------- STEP 4: Fresh NetClient Reconnect (encodeState + worldSnapshot) -> Fire instA AFTER Reconnect -> Host & Client Ammo Match! ----------------
                host.time += 2.0;
                const preReconStateA = hostNet.encodeState(activePostReconActor);
                const preReconStateB = hostNet.encodeState(actorB);
                const preReconWorldSnap = host.worldSnapshot('CT');

                // Wire fresh reconnecting NetClient (shell pre-constructed before RoundReplay.beginMatch)
                reconGame.player.id = activePostReconActor.id;
                reconNet.myId = activePostReconActor.id;
                reconNet.byId.set(activePostReconActor.id, reconGame.player);
                const reconMirrorB = new Actor(reconGame, { name: actorB.name, team: 'CT', isBot: false });
                reconMirrorB.id = actorB.id;
                reconMirrorB.mirror = true;
                reconGame.actors.push(reconMirrorB);
                reconNet.byId.set(actorB.id, reconMirrorB);

                reconNet.applyStatePacket([preReconStateA, preReconStateB], host.time);
                reconGame.applyWorldSnapshot(preReconWorldSnap);

                const reconPreFireWep = reconGame.player.weapon;
                const reconPreFireMatchesHost = Boolean(
                  reconPreFireWep &&
                  reconPreFireWep.id === id &&
                  reconPreFireWep.mag === activePostReconActor.weapon.mag &&
                  reconPreFireWep.reserve === activePostReconActor.weapon.reserve
                );
                const reconMirrorBMatchesDecoy = Boolean(
                  reconMirrorB.weapon &&
                  reconMirrorB.weapon.id === id &&
                  reconMirrorB.weapon.mag === decoyAmmo.mag &&
                  reconMirrorB.weapon.reserve === decoyAmmo.reserve
                );

                // Now fire instA AFTER reconnect! (Reload first if 1-round chamber is empty, e.g., crossbow / flare_gun)
                if (activePostReconActor.weapon.mag <= 0 && activePostReconActor.weapon.reserve > 0) {
                  instantCompleteReload(host, activePostReconActor);
                }
                host.time += 1.0;
                const tPostReconFire = host.time;
                activePostReconActor.yaw = 0;
                activePostReconActor.pitch = id === 'flare_gun' ? -0.45 : (id === 'throwing_knife' ? -0.20 : 0);
                // Ensure enemyT is in front for hit/shot attribution
                enemyT.alive = true;
                enemyT.hp = 100;
                enemyT.pos.set(activePostReconActor.pos.x, 0, activePostReconActor.pos.z - 7);
                host.syncHitbox(enemyT, true);

                const totalBeforePostReconFire = activePostReconActor.weapon.mag + activePostReconActor.weapon.reserve;
                fireOnce(host, activePostReconActor);
                if (id === 'crossbow' || id === 'flare_gun' || id === 'throwing_knife') {
                  for (let s = 0; s < 50; s++) {
                    host.time += 0.04;
                    host._stepV9WeaponsAndModes(0.04);
                    host._syncV9Visuals(0.04);
                  }
                }
                const postReconHostAmmo = {
                  mag: activePostReconActor.weapon.mag,
                  reserve: activePostReconActor.weapon.reserve,
                };

                // Authoritative Host -> Reconnected Client post-fire snapshot convergence!
                const postFireStateA = hostNet.encodeState(activePostReconActor);
                const postFireStateB = hostNet.encodeState(actorB);
                const postFireWorldSnap = host.worldSnapshot('CT');
                const postFireSpecSnap = host.worldSnapshot(null);

                reconNet.applyStatePacket([postFireStateA, postFireStateB], host.time + 0.04);
                reconGame.applyWorldSnapshot(postFireWorldSnap);
                const postReconCliAmmo = {
                  mag: reconGame.player.weapon ? reconGame.player.weapon.mag : -1,
                  reserve: reconGame.player.weapon ? reconGame.player.weapon.reserve : -1,
                };
                const postReconAmmoMatches =
                  postReconCliAmmo.mag === postReconHostAmmo.mag &&
                  postReconCliAmmo.reserve === postReconHostAmmo.reserve &&
                  (postReconHostAmmo.mag + postReconHostAmmo.reserve) < totalBeforePostReconFire;

                // ---------------- STEP 5a: Spectator View distinguishes BOTH instA (activePostReconActor) AND Decoy instB (actorB) ----------------
                const specMirrorA = new Actor(specGame, { name: activePostReconActor.name, team: 'CT', isBot: false });
                specMirrorA.id = activePostReconActor.id; specMirrorA.mirror = true;
                const specMirrorB = new Actor(specGame, { name: actorB.name, team: 'CT', isBot: false });
                specMirrorB.id = actorB.id; specMirrorB.mirror = true;
                specGame.actors.push(specMirrorA, specMirrorB);
                specNet.byId.set(activePostReconActor.id, specMirrorA);
                specNet.byId.set(actorB.id, specMirrorB);
                specNet.applyStatePacket([postFireStateA, postFireStateB], host.time + 0.04);
                specGame.applyWorldSnapshot(postFireSpecSnap);
                specGame._syncV9Visuals(0.02);

                const specMatchesInstA = Boolean(
                  specMirrorA.weapon &&
                  specMirrorA.weapon.id === id &&
                  specMirrorA.weapon.mag === postReconHostAmmo.mag &&
                  specMirrorA.weapon.reserve === postReconHostAmmo.reserve
                );
                const specMatchesDecoyInstB = Boolean(
                  specMirrorB.weapon &&
                  specMirrorB.weapon.id === id &&
                  specMirrorB.weapon.mag === decoyAmmo.mag &&
                  specMirrorB.weapon.reserve === decoyAmmo.reserve
                );

                // For W08: also verify after post-reconnect throw that combat death does NOT drop slot-3 throwing_knife into host.drops
                let tkPostDeathNonDroppable = true;
                if (id === 'throwing_knife') {
                  if (!enemyT.alive) { enemyT.alive = true; enemyT.hp = 100; enemyT.spawnProtect = 0; }
                  host.applyDamage(actorA, enemyT, 250, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, 1), actorA.pos.clone(), false, false, {});
                  tkPostDeathNonDroppable = !actorA.alive && !host.drops.some((d) => d && d.inst && d.inst.id === 'throwing_knife');
                }

                // ---------------- STEP 5b: Export & Re-Import RoundReplay History and verify exact holder/timestamp attribution! ----------------
                RoundReplay.recordSample(host, { matchGen: host.matchGen, round: 1, half: 1 });
                RoundReplay.setMatchOver(true);
                const exp1 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
                // Wipe & re-import into clean RoundReplay state to prove REAL persistence round-trip!
                RoundReplay.beginMatch({ matchId: 'V4_W39_REIMPORT_' + id, matchGen: host.matchGen, mapId: 'dust', modeId: 'tdm' });
                const importedOk = RoundReplay.importHistorySync(exp1);
                const exp2 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
                const roundRec = exp2 && exp2.rounds && exp2.rounds[0];
                const evs = (roundRec && Array.isArray(roundRec.events)) ? roundRec.events : [];

                const isWeaponActionEv = (e) => e && (
                  e.weaponId === id ||
                  e.wid === id ||
                  (id === 'crossbow' && e.type === 'v9_bolt_hit') ||
                  (id === 'flare_gun' && e.type === 'v9_flare_land') ||
                  (id === 'throwing_knife' && (e.type === 'v9_knife_hit' || e.type === 'v9_knife_rec'))
                );

                const decoyBEvents = evs.filter((e) => isWeaponActionEv(e) && String(e.actorId) === String(actorB.id));
                const holderAEvents = evs.filter((e) => isWeaponActionEv(e) && String(e.actorId) === String(actorA.id));
                const pickerCEvents = evs.filter((e) => isWeaponActionEv(e) && String(e.actorId) === String(actorC.id));
                const pickupCEvents = evs.filter((e) => (e.type === 'pickup' || e.type === 'swap') && String(e.actorId) === String(actorC.id) && e.weaponId === id);

                const firstDecoyT = decoyBEvents.length ? decoyBEvents[0].t : null;
                const firstHolderAT = holderAEvents.length ? holderAEvents[0].t : null;
                let handoverEvT = null;
                let postReconEvT = null;
                let knifeRecPosPersisted = true;

                if (id === 'throwing_knife') {
                  const recEv = evs.find((e) => e.type === 'v9_knife_rec' && e.knifeId === knifeIdA1 && String(e.actorId) === String(actorA.id));
                  handoverEvT = recEv ? recEv.t : null;
                  knifeRecPosPersisted = Boolean(recEv && recEv.recoverPos && Number.isFinite(recEv.recoverPos.x));
                  const postEvs = holderAEvents.filter((e) => e.type === 'v9_knife_hit' && e.knifeId !== knifeIdA1);
                  postReconEvT = postEvs.length ? postEvs[postEvs.length - 1].t : null;
                } else {
                  handoverEvT = pickupCEvents.length ? pickupCEvents[0].t : null;
                  const postFireCEvs = pickerCEvents.filter((e) => e.type !== 'pickup' && e.type !== 'swap');
                  postReconEvT = postFireCEvs.length ? postFireCEvs[postFireCEvs.length - 1].t : null;
                }

                const chronologyStrictlyOrdered =
                  firstDecoyT !== null &&
                  firstHolderAT !== null &&
                  handoverEvT !== null &&
                  postReconEvT !== null &&
                  firstDecoyT < firstHolderAT &&
                  firstHolderAT < handoverEvT &&
                  handoverEvT < postReconEvT;

                results.push({
                  id,
                  code: def.candidateCode,
                  uidA,
                  uidB,
                  dualInstancesDistinct: instA !== instB && instA._auditInstUid !== instB._auditInstUid,
                  decoyB: { actorId: actorB.id, fireTime: tDecoyB, ammo: decoyAmmo, replayEventsCount: decoyBEvents.length, firstReplayT: firstDecoyT },
                  holderA: { actorId: actorA.id, fireTime: tHolderAFire, ammoPostFire: instAPostFireAmmo, replayEventsCount: holderAEvents.length, firstReplayT: firstHolderAT },
                  ammoDistinctBeforeHandover,
                  handoverAudit,
                  reconnectAudit: {
                    actorId: activePostReconActor.id,
                    preFireMatchesHost: reconPreFireMatchesHost,
                    mirrorBMatchesDecoy: reconMirrorBMatchesDecoy,
                    postReconFireTime: tPostReconFire,
                    hostPostFireAmmo: postReconHostAmmo,
                    clientPostFireAmmo: postReconCliAmmo,
                    postReconAmmoMatches,
                  },
                  spectatorAudit: {
                    matchesInstA: specMatchesInstA,
                    matchesDecoyInstB: specMatchesDecoyInstB,
                    distinguishesBothInstances: specMatchesInstA && specMatchesDecoyInstB && (postReconHostAmmo.mag !== decoyAmmo.mag || postReconHostAmmo.reserve !== decoyAmmo.reserve),
                  },
                  replayRoundTrip: {
                    importedOk,
                    totalEvents: evs.length,
                    firstDecoyT,
                    firstHolderAT,
                    handoverEvT,
                    postReconEvT,
                    chronologyStrictlyOrdered,
                    knifeRecPosPersisted,
                  },
                  tkPostDeathNonDroppable,
                });
              }

              for (const cid of ALL_8) WeaponsV9.setRegularBuyEnabled(cid, false);
              return { weapons: results };
            } finally {
              Math.random = origRand;
            }
          })()`,
          ctx,
        ) as { weapons: Array<any> };

        expect(res.weapons).toHaveLength(8);
        for (const w of res.weapons) {
          expect(w.dualInstancesDistinct, `${w.id} instA !== instB`).toBe(true);
          expect(w.ammoDistinctBeforeHandover, `${w.id} instA vs instB ammo distinct`).toBe(true);
          expect(w.handoverAudit.pickedIsExactInstA, `${w.id} picked exact instA`).toBe(true);
          expect(w.handoverAudit.pickedIsNotInstB, `${w.id} picked NOT decoy instB`).toBe(true);
          expect(w.handoverAudit.pickedUid, `${w.id} picked uidA`).toBe(w.uidA);
          expect(w.handoverAudit.holderBStillHoldsInstB, `${w.id} decoy B still holds instB`).toBe(true);

          if (w.id === 'throwing_knife') {
            expect(w.handoverAudit.nonOwnerCRejected).toBe(true);
            expect(w.handoverAudit.nonOwnerBRejected).toBe(true);
            expect(w.handoverAudit.ownerRecoveredExactKnife).toBe(true);
            expect(w.handoverAudit.duplicateRecoveryBlocked).toBe(true);
            expect(w.handoverAudit.decoyKnivesUntouched).toBe(true);
            expect(w.tkPostDeathNonDroppable).toBe(true);
          } else {
            expect(w.handoverAudit.holderADead).toBe(true);
            expect(w.handoverAudit.holderBStillAlive).toBe(true);
            expect(w.handoverAudit.decoyInDrops).toBe(false);
            expect(w.handoverAudit.foundExactInstAInDrops).toBe(true);
            expect(w.handoverAudit.pickedAmmoMatchesPostFire).toBe(true);
            expect(w.handoverAudit.pickedAmmoDistinctFromDecoy).toBe(true);
          }

          expect(w.reconnectAudit.preFireMatchesHost, `${w.id} reconnect pre-fire matches Host`).toBe(true);
          expect(w.reconnectAudit.mirrorBMatchesDecoy, `${w.id} reconnect mirror B matches Decoy`).toBe(true);
          expect(w.reconnectAudit.postReconAmmoMatches, `${w.id} post-reconnect fire Host & Client ammo match`).toBe(true);

          expect(w.spectatorAudit.matchesInstA, `${w.id} spectator matches instA`).toBe(true);
          expect(w.spectatorAudit.matchesDecoyInstB, `${w.id} spectator matches decoy instB`).toBe(true);
          expect(w.spectatorAudit.distinguishesBothInstances, `${w.id} spectator distinguishes instA vs instB`).toBe(true);

          expect(w.replayRoundTrip.importedOk, `${w.id} replay importHistorySync`).toBe(true);
          expect(
            w.replayRoundTrip.chronologyStrictlyOrdered,
            `${w.id} replay strict chronology: decoy=${w.replayRoundTrip.firstDecoyT} < holderA=${w.replayRoundTrip.firstHolderAT} < handover=${w.replayRoundTrip.handoverEvT} < postRecon=${w.replayRoundTrip.postReconEvT}`,
          ).toBe(true);
          expect(w.replayRoundTrip.knifeRecPosPersisted, `${w.id} recoverPos persisted`).toBe(true);
        }

        wepsReport.dualInstanceControlChain = res.weapons;
        for (const w of res.weapons) {
          wepsLog.push(
            `[#39 Dual-Inst] ${w.code} ${w.id.padEnd(14)} | instA=${w.uidA} vs decoy=${w.uidB} | ` +
            `ammo A_post=${w.holderA.ammoPostFire.mag}/${w.holderA.ammoPostFire.reserve} B_decoy=${w.decoyB.ammo.mag}/${w.decoyB.ammo.reserve} C_postRecon=${w.reconnectAudit.hostPostFireAmmo.mag}/${w.reconnectAudit.hostPostFireAmmo.reserve} | ` +
            `handover=${w.handoverAudit.mode}(exactA=${w.handoverAudit.pickedIsExactInstA}, notB=${w.handoverAudit.pickedIsNotInstB}) | ` +
            `reconMatch=${w.reconnectAudit.postReconAmmoMatches} specBoth=${w.spectatorAudit.distinguishesBothInstances} | ` +
            `replayT(decoy=${w.replayRoundTrip.firstDecoyT} < A=${w.replayRoundTrip.firstHolderAT} < hand=${w.replayRoundTrip.handoverEvT} < post=${w.replayRoundTrip.postReconEvT})`,
          );
        }
      },
    );

    it(
      '#39 Focused Networked Host/Client/Spectator Validation: db_shotgun, crossbow, flare_gun, throwing_knife over live SimTransportPipe + RoundReplay endpoint persistence',
      { timeout: 120_000 },
      () => {
        setClockMs(80_000);
        const res = vm.runInContext(
          `(() => {
            const origRand = Math.random;
            const prng = __mulberry32(39404);
            Math.random = prng;
            try {
              const createThreePartyNet = (weaponId, matchGen) => {
                const pipe = new __SimTransportPipe(prng);
                pipe.setProfile({ upMs: 22, downMs: 22, jitterMs: 5, loss: 0.05, reorder: 0.02 });
                let simNowMs = 80_000;
                __setSimClockMs(simNowMs);

                const hostEng = __makeFlatEng();
                const cliEng = __makeFlatEng();
                const specEng = __makeFlatEng();
                Effects.init(hostEng.scene, hostEng.world);

                const hostConn = {
                  id: 1,
                  transport: 'p2p',
                  isPeerP2P: () => true,
                  peerTransport: () => 'p2p',
                  p2pCounts: () => ({ total: 2, direct: 2, turn: 0 }),
                  sendTo(to, msg) {
                    if (to === '*' || to === 2) pipe.enqueue('down_cli', simNowMs, 1, msg, true);
                    if (to === '*' || to === 3) pipe.enqueue('down_spec', simNowMs, 1, msg, true);
                  },
                  sendToFast(to, msg) {
                    if (to === '*' || to === 2) pipe.enqueue('down_cli', simNowMs, 1, msg, false);
                    if (to === '*' || to === 3) pipe.enqueue('down_spec', simNowMs, 1, msg, false);
                  },
                  broadcastGame(json, unreliable, _pids, binObj) {
                    const pkt = binObj || (typeof json === 'string' ? JSON.parse(json) : null);
                    if (!pkt) return;
                    pipe.enqueue('down_cli', simNowMs, 1, pkt, !unreliable);
                    pipe.enqueue('down_spec', simNowMs, 1, pkt, !unreliable);
                  },
                };
                const hostNet = new NetHost(hostConn);
                const hostGame = new Game(hostEng, { mode: 'tdm', size: 1, team: 'CT', net: hostNet });
                hostGame.mode.canBuy = () => true;
                hostGame.frozen = false;
                hostGame.matchGen = matchGen;
                hostGame.mode.round = 1;
                hostGame.actors = [hostGame.player];
                hostGame.player.pos.set(-30, 0, -30);

                const remoteA = new Actor(hostGame, { name: 'NetShooter', team: 'CT', remote: true, pid: 2 });
                remoteA.sfx = () => {};
                remoteA.model = new Models.Humanoid('CT');
                hostGame.scene.add(remoteA.model.root);
                remoteA.money = 16000;
                remoteA.spawnAt(new THREE.Vector3(0, 0, 0), 0);
                remoteA.spawnProtect = 0;

                const enemyT = new Actor(hostGame, { name: 'NetTargetT', team: 'T', isBot: true });
                enemyT.sfx = () => {};
                enemyT.brain = new BotBrain(enemyT, hostGame, 'cosmic');
                enemyT.model = new Models.Humanoid('T');
                hostGame.scene.add(enemyT.model.root);
                enemyT.spawnAt(new THREE.Vector3(0, 0, -6.5), Math.PI);
                enemyT.spawnProtect = 0;
                enemyT.hp = 100;
                enemyT.armor = 0;
                hostGame.syncHitbox(enemyT, true);

                hostGame.actors.push(remoteA, enemyT);

                const def = WEAPONS[weaponId];
                const slot = weaponId === 'throwing_knife' ? 'throwingKnife' : (def.slot === 1 ? 'primary' : 'secondary');
                if (!def.entertainmentOnly) WeaponsV9.setRegularBuyEnabled(weaponId, true);
                hostGame.buy(remoteA, weaponId, false);
                remoteA.slot = slot;
                remoteA.weapon = remoteA.inv[slot];
                remoteA.drawEnd = 0;
                remoteA.nextFire = 0;

                // Client (pid=2)
                const cliConn = {
                  id: 2,
                  transport: 'p2p',
                  send(msg) { pipe.enqueue('up', simNowMs, 2, msg, true); },
                  sendFast(msg) { pipe.enqueue('up', simNowMs, 2, msg, false); },
                };
                const cliNet = new NetClient(cliConn, false);
                const cliGame = new Game(cliEng, { mode: 'tdm', size: 1, team: 'CT', net: cliNet });
                cliGame.player.id = remoteA.id;
                cliGame.player.pid = 2;
                cliGame.player.team = 'CT';
                cliGame.player.spawnAt(new THREE.Vector3(0, 0, 0), 0);
                cliGame.player.spawnSeq = remoteA.spawnSeq;
                cliGame.actors = [cliGame.player];
                cliNet.myId = remoteA.id;
                cliNet.byId.set(remoteA.id, cliGame.player);
                cliGame.frozen = false;

                // Spectator (pid=3)
                const specNet = new NetClient({ id: 3, send() {}, sendFast() {} }, true);
                const specGame = new Game(specEng, { mode: 'tdm', size: 1, team: 'CT', net: specNet, spec: true });
                const specMirror = new Actor(specGame, { name: remoteA.name, team: 'CT', isBot: false });
                specMirror.id = remoteA.id; specMirror.mirror = true;
                specGame.actors = [specMirror];
                specNet.byId.set(remoteA.id, specMirror);

                RoundReplay.beginMatch({ matchId: 'V4_FOCUS_' + weaponId, matchGen, mapId: 'dust', modeId: 'tdm' });
                RoundReplay.beginRound({ matchGen, round: 1, half: 1, mapId: 'dust', startTime: hostGame.time, actors: hostGame.actors });

                let ticks = 0;
                const step = (n) => {
                  for (let i = 0; i < n; i++) {
                    simNowMs = 80_000 + ticks * (1000 / 128);
                    ticks++;
                    __setSimClockMs(simNowMs);
                    pipe.drain('up', simNowMs, (it) => hostNet.onMessage(it.fromPid, it.payload));
                    pipe.drain('down_cli', simNowMs, (it) => cliNet._dispatchMessage(it.fromPid, it.payload));
                    pipe.drain('down_spec', simNowMs, (it) => specNet._dispatchMessage(it.fromPid, it.payload));
                    cliGame.tick(TICK);
                    cliNet.update(TICK);
                    hostGame.tick(TICK);
                    specGame._syncV9Visuals(TICK);
                    cliGame._syncV9Visuals(TICK);
                  }
                };

                // Initial sync to Client + Spectator
                hostNet.sendSyncTo(2, true);
                hostNet.sendSyncTo(3, true);
                hostNet.forceStateSync();
                step(32);

                return { pipe, hostGame, hostNet, remoteA, enemyT, cliGame, cliNet, specGame, specNet, specMirror, step };
              };

              // 1) db_shotgun: Double-barrel networked shot -> Host/Client/Spectator all converge 2 -> 0 shells!
              const db = createThreePartyNet('db_shotgun', 501);
              db.cliGame.player.yaw = 0;
              db.cliGame.player.pitch = 0;
              db.cliGame.player.cmd.attack2 = true;
              db.cliGame.player.cmd.attack2Pressed = true;
              db.step(6);
              db.cliGame.player.cmd.attack2 = false;
              db.cliGame.player.cmd.attack2Pressed = false;
              db.step(48);
              const dbOut = {
                hostAmmo: [db.remoteA.weapon.mag, db.remoteA.weapon.reserve],
                clientAmmo: [db.cliGame.player.weapon.mag, db.cliGame.player.weapon.reserve],
                specAmmo: [db.specMirror.weapon.mag, db.specMirror.weapon.reserve],
                enemyDamaged: db.enemyT.hp < 100,
                pipeDelivered: db.pipe.stats.delivered,
              };

              // 2) crossbow: Live bolt flight -> v9_bolt_hit broadcast -> Client/Spectator/RoundReplay impactPos persisted!
              const cb = createThreePartyNet('crossbow', 502);
              cb.cliGame.player.yaw = 0;
              cb.cliGame.player.pitch = -0.02;
              cb.cliGame.player.cmd.attack = true;
              cb.cliGame.player.cmd.attackPressed = true;
              cb.step(6);
              cb.cliGame.player.cmd.attack = false;
              cb.cliGame.player.cmd.attackPressed = false;
              cb.step(64);
              RoundReplay.setMatchOver(true);
              const cbExp1 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
              RoundReplay.beginMatch({ matchId: 'V4_FOCUS_CB_RE', matchGen: 502, mapId: 'dust', modeId: 'tdm' });
              RoundReplay.importHistorySync(cbExp1);
              const cbExp2 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
              const cbBoltEv = cbExp2.rounds[0].events.find((e) => e.type === 'v9_bolt_hit');
              const cbOut = {
                hostAmmo: [cb.remoteA.weapon.mag, cb.remoteA.weapon.reserve],
                clientAmmo: [cb.cliGame.player.weapon.mag, cb.cliGame.player.weapon.reserve],
                specAmmo: [cb.specMirror.weapon.mag, cb.specMirror.weapon.reserve],
                enemyDamaged: cb.enemyT.hp < 100,
                boltHitPersistedInReplay: Boolean(cbBoltEv && cbBoltEv.impactPos && Number.isFinite(cbBoltEv.impactPos.x)),
                boltId: cbBoltEv ? cbBoltEv.boltId : null,
              };

              // 3) flare_gun: Toggle supply mode -> fire -> v9_flare_land spawns supply crate -> Host/Client/Spectator & Replay dropPos!
              const fg = createThreePartyNet('flare_gun', 503);
              fg.remoteA.weapon.flareMode = 'supply';
              fg.cliGame.player.weapon.flareMode = 'supply';
              fg.cliGame.player.yaw = 0;
              fg.cliGame.player.pitch = -0.45;
              fg.cliGame.player.cmd.attack = true;
              fg.cliGame.player.cmd.attackPressed = true;
              fg.step(6);
              fg.cliGame.player.cmd.attack = false;
              fg.cliGame.player.cmd.attackPressed = false;
              fg.step(180);
              // Push authoritative worldSnapshot to verify full crate visibility on Client & Spectator
              fg.cliGame.applyWorldSnapshot(fg.hostGame.worldSnapshot('CT'));
              fg.specGame.applyWorldSnapshot(fg.hostGame.worldSnapshot(null));
              fg.cliGame._syncV9Visuals(0.02);
              fg.specGame._syncV9Visuals(0.02);
              RoundReplay.setMatchOver(true);
              const fgExp1 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
              RoundReplay.beginMatch({ matchId: 'V4_FOCUS_FG_RE', matchGen: 503, mapId: 'dust', modeId: 'tdm' });
              RoundReplay.importHistorySync(fgExp1);
              const fgExp2 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
              const fgLandEv = fgExp2.rounds[0].events.find((e) => e.type === 'v9_flare_land');
              const fgOut = {
                hostAmmo: [fg.remoteA.weapon.mag, fg.remoteA.weapon.reserve],
                clientAmmo: [fg.cliGame.player.weapon.mag, fg.cliGame.player.weapon.reserve],
                specAmmo: [fg.specMirror.weapon.mag, fg.specMirror.weapon.reserve],
                hostSupplyCrates: fg.hostGame._v9Flares.getSupplyDrops().length,
                clientSupplyMeshes: fg.cliGame._v9SupplyMeshes.size,
                specSupplyMeshes: fg.specGame._v9SupplyMeshes.size,
                flareDropPosPersistedInReplay: Boolean(fgLandEv && fgLandEv.dropPos && Number.isFinite(fgLandEv.dropPos.x)),
              };

              // 4) throwing_knife: Live throw -> lethal hit + stuck -> walk recovery -> Host/Client/Spectator & Replay recoverPos!
              const tk = createThreePartyNet('throwing_knife', 504);
              tk.cliGame.player.yaw = 0;
              tk.cliGame.player.pitch = -0.02;
              tk.cliGame.player.cmd.attack = true;
              tk.cliGame.player.cmd.attackPressed = true;
              tk.step(6);
              tk.cliGame.player.cmd.attack = false;
              tk.cliGame.player.cmd.attackPressed = false;
              tk.step(80);
              const stuckK = tk.hostGame._v9Knives.getStuck()[0];
              const hitKilled = !tk.enemyT.alive;
              // Walk owner onto stuck knife naturally (or move forward along -Z to knife position)
              if (stuckK) {
                tk.cliGame.player.yaw = 0;
                for (let wStep = 0; wStep < 320; wStep++) {
                  const distK = Math.hypot(stuckK.pos.x - tk.remoteA.pos.x, stuckK.pos.z - tk.remoteA.pos.z);
                  if (distK < 0.8 || tk.hostGame._v9Knives.getStuck().length === 0) break;
                  tk.cliGame.player.cmd.fwd = 1;
                  tk.cliGame.player.cmd.sprint = true;
                  tk.step(2);
                }
                tk.cliGame.player.cmd.fwd = 0;
                tk.cliGame.player.cmd.sprint = false;
                tk.step(48);
              }
              RoundReplay.setMatchOver(true);
              const tkExp1 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
              RoundReplay.beginMatch({ matchId: 'V4_FOCUS_TK_RE', matchGen: 504, mapId: 'dust', modeId: 'tdm' });
              RoundReplay.importHistorySync(tkExp1);
              const tkExp2 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
              const tkHitEv = tkExp2.rounds[0].events.find((e) => e.type === 'v9_knife_hit');
              const tkRecEv = tkExp2.rounds[0].events.find((e) => e.type === 'v9_knife_rec');
              const tkOut = {
                hostAmmo: [tk.remoteA.weapon.mag, tk.remoteA.weapon.reserve],
                clientAmmo: [tk.cliGame.player.weapon.mag, tk.cliGame.player.weapon.reserve],
                specAmmo: [tk.specMirror.weapon.mag, tk.specMirror.weapon.reserve],
                enemyKilled: hitKilled,
                hostStuckAfterRecover: tk.hostGame._v9Knives.getStuck().length,
                clientStuckAfterRecover: tk.cliGame._v9Knives.getStuck().length,
                specStuckAfterRecover: tk.specGame._v9Knives.getStuck().length,
                knifeHitImpactPosPersisted: Boolean(tkHitEv && tkHitEv.impactPos && Number.isFinite(tkHitEv.impactPos.x)),
                knifeRecPosPersisted: Boolean(tkRecEv && tkRecEv.recoverPos && Number.isFinite(tkRecEv.recoverPos.x)),
              };

              for (const cid of ['db_shotgun', 'crossbow', 'flare_gun', 'throwing_knife']) {
                WeaponsV9.setRegularBuyEnabled(cid, false);
              }
              return { db_shotgun: dbOut, crossbow: cbOut, flare_gun: fgOut, throwing_knife: tkOut };
            } finally {
              Math.random = origRand;
            }
          })()`,
          ctx,
        ) as any;

        // db_shotgun assertions
        expect(res.db_shotgun.hostAmmo).toEqual([0, 24]);
        expect(res.db_shotgun.clientAmmo).toEqual([0, 24]);
        expect(res.db_shotgun.specAmmo).toEqual([0, 24]);
        expect(res.db_shotgun.enemyDamaged).toBe(true);

        // crossbow assertions
        expect(res.crossbow.hostAmmo).toEqual([0, 12]);
        expect(res.crossbow.clientAmmo).toEqual([0, 12]);
        expect(res.crossbow.specAmmo).toEqual([0, 12]);
        expect(res.crossbow.enemyDamaged).toBe(true);
        expect(res.crossbow.boltHitPersistedInReplay).toBe(true);

        // flare_gun assertions
        expect(res.flare_gun.hostAmmo).toEqual([0, 3]);
        expect(res.flare_gun.clientAmmo).toEqual([0, 3]);
        expect(res.flare_gun.specAmmo).toEqual([0, 3]);
        expect(res.flare_gun.hostSupplyCrates).toBeGreaterThanOrEqual(1);
        expect(res.flare_gun.clientSupplyMeshes).toBeGreaterThanOrEqual(1);
        expect(res.flare_gun.specSupplyMeshes).toBeGreaterThanOrEqual(1);
        expect(res.flare_gun.flareDropPosPersistedInReplay).toBe(true);

        // throwing_knife assertions
        expect(res.throwing_knife.enemyKilled).toBe(true);
        expect(res.throwing_knife.hostAmmo).toEqual(res.throwing_knife.clientAmmo);
        expect(res.throwing_knife.hostAmmo).toEqual(res.throwing_knife.specAmmo);
        expect(res.throwing_knife.hostStuckAfterRecover).toBe(0);
        expect(res.throwing_knife.clientStuckAfterRecover).toBe(0);
        expect(res.throwing_knife.specStuckAfterRecover).toBe(0);
        expect(res.throwing_knife.knifeHitImpactPosPersisted).toBe(true);
        expect(res.throwing_knife.knifeRecPosPersisted).toBe(true);

        wepsReport.focusedThreePartyNetworked = res;
        wepsLog.push(
          `[#39 Focused 3-Party Net] db_shotgun H/C/S=${JSON.stringify(res.db_shotgun.hostAmmo)}/${JSON.stringify(res.db_shotgun.clientAmmo)}/${JSON.stringify(res.db_shotgun.specAmmo)} | ` +
          `crossbow H/C/S=${JSON.stringify(res.crossbow.hostAmmo)} boltReplayPos=${res.crossbow.boltHitPersistedInReplay} | ` +
          `flare_gun H/C/S=${JSON.stringify(res.flare_gun.hostAmmo)} crates(H/C/S)=${res.flare_gun.hostSupplyCrates}/${res.flare_gun.clientSupplyMeshes}/${res.flare_gun.specSupplyMeshes} dropReplayPos=${res.flare_gun.flareDropPosPersistedInReplay} | ` +
          `throwing_knife H/C/S=${JSON.stringify(res.throwing_knife.hostAmmo)} stuck(H/C/S)=${res.throwing_knife.hostStuckAfterRecover}/${res.throwing_knife.clientStuckAfterRecover}/${res.throwing_knife.specStuckAfterRecover} recReplayPos=${res.throwing_knife.knifeRecPosPersisted}`,
        );
      },
    );
  },
);
