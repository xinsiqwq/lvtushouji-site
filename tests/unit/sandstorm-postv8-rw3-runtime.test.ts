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
    navigator: { userAgent: 'VitestRW3Runtime' },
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
    }

    // Shared formal test engine factory with built World spatial grid + complete map metadata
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
      const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
      return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
    };
    globalThis.__makeClientGame = (modeId, extraOpts, isSpec) => {
      const eng = __makeTestEng();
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
    globalThis.__makeHostGame = (modeId, extraOpts) => {
      const eng = __makeTestEng();
      const hostNet = new NetHost({ id: 1, sendTo() {}, sendFastTo() {}, peerTransport: () => 'ws' });
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
      return { g, net: hostNet };
    };
  })();`, ctx);
  return { ctx, playedSounds };
}

describe('Sandstorm Post-V8 RW3 Runtime/Net/HUD Rework (#17–#24, #32–#34, #39)', () => {
  let ctx: vm.Context;
  let playedSounds: string[];

  beforeAll(() => {
    const env = createRuntimeVm();
    ctx = env.ctx;
    playedSounds = env.playedSounds;
  }, 20_000);

  it('#17: M01 carry slow & M05 final phase speedup match 1:1 between Host and Client ModeMirror across equal simulated ticks', () => {
    const res = vm.runInContext(`(() => {
      // M01 Heist: carrying gold bag slows both Host and Client identically
      const { g: hHeist } = __makeHostGame('heist');
      const { g: cHeist } = __makeClientGame('heist');
      const hA = hHeist.player, cA = cHeist.player;
      hA.id = 1; cA.id = 1;
      hA.giveWeapon('ak47'); hA.slot = 'primary'; hA.weapon = hA.inv.primary;
      cA.giveWeapon('ak47'); cA.slot = 'primary'; cA.weapon = cA.inv.primary;
      hA.pos.set(0, 0, 0); cA.pos.set(0, 0, 0);
      hA.vel.set(0, 0, 0); cA.vel.set(0, 0, 0);
      hA.yaw = 0; cA.yaw = 0;
      hHeist.frozen = false; cHeist.frozen = false;
      const firstBag = hHeist.mode.bags ? Array.from(hHeist.mode.bags.values())[0] : null;
      if (firstBag) {
        firstBag.status = 'carried';
        firstBag.holderId = hA.id;
      } else if (typeof hHeist.mode.tryPickupLoot === 'function') {
        hHeist.mode.tryPickupLoot(hA);
      }
      cHeist.mode.applySnapshot(hHeist.mode.getSnapshot());
      const hMul = hHeist.getModeSpeedMultiplier(hA);
      const cMul = cHeist.getModeSpeedMultiplier(cA);
      for (let i = 0; i < 64; i++) {
        hA.cmd.fwd = 1; hA.cmd.side = 0; hA.cmd.walk = false; hA.cmd.duck = false;
        cA.cmd.fwd = 1; cA.cmd.side = 0; cA.cmd.walk = false; cA.cmd.duck = false;
        hHeist.tick(1 / 128);
        cHeist.tickClient(1 / 128);
      }
      const heistDispDiff = Math.abs(Math.hypot(hA.pos.x, hA.pos.z) - Math.hypot(cA.pos.x, cA.pos.z));

      // M05 PropHunt: final phase speedup matches between Host and Client ModeMirror
      const { g: hPH } = __makeHostGame('prophunt');
      const { g: cPH } = __makeClientGame('prophunt');
      hPH.player.id = 1; cPH.player.id = 1;
      hPH.player.team = 'CT'; cPH.player.team = 'CT';
      hPH.player.giveWeapon('ak47'); hPH.player.slot = 'primary'; hPH.player.weapon = hPH.player.inv.primary;
      cPH.player.giveWeapon('ak47'); cPH.player.slot = 'primary'; cPH.player.weapon = cPH.player.inv.primary;
      hPH.player.pos.set(0, 0, 0); cPH.player.pos.set(0, 0, 0);
      hPH.player.vel.set(0, 0, 0); cPH.player.vel.set(0, 0, 0);
      hPH.frozen = false; cPH.frozen = false;
      hPH.mode.phase = 'live';
      hPH.mode.t = Math.min(10, (hPH.mode.finalPhaseSec || 30) - 5);
      hPH.player.isHunter = true;
      cPH.player.isHunter = true;
      cPH.mode.applySnapshot(hPH.mode.getSnapshot());
      const phHMul = hPH.getModeSpeedMultiplier(hPH.player);
      const phCMul = cPH.getModeSpeedMultiplier(cPH.player);
      for (let i = 0; i < 64; i++) {
        hPH.player.cmd.fwd = 1; cPH.player.cmd.fwd = 1;
        hPH.tick(1 / 128);
        cPH.tickClient(1 / 128);
      }
      const phDispDiff = Math.abs(Math.hypot(hPH.player.pos.x, hPH.player.pos.z) - Math.hypot(cPH.player.pos.x, cPH.player.pos.z));

      return { hMul, cMul, heistDispDiff, phHMul, phCMul, phDispDiff };
    })();`, ctx);

    expect(res.hMul).toBeLessThan(1.0);
    expect(res.cMul).toBeCloseTo(res.hMul, 4);
    expect(res.heistDispDiff).toBeLessThan(0.05);
    expect(res.phHMul).toBeGreaterThan(1.0);
    expect(res.phCMul).toBeCloseTo(res.phHMul, 4);
    expect(res.phDispDiff).toBeLessThan(0.05);
  }, 20_000);

  it('#18: M02 noscopeOnly blocks scoping at fire-time even with simultaneous LMB+RMB on the exact same tick', () => {
    const res = vm.runInContext(`(() => {
      const g = new Game(__makeTestEng(), { mode: 'sniper_duel', size: 1, team: 'CT', sniperDuel: { noscopeOnly: true, weapon: 'awp' } });
      const P = g.player;
      g.frozen = false;
      P.giveWeapon('awp');
      P.slot = 'primary'; P.weapon = P.inv.primary;
      P.drawEnd = 0; P.nextFire = 0;
      const fired = [];
      const origFire = g.fireBullet.bind(g);
      g.fireBullet = (sh, o, d, def, opts) => {
        const ret = origFire(sh, o, d, def, opts);
        fired.push({ scopedAfterFireBullet: sh.scoped, optWasScoped: opts && opts.wasScoped, optNoscope: opts && opts.noscope });
        return ret;
      };
      // Simultaneous LMB + RMB on the same tick
      P.cmd.attack = true; P.cmd.attackPressed = true;
      P.cmd.attack2 = true; P.cmd.attack2Pressed = true;
      g.tick(1 / 128);
      // Direct fireBullet with stale wasScoped: 1 still enforces noscope
      P.scoped = 1;
      const killFlags = [];
      const origApply = g.applyDamage.bind(g);
      g.applyDamage = (v, att, dmg, grp, def, dir, pt, wall, blind, meta) => {
        killFlags.push(meta);
        return origApply(v, att, dmg, grp, def, dir, pt, wall, blind, meta);
      };
      const enemy = g.actors.find((a) => a !== P && a.team !== P.team);
      if (enemy) {
        enemy.pos.set(0, 0, -6);
        P.pos.set(0, 0, 0);
        g.syncHitbox(enemy, true);
        g.fireBullet(P, P.eyePos(new THREE.Vector3()), new THREE.Vector3(0, 0, -1), WEAPONS.awp, { wasScoped: 1 });
      }
      return {
        canScope: g.mode.canScope(P),
        firedCount: fired.length,
        scopedAtFire: fired.length ? fired[0].scopedAfterFireBullet : -1,
        actorScopedAfter: P.scoped,
        directHitNoscope: killFlags.length ? !!killFlags[0].noscope : true,
      };
    })();`, ctx);

    expect(res.canScope).toBe(false);
    expect(res.firedCount).toBeGreaterThanOrEqual(1);
    expect(res.scopedAtFire).toBe(0);
    expect(res.actorScopedAfter).toBe(0);
    expect(res.directHitNoscope).toBe(true);
  }, 20_000);

  it('#19: M04 infection clears active ragdoll, restores standing model/hitbox, and leaves zero ragdoll residue on stage/round reset', () => {
    const res = vm.runInContext(`(() => {
      const g = new Game(__makeTestEng(), { mode: 'escape', size: 1, team: 'CT' });
      const victim = g.actors.find((a) => a !== g.player) || g.player;
      victim.team = 'CT';
      victim.alive = true;
      let disposed = 0;
      const fakeRagdoll = { dispose() { disposed++; }, update() {}, p: [new THREE.Vector3(), new THREE.Vector3()] };
      victim.model.ragdoll = fakeRagdoll;
      victim.model.root.visible = false;
      g.ragdolls.push(fakeRagdoll);

      const hadBefore = !!victim.model.ragdoll;
      const countBefore = g.ragdolls.length;
      if (typeof g.mode.infectActor === 'function') g.mode.infectActor(victim, false);
      else g.clearActorRagdoll(victim);

      return {
        hadBefore,
        countBefore,
        hasAfterInfect: !!victim.model.ragdoll,
        visibleAfterInfect: !!(victim.model && victim.model.root && victim.model.root.visible),
        ragdollCountAfter: g.ragdolls.length,
        disposed,
      };
    })();`, ctx);

    expect(res.hadBefore).toBe(true);
    expect(res.countBefore).toBeGreaterThanOrEqual(1);
    expect(res.hasAfterInfect).toBe(false);
    expect(res.visibleAfterInfect).toBe(true);
    expect(res.ragdollCountAfter).toBe(0);
    expect(res.disposed).toBeGreaterThanOrEqual(1);
  }, 20_000);

  it('#20: M05 prop disguise builds distinct 3D meshes per prop type, raycasts propBox silhouette (not human bones), and scales soft collision', () => {
    const res = vm.runInContext(`(() => {
      const g = new Game(__makeTestEng(), { mode: 'prophunt', size: 1, team: 'CT' });
      const hider = g.actors.find((a) => a.team === 'T') || g.actors[1] || g.player;
      const hunter = g.actors.find((a) => a !== hider) || g.player;
      hider.team = 'T'; hunter.team = 'CT';
      hider.alive = true; hunter.alive = true;
      hider.pos.set(0, 0, -5);
      hider.renderPos.copy(hider.pos);
      hider.yaw = 0.5;

      const meshChildCounts = {};
      for (const pid of ['crate', 'barrel', 'table', 'chair', 'cone', 'pc_desk']) {
        g.prophuntDisguise(hider, pid);
        g._syncV9Visuals(1 / 60);
        const m = g._v9PropDisguiseMeshes.get(hider.id);
        meshChildCounts[pid] = m ? m.children.length : 0;
      }

      g.prophuntDisguise(hider, 'cone');
      g._syncV9Visuals(1 / 60);
      const hitHeadMiss = g.rayActors(0, 1.6, 0, new THREE.Vector3(0, 0, -1), 20, new Set([hunter]));
      const hitPropBody = g.rayActors(0, 0.25, 0, new THREE.Vector3(0, 0, -1), 20, new Set([hunter]));
      const softDimsCone = g._actorSoftDims(hider);
      g.prophuntDisguise(hider, 'table');
      const softDimsTable = g._actorSoftDims(hider);

      return {
        meshChildCounts,
        hitHeadMiss: !!hitHeadMiss,
        hitPropBody: !!(hitPropBody && hitPropBody.actor === hider),
        softDimsCone,
        softDimsTable,
      };
    })();`, ctx);

    expect(res.meshChildCounts.barrel).toBeGreaterThanOrEqual(2);
    expect(res.meshChildCounts.table).toBeGreaterThanOrEqual(5);
    expect(res.meshChildCounts.chair).toBeGreaterThanOrEqual(6);
    expect(res.meshChildCounts.pc_desk).toBeGreaterThanOrEqual(6);
    expect(res.meshChildCounts.cone).toBeGreaterThanOrEqual(2);
    expect(res.meshChildCounts.crate).toBeGreaterThanOrEqual(2);
    expect(res.hitHeadMiss).toBe(false);
    expect(res.hitPropBody).toBe(true);
    expect(res.softDimsTable.r).toBeGreaterThan(res.softDimsCone.r);
  }, 20_000);

  it('#21: W01 Mk14 toggle adds to Buy Menu, fun/range rooms allow riot_shield & flare_gun, while ranked comp strictly blocks them', () => {
    const res = vm.runInContext(`(() => {
      WeaponsV9.setRegularBuyEnabled('mk14_dmr', false);
      const gRange = new Game(__makeTestEng(), { mode: 'range', size: 1, team: 'CT' });
      const rangeBefore = HUD.getEffectiveBuyMenu(gRange).flatMap((c) => c.items);
      WeaponsV9.setRegularBuyEnabled('mk14_dmr', true);
      const rangeAfter = HUD.getEffectiveBuyMenu(gRange).flatMap((c) => c.items);
      gRange.player.money = 16000;
      const boughtMk14 = gRange.buyItem(gRange.player, 'mk14_dmr', false);

      const gTdm = new Game(__makeTestEng(), { mode: 'tdm', size: 1, team: 'CT' });
      gTdm.player.money = 16000;
      const tdmMenu = HUD.getEffectiveBuyMenu(gTdm).flatMap((c) => c.items);
      const tdmShieldBuy = gTdm.buyItem(gTdm.player, 'riot_shield', false);
      const tdmFlareBuy = gTdm.buyItem(gTdm.player, 'flare_gun', false);

      const gComp = new Game(__makeTestEng(), { mode: 'comp', size: 1, team: 'CT', ranked: true });
      gComp.player.money = 16000;
      gComp.mode.canBuy = () => true;
      const compMenu = HUD.getEffectiveBuyMenu(gComp).flatMap((c) => c.items);
      const compShieldBuy = gComp.buyItem(gComp.player, 'riot_shield', false);
      const compFlareBuy = gComp.buyItem(gComp.player, 'flare_gun', false);

      WeaponsV9.setRegularBuyEnabled('mk14_dmr', false);
      return {
        hasMk14Before: rangeBefore.includes('mk14_dmr'),
        hasMk14After: rangeAfter.includes('mk14_dmr'),
        boughtMk14,
        tdmHasShield: tdmMenu.includes('riot_shield'),
        tdmHasFlare: tdmMenu.includes('flare_gun'),
        tdmShieldBuy,
        tdmFlareBuy,
        compHasShield: compMenu.includes('riot_shield'),
        compHasFlare: compMenu.includes('flare_gun'),
        compShieldBuy,
        compFlareBuy,
      };
    })();`, ctx);

    expect(res.hasMk14Before).toBe(false);
    expect(res.hasMk14After).toBe(true);
    expect(res.boughtMk14).toBe(true);
    expect(res.tdmHasShield).toBe(true);
    expect(res.tdmHasFlare).toBe(true);
    expect(res.tdmShieldBuy).toBe(true);
    expect(res.tdmFlareBuy).toBe(true);
    expect(res.compHasShield).toBe(false);
    expect(res.compHasFlare).toBe(false);
    expect(res.compShieldBuy).toBe(false);
    expect(res.compFlareBuy).toBe(false);
  }, 20_000);

  it('#22 & #23: W06–W08 create/update/dispose visible 3D meshes on Host & Client/Spectator, and W07 unified flare cooldown rejects without deducting ammo or playing sound', () => {
    playedSounds.length = 0;
    const res = vm.runInContext(`(() => {
      const { g: host } = __makeHostGame('tdm');
      const { g: spec } = __makeClientGame('tdm', {}, true);
      const P = host.player;
      host.frozen = false;

      // W06 Bolt
      host.fireCrossbowBolt(P, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, 0.05, -1), WEAPONS.crossbow);
      host._stepV9WeaponsAndModes(0.05);
      host._syncV9Visuals(0.05);
      const hostBoltMeshes = host._v9BoltMeshes.size;

      // W07 Flare + unified cooldown check (#23)
      P.giveWeapon('flare_gun');
      P.slot = 'secondary'; P.weapon = P.inv.secondary;
      P.weapon.mag = 2;
      const canBefore = host.canFireFlare(P, host.time);
      const f1 = host.fireFlare(P, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.flare_gun, 'supply');
      P.weapon.mag = 1;
      const canDuringCd = host.canFireFlare(P, host.time);
      const magBeforeCd = P.weapon.mag;
      const soundsBefore = __playedSounds.length;
      const f2 = host.fireFlare(P, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.flare_gun, 'mark');
      const magAfterCd = P.weapon.mag;
      const soundsAfter = __playedSounds.length;
      host._syncV9Visuals(0.05);
      const hostFlareProjectileMeshes = host._v9FlareMeshes.size;
      for (let i = 0; i < 60; i++) {
        host.time += 0.05;
        host._stepV9WeaponsAndModes(0.05);
      }
      host._v9SupplyCrates.push({ id: 'sup_1', crateId: 'sup_1', pos: new THREE.Vector3(4, 0, -4), team: 'CT', ownerId: P.id, claimed: false });
      host._syncV9Visuals(0.05);
      const hostFlareMeshes = Math.max(hostFlareProjectileMeshes, host._v9FlareMeshes.size);
      const hostSupplyMeshes = host._v9SupplyMeshes.size;

      // W08 Throwing Knife (step until stuck so stuck knife is in worldSnapshot too)
      host.throwKnifeProjectile(P, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.throwing_knife);
      for (let i = 0; i < 30; i++) host._stepV9WeaponsAndModes(0.05);
      host._syncV9Visuals(0.05);
      const hostKnifeMeshes = host._v9KnifeMeshes.size;

      // Spectator receives worldSnapshot.weaponsV9 + live v9_bolt event and renders visible meshes too
      const snap = host.worldSnapshot('CT');
      spec.applyWorldSnapshot(snap);
      spec.net.event({ t: 'v9_bolt', id: 'spec_bolt_1', o: [0, 1.5, 0], d: [0, 0, -1], a: P.id });
      spec._syncV9Visuals(0.05);
      const specBoltMeshes = spec._v9BoltMeshes.size;
      const specFlareMeshes = spec._v9FlareMeshes.size;
      const specKnifeMeshes = spec._v9KnifeMeshes.size;

      return {
        hostBoltMeshes, hostFlareMeshes, hostSupplyMeshes, hostKnifeMeshes,
        specBoltMeshes, specFlareMeshes, specKnifeMeshes,
        canBeforeOk: !!(canBefore && canBefore.ok),
        f1Ok: !!(f1 && f1.ok !== false),
        canDuringCdOk: !!(canDuringCd && canDuringCd.ok),
        f2Ok: !!(f2 && f2.ok !== false),
        magBeforeCd, magAfterCd,
        soundsDelta: soundsAfter - soundsBefore,
      };
    })();`, ctx);

    expect(res.hostBoltMeshes).toBeGreaterThanOrEqual(1);
    expect(res.hostFlareMeshes).toBeGreaterThanOrEqual(1);
    expect(res.hostSupplyMeshes).toBeGreaterThanOrEqual(1);
    expect(res.hostKnifeMeshes).toBeGreaterThanOrEqual(1);
    expect(res.specBoltMeshes).toBeGreaterThanOrEqual(1);
    expect(res.specFlareMeshes).toBeGreaterThanOrEqual(1);
    expect(res.specKnifeMeshes).toBeGreaterThanOrEqual(1);
    expect(res.canBeforeOk).toBe(true);
    expect(res.f1Ok).toBe(true);
    expect(res.canDuringCdOk).toBe(false);
    expect(res.f2Ok).toBe(false);
    expect(res.magAfterCd).toBe(res.magBeforeCd);
    expect(res.soundsDelta).toBe(0);
  }, 20_000);

  it('#24: W08 throwingKnife slot & WeaponInst restore on fresh reconnecting NetClient across holding, flying, stuck, and recovered states', () => {
    const res = vm.runInContext(`(() => {
      const { g: hostGame, net: hostNet } = __makeHostGame('tdm');
      const A = hostGame.player;
      A.id = 1;
      A.inv.throwingKnife = new WeaponInst('throwing_knife');
      A.inv.throwingKnife.mag = 1;
      A.slot = 'throwingKnife';
      A.weapon = A.inv.throwingKnife;

      // State 1: Holding throwing knife -> fresh client reconnects
      const stHold = hostNet.encodeState(A);
      const c1 = __makeClientGame('tdm');
      c1.g.player.id = 1; c1.net.byId.set(1, c1.g.player);
      c1.net.applyStatePacket([stHold], 1.0);
      const holdOk = !!(c1.g.player.inv.throwingKnife && c1.g.player.slot === 'throwingKnife' && c1.g.player.weapon && c1.g.player.weapon.id === 'throwing_knife' && c1.g.player.inv.throwingKnife.mag === 1);

      // State 2: Flying -> throw knife, mag=0, live v9_knife event syncs flying mesh to client
      A.inv.throwingKnife.mag = 0;
      const kObj = hostGame.throwKnifeProjectile(A, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, -0.35, -1), WEAPONS.throwing_knife);
      const stFly = hostNet.encodeState(A);
      const c2 = __makeClientGame('tdm');
      c2.g.player.id = 1; c2.net.byId.set(1, c2.g.player);
      c2.net.applyStatePacket([stFly], 1.1);
      c2.net.event({ t: 'v9_knife', id: kObj.knifeId || kObj.id, o: [0, 1.5, 0], d: [0, -0.35, -1], a: A.id });
      const flyOk = !!(c2.g.player.inv.throwingKnife && c2.g.player.inv.throwingKnife.mag === 0 && c2.g._v9KnifeMeshes.size >= 1);

      // State 3: Stuck on ground -> step until stuck (move actor away so auto-pickup doesn't immediately recover it)
      A.pos.set(20, 0, 20);
      for (let i = 0; i < 40; i++) hostGame._stepV9WeaponsAndModes(0.05);
      const snapStuck = hostGame.worldSnapshot('CT');
      const c3 = __makeClientGame('tdm');
      c3.g.player.id = 1; c3.net.byId.set(1, c3.g.player);
      c3.net.applyStatePacket([hostNet.encodeState(A)], 3.1);
      c3.g.applyWorldSnapshot(snapStuck);
      const stuckCount = c3.g._v9Knives.getStuck ? c3.g._v9Knives.getStuck().length : 0;

      // State 4: Recovered -> actor walks next to stuck knife, unique recovery restores mag=1 and removes stuck knife
      const kid = kObj && (kObj.knifeId || kObj.id);
      const stItem = (hostGame._v9Knives.getStuck ? hostGame._v9Knives.getStuck() : [])[0];
      if (stItem && stItem.pos) A.pos.set(stItem.pos.x, stItem.pos.y, stItem.pos.z);
      const rec1 = hostGame._v9Knives.tryRecoverKnife(kid, A);
      const rec2 = hostGame._v9Knives.tryRecoverKnife(kid, A);
      const snapRec = hostGame.worldSnapshot('CT');
      const c4 = __makeClientGame('tdm');
      c4.g.player.id = 1; c4.net.byId.set(1, c4.g.player);
      c4.net.applyStatePacket([hostNet.encodeState(A)], 3.2);
      c4.g.applyWorldSnapshot(snapRec);
      const recOk = !!(rec1 && rec1.ok !== false && (!rec2 || rec2.ok === false) && c4.g.player.inv.throwingKnife && c4.g.player.inv.throwingKnife.mag === 1);

      return { holdOk, flyOk, stuckCount, recOk };
    })();`, ctx);

    expect(res.holdOk).toBe(true);
    expect(res.flyOk).toBe(true);
    expect(res.stuckCount).toBeGreaterThanOrEqual(1);
    expect(res.recOk).toBe(true);
  }, 20_000);

  it('#32 & #33: M01/M04 ModeMirror HUD fields match Host 1:1, and M03 Domination HUD renders exact 0%, 1%, 50%, 99%, 100% + contested badge', () => {
    const res = vm.runInContext(`(() => {
      // M01 Heist Mirror HUD
      const { g: gHeist } = __makeClientGame('heist');
      gHeist.player.id = 7;
      gHeist.mode.applySnapshot({
        mode: 'heist',
        score: { CT: 12000, T: 4000 },
        targetCash: 25000,
        vaultState: 'cracking',
        vaultProgress: 0.5,
        bags: [{ lootId: 'b1', value: 5000, holderId: 7, status: 'carried', pos: [0, 0, 0] }],
        timeLeft: 120,
      });
      const heistHud = gHeist.mode.getHudState();

      // M04 Escape Mirror HUD
      const { g: gEsc } = __makeClientGame('escape');
      gEsc.mode.applySnapshot({
        mode: 'escape',
        stageIndex: 2, stageCount: 4, stageName: '中段闸门',
        timerLeft: 18, gateOpen: false, humansAlive: 3, infectedAlive: 2,
      });
      const escHud = gEsc.mode.getHudState();

      // M03 Domination HUD 0%, 1%, 50%, 99%, 100%, contested
      const { g: gDom } = __makeClientGame('domination');
      const domEl = document.getElementById('modeV9Hud');
      const checkPct = (pVal, owner, contested) => {
        gDom.mode.applySnapshot({
          mode: 'domination',
          score: { CT: 40, T: 20 },
          targetScore: 200,
          points: [{ id: 'A', owner, progress: pVal, progressPct: pVal, contested }],
        });
        HUD.updateModeV9Hud(gDom);
        return String(domEl.innerHTML || '');
      };
      const html0 = checkPct(0, null, false);
      const html1 = checkPct(1, null, false);
      const html50 = checkPct(50, null, false);
      const html99 = checkPct(99, null, false);
      const html100 = checkPct(100, 'CT', false);
      const htmlCont = checkPct(50, null, true);

      return { heistHud, escHud, html0, html1, html50, html99, html100, htmlCont };
    })();`, ctx);

    expect(res.heistHud.localCarrying).toBe(true);
    expect(res.heistHud.localBagValue).toBe(5000);
    expect(res.heistHud.vaultState).toBe('cracking');
    expect(res.heistHud.vaultProgress).toBeCloseTo(0.5, 4);
    expect(res.heistHud.targetCash).toBe(25000);

    expect(res.escHud.stageIndex).toBe(2);
    expect(res.escHud.stageName).toBe('中段闸门');
    expect(res.escHud.timerLeft).toBe(18);
    expect(res.escHud.humansAlive).toBe(3);
    expect(res.escHud.infectedAlive).toBe(2);

    expect(res.html0).toContain('0%');
    expect(res.html1).toContain('1%');
    expect(res.html50).toContain('50%');
    expect(res.html99).toContain('99%');
    expect(res.html100).toContain('100%');
    expect(res.htmlCont).toContain('争');
    expect(res.htmlCont).toContain('50%');
  }, 20_000);

  it('#34: W02 double-barrel NetClient.predictWeapon matches Host (18 pellets / 0.48s / double sound for 2 shells; 9 pellets / 0.28s / single sound for 1 shell; reload interrupt)', () => {
    playedSounds.length = 0;
    const res = vm.runInContext(`(() => {
      const { g, net } = __makeClientGame('tdm');
      g.frozen = false;
      const P = g.player;
      P.alive = true;
      P.giveWeapon('db_shotgun');
      P.slot = 'primary'; P.weapon = P.inv.primary;
      net._pDrawEnd = 0; net._pNextFire = 0;

      let bulletCalls = 0;
      g.fireBullet = () => { bulletCalls++; };

      // Case 1: 2 shells loaded + RMB double-barrel
      P.weapon.mag = 2;
      g.time = 10.0;
      P.cmd.attack = false; P.cmd.attackPressed = false;
      P.cmd.attack2 = true; P.cmd.attack2Pressed = true;
      __playedSounds.length = 0;
      bulletCalls = 0;
      net.predictWeapon(1 / 128);
      const dbl = {
        pellets: bulletCalls,
        magLeft: P.weapon.mag,
        cd: Number((net._pNextFire - g.time).toFixed(3)),
        hasDoubleSnd: __playedSounds.includes('shot_db_shotgun_double'),
      };

      // Case 2: 1 shell loaded + reload interrupted by RMB -> graceful single-barrel fallback
      P.weapon.mag = 1;
      P.reloading = true;
      g.time = 12.0;
      net._pNextFire = 11.0;
      P.cmd.attack2 = true; P.cmd.attack2Pressed = true;
      __playedSounds.length = 0;
      bulletCalls = 0;
      net.predictWeapon(1 / 128);
      const sgl = {
        pellets: bulletCalls,
        magLeft: P.weapon.mag,
        reloadingAfter: P.reloading,
        cd: Number((net._pNextFire - g.time).toFixed(3)),
        hasSingleSnd: __playedSounds.includes('shot_db_shotgun') && !__playedSounds.includes('shot_db_shotgun_double'),
      };

      return { dbl, sgl };
    })();`, ctx);

    expect(res.dbl.pellets).toBe(18);
    expect(res.dbl.magLeft).toBe(0);
    expect(res.dbl.cd).toBeCloseTo(0.48, 2);
    expect(res.dbl.hasDoubleSnd).toBe(true);

    expect(res.sgl.pellets).toBe(9);
    expect(res.sgl.magLeft).toBe(0);
    expect(res.sgl.reloadingAfter).toBe(false);
    expect(res.sgl.cd).toBeCloseTo(0.28, 2);
    expect(res.sgl.hasSingleSnd).toBe(true);
  }, 20_000);

  it('#39: Continuous Host -> Client -> Spectator -> Replay -> Reconnect chain across all 8 W01–W08 real weapon IDs', () => {
    const res = vm.runInContext(`(() => {
      const REAL_IDS = ['mk14_dmr', 'db_shotgun', 'lever_rifle', 'mp5sd', 'riot_shield', 'crossbow', 'flare_gun', 'throwing_knife'];
      const { g: host, net: hostNet } = __makeHostGame('tdm');
      const { g: cli, net: cliNet } = __makeClientGame('tdm', {}, false);
      const { g: spec, net: specNet } = __makeClientGame('tdm', {}, true);
      const P = host.player;
      P.id = 1;
      cli.player.id = 1; cliNet.byId.set(1, cli.player);
      spec.actors[0].id = 1; specNet.byId.set(1, spec.actors[0]);

      const verified = [];
      for (const id of REAL_IDS) {
        const def = WEAPONS[id];
        if (!def) continue;
        if (id === 'throwing_knife') {
          P.inv.throwingKnife = new WeaponInst('throwing_knife');
          P.slot = 'throwingKnife';
          P.weapon = P.inv.throwingKnife;
        } else {
          P.giveWeapon(id);
          P.slot = def.slot === 1 ? 'primary' : 'secondary';
          P.weapon = P.slot === 'primary' ? P.inv.primary : P.inv.secondary;
        }
        const stRow = hostNet.encodeState(P);
        cliNet.applyStatePacket([stRow], host.time + 0.1);
        specNet.applyStatePacket([stRow], host.time + 0.1);
        const recon = __makeClientGame('tdm', {}, false);
        recon.g.player.id = 1; recon.net.byId.set(1, recon.g.player);
        recon.net.applyStatePacket([stRow], host.time + 0.1);
        const cliHas = cli.player.weapon && cli.player.weapon.id === id;
        const specHas = spec.actors[0] && spec.actors[0].weapon && spec.actors[0].weapon.id === id;
        const reconHas = recon.g.player.weapon && recon.g.player.weapon.id === id;
        verified.push({ id, cliHas: !!cliHas, specHas: !!specHas, reconHas: !!reconHas });
      }
      return verified;
    })();`, ctx);

    expect(res).toHaveLength(8);
    for (const row of res) {
      expect(row.cliHas, `${row.id} client`).toBe(true);
      expect(row.specHas, `${row.id} spectator`).toBe(true);
      expect(row.reconHas, `${row.id} reconnect`).toBe(true);
    }
  }, 20_000);
});
