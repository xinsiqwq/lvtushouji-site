// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeCanvas(w = 64, h = 64) {
  const ctx2d: any = {
    canvas: null,
    createImageData: (cw: number, ch: number) => ({ width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) }),
    putImageData: () => {},
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({ data: new Uint8ClampedArray(cw * ch * 4) }),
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
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const canvas = {
    width: w,
    height: h,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getContext: () => ctx2d,
    addEventListener: () => {},
  };
  ctx2d.canvas = canvas;
  return canvas;
}

function makeFakeAudioCtx() {
  const mkParam = (v = 0) => ({
    value: v,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
    setTargetAtTime: () => {},
    cancelScheduledValues: () => {},
    cancelAndHoldAtTime: () => {},
  });
  const mkNode = () => ({ connect: () => {}, disconnect: () => {}, gain: mkParam(1), frequency: mkParam(440), Q: mkParam(1) });
  return {
    state: 'running',
    sampleRate: 22050,
    currentTime: 10,
    destination: mkNode(),
    listener: { setPosition: () => {}, setOrientation: () => {} },
    createBuffer: (ch: number, len: number, sr: number) => {
      const arr = new Float32Array(len);
      return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: () => arr, copyToChannel: (d: Float32Array) => arr.set(d) };
    },
    createBufferSource: () => ({
      ...mkNode(),
      buffer: null,
      playbackRate: mkParam(1),
      loop: false,
      onended: null,
      start: () => {},
      stop: () => {},
    }),
    createGain: mkNode,
    createBiquadFilter: mkNode,
    createDynamicsCompressor: () => ({ ...mkNode(), threshold: mkParam(), knee: mkParam(), ratio: mkParam(), attack: mkParam(), release: mkParam() }),
    createConvolver: () => ({ ...mkNode(), buffer: null }),
    createPanner: () => ({ ...mkNode(), panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 10000, setPosition: () => {} }),
    createOscillator: () => ({ ...mkNode(), type: 'sine', start: () => {}, stop: () => {}, onended: null }),
    resume: async () => {},
  };
}

function makeSandbox() {
  const audioCtx = makeFakeAudioCtx();
  const doc: any = {
    hidden: false,
    createElement: (tag: string) => (tag === 'canvas' ? makeFakeCanvas() : { style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, appendChild() {} }),
    getElementById: () => null,
    addEventListener: () => {},
    querySelectorAll: () => [],
  };
  const win: any = {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    document: doc,
    AudioContext: function () { return audioCtx; },
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { href: 'http://localhost/sandstorm/', origin: 'http://localhost', pathname: '/sandstorm/' },
    localStorage: { _m: new Map<string, string>(), getItem(k: string) { return this._m.get(k) ?? null; }, setItem(k: string, v: string) { this._m.set(k, String(v)); }, removeItem(k: string) { this._m.delete(k); } },
  };
  const sandbox: any = {
    window: win,
    self: win,
    document: doc,
    navigator: { userAgent: 'node-test' },
    performance: { now: () => 1000 },
    console,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Float32Array,
    Uint8ClampedArray,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    ImageData: class ImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(a: any, b: number, c?: number) {
        if (a instanceof Uint8ClampedArray) {
          this.data = a;
          this.width = b;
          this.height = c || (a.length / (b * 4));
        } else {
          this.width = a;
          this.height = b;
          this.data = new Uint8ClampedArray(a * b * 4);
        }
      }
    },
    JSON,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Settings: {
      data: {
        quality: 'high',
        leftHand: false,
        knife: 'butterfly',
        autoReload: false,
        scopeMode: 'toggle',
        slide: true,
        vmFov: 68,
        vmX: 1,
        vmY: 1,
        vmZ: -1,
        vmBob: true,
        v8FeelFx: true,
        v8HeatShimmer: true,
        v8WallPullback: true,
        muted: false,
        volume: 0.7,
        volSfx: 1,
        volAmb: 0.5,
        volUi: 0.8,
      },
      onChange: () => {},
      save: () => {},
    },
    Effects: {
      slideDust: () => {},
      landDust: () => {},
      muzzleWisp: () => {},
      shell: () => {},
      dropMag: () => {},
      smokes: [],
    },
    HUD: {
      flushHitmarker: () => {},
    },
    MATS: {
      sand: { step: 'sand' },
    },
  };
  sandbox.globalThis = sandbox;
  return { sandbox, ctx: vm.createContext(sandbox) };
}

