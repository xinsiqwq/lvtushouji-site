// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeAudioCtx() {
  const createdSources: any[] = [];
  const createdOscs: any[] = [];
  const mkParam = (v = 0) => ({
    value: v,
    ramps: [] as any[],
    setValueAtTime(val: number) { this.value = val; },
    linearRampToValueAtTime(val: number, t: number) { this.value = val; this.ramps.push({ val, t }); },
    setTargetAtTime(val: number, t: number) { this.ramps.push({ target: val, t }); },
    cancelScheduledValues: () => {},
    cancelAndHoldAtTime: () => {},
  });
  const mkNode = () => ({
    connect: () => {},
    disconnect: () => {},
    gain: mkParam(1),
    frequency: mkParam(20000),
    Q: mkParam(1),
  });
  return {
    createdSources,
    createdOscs,
    ctx: {
      state: 'running',
      sampleRate: 44100,
      currentTime: 10,
      destination: {},
      listener: { setPosition: () => {}, setOrientation: () => {} },
      createBuffer: (ch: number, len: number, sr: number) => {
        const arr = new Float32Array(len);
        return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: () => arr, copyToChannel: (d: Float32Array) => arr.set(d) };
      },
      createBufferSource: () => {
        const s = {
          buffer: null,
          playbackRate: mkParam(1),
          loop: false,
          onended: null as any,
          stopped: false,
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => { s.stopped = true; if (typeof s.onended === 'function') s.onended(); },
        };
        createdSources.push(s);
        return s;
      },
      createGain: mkNode,
      createBiquadFilter: mkNode,
      createDynamicsCompressor: () => ({ ...mkNode(), threshold: mkParam(), knee: mkParam(), ratio: mkParam(), attack: mkParam(), release: mkParam() }),
      createConvolver: () => ({ connect: () => {}, disconnect: () => {}, buffer: null }),
      createPanner: () => ({ ...mkNode(), panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 10000, setPosition: () => {} }),
      createOscillator: () => {
        const osc = {
          ...mkNode(),
          type: 'sine',
          started: false,
          stopped: false,
          onended: null as any,
          start() { osc.started = true; },
          stop() { osc.stopped = true; if (typeof osc.onended === 'function') osc.onended(); },
        };
        createdOscs.push(osc);
        return osc;
      },
      resume: async () => {},
    },
  };
}

function makeFakeCanvas(width = 320, height = 180) {
  const ops: string[] = [];
  const ctx2d = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    clearRect: () => ops.push('clearRect'),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    fillRect: () => ops.push('fillRect'),
    strokeRect: () => ops.push('strokeRect'),
    beginPath: () => ops.push('beginPath'),
    rect: () => ops.push('rect'),
    arc: () => ops.push('arc'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    fillText: (t: string) => ops.push(`fillText:${t}`),
  };
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: (kind: string) => (kind === '2d' ? ctx2d : null),
    ops,
  };
}

function makeSandbox() {
  const storage = new Map<string, string>();
  const docListeners = new Map<string, Array<(e?: any) => void>>();
  const winListeners = new Map<string, Array<(e?: any) => void>>();
  let perfNow = 1000;
  const doc: any = {
    hidden: false,
    body: { classList: { add: () => {}, remove: () => {}, toggle: () => {} } },
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
    getElementById: () => null,
    addEventListener: (ev: string, fn: (e?: any) => void) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev)!.push(fn);
    },
  };
  const audioFake = makeFakeAudioCtx();
  const win: any = {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    document: doc,
    AudioContext: function () { return audioFake.ctx; },
    addEventListener: (ev: string, fn: (e?: any) => void) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev)!.push(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  };
  const sandbox: any = {
    window: win,
    innerWidth: 1920,
    innerHeight: 1080,
    document: doc,
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
      clear: () => storage.clear(),
    },
    navigator: { maxTouchPoints: 0 },
    performance: { now: () => perfNow },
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
    JSON,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    queueMicrotask,
  };
  sandbox.globalThis = sandbox;
  return {
    sandbox,
    ctx: vm.createContext(sandbox),
    storage,
    audioFake,
    setNow(ms: number) { perfNow = ms; },
    emitDoc(ev: string, payload?: any) {
      for (const fn of docListeners.get(ev) || []) fn(payload);
    },
    emitWin(ev: string, payload?: any) {
      for (const fn of winListeners.get(ev) || []) fn(payload);
    },
  };
}

