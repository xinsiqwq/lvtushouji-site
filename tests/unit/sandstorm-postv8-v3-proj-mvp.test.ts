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

function createV3RuntimeVm(): { ctx: vm.Context; playedSounds: string[] } {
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
    navigator: { userAgent: 'VitestV3ProjMvp' },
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
    }
    if (typeof Sound !== 'undefined' && typeof Sound.play === 'function') {
      const orig = Sound.play.bind(Sound);
      Sound.play = (name, opts) => { __playedSounds.push(String(name)); return orig(name, opts); };
    }
    if (typeof HUD !== 'undefined' && typeof HUD.init === 'function') HUD.init();
    if (typeof KillcamMVP !== 'undefined') KillcamMVP.startMvpPodium = () => null;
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

    globalThis.__makeTestEng = (wallOpts) => {
      const scene = new THREE.Scene();
      const world = new World();
      world.add(-50, -1, -50, 50, 0, 50, 'stone');
      if (wallOpts && wallOpts.backWallZ != null) {
        const z = wallOpts.backWallZ;
        world.add(-12, 0, z - 0.5, 12, 6, z, 'stone');
      }
      if (wallOpts && wallOpts.ceilingY != null) {
        const y = wallOpts.ceilingY;
        world.add(-20, y, -20, 20, y + 0.5, 20, 'stone');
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
    globalThis.__makeClientGame = (modeId, extraOpts, isSpec, wallOpts) => {
      const eng = __makeTestEng(wallOpts);
      const cliNet = new NetClient({ id: isSpec ? 3 : 2, send() {}, sendFast() {} }, !!isSpec);
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: cliNet, spec: !!isSpec }, extraOpts || {}));
      if (!g.player) {
        const p = new Actor(g, 1, 'CT', 'Player', true, false);
        g.actors.push(p);
        g.player = p;
      }
      g.player.alive = true;
      return { g, net: cliNet };
    };
    globalThis.__makeHostGame = (modeId, extraOpts, wallOpts) => {
      const eng = __makeTestEng(wallOpts);
      const hostNet = new NetHost({ id: 1, sendTo() {}, sendFastTo() {}, peerTransport: () => 'ws' });
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
      return { g, net: hostNet };
    };
  })();`, ctx);
  return { ctx, playedSounds };
}

describe('Sandstorm V3 Wave 2b Regression (#14, #19 net, #22, #23, #24)', () => {
  let ctx: vm.Context;
  let playedSounds: string[];

  beforeAll(() => {
    const res = createV3RuntimeVm();
    ctx = res.ctx;
    playedSounds = res.playedSounds;
  }, 30_000);

  it('#14 (R06): UI summary, personal XP, and archive payload share canonical MVP (0-kill draw = null, mvps->kills->damage->-deaths, duplicate names, both packet orders, reconnect, spectator)', () => {
    const res = vm.runInContext(`(() => {
      const makeActorStub = (opts) => ({
        id: opts.id,
        pid: opts.pid || 0,
        userId: opts.userId || null,
        name: opts.name,
        team: opts.team,
        isPlayer: !!opts.isPlayer,
        isBot: !!opts.isBot,
        disconnected: false,
        kills: opts.kills || 0,
        deaths: opts.deaths || 0,
        assists: opts.assists || 0,
        headshots: opts.headshots || 0,
        damageDealt: opts.damage || 0,
        mvp: opts.mvps || 0,
        hp: 100,
        maxHp: 100,
        armor: 0,
        money: 800,
        slot: 'knife',
        weapon: null,
        inv: { primary: null, secondary: null, knife: { id: 'knife' }, nades: { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }, c4: false, defuser: false, zeus: null, throwingKnife: null },
        skinOf: () => 'default',
      });
      const makeLiteHost = (actors, score) => {
        const sent = [];
        const conn = { id: 10, peers: new Map([[20, {}], [99, {}]]), sendTo: (to, msg) => sent.push({ to, msg }), sendFastTo() {}, peerTransport: () => 'ws' };
        const g = Object.create(Game.prototype);
        g.client = false; g.matchId = 'm_v3_14'; g.matchGen = 2; g.over = true;
        g.spectatorOnly = false; g.isTestFire = false; g.time = 120;
        g.map = { id: 'dust' }; g.opts = { mode: 'comp', map: 'dust' };
        g.mode = { id: 'comp', score };
        g.actors = actors; g.player = actors[0];
        g.drops = []; g.fires = []; g.smokes = []; g.pings = [];
        g._personalXpBase = null; g._publicMatchSummary = null;
        g._triggerHostMapVote = () => {}; g._syncUtilityStats = () => {};
        const net = new NetHost(conn, 2);
        net.g = g; g.net = net;
        return { g, net, sent };
      };
      const makeLiteClient = (actor, isSpec) => {
        const g = Object.create(Game.prototype);
        g.client = true; g.matchId = 'm_v3_14'; g.matchGen = 2; g.over = false;
        g.spectatorOnly = !!isSpec; g.isTestFire = false;
        g.map = { id: 'dust' }; g.opts = { mode: 'comp', map: 'dust' };
        g.mode = { id: 'comp', round: 10, score: { CT: 5, T: 5 } };
        g.actors = [actor]; g.player = actor;
        g.scene = new THREE.Group(); g.vm = { setTeam() {} };
        g.resetModel = () => {}; g.recordCareerLocal = () => {};
        g._personalXpBase = null; g._publicMatchSummary = null;
        const nc = new NetClient({ id: actor.pid || (isSpec ? 99 : 20), sendTo() {}, send() {}, sendFast() {} }, { matchGen: 2, spectator: !!isSpec });
        nc.g = g; nc.me = isSpec ? null : actor; nc.myId = actor.id; nc.isSpectator = !!isSpec;
        nc.byId.set(actor.id, actor);
        g.net = nc;
        return { g, net: nc };
      };

      // 1) Multi-player all-0-kill draw -> UI summary mvp === null, archive mvpName === '', 0 MVP XP for everyone
      const d1 = makeActorStub({ id: 1, pid: 10, userId: 'u_draw_1', name: 'Alpha', team: 'CT', isPlayer: true });
      const d2 = makeActorStub({ id: 2, pid: 20, userId: 'u_draw_2', name: 'Beta', team: 'T', isPlayer: false });
      const hostDraw = makeLiteHost([d1, d2], { CT: 0, T: 0 });
      const drawSummary = hostDraw.g.buildMatchSummary();
      const drawArchive = hostDraw.g.buildArchivePayload();
      const drawPub = hostDraw.g.getPublicMatchSummary(drawSummary);
      const drawPersonal1 = hostDraw.g.computePersonalSummary(drawPub);
      const expectedNoMvpOnlineDrawXp = hostDraw.g.computePersonalMatchXp('online', false, { kills: 0, assists: 0, headshots: 0 }, false);

      // 2) Tie-break parity: same kills(10) & same damage(1000), different mvps (mvps=3 beats mvps=1 even with more deaths)
      //    AND duplicate display names ("Twin") disambiguated by userId / actorId!
      const t1 = makeActorStub({ id: 1, pid: 10, userId: 'u_twin_a', name: 'Twin', team: 'CT', isPlayer: true, kills: 10, damage: 1000, deaths: 2, mvps: 1 });
      const t2 = makeActorStub({ id: 2, pid: 20, userId: 'u_twin_b', name: 'Twin', team: 'T', isPlayer: false, kills: 10, damage: 1000, deaths: 6, mvps: 3 });
      const hostTie = makeLiteHost([t1, t2], { CT: 5, T: 5 });
      const tieSummary = hostTie.g.buildMatchSummary();
      const tieArchive = hostTie.g.buildArchivePayload();
      const tiePub = hostTie.g.getPublicMatchSummary(tieSummary);
      const twinAPersonal = hostTie.g.computePersonalSummary(tiePub);
      const expectedTwinAXp = hostTie.g.computePersonalMatchXp('online', false, { kills: 10, assists: 0, headshots: 0 }, false);

      // Reconnect (sendSyncTo) carries canonical mvpUserId/mvpActorId and strips personal XP/unlocks
      hostTie.net.broadcastMatchSummary(tiePub);
      hostTie.sent.length = 0;
      hostTie.net.sendSyncTo(20, true);
      const reconnSummaryMsg = hostTie.sent.find((x) => x.to === 20 && x.msg && x.msg.t === 'match_summary');

      // 3) Same mvps(2), same kills(8), same damage(800) -> fewer deaths wins!
      const x1 = makeActorStub({ id: 1, pid: 10, userId: 'u_d1', name: 'HighDeath', team: 'CT', isPlayer: true, kills: 8, damage: 800, deaths: 7, mvps: 2 });
      const x2 = makeActorStub({ id: 2, pid: 20, userId: 'u_d2', name: 'LowDeath', team: 'T', isPlayer: false, kills: 8, damage: 800, deaths: 2, mvps: 2 });
      const hostDeaths = makeLiteHost([x1, x2], { CT: 6, T: 6 });
      const deathSummary = hostDeaths.g.buildMatchSummary();
      const deathArchive = hostDeaths.g.buildArchivePayload();

      // 4) Client Twin B (true MVP!) receives match_summary in BOTH orders (before & after over snapshot)
      const expectedTwinBXp = hostTie.g.computePersonalMatchXp('online', false, { kills: 10, assists: 0, headshots: 0 }, true);

      const gOrderA = makeLiteClient(makeActorStub({ id: 2, pid: 20, userId: 'u_twin_b', name: 'Twin', team: 'T', isPlayer: true, kills: 10, damage: 1000, deaths: 6, mvps: 3 }), false);
      gOrderA.net.onMessage(10, { t: 'match_summary', summary: tiePub });
      const xpOrderABeforeOver = gOrderA.g.matchSummary.xpGain;
      gOrderA.net.applySelf({ m: { ov: 1, ph: 'over', sc: [5, 5], rd: 10 }, A: [] });
      const xpOrderAAfterOver = gOrderA.g.matchSummary.xpGain;

      const gOrderB = makeLiteClient(makeActorStub({ id: 2, pid: 20, userId: 'u_twin_b', name: 'Twin', team: 'T', isPlayer: true, kills: 10, damage: 1000, deaths: 6, mvps: 3 }), false);
      gOrderB.net.applySelf({ m: { ov: 1, ph: 'over', sc: [5, 5], rd: 10 }, A: [] });
      gOrderB.net.onMessage(10, { t: 'match_summary', summary: tiePub });
      const xpOrderBAfterSummary = gOrderB.g.matchSummary.xpGain;

      // 5) Spectator ALWAYS gets 0 XP
      const spec = makeLiteClient(makeActorStub({ id: 99, pid: 99, name: 'Spec', team: 'CT', isPlayer: false }), true);
      spec.net.onMessage(10, { t: 'match_summary', summary: tiePub });
      spec.net.applySelf({ m: { ov: 1, ph: 'over', sc: [5, 5], rd: 10 }, A: [] });

      return {
        drawSummaryMvp: drawSummary.mvp,
        drawSummaryMvpActorId: drawSummary.mvpActorId,
        drawSummaryMvpUserId: drawSummary.mvpUserId,
        drawArchiveMvpName: drawArchive.mvpName,
        drawArchiveMvpActorId: drawArchive.mvpActorId,
        drawArchiveMvpUserId: drawArchive.mvpUserId,
        drawPersonalXp: drawPersonal1.xpGain,
        expectedNoMvpOnlineDrawXp,
        tieSummaryMvpUserId: tieSummary.mvpUserId,
        tieArchiveMvpUserId: tieArchive.mvpUserId,
        tieArchiveMvpActorId: tieArchive.mvpActorId,
        reconnHasMvpUid: !!(reconnSummaryMsg && reconnSummaryMsg.msg.summary && reconnSummaryMsg.msg.summary.mvpUserId === 'u_twin_b'),
        reconnStrippedXp: !!(reconnSummaryMsg && reconnSummaryMsg.msg.summary && reconnSummaryMsg.msg.summary.xpGain === undefined),
        twinAXp: twinAPersonal.xpGain,
        expectedTwinAXp,
        deathSummaryMvpUserId: deathSummary.mvpUserId,
        deathArchiveMvpUserId: deathArchive.mvpUserId,
        xpOrderABeforeOver,
        xpOrderAAfterOver,
        xpOrderBAfterSummary,
        expectedTwinBXp,
        specXp: spec.g.matchSummary.xpGain,
        specLevelBefore: spec.g.matchSummary.levelBefore,
      };
    })();`, ctx);

    // 0-kill draw
    expect(res.drawSummaryMvp).toBeNull();
    expect(res.drawSummaryMvpActorId).toBeNull();
    expect(res.drawSummaryMvpUserId).toBeNull();
    expect(res.drawArchiveMvpName).toBe('');
    expect(res.drawArchiveMvpActorId).toBeNull();
    expect(res.drawArchiveMvpUserId).toBeNull();
    expect(res.drawPersonalXp).toBe(res.expectedNoMvpOnlineDrawXp);

    // mvps tie-break & duplicate display name disambiguation + reconnect summary parity
    expect(res.tieSummaryMvpUserId).toBe('u_twin_b');
    expect(res.tieArchiveMvpUserId).toBe('u_twin_b');
    expect(res.tieArchiveMvpActorId).toBe('pid_20');
    expect(res.reconnHasMvpUid).toBe(true);
    expect(res.reconnStrippedXp).toBe(true);
    expect(res.twinAXp).toBe(res.expectedTwinAXp);
    expect(res.expectedTwinBXp - res.expectedTwinAXp).toBe(50);

    // fewer deaths tie-break
    expect(res.deathSummaryMvpUserId).toBe('u_d2');
    expect(res.deathArchiveMvpUserId).toBe('u_d2');

    // both packet arrival orders
    expect(res.xpOrderABeforeOver).toBe(res.expectedTwinBXp);
    expect(res.xpOrderAAfterOver).toBe(res.expectedTwinBXp);
    expect(res.xpOrderBAfterSummary).toBe(res.expectedTwinBXp);

    // spectator gets 0 XP
    expect(res.specXp).toBe(0);
    expect(res.specLevelBefore).toBeNull();
  }, 20_000);

  it('#19 (M04): escape_infect unconditionally clears killedSq and updates spawnSeq so same-seq mirror row never re-kills infected actor (exact Astra runtime.mjs #19 case)', () => {
    const res = vm.runInContext(`(() => {
      // Exact Astra runtime.mjs #19 reproduction
      const { g, net } = __makeClientGame('escape');
      const p = g.player;
      p.id = 1; p.team = 'CT'; p.alive = true; net.byId.set(1, p);
      p.spawnSeq = 3; p.killedSq = p.spawnSeq; p.alive = false;
      net.event({ t: 'escape_infect', id: 1, clearRagdoll: true });
      const aliveAfterEvent = p.alive;
      const row = [1, 3, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 3];
      net.applyMirror(p, row, row, 1, 0, 1 / 128);
      const exactCase = {
        aliveAfterEvent,
        aliveAfterMirror: p.alive,
        spawnSeq: p.spawnSeq,
        killedSq: p.killedSq,
        team: p.team,
      };

      // Also verify when escape_infect carries a bumped spawnSeq=4 -> updates spawnSeq, clears killedSq, and rejects stale kill(victimSeq=3)
      const { g: g2, net: net2 } = __makeClientGame('escape');
      const p2 = g2.player;
      p2.id = 5; p2.team = 'CT'; p2.alive = false; p2.spawnSeq = 3; p2.killedSq = 3;
      net2.byId.set(5, p2);
      net2.event({ t: 'escape_infect', id: 5, spawnSeq: 4, clearRagdoll: true });
      const row4 = [5, 3, 4, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 4];
      net2.applyMirror(p2, row4, row4, 1, 0, 1 / 128);
      return {
        exactCase,
        bumped: { alive: p2.alive, spawnSeq: p2.spawnSeq, killedSq: p2.killedSq, team: p2.team },
      };
    })();`, ctx);

    expect(res.exactCase.aliveAfterEvent).toBe(true);
    expect(res.exactCase.aliveAfterMirror).toBe(true);
    expect(res.exactCase.killedSq).toBe(-1);
    expect(res.exactCase.team).toBe('T');

    expect(res.bumped.alive).toBe(true);
    expect(res.bumped.spawnSeq).toBe(4);
    expect(res.bumped.killedSq).toBe(-1);
    expect(res.bumped.team).toBe('T');
  }, 20_000);

  it('#22 (W06–W08): Host emits authoritative v9_bolt_hit, v9_knife_hit, v9_flare_land so enemy in front of wall (z=-6 vs wall z=-14) stops Client/Spectator/Replay at exact z≈-6 with single settlement', () => {
    const res = vm.runInContext(`(() => {
      const wallCfg = { backWallZ: -14 };
      const host = __makeHostGame('tdm', {}, wallCfg);
      const client = __makeClientGame('tdm', {}, false, wallCfg);
      const spec = __makeClientGame('tdm', {}, true, wallCfg);

      const emitted = [];
      host.g.emit = (ev) => { emitted.push(ev); };
      host.g.frozen = false;

      // Setup shooter at (0, 0, 0) and enemy at (0, 0, -6) strictly in front of wall at z = -14
      const shooter = host.g.player;
      shooter.id = 1; shooter.team = 'CT'; shooter.alive = true;
      shooter.pos.set(0, 0, 0);
      let enemy = host.g.actors.find((a) => a && a.team === 'T');
      if (!enemy) {
        enemy = new Actor(host.g, { name: 'TargetFrontOfWall', team: 'T', isPlayer: false, isBot: true });
        enemy.id = 2;
        enemy.model = new Models.Humanoid('T');
        host.g.scene.add(enemy.model.root);
        host.g.actors.push(enemy);
      } else {
        enemy.id = 2;
      }
      enemy.pos.set(0, 0, -6);
      enemy.alive = true; enemy.hp = 100; enemy.maxHp = 100; enemy.spawnProtect = 0;
      host.g.mode.phase = 'live';
      host.g.syncHitbox(enemy, true);

      // Register actors on client & spec
      client.g.player.id = 1; client.net.byId.set(1, client.g.player);
      spec.net.byId.set(1, shooter);

      const replayEvents = [];
      const origRecord = window.RoundReplay && window.RoundReplay.recordEvent;
      window.RoundReplay = Object.assign(window.RoundReplay || {}, {
        recordEvent(ev) {
          replayEvents.push(ev);
          if (typeof origRecord === 'function') origRecord.call(window.RoundReplay, ev);
        },
      });

      // --- 1. W06 Crossbow Bolt ---
      emitted.length = 0;
      const bolt = host.g.fireCrossbowBolt(shooter, new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(0, 0, -1), WEAPONS.crossbow);
      const boltId = bolt.boltId || bolt.id;
      const boltFireEv = emitted.find((e) => e.t === 'v9_bolt');
      client.net.event(boltFireEv);
      spec.net.event(boltFireEv);

      // Simulate client & spec stepping visually PAST z=-6 (all the way toward wall z=-14) BEFORE host hit arrives!
      for (let i = 0; i < 30; i++) {
        client.g._stepV9ClientVisuals(0.02);
        spec.g._stepV9ClientVisuals(0.02);
      }
      const clientBoltBeforeAuth = client.g._v9Bolts.getActive().find((b) => b.id === boltId);

      // Host steps and resolves authoritative hit on enemy at z ≈ -6
      const hpBeforeBolt = enemy.hp;
      for (let i = 0; i < 15; i++) host.g._stepV9WeaponsAndModes(0.02);
      const hpAfterBolt = enemy.hp;
      const boltHitEvs = emitted.filter((e) => e.t === 'v9_bolt_hit' && (e.boltId === boltId || e.id === boltId));
      // Deliver authoritative hit to client & spectator
      for (const ev of boltHitEvs) {
        client.net.event(ev);
        spec.net.event(ev);
      }
      const clientBoltEp = client.g._v9Bolts.getEndpoint(boltId);
      const specBoltEp = spec.g._v9Bolts.getEndpoint(boltId);
      const clientBoltMeshRemaining = client.g._v9BoltMeshes ? client.g._v9BoltMeshes.has(boltId) : false;

      // --- 2. W08 Throwing Knife ---
      enemy.alive = true; enemy.hp = 100;
      host.g.syncHitbox(enemy, true);
      emitted.length = 0;
      const kn = host.g.throwKnifeProjectile(shooter, new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(0, 0.04, -1), WEAPONS.throwing_knife);
      const knifeId = kn.knifeId || kn.id;
      const knFireEv = emitted.find((e) => e.t === 'v9_knife');
      client.net.event(knFireEv);
      spec.net.event(knFireEv);

      // Client & spec visually step knife all the way to wall at z=-14!
      for (let i = 0; i < 60; i++) {
        client.g._stepV9ClientVisuals(0.02);
        spec.g._stepV9ClientVisuals(0.02);
      }
      const clientKnifeStuckBeforeAuth = (client.g._v9Knives.getStuck().find((k) => k.id === knifeId) || {}).pos;

      // Host steps and hits enemy at z ≈ -6
      for (let i = 0; i < 30; i++) host.g._stepV9WeaponsAndModes(0.02);
      const knifeHitEvs = emitted.filter((e) => e.t === 'v9_knife_hit' && (e.knifeId === knifeId || e.id === knifeId));
      for (const ev of knifeHitEvs) {
        client.net.event(ev);
        spec.net.event(ev);
      }
      const hostKnifeStuck = host.g._v9Knives.getStuck().find((k) => k.id === knifeId);
      const clientKnifeStuck = client.g._v9Knives.getStuck().find((k) => k.id === knifeId);
      const specKnifeStuck = spec.g._v9Knives.getStuck().find((k) => k.id === knifeId);

      // --- 3. W07 Flare Gun Supply Landing ---
      emitted.length = 0;
      host.g.time = 100; client.g.time = 100; spec.g.time = 100;
      const fRes = host.g.fireFlare(shooter, new THREE.Vector3(2, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.flare_gun, 'supply');
      const flareId = fRes.flareId;
      const flareFireEv = emitted.find((e) => e.t === 'v9_flare');
      client.net.event(flareFireEv);
      spec.net.event(flareFireEv);

      // Client steps visually -> MUST NOT spawn supply crate prematurely before Host v9_flare_land!
      for (let i = 0; i < 40; i++) {
        client.g.time += 0.05;
        client.g._stepV9ClientVisuals(0.05);
      }
      const clientCratesBeforeAuth = client.g._v9SupplyCrates.length;

      // Host steps until real landing -> emits v9_flare_land + v9_supply
      for (let i = 0; i < 40; i++) {
        host.g.time += 0.05;
        host.g._stepV9WeaponsAndModes(0.05);
      }
      const flareLandEvs = emitted.filter((e) => e.t === 'v9_flare_land' && (e.flareId === flareId || e.id === flareId));
      const supplyEvs = emitted.filter((e) => e.t === 'v9_supply');
      for (const ev of [...flareLandEvs, ...supplyEvs]) {
        client.net.event(ev);
        spec.net.event(ev);
      }

      // --- 4. W07 Invalid Landing (blocked ceiling) -> 0 supply crates + cooldown refunded on Host & Client ---
      const ceilHost = __makeHostGame('tdm', {}, { ceilingY: 3.5 });
      const ceilClient = __makeClientGame('tdm', {}, false, { ceilingY: 3.5 });
      const ceilEvs = [];
      ceilHost.g.emit = (ev) => ceilEvs.push(ev);
      ceilHost.g.time = 200; ceilClient.g.time = 200;
      const invRes = ceilHost.g.fireFlare(ceilHost.g.player, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.5, -1), WEAPONS.flare_gun, 'supply');
      ceilClient.net.event(ceilEvs.find((e) => e.t === 'v9_flare'));
      for (let i = 0; i < 40; i++) {
        ceilHost.g.time += 0.05;
        ceilHost.g._stepV9WeaponsAndModes(0.05);
      }
      const invLandEv = ceilEvs.find((e) => e.t === 'v9_flare_land' && e.invalid);
      if (invLandEv) ceilClient.net.event(invLandEv);

      return {
        boltHitCount: boltHitEvs.length,
        boltHitEv: boltHitEvs[0] || null,
        hpBeforeBolt,
        hpAfterBolt,
        clientBoltZBeforeAuth: clientBoltBeforeAuth ? clientBoltBeforeAuth.pos.z : null,
        clientBoltEpZ: clientBoltEp ? clientBoltEp.point.z : null,
        specBoltEpZ: specBoltEp ? specBoltEp.point.z : null,
        clientBoltMeshRemaining,
        knifeHitCount: knifeHitEvs.length,
        knifeHitEv: knifeHitEvs[0] || null,
        clientKnifeZBeforeAuth: clientKnifeStuckBeforeAuth ? clientKnifeStuckBeforeAuth.z : null,
        hostKnifeZ: hostKnifeStuck ? hostKnifeStuck.pos.z : null,
        clientKnifeZ: clientKnifeStuck ? clientKnifeStuck.pos.z : null,
        specKnifeZ: specKnifeStuck ? specKnifeStuck.pos.z : null,
        clientCratesBeforeAuth,
        flareLandCount: flareLandEvs.length,
        clientCratesAfterAuth: client.g._v9SupplyCrates.length,
        specCratesAfterAuth: spec.g._v9SupplyCrates.length,
        hostCratePos: host.g._v9SupplyCrates[0] ? host.g._v9SupplyCrates[0].pos : null,
        clientCratePos: client.g._v9SupplyCrates[0] ? client.g._v9SupplyCrates[0].pos : null,
        replayBoltHits: replayEvents.filter((e) => e.type === 'v9_bolt_hit' && e.boltId === boltId).map((e) => e.pos.z),
        replayKnifeHits: replayEvents.filter((e) => e.type === 'v9_knife_hit' && e.knifeId === knifeId).map((e) => e.recoverPos.z),
        replayFlareLands: replayEvents.filter((e) => e.type === 'v9_flare_land' && e.flareId === flareId).length,
        invOk: !!invRes.ok,
        invLandInvalid: !!(invLandEv && invLandEv.invalid),
        ceilHostCrates: ceilHost.g._v9SupplyCrates.length,
        ceilClientCrates: ceilClient.g._v9SupplyCrates.length,
        ceilHostCdAfterRefund: ceilHost.g.canFireFlare(ceilHost.g.player, ceilHost.g.time).ok,
        ceilClientCdAfterRefund: ceilClient.g.canFireFlare(ceilClient.g.player, ceilClient.g.time).ok,
      };
    })();`, ctx);

    // W06 Bolt stopped at enemy z ≈ -6, NOT wall z = -14!
    expect(res.boltHitCount).toBe(1);
    expect(res.hpAfterBolt).toBeLessThan(res.hpBeforeBolt);
    expect(res.boltHitEv.hitActorId).toBe(2);
    expect(res.boltHitEv.p[2]).toBeGreaterThan(-7.5);
    expect(res.boltHitEv.p[2]).toBeLessThan(-4.5);
    expect(res.clientBoltEpZ).toBeCloseTo(res.boltHitEv.p[2], 1);
    expect(res.specBoltEpZ).toBeCloseTo(res.boltHitEv.p[2], 1);
    expect(res.clientBoltMeshRemaining).toBe(false);
    expect(res.replayBoltHits.length).toBeGreaterThanOrEqual(2);
    for (const z of res.replayBoltHits) expect(z).toBeGreaterThan(-7.5);

    // W08 Throwing Knife stopped & recoverable at enemy z ≈ -6, NOT wall z = -14!
    expect(res.knifeHitCount).toBe(1);
    expect(res.knifeHitEv.hitActorId).toBe(2);
    expect(res.hostKnifeZ).toBeGreaterThan(-7.5);
    expect(res.hostKnifeZ).toBeLessThan(-4.5);
    expect(res.clientKnifeZ).toBeCloseTo(res.hostKnifeZ, 1);
    expect(res.specKnifeZ).toBeCloseTo(res.hostKnifeZ, 1);
    expect(res.replayKnifeHits.length).toBeGreaterThanOrEqual(2);
    for (const z of res.replayKnifeHits) expect(z).toBeCloseTo(res.hostKnifeZ, 1);

    // W07 Flare supply crate spawns STRICTLY once from real landing, never prematurely on client
    expect(res.clientCratesBeforeAuth).toBe(0);
    expect(res.flareLandCount).toBe(1);
    expect(res.clientCratesAfterAuth).toBe(1);
    expect(res.specCratesAfterAuth).toBe(1);
    expect(res.clientCratePos.x).toBeCloseTo(res.hostCratePos.x, 1);
    expect(res.clientCratePos.z).toBeCloseTo(res.hostCratePos.z, 1);
    expect(res.replayFlareLands).toBeGreaterThanOrEqual(2);

    // W07 Invalid landing refunds cooldown and spawns 0 crates on both Host & Client
    expect(res.invOk).toBe(true);
    expect(res.invLandInvalid).toBe(true);
    expect(res.ceilHostCrates).toBe(0);
    expect(res.ceilClientCrates).toBe(0);
    expect(res.ceilHostCdAfterRefund).toBe(true);
    expect(res.ceilClientCdAfterRefund).toBe(true);
  }, 20_000);

  it('#23 (W07): Flare gun client predictWeapon shares authoritative canFireFlare guard (exact Astra runtime.mjs #23 case + Host cooldown sync across clock skew & expiry)', () => {
    playedSounds.length = 0;
    const res = vm.runInContext(`(() => {
      // Exact Astra runtime.mjs #23 reproduction
      const { g, net } = __makeClientGame('tdm');
      const p = g.player;
      g.frozen = false; p.alive = true;
      p.giveWeapon('flare_gun'); p.slot = 'secondary'; p.weapon = p.inv.secondary;
      g.time = 10; net._pDrawEnd = 0; net._pNextFire = 0;
      g.fireFlare(p, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.flare_gun, 'supply');
      g.time = 12; p.weapon.mag = 1; p.punchP = 0; p.recoilIdx = 0;
      p.cmd.attack = p.cmd.attackPressed = true;
      __playedSounds.length = 0;
      let calls = 0;
      g.fireBullet = () => { calls++; };
      const before = g.canFireFlare(p, g.time);
      net.predictWeapon(1 / 128);
      const exactCase = {
        id: p.weapon.id,
        before,
        initial: 1,
        mag: p.weapon.mag,
        sounds: __playedSounds.slice(),
        calls,
        punchP: p.punchP,
        recoilIdx: p.recoilIdx,
      };

      // After cooldown expires (g.time = 31 >= 30), prediction succeeds cleanly!
      g.time = 31; p.cmd.attack = p.cmd.attackPressed = true;
      __playedSounds.length = 0; calls = 0;
      net.predictWeapon(1 / 128);
      const afterExpiry = { mag: p.weapon.mag, calls, soundsCount: __playedSounds.length };

      // Host -> Client cooldown sync via worldSnapshot & statePacket across clock skew (Host t=100, Client t=5)
      const h = __makeHostGame('tdm');
      h.g.time = 100;
      h.g.player.id = 7;
      h.g.fireFlare(h.g.player, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.flare_gun, 'mark');
      h.g.time = 104; // 16s remaining
      const c2 = __makeClientGame('tdm');
      c2.g.time = 5; // completely different local clock!
      c2.g.player.id = 7; c2.net.byId.set(7, c2.g.player);
      c2.g.applyWorldSnapshot(h.g.worldSnapshot('CT'));
      c2.g.player.giveWeapon('flare_gun'); c2.g.player.slot = 'secondary'; c2.g.player.weapon = c2.g.player.inv.secondary;
      c2.g.player.weapon.mag = 1; c2.g.frozen = false; c2.net._pDrawEnd = 0; c2.net._pNextFire = 0;
      c2.g.player.cmd.attack = c2.g.player.cmd.attackPressed = true;
      __playedSounds.length = 0;
      let calls2 = 0; c2.g.fireBullet = () => { calls2++; };
      const syncedChk = c2.g.canFireFlare(c2.g.player, c2.g.time);
      c2.net.predictWeapon(1 / 128);

      return {
        exactCase,
        afterExpiry,
        synced: { ok: syncedChk.ok, cooldownLeft: syncedChk.cooldownLeft, mag: c2.g.player.weapon.mag, calls: calls2, sounds: __playedSounds.slice() },
      };
    })();`, ctx);

    expect(res.exactCase.id).toBe('flare_gun');
    expect(res.exactCase.before.ok).toBe(false);
    expect(res.exactCase.before.reason).toBe('cooldown');
    expect(res.exactCase.before.cooldownLeft).toBe(18);
    expect(res.exactCase.mag).toBe(1);
    expect(res.exactCase.sounds).toEqual([]);
    expect(res.exactCase.calls).toBe(0);
    expect(res.exactCase.punchP).toBe(0);
    expect(res.exactCase.recoilIdx).toBe(0);

    expect(res.afterExpiry.mag).toBe(0);
    expect(res.afterExpiry.calls).toBe(1);
    expect(res.afterExpiry.soundsCount).toBeGreaterThan(0);

    expect(res.synced.ok).toBe(false);
    expect(res.synced.cooldownLeft).toBeCloseTo(16, 1);
    expect(res.synced.mag).toBe(1);
    expect(res.synced.calls).toBe(0);
    expect(res.synced.sounds).toEqual([]);
  }, 20_000);

  it('#24 (W08): Throwing knife reconnect restores all 4 states (held, mid-flight, stuck, recovered) via ONLY encodeState/worldSnapshot without fabricating v9_knife (exact Astra runtime.mjs #24 case)', () => {
    const res = vm.runInContext(`(() => {
      // Exact Astra runtime.mjs #24 reproduction
      const { g, net } = __makeHostGame('tdm');
      const p = g.player;
      p.id = 1;
      p.inv.throwingKnife = new WeaponInst('throwing_knife');
      p.slot = 'throwingKnife';
      p.weapon = p.inv.throwingKnife;
      p.weapon.mag = 0;
      g.throwKnifeProjectile(p, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.throwing_knife);
      const cExact = __makeClientGame('tdm');
      cExact.g.player.id = 1; cExact.net.byId.set(1, cExact.g.player);
      cExact.net.applyStatePacket([net.encodeState(p)], 1.1);
      cExact.g.applyWorldSnapshot(g.worldSnapshot('CT'));
      const exactCase = {
        hostFlying: g._v9Knives.getInFlight().length,
        guestFlying: cExact.g._v9Knives.getInFlight().length,
        guestMag: cExact.g.player.inv.throwingKnife.mag,
        guestKnifeMeshes: cExact.g._v9KnifeMeshes ? cExact.g._v9KnifeMeshes.size : 0,
      };

      // Full 4-state reconnect matrix using ONLY encodeState/applyStatePacket + worldSnapshot/applyWorldSnapshot!
      const h = __makeHostGame('tdm');
      const A = h.g.player;
      A.id = 10; A.team = 'CT'; A.pos.set(0, 0, 0);
      A.inv.throwingKnife = new WeaponInst('throwing_knife');
      A.inv.throwingKnife.mag = 1; A.inv.throwingKnife.reserve = 0;
      A.slot = 'throwingKnife'; A.weapon = A.inv.throwingKnife;

      // State 1: Held
      const cHeld = __makeClientGame('tdm');
      cHeld.g.player.id = 10; cHeld.net.byId.set(10, cHeld.g.player);
      cHeld.net.applyStatePacket([h.net.encodeState(A)], 1.0);
      cHeld.g.applyWorldSnapshot(h.g.worldSnapshot('CT'));
      const s1 = {
        mag: cHeld.g.player.inv.throwingKnife.mag,
        slot: cHeld.g.player.slot,
        flying: cHeld.g._v9Knives.getInFlight().length,
        stuck: cHeld.g._v9Knives.getStuck().length,
      };

      // State 2: Mid-flight (step 8 ticks so age & progress & pos advance)
      A.inv.throwingKnife.mag = 0;
      const kObj = h.g.throwKnifeProjectile(A, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.1, -1), WEAPONS.throwing_knife);
      const kid = kObj.knifeId || kObj.id;
      for (let i = 0; i < 8; i++) h.g._stepV9WeaponsAndModes(0.02);
      const hostFlight = h.g._v9Knives.getInFlight()[0];
      const cFly = __makeClientGame('tdm');
      cFly.g.player.id = 10; cFly.net.byId.set(10, cFly.g.player);
      cFly.net.applyStatePacket([h.net.encodeState(A)], 1.2);
      cFly.g.applyWorldSnapshot(h.g.worldSnapshot('CT'));
      const guestFlight = cFly.g._v9Knives.getInFlight()[0];
      const s2 = {
        hostFlying: h.g._v9Knives.getInFlight().length,
        guestFlying: cFly.g._v9Knives.getInFlight().length,
        guestMag: cFly.g.player.inv.throwingKnife.mag,
        guestMeshes: cFly.g._v9KnifeMeshes ? cFly.g._v9KnifeMeshes.size : 0,
        posDeltaZ: Math.abs((hostFlight.pos.z || 0) - (guestFlight ? guestFlight.pos.z : 999)),
        ageDelta: Math.abs((hostFlight.age || 0) - (guestFlight ? guestFlight.age : 999)),
        progressDelta: Math.abs((hostFlight.progress || 0) - (guestFlight ? guestFlight.progress : 999)),
        killBadge: guestFlight ? guestFlight.killBadge : null,
        isMapTrap: guestFlight ? guestFlight.isMapTrap : null,
      };

      // State 3: Stuck in ground + ownership enforcement (only owner recovers once!)
      A.pos.set(20, 0, 20); // move owner away so step doesn't auto-pick
      for (let i = 0; i < 80; i++) h.g._stepV9WeaponsAndModes(0.05);
      const cStuck = __makeClientGame('tdm');
      cStuck.g.player.id = 10; cStuck.net.byId.set(10, cStuck.g.player);
      cStuck.net.applyStatePacket([h.net.encodeState(A)], 4.0);
      cStuck.g.applyWorldSnapshot(h.g.worldSnapshot('CT'));
      const stuckItem = cStuck.g._v9Knives.getStuck()[0];
      const intruder = { id: 99, alive: true, pos: stuckItem ? Object.assign({}, stuckItem.pos) : { x: 0, y: 0, z: 0 }, inv: { throwingKnife: new WeaponInst('throwing_knife') } };
      intruder.inv.throwingKnife.mag = 0;
      const intruderRec = h.g._v9Knives.tryRecoverKnife(kid, intruder);
      const s3 = {
        flying: cStuck.g._v9Knives.getInFlight().length,
        stuck: cStuck.g._v9Knives.getStuck().length,
        ownerId: stuckItem ? stuckItem.ownerId : null,
        intruderOk: intruderRec.ok,
        intruderReason: intruderRec.reason,
      };

      // State 4: Recovered by owner (once only!) + fresh client reconnect sees recovered & blocks duplication
      if (stuckItem && stuckItem.pos) A.pos.set(stuckItem.pos.x, stuckItem.pos.y, stuckItem.pos.z);
      const ownerRec1 = h.g._v9Knives.tryRecoverKnife(kid, A);
      const ownerRec2 = h.g._v9Knives.tryRecoverKnife(kid, A);
      const cRec = __makeClientGame('tdm');
      cRec.g.player.id = 10; cRec.net.byId.set(10, cRec.g.player);
      cRec.net.applyStatePacket([h.net.encodeState(A)], 4.2);
      cRec.g.applyWorldSnapshot(h.g.worldSnapshot('CT'));
      const dupAfterReconn = cRec.g._v9Knives.tryRecoverKnife(kid, cRec.g.player);
      const s4 = {
        ownerRec1Ok: ownerRec1.ok,
        ownerRec2Ok: ownerRec2.ok,
        guestMag: cRec.g.player.inv.throwingKnife.mag,
        guestFlying: cRec.g._v9Knives.getInFlight().length,
        guestStuck: cRec.g._v9Knives.getStuck().length,
        guestIsRecovered: cRec.g._v9Knives.isRecovered(kid),
        dupAfterReconnOk: dupAfterReconn.ok,
      };

      return { exactCase, s1, s2, s3, s4 };
    })();`, ctx);

    // Exact Astra #24
    expect(res.exactCase.hostFlying).toBe(1);
    expect(res.exactCase.guestFlying).toBe(1);
    expect(res.exactCase.guestMag).toBe(0);
    expect(res.exactCase.guestKnifeMeshes).toBe(1);

    // State 1: Held
    expect(res.s1).toEqual({ mag: 1, slot: 'throwingKnife', flying: 0, stuck: 0 });

    // State 2: Mid-flight
    expect(res.s2.hostFlying).toBe(1);
    expect(res.s2.guestFlying).toBe(1);
    expect(res.s2.guestMag).toBe(0);
    expect(res.s2.guestMeshes).toBe(1);
    expect(res.s2.posDeltaZ).toBeLessThan(1e-6);
    expect(res.s2.ageDelta).toBeLessThan(1e-6);
    expect(res.s2.progressDelta).toBeLessThan(1e-6);
    expect(res.s2.killBadge).toBe('throwing_knife');
    expect(res.s2.isMapTrap).toBe(false);

    // State 3: Stuck + owner-only enforcement
    expect(res.s3.flying).toBe(0);
    expect(res.s3.stuck).toBe(1);
    expect(res.s3.ownerId).toBe(10);
    expect(res.s3.intruderOk).toBe(false);
    expect(res.s3.intruderReason).toBe('not_owner');

    // State 4: Recovered once + reconnect anti-duplication
    expect(res.s4.ownerRec1Ok).toBe(true);
    expect(res.s4.ownerRec2Ok).toBe(false);
    expect(res.s4.guestMag).toBe(1);
    expect(res.s4.guestFlying).toBe(0);
    expect(res.s4.guestStuck).toBe(0);
    expect(res.s4.guestIsRecovered).toBe(true);
    expect(res.s4.dupAfterReconnOk).toBe(false);
  }, 20_000);
});