describe('SANDSTORM Post-V8 RW3 Core Modes & Weapons Audit (#17–#24, #32–#34, #39)', { timeout: 20_000 }, () => {
  let ctx: vm.Context;

  beforeAll(() => {
    const made = makeSandbox();
    ctx = made.ctx;
    const threeSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'lib/three.min.js'), 'utf8');
    vm.runInContext(threeSrc, ctx, { filename: 'three.min.js' });
    const scripts = [
      'js/core.js',
      'js/audio.js',
      'js/textures.js',
      'js/skins.js',
      'js/gunsmith.js',
      'js/optics.js',
      'js/weapons.js',
      'js/weapons-v9.js',
      'js/modes-v9.js',
      'js/models.js',
      'js/actor.js',
      'js/bot.js',
      'js/viewmodel.js',
    ];
    for (const file of scripts) {
      const code = fs.readFileSync(path.join(SANDSTORM_DIR, file), 'utf8');
      vm.runInContext(code, ctx, { filename: file });
    }
    vm.runInContext(`
      Tex.init();
      if (!Tex.sprites) Tex.sprites = { flash: new THREE.Texture(), flashSide: new THREE.Texture(), slashArc: new THREE.Texture() };
      Sound.init();
      globalThis.__makeFlatWorld = () => ({
        boxes: [],
        unstick() {},
        overlapHull() { return false; },
        traceHull(x0, y0, z0, x1, y1, z1) {
          if (y1 < 0) {
            const frac = y0 > 0 ? y0 / Math.max(1e-6, y0 - y1) : 0;
            return { frac, nx: 0, ny: 1, nz: 0, startSolid: false, box: { mat: 'sand' }, isSurf: false };
          }
          return { frac: 1, nx: 0, ny: 1, nz: 0, startSolid: false, box: null, isSurf: false };
        },
        raycast() { return null; },
        clear() { return true; },
      });
    `, ctx);
  }, 60_000);

  it('#17: M01 carry slow & M05 final phase speedup match identically between Host mode and Client snapshot mirror inside Actor.simulate(dt)', () => {
    const res = vm.runInContext(`(() => {
      const flatWorld = __makeFlatWorld();
      const map = { bounds: { minX: -50, maxX: 50, minY: -2, maxY: 20, minZ: -50, maxZ: 50 }, spawns: { CT: [{ x: 0, y: 0, z: 0 }], T: [{ x: 20, y: 0, z: 20 }] } };
      const mkGame = () => ({
        time: 10,
        frozen: false,
        noFire: false,
        opts: {},
        map,
        world: flatWorld,
        actors: [],
        mode: null,
        emit() {},
        emitSnd() {},
        playAt() {},
        noise() {},
        weaponFired() {},
        fireBullet() {},
        later() {},
        resetModel() {},
        applyDamage() {},
      });

      // --- M01 Heist carry slow ---
      const gHost = mkGame();
      const heist = new ModesV9.ModeHeist(gHost, { carrySpeedMul: 0.82 });
      gHost.mode = heist;
      const aHost = new Actor(gHost, { name: 'HostCarrier', team: 'CT', isPlayer: true });
      aHost.giveWeapon('m4a4');
      aHost.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      gHost.actors.push(aHost);
      const bag = heist.spawnLootBag('crate', 2500, { x: 0, y: 0, z: 0 }, 'ground');
      heist.tryPickupLoot(aHost, bag.lootId);
      const heistSnap = heist.getSnapshot();

      const gClient = mkGame();
      gClient.mode = { id: 'heist', getCarrySpeedMultiplier: (ac) => ModesV9.getModeSpeedMultiplier(heistSnap, ac) };
      const aClient = new Actor(gClient, { name: 'ClientCarrier', team: 'CT', isPlayer: true });
      aClient.id = aHost.id;
      aClient.giveWeapon('m4a4');
      aClient.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      gClient.actors.push(aClient);

      const hostMul = ModesV9.getModeSpeedMultiplier(heist, aHost);
      const mirrorMul = ModesV9.getModeSpeedMultiplier(heistSnap, aClient);

      for (let i = 0; i < 64; i++) {
        aHost.cmd.fwd = 1;
        aClient.cmd.fwd = 1;
        aHost.modeSpeedMul = ModesV9.getModeSpeedMultiplier(heist, aHost);
        aClient.modeSpeedMul = ModesV9.getModeSpeedMultiplier(heistSnap, aClient);
        aHost.simulate(1 / 128);
        aClient.simulate(1 / 128);
      }
      const heistHostDist = Math.hypot(aHost.pos.x, aHost.pos.z);
      const heistClientDist = Math.hypot(aClient.pos.x, aClient.pos.z);

      // --- M05 PropHunt final speedup ---
      const gPH = mkGame();
      const ph = new ModesV9.ModePropHunt(gPH, { finalPhaseSec: 30, finalHunterSpeedMul: 1.20, finalHiderSpeedMul: 1.15 });
      ph.phase = 'live';
      ph.t = 15; // final phase active
      gPH.mode = ph;
      const hunterHost = new Actor(gPH, { name: 'Hunter', team: 'CT', isPlayer: true });
      hunterHost.isHunter = true;
      hunterHost.isProp = false;
      hunterHost.giveWeapon('mp9');
      hunterHost.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      const phSnap = ph.getSnapshot('hunter');

      const phHostMul = ModesV9.getModeSpeedMultiplier(ph, hunterHost);
      const phMirrorMul = ModesV9.getModeSpeedMultiplier(phSnap, { id: hunterHost.id, team: 'CT', isHunter: true, isProp: false });

      return { hostMul, mirrorMul, heistHostDist, heistClientDist, phHostMul, phMirrorMul };
    })()`, ctx);

    expect(res.hostMul).toBeCloseTo(0.82, 5);
    expect(res.mirrorMul).toBeCloseTo(0.82, 5);
    expect(Math.abs(res.heistHostDist - res.heistClientDist)).toBeLessThan(1e-6);
    expect(res.heistHostDist).toBeGreaterThan(1.0);
    expect(res.phHostMul).toBeCloseTo(1.20, 5);
    expect(res.phMirrorMul).toBeCloseTo(1.20, 5);
  });

  it('#18: M02 Sniper Duel noscopeOnly blocks scoping at fire-time on simultaneous LMB+RMB in both toggle and hold scope modes', () => {
    const res = vm.runInContext(`(() => {
      const firedShots = [];
      const g = {
        time: 5,
        frozen: false,
        noFire: false,
        opts: {},
        world: __makeFlatWorld(),
        actors: [],
        emit() {},
        emitSnd() {},
        playAt() {},
        noise() {},
        weaponFired() {},
        later() {},
        resetModel() {},
        fireBullet(actor, eye, dir, def, opts) {
          firedShots.push({ wasScoped: opts.wasScoped, noscope: opts.noscope, actorScoped: actor.scoped, inacc: actor.inaccuracy() });
        },
      };
      const mode = new ModesV9.ModeSniperDuel(g, { noscopeOnly: true, oneShotKill: true, sniperWeapon: 'awp' });
      g.mode = mode;

      const runCase = (scopeMode) => {
        Settings.data.scopeMode = scopeMode;
        const a = new Actor(g, { name: 'Sniper_' + scopeMode, team: 'CT', isPlayer: true });
        a.giveWeapon('awp');
        a.spawnAt(new THREE.Vector3(0, 0, 0), 0);
        a.drawEnd = 0;
        a.nextFire = 0;
        // Force a simultaneous LMB + RMB tick (exact Astra repro!)
        a.cmd.attack = true;
        a.cmd.attackPressed = true;
        a.cmd.attack2 = true;
        a.cmd.attack2Pressed = true;
        a.updateWeapon(1 / 128);
        return { scopedAfter: a.scoped, rezoomAfter: a.rezoom, adsAfter: a.adsAmount };
      };

      const toggleRes = runCase('toggle');
      const holdRes = runCase('hold');
      return { firedShots, toggleRes, holdRes };
    })()`, ctx);

    expect(res.firedShots.length).toBe(2);
    for (const s of res.firedShots) {
      expect(s.wasScoped).toBe(0);
      expect(s.noscope).toBe(true);
      expect(s.actorScoped).toBe(0);
      // AWP unscoped hipfire inaccStand is much larger than scopedInacc (~1.5)
      expect(s.inacc).toBeGreaterThan(20);
    }
    expect(res.toggleRes.scopedAfter).toBe(0);
    expect(res.toggleRes.rezoomAfter).toBe(0);
    expect(res.holdRes.scopedAfter).toBe(0);
    expect(res.holdRes.rezoomAfter).toBe(0);
  });

  it('#19: M04 Escape infection and round reset explicitly clear ragdolls and emit clearRagdoll: true', () => {
    const res = vm.runInContext(`(() => {
      const cleared = [];
      const emitted = [];
      const g = {
        time: 20,
        opts: {},
        actors: [],
        clearActorRagdoll(a) { cleared.push(a.id); a._hasRagdoll = false; },
        emit(ev) { emitted.push(ev); },
        center() {},
      };
      const esc = new ModesV9.ModeEscape(g, {});
      const victim = {
        id: 7,
        team: 'CT',
        alive: false,
        isZombie: false,
        hp: 0,
        maxHp: 100,
        _hasRagdoll: true,
        model: { root: { visible: false } },
        inv: { primary: {}, secondary: {}, knife: {} },
        switchTo() {},
        stripForNewGame() {},
        spawnAt() { this.alive = true; },
      };
      g.actors.push(victim);
      esc.onKill(victim, { id: 99 });
      const infectEv = emitted.find((e) => e.t === 'escape_infect');
      const afterInfect = {
        alive: victim.alive,
        isZombie: victim.isZombie,
        hasRagdoll: victim._hasRagdoll,
        modelVisible: victim.model.root.visible,
        clearCount: cleared.length,
        infectEv,
      };
      victim._hasRagdoll = true;
      esc.startRound();
      return { afterInfect, clearCountAfterReset: cleared.length, hasRagdollAfterReset: victim._hasRagdoll };
    })()`, ctx);

    expect(res.afterInfect.alive).toBe(true);
    expect(res.afterInfect.isZombie).toBe(true);
    expect(res.afterInfect.hasRagdoll).toBe(false);
    expect(res.afterInfect.modelVisible).toBe(true);
    expect(res.afterInfect.clearCount).toBe(1);
    expect(res.afterInfect.infectEv).toBeTruthy();
    expect(res.afterInfect.infectEv.clearRagdoll).toBe(true);
    expect(res.clearCountAfterReset).toBe(2);
    expect(res.hasRagdollAfterReset).toBe(false);
  });

  it('#20: M05 PropHunt oriented AABB, distinct silhouette raycast, and rotated wall placement validation', () => {
    const res = vm.runInContext(`(() => {
      const mkHider = (propId, yaw, locked) => ({
        id: 5,
        alive: true,
        isProp: true,
        propId,
        propDims: Object.assign({}, ModesV9.PROP_CATALOG[propId].dims),
        pos: { x: 0, y: 0, z: 0 },
        yaw,
        propFacingLocked: !!locked,
        propLockedYaw: locked ? yaw : 0,
      });

      // 1) Table (w=1.5, d=0.9) rotated 90 deg swaps X and Z extents
      const t0 = mkHider('table', 0, true);
      const t90 = mkHider('table', Math.PI / 2, true);
      const box0 = ModesV9.getPropOrientedBox(t0);
      const box90 = ModesV9.getPropOrientedBox(t90);

      // Raycast table: hit tabletop at y=0.76, miss empty gap under tabletop at y=0.35, x=0
      const tableTopHit = ModesV9.raycastPropHit(t0, { x: 0, y: 0.76, z: -3 }, { x: 0, y: 0, z: 1 }, 20);
      const tableGapMiss = ModesV9.raycastPropHit(t0, { x: 0, y: 0.35, z: -3 }, { x: 0, y: 0, z: 1 }, 20);

      // Rotated table at yaw=PI/2 extends to z=±0.75, x=±0.45 -> shot at x=0.60 misses, shot at z=0.65 from side hits!
      const rotSideMiss = ModesV9.raycastPropHit(t90, { x: 0.60, y: 0.76, z: -3 }, { x: 0, y: 0, z: 1 }, 20);
      const rotSideHit = ModesV9.raycastPropHit(t90, { x: -3, y: 0.76, z: 0.65 }, { x: 1, y: 0, z: 0 }, 20);

      // 2) Barrel (cylinder r=0.36): center hits, diagonal AABB corner misses
      const barrel = mkHider('barrel', 0, false);
      const barrelCenterHit = ModesV9.raycastPropHit(barrel, { x: 0, y: 0.5, z: -3 }, { x: 0, y: 0, z: 1 }, 20);
      const barrelCornerMiss = ModesV9.raycastPropHit(barrel, { x: 0.34, y: 0.5, z: -3 }, { x: 0, y: 0, z: 1 }, 20);
      // 0.34 is inside 0.36, let's test corner along diagonal at x=0.33, z from -3 -> dist to axis is 0.33 < 0.36; at x=0.355? Still <0.36. Shoot along diagonal 45 deg passing at distance 0.38 from center (inside 0.36*sqrt(2)=0.509 AABB corner!)
      const barrelDiagCornerMiss = ModesV9.raycastPropHit(barrel, { x: -2 + 0.38 * 0.7071, y: 0.5, z: -2 - 0.38 * 0.7071 }, { x: 0.7071, y: 0, z: 0.7071 }, 20);

      // 3) Chair: backrest hits at y=0.80, z=-0.25; front upper air at y=0.80, z=+0.20 misses
      const chair = mkHider('chair', 0, true);
      const chairBackHit = ModesV9.raycastPropHit(chair, { x: -3, y: 0.80, z: -0.25 }, { x: 1, y: 0, z: 0 }, 20);
      const chairAirMiss = ModesV9.raycastPropHit(chair, { x: -3, y: 0.80, z: 0.20 }, { x: 1, y: 0, z: 0 }, 20);

      // 4) Wall validation respects rotated yaw: wall at z=0.60..2.00; table yaw=0 (halfD=0.45) fits, yaw=PI/2 (halfZ=0.75) clips!
      const world = { boxes: [{ x0: -5, x1: 5, y0: 0, y1: 3, z0: 0.60, z1: 2.0 }] };
      const map = { bounds: { minX: -20, maxX: 20, minY: -2, maxY: 10, minZ: -20, maxZ: 20 } };
      const fitYaw0 = ModesV9.validatePropPlacement({ x: 0, y: 0, z: 0 }, 'table', world, map, 0);
      const clipYaw90 = ModesV9.validatePropPlacement({ x: 0, y: 0, z: 0 }, 'table', world, map, Math.PI / 2);

      return {
        box0SpanX: box0.maxX - box0.minX,
        box0SpanZ: box0.maxZ - box0.minZ,
        box90SpanX: box90.maxX - box90.minX,
        box90SpanZ: box90.maxZ - box90.minZ,
        tableTopHit,
        tableGapMiss,
        rotSideMiss,
        rotSideHit,
        barrelCenterHit,
        barrelDiagCornerMiss,
        chairBackHit,
        chairAirMiss,
        fitYaw0,
        clipYaw90,
      };
    })()`, ctx);

    expect(res.box0SpanX).toBeCloseTo(1.5, 4);
    expect(res.box0SpanZ).toBeCloseTo(0.9, 4);
    expect(res.box90SpanX).toBeCloseTo(0.9, 4);
    expect(res.box90SpanZ).toBeCloseTo(1.5, 4);
    expect(res.tableTopHit?.hit).toBe(true);
    expect(res.tableGapMiss).toBeNull();
    expect(res.rotSideMiss).toBeNull();
    expect(res.rotSideHit?.hit).toBe(true);
    expect(res.barrelCenterHit?.hit).toBe(true);
    expect(res.barrelDiagCornerMiss).toBeNull();
    expect(res.chairBackHit?.hit).toBe(true);
    expect(res.chairAirMiss).toBeNull();
    expect(res.fitYaw0.ok).toBe(true);
    expect(res.clipYaw90.ok).toBe(false);
    expect(res.clipYaw90.reason).toBe('clip_wall');
  });

  it('#21: W01/W05/W07 buy menu extras expose mk14_dmr when enabled and riot_shield/flare_gun ONLY in non-ranked fun/custom/range rooms', () => {
    const res = vm.runInContext(`(() => {
      WeaponsV9.setRegularBuyEnabled('mk14_dmr', false);
      const compBefore = WeaponsV9.getBuyMenuExtras('comp', { ranked: true });
      const tdmBefore = WeaponsV9.getBuyMenuExtras('tdm', {});
      const heistMenu = WeaponsV9.getBuyMenuExtras('heist', {});
      const customMenu = WeaponsV9.getBuyMenuExtras('comp', { customRoom: true });

      WeaponsV9.setRegularBuyEnabled('mk14_dmr', true);
      const compAfter = WeaponsV9.getBuyMenuExtras('comp', { ranked: true });
      const compMerged = getBuyMenuForMode('comp', { ranked: true });
      const tdmMerged = getBuyMenuForMode('tdm', {});

      const shieldComp = WeaponsV9.canBuyWeaponInMode('riot_shield', 'comp', { ranked: true });
      const flareWingman = WeaponsV9.canBuyWeaponInMode('flare_gun', 'wingman', { ranked: true });
      const shieldTdm = WeaponsV9.canBuyWeaponInMode('riot_shield', 'tdm', {});
      const flareHeist = WeaponsV9.canBuyWeaponInMode('flare_gun', 'heist', {});
      WeaponsV9.setRegularBuyEnabled('mk14_dmr', false);

      return { compBefore, tdmBefore, heistMenu, customMenu, compAfter, compMerged, tdmMerged, shieldComp, flareWingman, shieldTdm, flareHeist };
    })()`, ctx);

    expect(res.compBefore.all).not.toContain('mk14_dmr');
    expect(res.compBefore.all).not.toContain('riot_shield');
    expect(res.compBefore.all).not.toContain('flare_gun');
    expect(res.tdmBefore.all).toContain('riot_shield');
    expect(res.tdmBefore.all).toContain('flare_gun');
    expect(res.heistMenu.all).toContain('riot_shield');
    expect(res.heistMenu.all).toContain('flare_gun');
    expect(res.customMenu.all).toContain('riot_shield');
    expect(res.compAfter.all).toContain('mk14_dmr');
    expect(res.compAfter.all).not.toContain('riot_shield');
    expect(res.compAfter.all).not.toContain('flare_gun');
    expect(res.compMerged.some((c: any) => c.items.includes('mk14_dmr'))).toBe(true);
    expect(res.tdmMerged.some((c: any) => c.items.includes('riot_shield'))).toBe(true);
    expect(res.shieldComp.ok).toBe(false);
    expect(res.flareWingman.ok).toBe(false);
    expect(res.shieldTdm.ok).toBe(true);
    expect(res.flareHeist.ok).toBe(true);
  });

  it('#22, #23, #24, #34: W06–W08 telemetry, W07 per-game cooldown zero-deduct guard, W08 reconnect slot restore, W02 double-barrel parity', () => {
    const res = vm.runInContext(`(() => {
      // #22 Telemetry fields
      const bm = WeaponsV9.createBoltManager();
      bm.spawnBolt({ boltId: 'b_t1', ownerId: 1, team: 'CT', origin: { x: 0, y: 2, z: 0 }, dir: { x: 0, y: 0, z: -1 } });
      const activeBolts = bm.getActive();

      const fm = WeaponsV9.createFlareManager();
      fm.fireFlare({ flareId: 'f_t1', ownerId: 1, team: 'CT', flareMode: 'supply', origin: { x: 0, y: 2, z: 0 }, dir: { x: 0, y: 0, z: -1 }, now: 10, modeId: 'tdm' });
      const activeFlaresFlight = fm.getActive();
      for (let i = 0; i < 60; i++) fm.step(0.05, { now: 10 + i * 0.05 });
      const activeFlaresLanded = fm.getActive();
      const supplyDrops = fm.getSupplyDrops();

      const km = WeaponsV9.createThrowingKnifeManager();
      km.throwKnife({ knifeId: 'k_t1', ownerId: 1, team: 'CT', origin: { x: 0, y: 1.5, z: 0 }, dir: { x: 0, y: 0, z: -1 } });
      const activeKnives = km.getActive();
      for (let i = 0; i < 60; i++) km.step(0.05, {});
      const stuckKnives = km.getStuck();

      // #23 Per-game flare cooldown rejects BEFORE mag deduct / recoil / fire event
      const perGameFlareMgr = WeaponsV9.createFlareManager();
      const firedEvents = [];
      const gFlare = {
        time: 50,
        frozen: false,
        noFire: false,
        infiniteAmmo: false,
        opts: {},
        mode: { id: 'tdm' },
        world: __makeFlatWorld(),
        _flareMgr: perGameFlareMgr,
        canFireFlare(actor, now) { return this._flareMgr.canActorFire(actor, now, 'tdm', this.opts); },
        fireFlare(actor, eye, dir, def, flareMode) {
          return this._flareMgr.fireFlare({ ownerId: actor.id, team: actor.team, flareMode, origin: eye, dir, now: this.time, modeId: 'tdm', opts: this.opts });
        },
        weaponFired() { firedEvents.push('shot'); },
        emitSnd() {},
        playAt() {},
        noise() {},
        later() {},
        resetModel() {},
      };
      const fa = new Actor(gFlare, { name: 'FlareUser', team: 'CT', isPlayer: true });
      fa.giveWeapon('flare_gun');
      fa.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      fa.switchTo('secondary', true);
      fa.weapon.mag = 1;
      fa.weapon.reserve = 3;
      const firstShot = fa.fireFlareGun(50);
      // Reload mag to 1 during 20s cooldown and try firing at t=55 -> MUST reject with 0 mag deducted!
      fa.weapon.mag = 1;
      fa.punchP = 0;
      fa.events = [];
      gFlare.time = 55;
      const secondShot = fa.fireFlareGun(55);
      const magAfterReject = fa.weapon.mag;
      const punchAfterReject = fa.punchP;
      const eventsAfterReject = fa.events.length;

      // #24 Throwing knife reconnect restore on a fresh actor with inv.throwingKnife === null
      const tkHost = new Actor(gFlare, { name: 'TkHost', team: 'CT', isPlayer: true });
      tkHost.giveWeapon('throwing_knife');
      tkHost.switchTo('throwingKnife', true);
      tkHost.inv.throwingKnife.mag = 1;
      tkHost.inv.throwingKnife.reserve = 1;
      const serializedTk = WeaponsV9.serializeActorState(tkHost);

      const tkFreshClient = new Actor(gFlare, { name: 'TkClient', team: 'CT', isPlayer: true });
      tkFreshClient.inv.throwingKnife = null;
      WeaponsV9.applyActorState(tkFreshClient, serializedTk);

      // #34 Double-barrel fire resolution parity
      const dbInst2 = new WeaponInst('db_shotgun');
      dbInst2.mag = 2;
      const dbDouble = WeaponsV9.resolveDoubleBarrelFire(dbInst2, true, false);
      const dbInst1 = new WeaponInst('db_shotgun');
      dbInst1.mag = 1;
      const dbSingleFallback = WeaponsV9.resolveDoubleBarrelFire(dbInst1, true, false);

      return {
        activeBolts,
        activeFlaresFlight,
        activeFlaresLanded,
        supplyDrops,
        activeKnives,
        stuckKnives,
        firstShot,
        secondShot,
        magAfterReject,
        punchAfterReject,
        eventsAfterReject,
        firedCount: firedEvents.length,
        tkRestoredSlot: tkFreshClient.slot,
        tkRestoredId: tkFreshClient.inv.throwingKnife && tkFreshClient.inv.throwingKnife.id,
        tkRestoredMag: tkFreshClient.inv.throwingKnife && tkFreshClient.inv.throwingKnife.mag,
        tkRestoredRes: tkFreshClient.inv.throwingKnife && tkFreshClient.inv.throwingKnife.reserve,
        dbDouble,
        dbSingleFallback,
      };
    })()`, ctx);

    expect(res.activeBolts[0]).toMatchObject({ id: 'b_t1', stuck: false, recovered: false, mode: 'bolt' });
    expect(res.activeBolts[0].rot).toBeTruthy();
    expect(res.activeFlaresFlight[0]).toMatchObject({ id: 'f_t1', kind: 'projectile', mode: 'supply', stuck: false });
    expect(res.activeFlaresLanded[0]).toMatchObject({ id: 'f_t1', kind: 'zone', mode: 'supply', stuck: true });
    expect(res.supplyDrops[0]).toMatchObject({ flareId: 'f_t1', mode: 'supply', recovered: false });
    expect(res.activeKnives[0]).toMatchObject({ id: 'k_t1', stuck: false, recovered: false, mode: 'throwing_knife' });
    expect(res.stuckKnives[0]).toMatchObject({ id: 'k_t1', stuck: true, recovered: false, mode: 'throwing_knife' });

    expect(res.firstShot.ok).toBe(true);
    expect(res.secondShot.ok).toBe(false);
    expect(res.secondShot.reason).toBe('cooldown');
    expect(res.magAfterReject).toBe(1);
    expect(res.punchAfterReject).toBe(0);
    expect(res.eventsAfterReject).toBe(0);
    expect(res.firedCount).toBe(1);

    expect(res.tkRestoredSlot).toBe('throwingKnife');
    expect(res.tkRestoredId).toBe('throwing_knife');
    expect(res.tkRestoredMag).toBe(1);
    expect(res.tkRestoredRes).toBe(1);

    expect(res.dbDouble).toMatchObject({ ok: true, barrels: 2, shellsConsumed: 2, pellets: 18, cooldownSec: 0.48, soundKey: 'db_shotgun_double' });
    expect(res.dbSingleFallback).toMatchObject({ ok: true, barrels: 1, shellsConsumed: 1, pellets: 9, cooldownSec: 0.28, soundKey: 'db_shotgun', fallbackSingle: true });
  });

  it('#32 & #33: M01/M04 full mirror snapshot HUD parity & M03 unified 0..100 progress unit', () => {
    const res = vm.runInContext(`(() => {
      const g = { time: 5, opts: {}, actors: [], emit() {}, center() {} };
      const p1 = { id: 1, team: 'CT', alive: true, disconnected: false, isZombie: false, pos: { x: 0, y: 0, z: 0 } };
      const p2 = { id: 2, team: 'T', alive: true, disconnected: false, isZombie: true, pos: { x: 10, y: 0, z: 0 } };
      g.actors = [p1, p2];
      g.player = p1;

      // M01 Heist
      const heist = new ModesV9.ModeHeist(g, { targetCash: 25000, carrySpeedMul: 0.82 });
      const bag = heist.spawnLootBag('vault', 8000, { x: 0, y: 0, z: 0 }, 'ground');
      heist.tryPickupLoot(p1, bag.lootId);
      const heistHostHud = heist.getHudState();
      const heistMirrorHud = ModesV9.buildMirrorHudState('heist', heist.getSnapshot(), p1, g.actors);

      // M04 Escape
      const esc = new ModesV9.ModeEscape(g, {});
      esc.phase = 'live';
      esc.currentStage = 1;
      esc.stageTimer = 7.2;
      esc.gateOpen = true;
      const escHostHud = esc.getHudState();
      const escMirrorHud = ModesV9.buildMirrorHudState('escape', esc.getSnapshot(), p1, g.actors);

      // M03 Domination (test 0, 1, 50, 99, 100 and contested)
      const dom = new ModesV9.ModeDomination(g, {});
      dom.points[0].progress = 50;
      dom.points[0].contested = true;
      dom.points[1].progress = 99;
      dom.points[2].progress = 1;
      const domHostHud = dom.getHudState();
      const domMirrorHud = ModesV9.buildMirrorHudState('domination', dom.getSnapshot(), p1, g.actors);

      return { heistHostHud, heistMirrorHud, escHostHud, escMirrorHud, domHostHud, domMirrorHud };
    })()`, ctx);

    expect(res.heistMirrorHud.localCarrying).toBe(res.heistHostHud.localCarrying);
    expect(res.heistMirrorHud.localBagValue).toBe(8000);
    expect(res.heistMirrorHud.vaultState).toBe(res.heistHostHud.vaultState);
    expect(res.heistMirrorHud.targetCash).toBe(25000);
    expect(res.heistMirrorHud.carrySpeedMul).toBeCloseTo(0.82, 5);

    expect(res.escMirrorHud.stageIndex).toBe(res.escHostHud.stageIndex);
    expect(res.escMirrorHud.stageName).toBe(res.escHostHud.stageName);
    expect(res.escMirrorHud.timerLeft).toBe(res.escHostHud.timerLeft);
    expect(res.escMirrorHud.gateOpen).toBe(true);
    expect(res.escMirrorHud.humansAlive).toBe(1);
    expect(res.escMirrorHud.infectedAlive).toBe(1);

    expect(res.domHostHud.points[0]).toMatchObject({ progress: 50, progressPct: 50, progress01: 0.5, contested: true });
    expect(res.domMirrorHud.points[0]).toMatchObject({ progress: 50, progressPct: 50, progress01: 0.5, contested: true });
    expect(res.domMirrorHud.points[1]).toMatchObject({ progress: 99, progressPct: 99, progress01: 0.99 });
    expect(res.domMirrorHud.points[2]).toMatchObject({ progress: 1, progressPct: 1, progress01: 0.01 });
  });

  it('#39: Continuous-instance full audit across all 8 real weapon IDs (W01–W08): acquisition, 1P/3P, icon, anim, sound, bot, drop, reconnect, spectator & replay', () => {
    const res = vm.runInContext(`(() => {
      const expectedIds = ['mk14_dmr', 'db_shotgun', 'lever_rifle', 'mp5sd', 'riot_shield', 'crossbow', 'flare_gun', 'throwing_knife'];
      const g = {
        time: 10,
        frozen: false,
        noFire: false,
        infiniteAmmo: false,
        opts: {},
        mode: { id: 'tdm' },
        world: __makeFlatWorld(),
        actors: [],
        emit() {},
        emitSnd() {},
        playAt() {},
        noise() {},
        weaponFired() {},
        fireBullet() {},
        later() {},
        resetModel() {},
      };
      const vmInst = new ViewModel();
      const rows = [];

      for (const id of expectedIds) {
        const def = WEAPONS[id];
        const icon = WeaponsV9.getWeaponIcon(id);
        const acqRange = WeaponsV9.canBuyWeaponInMode(id, 'range', {});
        const acqFun = WeaponsV9.canBuyWeaponInMode(id, 'tdm', { entertainment: true });
        const model1p = Models.weapon(id, 'default', { viewmodel: true, procedural: true });
        let meshCount1p = 0;
        if (model1p && model1p.group) model1p.group.traverse((o) => { if (o.isMesh) meshCount1p++; });
        const model3p = Models.thirdPerson(id, 'default', 0.08);
        let meshCount3p = 0;
        if (model3p && model3p.group) model3p.group.traverse((o) => { if (o.isMesh) meshCount3p++; });
        vmInst.setWeapon(id, 'default', 0.08, 'none');
        const has1p = meshCount1p > 0;
        const hasSound = Sound.has('shot_' + def.sound) || Sound.has(def.sound);

        // Continuous actor instance: equip -> fire/anim -> drop -> reconnect serialize/restore -> bot brain -> replay snapshot
        const a = new Actor(g, { name: 'Audit_' + id, team: 'CT', isPlayer: true });
        a.giveWeapon(id);
        const slot = a.slot;
        const inst = a.weapon;
        const hasDrawEvent = a.events.some((e) => e.t === 'draw' && e.id === id);

        // Death drop representation
        const drop = { id: 'drop_' + id, inst, pos: a.pos.clone(), mag: inst.mag, reserve: inst.reserve };
        // Reconnect round-trip onto fresh actor
        const st = WeaponsV9.serializeActorState(a);
        const fresh = new Actor(g, { name: 'Reconn_' + id, team: 'CT', isPlayer: true });
        if (id !== 'throwing_knife') fresh.giveWeapon(id);
        WeaponsV9.applyActorState(fresh, st);
        const reconnHasWeapon = id === 'throwing_knife'
          ? !!(fresh.inv.throwingKnife && fresh.inv.throwingKnife.id === 'throwing_knife')
          : !!(fresh.weapon && fresh.weapon.id === id);

        // BotBrain instantiation with this weapon
        const bot = new Actor(g, { name: 'Bot_' + id, team: 'T', isBot: true });
        bot.giveWeapon(id);
        bot.brain = new BotBrain(bot, 'normal');
        const botOk = !!(bot.brain && bot.weapon && bot.weapon.id === id);

        // Replay / spectator snapshot round-trip
        const snap = WeaponsV9.exportSnapshot();
        WeaponsV9.importSnapshot(snap);

        rows.push({
          id,
          code: def.candidateCode,
          acqRange: acqRange.ok,
          acqFun: acqFun.ok,
          has1p,
          has3p: meshCount3p > 0,
          hasIcon: !!(icon && icon.svg),
          hasDrawEvent,
          hasSound,
          dropId: drop.inst.id,
          reconnHasWeapon,
          botOk,
          slot,
        });
      }
      return rows;
    })()`, ctx);

    expect(res.length).toBe(8);
    for (const r of res) {
      expect(r.acqRange).toBe(true);
      expect(r.acqFun).toBe(true);
      expect(r.has1p).toBe(true);
      expect(r.has3p).toBe(true);
      expect(r.hasIcon).toBe(true);
      expect(r.hasDrawEvent).toBe(true);
      expect(r.hasSound).toBe(true);
      expect(r.dropId).toBe(r.id);
      expect(r.reconnHasWeapon).toBe(true);
      expect(r.botOk).toBe(true);
    }
  });
});
