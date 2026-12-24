// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeElement(tag = 'div', id = '') {
  const classes = new Set<string>();
  const el: Record<string, unknown> = {
    tagName: tag.toUpperCase(),
    id,
    className: '',
    textContent: '',
    innerHTML: '',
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
      contains(c: string) { return classes.has(c); },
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
    setAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    getContext: () => ({
      clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, closePath() {},
      moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, save() {}, restore() {},
      translate() {}, rotate() {}, scale() {}, setTransform() {}, drawImage() {}, fillText() {},
      measureText: (t: unknown) => ({ width: String(t).length * 7 }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createImageData: (cw: number, ch: number) => ({ width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) }),
      putImageData() {},
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus() {},
  };
  return el;
}

function createRuntimeVm(): { ctx: vm.Context; playedSounds: string[] } {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  const playedSounds: string[] = [];
  const ensureEl = (id: string) => {
    if (!domById.has(id)) {
      const tag = /Canvas$|tags|radar|crosshair/.test(id) ? 'canvas' : 'div';
      domById.set(id, makeFakeElement(tag, id));
    }
    return domById.get(id)!;
  };
  const body = makeFakeElement('body', 'body');
  const sandbox: Record<string, unknown> = {
    console, TextEncoder, TextDecoder, URL, URLSearchParams,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    performance: { now: () => Date.now() },
    innerWidth: 1366, innerHeight: 768, devicePixelRatio: 1,
    ImageData: class FakeImageData {
      data: Uint8ClampedArray; width: number; height: number;
      constructor(data: Uint8ClampedArray, w: number, h?: number) { this.data = data; this.width = w; this.height = h || w; }
    },
    AudioContext: function FakeAudioCtx() {
      const mkParam = (v = 0) => ({ value: v, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
      const mkNode = () => ({ connect() {}, disconnect() {} });
      return {
        sampleRate: 22050, state: 'running', currentTime: 0, destination: mkNode(),
        listener: { positionX: mkParam(), positionY: mkParam(), positionZ: mkParam(), forwardX: mkParam(), forwardY: mkParam(), forwardZ: mkParam(-1), upX: mkParam(), upY: mkParam(1), upZ: mkParam() },
        resume: () => Promise.resolve(),
        createBuffer: (_c: number, len: number, sr: number) => ({ length: len, sampleRate: sr, getChannelData: () => new Float32Array(len) }),
        createBufferSource: () => ({ ...mkNode(), buffer: null, loop: false, playbackRate: mkParam(1), start() {}, stop() {}, onended: null }),
        createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
        createBiquadFilter: () => ({ ...mkNode(), type: 'lowpass', frequency: mkParam(20000), Q: mkParam(1) }),
        createDynamicsCompressor: () => ({ ...mkNode(), threshold: mkParam(-12), knee: mkParam(10), ratio: mkParam(5), attack: mkParam(0.002), release: mkParam(0.2) }),
        createConvolver: () => ({ ...mkNode(), buffer: null }),
        createPanner: () => ({ ...mkNode(), panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 10000, positionX: mkParam(), positionY: mkParam(), positionZ: mkParam() }),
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
      body, activeElement: null, pointerLockElement: null, fullscreenElement: null, hidden: false,
    },
    navigator: { userAgent: 'VitestV4NetGame' },
    location: { search: '', href: 'http://127.0.0.1:5173/sandstorm/index.html', origin: 'http://127.0.0.1:5173' },
    requestAnimationFrame: () => 0,
    __playedSounds: playedSounds,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
    'lib/three.min.js',
    'js/core.js', 'js/account.js', 'js/audio.js', 'js/textures.js', 'js/skins.js',
    'js/cosmetics-v9.js', 'js/gunsmith.js', 'js/optics.js', 'js/qol-tactics.js', 'js/training-counterstrafe.js',
    'js/adaptive-gfx.js', 'js/env-destruct-doors.js', 'js/volumetric-util.js', 'js/weather-presets.js',
    'js/world.js', 'js/map.js', 'js/maps-v5.js', 'js/nav.js',
    'js/weapons.js', 'js/weapons-v9.js', 'js/gltf-models.js', 'js/models.js',
    'js/effects.js', 'js/ragdoll.js', 'js/actor.js', 'js/bot.js', 'js/viewmodel.js',
    'js/contracts.js', 'js/parkour.js', 'js/modes-fun.js', 'js/modes-v9.js',
    'js/replay-timeline.js', 'js/achievements-v9.js', 'js/training-retake.js',
    'js/training-nades.js', 'js/killcam-mvp.js', 'js/hud.js', 'js/lobby-ui.js',
    'js/net.js', 'js/game.js',
  ];
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8'), ctx, { filename: rel });
  }

  vm.runInContext(`(() => {
    const c = document.createElement('canvas'); c.width = 8; c.height = 8;
    const t = new THREE.CanvasTexture(c);
    const fastSet = { map: t, normalMap: t, roughnessMap: t, bumpMap: t };
    if (typeof Tex !== 'undefined') {
      if (Tex.sets) for (const k of Object.keys(Tex.sets)) Tex.sets[k] = fastSet;
      Tex.get = () => fastSet;
      Tex.sprites = new Proxy({}, { get: () => t });
    }
    if (typeof Sound !== 'undefined' && typeof Sound.play === 'function') {
      const orig = Sound.play.bind(Sound);
      Sound.play = (name, opts) => { __playedSounds.push(String(name)); return orig(name, opts); };
    }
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
      Effects.smokeBlocks = () => false;
    }

    globalThis.__makeTestEng = () => {
      const scene = new THREE.Scene();
      const world = new World();
      world.add(-50, -1, -50, 50, 0, 50, 'stone');
      world.build();
      const map = {
        id: 'dust', name: '炙热沙城', radarScale: 0.16, origin: -40,
        spawns: {
          CT: [new THREE.Vector3(-12, 0, -12), new THREE.Vector3(-10, 0, -12)],
          T: [new THREE.Vector3(12, 0, 12), new THREE.Vector3(10, 0, 12)],
        },
        sites: {
          A: { pos: new THREE.Vector3(-14, 0, 10), center: new THREE.Vector3(-14, 0, 10), min: [-18, 6], max: [-10, 14], r: 5 },
          B: { pos: new THREE.Vector3(14, 0, -10), center: new THREE.Vector3(14, 0, -10), min: [10, -14], max: [18, -6], r: 5 },
        },
        points: { A: new THREE.Vector3(-14, 0, 10), B: new THREE.Vector3(14, 0, -10), mid: new THREE.Vector3(0, 0, 0) },
        routes: { A: [['mid', 'A']], B: [['mid', 'B']] },
        holds: {
          A: [{ pos: new THREE.Vector3(-14, 0, 10), look: new THREE.Vector3(0, 1.5, 0) }],
          B: [{ pos: new THREE.Vector3(14, 0, -10), look: new THREE.Vector3(0, 1.5, 0) }],
          mid: [{ pos: new THREE.Vector3(0, 0, 0), look: new THREE.Vector3(0, 1.5, -10) }],
        },
        callouts: { A: new THREE.Vector3(-14, 0, 10), B: new THREE.Vector3(14, 0, -10), MID: new THREE.Vector3(0, 0, 0) },
        inSite: () => '',
        inBuyZone: () => true,
        radar: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 },
      };
      const nav = { findPath: () => [], randomPoint: () => new THREE.Vector3(0, 0, 0), heightAt: () => 0 };
      const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
      const vmStub = { setTeam() {}, setWeapon() {}, setGloves() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
      return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
    };

    globalThis.__makeClientGame = (modeId, extraOpts, isSpec, connOverride) => {
      const eng = __makeTestEng();
      const sent = [];
      const conn = connOverride || {
        id: isSpec ? 3 : 2,
        send(m) { sent.push(m); },
        sendFast(m) { sent.push(m); },
      };
      const cliNet = new NetClient(conn, !!isSpec);
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: cliNet, spec: !!isSpec }, extraOpts || {}));
      if (!g.player) {
        const p = new Actor(g, { name: 'Player', team: 'CT', isPlayer: true });
        g.actors.push(p);
        g.player = p;
      }
      g.player.alive = true;
      return { g, net: cliNet, sent };
    };

    globalThis.__makeHostGame = (modeId, extraOpts, connOverride) => {
      const eng = __makeTestEng();
      const sent = [];
      const broadcasts = [];
      const conn = connOverride || {
        id: 1,
        sendTo(pid, msg) { sent.push({ pid, msg }); },
        sendFastTo(pid, msg) { sent.push({ pid, msg }); },
        broadcastGame(raw) { broadcasts.push(typeof raw === 'string' ? JSON.parse(raw) : raw); },
        peerTransport: () => 'ws',
        isPeerP2P: () => false,
      };
      const hostNet = new NetHost(conn);
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
      return { g, net: hostNet, sent, broadcasts };
    };
  })();`, ctx);

  return { ctx, playedSounds };
}

describe('Sandstorm Post-V8 V4 Wave 1b — Runtime Network & Gameplay Integration Fixes', { timeout: 30_000 }, () => {
  let ctx: vm.Context;
  let playedSounds: string[];

  beforeAll(() => {
    const env = createRuntimeVm();
    ctx = env.ctx;
    playedSounds = env.playedSounds;
  }, 30_000);

  it('#02 (R01): Halftime side-swap Round 3 visibility & idempotent round init across snapshot-first, beginDropRound-first, round_start-first, clr-first, duplicate packets, reconnect, scrubbing, and post-match replay', () => {
    const res = vm.runInContext(`(() => {
      const runScenario = (order) => {
        const { g, net } = __makeClientGame('comp');
        net.g = g; net.me = g.player;
        g.player.id = 1; g.player.team = 'CT'; g.mode.round = 2;
        RoundReplay.beginMatch({ matchGen: 1 });
        net.matchGen = 1;
        if (order !== 'snapshot') {
          RoundReplay.beginRound({ round: 2, half: 1, matchGen: 1, actors: g.actors, startTime: 0 });
        }
        if (order === 'start') {
          g.beginDropRound(3);
        } else if (order === 'dispatch') {
          net._dispatchMessage(1, { t: 'round_start', round: 3, mg: 1 });
        } else if (order === 'clr') {
          net.event({ t: 'clr', round: 3, mg: 1 });
        }

        const snap = {
          m: { rd: 3, htd: 1, hlf: 2, ph: 'live' },
          A: [[1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, g.player.spawnSeq]],
        };
        net.applySelf(snap);

        const actorsAtT0 = [
          { id: 1, team: 'T', pos: { x: 1, y: 1, z: 1 }, alive: true },
          { id: 2, team: 'CT', pos: { x: 6, y: 1, z: 3 }, alive: true, spottedBy: { T: false } },
        ];
        const sample0 = RoundReplay.recordSample({ actors: actorsAtT0, t: 0 }, { round: 3, half: 2 });

        // Duplicate snapshot must be idempotent and keep existing sample intact
        net.applySelf(snap);

        const frameMidMatch = RoundReplay.getFrameAt(0, { viewerId: 1, viewerTeam: 'T', matchOver: false });
        const exportedMid = RoundReplay.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'T', matchOver: false });

        // Add keyframe event + t=1 sample for scrubbing & post-match full replay check
        RoundReplay.recordEvent({
          eventId: 'ev_kf_' + order,
          type: 'kill',
          t: 1,
          matchGen: 1,
          round: 3,
          half: 2,
          actorId: 1,
          team: 'T',
          targetId: 2,
          targetTeam: 'CT',
          pos: { x: 1, y: 1, z: 1 },
          toPos: { x: 6, y: 1, z: 3 },
        });
        const sample1 = RoundReplay.recordSample({
          actors: [
            { id: 1, team: 'T', pos: { x: 2, y: 1, z: 2 }, alive: true },
            { id: 2, team: 'CT', pos: { x: 6, y: 1, z: 3 }, alive: false, spottedBy: { T: true } },
          ],
          t: 1,
        }, { round: 3, half: 2 });

        // Reconnect import of mid-match redacted history maintains strict fog-of-war at t=0 (even if viewer sets matchOver)
        const histForClient = RoundReplay.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'T', matchOver: false });
        const histPostMatchFull = RoundReplay.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'T', matchOver: true });
        RoundReplay.beginMatch({ matchGen: 1 });
        RoundReplay.importHistorySync(histForClient);
        const importedFrame0 = RoundReplay.getFrameAt(0, { roundKey: '1|2|3', viewerId: 1, viewerTeam: 'T', matchOver: false });
        const scrubFrame05 = RoundReplay.getFrameAt(0.5, { roundKey: '1|2|3', viewerId: 1, viewerTeam: 'T', matchOver: false });
        const kfCount = Array.isArray(importedFrame0?.keyframes) ? importedFrame0.keyframes.length : 0;

        // Post-match full replay export/import exposes both actors
        RoundReplay.beginMatch({ matchGen: 1 });
        RoundReplay.importHistorySync(histPostMatchFull);
        const postMatchFrame0 = RoundReplay.getFrameAt(0, { roundKey: '1|2|3', viewerId: 1, viewerTeam: 'T', matchOver: true });

        return {
          team: g.player.team,
          sample0,
          sample1,
          roundsMid: exportedMid.rounds.map((r) => [r.round, r.half, r.samples.length]),
          midActorIds: frameMidMatch?.actors?.map((a) => a.id) || [],
          importedActorIds: importedFrame0?.actors?.map((a) => a.id) || [],
          scrubActorIds: scrubFrame05?.actors?.map((a) => a.id) || [],
          kfCount,
          postMatchActorIds: postMatchFrame0?.actors?.map((a) => a.id) || [],
        };
      };

      return {
        snapshot: runScenario('snapshot'),
        start: runScenario('start'),
        dispatch: runScenario('dispatch'),
        clr: runScenario('clr'),
      };
    })()`, ctx);

    for (const key of ['snapshot', 'start', 'dispatch', 'clr'] as const) {
      const r = res[key];
      expect(r.team).toBe('T');
      expect(r.sample0).toBe(true);
      expect(r.sample1).toBe(true);
      expect(r.midActorIds).toEqual(['1']);
      expect(r.importedActorIds).toEqual(['1']);
      expect(r.scrubActorIds).toEqual(['1']);
      expect(r.kfCount).toBeGreaterThanOrEqual(1);
      expect(r.postMatchActorIds).toEqual(['1', '2']);
      const rd3 = r.roundsMid.find((x: number[]) => x[0] === 3 && x[1] === 2);
      expect(rd3).toEqual([3, 2, 1]);
    }
  });

  it('#07 (F07): Unified fire/extinguish causal order blocks older ext on newer fire, stops nearby unrelated fire from polluting history, and extinguishes older fire in both orders', () => {
    const res = vm.runInContext(`(() => {
      // Case 1: #07 reverse — fire(eid:205, ht:2) then older ext(eid:204, ht:1)
      const { g: g1, net: net1 } = __makeClientGame('comp');
      g1.mode.round = 4;
      Effects.init(g1.scene, g1.world);
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });
      const listFires = () => VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);
      net1.event({ t: 'fire', p: [1, 0, 1], id: 'F', round: 4, eid: 205, ht: 2, cells: [[1, 0, 1]] });
      const revBefore = listFires();
      net1.event({ t: 'ext', p: [1, 0, 1], r: 4.4, round: 4, eid: 204, ht: 1, cells: [[1, 0, 1]] });
      const revAfter = listFires();

      // Case 2: #07 near — old(x=8, eid:203) -> ext(x=0, r=4.4, eid:204) -> new(x=0, eid:205)
      const { g: g2, net: net2 } = __makeClientGame('comp');
      g2.mode.round = 4;
      Effects.init(g2.scene, g2.world);
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });
      const mkFire = (x, id, eid) => ({ t: 'fire', p: [x, 0, 0], id, round: 4, eid, ht: eid / 100, cells: [[x, 0, 0]] });
      net2.event(mkFire(8, 'old', 203));
      net2.event({ t: 'ext', p: [0, 0, 0], r: 4.4, round: 4, eid: 204, ht: 2.04 });
      net2.event(mkFire(0, 'new', 205));
      const nearAfter = listFires();

      // Case 3: fire 203 IS extinguished by ext 204 in BOTH orders (203->204 and 204->203)
      const { g: g3, net: net3 } = __makeClientGame('comp');
      g3.mode.round = 4;
      Effects.init(g3.scene, g3.world);
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });
      net3.event(mkFire(0, 'f203', 203));
      net3.event({ t: 'ext', p: [0, 0, 0], r: 4.4, round: 4, eid: 204, ht: 2.04, cells: [[0, 0, 0]] });
      const fwd203After = listFires();

      const { g: g4, net: net4 } = __makeClientGame('comp');
      g4.mode.round = 4;
      Effects.init(g4.scene, g4.world);
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });
      net4.event({ t: 'ext', p: [0, 0, 0], r: 4.4, round: 4, eid: 204, ht: 2.04, cells: [[0, 0, 0]] });
      net4.event(mkFire(0, 'f203_late', 203));
      const ooo203After = listFires();

      return { revBefore, revAfter, nearAfter, fwd203After, ooo203After };
    })()`, ctx);

    expect(res.revBefore).toEqual([['F', 1]]);
    expect(res.revAfter).toEqual([['F', 1]]);
    expect(res.nearAfter).toEqual([['old', 1], ['new', 1]]);
    expect(res.fwd203After).toEqual([]);
    expect(res.ooo203After).toEqual([]);
  });

  it('#09 (F07): Legacy ID-less fire snapshot creates exactly one shared patch with zero duplicates on repeat, while preserving distinct-ID dual fires at the same point', () => {
    const res = vm.runInContext(`(() => {
      const { g } = __makeClientGame('comp');
      g.mode.round = 4;
      g.time = 10;
      Effects.init(g.scene, g.world);
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });

      g.applyWorldSnapshot({ round: 4, fires: [{ p: [0, 0, 0], life: 7.5, age: 4 }] });
      const firstVu = VolumetricUtil.getFires().map((f) => f.id);
      const firstGame = g.fires.map((f) => f.patch?.id);
      const samePatchRef = g.fires.length === 1 && g.fires[0].patch === VolumetricUtil.getFires()[0] && g.fires[0].fx?.patch === g.fires[0].patch;

      // Repeated snapshot must produce 0 duplicates
      g.applyWorldSnapshot({ round: 4, fires: [{ p: [0, 0, 0], life: 7.5, age: 4 }] });
      const repeatVu = VolumetricUtil.getFires().map((f) => f.id);
      const repeatGame = g.fires.map((f) => f.patch?.id);

      // Distinct-ID dual fires 'A' (3.5s remaining) and 'B' (6.5s remaining) at same spot
      const { g: g2 } = __makeClientGame('comp');
      g2.mode.round = 5;
      g2.time = 20;
      Effects.init(g2.scene, g2.world);
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });
      g2.applyWorldSnapshot({
        round: 5,
        fires: [
          { id: 'A', p: [0, 0, 0], life: 7.5, age: 4.0 },
          { id: 'B', p: [0, 0, 0], life: 7.5, age: 1.0 },
        ],
      });
      const dualVu = VolumetricUtil.getFires().map((f) => ({ id: f.id, rem: Number((f.life - (g2.time - f.createdAt)).toFixed(2)) }));
      const dualGame = g2.fires.map((f) => ({ id: f.id, patchId: f.patch?.id, rem: Number((f.life - f.t).toFixed(2)) }));

      return { firstVu, firstGame, samePatchRef, repeatVu, repeatGame, dualVu, dualGame };
    })()`, ctx);

    expect(res.firstVu).toHaveLength(1);
    expect(res.firstGame).toEqual(res.firstVu);
    expect(res.samePatchRef).toBe(true);
    expect(res.repeatVu).toEqual(res.firstVu);
    expect(res.repeatGame).toEqual(res.firstVu);
    expect(res.dualVu).toEqual([{ id: 'A', rem: 3.5 }, { id: 'B', rem: 6.5 }]);
    expect(res.dualGame).toEqual([
      { id: 'A', patchId: 'A', rem: 3.5 },
      { id: 'B', patchId: 'B', rem: 6.5 },
    ]);
  });

  it('#12 (R01): Stable host shot event ID deduplicates Host + Client mirror shot across direct, wire-emitted, consecutive, shotgun multi-pellet, and chunked sync paths', () => {
    const res = vm.runInContext(`(() => {
      const vo = { viewerId: 1, viewerTeam: 'CT', matchOver: false };

      // 1) Exact deep.mjs #12 live probe (legacy wire packet without sid, matched via ht/proximity)
      const { g: h } = __makeHostGame('comp');
      const { g, net } = __makeClientGame('comp');
      const a = h.actors[1];
      a.id = 2; a.team = 'CT';
      h.player.id = 1; h.player.team = 'CT';
      g.player.id = 1; g.player.team = 'CT';
      h.mode.round = g.mode.round = 1;
      net.matchGen = g.matchGen = h.matchGen = 1;
      const start = () => {
        RoundReplay.beginMatch({ matchGen: 1 });
        RoundReplay.beginRound({ round: 1, half: 1, matchGen: 1, actors: h.actors, startTime: 0 });
      };
      const exp = () => RoundReplay.exportHistorySyncForViewer(vo);

      start();
      h.time = 1;
      h.fireBullet(a, new THREE.Vector3(2, 1, 1), new THREE.Vector3(0, 0, 1), WEAPONS.ak47, { pelletIdx: 0 });
      const hostLive = exp();
      start();
      g.time = 1.08;
      net.byId.set(2, a);
      net.event({ t: 'shot', a: 2, w: 'ak47', o: [2, 1, 1], d: [0, 0, 1], ht: 1 });
      RoundReplay.importHistorySync(hostLive);
      const mergedLive = exp().rounds[0].events.filter((e) => e.type === 'shot');

      // 2) Full actor.tryShoot -> Host wire packet with sid -> Client mirror + 2 consecutive shots + shotgun multi-pellet + chunked sync
      const { g: h2, net: hNet2 } = __makeHostGame('comp');
      const { g: c2, net: cNet2 } = __makeClientGame('comp');
      const shooter = h2.actors[1];
      shooter.id = 2; shooter.team = 'CT'; shooter.alive = true;
      shooter.giveWeapon('ak47'); shooter.slot = 'primary'; shooter.weapon = shooter.inv.primary;
      shooter.nextFire = 0; shooter.drawEnd = 0;
      h2.player.id = 1; h2.player.team = 'CT';
      c2.player.id = 1; c2.player.team = 'CT';
      h2.mode.round = c2.mode.round = 1;
      h2.matchGen = c2.matchGen = hNet2.matchGen = cNet2.matchGen = 2;
      h2.frozen = false; h2.noFire = false;

      RoundReplay.beginMatch({ matchGen: 2 });
      RoundReplay.beginRound({ round: 1, half: 1, matchGen: 2, actors: h2.actors, startTime: 0 });
      hNet2.evq.length = 0;

      // Shot #1 (AK47)
      h2.time = 1.0;
      shooter.fire(h2.time);
      // Shot #2 (genuinely consecutive AK47 shot)
      h2.time = 1.25;
      shooter.nextFire = 0;
      shooter.fire(h2.time);
      // Shot #3 (multi-pellet Nova shotgun — must still produce 1 shot event, not 9!)
      shooter.giveWeapon('nova'); shooter.slot = 'primary'; shooter.weapon = shooter.inv.primary;
      shooter.nextFire = 0; shooter.drawEnd = 0;
      h2.time = 2.0;
      shooter.fire(h2.time);

      const wireShots = hNet2.evq.filter((e) => e && e.t === 'shot');
      const hostExport = RoundReplay.exportHistorySyncForViewer(vo);
      const chunks = RoundReplay.buildChunkedSyncFrames(hostExport, { maxUtf8Bytes: 512, mg: 2 });

      // Client receives wire shots with slight RTT delay, then imports chunked Host history
      RoundReplay.beginMatch({ matchGen: 2 });
      RoundReplay.beginRound({ round: 1, half: 1, matchGen: 2, actors: h2.actors, startTime: 0 });
      cNet2.byId.set(2, shooter);
      for (let i = 0; i < wireShots.length; i++) {
        c2.time = (wireShots[i].ht || 1) + 0.06;
        cNet2.event(wireShots[i]);
      }
      const reassembler = RoundReplay.createChunkReassembler();
      let assembled = null;
      for (const ch of chunks) {
        const resChunk = reassembler.push(ch);
        if (resChunk && resChunk.complete) assembled = resChunk.payload;
      }
      RoundReplay.importHistorySync(assembled);
      const finalEvents = RoundReplay.exportHistorySyncForViewer(vo).rounds[0].events.filter((e) => e.type === 'shot');

      return {
        mergedLiveCount: mergedLive.length,
        mergedLiveId: mergedLive[0]?.eventId,
        wireShotSids: wireShots.map((w) => w.sid),
        wireShotPelletCount: Array.isArray(wireShots[2]?.ds) ? wireShots[2].ds.length : 1,
        hostShotCount: hostExport.rounds[0].events.filter((e) => e.type === 'shot').length,
        finalShotCount: finalEvents.length,
        finalShotIds: finalEvents.map((e) => e.eventId),
      };
    })()`, ctx);

    expect(res.mergedLiveCount).toBe(1);
    expect(res.mergedLiveId).toMatch(/^shot_2_/);
    expect(res.wireShotSids).toHaveLength(3);
    expect(res.wireShotSids.every((s: string) => typeof s === 'string' && s.startsWith('shot_2_'))).toBe(true);
    expect(res.wireShotPelletCount).toBeGreaterThan(1);
    expect(res.hostShotCount).toBe(3);
    expect(res.finalShotCount).toBe(3);
    expect(res.finalShotIds).toEqual(res.wireShotSids);
  });

  it('#16 (C06): Cross-client side-swap loadout sync propagates CT->T dogtagStyle, mvpMusicKit, and gloveId to Host, Client, and Spectator without mutating persistent Settings.data', () => {
    const res = vm.runInContext(`(() => {
      // Configure 3 distinct cosmetic sets: Global default, CT preset, T preset
      Settings.data.dogtagStyle = 'tactical_steel';
      Settings.data.mvpMusicKit = 'default_sandstorm';
      Settings.data.gloves = 'tactical_black';
      if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.equipDogtagStyle === 'function') {
        AchievementsV9.equipDogtagStyle('tactical_steel');
        AchievementsV9.equipMvpMusicKit('default_sandstorm');
      }
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        dogtagStyle: 'arctic_titanium',
        mvpMusicKit: 'cyber_pulse',
        gloves: { id: 'arctic_grip', wear: 0.05 },
      }, { replace: true });
      CosmeticsV9.saveLoadoutPreset('T', 'comp', {
        dogtagStyle: 'obsidian_gold',
        mvpMusicKit: 'synth_overdrive',
        gloves: { id: 'crimson_weave', wear: 0.1 },
      }, { replace: true });

      // Unlock all items in account stub for clean preset verification
      const origUnlock = SandstormAccount.isItemUnlocked;
      SandstormAccount.isItemUnlocked = () => true;
      try {
        const { g: hostG, net: hostNet, broadcasts } = __makeHostGame('comp');
        const { g: cliG, net: cliNet, sent: cliSent } = __makeClientGame('comp');
        const { g: specG, net: specNet } = __makeClientGame('comp', {}, true);

        hostG.matchGen = cliG.matchGen = specG.matchGen = 7;
        hostNet.matchGen = cliNet.matchGen = specNet.matchGen = 7;

        // Add remote client actor (pid=2) on Host starting with global defaults (as sent by Lobby.join info)
        const remoteA = hostG.createActor('CT', false, 'ClientP2', {
          pid: 2,
          dogtagStyle: 'tactical_steel',
          mvpMusicKit: 'default_sandstorm',
        });
        remoteA.id = 2;
        remoteA.alive = true;
        cliG.player.id = 2;
        cliG.player.team = 'CT';
        cliNet.me = cliG.player;
        cliNet.byId.set(2, cliG.player);

        // Helper to pump Client -> Host loadout_sync and Host -> Client/Spectator roster broadcast
        const flushSync = () => {
          while (cliSent.length) {
            const msg = cliSent.shift();
            if (msg && msg.t === 'loadout_sync') {
              hostNet.onMessage(2, msg);
            }
          }
          if (hostNet.rosterDirty) hostNet.sendRoster();
          const roList = hostNet.roster();
          cliNet.roster(roList);
          specNet.roster(roList);
        };

        // Half 1 (CT): Client receives Round 1 CT snapshot -> applies CT preset -> sends loadout_sync
        cliNet.applySelf({
          m: { rd: 1, htd: 0, hlf: 1, ph: 'live' },
          A: [[2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, cliG.player.spawnSeq]],
        });
        flushSync();

        const half1 = {
          hostRemote: { dogtag: remoteA.dogtagStyle, music: remoteA.mvpMusicKit, glove: remoteA.gloveId },
          clientSelf: { dogtag: cliG.player.dogtagStyle, music: cliG.player.mvpMusicKit, glove: cliG.player.gloveId },
          specMirror: {
            dogtag: specNet.byId.get(2)?.dogtagStyle,
            music: specNet.byId.get(2)?.mvpMusicKit,
            glove: specNet.byId.get(2)?.gloveId,
          },
        };

        // Halftime side-swap (CT -> T): Host swaps remote actor team, Client receives Half 2 T snapshot -> sends loadout_sync
        remoteA.team = 'T';
        cliNet.applySelf({
          m: { rd: 3, htd: 1, hlf: 2, ph: 'live' },
          A: [[2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, cliG.player.spawnSeq]],
        });
        flushSync();

        // Make ClientP2 the Half 2 MVP on Host and propagate public match summary to Client & Spectator
        for (const a of hostG.actors) { a.kills = 0; a.mvp = 0; a.damageDealt = 0; }
        remoteA.kills = 12;
        remoteA.mvp = 4;
        remoteA.damageDealt = 1250;
        const hostSummary = hostG.buildMatchSummary('T');
        const pubSummary = hostG.getPublicMatchSummary(hostSummary);
        cliG.applyMatchSummary(pubSummary);
        specG.applyMatchSummary(pubSummary);

        const half2 = {
          hostRemote: { dogtag: remoteA.dogtagStyle, music: remoteA.mvpMusicKit, glove: remoteA.gloveId },
          clientSelf: { dogtag: cliG.player.dogtagStyle, music: cliG.player.mvpMusicKit, glove: cliG.player.gloveId },
          specMirror: {
            dogtag: specNet.byId.get(2)?.dogtagStyle,
            music: specNet.byId.get(2)?.mvpMusicKit,
            glove: specNet.byId.get(2)?.gloveId,
          },
          hostSummaryMvp: { dogtag: hostSummary.mvp?.dogtagStyle, music: hostSummary.mvpMusicKit },
          cliSummaryMvp: { dogtag: cliG.matchSummary?.mvp?.dogtagStyle, music: cliG.matchSummary?.mvpMusicKit },
          specSummaryMvp: { dogtag: specG.matchSummary?.mvp?.dogtagStyle, music: specG.matchSummary?.mvpMusicKit },
        };

        // Exit match: clear temporary overrides and verify persistent Settings.data untouched
        if (typeof CosmeticsV9.clearMatchLoadoutOverride === 'function') CosmeticsV9.clearMatchLoadoutOverride();
        const persistentAfterExit = {
          dogtag: Settings.data.dogtagStyle,
          music: Settings.data.mvpMusicKit,
          gloves: Settings.data.gloves,
        };

        return { half1, half2, persistentAfterExit, broadcastCount: broadcasts.length };
      } finally {
        SandstormAccount.isItemUnlocked = origUnlock;
      }
    })()`, ctx);

    expect(res.half1.hostRemote).toEqual({ dogtag: 'arctic_titanium', music: 'cyber_pulse', glove: 'arctic_grip' });
    expect(res.half1.clientSelf).toEqual({ dogtag: 'arctic_titanium', music: 'cyber_pulse', glove: 'arctic_grip' });
    expect(res.half1.specMirror).toEqual({ dogtag: 'arctic_titanium', music: 'cyber_pulse', glove: 'arctic_grip' });

    expect(res.half2.hostRemote).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive', glove: 'crimson_weave' });
    expect(res.half2.clientSelf).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive', glove: 'crimson_weave' });
    expect(res.half2.specMirror).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive', glove: 'crimson_weave' });
    expect(res.half2.hostSummaryMvp).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive' });
    expect(res.half2.cliSummaryMvp).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive' });
    expect(res.half2.specSummaryMvp).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive' });

    expect(res.persistentAfterExit).toEqual({
      dogtag: 'tactical_steel',
      music: 'default_sandstorm',
      gloves: 'tactical_black',
    });
  });

  it('#19 (M04): escape_infect strictly rejects stale pre-generation and same-generation-dead packets before mutating state, supports 255->1 wraparound, and preserves legacy compatibility', () => {
    const res = vm.runInContext(`(() => {
      // 1) Exact #19 stale probe: spawnSeq=6, killedSq=6, alive=false rejects spawnSeq=5
      const { g: g1, net: net1 } = __makeClientGame('escape');
      const p1 = g1.player;
      p1.id = 1; p1.team = 'CT'; net1.byId.set(1, p1);
      p1.spawnSeq = 6; p1.killedSq = 6; p1.alive = false;
      net1.event({ t: 'escape_infect', id: 1, spawnSeq: 5, clearRagdoll: true });
      const stale5 = [p1.alive, p1.spawnSeq, p1.killedSq, p1.team];

      // 2) Exact same-gen already dead (killedSq === 6) rejects spawnSeq=6
      net1.event({ t: 'escape_infect', id: 1, spawnSeq: 6, clearRagdoll: true });
      const sameDead6 = [p1.alive, p1.spawnSeq, p1.killedSq, p1.team];

      // 3) Wraparound 255 -> 1 succeeds (diff = 2 <= 128), then stale wraparound 255 vs 1 (diff = 254 > 128) is rejected
      const { g: g2, net: net2 } = __makeClientGame('escape');
      const p2 = g2.player;
      p2.id = 2; p2.team = 'CT'; net2.byId.set(2, p2);
      p2.spawnSeq = 255; p2.killedSq = 255; p2.alive = false;
      net2.event({ t: 'escape_infect', id: 2, spawnSeq: 1, clearRagdoll: true });
      const wrapForward = [p2.alive, p2.spawnSeq, p2.killedSq, p2.team];

      p2.alive = false; p2.killedSq = 1;
      net2.event({ t: 'escape_infect', id: 2, spawnSeq: 255, clearRagdoll: true });
      const wrapStaleRejected = [p2.alive, p2.spawnSeq, p2.killedSq, p2.team];

      // 4) Legacy V2 runtime.mjs #19 (no spawnSeq field) still succeeds and survives applyMirror
      const { g: g3, net: net3 } = __makeClientGame('escape');
      const p3 = g3.player;
      p3.id = 3; p3.team = 'CT'; p3.alive = false; p3.spawnSeq = 3; p3.killedSq = 3;
      net3.byId.set(3, p3);
      net3.event({ t: 'escape_infect', id: 3, clearRagdoll: true });
      const row = [3, 3, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 3];
      net3.applyMirror(p3, row, row, 1, 0, 1 / 128);
      const legacyAfterMirror = { alive: p3.alive, team: p3.team, killedSq: p3.killedSq };

      return { stale5, sameDead6, wrapForward, wrapStaleRejected, legacyAfterMirror };
    })()`, ctx);

    expect(res.stale5).toEqual([false, 6, 6, 'CT']);
    expect(res.sameDead6).toEqual([false, 6, 6, 'CT']);
    expect(res.wrapForward).toEqual([true, 1, -1, 'T']);
    expect(res.wrapStaleRejected).toEqual([false, 1, 1, 'T']);
    expect(res.legacyAfterMirror).toEqual({ alive: true, team: 'T', killedSq: -1 });
  });

  it('#20 (M05): Soft-collision push validates oriented prop hulls via overlapHullXZ + map bounds on BOTH Host and Client across all 4 props, corners, narrow doors, and continuous multi-actor pushing', () => {
    const res = vm.runInContext(`(() => {
      // 1) Exact #20 push probe
      const { g: gPush } = __makeClientGame('prophunt');
      const p1 = gPush.player;
      p1.simulate = () => {}; p1.alive = true;
      p1.pos.set(0.76, 0, 0);
      p1.propId = 'table'; p1.propBox = { hx: 0.75, hy: 0.4, hz: 0.35 };
      gPush.actors = [p1, { id: 2, alive: true, pos: { x: 1.66, y: 0, z: 0 } }];
      gPush.world.add(-3, 0, -2, 0, 2, 2, 'stone');
      gPush.world.build();
      const widths1 = [];
      const orig1 = gPush.world.overlapHull.bind(gPush.world);
      gPush.world.overlapHull = (x, y, z, h, height) => { widths1.push(h); return orig1(x, y, z, h, height); };
      gPush.tickClient(1 / 128);
      const probePush = {
        widths: widths1,
        overlap: gPush.world.overlapHullXZ(p1.pos.x, p1.pos.y, p1.pos.z, 0.75, 0.35, 0.8),
        left: p1.pos.x - 0.75,
      };

      // 2) Exact #20 disguise probe
      const { g: gDisg } = __makeClientGame('prophunt');
      const p2 = gDisg.player;
      p2.simulate = () => {}; p2.alive = true;
      p2.pos.set(0.76, 0, 0); p2.team = 'T'; p2.isProp = true;
      p2.propFacingLocked = true; p2.propLockedYaw = 0; p2.yaw = 0;
      gDisg.actors = [p2, { id: 2, alive: true, pos: { x: 1.66, y: 0, z: 0 } }];
      gDisg.world.add(-3, 0, -2, 0, 2, 2, 'stone');
      gDisg.world.build();
      const hostDisg = __makeHostGame('prophunt').g;
      hostDisg.world = gDisg.world;
      const check = hostDisg.mode.disguiseAs(p2, 'table');
      const widths2 = [];
      const orig2 = gDisg.world.overlapHull.bind(gDisg.world);
      gDisg.world.overlapHull = (x, y, z, h, height) => { widths2.push(h); return orig2(x, y, z, h, height); };
      gDisg.tickClient(1 / 128);
      const probeDisguise = {
        ok: check.ok,
        widths: widths2,
        overlap: gDisg.world.overlapHullXZ(p2.pos.x, p2.pos.y, p2.pos.z, 0.75, 0.35, 0.8),
        left: p2.pos.x - 0.75,
      };

      // 3) Matrix test across Host & Client, all 4 props (crate, barrel, table, chair), locked/unlocked, rotated 90deg, wall corner + narrow doorway + continuous 30-tick multi-actor push
      const matrixViolations = [];
      for (const side of ['host', 'client']) {
        for (const propId of ['crate', 'barrel', 'table', 'chair']) {
          for (const locked of [true, false]) {
            const { g: gm } = side === 'host' ? __makeHostGame('prophunt') : __makeClientGame('prophunt');
            const propActor = gm.player;
            propActor.simulate = () => {};
            propActor.alive = true;
            propActor.team = 'T';
            propActor.isProp = true;
            propActor.propFacingLocked = locked;
            propActor.propLockedYaw = locked ? Math.PI / 2 : 0;
            propActor.yaw = locked ? 0 : Math.PI / 4;
            // Corner walls at x <= 0 and z <= 0, plus narrow door pillar at x >= 2.2
            gm.world.add(-3, 0, -4, 0, 2.5, 4, 'stone');
            gm.world.add(-3, 0, -4, 4, 2.5, 0, 'stone');
            gm.world.add(2.4, 0, -4, 3.4, 2.5, 4, 'stone');
            gm.world.build();
            const hostMode = __makeHostGame('prophunt').g;
            hostMode.world = gm.world;
            propActor.pos.set(1.15, 0, 1.15);
            const dRes = hostMode.mode.disguiseAs(propActor, propId);
            if (!dRes.ok) continue;
            const hull = propActor.getCollisionHull();
            // Place 2 pushing actors crowding the prop towards the corner walls for 30 continuous ticks
            const pusherA = { id: 20, alive: true, remote: true, disconnected: false, pos: new THREE.Vector3(propActor.pos.x + hull.hx + 0.25, 0, propActor.pos.z), hullH: () => 1.8, simulate() {} };
            const pusherB = { id: 21, alive: true, remote: true, disconnected: false, pos: new THREE.Vector3(propActor.pos.x, 0, propActor.pos.z + hull.hz + 0.25), hullH: () => 1.8, simulate() {} };
            gm.actors = [propActor, pusherA, pusherB];
            for (let t = 0; t < 30; t++) {
              if (side === 'host') {
                gm._trySoftPushActor(propActor, -0.09, -0.09, true, gm._actorSoftDims(propActor));
              } else {
                gm.tickClient(1 / 128);
              }
              const ov = gm.world.overlapHullXZ(propActor.pos.x, propActor.pos.y, propActor.pos.z, hull.hx, hull.hz, hull.h);
              if (ov) {
                matrixViolations.push({ side, propId, locked, tick: t, x: propActor.pos.x, z: propActor.pos.z });
                break;
              }
            }
          }
        }
      }

      return { probePush, probeDisguise, matrixViolations };
    })()`, ctx);

    expect(res.probePush.widths).toEqual([]);
    expect(res.probePush.overlap).toBeNull();
    expect(res.probePush.left).toBeGreaterThanOrEqual(0);

    expect(res.probeDisguise.ok).toBe(true);
    expect(res.probeDisguise.widths).toEqual([]);
    expect(res.probeDisguise.overlap).toBeNull();
    expect(res.probeDisguise.left).toBeGreaterThanOrEqual(0);

    expect(res.matrixViolations).toEqual([]);
  });

  it('#22 (W06-W08): Knife hit/rec preserves same-batch causal order & terminal tombstone on out-of-order packets, and persists bolt/flare/knife endpoints through full replay export->import->re-export', () => {
    const res = vm.runInContext(`(() => {
      // 1) Exact #22 queue probe
      const { g, net } = __makeClientGame('tdm');
      net._ingestEvents([
        { t: 'v9_knife_hit', knifeId: 'k1', id: 'k1', p: [0, 1, -1], recoverPos: [0, 0.04, -1], ow: 1, tm: 'CT', stuck: true, ht: 1 },
        { t: 'v9_knife_rec', id: 'k1', by: 1, recoverPos: [0, 0.04, -1], ht: 1 },
      ]);
      const pending = net.evq.map((e) => e.t);
      for (const ev of net.evq) net.event(ev);
      const queueProbe = {
        pending,
        stuckLen: g._v9Knives.getStuck().length,
        recovered: g._v9Knives.isRecovered('k1'),
      };

      // 2) Reverse out-of-order: v9_knife_rec arrives BEFORE v9_knife_hit + duplicate redelivery -> zero ghost knife, zero double ammo
      const { g: gOoo, net: netOoo } = __makeClientGame('tdm');
      gOoo.player.id = 1;
      gOoo.player.inv.throwingKnife = new WeaponInst('throwing_knife');
      gOoo.player.inv.throwingKnife.mag = 0;
      gOoo.player.inv.throwingKnife.reserve = 1;
      netOoo.byId.set(1, gOoo.player);
      netOoo.event({ t: 'v9_knife_rec', id: 'k_ooo', by: 1, recoverPos: [2, 0.05, -3], ht: 2 });
      netOoo.event({ t: 'v9_knife_hit', knifeId: 'k_ooo', id: 'k_ooo', p: [2, 1, -3], recoverPos: [2, 0.05, -3], ow: 1, tm: 'CT', stuck: true, ht: 1.9 });
      netOoo.event({ t: 'v9_knife_rec', id: 'k_ooo', by: 1, recoverPos: [2, 0.05, -3], ht: 2 });
      const oooResult = {
        stuckLen: gOoo._v9Knives.getStuck().length,
        recovered: gOoo._v9Knives.isRecovered('k_ooo'),
        mag: gOoo.player.inv.throwingKnife.mag,
        reserve: gOoo.player.inv.throwingKnife.reserve,
      };

      // 3) Replay endpoint persistence read BACK via exportHistorySyncForViewer -> importHistorySync -> exportHistorySyncForViewer
      const { g: gRep, net: netRep } = __makeClientGame('tdm');
      gRep.mode.round = 1;
      gRep.matchGen = netRep.matchGen = 9;
      gRep.time = 3.0;
      RoundReplay.beginMatch({ matchGen: 9 });
      RoundReplay.beginRound({ round: 1, half: 1, matchGen: 9, actors: gRep.actors, startTime: 0 });
      netRep.event({ t: 'v9_bolt_hit', boltId: 'b1', p: [4.25, 1.5, -2.5], n: [0, 0, 1], stuck: true, ow: 1 });
      netRep.event({ t: 'v9_flare_land', flareId: 'f1', crateId: 'c1', kind: 'supply', p: [7.5, 0.1, -6.2], dropPos: [8.0, 0.1, -6.5], ow: 1, tm: 'CT', invalid: false });
      netRep.event({ t: 'v9_knife_hit', knifeId: 'k2', p: [1.2, 1.1, -4.4], recoverPos: [1.2, 0.04, -4.4], ow: 1, tm: 'CT', stuck: true });
      netRep.event({ t: 'v9_knife_rec', knifeId: 'k2', id: 'k2', by: 1, recoverPos: [1.2, 0.04, -4.4] });

      const vo = { viewerId: 1, viewerTeam: 'CT', matchOver: false };
      const exp1 = RoundReplay.exportHistorySyncForViewer(vo);
      RoundReplay.beginMatch({ matchGen: 9 });
      RoundReplay.importHistorySync(exp1);
      const exp2 = RoundReplay.exportHistorySyncForViewer(vo);
      const evs = exp2.rounds[0].events;
      const byType = (t) => evs.find((e) => e.type === t);

      return {
        queueProbe,
        oooResult,
        bolt: byType('v9_bolt_hit'),
        flare: byType('v9_flare_land'),
        knifeHit: byType('v9_knife_hit'),
        knifeRec: byType('v9_knife_rec'),
      };
    })()`, ctx);

    expect(res.queueProbe).toEqual({ pending: [], stuckLen: 0, recovered: true });
    expect(res.oooResult).toEqual({ stuckLen: 0, recovered: true, mag: 0, reserve: 1 });
    expect(res.bolt?.impactPos).toEqual({ x: 4.25, y: 1.5, z: -2.5 });
    expect(res.flare?.dropPos).toEqual({ x: 8, y: 0.1, z: -6.5 });
    expect(res.flare?.impactPos).toEqual({ x: 7.5, y: 0.1, z: -6.2 });
    expect(res.knifeHit?.recoverPos).toEqual({ x: 1.2, y: 0.04, z: -4.4 });
    expect(res.knifeRec?.recoverPos).toEqual({ x: 1.2, y: 0.04, z: -4.4 });
  });

  it('#23 (W07): Flare gun full lifecycle enforces cooldown-only invalid-landing refund (no ammo refund) with 100% Host/Client ammo and crate parity', () => {
    const res = vm.runInContext(`(() => {
      const { g: hG, net: hNet } = __makeHostGame('tdm');
      const { g: cG, net: cNet } = __makeClientGame('tdm');

      const hA = hG.player;
      const cA = cG.player;
      hA.id = 1; cA.id = 1;
      hA.team = 'CT'; cA.team = 'CT';
      cNet.byId.set(1, cA);
      hG.time = 10; cG.time = 10;

      // Give flare_gun (mag: 1, reserve: 3, cooldown: 20s) in supply mode on Host & Client
      hA.inv.secondary = new WeaponInst('flare_gun');
      hA.inv.secondary.flareMode = 'supply';
      hA.slot = 'secondary'; hA.weapon = hA.inv.secondary;
      cA.inv.secondary = new WeaponInst('flare_gun');
      cA.inv.secondary.flareMode = 'supply';
      cA.slot = 'secondary'; cA.weapon = cA.inv.secondary;

      const syncHostToClient = () => {
        const stRow = hNet.encodeState(hA);
        cNet.applyStatePacket([stRow], hG.time);
        while (hNet.evq.length) {
          const ev = hNet.evq.shift();
          cNet.event(ev);
        }
      };

      // Step 1: Cooldown reject when cooldown active -> 0 ammo consumed, 0 flares spawned
      hG._v9Flares.setCooldownReadyAt(1, hG.time + 18);
      cG._v9Flares.setCooldownReadyAt(1, cG.time + 18);
      const beforeRejectFlares = hG._v9Flares.getActive().length;
      const rejectRes = hA.fireFlareGun(hG.time);
      const afterReject = {
        ok: rejectRes.ok,
        reason: rejectRes.reason,
        mag: hA.weapon.mag,
        reserve: hA.weapon.reserve,
        flares: hG._v9Flares.getActive().length - beforeRejectFlares,
      };

      // Step 2: Clear cooldown & fire real flare (mag 1 -> 0, reserve 3, cooldown 20s)
      hG._v9Flares.setCooldownReadyAt(1, 0);
      cG._v9Flares.setCooldownReadyAt(1, 0);
      hA.pos.set(0, 0, 0); hA.yaw = 0; hA.pitch = -0.35;
      const fire1 = hA.fireFlareGun(hG.time);
      syncHostToClient();
      const afterFire1 = {
        ok: fire1.ok,
        hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
        cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
        hCd: Math.round(hG._v9Flares.getCooldownRemaining(1, hG.time)),
      };

      // Step 3: Reload (mag 0 -> 1, reserve 3 -> 2)
      hA.weapon.mag = 1; hA.weapon.reserve = 2;
      hG.time += 22; cG.time += 22; // wait out first cooldown
      syncHostToClient();

      // Step 4: Fire indoors (under roof box) -> invalid landing consumes mag 1->0, refunds cooldown to 0s ONLY (NOT ammo!)
      hG.world.add(-5, 3, -5, 5, 4, 5, 'stone');
      hG.world.build();
      hA.pos.set(0, 0, 0); hA.yaw = 0; hA.pitch = -0.4;
      hG._v9Flares.clear();
      cG._v9Flares.clear();
      hG._v9SupplyCrates.length = 0;
      cG._v9SupplyCrates.length = 0;
      hA.fireFlareGun(hG.time);
      // Advance until flare lands under roof
      for (let i = 0; i < 120; i++) {
        hG.time += 1 / 60;
        cG.time += 1 / 60;
        hG._stepV9WeaponsAndModes(1 / 60);
        syncHostToClient();
        if (hG._v9Flares.getActive().length === 0) break;
      }
      const afterInvalid = {
        hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
        cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
        hCd: hG._v9Flares.getCooldownRemaining(1, hG.time),
        cCd: cG._v9Flares.getCooldownRemaining(1, cG.time),
        hCrates: hG._v9SupplyCrates.length,
        cCrates: cG._v9SupplyCrates.length,
      };

      // Step 5: Reload (mag 0 -> 1, reserve 2 -> 1) and fire outside roof in open sky -> valid landing spawns crate once & sets 20s cooldown
      hA.weapon.mag = 1; hA.weapon.reserve = 1;
      syncHostToClient();
      hA.pos.set(20, 0, 0); hA.yaw = 0; hA.pitch = -0.35;
      const fireValid = hA.fireFlareGun(hG.time);
      for (let i = 0; i < 180; i++) {
        hG.time += 1 / 60;
        cG.time += 1 / 60;
        hG._stepV9WeaponsAndModes(1 / 60);
        syncHostToClient();
        if (hG._v9SupplyCrates.length > 0) break;
      }
      const afterValid = {
        ok: fireValid.ok,
        hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
        cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
        hCd: Math.round(hG._v9Flares.getCooldownRemaining(1, hG.time)),
        hCrates: hG._v9SupplyCrates.length,
        cCrates: cG._v9SupplyCrates.length,
      };

      return { afterReject, afterFire1, afterInvalid, afterValid };
    })()`, ctx);

    expect(res.afterReject).toEqual({ ok: false, reason: 'cooldown', mag: 1, reserve: 3, flares: 0 });
    expect(res.afterFire1).toEqual({ ok: true, hMag: 0, hRes: 3, cMag: 0, cRes: 3, hCd: 20 });
    expect(res.afterInvalid).toEqual({ hMag: 0, hRes: 2, cMag: 0, cRes: 2, hCd: 0, cCd: 0, hCrates: 0, cCrates: 0 });
    expect(res.afterValid.ok).toBe(true);
    expect(res.afterValid.hMag).toBe(0);
    expect(res.afterValid.hRes).toBe(1);
    expect(res.afterValid.cMag).toBe(0);
    expect(res.afterValid.cRes).toBe(1);
    expect(res.afterValid.hCd).toBeGreaterThanOrEqual(17);
    expect(res.afterValid.hCrates).toBe(1);
    expect(res.afterValid.cCrates).toBe(1);
  });
});
