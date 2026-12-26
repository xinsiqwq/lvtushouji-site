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

function createV3ModesVm(): { ctx: vm.Context; playedSounds: string[] } {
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
    navigator: { userAgent: 'VitestV3ModesProp' },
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
      Effects.landDust = () => {};
      Effects.slideDust = () => {};
    }

    globalThis.__makeEng = (customWorldBuilder, bounds) => {
      const scene = new THREE.Scene();
      const world = new World(-40, 40, 4);
      world.add(-30, -1, -30, 30, 0, 30, 'stone');
      if (typeof customWorldBuilder === 'function') customWorldBuilder(world);
      world.build();
      const b = bounds || { minX: -20, maxX: 20, minY: -2, maxY: 20, minZ: -20, maxZ: 20 };
      const map = {
        id: 'dust', name: '测试图', radarScale: 0.16, origin: -40,
        bounds: b,
        radar: { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ },
        spawns: {
          CT: [new THREE.Vector3(-10, 0, -10), new THREE.Vector3(-8, 0, -10)],
          T: [new THREE.Vector3(10, 0, 10), new THREE.Vector3(8, 0, 10)],
        },
        sites: {
          A: { pos: new THREE.Vector3(-12, 0, 8), center: new THREE.Vector3(-12, 0, 8), min: [-15, 5], max: [-9, 11], r: 4 },
          B: { pos: new THREE.Vector3(12, 0, -8), center: new THREE.Vector3(12, 0, -8), min: [9, -11], max: [15, -5], r: 4 },
        },
        points: { A: new THREE.Vector3(-12, 0, 8), B: new THREE.Vector3(12, 0, -8), mid: new THREE.Vector3(0, 0, 0) },
        routes: { A: [['mid', 'A']], B: [['mid', 'B']] },
        holds: { A: [], B: [], mid: [] },
        callouts: { MID: new THREE.Vector3(0, 0, 0) },
        inSite: () => '',
        inBuyZone: () => true,
      };
      const nav = { findPath: () => [], randomPoint: () => new THREE.Vector3(0, 0, 0), heightAt: () => 0 };
      const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
      const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
      return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
    };
    globalThis.__makeHostGame = (modeId, extraOpts, worldBuilder, bounds) => {
      const eng = __makeEng(worldBuilder, bounds);
      const hostNet = new NetHost({ id: 1, sendTo() {}, sendFastTo() {}, peerTransport: () => 'ws' });
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
      return { g, net: hostNet };
    };
    globalThis.__makeClientGame = (modeId, extraOpts, isSpec) => {
      const eng = __makeEng();
      const cliNet = new NetClient({ id: isSpec ? 3 : 2, send() {}, sendFast() {} }, !!isSpec);
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: cliNet, spec: !!isSpec }, extraOpts || {}));
      if (!g.player) {
        const p = new Actor(g, { name: 'Player', team: 'CT', isPlayer: true });
        g.actors.push(p);
        g.player = p;
      }
      g.player.alive = true;
      return { g, net: cliNet };
    };
  })();`, ctx);

  return { ctx, playedSounds };
}

describe('Sandstorm Post-V8 V3 Wave 2a — Modes, Prop Collision & HUD Parity (#19, #20, #23, #32)', () => {
  let ctx: vm.Context;
  let playedSounds: string[];

  beforeAll(() => {
    const env = createV3ModesVm();
    ctx = env.ctx;
    playedSounds = env.playedSounds;
  }, 20_000);

  it('#19: M04 Escape infection bumps spawnSeq (uint8-safe), clears killedSq=-1, emits spawnSeq in escape_infect, clears ragdoll, restores standing hitbox & resets cross-round', () => {
    const res = vm.runInContext(`(() => {
      const { g, net } = __makeHostGame('escape');
      const victim = g.actors.find((a) => a !== g.player) || g.player;
      const killer = g.actors.find((a) => a !== victim) || { id: 99, team: 'T' };

      victim.team = 'CT';
      victim.isZombie = false;
      victim.isInfected = false;
      victim.spawnSeq = 3;
      victim.killedSq = 3;
      victim.alive = false;
      let disposed = 0;
      const fakeRagdoll = { dispose() { disposed++; }, update() {}, p: [new THREE.Vector3(), new THREE.Vector3()] };
      victim.model.ragdoll = fakeRagdoll;
      victim.model.root.visible = false;
      g.ragdolls.push(fakeRagdoll);

      let syncHitboxCalls = 0;
      const origSync = g.syncHitbox.bind(g);
      g.syncHitbox = (a, f) => { if (a === victim) syncHitboxCalls++; return origSync(a, f); };

      net.evq.length = 0;
      g.mode.onKill(victim, killer);
      const infectEv = net.evq.find((e) => e && e.t === 'escape_infect' && e.id === victim.id);

      const afterInfect = {
        alive: victim.alive,
        team: victim.team,
        isZombie: victim.isZombie,
        isInfected: victim.isInfected,
        spawnSeq: victim.spawnSeq,
        killedSq: victim.killedSq,
        hasRagdoll: !!victim.model.ragdoll,
        ragdollCount: g.ragdolls.length,
        disposed,
        modelVisible: !!(victim.model && victim.model.root && victim.model.root.visible),
        weaponId: victim.weapon && victim.weapon.id,
        syncHitboxCalls,
        infectEv,
      };

      // uint8 wraparound: 255 -> 1 (never 0!)
      const wrapActor = new Actor(g, { name: 'Wrap', team: 'CT', isBot: true });
      wrapActor.spawnSeq = 255;
      wrapActor.killedSq = 255;
      wrapActor.alive = false;
      g.mode.infectActor(wrapActor, killer, false);
      const wrapAfter = { spawnSeq: wrapActor.spawnSeq, killedSq: wrapActor.killedSq, alive: wrapActor.alive };

      // Actor.spawnAt also clears killedSq=-1
      wrapActor.killedSq = wrapActor.spawnSeq;
      wrapActor.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      const spawnAtCleared = { spawnSeq: wrapActor.spawnSeq, killedSq: wrapActor.killedSq };

      // Cross-round reset restores human state, bumps spawnSeq, clears killedSq and ragdolls
      victim.killedSq = victim.spawnSeq;
      g.mode.startRound();
      const afterReset = {
        team: victim.team,
        isZombie: victim.isZombie,
        isInfected: victim.isInfected,
        alive: victim.alive,
        killedSq: victim.killedSq,
        spawnSeqAfterReset: victim.spawnSeq,
        hasPrimary: !!(victim.inv && victim.inv.primary),
      };

      return { afterInfect, wrapAfter, spawnAtCleared, afterReset };
    })();`, ctx);

    expect(res.afterInfect.alive).toBe(true);
    expect(res.afterInfect.team).toBe('T');
    expect(res.afterInfect.isZombie).toBe(true);
    expect(res.afterInfect.isInfected).toBe(true);
    expect(res.afterInfect.spawnSeq).toBe(4);
    expect(res.afterInfect.killedSq).toBe(-1);
    expect(res.afterInfect.hasRagdoll).toBe(false);
    expect(res.afterInfect.ragdollCount).toBe(0);
    expect(res.afterInfect.disposed).toBe(1);
    expect(res.afterInfect.modelVisible).toBe(true);
    expect(res.afterInfect.weaponId).toBe('zombie_claws');
    expect(res.afterInfect.syncHitboxCalls).toBeGreaterThanOrEqual(1);
    expect(res.afterInfect.infectEv).toMatchObject({
      t: 'escape_infect',
      spawnSeq: 4,
      clearRagdoll: true,
      isMother: false,
    });

    expect(res.wrapAfter).toEqual({ spawnSeq: 1, killedSq: -1, alive: true });
    expect(res.spawnAtCleared).toEqual({ spawnSeq: 2, killedSq: -1 });
    expect(res.afterReset.team).toBe('CT');
    expect(res.afterReset.isZombie).toBe(false);
    expect(res.afterReset.isInfected).toBe(false);
    expect(res.afterReset.alive).toBe(true);
    expect(res.afterReset.killedSq).toBe(-1);
    expect(res.afterReset.spawnSeqAfterReset).toBe(5);
    expect(res.afterReset.hasPrimary).toBe(true);
  }, 20_000);

  it('#20: M05 Prop Hunt enforces rotated prop footprint against interior walls, 1.0m narrow doorway, wall-hugging turns, yaw-lock, map bounds, remote netApply, and silhouette raycast', () => {
    const res = vm.runInContext(`(() => {
      // World layout:
      // 1) Narrow 1.0m doorway wall at z in [0.0, 0.4], y in [0, 4]:
      //    left jamb x in [-12, -0.5], right jamb x in [0.5, 12] -> exact 1.0m opening x in [-0.5, +0.5]
      // 2) Solid interior wall at z in [5.0, 5.5], x in [-12, 12], y in [0, 4]
      const buildDoorAndWallWorld = (w) => {
        w.add(-12, 0, 0.0, -0.5, 4, 0.4, 'concrete'); // left doorway jamb
        w.add(0.5, 0, 0.0, 12, 4, 0.4, 'concrete');   // right doorway jamb
        w.add(-12, 0, 5.0, 12, 4, 5.5, 'concrete');   // solid interior wall
      };
      const bounds = { minX: -20, maxX: 20, minY: -2, maxY: 20, minZ: -20, maxZ: 20 };
      const { g } = __makeHostGame('prophunt', { prophunt: { hideDur: 0 } }, buildDoorAndWallWorld, bounds);
      g.frozen = false;
      g.mode.phase = 'live';
      const hider = g.actors.find((a) => a.team === 'T') || g.actors[1] || g.player;
      const hunter = g.actors.find((a) => a !== hider) || g.player;
      hider.team = 'T'; hider.isProp = true; hider.isHunter = false; hider.alive = true;
      hunter.team = 'CT'; hunter.isProp = false; hunter.isHunter = true; hunter.alive = true;

      const walkTowardPlusZ = (actor, ticks, yawForWalk) => {
        actor.yaw = yawForWalk;
        actor.vel.set(0, 0, 0);
        // yaw=PI faces +Z (-sin(PI)=0, -cos(PI)=+1); yaw=0 faces -Z so fwd=-1 moves +Z
        const fwd = Math.abs(wrapAngle(yawForWalk)) < 0.01 ? -1 : 1;
        for (let i = 0; i < ticks; i++) {
          actor.cmd = newCmd();
          actor.cmd.fwd = fwd;
          actor.simulate(1 / 128);
        }
      };

      // A) All 4 core archetypes (crate, barrel, table, chair) stop at exact rotated hz against solid interior wall z=5.0
      const wallChecks = {};
      for (const pid of ['crate', 'barrel', 'table', 'chair']) {
        hider.propFacingLocked = false;
        hider.pos.set(0, 0, 2.5);
        hider.yaw = 0;
        hider.vel.set(0, 0, 0);
        const dRes = g.mode.disguiseAs(hider, pid);
        // Move toward +Z wall at z=5.0 with yaw=0 (fwd=-1)
        walkTowardPlusZ(hider, 240, 0);
        const hull = hider.getCollisionHull();
        const maxPropZ = hider.pos.z + hull.hz;
        const overlap = !!g.world.overlapHullXZ(hider.pos.x, hider.pos.y, hider.pos.z, hull.hx, hull.hz, hull.h, 0.002);
        wallChecks[pid] = {
          disguiseOk: dRes.ok,
          posZ: Number(hider.pos.z.toFixed(4)),
          hz: hull.hz,
          maxPropZ: Number(maxPropZ.toFixed(4)),
          overlap,
        };
      }

      // B) Narrow 1.0m doorway test: 1.5m-wide table facing straight at door (yaw=0 -> hx=0.75) MUST BE BLOCKED!
      hider.propFacingLocked = false;
      hider.pos.set(0, 0, -2.0);
      hider.yaw = 0;
      g.mode.disguiseAs(hider, 'table');
      walkTowardPlusZ(hider, 260, 0);
      const tableDoorBlockedZ = hider.pos.z;
      const tableDoorHull = hider.getCollisionHull();
      const tableDoorOverlap = !!g.world.overlapHullXZ(hider.pos.x, hider.pos.y, hider.pos.z, tableDoorHull.hx, tableDoorHull.hz, tableDoorHull.h, 0.002);

      // C) Table with yaw-lock at 0 (hx=0.75) turning camera 90 deg and strafing toward +Z door MUST STILL BE BLOCKED!
      hider.pos.set(0, 0, -2.0);
      hider.yaw = 0;
      hider.propFacingLocked = false;
      g.mode.disguiseAs(hider, 'table');
      g.mode.toggleLockFacing(hider); // locked at yaw=0
      hider.yaw = Math.PI / 2; // camera turned 90 deg, prop locked at 0
      hider.vel.set(0, 0, 0);
      for (let i = 0; i < 260; i++) {
        hider.cmd = newCmd();
        // With yaw=PI/2: sy=1, cy=0 -> wx = -fwd, wz = -side; side=-1 gives wz=+1 (+Z)!
        hider.cmd.side = -1;
        hider.simulate(1 / 128);
      }
      const lockedTableDoorBlockedZ = hider.pos.z;
      g.mode.toggleLockFacing(hider); // unlock

      // D) Narrower props (barrel w=0.72, chair w=0.62) pass cleanly through 1.0m doorway; 45-deg rotated crate (1.414m) is BLOCKED!
      const doorPass = {};
      for (const [pid, yaw] of [['barrel', 0], ['chair', 0], ['crate', Math.PI / 4]]) {
        hider.propFacingLocked = false;
        hider.pos.set(0, 0, -2.0);
        hider.yaw = yaw;
        g.mode.disguiseAs(hider, pid);
        hider.vel.set(0, 0, 0);
        // Move along +Z directly via cmd computed from yaw
        const sy = Math.sin(yaw), cy = Math.cos(yaw);
        for (let i = 0; i < 260; i++) {
          hider.cmd = newCmd();
          hider.cmd.fwd = -cy;
          hider.cmd.side = -sy;
          hider.simulate(1 / 128);
        }
        doorPass[pid] = Number(hider.pos.z.toFixed(4));
      }

      // E) Wall-hugging turn next to single flat interior wall (z=5.0): table turns 0 -> PI/2, cleanly nudged away from wall with zero clip!
      hider.propFacingLocked = false;
      hider.pos.set(0, 0, 4.53); // back edge at 4.53 + 0.45 = 4.98 (2cm from z=5.0 wall)
      hider.yaw = 0;
      g.mode.disguiseAs(hider, 'table');
      hider.yaw = Math.PI / 2; // rotate in place so hz grows 0.45 -> 0.75
      hider.cmd = newCmd();
      hider.simulate(1 / 128);
      const hugHull = hider.getCollisionHull();
      const wallHugTurn = {
        posZ: Number(hider.pos.z.toFixed(4)),
        posY: hider.pos.y,
        maxZ: Number((hider.pos.z + hugHull.hz).toFixed(4)),
        overlap: !!g.world.overlapHullXZ(hider.pos.x, hider.pos.y, hider.pos.z, hugHull.hx, hugHull.hz, hugHull.h, 0.001),
      };

      // F) Wedged inside 1.0m doorway sideways (yaw=PI/2, hx=0.45): turning in place toward yaw=0 (hx=0.75) MUST clamp yaw & never clip jambs!
      hider.propFacingLocked = false;
      hider.pos.set(0, 0, 0.2);
      hider.yaw = Math.PI / 2;
      g.mode.disguiseAs(hider, 'table');
      hider.yaw = 0; // try to rotate wide side into 1.0m jambs
      hider.cmd = newCmd();
      hider.simulate(1 / 128);
      const wedgeHull = hider.getCollisionHull();
      const wedgeTurn = {
        yawAfter: Number(hider.yaw.toFixed(4)),
        hxAfter: Number(wedgeHull.hx.toFixed(4)),
        overlap: !!g.world.overlapHullXZ(hider.pos.x, hider.pos.y, hider.pos.z, wedgeHull.hx, wedgeHull.hz, wedgeHull.h, 0.001),
      };

      // G) Map boundary clamp uses actual prop half-extent (table hx=0.75 -> maxX=19.25)
      hider.propFacingLocked = false;
      hider.pos.set(18.8, 0, -5);
      hider.yaw = 0;
      g.mode.disguiseAs(hider, 'table');
      for (let i = 0; i < 180; i++) {
        hider.cmd = newCmd();
        hider.cmd.side = 1; // +X at yaw=0
        hider.simulate(1 / 128);
      }
      const boundMaxX = Number(hider.pos.x.toFixed(4));

      // H) Host netApply rejects remote table client trying to walk straight through 1.0m doorway
      const remoteProp = new Actor(g, { name: 'RemoteTable', team: 'T', remote: true, pid: 55 });
      remoteProp.isProp = true;
      remoteProp.alive = true;
      remoteProp.pos.set(0, 0, -0.6);
      remoteProp.yaw = 0;
      g.mode.disguiseAs(remoteProp, 'table');
      remoteProp._netInit = true;
      remoteProp._netCorrected = false;
      remoteProp.netApply({ p: [0, 0, 0.1], v: [0, 0, 4], yw: 0, pt: 0, f: 4 });
      const remoteBlocked = { z: Number(remoteProp.pos.z.toFixed(4)), corrected: !!remoteProp._netCorrected };

      // I) Silhouette raycast & soft actor collision preserved
      hider.propFacingLocked = true;
      hider.propLockedYaw = 0;
      hider.pos.set(0, 0, -5);
      hider.renderPos.copy(hider.pos);
      g.mode.disguiseAs(hider, 'table');
      const tableTopHit = g.rayActors(0, 0.76, -2, new THREE.Vector3(0, 0, -1), 15, new Set([hunter]));
      const tableGapMiss = g.rayActors(0, 0.35, -2, new THREE.Vector3(0, 0, -1), 15, new Set([hunter]));
      const softTable = g._actorSoftDims(hider);

      return {
        wallChecks,
        tableDoorBlockedZ: Number(tableDoorBlockedZ.toFixed(4)),
        tableDoorOverlap,
        lockedTableDoorBlockedZ: Number(lockedTableDoorBlockedZ.toFixed(4)),
        doorPass,
        wallHugTurn,
        wedgeTurn,
        boundMaxX,
        remoteBlocked,
        tableTopHit: !!(tableTopHit && tableTopHit.actor === hider),
        tableGapMiss: !!tableGapMiss,
        softTableR: Number(softTable.r.toFixed(4)),
      };
    })();`, ctx);

    // A) All 4 archetypes stop cleanly at wall z=5.0 without clipping
    for (const pid of ['crate', 'barrel', 'table', 'chair'] as const) {
      expect(res.wallChecks[pid].disguiseOk).toBe(true);
      expect(res.wallChecks[pid].maxPropZ).toBeLessThanOrEqual(5.005);
      expect(res.wallChecks[pid].overlap).toBe(false);
    }

    // B & C) 1.5m-wide table blocked at 1.0m doorway both unlocked & yaw-locked
    expect(res.tableDoorBlockedZ).toBeLessThanOrEqual(-0.44);
    expect(res.tableDoorOverlap).toBe(false);
    expect(res.lockedTableDoorBlockedZ).toBeLessThanOrEqual(-0.44);

    // D) Barrel & chair pass through 1.0m door; 45-deg rotated crate (1.414m) blocked
    expect(res.doorPass.barrel).toBeGreaterThan(1.0);
    expect(res.doorPass.chair).toBeGreaterThan(1.0);
    expect(res.doorPass.crate).toBeLessThanOrEqual(-0.69);

    // E) Wall-hugging turn cleanly nudges away from wall at same Y with zero overlap
    expect(Math.abs(res.wallHugTurn.posY)).toBeLessThan(0.01);
    expect(res.wallHugTurn.maxZ).toBeLessThanOrEqual(5.002);
    expect(res.wallHugTurn.overlap).toBe(false);

    // F) Wedged inside 1.0m doorway: yaw clamped away from 0, zero jamb overlap
    expect(Math.abs(res.wedgeTurn.yawAfter)).toBeGreaterThan(1.2);
    expect(res.wedgeTurn.hxAfter).toBeLessThanOrEqual(0.501);
    expect(res.wedgeTurn.overlap).toBe(false);

    // G) Map bounds clamp uses prop half-extent (20 - 0.75 = 19.25)
    expect(res.boundMaxX).toBeLessThanOrEqual(19.251);

    // H) Host netApply blocks remote prop squeezing through narrow doorway
    expect(res.remoteBlocked.z).toBeLessThanOrEqual(-0.44);
    expect(res.remoteBlocked.corrected).toBe(true);

    // I) Silhouette raycast & soft collision intact
    expect(res.tableTopHit).toBe(true);
    expect(res.tableGapMiss).toBe(false);
    expect(res.softTableR).toBeCloseTo(0.75, 2);
  }, 20_000);

  it('#32: M01 Heist canonical vault states (ready/cracking/cooldown/empty) & HUD rendering, plus M04 Escape exact extract percentage parity across 0..10s (Astra runtime.mjs #32)', () => {
    const res = vm.runInContext(`(() => {
      // --- Part 1: M01 Heist Vault State Enum & HUD Parity ---
      const { g: hHeist } = __makeHostGame('heist', { heist: { vaultCrackSec: 4, vaultRespawnSec: 15, targetCash: 25000 } });
      const { g: cHeist } = __makeClientGame('heist');
      const ct = hHeist.player;
      ct.id = 1; cHeist.player.id = 1;
      ct.team = 'CT'; ct.alive = true;
      ct.pos.set(hHeist.mode.vault.pos.x + 10, 0, hHeist.mode.vault.pos.z);

      const hudEl = document.getElementById('modeV9Hud');
      const captureHeist = () => {
        const snap = hHeist.mode.getSnapshot();
        cHeist.mode.applySnapshot(snap);
        const hHud = hHeist.mode.getHudState();
        const cHud = cHeist.mode.getHudState();
        HUD.updateModeV9Hud(hHeist);
        const hostHtml = String(hudEl.innerHTML || '');
        HUD.updateModeV9Hud(cHeist);
        const clientHtml = String(hudEl.innerHTML || '');
        return { snapVault: snap.vaultState, hState: hHud.vaultState, cState: cHud.vaultState, hProg: hHud.vaultProgress, cProg: cHud.vaultProgress, hCd: hHud.vaultRespawnLeft, cCd: cHud.vaultRespawnLeft, hostHtml, clientHtml, hCarry: hHud.localCarrying, cCarry: cHud.localCarrying, hAlive: hHud.aliveCounts, cAlive: cHud.aliveCounts };
      };

      // State 1: ready
      const stReady = captureHeist();

      // State 2: cracking (50% = 2s of 4s)
      ct.pos.set(hHeist.mode.vault.pos.x, 0, hHeist.mode.vault.pos.z);
      hHeist.mode.tick(2.0);
      const stCracking = captureHeist();

      // State 3: cooldown (finish cracking -> picks up vault gold & enters cooldown)
      hHeist.mode.tick(2.1);
      const stCooldown = captureHeist();

      // Death drops gold & updates client mirror cleanly
      hHeist.mode.onKill(ct, null);
      ct.alive = false;
      const stAfterDeath = captureHeist();

      // State 4: empty (vaultRespawnSec=0 mode or legacy 'opened' alias normalized to 'empty')
      const { g: hEmpty } = __makeHostGame('heist', { heist: { vaultCrackSec: 2, vaultRespawnSec: 0 } });
      hEmpty.player.pos.set(hEmpty.mode.vault.pos.x, 0, hEmpty.mode.vault.pos.z);
      hEmpty.mode.tick(2.1);
      const emptySnap = hEmpty.mode.getSnapshot();
      cHeist.mode.applySnapshot(emptySnap);
      const cEmptyHud = cHeist.mode.getHudState();
      HUD.updateModeV9Hud(cHeist);
      const emptyHtml = String(hudEl.innerHTML || '');

      // Legacy 'opened' alias normalizes to 'empty'
      cHeist.mode.applySnapshot({ mode: 'heist', score: { CT: 0, T: 0 }, targetCash: 25000, vaultState: 'opened', timeLeft: 90, bags: [] });
      const legacyOpenedHud = cHeist.mode.getHudState();

      // --- Part 2: M04 Escape Extract Percentage Parity (exact Astra runtime.mjs #32 + HUD) ---
      const hEsc = __makeHostGame('escape', { escape: { extractHoldSec: 10 } });
      const cEsc = __makeClientGame('escape');
      const directEsc = new ModesV9.ModeEscape({ opts: {}, actors: [] }, { extractHoldSec: 10 });
      hEsc.g.mode.phase = 'live';
      hEsc.g.mode.currentStage = hEsc.g.mode.stages.length - 1; // extract stage

      const extractRows = [0, 0.5, 1, 1.1, 5, 10].map((t) => {
        hEsc.g.mode.extractProgress = t;
        const snap = hEsc.g.mode.getSnapshot();
        cEsc.g.mode.applySnapshot(snap);
        directEsc.applySnapshot(snap);
        const hHud = hEsc.g.mode.getHudState();
        const cHud = cEsc.g.mode.getHudState();
        const dHud = directEsc.getHudState();
        HUD.updateModeV9Hud(hEsc.g);
        const hostHtml = String(hudEl.innerHTML || '');
        HUD.updateModeV9Hud(cEsc.g);
        const clientHtml = String(hudEl.innerHTML || '');
        return {
          t,
          snapSec: snap.extractSec,
          snapHold: snap.extractHoldSec,
          snapProg: snap.extractProgress,
          hostProg: hHud.extractProgress,
          clientProg: cHud.extractProgress,
          directProg: dHud.extractProgress,
          hostHtml,
          clientHtml,
        };
      });

      // Reconnect mid-extract (t=1.1s -> fresh client receives snapshot)
      hEsc.g.mode.extractProgress = 1.1;
      const reconClient = __makeClientGame('escape');
      reconClient.g.mode.applySnapshot(hEsc.g.mode.getSnapshot());
      const reconProg = reconClient.g.mode.getHudState().extractProgress;

      return {
        stReady,
        stCracking,
        stCooldown,
        stAfterDeath,
        emptyState: emptySnap.vaultState,
        cEmptyState: cEmptyHud.vaultState,
        emptyHtml,
        legacyOpenedState: legacyOpenedHud.vaultState,
        extractRows,
        reconProg,
      };
    })();`, ctx);

    // M01 Heist canonical vault states
    expect(res.stReady.hState).toBe('ready');
    expect(res.stReady.cState).toBe('ready');
    expect(res.stReady.hostHtml).toContain('保险箱:可夺');
    expect(res.stReady.clientHtml).toContain('保险箱:可夺');

    expect(res.stCracking.hState).toBe('cracking');
    expect(res.stCracking.cState).toBe('cracking');
    expect(res.stCracking.hProg).toBeCloseTo(0.5, 3);
    expect(res.stCracking.cProg).toBeCloseTo(0.5, 3);
    expect(res.stCracking.hostHtml).toContain('破译中 50%');
    expect(res.stCracking.clientHtml).toContain('破译中 50%');
    expect(res.stCracking.clientHtml).not.toContain('保险箱:可夺');

    expect(res.stCooldown.hState).toBe('cooldown');
    expect(res.stCooldown.cState).toBe('cooldown');
    expect(res.stCooldown.hCarry).toBe(true);
    expect(res.stCooldown.cCarry).toBe(true);
    expect(res.stCooldown.hostHtml).toContain('冷却中');
    expect(res.stCooldown.clientHtml).toContain('冷却中');
    expect(res.stCooldown.clientHtml).not.toContain('保险箱:可夺');

    expect(res.stAfterDeath.hCarry).toBe(false);
    expect(res.stAfterDeath.cCarry).toBe(false);
    expect(res.stAfterDeath.cAlive).toEqual(res.stAfterDeath.hAlive);

    expect(res.emptyState).toBe('empty');
    expect(res.cEmptyState).toBe('empty');
    expect(res.emptyHtml).toContain('保险箱:已清空');
    expect(res.legacyOpenedState).toBe('empty');

    // M04 Escape exact extract progress parity (zero unit-guessing jump!)
    const expected = [
      [0, 0, '0%'],
      [0.5, 0.05, '5%'],
      [1, 0.1, '10%'],
      [1.1, 0.11, '11%'],
      [5, 0.5, '50%'],
      [10, 1, '100%'],
    ] as const;
    for (let i = 0; i < expected.length; i++) {
      const [t, ratio, pctStr] = expected[i];
      const row = res.extractRows[i];
      expect(row.t).toBe(t);
      expect(row.snapSec).toBeCloseTo(t, 3);
      expect(row.snapHold).toBe(10);
      expect(row.hostProg).toBeCloseTo(ratio, 4);
      expect(row.clientProg).toBeCloseTo(ratio, 4);
      expect(row.directProg).toBeCloseTo(ratio, 4);
      expect(row.hostHtml).toContain(`撤离进度 ${pctStr}`);
      expect(row.clientHtml).toContain(`撤离进度 ${pctStr}`);
    }
    expect(res.reconProg).toBeCloseTo(0.11, 4);
  }, 20_000);

  it('#23: Actor-side flare_gun checks canFireFlare BEFORE deducting mag, recoil, weaponFired, or fire audio (both fireFlareGun and direct fire)', () => {
    playedSounds.length = 0;
    const res = vm.runInContext(`(() => {
      const { g } = __makeHostGame('tdm');
      g.frozen = false;
      const p = g.player;
      p.alive = true;
      p.giveWeapon('flare_gun');
      p.slot = 'secondary';
      p.weapon = p.inv.secondary;
      p.weapon.mag = 1;
      g.time = 10;

      let weaponFiredCalls = 0;
      const origWeaponFired = g.weaponFired.bind(g);
      g.weaponFired = (sh, def) => { weaponFiredCalls++; return origWeaponFired(sh, def); };

      const first = p.fireFlareGun(10);

      // During 20s cooldown: refill mag=1, clear sounds/events/recoil, attempt both fireFlareGun() and fire()
      g.time = 12;
      p.weapon.mag = 1;
      p.punchP = 0;
      p.events.length = 0;
      __playedSounds.length = 0;
      const second = p.fireFlareGun(12);
      const afterSecond = {
        ok: second && second.ok,
        reason: second && second.reason,
        mag: p.weapon.mag,
        punchP: p.punchP,
        events: p.events.slice(),
        shotSoundPlayed: __playedSounds.includes('shot_flare_gun'),
        weaponFiredCalls,
      };

      // Direct Actor.fire() path MUST ALSO route through flare guard!
      g.time = 13;
      p.nextFire = 0;
      p.events.length = 0;
      __playedSounds.length = 0;
      const viaFire = p.fire(13, false);
      const afterViaFire = {
        ok: viaFire && viaFire.ok,
        reason: viaFire && viaFire.reason,
        mag: p.weapon.mag,
        punchP: p.punchP,
        events: p.events.slice(),
        shotSoundPlayed: __playedSounds.includes('shot_flare_gun'),
        weaponFiredCalls,
      };

      // Ranked comp rejection guard
      const { g: gComp } = __makeHostGame('comp', { ranked: true });
      const pc = gComp.player;
      pc.alive = true;
      pc.giveWeapon('flare_gun');
      pc.slot = 'secondary';
      pc.weapon = pc.inv.secondary;
      pc.weapon.mag = 1;
      pc.punchP = 0;
      pc.events.length = 0;
      __playedSounds.length = 0;
      const compRes = pc.fireFlareGun(5);
      const afterComp = {
        ok: compRes && compRes.ok,
        mag: pc.weapon.mag,
        punchP: pc.punchP,
        events: pc.events.slice(),
        shotSoundPlayed: __playedSounds.includes('shot_flare_gun'),
      };

      return { firstOk: first && first.ok !== false, afterSecond, afterViaFire, afterComp };
    })();`, ctx);

    expect(res.firstOk).toBe(true);
    expect(res.afterSecond.ok).toBe(false);
    expect(res.afterSecond.reason).toBe('cooldown');
    expect(res.afterSecond.mag).toBe(1);
    expect(res.afterSecond.punchP).toBe(0);
    expect(res.afterSecond.events).toEqual([]);
    expect(res.afterSecond.shotSoundPlayed).toBe(false);
    expect(res.afterSecond.weaponFiredCalls).toBe(1);

    expect(res.afterViaFire.ok).toBe(false);
    expect(res.afterViaFire.reason).toBe('cooldown');
    expect(res.afterViaFire.mag).toBe(1);
    expect(res.afterViaFire.punchP).toBe(0);
    expect(res.afterViaFire.events).toEqual([]);
    expect(res.afterViaFire.shotSoundPlayed).toBe(false);
    expect(res.afterViaFire.weaponFiredCalls).toBe(1);

    expect(res.afterComp.ok).toBe(false);
    expect(res.afterComp.mag).toBe(1);
    expect(res.afterComp.punchP).toBe(0);
    expect(res.afterComp.events).toEqual([]);
    expect(res.afterComp.shotSoundPlayed).toBe(false);
  }, 20_000);
});
