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

function createRuntimeVm() {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  const playedSounds: Array<{ name: string; opts: unknown }> = [];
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
    navigator: { userAgent: 'VitestV3NetCore' },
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
    'js/gunsmith.js', 'js/optics.js', 'js/qol-tactics.js', 'js/training-counterstrafe.js',
    'js/adaptive-gfx.js', 'js/env-destruct-doors.js', 'js/volumetric-util.js', 'js/weather-presets.js',
    'js/world.js', 'js/map.js', 'js/maps-v5.js', 'js/nav.js',
    'js/weapons.js', 'js/weapons-v9.js', 'js/gltf-models.js', 'js/models.js',
    'js/effects.js', 'js/ragdoll.js', 'js/actor.js', 'js/bot.js', 'js/viewmodel.js',
    'js/contracts.js', 'js/parkour.js', 'js/modes-fun.js', 'js/modes-v9.js',
    'js/replay-timeline.js', 'js/achievements-v9.js', 'js/cosmetics-v9.js', 'js/training-retake.js',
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
      Sound.play = (name, opts) => { __playedSounds.push({ name: String(name), opts }); return orig(name, opts); };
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
    }

    globalThis.__makeTestEng = (opts) => {
      const scene = new THREE.Scene();
      const world = new World();
      world.add(-50, -1, -50, 50, 0, 50, 'stone');
      if (opts && opts.wallAtX != null) {
        const wx = opts.wallAtX;
        world.add(wx - 0.5, 0, -25, wx + 0.5, 5, 25, 'concrete');
      }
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
      const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
      return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
    };

    globalThis.__makeHostGame = (modeId, extraOpts, engOpts) => {
      const eng = __makeTestEng(engOpts);
      const sent = [];
      const p2pPeers = new Set((extraOpts && extraOpts._p2pPids) || []);
      const conn = {
        id: 1,
        ok: true,
        sent,
        peers: new Map(),
        isPeerP2P: (pid) => p2pPeers.has(Number(pid)),
        peerTransport: (pid) => (p2pPeers.has(Number(pid)) ? 'p2p' : 'ws'),
        p2pCounts: () => ({ total: p2pPeers.size, direct: p2pPeers.size, turn: 0 }),
        sendTo: (to, msg, forceWs) => sent.push({ channel: forceWs ? 'ws' : (p2pPeers.has(Number(to)) ? 'p2p' : 'ws'), to, msg, forceWs: !!forceWs }),
        sendToFast: (to, msg) => sent.push({ channel: p2pPeers.has(Number(to)) ? 'p2p' : 'ws', to, msg, fast: true }),
        sendPoseUnicast: (to, msg, preferP2p) => sent.push({ channel: (preferP2p && p2pPeers.has(Number(to))) ? 'p2p' : 'ws', to, msg, pose: true }),
        broadcastGame: (json, unreliable, pids, binObj, opts) => {
          const msg = binObj || (typeof json === 'string' ? JSON.parse(json) : json);
          sent.push({ channel: (opts && opts.wsOnly) ? 'ws' : 'broadcast', to: '*', pids, msg, unreliable: !!unreliable, opts });
        },
      };
      const hostNet = new NetHost(conn, { matchGen: (extraOpts && extraOpts.matchGen) || 1 });
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
      return { g, net: hostNet, conn, sent };
    };

    globalThis.__makeClientGame = (modeId, extraOpts, isSpec, engOpts) => {
      const eng = __makeTestEng(engOpts);
      const cliNet = new NetClient(
        { id: isSpec ? 99 : 2, ok: true, transport: 'ws', send() {}, sendFast() {} },
        { spec: !!isSpec, matchGen: (extraOpts && extraOpts.matchGen) || 1 },
      );
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: cliNet, spec: !!isSpec }, extraOpts || {}));
      if (!g.player) {
        const p = new Actor(g, 1, 'CT', 'Player', true, false);
        g.actors.push(p);
        g.player = p;
      }
      g.player.alive = true;
      return { g, net: cliNet };
    };
  })();`, ctx);
  return { ctx, playedSounds };
}

describe('Sandstorm Post-V8 V3 Wave 1b — Core Network, Visibility, Chunked Replay, Nade Cap, Fire/Smoke & Reactive Gating', { timeout: 25_000 }, () => {
  let ctx: vm.Context;

  beforeAll(() => {
    ctx = createRuntimeVm().ctx;
  }, 20_000);

  it('#01: Prop Hunt hint sound & visibility filtering strips disguised hider coords BEFORE host dispatch across spectator, WS, P2P, occluded/distant hunter, local playback & late-join worldInit', () => {
    const res = vm.runInContext(`(() => {
      // Wall at x = 0 separates west (x < 0) and east (x > 0)
      const { g, net, sent } = __makeHostGame('prophunt', { _p2pPids: [20, 21] }, { wallAtX: 0 });
      g.mode.phase = 'live';
      const hider = g.player;
      hider.alive = true;
      hider.team = 'T';
      hider.isProp = true;
      hider.isHunter = false;
      hider.pos.set(12, 1, 6);
      g.camera.position.set(-50, 1, 0);

      // 1. Exact Astra runtime.mjs #01 reproduction
      net.evq.length = 0;
      g.mode._emitHints();
      const astraGenerated = net.evq.slice();
      const astraSpectator = net._filterEventsForPropHuntViewer(net.evq, null, true);

      // Add remote players:
      // - pid 20 (P2P): in-range unoccluded hunter at (6, 0, 6) -> distance 6m, same side of x=0 wall -> ALLOWED (redacted id/srcId)
      // - pid 21 (P2P): occluded hunter at (-6, 0, 6) -> distance 18m, blocked by wall at x=0 -> BLOCKED
      // - pid 22 (WS): distant unoccluded hunter at (49, 0, 6) -> distance 37m > 34m -> BLOCKED
      // - pid 23 (WS): hider teammate at (15, 0, 8) -> ALLOWED
      const mkRem = (id, pid, team, x, y, z, isProp) => {
        const a = new Actor(g, id, team, 'P' + id, false, false);
        a.remote = true; a.pid = pid; a.alive = true;
        a.isProp = !!isProp; a.isHunter = !isProp;
        a.pos.set(x, y, z);
        g.actors.push(a);
        return a;
      };
      const hunterVisibleP2P = mkRem(10, 20, 'CT', 6, 0, 6, false);
      const hunterOccludedP2P = mkRem(11, 21, 'CT', -6, 0, 6, false);
      const hunterFarWS = mkRem(12, 22, 'CT', 49, 0, 6, false);
      const hiderMateWS = mkRem(13, 23, 'T', 15, 0, 8, true);

      // Register a WS spectator (pid 99)
      globalThis.Lobby = { spectators: [{ pid: 99, id: 99, name: 'Spec' }] };

      // Dispatch through NetHost.postTick() so WS, P2P, and Spectator all go through real host dispatch
      sent.length = 0;
      net.evq.length = 0;
      g.mode._emitHints();
      const emittedHintBatchCount = net.evq.length;
      net.postTick();

      const evsTo = (pid) => sent
        .filter((s) => s.to === pid && s.msg && s.msg.t === 'ev')
        .flatMap((s) => s.msg.ev || []);

      const gotVisibleP2P = evsTo(20);
      const gotOccludedP2P = evsTo(21);
      const gotFarWS = evsTo(22);
      const gotHiderWS = evsTo(23);
      const gotSpecWS = evsTo(99);

      // Hide phase must block even in-range unoccluded hunter!
      g.mode.phase = 'hide';
      net.evq.length = 0;
      g.mode._emitHints();
      const hidePhaseHunter = net._filterEventsForPropHuntViewer(net.evq, hunterVisibleP2P, false);
      g.mode.phase = 'live';

      // Late-join sendSyncTo for spectator (pid 99) and occluded hunter (pid 21): no hider coords in worldInit or st!
      sent.length = 0;
      net.sendSyncTo(99, true);
      net.sendSyncTo(21, true);
      const specWorldInit = sent.find((s) => s.to === 99 && s.msg && s.msg.t === 'worldInit');
      const occWorldInit = sent.find((s) => s.to === 21 && s.msg && s.msg.t === 'worldInit');

      // Local host playback gating BEFORE Sound.play:
      // Make local player a hunter who is occluded on west side of wall -> Sound.play('ping') must NOT fire!
      const localCheck = {};
      const localHunter = new Actor(g, 50, 'CT', 'LocalHunter', true, false);
      localHunter.isProp = false; localHunter.isHunter = true; localHunter.alive = true;
      g.player = localHunter;
      g.actors.push(localHunter);

      // Occluded local hunter
      localHunter.pos.set(-6, 0, 6);
      g.camera.position.set(-6, 1.6, 6);
      __playedSounds.length = 0;
      g.playAt('ping', hider.pos, { vol: 0.72, ref: 6, maxDist: 34, src: hider.id, srcId: hider.id, propHint: true, net: false });
      localCheck.occludedPlayed = __playedSounds.filter((x) => x.name === 'ping').length;

      // Local spectator
      g.spectatorOnly = true;
      localHunter.pos.set(6, 0, 6);
      g.camera.position.set(6, 1.6, 6);
      __playedSounds.length = 0;
      g.playAt('ping', hider.pos, { vol: 0.72, ref: 6, maxDist: 34, src: hider.id, srcId: hider.id, propHint: true, net: false });
      localCheck.spectatorPlayed = __playedSounds.filter((x) => x.name === 'ping').length;

      // In-range unoccluded local hunter
      g.spectatorOnly = false;
      __playedSounds.length = 0;
      g.playAt('ping', hider.pos, { vol: 0.72, ref: 6, maxDist: 34, src: hider.id, srcId: hider.id, propHint: true, net: false });
      localCheck.visibleHunterPlayed = __playedSounds.filter((x) => x.name === 'ping').length;

      delete globalThis.Lobby;
      g.dispose();

      return {
        astraGeneratedCount: astraGenerated.length,
        astraGeneratedSndTagged: astraGenerated.some((e) => e.t === 'snd' && e.propHint === 1 && e.srcId === hider.id),
        astraSpectator,
        gotVisibleP2P,
        gotOccludedP2P,
        gotFarWS,
        emittedHintBatchCount,
        gotHiderWSCount: gotHiderWS.length,
        gotSpecWS,
        hidePhaseHunter,
        specModeSnap: specWorldInit && specWorldInit.msg && specWorldInit.msg.snap && specWorldInit.msg.snap.modeSnap,
        occModeSnap: occWorldInit && occWorldInit.msg && occWorldInit.msg.snap && occWorldInit.msg.snap.modeSnap,
        localCheck,
      };
    })()`, ctx);

    // Exact Astra #01 assertion: ZERO prophunt_hint and ZERO snd for spectator!
    expect(res.astraGeneratedSndTagged).toBe(true);
    expect(res.astraSpectator).toEqual([]);
    expect(res.gotSpecWS).toEqual([]);

    // Occluded P2P hunter and out-of-range WS hunter get ZERO hint/snd coords
    expect(res.gotOccludedP2P).toEqual([]);
    expect(res.gotFarWS).toEqual([]);
    expect(res.hidePhaseHunter).toEqual([]);

    // In-range unoccluded P2P hunter gets redacted prophunt_hint & redacted snd (no actor id leak!)
    expect(res.gotVisibleP2P.some((e: any) => e.t === 'prophunt_hint' && e.id === undefined && e.srcId === undefined && Array.isArray(e.p))).toBe(true);
    expect(res.gotVisibleP2P.some((e: any) => e.t === 'snd' && e.n === 'ping' && e.s === undefined && e.srcId === undefined && Array.isArray(e.p))).toBe(true);

    // Hider teammate receives all generated hints
    expect(res.emittedHintBatchCount).toBeGreaterThanOrEqual(2);
    expect(res.gotHiderWSCount).toBe(res.emittedHintBatchCount);

    // Late-join worldInit strictly redacts hiders for both spectator and occluded hunter
    expect(res.specModeSnap.hidersRedacted).toBe(true);
    expect(res.specModeSnap.hiders).toBeUndefined();
    expect(res.occModeSnap.hidersRedacted).toBe(true);
    expect(res.occModeSnap.hiders).toBeUndefined();

    // Local host playback enforces exact same visibility/spectator rules BEFORE Sound.play
    expect(res.localCheck.occludedPlayed).toBe(0);
    expect(res.localCheck.spectatorPlayed).toBe(0);
    expect(res.localCheck.visibleHunterPlayed).toBe(1);
  });

  it('#12: NetHost.sendReplaySyncTo chunks oversized 5v5 96-sample multi-round payloads (< 65536 UTF-8 B per wire frame) and NetClient reassembles out-of-order/duplicated/corrupt/superseded frames cleanly', () => {
    const res = vm.runInContext(`(() => {
      const { g: hg, net: hostNet, sent } = __makeHostGame('comp', { matchGen: 7 });
      const r = window.RoundReplay;
      const actors = Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        name: '玩家_' + i + '_测试',
        team: i < 5 ? 'CT' : 'T',
        pos: { x: i + 1, y: 1, z: 3 },
        yaw: 0.25 * i,
        alive: true,
        hp: 100,
        hasC4: i === 5,
        weaponId: i < 5 ? 'm4a4' : 'ak47',
        spottedBy: { CT: i < 5, T: i >= 5 },
      }));

      // Add remote CT viewer (pid 20, actor id 1)
      const remoteCt = new Actor(hg, 1, 'CT', 'ViewerCT', false, false);
      remoteCt.remote = true; remoteCt.pid = 20; remoteCt.alive = true;
      hg.actors.push(remoteCt);

      r.beginMatch({ matchId: 'm_chunk_12', matchGen: 7, mapId: 'dust', modeId: 'comp' });
      for (let round = 1; round <= 2; round++) {
        r.beginRound({ matchGen: 7, half: 1, round, startTime: (round - 1) * 100, actors });
        for (let s = 0; s < 96; s++) {
          const t = s / 10;
          const stepActors = actors.map((a, idx) => Object.assign({}, a, {
            pos: { x: a.pos.x + s * 0.08, y: 1, z: a.pos.z + (idx % 2 === 0 ? s * 0.03 : -s * 0.03) },
            spottedBy: { CT: idx < 5 || s >= 20, T: idx >= 5 || s >= 20 },
          }));
          r.recordSample({ actors: stepActors, t, bomb: { x: 10, y: 0, z: 5, planted: s >= 50, carrierTeam: 'T', spottedBy: { CT: s >= 40, T: true } } });
        }
        r.recordEvent({ eventId: 'shot_r' + round, type: 'shot', absTime: (round - 1) * 100 + 2.5, actorId: 1, actorName: 'P0', team: 'CT', pos: { x: 3, y: 1, z: 3 }, weaponId: 'm4a4', visibleToTeams: ['CT', 'T'] });
        r.recordEvent({ eventId: 'kill_r' + round, type: 'kill', absTime: (round - 1) * 100 + 3.2, actorId: 1, actorName: 'P0', team: 'CT', targetId: 6, targetName: 'P5', targetTeam: 'T', pos: { x: 3, y: 1, z: 3 }, toPos: { x: 8, y: 1, z: 3 }, weaponId: 'm4a4', visibleToTeams: ['CT', 'T'] });
        r.recordEvent({ eventId: 'plant_r' + round, type: 'c4_plant', absTime: (round - 1) * 100 + 5.0, actorId: 7, actorName: 'P6', team: 'T', pos: { x: 10, y: 0, z: 5 }, site: 'A', visibleToTeams: ['CT', 'T'] });
        r.recordEvent({ eventId: 'defuse_r' + round, type: 'c4_defuse', absTime: (round - 1) * 100 + 8.5, actorId: 1, actorName: 'P0', team: 'CT', pos: { x: 10, y: 0, z: 5 }, site: 'A', visibleToTeams: ['CT', 'T'] });
        r.endRound({ matchGen: 7, half: 1, round, winner: 'CT', reason: 'defuse', mvpId: 1, mvpName: 'P0', score: { CT: round, T: 0 }, absTime: (round - 1) * 100 + 9.6 });
      }

      // 1. Reconnect (matchOver: false) — check raw exceeds 65536 B and chunked frames stay strictly < 65536 B!
      const rawReconn = r.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'CT', matchOver: false });
      const rawReconnBytes = r.utf8ByteLength('999|' + JSON.stringify({ t: 'replay_sync', mode: 'reconnect', payload: rawReconn, mg: 7 }));

      sent.length = 0;
      hostNet.sendReplaySyncTo(20, { mode: 'reconnect', matchOver: false, forceWs: true });
      const reconnFrames = sent.map((s) => s.msg);
      const reconnMaxWire = Math.max(...reconnFrames.map((f) => r.utf8ByteLength('999|' + JSON.stringify(f))));

      // 2. Match over (matchOver: true) — even larger, every frame strictly < 65536 B!
      const rawOver = r.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'CT', matchOver: true });
      const rawOverBytes = r.utf8ByteLength('999|' + JSON.stringify({ t: 'replay_sync', mode: 'match_over', payload: rawOver, mg: 7 }));

      sent.length = 0;
      hostNet.sendReplaySyncTo(20, { mode: 'match_over', matchOver: true, forceWs: true });
      const overFrames = sent.map((s) => s.msg);
      const overMaxWire = Math.max(...overFrames.map((f) => r.utf8ByteLength('999|' + JSON.stringify(f))));

      // Reset RoundReplay on client side and feed through NetClient._dispatchMessage:
      // - Start partial older reconnect syncId (drop its last chunk so it never completes!)
      // - Deliver match_over chunks in REVERSE order + duplicate chunk 0 + tampered bad-checksum frame
      r.beginMatch({ matchId: 'm_chunk_12', matchGen: 7, mapId: 'dust', modeId: 'comp' });
      const { g: cg, net: cliNet } = __makeClientGame('comp', { matchGen: 7 }, false);

      // Partial older reconnect (drop last chunk)
      for (let i = 0; i < reconnFrames.length - 1; i++) {
        cliNet._dispatchMessage(1, reconnFrames[i]);
      }
      const roundsWhileIncomplete = r.listRounds().length;

      // Corrupt chunk with wrong checksum on separate syncId must be ignored
      const badFrame = Object.assign({}, overFrames[0], { syncId: 'bad_corrupt_sync', total: 1, seq: 0, checksum: 'deadbeef' });
      cliNet._dispatchMessage(1, badFrame);

      // Deliver match_over out-of-order (reverse) + duplicate chunk 0
      const reversed = overFrames.slice().reverse();
      reversed.splice(1, 0, overFrames[0]);
      for (const f of reversed) {
        cliNet._dispatchMessage(1, f);
      }

      // Now deliver the previously dropped last chunk of the superseded reconnect sync -> MUST NOT overwrite matchOver!
      cliNet._dispatchMessage(1, reconnFrames[reconnFrames.length - 1]);

      const restoredRounds = r.listRounds();
      const r1 = r.exportRoundSyncForViewer({ matchGen: 7, half: 1, round: 1 }, { viewerId: 1, viewerTeam: 'CT', matchOver: true });
      const r2 = r.exportRoundSyncForViewer({ matchGen: 7, half: 1, round: 2 }, { viewerId: 1, viewerTeam: 'CT', matchOver: true });
      const trailsR1 = r.getFrameAt(9.5, { roundKey: r1.key, viewerId: 1, viewerTeam: 'CT', matchOver: true }).trails;
      const r1EventTypes = r1.events.map((e) => e.type);

      // Detach / matchGen reset clears chunk reassembler state cleanly
      cliNet.detach();

      hg.dispose();
      cg.dispose();

      return {
        rawReconnBytes,
        reconnCount: reconnFrames.length,
        reconnAllChunkType: reconnFrames.every((f) => f.t === 'replay_sync_chunk'),
        reconnMaxWire,
        rawOverBytes,
        overCount: overFrames.length,
        overAllChunkType: overFrames.every((f) => f.t === 'replay_sync_chunk'),
        overMaxWire,
        roundsWhileIncomplete,
        restoredRoundCount: restoredRounds.length,
        matchOverRestored: r.isMatchOver(),
        r1Samples: r1.samples.length,
        r2Samples: r2.samples.length,
        r1ActorCountAtEnd: r1.samples[95].actors.length,
        r1EventTypes,
        r1Winner: r1.outcome && r1.outcome.winner,
        r2Winner: r2.outcome && r2.outcome.winner,
        trailsActorCount: Object.keys(trailsR1 || {}).length,
      };
    })()`, ctx);

    expect(res.rawReconnBytes).toBeGreaterThan(65536);
    expect(res.reconnCount).toBeGreaterThan(1);
    expect(res.reconnAllChunkType).toBe(true);
    expect(res.reconnMaxWire).toBeLessThan(65536);

    expect(res.rawOverBytes).toBeGreaterThan(140000);
    expect(res.overCount).toBeGreaterThan(2);
    expect(res.overAllChunkType).toBe(true);
    expect(res.overMaxWire).toBeLessThan(65536);

    expect(res.roundsWhileIncomplete).toBe(0);
    expect(res.restoredRoundCount).toBe(2);
    expect(res.matchOverRestored).toBe(true);
    expect(res.r1Samples).toBe(96);
    expect(res.r2Samples).toBe(96);
    expect(res.r1ActorCountAtEnd).toBe(10);
    expect(res.r1EventTypes).toEqual(expect.arrayContaining(['shot', 'kill', 'c4_plant', 'c4_defuse', 'round_end']));
    expect(res.r1Winner).toBe('CT');
    expect(res.r2Winner).toBe('CT');
    expect(res.trailsActorCount).toBe(10);
  });

  it('#03: infiniteNades 12-cap rejection does NOT deduct stock, start fake cooldown, or schedule orphan refill timers; subsequent throw refills cleanly once even after transient cap', () => {
    const res = vm.runInContext(`(() => {
      const { g } = __makeHostGame('tdm', { infiniteNades: true, sameLoadout: true });
      const p = g.player;
      g.opts.infiniteNades = true;
      p.alive = true;
      p.inv.nades.he = 1;
      p.weapon = new WeaponInst('he');
      p.slot = 'nade';
      const waits = [];
      g.later = (t, f) => waits.push([t, f]);
      g.grenades = Array.from({ length: 12 }, () => ({ id: 'smoke' }));

      // 1. Exact Astra extra.mjs #03 repro at 12-nade cap
      const rejectedRet = p.throwNade();
      const afterAtCap = p.inv.nades.he;
      const timersAtCap = waits.map((x) => x[0]);
      for (const [t, f] of waits) if (t > 1) f();
      const afterRefillAtCap = p.inv.nades.he;

      // 2. Free up space -> throw succeeds immediately (no fake cooldown was recorded!)
      g.grenades.length = 0;
      waits.length = 0;
      const okRet = p.throwNade();
      const afterSuccessThrow = p.inv.nades.he;
      const timersAfterThrow = waits.map((x) => x[0]);

      // 3. Simulate transient cap when the 1.6s refill timer fires -> retries cleanly instead of sticking at 0!
      g.grenades = Array.from({ length: 12 }, () => ({ id: 'smoke' }));
      const refillEntry = waits.find((x) => x[0] >= 1.5);
      refillEntry[1]();
      const stockWhileStillCapped = p.inv.nades.he;
      const retryScheduled = waits.some((x) => x[0] === 0.5);

      // Now cap frees up -> retry fires and refills cleanly ONCE to 1
      g.grenades.length = 0;
      const retryEntry = waits.find((x) => x[0] === 0.5);
      retryEntry[1]();
      const stockAfterSpaceFreed = p.inv.nades.he;

      // Calling retry or firing extra timers never exceeds 1
      retryEntry[1]();
      const stockAfterDoubleCheck = p.inv.nades.he;

      g.dispose();
      return {
        rejectedRet,
        afterAtCap,
        afterRefillAtCap,
        timersAtCap,
        okRet,
        afterSuccessThrow,
        timersAfterThrow,
        stockWhileStillCapped,
        retryScheduled,
        stockAfterSpaceFreed,
        stockAfterDoubleCheck,
      };
    })()`, ctx);

    expect(res.rejectedRet).toBe(false);
    expect(res.afterAtCap).toBe(1);
    expect(res.afterRefillAtCap).toBe(1);
    expect(res.timersAtCap).toEqual([]);

    expect(res.okRet).toBe(true);
    expect(res.afterSuccessThrow).toBe(0);
    // Exactly ONE refill timer (1.6s) + ONE weapon switch timer (0.35s) — no duplicate 1.35s timer!
    expect(res.timersAfterThrow.filter((t: number) => t >= 1.0)).toHaveLength(1);
    expect(res.stockWhileStillCapped).toBe(0);
    expect(res.retryScheduled).toBe(true);
    expect(res.stockAfterSpaceFreed).toBe(1);
    expect(res.stockAfterDoubleCheck).toBe(1);
  });

  it('#07: out-of-order extinguish (eid=204) arriving before fire (eid=203) prevents re-ignition, while causally newer fires & next round work cleanly', () => {
    const res = vm.runInContext(`(() => {
      const { g, net } = __makeClientGame('comp');
      g.mode.round = 1;
      VolumetricUtil.clearAll();
      VolumetricUtil.beginRound(1);
      Effects.init(g.scene, g.world);

      // 1. Exact Astra extra.mjs #07 repro: ext (eid:204, ht:2) arrives BEFORE fire (eid:203, ht:1)
      const fireOld = { t: 'fire', p: [1, 0, 1], id: 'F', round: 1, eid: 203, ht: 1, cells: [[1, 0, 1]] };
      const extNew = { t: 'ext', p: [1, 0, 1], r: 4.4, round: 1, eid: 204, ht: 2, cells: [[1, 0, 1]] };
      net.event(extNew);
      net.event(fireOld);
      const afterOutOfOrder = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);

      // 2. Causally newer fire (eid:205, ht:3) in same round ignites normally
      const fireNewer = { t: 'fire', p: [1, 0, 1], id: 'F_NEW', round: 1, eid: 205, ht: 3, cells: [[1, 0, 1]] };
      net.event(fireNewer);
      const afterNewerFire = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);

      // 3. Round reset to round 2 clears extinguish history so round 2 fire at same pos ignites cleanly
      net.event({ t: 'clr', round: 2, ht: 50 });
      g.mode.round = 2;
      net.event({ t: 'fire', p: [1, 0, 1], id: 'F_R2', round: 2, eid: 1, ht: 51, cells: [[1, 0, 1]] });
      const afterRound2Fire = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);

      // 4. Legacy packet compatibility (no round, no eid) still works and dedups cleanly
      net.event({ t: 'clr' });
      net.event({ t: 'fire', p: [6, 0, 6], id: 'F_LEG', cells: [[6, 0, 6]] });
      const afterLegacyFire = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);
      net.event({ t: 'ext', p: [6, 0, 6], r: 4.4, cells: [[6, 0, 6]] });
      const afterLegacyExt = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);

      g.dispose();
      return { afterOutOfOrder, afterNewerFire, afterRound2Fire, afterLegacyFire, afterLegacyExt };
    })()`, ctx);

    expect(res.afterOutOfOrder).toEqual([]);
    expect(res.afterNewerFire).toEqual([['F_NEW', 1]]);
    expect(res.afterRound2Fire).toEqual([['F_R2', 1]]);
    expect(res.afterLegacyFire).toEqual([['F_LEG', 1]]);
    expect(res.afterLegacyExt).toEqual([]);
  });

  it('#08: preserves authoritative smoke uid end-to-end across nade spawn, detonation, multi-smoke late-join, T0/T2/T3 tiers, mismatched clocks, HE disruption & Bot LOS', () => {
    const res = vm.runInContext(`(() => {
      VolumetricUtil.clearAll();
      VolumetricUtil.beginRound(1);

      // 1. Exact Astra extra.mjs #08 repro
      const { g, net } = __makeClientGame('comp');
      g.mode.round = 1;
      g.time = 100.0; // deliberately mismatched clock vs host time 12.0!
      g.player.id = 2;
      net.byId.set(2, g.player);
      Effects.init(g.scene, g.world);

      net.event({ t: 'nade', id: 'smoke', p: [0, 1, 0], v: [0, 1, 1], a: 2, uid: 'smoke_1_10' });
      const createdUids = g.grenades.map((x) => x.utilId);

      // Detonate smoke_1_10 -> VolumetricUtil smoke volume must carry id === 'smoke_1_10'
      const gr = g.grenades[0];
      gr.pos.set(0, 0.2, 0);
      g.detonate(gr);
      const smokeIdsAfterDetonate = VolumetricUtil.getSmokes().map((s) => s.id);

      // Also apply multi-smoke late-join snapshot containing two distinct overlapping smokes near (12, 0, 0)
      g.applyWorldSnapshot({
        round: 1,
        smokes: [
          { id: 'smoke_1_1', p: [12, 0, 0], age: 2.0, life: 18, maxR: 3.6 },
          { id: 'smoke_1_2', p: [12.2, 0, 0], age: 5.0, life: 18, maxR: 3.6 },
        ],
      });
      const smokeIdsAfterSnap = VolumetricUtil.getSmokes().map((s) => s.id);

      // Advance client time so smoke_1_10 is fully expanded (age = 3.0s) and blocks Bot LOS across (0, 1.2, -6) -> (0, 1.2, 6)
      g.time = 103.0;
      const losBlockedBeforeHe = VolumetricUtil.isLineBlockedBySmoke({ x: 0, y: 1.2, z: -6 }, { x: 0, y: 1.2, z: 6 }, g.time);
      const otherSmokeBlockedBeforeHe = VolumetricUtil.isLineBlockedBySmoke({ x: 12, y: 1.2, z: -6 }, { x: 12, y: 1.2, z: 6 }, g.time);

      // Host (with mismatched clock hostTime=15.0) emits smoke_disrupt targeting smokeId: 'smoke_1_10'
      net.event({
        t: 'smoke_disrupt',
        smokeId: 'smoke_1_10',
        p: [0, 0.6, 0],
        r: 4.8,
        openAt: 15.0,
        openOffsetSec: 0,
        ht: 15.0,
        peakDur: 1.45,
        refillDur: 1.25,
        round: 1,
        eid: 501,
      });

      // Verify disruption applied to EXACT smoke_1_10 (and NOT smoke_1_1 / smoke_1_2) across T0/T2/T3 tiers
      const smTarget = VolumetricUtil.getSmokes().find((s) => s.id === 'smoke_1_10');
      const smOther = VolumetricUtil.getSmokes().find((s) => s.id === 'smoke_1_1');
      const losBlockedDuringPeak = VolumetricUtil.isLineBlockedBySmoke({ x: 0, y: 1.2, z: -6 }, { x: 0, y: 1.2, z: 6 }, g.time + 0.5);
      const otherSmokeBlockedDuringPeak = VolumetricUtil.isLineBlockedBySmoke({ x: 12, y: 1.2, z: -6 }, { x: 12, y: 1.2, z: 6 }, g.time + 0.5);

      const tierChecks = {};
      for (const tier of ['T0', 'T2', 'T3']) {
        if (typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.setTier === 'function') {
          AdaptiveGfx.setTier(tier);
        }
        tierChecks[tier] = VolumetricUtil.isLineBlockedBySmoke({ x: 0, y: 1.2, z: -6 }, { x: 0, y: 1.2, z: 6 }, g.time + 0.5);
      }
      // After peak + refill (3.5s later), smoke_1_10 refills and blocks LOS again!
      const losBlockedAfterRefill = VolumetricUtil.isLineBlockedBySmoke({ x: 0, y: 1.2, z: -6 }, { x: 0, y: 1.2, z: 6 }, g.time + 3.5);

      g.dispose();
      return {
        createdUids,
        smokeIdsAfterDetonate,
        smokeIdsAfterSnap,
        targetDisruptions: smTarget ? smTarget.disruptions.length : 0,
        otherDisruptions: smOther ? smOther.disruptions.length : 0,
        losBlockedBeforeHe,
        otherSmokeBlockedBeforeHe,
        losBlockedDuringPeak,
        otherSmokeBlockedDuringPeak,
        tierChecks,
        losBlockedAfterRefill,
      };
    })()`, ctx);

    expect(res.createdUids).toEqual(['smoke_1_10']);
    expect(res.smokeIdsAfterDetonate).toContain('smoke_1_10');
    expect(res.smokeIdsAfterSnap).toEqual(expect.arrayContaining(['smoke_1_10', 'smoke_1_1', 'smoke_1_2']));
    expect(res.targetDisruptions).toBe(1);
    expect(res.otherDisruptions).toBe(0);
    expect(res.losBlockedBeforeHe).toBe(true);
    expect(res.otherSmokeBlockedBeforeHe).toBe(true);
    expect(res.losBlockedDuringPeak).toBe(false);
    expect(res.otherSmokeBlockedDuringPeak).toBe(true);
    expect(res.tierChecks).toEqual({ T0: false, T2: false, T3: false });
    expect(res.losBlockedAfterRefill).toBe(true);
  });

  it('#13: gates reactive camo stage by current round & event dedup, blocks stale round-1 ach_v9/reactive_stage in round 2, and blocks spectator/replay mutations', () => {
    const res = vm.runInContext(`(() => {
      const { g, net } = __makeClientGame('comp', { matchGen: 1 });
      net.g = g;
      net.me = g.player;
      g.player.id = 2;
      net.matchGen = 1;
      g.mode.round = 1;
      g.isTestFire = false;
      g.spectatorOnly = false;
      net.isSpectator = false;
      Skins.setReactiveStage(0);

      // 1. Exact Astra extra.mjs #13 repro
      const awardR1 = { t: 'ach_v9', mg: 1, round: 1, actorId: 2, eid: 'a', reactiveStage: 3, awards: [] };
      net._dispatchMessage(1, awardR1);
      const first = Skins.getReactiveStage();

      g.mode.round = 2;
      net._dispatchMessage(1, { t: 'reactive_stage', reset: true, mg: 1 });
      const reset = Skins.getReactiveStage();

      // Re-delivered round 1 ach_v9 with SAME eid -> MUST stay 0!
      net._dispatchMessage(1, awardR1);
      const lateSameEid = Skins.getReactiveStage();

      // Stale round 1 ach_v9 with BRAND NEW eid -> MUST STILL stay 0!
      net._dispatchMessage(1, { t: 'ach_v9', mg: 1, round: 1, actorId: 2, eid: 'b_new', reactiveStage: 3, awards: [] });
      const lateNewEid = Skins.getReactiveStage();

      // Stale round 1 reactive_stage (both via _dispatchMessage and via event) -> MUST stay 0!
      net._dispatchMessage(1, { t: 'reactive_stage', mg: 1, rd: 1, a: 2, stage: 2 });
      net.event({ t: 'reactive_stage', mg: 1, rd: 1, a: 2, stage: 2 });
      const lateReactivePkt = Skins.getReactiveStage();

      // Valid round 2 kill progresses stage to 1!
      net._dispatchMessage(1, { t: 'ach_v9', mg: 1, round: 2, actorId: 2, eid: 'r2_k1', reactiveStage: 1, awards: ['art_of_death'] });
      const validR2Stage = Skins.getReactiveStage();

      // Replay playback view must NEVER mutate local player's reactive stage!
      g.isReplay = true;
      net._dispatchMessage(1, { t: 'ach_v9', mg: 1, round: 2, actorId: 2, eid: 'r2_replay', reactiveStage: 3, awards: [] });
      net._dispatchMessage(1, { t: 'reactive_stage', mg: 1, rd: 2, a: 2, stage: 3 });
      const afterReplayView = Skins.getReactiveStage();
      g.isReplay = false;

      // Spectator view must NEVER mutate local player's reactive stage!
      net.isSpectator = true;
      net._dispatchMessage(1, { t: 'ach_v9', mg: 1, round: 2, actorId: 2, eid: 'r2_spec', reactiveStage: 3, awards: [] });
      net._dispatchMessage(1, { t: 'reactive_stage', mg: 1, rd: 2, a: 2, stage: 3 });
      const afterSpecView = Skins.getReactiveStage();
      net.isSpectator = false;

      // MatchGen mismatch must be rejected
      net._dispatchMessage(1, { t: 'ach_v9', mg: 99, round: 2, actorId: 2, eid: 'wrong_mg', reactiveStage: 3, awards: [] });
      const afterWrongMg = Skins.getReactiveStage();

      g.dispose();
      return {
        first,
        reset,
        lateSameEid,
        lateNewEid,
        lateReactivePkt,
        validR2Stage,
        afterReplayView,
        afterSpecView,
        afterWrongMg,
      };
    })()`, ctx);

    expect(res.first).toBe(3);
    expect(res.reset).toBe(0);
    expect(res.lateSameEid).toBe(0);
    expect(res.lateNewEid).toBe(0);
    expect(res.lateReactivePkt).toBe(0);
    expect(res.validR2Stage).toBe(1);
    expect(res.afterReplayView).toBe(1);
    expect(res.afterSpecView).toBe(1);
    expect(res.afterWrongMg).toBe(1);
  });
});