describe('SANDSTORM Post-V8 Batch 2 — Settings, T02 Counter-Strafe, T03 Optics, F01 Weapon/Audio Feel', () => {
  let ctx: vm.Context;
  let sandbox: any;
  let storage: Map<string, string>;
  let audioFake: ReturnType<typeof makeFakeAudioCtx>;
  let emitDoc: (ev: string, payload?: any) => void;
  let emitWin: (ev: string, payload?: any) => void;
  let setNow: (ms: number) => void;

  beforeAll(() => {
    const made = makeSandbox();
    ctx = made.ctx;
    sandbox = made.sandbox;
    storage = made.storage;
    audioFake = made.audioFake;
    emitDoc = made.emitDoc;
    emitWin = made.emitWin;
    setNow = made.setNow;

    const threeSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'lib/three.min.js'), 'utf8');
    vm.runInContext(threeSrc, ctx, { filename: 'three.min.js' });
    for (const file of [
      'js/core.js',
      'js/weapons.js',
      'js/optics.js',
      'js/training-counterstrafe.js',
      'js/audio.js',
      'js/viewmodel.js',
    ]) {
      const code = fs.readFileSync(path.join(SANDSTORM_DIR, file), 'utf8');
      vm.runInContext(code, ctx, { filename: file });
    }
    vm.runInContext(`
      globalThis.__Settings = Settings;
      globalThis.__Optics = Optics;
      globalThis.__CounterStrafeDrill = window.CounterStrafeDrill;
      globalThis.__Sound = Sound;
      globalThis.__ViewModel = ViewModel;
      globalThis.__WEAPONS = WEAPONS;
    `, ctx);
    sandbox.__Sound.init();
  }, 60000);

  it('Settings: migrates legacy zoomSens/tinnitusOff/v8ReducedMotion cleanly, clamps invalid values, and preserves progression on reset', () => {
    storage.set('sandstorm_fps_settings_v1', JSON.stringify({
      zoomSens: 0.72,
      tinnitusOff: true,
      v8ReducedMotion: true,
      skins: { ak47: 'asiimov' },
      stattrak: { ak47: 42 },
      pickupEquipMode: 'invalid_mode',
      bombRingHud: false,
    }));
    const res = vm.runInContext(`(() => {
      Settings.load();
      const afterLoad = {
        pickupEquipMode: Settings.data.pickupEquipMode,
        bombRingHud: Settings.data.bombRingHud,
        tinnitus: Settings.data.tinnitus,
        tinnitusOff: Settings.data.tinnitusOff,
        reducedMotion: Settings.data.reducedMotion,
        v8ReducedMotion: Settings.data.v8ReducedMotion,
        sniper1Sens: Settings.data.opticProfiles.sniper1.sens,
        sniper2Sens: Settings.data.opticProfiles.sniper2.sens,
        reddotSens: Settings.data.opticProfiles.reddot.sens,
        holoSens: Settings.data.opticProfiles.holo.sens,
        akSkin: Settings.data.skins.ak47,
        akSt: Settings.data.stattrak.ak47,
      };
      Settings.setOpticProfile('sniper2', { color: '#00FFaa', centerDot: false, lineWidth: 99, sens: 0.01 });
      const clamped = Settings.getOpticProfile('sniper2');
      Settings.resetOpticProfiles('sniper2');
      const resetSlot = Settings.getOpticProfile('sniper2');
      Settings.data.pickupEquipMode = 'primary_only';
      Settings.data.tinnitus = true;
      Settings.data.reducedMotion = false;
      Settings.save();
      const afterSave = {
        pickupEquipMode: Settings.data.pickupEquipMode,
        tinnitus: Settings.data.tinnitus,
        tinnitusOff: Settings.data.tinnitusOff,
        reducedMotion: Settings.data.reducedMotion,
        v8ReducedMotion: Settings.data.v8ReducedMotion,
      };
      Settings.reset();
      const afterReset = {
        pickupEquipMode: Settings.data.pickupEquipMode,
        bombRingHud: Settings.data.bombRingHud,
        tinnitus: Settings.data.tinnitus,
        reducedMotion: Settings.data.reducedMotion,
        akSkin: Settings.data.skins.ak47,
        akSt: Settings.data.stattrak.ak47,
      };
      return { afterLoad, clamped, resetSlot, afterSave, afterReset };
    })()`, ctx);

    expect(res.afterLoad.pickupEquipMode).toBe('always_equip');
    expect(res.afterLoad.bombRingHud).toBe(false);
    expect(res.afterLoad.tinnitus).toBe(false);
    expect(res.afterLoad.tinnitusOff).toBe(true);
    expect(res.afterLoad.reducedMotion).toBe(true);
    expect(res.afterLoad.v8ReducedMotion).toBe(true);
    expect(res.afterLoad.sniper1Sens).toBe(0.72);
    expect(res.afterLoad.sniper2Sens).toBe(0.72);
    expect(res.afterLoad.reddotSens).toBe(0.72);
    expect(res.afterLoad.holoSens).toBe(0.72);
    expect(res.afterLoad.akSkin).toBe('asiimov');
    expect(res.afterLoad.akSt).toBe(42);

    expect(res.clamped).toEqual({ color: '#00ffaa', centerDot: false, lineWidth: 3, sens: 0.2 });
    expect(res.resetSlot).toEqual({ color: '#ff4838', centerDot: true, lineWidth: 1, sens: 1 });

    expect(res.afterSave).toEqual({
      pickupEquipMode: 'primary_only',
      tinnitus: true,
      tinnitusOff: false,
      reducedMotion: false,
      v8ReducedMotion: false,
    });
    expect(res.afterReset.pickupEquipMode).toBe('always_equip');
    expect(res.afterReset.bombRingHud).toBe(true);
    expect(res.afterReset.tinnitus).toBe(true);
    expect(res.afterReset.reducedMotion).toBe(false);
    expect(res.afterReset.akSkin).toBe('asiimov');
    expect(res.afterReset.akSt).toBe(42);
  });

  it('T02: CounterStrafeDrill enforces range-only mode, classifies all 5 shot states against weapon threshold, and outputs 10-shot summary', () => {
    const res = vm.runInContext(`(() => {
      const D = window.CounterStrafeDrill;
      const compStart = D.start({ modeId: 'comp', weapon: WEAPONS.ak47, nowMs: 0 });
      const rangeStart = D.start({ modeId: 'range', weapon: WEAPONS.ak47, nowMs: 100 });
      const akThresh = D.getAccurateSpeedThreshold(WEAPONS.ak47);
      const mp9Thresh = D.getAccurateSpeedThreshold(WEAPONS.mp9);

      // Shot 1: clean counter-strafe (hold A -> release A -> press D -> fire 90ms later at speed 0.2)
      D.onMoveInput({ key: 'KeyA', pressed: true, timestampMs: 200 });
      D.onMoveInput({ key: 'KeyA', pressed: false, timestampMs: 360 });
      D.onMoveInput({ key: 'KeyD', pressed: true, timestampMs: 380 });
      const s1 = D.onShot({ weapon: WEAPONS.ak47, speed: 0.2, grounded: true, crouching: false, spread: 1.2, hit: true, headshot: true, timestampMs: 470 });
      D.onMoveInput({ key: 'KeyD', pressed: false, timestampMs: 490 });

      // Shot 2: premature moving shot (speed > akThresh)
      D.onMoveInput({ key: 'KeyD', pressed: true, timestampMs: 600 });
      D.onMoveInput({ key: 'KeyA', pressed: true, timestampMs: 700 });
      const s2 = D.onShot({ weapon: WEAPONS.ak47, speed: akThresh + 1.4, grounded: true, crouching: false, spread: 18.5, hit: false, timestampMs: 730 });

      // Shot 3: airborne shot
      const s3 = D.onShot({ weapon: WEAPONS.ak47, speed: 0.1, grounded: false, crouching: false, spread: 42.0, hit: false, timestampMs: 1200 });

      // Shot 4: crouch shot
      const s4 = D.onShot({ weapon: WEAPONS.ak47, speed: 0.4, grounded: true, crouching: true, spread: 0.9, hit: true, headshot: false, timestampMs: 2500 });

      // Shot 5: standing shot (no recent move release / counter input)
      const s5 = D.onShot({ weapon: WEAPONS.ak47, speed: 0.0, grounded: true, crouching: false, spread: 1.1, hit: true, headshot: false, timestampMs: 4200 });

      // Shots 6..10: complete 10-shot drill
      let lastRes = null;
      for (let i = 6; i <= 10; i++) {
        const baseT = 5000 + i * 1000;
        D.onMoveInput({ key: 'KeyA', pressed: true, timestampMs: baseT });
        D.onMoveInput({ key: 'KeyA', pressed: false, timestampMs: baseT + 120 });
        D.onMoveInput({ key: 'KeyD', pressed: true, timestampMs: baseT + 140 });
        lastRes = D.onShot({ weapon: WEAPONS.ak47, speed: 0.15, grounded: true, crouching: false, spread: 1.0, hit: true, headshot: i === 10, timestampMs: baseT + 220 });
      }
      // Shot 11 after completion must be ignored
      const s11 = D.onShot({ weapon: WEAPONS.ak47, speed: 0, grounded: true, crouching: false, spread: 1, hit: true, timestampMs: 20000 });
      const summary = D.getSummary();
      const resetRes = D.reset({ nowMs: 25000 });
      return {
        compStartOk: compStart.ok,
        rangeStartOk: rangeStart.ok,
        akThresh,
        mp9Thresh,
        s1: s1.shot,
        s2: s2.shot,
        s3: s3.shot,
        s4: s4.shot,
        s5: s5.shot,
        completed: lastRes.completed,
        s11,
        summary,
        resetShots: resetRes.summary.shots,
        resetActive: D.isActive(),
      };
    })()`, ctx);

    expect(res.compStartOk).toBe(false);
    expect(res.rangeStartOk).toBe(true);
    expect(res.mp9Thresh).toBeGreaterThan(res.akThresh);
    expect(res.s1.state).toBe('counter_strafe');
    expect(res.s1.isPremature).toBe(false);
    expect(res.s1.intervalMs).toBe(90);
    expect(res.s2.state).toBe('moving');
    expect(res.s2.isPremature).toBe(true);
    expect(res.s3.state).toBe('airborne');
    expect(res.s3.isPremature).toBe(true);
    expect(res.s4.state).toBe('crouch');
    expect(res.s4.isPremature).toBe(false);
    expect(res.s5.state).toBe('standing');
    expect(res.s5.isPremature).toBe(false);
    expect(res.completed).toBe(true);
    expect(res.s11).toBeNull();
    expect(res.summary.shots).toBe(10);
    expect(res.summary.prematureCount).toBe(2);
    expect(res.summary.hitRate).toBe(80);
    expect(res.summary.records.length).toBe(10);
    expect(res.summary.competitiveTracked).toBe(false);
    expect(res.resetShots).toBe(0);
    expect(res.resetActive).toBe(true);
  });

  it('T03: Optics distinguishes 4 independent slots, applies per-slot sensitivity & reticle uniforms, and renders near/far preview with zero ballistic offset', () => {
    const cNearR = makeFakeCanvas(320, 180);
    const cFarL = makeFakeCanvas(640, 360);
    sandbox.__cNearR = cNearR;
    sandbox.__cFarL = cFarL;

    const res = vm.runInContext(`(() => {
      Settings.resetOpticProfiles();
      Settings.setOpticProfile('reddot', { color: '#22ff66', centerDot: true, lineWidth: 1.5, sens: 0.85 });
      Settings.setOpticProfile('holo', { color: '#00ddff', centerDot: false, lineWidth: 2.0, sens: 1.15 });
      Settings.setOpticProfile('sniper1', { color: '#ffee66', centerDot: true, lineWidth: 1.2, sens: 0.65 });
      Settings.setOpticProfile('sniper2', { color: '#ff3344', centerDot: false, lineWidth: 0.75, sens: 0.42 });

      const slots = {
        aug: Optics.resolveOpticSlot('aug', 1),
        sg553: Optics.resolveOpticSlot('sg553', 1),
        p90: Optics.resolveOpticSlot('p90', 1),
        vector: Optics.resolveOpticSlot('vector', 1),
        awp1: Optics.resolveOpticSlot('awp', 1),
        awp2: Optics.resolveOpticSlot('awp', 2),
        ak: Optics.resolveOpticSlot('ak47', 1),
      };
      const sens = {
        aug: Optics.getSensitivity('aug', 1),
        p90: Optics.getSensitivity('p90', 1),
        awp1: Optics.getSensitivity('awp', 1),
        awp2: Optics.getSensitivity('awp', 2),
      };
      const holoBuild = Optics.buildHoloOptic({});
      const holoBefore = {
        lw: holoBuild.reticleMat.uniforms.uLineWidth.value,
        dot: holoBuild.reticleMat.uniforms.uCenterDot.value,
        hex: '#' + holoBuild.reticleMat.uniforms.uColor.value.getHexString(),
      };
      Settings.setOpticProfile('holo', { color: '#ff00aa', centerDot: true, lineWidth: 2.4 });
      const holoAfter = {
        lw: holoBuild.reticleMat.uniforms.uLineWidth.value,
        dot: holoBuild.reticleMat.uniforms.uCenterDot.value,
        hex: '#' + holoBuild.reticleMat.uniforms.uColor.value.getHexString(),
      };

      const prevNear = Optics.renderCalibrationPreview(globalThis.__cNearR, 'sniper2', 'near', false);
      const prevFar = Optics.renderCalibrationPreview(globalThis.__cFarL, 'sniper2', 'far', true);
      Optics.disposeReticleMaterials();
      return { slots, sens, holoBefore, holoAfter, prevNear, prevFar };
    })()`, ctx);

    expect(res.slots).toEqual({
      aug: 'reddot',
      sg553: 'reddot',
      p90: 'holo',
      vector: 'holo',
      awp1: 'sniper1',
      awp2: 'sniper2',
      ak: null,
    });
    expect(res.sens).toEqual({ aug: 0.85, p90: 1.15, awp1: 0.65, awp2: 0.42 });
    expect(res.holoBefore).toEqual({ lw: 2, dot: 0, hex: '#00ddff' });
    expect(res.holoAfter).toEqual({ lw: 2.4, dot: 1, hex: '#ff00aa' });
    expect(res.prevNear.ballisticOffset).toEqual({ x: 0, y: 0 });
    expect(res.prevFar.ballisticOffset).toEqual({ x: 0, y: 0 });
    expect(res.prevNear.centerX).toBe(160);
    expect(res.prevFar.centerX).toBe(320);
    expect(cNearR.ops.length).toBeGreaterThan(10);
    expect(cFarL.ops.length).toBeGreaterThan(10);

    // GLSL NaN guard: optics.js shader must not contain unsafe pow()
    const optSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/optics.js'), 'utf8');
    expect(optSrc).not.toMatch(/\bpow\s*\(/);
  });

  it('F01: differentiates weapon-class feel profiles, respects reducedMotion, plays crisp headshot hit, and gates/cleans explosion tinnitus', () => {
    const res = vm.runInContext(`(() => {
      const vmInst = Object.create(ViewModel.prototype);
      vmInst.kickZ = new Spring(230, 22);
      vmInst.kickY = new Spring(210, 20);
      vmInst.kickRX = new Spring(195, 20);
      vmInst.kickRY = new Spring(185, 19);
      vmInst.kickRZ = new Spring(190, 20);
      vmInst.t = 1.0;

      const pRifle = ViewModel.getWeaponFeelProfile(WEAPONS.ak47);
      const pSniper = ViewModel.getWeaponFeelProfile(WEAPONS.awp);
      const pPistol = ViewModel.getWeaponFeelProfile(WEAPONS.glock);
      const pLmg = ViewModel.getWeaponFeelProfile(WEAPONS.m249);

      Settings.data.reducedMotion = false;
      Settings.save();
      const fNorm = vmInst.onWeaponFireFeel(WEAPONS.awp, { scoped: false, applyImpulse: true });
      Settings.data.reducedMotion = true;
      Settings.save();
      const fRed = vmInst.onWeaponFireFeel(WEAPONS.awp, { scoped: false, applyImpulse: true });
      Settings.data.reducedMotion = false;
      Settings.save();

      // Audio headshot feedback
      const hasHsBuffers = Sound.has('hs_hit_short') && Sound.has('hs_victim_short');
      Settings.data.muted = false;
      Settings.data.tinnitus = true;
      Settings.save();
      const hsShooter = Sound.playHeadshotHit({ isVictim: false });
      const hsVictim = Sound.playHeadshotHit({ isVictim: true });
      Settings.data.muted = true;
      Settings.save();
      const hsMuted = Sound.playHeadshotHit({ isVictim: false });

      // Explosion tinnitus enabled -> ring active & ducked
      Settings.data.muted = false;
      Settings.data.tinnitus = true;
      Settings.save();
      const tinOn = Sound.triggerExplosionTinnitus(2.5, 1.0);
      const stOn = Sound.getTinnitusState();

      // Clear tinnitus (e.g. round reset) -> zero lingering audio
      Sound.clearTinnitus();
      const stCleared = Sound.getTinnitusState();

      // Tinnitus disabled -> ringActive must be false
      Settings.data.tinnitus = false;
      Settings.save();
      const tinOff = Sound.triggerExplosionTinnitus(2.0, 1.0);
      const stOff = Sound.getTinnitusState();
      Sound.clearTinnitus();

      // Re-enable for visibilitychange test
      Settings.data.tinnitus = true;
      Settings.save();
      Sound.triggerExplosionTinnitus(1.5, 1.0);
      const stBeforeHide = Sound.getTinnitusState();

      return {
        pRifle, pSniper, pPistol, pLmg,
        fNorm, fRed,
        hasHsBuffers,
        hsShooter: !!hsShooter,
        hsVictim: !!hsVictim,
        hsMuted,
        tinOn, stOn, stCleared, tinOff, stOff, stBeforeHide,
      };
    })()`, ctx);

    // Weapon class differentiation
    expect(res.pSniper.kickZ).toBeGreaterThan(res.pRifle.kickZ);
    expect(res.pRifle.kickZ).toBeGreaterThan(res.pPistol.kickZ);
    expect(res.pLmg.kickRY).toBeGreaterThan(res.pRifle.kickRY);
    expect(res.pSniper.springK).toBeLessThan(res.pPistol.springK);
    expect(res.fNorm.ballisticsUnchanged).toBe(true);
    expect(res.fRed.screenPunch.pitch).toBeLessThan(res.fNorm.screenPunch.pitch);
    expect(res.fRed.vibAmp).toBeLessThan(res.fNorm.vibAmp);

    // Headshot feedback
    expect(res.hasHsBuffers).toBe(true);
    expect(res.hsShooter).toBe(true);
    expect(res.hsVictim).toBe(true);
    expect(res.hsMuted).toBeNull();

    // Explosion tinnitus lifecycle & toggle compliance
    expect(res.tinOn.triggered).toBe(true);
    expect(res.tinOn.ringActive).toBe(true);
    expect(res.tinOn.ducked).toBe(true);
    expect(res.stOn.ringActive).toBe(true);
    expect(res.stCleared.ringActive).toBe(false);
    expect(res.stCleared.ambDuckActive).toBe(false);

    expect(res.tinOff.triggered).toBe(true);
    expect(res.tinOff.ringActive).toBe(false);
    expect(res.stOff.ringActive).toBe(false);

    // Tab hide cleans up tinnitus immediately (zero lingering audio)
    expect(res.stBeforeHide.ringActive).toBe(true);
    sandbox.document.hidden = true;
    emitDoc('visibilitychange');
    const stAfterHide = vm.runInContext('Sound.getTinnitusState()', ctx);
    expect(stAfterHide.ringActive).toBe(false);
    expect(stAfterHide.ambDuckActive).toBe(false);
    expect(audioFake.createdOscs.every((o) => o.stopped)).toBe(true);
  });

  it('T02/F01 audit regressions: Input keydown/keyup drives live CounterStrafeDrill timestamps, screenPunch decays to 0, and same-frame fireVib is not double-counted', () => {
    // 1. Live Input.init -> keydown/keyup -> CounterStrafeDrill
    vm.runInContext(`(() => {
      const dummyCanvas = { tabIndex: -1, addEventListener: () => {}, focus: () => {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }) };
      Input.init(dummyCanvas);
      Input.locked = true;
      window.CounterStrafeDrill.start({ modeId: 'range', weapon: WEAPONS.ak47, nowMs: 1000 });
    })()`, ctx);
    const mkKey = (code: string) => ({ code, repeat: false, isComposing: false, keyCode: 0, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault: () => {}, stopPropagation: () => {} });
    setNow(1100); emitWin('keydown', mkKey('KeyA'));
    setNow(1240); emitWin('keyup', mkKey('KeyA'));
    setNow(1260); emitWin('keydown', mkKey('KeyD'));
    setNow(1345);
    const liveShot = vm.runInContext(`window.CounterStrafeDrill.onShot({
      weapon: WEAPONS.ak47, speed: 0.12, grounded: true, crouching: false, spread: 1.0, hit: true, headshot: true, timestampMs: 1345
    })`, ctx);
    expect(liveShot).not.toBeNull();
    expect(liveShot.shot.state).toBe('counter_strafe');
    expect(liveShot.shot.intervalMs).toBe(85);
    expect(liveShot.shot.isPremature).toBe(false);

    // 2. F01 screenPunch decays smoothly to 0 in ViewModel.update(dt) & same-frame fire event deduplicates fireVib
    const feelRes = vm.runInContext(`(() => {
      const vmInst = Object.create(ViewModel.prototype);
      vmInst.kickZ = new Spring(230, 22);
      vmInst.kickY = new Spring(210, 20);
      vmInst.kickRX = new Spring(195, 20);
      vmInst.kickRY = new Spring(185, 19);
      vmInst.kickRZ = new Spring(190, 20);
      vmInst.flash = { scale: { set: () => {} }, visible: false };
      vmInst.t = 2.0;
      vmInst.fireVib = 0;
      vmInst._lastFeelObj = null;
      vmInst._lastFeelT = -1;
      vmInst._lastScreenPunch = { pitch: 0, roll: 0, fov: 0, t: 0, weaponClass: 'rifle' };
      vmInst.opticBlend = 0;
      vmInst.barrelHeat = 0;
      vmInst.cur = null;
      vmInst.reload = null;
      vmInst._cancelReload = () => {};

      // Simulate game.js calling onWeaponFireFeel AND ViewModel.handle({ t: 'fire' }) in same frame
      const f1 = vmInst.onWeaponFireFeel(WEAPONS.ak47, { scoped: false });
      const vibAfterHook = vmInst.fireVib;
      vmInst.handle({ t: 'fire', id: 'ak47' }, { scoped: false, recoilIdx: 0 });
      const vibAfterEv = vmInst.fireVib;
      const punchInit = Object.assign({}, vmInst.getLastScreenPunch());
      for (let i = 0; i < 60; i++) vmInst._decayScreenPunch(0.016);
      const punchDecayed = Object.assign({}, vmInst.getLastScreenPunch());
      return { f1, vibAfterHook, vibAfterEv, punchInit, punchDecayed };
    })()`, ctx);

    expect(feelRes.vibAfterEv).toBe(feelRes.vibAfterHook);
    expect(feelRes.punchInit.pitch).toBeGreaterThan(0);
    expect(feelRes.punchInit.fov).toBeGreaterThan(0);
    expect(feelRes.punchDecayed.pitch).toBe(0);
    expect(feelRes.punchDecayed.roll).toBe(0);
    expect(feelRes.punchDecayed.fov).toBe(0);
  });
});
