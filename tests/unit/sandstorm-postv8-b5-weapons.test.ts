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
  };
  const sandbox: any = {
    window: win,
    document: doc,
    navigator: { maxTouchPoints: 0 },
    performance: { now: () => 1000 },
    console,
    Math,
    Date,
    Set,
    Map,
    WeakMap,
    WeakSet,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Float32Array,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    Uint8ClampedArray,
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

describe('SANDSTORM Batch 5 Weapon Candidates Suite (W01–W08)', { timeout: 20_000 }, () => {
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
      globalThis.__Sound = Sound;
      globalThis.__Models = Models;
      globalThis.__ViewModel = ViewModel;
      globalThis.__Actor = Actor;
      globalThis.__BotBrain = BotBrain;
      globalThis.__WEAPONS = WEAPONS;
      globalThis.__ARMORY_WEAPONS = ARMORY_WEAPONS;
      globalThis.__KNIVES = KNIVES;
      globalThis.__WeaponInst = WeaponInst;
    `, ctx);
  }, 60000);

  it('registers all 8 W01–W08 candidates in WEAPONS & WeaponsV9 while keeping ARMORY_WEAPONS=32 and KNIVES=6, with 1P/3P models, icons, and procedural WebAudio sounds', () => {
    const res = vm.runInContext(`(() => {
      const ids = WeaponsV9.IDS;
      const inWeapons = ids.every((id) => !!WEAPONS[id]);
      const allKnockback = ids.every((id) => typeof WEAPONS[id].zombieKnockback === 'number' && WEAPONS[id].zombieKnockback > 0);
      const iconsOk = ids.every((id) => {
        const ic = WeaponsV9.getWeaponIcon(id);
        return !!(ic && ic.svg && ic.svg.includes('<svg') && ic.code && ic.label && ic.killBadge);
      });
      const models1P = {};
      const models3P = {};
      const vmInst = new ViewModel();
      for (const id of ids) {
        const m1 = Models.weapon(id, 'default', { viewmodel: true, procedural: true });
        let meshCount1 = 0;
        m1.group.traverse((o) => { if (o.isMesh) meshCount1++; });
        models1P[id] = meshCount1;

        const m3 = Models.thirdPerson(id, 'default', 0);
        let meshCount3 = 0;
        m3.group.traverse((o) => { if (o.isMesh) meshCount3++; });
        models3P[id] = meshCount3;

        // Verify ViewModel can equip every candidate cleanly without throwing
        vmInst.setWeapon(id, 'default', 0, 'none');
      }
      // Verify 1P optic sight-axis clearance for mk14_dmr & crossbow (zero opaque obstruction through adsAnchor)
      const sightChecks = {};
      for (const oid of ['mk14_dmr', 'crossbow']) {
        const mw = Models.weapon(oid, 'default', { viewmodel: true, procedural: true });
        mw.group.updateMatrixWorld(true);
        const anchor = mw.adsAnchor.position.clone();
        const ray = new THREE.Raycaster(new THREE.Vector3(anchor.x, anchor.y, anchor.z + 0.15), new THREE.Vector3(0, 0, -1), 0.001, 2.0);
        const hits = ray.intersectObject(mw.group, true);
        const opaqueHits = hits.filter((h) => h.object && h.object.material && !h.object.material.transparent);
        const reticleHit = hits.some((h) => h.object && h.object.material && h.object.material.userData && h.object.material.userData.isOpticReticle);
        sightChecks[oid] = { opaqueCount: opaqueHits.length, reticleHit };
      }
      const requiredSounds = [
        'shot_mk14_dmr', 'shot_db_shotgun', 'shot_db_shotgun_double',
        'shot_lever_rifle', 'lever_cycle',
        'shot_mp5sd',
        'shot_riot_pistol', 'shield_block', 'shield_toggle',
        'shot_crossbow', 'bolt_impact',
        'shot_flare_gun', 'flare_burn',
        'shot_throwing_knife', 'knife_stick', 'knife_pickup',
      ];
      const missingSounds = requiredSounds.filter((s) => !Sound.has(s));
      return {
        armoryLen: ARMORY_WEAPONS.length,
        knivesLen: KNIVES.length,
        idsLen: ids.length,
        inWeapons,
        allKnockback,
        iconsOk,
        models1P,
        models3P,
        sightChecks,
        missingSounds,
      };
    })()`, ctx);

    expect(res.armoryLen).toBe(32);
    expect(res.knivesLen).toBe(6);
    expect(res.idsLen).toBe(8);
    expect(res.inWeapons).toBe(true);
    expect(res.allKnockback).toBe(true);
    expect(res.iconsOk).toBe(true);
    expect(res.missingSounds).toEqual([]);
    expect(res.sightChecks.mk14_dmr).toEqual({ opaqueCount: 0, reticleHit: true });
    expect(res.sightChecks.crossbow).toEqual({ opaqueCount: 0, reticleHit: true });
    for (const id of ['mk14_dmr', 'db_shotgun', 'lever_rifle', 'mp5sd', 'riot_shield', 'crossbow', 'flare_gun', 'throwing_knife']) {
      expect(res.models1P[id]).toBeGreaterThan(0);
      expect(res.models3P[id]).toBeGreaterThan(0);
    }
  });

  it('W01: Mk14 EBR 1.6x/4.2x DMR has quantitative Range benchmark vs SCAR-20 & AWP proving genuine mechanical distinction and regular-buy gating', () => {
    const res = vm.runInContext(`(() => {
      WeaponsV9.setRegularBuyEnabled('mk14_dmr', false);
      const beforeBuy = WeaponsV9.isRegularBuyEnabled('mk14_dmr');
      const compBefore = WeaponsV9.isWeaponAllowedInMode('mk14_dmr', 'comp');
      const rangeAllowed = WeaponsV9.isWeaponAllowedInMode('mk14_dmr', 'range');
      const bench = WeaponsV9.compareW01InRange({ autoUnlock: false });
      const unlocked = WeaponsV9.setRegularBuyEnabled('mk14_dmr', true);
      const compAfter = WeaponsV9.isWeaponAllowedInMode('mk14_dmr', 'comp');
      return { beforeBuy, compBefore, rangeAllowed, bench, unlocked, compAfter };
    })()`, ctx);

    expect(res.beforeBuy).toBe(false);
    expect(res.compBefore.ok).toBe(false);
    expect(res.rangeAllowed.ok).toBe(true);
    expect(res.bench.weapons.mk14_dmr.zoomLevels).toEqual([1.6, 4.2]);
    expect(res.bench.weapons.mk14_dmr.fovStages).toEqual([56, 22]);
    expect(res.bench.weapons.mk14_dmr.scopedMoveSpeedU).toBeGreaterThan(res.bench.weapons.scar20.scopedMoveSpeedU);
    expect(res.bench.weapons.mk14_dmr.scopedMoveSpeedU).toBeGreaterThan(res.bench.weapons.awp.scopedMoveSpeedU);
    expect(res.bench.weapons.mk14_dmr.adsTimeSec).toBeLessThan(res.bench.weapons.scar20.adsTimeSec);
    expect(res.bench.distinctions.beyondT03Slider).toBe(true);
    expect(res.bench.distinctions.fireModelDistinct).toBe(true);
    expect(res.bench.verdict).toBe('DISTINCT_ARCHETYPE_KEEP_WEAPON');
    expect(res.unlocked).toBe(true);
    expect(res.compAfter.ok).toBe(true);
  });

  it('W02: Double-Barrel Shotgun supports single-barrel LMB, double-barrel RMB (2 shells), 1-shell fallback, shell-by-shell reload & clean interrupt', () => {
    const res = vm.runInContext(`(() => {
      const firedShots = [];
      const laterQ = [];
      const game = {
        time: 10.0,
        infiniteAmmo: false,
        noFire: false,
        frozen: false,
        mode: { id: 'range' },
        world: {
          unstick() {},
          traceHull: (_x0, y0, _z0, _x1, y1) => (y1 < 0 ? { frac: Math.max(0, y0 / Math.max(1e-4, y0 - y1)), nx: 0, ny: 1, nz: 0, box: { mat: 'sand' } } : { frac: 1, nx: 0, ny: 1, nz: 0 }),
          overlapHull: () => false,
          raycast: () => null,
        },
        map: { inSite: () => null },
        fireBullet(sh, o, d, def, opts) { firedShots.push({ id: def.id, idx: opts.pelletIdx }); },
        weaponFired(a, def) { firedShots.push({ event: 'weaponFired', sound: def.sound }); },
        emitSnd() {},
        playAt() {},
        noise() {},
        later(delay, fn) { laterQ.push({ at: game.time + delay, fn }); },
        resetModel() {},
      };
      const actor = new Actor(game, { name: 'P1', team: 'CT', isPlayer: true });
      actor.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      actor.giveWeapon('db_shotgun');
      game.time += 2.0; // finish draw

      // 1) RMB with 2 shells loaded -> fires BOTH barrels (2 shells consumed, 18 pellets)
      actor.cmd.attack2Pressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attack2Pressed = false;
      const afterDoubleMag = actor.weapon.mag;
      const doublePellets = firedShots.filter((x) => x.id === 'db_shotgun').length;
      const doubleSound = firedShots.find((x) => x.event === 'weaponFired')?.sound;

      // 2) Start shell-by-shell reload -> load 1 shell -> interrupt mid-reload with RMB!
      firedShots.length = 0;
      game.time += 1.0;
      actor.cmd.reload = true;
      actor.updateWeapon(0.016);
      actor.cmd.reload = false;
      const reloadingStarted = actor.reloading;
      const resBefore = actor.weapon.reserve;
      game.time += WEAPONS.db_shotgun.reload + 0.02;
      actor.updateWeapon(0.016); // loads shell #1 (mag=1), continues reloading shell #2
      const midReloadMag = actor.weapon.mag;
      const stillReloadingForShell2 = actor.reloading;

      // Interrupt reload mid-way using RMB when only 1 shell is loaded -> MUST cleanly fall back to 1 barrel!
      actor.cmd.attack2Pressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attack2Pressed = false;
      const afterFallbackMag = actor.weapon.mag;
      const reloadInterrupted = !actor.reloading;
      const fallbackPellets = firedShots.filter((x) => x.id === 'db_shotgun').length;
      const fallbackSound = firedShots.find((x) => x.event === 'weaponFired')?.sound;

      // 3) Reload 1 shell then switch away -> ammo exact, no dup/loss
      game.time += 1.0;
      actor.cmd.reload = true;
      actor.updateWeapon(0.016);
      actor.cmd.reload = false;
      game.time += WEAPONS.db_shotgun.reload + 0.02;
      actor.updateWeapon(0.016); // mag=1
      const beforeSwitchMag = actor.weapon.mag;
      const beforeSwitchRes = actor.weapon.reserve;
      actor.switchTo('knife', true);
      actor.switchTo('primary', true);
      const afterSwitchMag = actor.weapon.mag;
      const afterSwitchRes = actor.weapon.reserve;

      return {
        afterDoubleMag, doublePellets, doubleSound,
        reloadingStarted, resBefore, midReloadMag, stillReloadingForShell2,
        afterFallbackMag, reloadInterrupted, fallbackPellets, fallbackSound,
        beforeSwitchMag, beforeSwitchRes, afterSwitchMag, afterSwitchRes,
      };
    })()`, ctx);

    expect(res.afterDoubleMag).toBe(0);
    expect(res.doublePellets).toBe(18);
    expect(res.doubleSound).toBe('db_shotgun_double');
    expect(res.reloadingStarted).toBe(true);
    expect(res.midReloadMag).toBe(1);
    expect(res.stillReloadingForShell2).toBe(true);
    expect(res.reloadInterrupted).toBe(true);
    expect(res.afterFallbackMag).toBe(0);
    expect(res.fallbackPellets).toBe(9);
    expect(res.fallbackSound).toBe('db_shotgun');
    expect(res.afterSwitchMag).toBe(res.beforeSwitchMag);
    expect(res.afterSwitchRes).toBe(res.beforeSwitchRes);
  });

  it('W03: Lever-Action Rifle strictly enforces post-shot lever cycle; switch/reload/inspect CANNOT skip or reset remaining lever cooldown', () => {
    const res = vm.runInContext(`(() => {
      let shots = 0;
      const game = {
        time: 10.0,
        infiniteAmmo: false,
        noFire: false,
        frozen: false,
        mode: { id: 'range' },
        world: {
          unstick() {},
          traceHull: (_x0, y0, _z0, _x1, y1) => (y1 < 0 ? { frac: Math.max(0, y0 / Math.max(1e-4, y0 - y1)), nx: 0, ny: 1, nz: 0, box: { mat: 'sand' } } : { frac: 1, nx: 0, ny: 1, nz: 0 }),
          overlapHull: () => false,
          raycast: () => null,
        },
        map: { inSite: () => null },
        fireBullet() { shots++; },
        weaponFired() {},
        emitSnd() {},
        playAt() {},
        noise() {},
        later() {},
        resetModel() {},
      };
      const actor = new Actor(game, { name: 'Lever', team: 'T', isPlayer: true });
      actor.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      actor.giveWeapon('lever_rifle');
      game.time += 2.0;

      // Shot #1 -> enters lever cycle (0.72s)
      actor.cmd.attackPressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attackPressed = false;
      const shotsAfter1 = shots;
      const leverAfterShot = actor.weapon.leverCycleLeft;

      // Advance 0.20s -> remaining ~0.52s
      game.time += 0.20;
      actor.updateWeapon(0.20);
      const leverMid = actor.weapon.leverCycleLeft;

      // Attempt exploit #1: switch to knife, wait 3 full seconds, switch back!
      actor.switchTo('knife', true);
      game.time += 3.0;
      actor.updateWeapon(0.1);
      actor.switchTo('primary', true);
      game.time += 0.10; // finish instant draw (0.05s)
      actor.updateWeapon(0.016);
      const leverAfterSwitchBack = actor.weapon.leverCycleLeft;

      // Try firing immediately after switch-back -> MUST BE BLOCKED!
      actor.cmd.attackPressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attackPressed = false;
      const shotsBlockedAfterSwitch = shots;

      // Attempt exploit #2: start reload and try firing to interrupt -> MUST BE BLOCKED!
      actor.cmd.reload = true;
      actor.updateWeapon(0.016);
      actor.cmd.reload = false;
      const leverDuringReload = actor.weapon.leverCycleLeft;
      actor.cmd.attackPressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attackPressed = false;
      const shotsBlockedDuringReload = shots;

      // Cancel reload by switching away & back, then try inspect -> lever still NOT skipped!
      actor.switchTo('knife', true);
      actor.switchTo('primary', true);
      game.time += 0.10;
      actor.cmd.inspect = true;
      actor.updateWeapon(0.016);
      const leverAfterInspect = actor.weapon.leverCycleLeft;

      // Now actually wait out the remaining lever cycle while holding lever_rifle
      game.time += 0.60;
      actor.updateWeapon(0.60);
      const leverDone = actor.weapon.leverCycleLeft;
      game.time += 0.10;
      actor.cmd.attackPressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attackPressed = false;
      const shotsAfterCycleFinished = shots;

      return {
        shotsAfter1, leverAfterShot, leverMid, leverAfterSwitchBack,
        shotsBlockedAfterSwitch, leverDuringReload, shotsBlockedDuringReload,
        leverAfterInspect, leverDone, shotsAfterCycleFinished,
      };
    })()`, ctx);

    expect(res.shotsAfter1).toBe(1);
    expect(res.leverAfterShot).toBeCloseTo(0.72, 2);
    expect(res.leverMid).toBeCloseTo(0.52, 2);
    expect(res.leverAfterSwitchBack).toBeGreaterThan(0.45);
    expect(res.shotsBlockedAfterSwitch).toBe(1);
    expect(res.leverDuringReload).toBeGreaterThan(0.40);
    expect(res.shotsBlockedDuringReload).toBe(1);
    expect(res.leverAfterInspect).toBeGreaterThan(0.40);
    expect(res.leverDone).toBe(0);
    expect(res.shotsAfterCycleFinished).toBe(2);
  });

  it('W04: MP5-SD suppressed SMG has 12m soundRadiusM vs standard SMG 32m, uniformly respected by BotBrain hearing across players & bots', () => {
    const res = vm.runInContext(`(() => {
      const game = { time: 5.0, mode: { id: 'comp' }, actors: [] };
      const listener = new Actor(game, { name: 'BotEar', team: 'CT', isBot: true });
      listener.alive = true;
      listener.pos.set(0, 0, 0);
      const brain = new BotBrain(listener, game, 'cosmic'); // hear = 1.1
      listener.brain = brain;

      const playerShooter = { id: 900, team: 'T', alive: true, isPlayer: true, pos: new THREE.Vector3(20, 0, 0) };
      const botShooter = { id: 901, team: 'T', alive: true, isBot: true, pos: new THREE.Vector3(20, 0, 0) };

      const rMp5 = WeaponsV9.getSoundRadius('mp5sd');
      const rMp9 = WeaponsV9.getSoundRadius('mp9');

      // At 20m: MP5-SD eff radius = 12 * 1.1 = 13.2m (NOT heard); MP9 eff radius = 32 * 1.1 = 35.2m (HEARD!)
      const hearPlayerMp5At20 = brain.hearShot(playerShooter, playerShooter.pos, WEAPONS.mp5sd);
      const hearBotMp5At20 = brain.hearShot(botShooter, botShooter.pos, WEAPONS.mp5sd);
      const hearPlayerMp9At20 = brain.hearShot(playerShooter, playerShooter.pos, WEAPONS.mp9);
      const hearBotMp9At20 = brain.hearShot(botShooter, botShooter.pos, WEAPONS.mp9);

      // At 10m: MP5-SD IS heard (< 13.2m)
      const closePos = new THREE.Vector3(10, 0, 0);
      const hearPlayerMp5At10 = brain.hearShot(playerShooter, closePos, WEAPONS.mp5sd);

      return {
        rMp5, rMp9,
        suppressedFlag: !!WEAPONS.mp5sd.suppressed,
        muzzleScale: WEAPONS.mp5sd.muzzleFlashScale,
        hearPlayerMp5At20, hearBotMp5At20,
        hearPlayerMp9At20, hearBotMp9At20,
        hearPlayerMp5At10,
      };
    })()`, ctx);

    expect(res.rMp5).toBe(12);
    expect(res.rMp9).toBe(32);
    expect(res.suppressedFlag).toBe(true);
    expect(res.muzzleScale).toBeLessThan(0.5);
    expect(res.hearPlayerMp5At20).toBe(false);
    expect(res.hearBotMp5At20).toBe(false);
    expect(res.hearPlayerMp9At20).toBe(true);
    expect(res.hearBotMp9At20).toBe(true);
    expect(res.hearPlayerMp5At10).toBe(true);
  });

  it('W05: Tactical Riot Shield blocks frontal 58-deg arc, takes full flank/rear damage, applies 0.72x move speed cost, and exposes distinct 1P & 3P/spectator poses', () => {
    const res = vm.runInContext(`(() => {
      const game = {
        time: 10.0,
        infiniteAmmo: false,
        noFire: false,
        frozen: false,
        mode: { id: 'tdm' },
        world: {
          unstick() {},
          traceHull: (_x0, y0, _z0, _x1, y1) => (y1 < 0 ? { frac: Math.max(0, y0 / Math.max(1e-4, y0 - y1)), nx: 0, ny: 1, nz: 0, box: { mat: 'sand' } } : { frac: 1, nx: 0, ny: 1, nz: 0 }),
          overlapHull: () => false,
          raycast: () => null,
        },
        map: { inSite: () => null },
        fireBullet() {},
        weaponFired() {},
        emitSnd() {},
        playAt() {},
        noise() {},
        later() {},
        resetModel() {},
      };
      const actor = new Actor(game, { name: 'ShieldGuy', team: 'CT', isPlayer: true });
      actor.spawnAt(new THREE.Vector3(0, 0, 0), 0); // facing -Z
      actor.giveWeapon('riot_shield');
      game.time += 2.0;

      // Stowed initially
      const stowedBlock = WeaponsV9.evaluateShieldBlock(actor, { attackerPos: { x: 0, y: 1, z: -10 } });

      // Raise shield via RMB
      actor.cmd.attack2Pressed = true;
      actor.updateWeapon(0.016);
      actor.cmd.attack2Pressed = false;
      const isRaised = actor.shieldRaised;

      // Frontal shot (0 deg, directly at -Z): blocked!
      const frontHit = WeaponsV9.evaluateShieldBlock(actor, { attackerPos: { x: 0, y: 1, z: -10 } });
      // Edge inside arc (40 deg): blocked!
      const ang40 = 40 * Math.PI / 180;
      const edgeInHit = WeaponsV9.evaluateShieldBlock(actor, { incomingFromDir: { x: Math.sin(ang40), y: 0, z: -Math.cos(ang40) } });
      // Flank shot (75 deg > 58 deg): NOT blocked!
      const ang75 = 75 * Math.PI / 180;
      const flankHit = WeaponsV9.evaluateShieldBlock(actor, { incomingFromDir: { x: Math.sin(ang75), y: 0, z: -Math.cos(ang75) } });
      // Rear shot (+Z): NOT blocked!
      const rearHit = WeaponsV9.evaluateShieldBlock(actor, { attackerPos: { x: 0, y: 1, z: 10 } });

      // Movement speed penalty while raised vs stowed
      actor.vel.set(0, 0, 0);
      actor.cmd.fwd = 1;
      for (let i = 0; i < 60; i++) actor.simulate(1 / 64);
      const speedRaised = actor.hspeed();

      actor.setShieldRaised(false);
      actor.vel.set(0, 0, 0);
      for (let i = 0; i < 60; i++) actor.simulate(1 / 64);
      const speedStowed = actor.hspeed();

      // 3P Humanoid spectator pose clearly differs between raised & stowed
      const hum = new Models.Humanoid('CT', { procedural: true });
      hum.setWeapon('riot_shield');
      for (let i = 0; i < 40; i++) hum.update(0.02, { shieldRaised: true, sh: 1 });
      const tpRaisedPos = hum.gunMount.position.clone();
      const tpRaisedRotY = hum.gunMount.rotation.y;
      const tpRaisedState = hum._shieldPoseState;

      for (let i = 0; i < 40; i++) hum.update(0.02, { shieldRaised: false, sh: 0 });
      const tpStowedPos = hum.gunMount.position.clone();
      const tpStowedRotY = hum.gunMount.rotation.y;
      const tpStowedState = hum._shieldPoseState;

      // 1P ViewModel shield raised vs stowed stance check
      const vmInst = new ViewModel();
      vmInst.setWeapon('riot_shield', 'default', 0, 'none');
      actor.setShieldRaised(true);
      for (let i = 0; i < 30; i++) vmInst.update(0.02, actor, new THREE.Quaternion(), 0, 0, 1);
      const vmRaisedState = vmInst._vmShieldState;
      const vmRaisedPos = vmInst.cur.shieldBody.position.clone();
      actor.setShieldRaised(false);
      for (let i = 0; i < 30; i++) vmInst.update(0.02, actor, new THREE.Quaternion(), 0, 0, 1);
      const vmStowedState = vmInst._vmShieldState;
      const vmStowedPos = vmInst.cur.shieldBody.position.clone();

      // Serialization for reconnect/spectator
      actor.setShieldRaised(true);
      const ser = WeaponsV9.serializeActorState(actor);
      const rankedGate = WeaponsV9.isWeaponAllowedInMode('riot_shield', 'comp');

      return {
        stowedBlock, isRaised, frontHit, edgeInHit, flankHit, rearHit,
        speedRaised, speedStowed, speedRatio: speedRaised / Math.max(0.001, speedStowed),
        tpDeltaDist: tpRaisedPos.distanceTo(tpStowedPos),
        tpDeltaRotY: Math.abs(tpRaisedRotY - tpStowedRotY),
        tpRaisedState, tpStowedState,
        vmRaisedState, vmStowedState,
        vmDeltaDist: vmRaisedPos.distanceTo(vmStowedPos),
        ser, rankedGate,
      };
    })()`, ctx);

    expect(res.stowedBlock.blocked).toBe(false);
    expect(res.isRaised).toBe(true);
    expect(res.frontHit.blocked).toBe(true);
    expect(res.frontHit.damageMul).toBe(0);
    expect(res.edgeInHit.blocked).toBe(true);
    expect(res.flankHit.blocked).toBe(false);
    expect(res.flankHit.damageMul).toBe(1);
    expect(res.rearHit.blocked).toBe(false);
    expect(res.rearHit.zone).toBe('rear');
    expect(res.speedRatio).toBeCloseTo(0.72, 1);
    expect(res.tpDeltaDist).toBeGreaterThan(0.15);
    expect(res.tpDeltaRotY).toBeGreaterThan(0.4);
    expect(res.tpRaisedState).toBe('raised');
    expect(res.tpStowedState).toBe('stowed');
    expect(res.vmRaisedState).toBe('raised');
    expect(res.vmStowedState).toBe('stowed');
    expect(res.vmDeltaDist).toBeGreaterThan(0.1);
    expect(res.ser.sh).toBe(1);
    expect(res.rankedGate.ok).toBe(false);
  });

  it('W06: Crossbow bolt simulates real 68m/s flight + 9.8m/s² gravity drop, respects wall occlusion, and strictly deduplicates boltId damage settlement', () => {
    const res = vm.runInContext(`(() => {
      const bm = WeaponsV9.createBoltManager();
      // 1) Gravity drop over 0.5s flight (~0.5 * 9.8 * 0.25 = ~1.225m drop)
      const b1 = bm.spawnBolt({
        boltId: 'bolt_grav',
        ownerId: 1,
        team: 'CT',
        origin: { x: 0, y: 10, z: 0 },
        dir: { x: 0, y: 0, z: -1 },
      });
      for (let i = 0; i < 50; i++) bm.step(0.01, {});
      const dropY = 10 - b1.pos.y;
      const distZ = -b1.pos.z;

      // 2) Wall occlusion: wall at z=-5 blocks bolt before actor at z=-10
      const enemyBehindWall = { id: 2, team: 'T', alive: true, pos: { x: 0, y: 0.5, z: -10 }, ducked: false };
      let wallOccludedHits = 0;
      let worldHits = 0;
      bm.spawnBolt({
        boltId: 'bolt_wall',
        ownerId: 1,
        team: 'CT',
        origin: { x: 0, y: 1.5, z: 0 },
        dir: { x: 0, y: 0, z: -1 },
      });
      for (let i = 0; i < 30; i++) {
        const r = bm.step(0.01, {
          actors: [enemyBehindWall],
          worldRaycast: (orig, dir, len) => {
            if (orig.z >= -5 && orig.z + dir.z * len <= -5) {
              const t = (-5 - orig.z) / dir.z;
              return { hit: true, t, point: { x: orig.x, y: orig.y, z: -5 } };
            }
            return null;
          },
        });
        wallOccludedHits += r.hits.length;
        worldHits += r.worldHits.length;
      }

      // 3) Single-hit boltId deduplication across latency/replay re-import
      const clearTarget = { id: 3, team: 'T', alive: true, pos: { x: 0, y: 0.5, z: -4 }, ducked: false };
      bm.spawnBolt({
        boltId: 'bolt_dedup_1',
        ownerId: 1,
        team: 'CT',
        origin: { x: 0, y: 1.5, z: 0 },
        dir: { x: 0, y: 0, z: -1 },
      });
      let firstHits = 0;
      for (let i = 0; i < 15; i++) {
        firstHits += bm.step(0.01, { actors: [clearTarget] }).hits.length;
      }
      const canSettleAgain = bm.canSettleBoltHit('bolt_dedup_1');
      // Simulate replay/reconnect re-spawning same boltId -> MUST NOT double settle!
      bm.spawnBolt({
        boltId: 'bolt_dedup_1',
        ownerId: 1,
        team: 'CT',
        origin: { x: 0, y: 1.5, z: 0 },
        dir: { x: 0, y: 0, z: -1 },
      });
      let dupHits = 0;
      for (let i = 0; i < 15; i++) {
        dupHits += bm.step(0.01, { actors: [clearTarget] }).hits.length;
      }

      return { dropY, distZ, wallOccludedHits, worldHits, firstHits, canSettleAgain, dupHits };
    })()`, ctx);

    expect(res.distZ).toBeCloseTo(34, 0);
    expect(res.dropY).toBeGreaterThan(1.0);
    expect(res.dropY).toBeLessThan(1.5);
    expect(res.wallOccludedHits).toBe(0);
    expect(res.worldHits).toBe(1);
    expect(res.firstHits).toBe(1);
    expect(res.canSettleAgain).toBe(false);
    expect(res.dupHits).toBe(0);
  });

  it('W07: Signal Flare Gun enforces entertainment-only gating, cooldown, team ownership, supply crate spawn on valid open sky, and safe refund on invalid/ceiling-blocked landing', () => {
    const res = vm.runInContext(`(() => {
      const fm = WeaponsV9.createFlareManager();
      const rankedBlocked = fm.fireFlare({ ownerId: 1, team: 'CT', modeId: 'comp', now: 10, origin: { x: 0, y: 1.5, z: 0 }, dir: { x: 0, y: 0.3, z: -1 } });

      // Valid entertainment supply flare on open sky
      const okFire = fm.fireFlare({ ownerId: 1, team: 'CT', flareMode: 'supply', modeId: 'heist', now: 10, origin: { x: 0, y: 1.5, z: 0 }, dir: { x: 0, y: 0.2, z: -1 } });
      // Cooldown prevents immediate second fire
      const cdBlocked = fm.fireFlare({ ownerId: 1, team: 'CT', flareMode: 'mark', modeId: 'heist', now: 12, origin: { x: 0, y: 1.5, z: 0 }, dir: { x: 0, y: 0.2, z: -1 } });

      let landedZone = null;
      let spawnedCrate = null;
      for (let i = 0; i < 120; i++) {
        const st = fm.step(0.05, { now: 10 + i * 0.05, checkOpenSky: () => true, checkBounds: () => true });
        if (st.landed.length) landedZone = st.landed[0];
        if (st.cratesSpawned.length) spawnedCrate = st.cratesSpawned[0];
      }

      // Invalid landing: ceiling blocked indoors -> NO stuck crate & cooldown refunded!
      const okIndoor = fm.fireFlare({ ownerId: 2, team: 'T', flareMode: 'supply', modeId: 'range', now: 50, origin: { x: 5, y: 1.5, z: 0 }, dir: { x: 0, y: 0.1, z: -1 } });
      let invalidEv = null;
      let indoorCrates = 0;
      for (let i = 0; i < 120; i++) {
        const st = fm.step(0.05, { now: 50 + i * 0.05, checkOpenSky: () => false, checkBounds: () => true });
        if (st.invalid.length) invalidEv = st.invalid[0];
        indoorCrates += st.cratesSpawned.length;
      }
      const cdAfterRefund = fm.getCooldownRemaining(2, 55);

      return { rankedBlocked, okFire, cdBlocked, landedZone, spawnedCrate, okIndoor, invalidEv, indoorCrates, cdAfterRefund };
    })()`, ctx);

    expect(res.rankedBlocked.ok).toBe(false);
    expect(res.rankedBlocked.reason).toBe('entertainment_only_blocked_in_ranked');
    expect(res.okFire.ok).toBe(true);
    expect(res.cdBlocked.ok).toBe(false);
    expect(res.cdBlocked.reason).toBe('cooldown');
    expect(res.landedZone).toBeTruthy();
    expect(res.landedZone.visibleRadiusM).toBe(28);
    expect(res.landedZone.team).toBe('CT');
    expect(res.spawnedCrate).toBeTruthy();
    expect(res.spawnedCrate.ownerId).toBe(1);
    expect(res.spawnedCrate.team).toBe('CT');
    expect(res.okIndoor.ok).toBe(true);
    expect(res.invalidEv).toBeTruthy();
    expect(res.invalidEv.reason).toBe('ceiling_blocked');
    expect(res.invalidEv.cooldownRefunded).toBe(true);
    expect(res.indoorCrates).toBe(0);
    expect(res.cdAfterRefund).toBe(0);
  });

  it('W08: Throwing Knife uses dedicated throwing_knife kill badge (never map trap), sticks on miss/kill, recovers AT MOST ONCE per knifeId, and blocks reconnect duplication', () => {
    const res = vm.runInContext(`(() => {
      const km = WeaponsV9.createThrowingKnifeManager();
      const enemy = { id: 20, team: 'T', alive: true, pos: { x: 0, y: 0.5, z: -5 }, ducked: false };
      km.throwKnife({
        knifeId: 'tk_kill_1',
        ownerId: 10,
        team: 'CT',
        origin: { x: 0, y: 1.5, z: 0 },
        dir: { x: 0, y: 0, z: -1 },
      });
      let killEv = null;
      let stuckEv = null;
      for (let i = 0; i < 40; i++) {
        const st = km.step(0.01, { actors: [enemy] });
        if (st.hits.length) killEv = st.hits[0];
        if (st.stuckEvents.length) stuckEv = st.stuckEvents[0];
      }

      // Two players touch the same stuck knife simultaneously -> ONLY first recovers!
      const p1 = { id: 10, alive: true, pos: { x: 0, y: 0.5, z: -5 }, inv: { throwingKnife: { id: 'throwing_knife', mag: 0, reserve: 0 } } };
      const p2 = { id: 11, alive: true, pos: { x: 0, y: 0.5, z: -5 }, inv: { throwingKnife: { id: 'throwing_knife', mag: 0, reserve: 0 } } };
      const rec1 = km.tryRecoverKnife('tk_kill_1', p1);
      const rec2 = km.tryRecoverKnife('tk_kill_1', p2);

      // Simulate reconnect receiving stale snapshot that still listed tk_kill_1 as stuck -> MUST NOT duplicate!
      const snap = km.exportSnapshot();
      const staleSnap = {
        seq: snap.seq,
        stuck: [{ knifeId: 'tk_kill_1', pos: { x: 0, y: 0.5, z: -5 }, ownerId: 10, recovered: false }],
        recoveredKnives: snap.recoveredKnives,
      };
      const kmReconn = WeaponsV9.createThrowingKnifeManager();
      kmReconn.importSnapshot(staleSnap);
      const stuckAfterReconn = kmReconn.getStuckKnives().length;
      const recAfterReconn = kmReconn.tryRecoverKnife('tk_kill_1', p2);

      return {
        killEv,
        stuckEv,
        rec1,
        rec2,
        p1Total: p1.inv.throwingKnife.mag + p1.inv.throwingKnife.reserve,
        p2Total: p2.inv.throwingKnife.mag + p2.inv.throwingKnife.reserve,
        stuckAfterReconn,
        recAfterReconn,
      };
    })()`, ctx);

    expect(res.killEv).toBeTruthy();
    expect(res.killEv.killBadge).toBe('throwing_knife');
    expect(res.killEv.killBadgeLabel).toBe('飞刀绝杀');
    expect(res.killEv.isMapTrap).toBe(false);
    expect(res.stuckEv).toBeTruthy();
    expect(res.rec1.ok).toBe(true);
    expect(res.rec2.ok).toBe(false);
    expect(res.rec2.reason).toBe('already_recovered');
    expect(res.p1Total).toBe(1);
    expect(res.p2Total).toBe(0);
    expect(res.stuckAfterReconn).toBe(0);
    expect(res.recAfterReconn.ok).toBe(false);
  });
});
