'use strict';
// ======================================================================
//  viewmodel.js —— SANDSTORM v5.0 第一人称持枪：独立场景/相机渲染（永不穿墙），
//                   真 3D ADS 毫米级光轴对齐 / 摆动/甩枪/后坐/换弹/检视/滑铲/
//                   双持交替/R8转轮蓄力扇击/唐刀纳鞘/战斧旋斧/生化利爪/
//                   2自由度挂件物理 / 实时3D StatTrak / 动态Shader皮肤驱动
// ======================================================================
class Spring {
  constructor(k = 180, c = 22) { this.x = 0; this.v = 0; this.k = k; this.c = c; }
  update(dt) { const n = Math.max(1, Math.ceil(dt / 0.008)); const h = dt / n; for (let i = 0; i < n; i++) { this.v += (-this.k * this.x - this.c * this.v) * h; this.x += this.v * h; } return this.x; }
}

class ViewModel {
  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.01, 20);
    this.scene.add(this.camera);
    this.root = new THREE.Group();
    this.camera.add(this.root);
    this.hemi = new THREE.HemisphereLight(0xd9d6cf, 0x8f7454, 0.55);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffe0b4, 2.4);
    this.scene.add(this.sun); this.scene.add(this.sun.target);
    this.rimLight = new THREE.DirectionalLight(0xdcebff, 0.82);
    this.rimLight.position.set(-1.6, 1.85, -1.75);
    this.rimLight.target.position.set(0, -0.12, -0.35);
    this.camera.add(this.rimLight); this.camera.add(this.rimLight.target);
    this.fillLight = new THREE.DirectionalLight(0xffe1c0, 0.42);
    this.fillLight.position.set(1.45, -0.55, 0.85);
    this.fillLight.target.position.set(0, -0.12, -0.35);
    this.camera.add(this.fillLight); this.camera.add(this.fillLight.target);
    this._sunBase = 2.4;
    this._hemiBase = 0.55;
    this._rimBase = 0.82;
    this._fillBase = 0.42;
    this._baseVmFov = 68;
    this._aspect = 16 / 9;
    this.mflight = new THREE.PointLight(0xffb060, 0, 2.5, 2); this.root.add(this.mflight);
    this.models = {};
    this.cur = null; this.curId = null; this.curSkin = 'default'; this.curWear = 0;
    this.team = 'CT';
    this.curGloveId = 'tactical_black';
    this.curGloveWear = 0.08;
    this._lastCosmeticSig = '';
    this._charmReloadTelemetry = { lastPhase: '', impulseCount: 0, peakSpeed: 0, lastImpulseT: -1 };
    this.t = 0; this.bob = 0; this.swayX = 0; this.swayY = 0; this.swayR = 0; this.strafeRoll = 0;
    this.moveLagX = 0; this.moveLagZ = 0; this.airDip = 0; this.sprayClimb = 0;
    this.kickZ = new Spring(230, 22); this.kickY = new Spring(210, 20); this.kickRX = new Spring(195, 20); this.kickRY = new Spring(185, 19); this.kickRZ = new Spring(190, 20);
    this.land = new Spring(135, 15);
    // F01 武器分级枪感：独立震动衰减与屏幕冲击状态（仅视觉，不改弹道/镜心）
    this.fireVib = 0;
    this.fireVibFreq = 36;
    this.fireVibPhase = 0;
    this._lastFeelObj = null;
    this._lastFeelT = -1;
    this._lastScreenPunch = { pitch: 0, roll: 0, fov: 0, t: 0, weaponClass: 'rifle' };
    this.drawT = 1; this.drawDur = 0.6;
    this.reload = null; this.inspect = -1; this.knife = null; this.nade = null; this.plant = -1;
    this.bolt = -1; this.boltSnd = false; this.boltKick = 0;
    this.pump = -1; this.pumpSnd = false; this.shellTilt = 0; this.shellReloadBlend = 0;
    this.opticBlend = 0;
    this.adsAmount = 0;
    this.kbAnim = null;
    this.bfAnim = null;
    // v5.0 新武器专属动画状态
    this.dualSide = 0; // 0=右枪, 1=左枪
    this.dualKickR = new Spring(260, 22);
    this.dualKickL = new Spring(260, 22);
    this.slideBackR = 0; this.slideBackL = 0;
    this.revCylAng = 0; this.revCylTarget = 0; this.revHammer = 0; this.revFanT = 0;
    this.beltShake = 0;
    this.barrettKick = 0;
    this.leverAnim = 0;
    this.shieldBlend = 0;
    this.tkThrowAnim = 0;
    this.m9DrawT = 1;
    this.knifeDrawT = 1;
    this.tomahawkDrawT = 1;
    this.katanaInspect = -1; this.katanaDrawT = 1;
    this.tomahawkInspect = -1;
    this.knifeHitstop = 0; this.knifeHitstopMax = 0.05;
    this.knifeBounce = 0; this.knifeBounceDir = 1;
    this.knifeFlash = 0;
    this._bfKnifeBlade = 0; this._bfKnifeBite = 0; this._kbKnifeAng = 0;
    this._knifeElbow = new THREE.Vector3();
    this._knifeWristRoll = 0;
    this.sprint = 0; this.slide = 0; this.slideDir = 1; this.hidden = false;
    this.flashT = 1; this.flashRoll = 0; this.zeusFlash = 0;
    this.slideBack = 0;
    this.shellGen = 0;
    this.pendingShells = [];
    this.lastEjectMeta = null;
    this.barrelHeat = 0;
    this.heatEmitAcc = 0;
    this.wallDistanceM = null;
    this.wallPull = 0;
    this._lastActor = null;
    this._seenEv = new WeakSet();
    this._opticSway = {
      swayX: 0, swayY: 0, breathX: 0, breathY: 0,
      moveFrac: 0, blur: 0, adsAmount: 0, recoilKick: 0,
    };
    this._opticBlur = 0;
    this._dualQ = new THREE.Quaternion();
    this._dualQ2 = new THREE.Quaternion();
    ViewModel._activeInstance = this;
    this.buildArms();
    this.buildFlash();
    this.buildSlashArc();
    this.buildHeatShimmer();
  }

  buildHeatShimmer() {
    // G02 局部枪口轻热浪面片（绝非全屏后处理；零不安全 pow()；低画质与开镜严格隐藏）
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uHeat: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform float uTime;
        uniform float uHeat;
        varying vec2 vUv;
        void main() {
          float dx = (vUv.x - 0.5) * 2.0;
          float wave = sin(vUv.y * 16.0 - uTime * 9.5) * 0.20 * vUv.y;
          float core = exp(-(dx + wave) * (dx + wave) * 4.2);
          float vert = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.28, vUv.y);
          float shimmer = 0.55 + 0.45 * sin(vUv.y * 24.0 - uTime * 13.0 + dx * 4.0);
          float a = core * vert * shimmer * clamp((uHeat - 0.35) * 0.55, 0.0, 0.22);
          if (a < 0.008) discard;
          gl_FragColor = vec4(0.86, 0.88, 0.90, a);
        }`,
    });
    this.heatShimmerMat = mat;
    this.heatShimmerMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.16), mat);
    this.heatShimmerMesh.visible = false;
    this.heatShimmerMesh.frustumCulled = false;
    this.heatShimmerMesh.renderOrder = 5;
    this.root.add(this.heatShimmerMesh);
  }

  static heatGainFor(def) {
    if (!def || def.type === 'knife' || def.type === 'throwing_knife' || def.type === 'grenade' || def.type === 'c4' || def.type === 'zeus' || def.type === 'crossbow' || def.type === 'flare') return 0;
    if (def.type === 'lmg') return 0.075;
    if (def.type === 'smg') return 0.068;
    if (def.type === 'shotgun') return 0.18;
    if (def.type === 'sniper') return def.autoSniper ? 0.16 : 0.22;
    if (def.type === 'pistol' || def.type === 'shield') return def.id === 'deagle' || def.id === 'revolver' ? 0.16 : 0.08;
    return 0.095;
  }

  setWallDistance(d) {
    this.wallDistanceM = (d != null && Number.isFinite(Number(d))) ? Math.max(0, Number(d)) : null;
  }

  static wallThresholdFor(id, type) {
    if (type === 'knife' || type === 'throwing_knife' || type === 'grenade' || type === 'c4' || type === 'zeus' || type === 'shield') return 0;
    if (type === 'sniper' || type === 'lmg') return id === 'barrett' ? 1.02 : 0.90;
    if (type === 'rifle' || type === 'shotgun' || type === 'crossbow') return 0.78;
    if (type === 'smg') return id === 'p90' ? 0.60 : 0.66;
    if (type === 'pistol' || type === 'flare') return 0.48;
    return 0;
  }

  static computeFirearmInspect(id, type, T, lh) {
    // 非双持枪械由 viewmodel.js:2167 统一执行单次左手镜像，此处保持标准右手空间避免双重取反
    const sx = (id === 'elite' && lh) ? -1 : 1;
    const isBullpup = id === 'aug' || id === 'sg553' || id === 'famas' || id === 'p90';
    const isDual = id === 'elite';
    const isRev = id === 'revolver';
    const isPistol = type === 'pistol';
    const isSniper = type === 'sniper';
    const isHeavy = type === 'lmg' || type === 'shotgun' || isSniper;
    const a = smoothstep(0.0, 0.22, T) * (1 - smoothstep(0.42, 0.58, T));
    const b = smoothstep(0.50, 0.68, T) * (1 - smoothstep(0.84, 1.0, T));
    let px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, charmPulse = 0, revSpin = 0;
    if (isDual) {
      const flourish = Math.sin(T * Math.PI);
      py = flourish * 0.032;
      pz = flourish * 0.04;
      rx = flourish * 0.16;
      rz = (a - b) * 0.46 * sx;
      ry = (a - b) * 0.34 * sx;
      charmPulse = (a - b) * 0.6;
    } else if (isPistol) {
      ry = (a * 0.78 - b * 0.52) * sx;
      rz = (a * 0.48 - b * 0.66) * sx;
      rx = a * 0.18 + b * 0.14;
      px = -(a * 0.045 + b * 0.025) * sx;
      py = a * 0.026;
      pz = a * 0.045;
      charmPulse = (a - b) * 0.85;
      if (isRev) revSpin = smoothstep(0.24, 0.62, T);
    } else if (isSniper) {
      ry = (a * 0.66 - b * 0.42) * sx;
      rz = (a * 0.42 - b * 0.52) * sx;
      rx = a * 0.14 + b * 0.18;
      px = -(a * 0.05 + b * 0.02) * sx;
      py = -a * 0.014;
      pz = a * 0.055;
      charmPulse = (a - b) * 0.65;
    } else if (isHeavy) {
      ry = (a * 0.62 - b * 0.38) * sx;
      rz = (a * 0.46 - b * 0.56) * sx;
      rx = a * 0.16 + b * 0.18;
      px = -(a * 0.055 + b * 0.025) * sx;
      pz = a * 0.05;
      charmPulse = (a - b) * 0.75;
    } else if (isBullpup) {
      ry = (a * 0.74 - b * 0.48) * sx;
      rz = (a * 0.52 - b * 0.68) * sx;
      rx = a * 0.18 + b * 0.16;
      px = -(a * 0.048 + b * 0.024) * sx;
      pz = a * 0.048;
      charmPulse = (a - b) * 0.82;
    } else {
      // 标准步枪 / 冲锋枪
      ry = (a * 0.82 - b * 0.46) * sx;
      rz = (a * 0.56 - b * 0.70) * sx;
      rx = a * 0.20 + b * 0.20;
      px = -(a * 0.058 + b * 0.028) * sx;
      pz = a * 0.052;
      charmPulse = (a - b) * 0.90;
    }
    // 严格钳制手腕旋转角度，避免过度扭腕穿帮
    return {
      px, py, pz,
      rx: clamp(rx, -0.52, 0.52),
      ry: clamp(ry, -0.88, 0.88),
      rz: clamp(rz, -0.75, 0.75),
      charmPulse,
      revSpin,
      dur: isSniper || isHeavy ? 3.4 : isPistol ? 2.8 : 3.2,
    };
  }

  getOpticSway() {
    return this._opticSway;
  }

  static getOpticSway() {
    const inst = ViewModel._activeInstance;
    return inst ? inst._opticSway : _vmZeroSway;
  }

  static getWeaponFeelProfile(weapon) {
    const def = typeof weapon === 'string'
      ? ((typeof WEAPONS !== 'undefined' && WEAPONS[weapon]) || { id: weapon, type: 'rifle' })
      : (weapon && weapon.def ? weapon.def : (weapon || { id: '', type: 'rifle' }));
    const id = def.id || '';
    const typ = def.type || 'rifle';
    const baseProfiles = {
      rifle: {
        weaponClass: 'rifle',
        kickZ: 1.0, kickY: 1.0, kickRX: 1.0, kickRY: 1.0, kickRZ: 1.0,
        springK: 230, springC: 22,
        vibAmp: 0.0024, vibFreq: 42,
        screenPunch: { pitch: 0.011, roll: 0.0045, fov: 0.55 },
      },
      sniper: {
        weaponClass: 'sniper',
        kickZ: 1.48, kickY: 1.32, kickRX: 1.52, kickRY: 0.72, kickRZ: 0.95,
        springK: 155, springC: 16,
        vibAmp: 0.0042, vibFreq: 24,
        screenPunch: { pitch: 0.024, roll: 0.0085, fov: 1.35 },
      },
      pistol: {
        weaponClass: 'pistol',
        kickZ: 0.78, kickY: 0.88, kickRX: 1.12, kickRY: 0.78, kickRZ: 0.82,
        springK: 295, springC: 26,
        vibAmp: 0.0017, vibFreq: 54,
        screenPunch: { pitch: 0.0075, roll: 0.0032, fov: 0.36 },
      },
      lmg: {
        weaponClass: 'lmg',
        kickZ: 1.18, kickY: 1.14, kickRX: 1.08, kickRY: 1.38, kickRZ: 1.32,
        springK: 182, springC: 18,
        vibAmp: 0.0036, vibFreq: 34,
        screenPunch: { pitch: 0.014, roll: 0.0072, fov: 0.78 },
      },
      shotgun: {
        weaponClass: 'shotgun',
        kickZ: 1.38, kickY: 1.25, kickRX: 1.42, kickRY: 0.92, kickRZ: 1.12,
        springK: 170, springC: 17,
        vibAmp: 0.0038, vibFreq: 28,
        screenPunch: { pitch: 0.020, roll: 0.0075, fov: 1.15 },
      },
      smg: {
        weaponClass: 'smg',
        kickZ: 0.72, kickY: 0.76, kickRX: 0.82, kickRY: 0.95, kickRZ: 0.92,
        springK: 280, springC: 25,
        vibAmp: 0.0018, vibFreq: 58,
        screenPunch: { pitch: 0.0062, roll: 0.0028, fov: 0.30 },
      },
    };
    const key = baseProfiles[typ] ? typ : 'rifle';
    const base = baseProfiles[key];
    const scale = id === 'barrett' ? 1.32
      : (id === 'deagle' || id === 'revolver') ? 1.45
        : def.suppressed ? 0.84
          : 1.0;
    return {
      weaponClass: base.weaponClass,
      kickZ: Math.round(base.kickZ * scale * 1000) / 1000,
      kickY: Math.round(base.kickY * scale * 1000) / 1000,
      kickRX: Math.round(base.kickRX * scale * 1000) / 1000,
      kickRY: Math.round(base.kickRY * scale * 1000) / 1000,
      kickRZ: Math.round(base.kickRZ * scale * 1000) / 1000,
      springK: base.springK,
      springC: base.springC,
      vibAmp: Math.round(base.vibAmp * scale * 100000) / 100000,
      vibFreq: base.vibFreq,
      screenPunch: {
        pitch: Math.round(base.screenPunch.pitch * scale * 10000) / 10000,
        roll: Math.round(base.screenPunch.roll * scale * 10000) / 10000,
        fov: Math.round(base.screenPunch.fov * scale * 1000) / 1000,
      },
    };
  }

  onWeaponFireFeel(weapon, opts = {}) {
    const prof = ViewModel.getWeaponFeelProfile(weapon);
    const S = (typeof Settings !== 'undefined' && Settings.data) || {};
    const reduced = opts.reducedMotion !== undefined
      ? !!opts.reducedMotion
      : !!(S.reducedMotion || S.v8ReducedMotion || S.fxShake === false);
    const scoped = !!opts.scoped;
    const motionMul = reduced ? 0.35 : 1.0;
    // 开镜时大幅收敛屏幕冲击，绝不偏移镜心或弹着点
    const scopePunchMul = scoped ? 0.38 : 1.0;
    const rollSign = opts.rollSign != null ? (opts.rollSign < 0 ? -1 : 1) : ((Math.random() < 0.5) ? -1 : 1);

    // 动态调整回复弹簧刚度与阻尼以区分枪型手感（步枪利落、狙击沉重、手枪清脆、机枪持续震荡）
    if (this.kickZ) { this.kickZ.k = prof.springK; this.kickZ.c = prof.springC; }
    if (this.kickY) { this.kickY.k = Math.round(prof.springK * 0.92); this.kickY.c = Math.round(prof.springC * 0.92); }
    if (this.kickRX) { this.kickRX.k = Math.round(prof.springK * 0.86); this.kickRX.c = Math.round(prof.springC * 0.90); }
    if (this.kickRY) { this.kickRY.k = Math.round(prof.springK * 0.82); this.kickRY.c = Math.round(prof.springC * 0.86); }
    if (this.kickRZ) { this.kickRZ.k = Math.round(prof.springK * 0.84); this.kickRZ.c = Math.round(prof.springC * 0.90); }

    const vibAdd = prof.vibAmp * motionMul * (scoped ? 0.32 : 1.0);
    this.fireVib = clamp((this.fireVib || 0) + vibAdd, 0, prof.vibAmp * 2.2);
    this.fireVibFreq = prof.vibFreq;
    this.fireVibPhase = (this.fireVibPhase || 0) + 1.1;

    const punch = {
      pitch: Math.round(prof.screenPunch.pitch * motionMul * scopePunchMul * 10000) / 10000,
      roll: Math.round(prof.screenPunch.roll * motionMul * scopePunchMul * rollSign * 10000) / 10000,
      fov: Math.round(prof.screenPunch.fov * motionMul * scopePunchMul * 1000) / 1000,
      weaponClass: prof.weaponClass,
      t: this.t || 0,
    };
    this._lastScreenPunch = punch;

    if (opts.applyImpulse && this.kickZ && this.kickY && this.kickRX && this.kickRY && this.kickRZ) {
      const impMul = motionMul * (scoped ? 0.48 : 1.0);
      this.kickZ.v += 1.65 * prof.kickZ * impMul;
      this.kickY.v += 0.44 * prof.kickY * impMul;
      this.kickRX.v += 5.2 * prof.kickRX * impMul;
      this.kickRY.v += rollSign * 0.9 * prof.kickRY * impMul;
      this.kickRZ.v += rollSign * 1.1 * prof.kickRZ * impMul;
    }

    const result = {
      weaponClass: prof.weaponClass,
      kickZ: prof.kickZ * motionMul,
      kickY: prof.kickY * motionMul,
      kickRX: prof.kickRX * motionMul,
      kickRY: prof.kickRY * motionMul,
      kickRZ: prof.kickRZ * motionMul,
      springK: prof.springK,
      springC: prof.springC,
      vibAmp: vibAdd,
      screenPunch: punch,
      reducedMotion: reduced,
      ballisticsUnchanged: true,
    };
    this._lastFeelObj = result;
    this._lastFeelT = this.t || 0;
    return result;
  }

  _decayScreenPunch(dt) {
    const sp = this._lastScreenPunch;
    if (!sp) return;
    const d = Math.exp(-18 * Math.max(0, dt || 0));
    sp.pitch *= d;
    sp.roll *= d;
    sp.fov *= d;
    if (Math.abs(sp.pitch) < 1e-5) sp.pitch = 0;
    if (Math.abs(sp.roll) < 1e-5) sp.roll = 0;
    if (Math.abs(sp.fov) < 1e-5) sp.fov = 0;
  }

  _resetScreenPunch() {
    this.fireVib = 0;
    this._lastFeelObj = null;
    this._lastFeelT = -1;
    if (this._lastScreenPunch) {
      this._lastScreenPunch.pitch = 0;
      this._lastScreenPunch.roll = 0;
      this._lastScreenPunch.fov = 0;
    }
  }

  getLastScreenPunch() {
    return this._lastScreenPunch;
  }

  static getLastScreenPunch() {
    const inst = ViewModel._activeInstance;
    return inst ? inst._lastScreenPunch : { pitch: 0, roll: 0, fov: 0, t: 0, weaponClass: 'rifle' };
  }

  static getShellProfile(wid) {
    switch (wid) {
      case 'p90': return { mode: 'bottom', spdR: 0.22, spdU: -1.45, spdB: -0.35, kind: 'pistol' };
      case 'revolver': return { mode: 'none', kind: 'pistol' };
      case 'awp': return { mode: 'bolt', delay: 0.24, spdR: 1.55, spdU: 1.05, spdB: -0.55, kind: 'sniper' };
      case 'ssg08': return { mode: 'bolt', delay: 0.20, spdR: 1.45, spdU: 1.0, spdB: -0.50, kind: 'sniper' };
      case 'nova': return { mode: 'bolt', delay: 0.19, spdR: 1.60, spdU: 0.95, spdB: -0.45, kind: 'shotgun' };
      case 'xm1014':
      case 'aa12': return { mode: 'instant', spdR: 1.75, spdU: 1.05, spdB: -0.45, kind: 'shotgun' };
      case 'db_shotgun': return { mode: 'none', kind: 'shotgun' };
      case 'lever_rifle': return { mode: 'bolt', delay: 0.22, spdR: 1.50, spdU: 1.02, spdB: -0.42, kind: 'rifle' };
      case 'mk14_dmr': return { mode: 'instant', spdR: 1.62, spdU: 1.02, spdB: -0.46, kind: 'rifle' };
      case 'mp5sd': return { mode: 'instant', spdR: 1.38, spdU: 0.94, spdB: -0.28, kind: 'pistol' };
      case 'riot_shield': return { mode: 'instant', spdR: 1.25, spdU: 0.88, spdB: -0.22, kind: 'pistol' };
      case 'crossbow':
      case 'flare_gun':
      case 'throwing_knife': return { mode: 'none', kind: 'pistol' };
      case 'scar20':
      case 'barrett': return { mode: 'instant', spdR: 1.65, spdU: 1.02, spdB: -0.48, kind: 'sniper' };
      case 'elite': return { mode: 'dual', spdR: 1.35, spdU: 0.95, spdB: -0.25, kind: 'pistol' };
      case 'deagle':
      case 'usp':
      case 'glock':
      case 'p250': return { mode: 'instant', spdR: 1.30, spdU: 0.92, spdB: -0.22, kind: 'pistol' };
      case 'mp9':
      case 'vector': return { mode: 'instant', spdR: 1.42, spdU: 0.96, spdB: -0.30, kind: 'pistol' };
      case 'm249':
      case 'negev': return { mode: 'instant', spdR: 1.72, spdU: 0.88, spdB: -0.38, kind: 'rifle' };
      case 'zeus': return { mode: 'none', kind: 'pistol' };
      default: return { mode: 'instant', spdR: 1.55, spdU: 0.98, spdB: -0.36, kind: 'rifle' };
    }
  }

  static classifyReload(wid) {
    if (wid === 'elite') return 'dual';
    if (wid === 'revolver') return 'revolver';
    if (wid === 'deagle' || wid === 'usp' || wid === 'glock' || wid === 'p250') return 'pistol';
    if (wid === 'awp' || wid === 'ssg08') return 'bolt_sniper';
    if (wid === 'scar20' || wid === 'barrett') return 'semi_sniper';
    if (wid === 'nova' || wid === 'xm1014' || wid === 'db_shotgun' || wid === 'lever_rifle') return 'shell_shotgun';
    if (wid === 'aa12') return 'drum_shotgun';
    if (wid === 'p90') return 'smg_top';
    if (wid === 'mp9' || wid === 'vector' || wid === 'mp5sd') return 'smg';
    if (wid === 'mk14_dmr') return 'semi_sniper';
    if (wid === 'riot_shield' || wid === 'flare_gun') return 'pistol';
    if (wid === 'crossbow') return 'rifle';
    if (wid === 'm249' || wid === 'negev') return 'lmg';
    return 'rifle';
  }

  _magDropStyle(cls) {
    if (cls === 'pistol' || cls === 'dual') return 'pistol';
    if (cls === 'drum_shotgun') return 'drum';
    if (cls === 'lmg') return 'box';
    if (cls === 'bolt_sniper' || cls === 'semi_sniper') return 'sniper';
    return 'rifle';
  }

  _worldCamPos(actor, out) {
    const camPos = (typeof Engine !== 'undefined' && Engine.camera && Engine.camera.position)
      || (typeof window !== 'undefined' && window.__engine && window.__engine.camera && window.__engine.camera.position)
      || null;
    if (camPos && Number.isFinite(camPos.x) && Number.isFinite(camPos.y) && Number.isFinite(camPos.z)) {
      return out.copy(camPos);
    }
    if (actor && typeof actor.eyePos === 'function') {
      actor.eyePos(out);
      if (Number.isFinite(out.x) && Number.isFinite(out.y) && Number.isFinite(out.z)) return out;
    }
    if (actor && actor.pos && Number.isFinite(actor.pos.x) && Number.isFinite(actor.pos.y) && Number.isFinite(actor.pos.z)) {
      return out.set(actor.pos.x, actor.pos.y + 1.6, actor.pos.z);
    }
    return out.set(0, 0, 0);
  }

  _spawnDroppedMag(m, cls, lh, dualSideOffset = 0) {
    if (typeof Effects === 'undefined' || !Effects.dropMag) return;
    const srcPos = new THREE.Vector3();
    if (m.dualWield && dualSideOffset !== 0) {
      const gun = dualSideOffset < 0 ? m.leftGun : m.rightGun;
      const mg = dualSideOffset < 0 ? m.magL : m.magR;
      if (mg) mg.getWorldPosition(srcPos);
      else if (gun) gun.getWorldPosition(srcPos);
    } else if (m.mag && !m.isGLB) {
      m.mag.getWorldPosition(srcPos);
    } else if (m.magWell) {
      srcPos.copy(m.magWell).applyMatrix4(m.group.matrix).applyMatrix4(this.camera.matrixWorld);
    } else {
      srcPos.set(0, -0.08, -0.25).applyMatrix4(m.group.matrix).applyMatrix4(this.camera.matrixWorld);
    }
    srcPos.add(this._worldCamPos(this._lastActor, _vmT2));
    if (!Number.isFinite(srcPos.x) || !Number.isFinite(srcPos.y) || !Number.isFinite(srcPos.z)) return;
    const q = new THREE.Quaternion();
    this.camera.getWorldQuaternion(q);
    const sx = lh ? -1 : 1;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const sideDir = dualSideOffset !== 0 ? dualSideOffset : (-0.32 * sx);
    const vel = new THREE.Vector3()
      .addScaledVector(right, sideDir + (Math.random() - 0.5) * 0.22)
      .addScaledVector(up, 0.35 + Math.random() * 0.20)
      .addScaledVector(fwd, -0.18 + (Math.random() - 0.5) * 0.16);
    Effects.dropMag(srcPos, q, vel, this._magDropStyle(cls));
  }

  _cancelReload() {
    if (this.reload) {
      this.reload = null;
      if (this.cur) this.resetParts(this.cur);
    }
  }

  static getLastEjectMeta() {
    const inst = ViewModel._activeInstance;
    return inst ? inst.lastEjectMeta : null;
  }

  static queueBoltShell(wid, gen, delay, kind) {
    const inst = ViewModel._activeInstance;
    if (!inst) return false;
    if (gen !== inst.shellGen || wid !== inst.curId) return false;
    if (inst.pendingShells.length >= 6) inst.pendingShells.shift();
    inst.pendingShells.push({ wid, gen, t: Math.max(0.05, delay || 0.2), kind: kind || 'sniper' });
    return true;
  }

  clearPendingShells() {
    this.shellGen++;
    this.pendingShells.length = 0;
    this.lastEjectMeta = null;
  }

  setTeam(team) {
    this.team = team;
    if (typeof GLTFCharacters !== 'undefined' && GLTFCharacters.isEnabled()) {
      GLTFCharacters.ensureArmsLoaded(team);
      if (GLTFCharacters.isReadyArms(team) || this._armsAreGLB) {
        this.rebuildArms();
        return;
      }
    }
    const M = Models.mats();
    const sl = team === 'T' ? M.sleeveT : M.sleeveCT;
    if (this.armR && this.armR.isMesh) this.armR.material = sl;
    if (this.armL && this.armL.isMesh) this.armL.material = sl;
    this._syncGlovesForTeam();
  }

  _syncGlovesForTeam() {
    const cv9 = (typeof window !== 'undefined' && window.CosmeticsV9)
      ? window.CosmeticsV9
      : (typeof CosmeticsV9 !== 'undefined' ? CosmeticsV9 : null);
    if (cv9 && typeof cv9.getEquippedGlove === 'function') {
      const eq = cv9.getEquippedGlove(this.team);
      if (eq && eq.id) {
        this.setGloves(eq.id, eq.wear, this.team);
        return;
      }
    }
    this.setGloves(this.curGloveId || 'tactical_black', this.curGloveWear || 0.08, this.team);
  }

  // Batch 6 C03: 复用既有第一人称手部骨架，直接替换手套 PBR 材质（换弹/验枪/持刀/左右手零穿模）
  setGloves(gloveId = 'tactical_black', wear = 0.08, team) {
    if (team && (team === 'CT' || team === 'T') && team !== this.team) {
      this.team = team;
      const M = typeof Models !== 'undefined' && Models.mats ? Models.mats() : null;
      if (M && !this._armsAreGLB) {
        const sl = team === 'T' ? M.sleeveT : M.sleeveCT;
        if (this.armR && this.armR.isMesh) this.armR.material = sl;
        if (this.armL && this.armL.isMesh) this.armL.material = sl;
      }
    }
    const cv9 = (typeof window !== 'undefined' && window.CosmeticsV9)
      ? window.CosmeticsV9
      : (typeof CosmeticsV9 !== 'undefined' ? CosmeticsV9 : null);
    const gid = (cv9 && cv9.GLOVE_BY_ID && cv9.GLOVE_BY_ID[gloveId]) ? gloveId : 'tactical_black';
    const w = clamp(Number(wear) || 0, 0, 0.75);
    this.curGloveId = gid;
    this.curGloveWear = w;
    const mat = (cv9 && typeof cv9.getGloveMaterial === 'function')
      ? cv9.getGloveMaterial(gid, w)
      : ((typeof Models !== 'undefined' && Models.mats && Models.mats().glove) || null);
    let appliedMeshes = 0;
    const handParts = [this.fistR, this.fistL, this.supportR, this.supportL, this.dualFistL];
    for (let i = 0; i < handParts.length; i++) {
      const hp = handParts[i];
      if (!hp || !mat) continue;
      if (hp.isMesh) {
        hp.material = mat;
        appliedMeshes++;
      } else if (typeof hp.traverse === 'function') {
        hp.traverse((ch) => {
          if (ch.isMesh) {
            ch.material = mat;
            appliedMeshes++;
          }
        });
      }
    }
    return { gloveId: gid, wear: w, team: this.team, appliedMeshes, reusedHandRig: true };
  }

  // Batch 6 C06 / RW2 #16: 统一应用完整阵营/模式装备预设（手套 + 1P 枪皮/挂件/贴纸/铭牌即时刷新）
  applyLoadout(resolved, opts = {}) {
    if (!resolved || typeof resolved !== 'object') return null;
    const team = resolved.team === 'T' ? 'T' : 'CT';
    const gloveSpec = resolved.gloves || resolved.glove || null;
    if (gloveSpec && gloveSpec.id) {
      this.setGloves(gloveSpec.id, gloveSpec.wear, team);
    } else if (team !== this.team) {
      this.setTeam(team);
    }
    if (this.cur && this.curId && opts.refreshWeapon !== false) {
      const wid = this.curId;
      const targetSkin = (resolved.skins && Object.prototype.hasOwnProperty.call(resolved.skins, wid))
        ? resolved.skins[wid]
        : (typeof Skins !== 'undefined' && Skins.forWeapon ? Skins.forWeapon(wid) : this.curSkin || 'default');
      const targetCharm = (resolved.charms && Object.prototype.hasOwnProperty.call(resolved.charms, wid))
        ? resolved.charms[wid]
        : (typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(wid) : this.curCharm || 'none');
      const targetWear = (typeof Skins !== 'undefined' && Skins.wearForWeapon)
        ? Skins.wearForWeapon(wid)
        : (this.curWear != null ? this.curWear : 0.08);
      this.setWeapon(wid, targetSkin, targetWear, targetCharm);
      const cosOpts = { weaponId: wid };
      if (resolved.stickers && Array.isArray(resolved.stickers[wid])) {
        cosOpts.stickers = resolved.stickers[wid];
      }
      if (resolved.nameTags && typeof resolved.nameTags[wid] === 'string') {
        cosOpts.nameTag = resolved.nameTags[wid];
      }
      this.applyCosmetics(this.cur, cosOpts);
    }
    return {
      team,
      modeGroup: resolved.modeGroup || 'default',
      weaponId: this.curId || '',
      skinId: this.curSkin || 'default',
      charmId: this.curCharm || 'none',
      gloveId: this.curGloveId || 'tactical_black',
      gloveWear: this.curGloveWear != null ? this.curGloveWear : 0.08,
    };
  }

  // Batch 6 C03 / RW2: 确定性多姿态手套几何/间隙审计助手（idle | reload | inspect | knife × 左右手 × CT/T）
  inspectGlovePose(pose = 'idle', leftHand = false, gloveId = 'tactical_black', wear = 0.08, team = 'CT', opts = {}) {
    const normPose = ['idle', 'reload', 'inspect', 'knife'].includes(String(pose || '').toLowerCase())
      ? String(pose).toLowerCase()
      : 'idle';
    const lh = !!leftHand;
    const tm = team === 'T' ? 'T' : 'CT';
    const wid = (opts && opts.weaponId) || (normPose === 'knife' ? 'karambit' : 'ak47');
    const def = (typeof WEAPONS !== 'undefined' && WEAPONS[wid])
      ? WEAPONS[wid]
      : { id: wid, type: normPose === 'knife' ? 'knife' : 'rifle', speed: 220 * (typeof U !== 'undefined' ? U : 0.019), draw: 0.8 };
    const hasSettings = typeof Settings !== 'undefined' && Settings.data;
    const prevLeftHand = hasSettings ? Settings.data.leftHand : false;
    const prevVmFov = hasSettings ? Settings.data.vmFov : undefined;

    const round4 = (v) => Math.round((Number(v) || 0) * 10000) / 10000;
    const boxMetrics = (obj) => {
      if (!obj) return null;
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) return null;
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      return {
        box,
        min: [round4(box.min.x), round4(box.min.y), round4(box.min.z)],
        max: [round4(box.max.x), round4(box.max.y), round4(box.max.z)],
        size: [round4(size.x), round4(size.y), round4(size.z)],
        center: [round4(center.x), round4(center.y), round4(center.z)],
        volume: round4(Math.max(0, size.x) * Math.max(0, size.y) * Math.max(0, size.z)),
      };
    };

    try {
      if (hasSettings) Settings.data.leftHand = lh;
      const origFistRGeo = this.fistR ? this.fistR.geometry : null;
      const origFistLGeo = this.fistL ? this.fistL.geometry : null;
      const origSupportRGeo = this.supportR ? this.supportR.geometry : null;
      const origSupportLGeo = this.supportL ? this.supportL.geometry : null;

      this.setTeam(tm);
      const gloveApplied = this.setGloves(gloveId, wear, tm);
      this.setWeapon(wid, (opts && opts.skinId) || 'default', 0.08, 'none');
      this.drawT = 1;
      this.knifeDrawT = 1;
      this.m9DrawT = 1;
      this.katanaDrawT = 1;
      this.tomahawkDrawT = 1;
      this.bfAnim = null;
      this.kbAnim = null;
      this.reload = null;
      this.inspect = -1;
      this.knife = null;
      this.nade = null;
      this.plant = -1;
      this.t = 0;

      const actor = {
        alive: true,
        team: tm,
        isPlayer: true,
        onGround: true,
        duckAmt: 0,
        slideAmt: 0,
        sprinting: false,
        sliding: false,
        scoped: 0,
        zoom: 0,
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
        pos: { x: 0, y: 0, z: 0 },
        weapon: { id: wid, mag: normPose === 'reload' ? 0 : 30 },
        def,
        events: [],
        hspeed: () => 0,
        skinOf: () => (opts && opts.skinId) || 'default',
        wearOf: () => 0.08,
        charmOf: () => 'none',
      };
      const q = new THREE.Quaternion();

      if (normPose === 'reload') {
        this.handle({ t: 'reload', id: wid, dur: 2.0, empty: true }, actor);
        this.update(0.45, actor, q, 0, 0, 1);
      } else if (normPose === 'inspect') {
        this.handle({ t: 'inspect', id: wid }, actor);
        this.update(0.55, actor, q, 0, 0, 1);
      } else if (normPose === 'knife') {
        this.handle({ t: 'knife', id: wid, heavy: false }, actor);
        this.update(0.18, actor, q, 0, 0, 1);
      } else {
        this.update(0.016, actor, q, 0, 0, 1);
      }

      this.scene.updateMatrixWorld(true);

      const primaryMesh = lh ? this.fistL : this.fistR;
      const oppositePrimaryMesh = lh ? this.fistR : this.fistL;
      const supportMesh = lh ? this.supportL : this.supportR;
      const oppositeSupportMesh = lh ? this.supportR : this.supportL;

      const primaryM = boxMetrics(primaryMesh);
      const supportVisible = !!(this.handL && this.handL.visible && supportMesh && supportMesh.visible);
      const supportM = supportVisible ? boxMetrics(supportMesh) : null;
      const weaponM = this.cur && this.cur.group ? boxMetrics(this.cur.group) : null;

      let primaryHandToGripDist = 0;
      if (this.cur && this.cur.grip && this.cur.group && this.handR) {
        const gripWorld = this.cur.grip.clone().applyMatrix4(this.cur.group.matrixWorld);
        const handWorld = new THREE.Vector3();
        this.handR.getWorldPosition(handWorld);
        primaryHandToGripDist = round4(handWorld.distanceTo(gripWorld));
      }

      let primaryHandToWeaponDist = 0;
      let overlapRatio = 0;
      if (primaryM && weaponM) {
        const pc = new THREE.Vector3(...primaryM.center);
        const wc = new THREE.Vector3(...weaponM.center);
        primaryHandToWeaponDist = round4(pc.distanceTo(wc));
        const inter = primaryM.box.clone().intersect(weaponM.box);
        if (!inter.isEmpty() && primaryM.volume > 1e-9) {
          const isz = new THREE.Vector3();
          inter.getSize(isz);
          const ivol = Math.max(0, isz.x) * Math.max(0, isz.y) * Math.max(0, isz.z);
          overlapRatio = round4(Math.min(1, ivol / primaryM.volume));
        }
      }

      let supportHandToWeaponDist = null;
      if (supportM && weaponM) {
        const sc = new THREE.Vector3(...supportM.center);
        const wc = new THREE.Vector3(...weaponM.center);
        supportHandToWeaponDist = round4(sc.distanceTo(wc));
      }

      const nearPlane = this.camera ? (this.camera.near || 0.02) : 0.02;
      const primaryCameraNearClearance = primaryM ? round4(-primaryM.max[2] - nearPlane) : 0;
      const supportCameraNearClearance = supportM ? round4(-supportM.max[2] - nearPlane) : null;

      const mat = primaryMesh ? primaryMesh.material : null;
      const cv9 = (typeof window !== 'undefined' && window.CosmeticsV9)
        ? window.CosmeticsV9
        : (typeof CosmeticsV9 !== 'undefined' ? CosmeticsV9 : null);
      const gloveMeta = (cv9 && cv9.GLOVE_BY_ID && cv9.GLOVE_BY_ID[gloveApplied.gloveId]) || null;
      const allHandMeshes = [this.fistR, this.fistL, this.supportR, this.supportL, this.dualFistL].filter(Boolean);
      const matchesAllHandMeshes = Boolean(mat) && allHandMeshes.every((hm) => hm.material === mat);
      const reusedHandRig = Boolean(
        this.fistR && this.fistR.geometry === origFistRGeo &&
        this.fistL && this.fistL.geometry === origFistLGeo &&
        this.supportR && this.supportR.geometry === origSupportRGeo &&
        this.supportL && this.supportL.geometry === origSupportLGeo,
      );
      const handednessMirrorOk = Boolean(
        primaryMesh && primaryMesh.visible &&
        (!oppositePrimaryMesh || !oppositePrimaryMesh.visible) &&
        (!supportVisible || (supportMesh && supportMesh.visible && (!oppositeSupportMesh || !oppositeSupportMesh.visible))) &&
        (lh ? this.handR.position.x < 0 : this.handR.position.x > 0),
      );
      const sleeveMat = this.armR && this.armR.material ? this.armR.material : null;
      const sleeveColorHex = (sleeveMat && sleeveMat.color && typeof sleeveMat.color.getHexString === 'function')
        ? ('#' + sleeveMat.color.getHexString())
        : '';

      return {
        pose: normPose,
        weaponId: wid,
        leftHand: lh,
        team: tm,
        reusedHandRig,
        handednessMirrorOk,
        appliedMeshes: gloveApplied.appliedMeshes,
        primaryHand: primaryM ? {
          visible: !!primaryMesh.visible,
          min: primaryM.min,
          max: primaryM.max,
          size: primaryM.size,
          center: primaryM.center,
          volume: primaryM.volume,
        } : null,
        supportHand: supportM ? {
          visible: true,
          min: supportM.min,
          max: supportM.max,
          size: supportM.size,
          center: supportM.center,
          volume: supportM.volume,
        } : { visible: false },
        weaponBounds: weaponM ? {
          min: weaponM.min,
          max: weaponM.max,
          size: weaponM.size,
          center: weaponM.center,
          volume: weaponM.volume,
        } : null,
        clearance: {
          primaryHandToGripDist,
          primaryHandToWeaponDist,
          supportHandToWeaponDist,
          primaryCameraNearClearance,
          supportCameraNearClearance,
          overlapRatio,
          zeroNearPlaneClip: primaryCameraNearClearance > 0 && (supportCameraNearClearance === null || supportCameraNearClearance > 0),
        },
        material: {
          gloveId: (mat && mat.userData && mat.userData.gloveId) || gloveApplied.gloveId,
          wear: (mat && mat.userData && typeof mat.userData.wear === 'number') ? mat.userData.wear : gloveApplied.wear,
          requestedWear: gloveApplied.wear,
          baseColor: (gloveMeta && gloveMeta.pbr && gloveMeta.pbr.base) || '',
          accentColor: (gloveMeta && gloveMeta.accent) || '',
          roughness: mat && typeof mat.roughness === 'number' ? round4(mat.roughness) : 0,
          metalness: mat && typeof mat.metalness === 'number' ? round4(mat.metalness) : 0,
          hasTextureMap: Boolean(mat && mat.map),
          matchesAllHandMeshes,
          teamSleeveColor: sleeveColorHex,
        },
      };
    } finally {
      if (hasSettings) {
        Settings.data.leftHand = prevLeftHand;
        if (prevVmFov !== undefined) Settings.data.vmFov = prevVmFov;
      }
    }
  }

  static inspectGlovePose(pose = 'idle', leftHand = false, gloveId = 'tactical_black', wear = 0.08, team = 'CT', opts = {}) {
    const prevActive = ViewModel._activeInstance;
    const targetVm = (opts && opts.vm) ? opts.vm : new ViewModel();
    try {
      return targetVm.inspectGlovePose(pose, leftHand, gloveId, wear, team, opts);
    } finally {
      ViewModel._activeInstance = prevActive;
    }
  }

  // Batch 6 C01 & C02: 统一向武器模型挂载/刷新贴纸层与纯文本自定义铭牌（严格遵守瞄具安全区与他枪隔离）
  applyCosmetics(weaponObj, opts = {}) {
    const m = weaponObj || this.cur;
    if (!m || !m.group || typeof Gunsmith === 'undefined') return null;
    const wid = opts.weaponId || m.id || this.curId || '';
    const lh = opts.leftHand !== undefined
      ? !!opts.leftHand
      : !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand);
    const cv9 = (typeof window !== 'undefined' && window.CosmeticsV9)
      ? window.CosmeticsV9
      : (typeof CosmeticsV9 !== 'undefined' ? CosmeticsV9 : null);

    // C01 贴纸
    const stickers = Array.isArray(opts.stickers)
      ? opts.stickers
      : (cv9 && typeof cv9.getActiveStickers === 'function' ? cv9.getActiveStickers(wid) : []);
    if (typeof Gunsmith.updateStickerLayer === 'function') {
      Gunsmith.updateStickerLayer(m, stickers, {
        weaponId: wid,
        leftHand: lh,
        viewmodel: true,
        bothSides: false,
      });
    }

    // C02 铭牌（拾取他人武器通过 getEffectiveNameTag 展示对方铭牌，绝不覆写本机收藏）
    let tagText = '';
    if (typeof opts.nameTag === 'string') {
      tagText = cv9 && cv9.formatPlainTextNameTag ? cv9.formatPlainTextNameTag(opts.nameTag) : opts.nameTag.trim().slice(0, 20);
    } else if (cv9 && typeof cv9.getEffectiveNameTag === 'function') {
      tagText = cv9.getEffectiveNameTag(opts.weaponInst || { id: wid }, opts.ownSavedTags, opts.ownOwnerId);
    }
    if (typeof Gunsmith.buildNamePlaque === 'function' && typeof Gunsmith.updateNamePlaque === 'function') {
      if (!m.namePlaque) {
        m.namePlaque = Gunsmith.buildNamePlaque(tagText, { leftHand: lh });
        const sideSign = lh ? 1 : -1;
        m.namePlaque.position.set(sideSign * (m.pistol ? 0.017 : 0.0255), m.pistol ? 0.032 : 0.012, m.pistol ? -0.055 : -0.095);
        m.group.add(m.namePlaque);
      } else {
        const sideSign = lh ? 1 : -1;
        m.namePlaque.position.x = sideSign * (m.pistol ? 0.017 : 0.0255);
        Gunsmith.updateNamePlaque(m.namePlaque, tagText, { leftHand: lh });
      }
    }
    return {
      weaponId: wid,
      leftHand: lh,
      stickerCount: m.stickerLayer && m.stickerLayer.userData ? m.stickerLayer.userData.stickers.length : 0,
      nameTag: tagText,
    };
  }

  // Batch 6 C05: 挂件换弹惯性脉冲触发与状态查询
  triggerCharmReloadImpulse(phase = 'magin', strength = 1.0) {
    const m = this.cur;
    if (!m || !m.charmPivot || typeof Gunsmith === 'undefined' || typeof Gunsmith.applyCharmReloadImpulse !== 'function') {
      return null;
    }
    const res = Gunsmith.applyCharmReloadImpulse(m.charmPivot, phase, strength);
    if (res) {
      this._charmReloadTelemetry.lastPhase = res.phase;
      this._charmReloadTelemetry.impulseCount = (this._charmReloadTelemetry.impulseCount || 0) + 1;
      this._charmReloadTelemetry.peakSpeed = Math.max(this._charmReloadTelemetry.peakSpeed || 0, res.speed || 0);
      this._charmReloadTelemetry.lastImpulseT = this.t || 0;
    }
    return res;
  }

  getCharmReloadInertiaState() {
    const m = this.cur;
    const pv = m && m.charmPivot ? m.charmPivot : null;
    const p = pv && pv.userData && pv.userData.charmPhys ? pv.userData.charmPhys : null;
    return {
      active: Boolean(pv),
      charmId: (m && m.charmId) || this.curCharm || 'none',
      rx: p ? p.rx : 0,
      ry: p ? p.ry : 0,
      rz: p ? p.rz : 0,
      vx: p ? p.vx : 0,
      vy: p ? p.vy : 0,
      vz: p ? p.vz : 0,
      speed: p ? Math.hypot(p.vx, p.vy, p.vz) : 0,
      lastPhase: (p && p.lastPhase) || this._charmReloadTelemetry.lastPhase || '',
      impulseCount: (p && p.impulseCount) || this._charmReloadTelemetry.impulseCount || 0,
      peakSpeed: Math.max((p && p.peakSpeed) || 0, this._charmReloadTelemetry.peakSpeed || 0),
    };
  }
  refreshArms() {
    const wantGLB = typeof GLTFCharacters !== 'undefined' && GLTFCharacters.isEnabled() && GLTFCharacters.isReadyArms(this.team);
    if (wantGLB !== !!this._armsAreGLB || (wantGLB && this._armsTeam !== this.team)) {
      this.rebuildArms();
    }
  }
  setEnv(env, sunDir, lightCfg) {
    this.scene.environment = env;
    if (sunDir) this.sunDir = sunDir.clone();
    if (lightCfg) {
      if (lightCfg.sunColor != null) this.sun.color.setHex(lightCfg.sunColor);
      if (lightCfg.hemiSky != null) this.hemi.color.setHex(lightCfg.hemiSky);
      if (lightCfg.hemiGround != null) this.hemi.groundColor.setHex(lightCfg.hemiGround);
      if (typeof lightCfg.sun === 'number') this._sunBase = clamp(lightCfg.sun * 0.72, 1.6, 3.0);
      if (typeof lightCfg.hemi === 'number') this._hemiBase = clamp(0.34 + lightCfg.hemi * 1.25, 0.35, 0.75);
      if (this.rimLight) {
        if (lightCfg.hemiSky != null) this.rimLight.color.setHex(lightCfg.hemiSky).lerp(_vmWhite, 0.38);
        else if (lightCfg.sunColor != null) this.rimLight.color.setHex(lightCfg.sunColor).lerp(_vmWhite, 0.5);
        this._rimBase = clamp(0.55 + (typeof lightCfg.env === 'number' ? lightCfg.env : 0.45) * 0.65, 0.65, 1.05);
      }
      if (this.fillLight) {
        if (lightCfg.hemiGround != null) this.fillLight.color.setHex(lightCfg.hemiGround);
        if (lightCfg.sunColor != null) this.fillLight.color.lerp(_vmTmpCol.setHex(lightCfg.sunColor), 0.36);
        else this.fillLight.color.lerp(_vmWhite, 0.25);
        this._fillBase = clamp(0.32 + (typeof lightCfg.hemi === 'number' ? lightCfg.hemi : 0.14) * 0.75, 0.34, 0.58);
      }
    }
  }
  setFov(hfov4x3, aspect) {
    this._baseVmFov = hfov4x3 || 68;
    if (aspect) this._aspect = aspect;
    const effHfov = lerp(this._baseVmFov, Math.min(this._baseVmFov, 44), clamp(this.adsAmount || 0, 0, 1) * 0.65);
    this.camera.fov = 2 * Math.atan(Math.tan(effHfov * 0.5 * DEG) * 0.75) / DEG;
    this.camera.aspect = this._aspect;
    this.camera.updateProjectionMatrix();
  }

  buildArms() {
    this.rebuildArms();
  }
  rebuildArms() {
    const lh = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand);
    for (const old of [this.armR, this.armL, this.handR, this.handL]) {
      if (!old) continue;
      if (old.parent) old.parent.remove(old);
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(old);
    }

    if (typeof GLTFCharacters !== 'undefined' && GLTFCharacters.isEnabled()) {
      GLTFCharacters.ensureArmsLoaded(this.team);
      const glbArms = GLTFCharacters.getArms(this.team);
      if (glbArms) {
        this.armR = glbArms.sleeve;
        this.armL = glbArms.sleeve.clone(true);
        this.handR = new THREE.Group();
        this.handL = new THREE.Group();
        this.fistR = glbArms.fistR;
        this.fistL = glbArms.fistL;
        this.supportR = glbArms.supportR;
        this.supportL = glbArms.supportL;
        this.dualFistL = glbArms.fistL.clone(true);
        this.dualFistL.visible = false;
        this.fistR.visible = !lh;
        this.fistL.visible = lh;
        this.supportR.visible = !lh;
        this.supportL.visible = lh;
        this.handR.add(this.fistR, this.fistL);
        this.handL.add(this.supportR, this.supportL, this.dualFistL);
        for (const o of [this.armR, this.armL, this.handR, this.handL]) {
          o.traverse((ch) => { if (ch.isMesh) { ch.frustumCulled = false; ch.castShadow = false; } });
          this.root.add(o);
        }
        this._armsAreGLB = true;
        this._armsTeam = this.team;
        this._syncGlovesForTeam();
        return;
      }
    }

    const M = Models.mats();
    const sl = this.team === 'T' ? M.sleeveT : M.sleeveCT;
    // 渐缩前臂战术袖管（肘粗腕细 + 袖口压褶，总长严格等于 0.332m 以匹配 placeArm 缩放）
    const sleevePts = [
      new THREE.Vector2(0.0, -0.166),
      new THREE.Vector2(0.026, -0.162),
      new THREE.Vector2(0.042, -0.145),
      new THREE.Vector2(0.045, -0.105),
      new THREE.Vector2(0.042, -0.025),
      new THREE.Vector2(0.036, 0.065),
      new THREE.Vector2(0.033, 0.112),
      new THREE.Vector2(0.0355, 0.122),
      new THREE.Vector2(0.035, 0.144),
      new THREE.Vector2(0.031, 0.156),
      new THREE.Vector2(0.018, 0.164),
      new THREE.Vector2(0.0, 0.166),
    ];
    const cap = new THREE.LatheGeometry(sleevePts, 18);
    cap.computeVertexNormals();
    const uv = cap.attributes.uv;
    if (uv) {
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 1.15, uv.getY(i) * 1.35);
      uv.needsUpdate = true;
    }
    this.armR = new THREE.Mesh(cap, sl); this.armL = new THREE.Mesh(cap, sl);
    this.armR.frustumCulled = false; this.armL.frustumCulled = false;
    this.handR = new THREE.Group(); this.handL = new THREE.Group();
    this.fistR = this.buildFistMesh(M.glove, 1);
    this.fistL = this.buildFistMesh(M.glove, -1);
    this.fistR.visible = !lh;
    this.fistL.visible = lh;
    this.handR.add(this.fistR, this.fistL);
    this.supportR = this.buildSupportHandMesh(M.glove, 1);
    this.supportL = this.buildSupportHandMesh(M.glove, -1);
    this.supportR.visible = !lh;
    this.supportL.visible = lh;
    // 双持左手专用握柄拳头网格（用于双持贝瑞塔左手握枪）
    this.dualFistL = this.buildFistMesh(M.glove, -1);
    this.dualFistL.visible = false;
    this.handL.add(this.supportR, this.supportL, this.dualFistL);
    for (const o of [this.armR, this.armL, this.handR, this.handL]) this.root.add(o);
    this._armsAreGLB = false;
    this._armsTeam = this.team;
    this._syncGlovesForTeam();
  }
  buildFistMesh(mat, side = 1) {
    const items = [];
    const tmp = new THREE.Object3D();
    const addBox = (w, h, d, r, x, y, z, rx = 0, ry = 0) => {
      tmp.position.set(x, y, z);
      tmp.rotation.set(rx, ry, 0);
      tmp.scale.set(1, 1, 1);
      tmp.updateMatrix();
      items.push({ geo: Models.rbox(w, h, d, r, 2), matrix: tmp.matrix.clone() });
    };
    const segm = (ax, az, bx, bz, y, th, h) => {
      const sax = ax * side, sbx = bx * side;
      const dx = sbx - sax, dz = bz - az, L = Math.hypot(dx, dz);
      addBox(th, h, L + th * 0.6, th * 0.45, (sax + sbx) / 2, y, (az + bz) / 2, 0, Math.atan2(dx, dz));
    };
    addBox(0.025, 0.086, 0.072, 0.01, 0.026 * side, -0.004, 0.012, 0, -0.12 * side);
    addBox(0.012, 0.078, 0.024, 0.005, 0.036 * side, -0.002, -0.008, 0, -0.1 * side);
    addBox(0.03, 0.072, 0.032, 0.012, 0.004 * side, -0.012, 0.03, 0, 0);
    const ys = [0.028, 0.008, -0.012, -0.031], sc = [1, 1.04, 0.98, 0.84];
    for (let i = 0; i < 4; i++) {
      const y = ys[i], k = sc[i], h = i === 3 ? 0.016 : 0.0185;
      segm(0.03, -0.012 * k, 0.004, -0.031 * k, y, 0.02, h);
      segm(0.004, -0.031 * k, -0.022 * k, -0.017 * k, y, 0.018, h * 0.97);
      segm(-0.022 * k, -0.017 * k, -0.022 * k, 0.004, y, 0.016, h * 0.94);
    }
    segm(0.006, 0.032, -0.02, 0.012, 0.042, 0.021, 0.02);
    segm(-0.02, 0.012, -0.028, -0.012, 0.045, 0.018, 0.018);
    addBox(0.054, 0.038, 0.062, 0.014, 0.02 * side, -0.038, 0.048, 0.38, 0);
    const mesh = new THREE.Mesh(Models.mergeGeos(items), mat);
    mesh.frustumCulled = false;
    return mesh;
  }
  buildSupportHandMesh(mat, side = 1) {
    const items = [];
    const tmp = new THREE.Object3D();
    const addBox = (w, h, d, r, x, y, z, rx = 0, ry = 0, rz = 0) => {
      tmp.position.set(x, y, z); tmp.rotation.set(rx, ry, rz); tmp.scale.set(1, 1, 1); tmp.updateMatrix();
      items.push({ geo: Models.rbox(w, h, d, r, 2), matrix: tmp.matrix.clone() });
    };
    addBox(0.072, 0.028, 0.102, 0.012, 0, -0.023, 0.004);
    addBox(0.058, 0.034, 0.048, 0.013, -0.006 * side, -0.026, 0.056, 0.22, 0, 0);
    for (let i = 0; i < 4; i++) {
      const z = -0.034 + i * 0.021;
      const h = i === 3 ? 0.044 : 0.052;
      addBox(0.021, h, 0.0185, 0.0075, 0.035 * side, 0.001, z, 0, 0, 0.12 * side);
    }
    addBox(0.022, 0.046, 0.064, 0.009, -0.034 * side, 0.004, 0.008, -0.12, 0, -0.14 * side);
    const mesh = new THREE.Mesh(Models.mergeGeos(items), mat);
    mesh.frustumCulled = false;
    return mesh;
  }
  buildFist(root, mat, side = 1) {
    root.add(this.buildFistMesh(mat, side));
  }
  buildFlash() {
    const S = Tex.sprites;
    const mk = (tex, w, h) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(5, 3.8, 2.2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })); m.renderOrder = 5; return m; };
    this.flash = new THREE.Group();
    this.flashFront = mk(S.flash, 0.16, 0.16); this.flash.add(this.flashFront);
    const s1 = mk(S.flashSide, 0.22, 0.09); s1.position.z = -0.1; s1.rotation.y = Math.PI / 2; this.flash.add(s1);
    const s2 = mk(S.flashSide, 0.22, 0.09); s2.position.z = -0.1; s2.rotation.order = 'ZYX'; s2.rotation.set(0, Math.PI / 2, Math.PI / 2); this.flash.add(s2);
    this.flashSide1 = s1;
    this.flashSide2 = s2;
    this.flash.visible = false;
    this.root.add(this.flash);
  }
  buildSlashArc() {
    // 第一人称弯曲刀光拖尾条带（亮度严格低于 1.38 Bloom 阈值，防止暗景频闪）
    const segs = 16;
    const pos = new Float32Array((segs + 1) * 2 * 3);
    const uv = new Float32Array((segs + 1) * 2 * 2);
    const idx = [];
    const span = 2.05; // ~117° 弯曲弧带
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = (u - 0.5) * span;
      const taper = Math.sin(u * Math.PI);
      const rIn = 0.105 + (1 - taper) * 0.03;
      const rOut = 0.145 + taper * 0.125;
      const ca = Math.cos(a), sa = Math.sin(a);
      const zCurve = -0.025 * taper;
      const vi = i * 2;
      pos[vi * 3] = sa * rIn;
      pos[vi * 3 + 1] = ca * rIn - 0.15;
      pos[vi * 3 + 2] = zCurve;
      pos[(vi + 1) * 3] = sa * rOut;
      pos[(vi + 1) * 3 + 1] = ca * rOut - 0.15;
      pos[(vi + 1) * 3 + 2] = zCurve - 0.015;
      uv[vi * 2] = u; uv[vi * 2 + 1] = 0;
      uv[(vi + 1) * 2] = u; uv[(vi + 1) * 2 + 1] = 1;
      if (i < segs) {
        idx.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const map = (typeof Tex !== 'undefined' && Tex.sprites && Tex.sprites.slashArc) ? Tex.sprites.slashArc : null;
    this.slashArcMat = new THREE.MeshBasicMaterial({
      map,
      color: new THREE.Color(1.06, 1.14, 1.24),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.slashArc = new THREE.Mesh(geo, this.slashArcMat);
    this.slashArc.visible = false;
    this.slashArc.frustumCulled = false;
    this.slashArc.renderOrder = 6;
    this.root.add(this.slashArc);
  }

  model(id, skinId = 'default', wear = 0) {
    const wq = Math.round(clamp(Number(wear) || 0, 0, 0.75) * 20) / 20;
    const key = id + ':' + (skinId || 'default') + ':' + wq.toFixed(2);
    const keepProceduralOpticVM = typeof Optics !== 'undefined' && Optics.is3dOptic(id);
    if (!keepProceduralOpticVM && typeof GLTFWeapons !== 'undefined' && typeof GLTFWeapons.ensureLoaded === 'function') {
      GLTFWeapons.ensureLoaded(id);
    }
    const wantGLB = !keepProceduralOpticVM && typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled() && GLTFWeapons.isReady(id);
    if (this.models[key] && !!this.models[key].isGLB !== wantGLB) {
      if (this.cur === this.models[key]) {
        this.resetParts(this.cur);
        this.root.remove(this.cur.group);
        this.cur = null;
      }
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(this.models[key].group);
      delete this.models[key];
    }
    if (!this.models[key]) {
      const charmId = typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(id) : 'none';
      const kills = typeof StatTrak !== 'undefined' && StatTrak.get ? StatTrak.get(id) : 0;
      const m = Models.weapon(id, skinId, { viewmodel: true, wear: wq, charm: charmId, kills });
      m.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
      if (m.mag) { m.magBase = m.mag.position.clone(); m.magRotBase = m.mag.rotation.clone(); }
      if (m.magR) { m.magRBase = m.magR.position.clone(); m.magRRotBase = m.magR.rotation.clone(); }
      if (m.magL) { m.magLBase = m.magL.position.clone(); m.magLRotBase = m.magL.rotation.clone(); }
      if (m.slide) m.slideBase = m.slide.position.clone();
      if (m.slideR) m.slideRBase = m.slideR.position.clone();
      if (m.slideL) m.slideLBase = m.slideL.position.clone();
      if (m.rightGun) { m.rightGunBase = m.rightGun.position.clone(); m.rightGunRot = m.rightGun.rotation.clone(); }
      if (m.leftGun) { m.leftGunBase = m.leftGun.position.clone(); m.leftGunRot = m.leftGun.rotation.clone(); }
      if (m.bolt) { m.boltBase = m.bolt.position.clone(); m.boltRot = m.bolt.rotation.clone(); }
      if (m.pump) m.pumpBase = m.pump.position.clone();
      if (m.pin) m.pinBase = m.pin.position.clone();
      if (m.karambit) m.kbRot = m.karambit.rotation.clone();
      if (m.flame) { m.flameBase = m.flame.position.clone(); m.flameRot = m.flame.rotation.clone(); }
      if (m.belt) m.beltBase = m.belt.position.clone();
      if (m.barrel) m.barrelBase = m.barrel.position.clone();
      if (m.sheath) m.sheathBase = m.sheath.position.clone();
      if (m.clawsR) { m.clawsRBase = m.clawsR.position.clone(); m.clawsRRot = m.clawsR.rotation.clone(); }
      if (m.clawsL) { m.clawsLBase = m.clawsL.position.clone(); m.clawsLRot = m.clawsL.rotation.clone(); }
      if (m.lever) { m.leverBase = m.lever.position.clone(); m.leverRot = m.lever.rotation.clone(); }
      if (m.shieldBody) { m.shieldBase = m.shieldBody.position.clone(); m.shieldRot = m.shieldBody.rotation.clone(); }
      if (m.charge) {
        let cMat = null;
        m.charge.traverse((o) => {
          if (o.isMesh && o.material) {
            if (!cMat) cMat = o.material.clone();
            o.material = cMat;
          }
        });
        if (m.spark && cMat) {
          m.spark.traverse((o) => { if (o.isMesh && o.material) o.material = cMat; });
        }
        m.chargeMat = cMat;
      }
      this.models[key] = m;
    }
    return this.models[key];
  }
  resetParts(m) {
    if (!m) return;
    if (m.mag && m.magBase) {
      m.mag.position.copy(m.magBase);
      if (m.magRotBase) m.mag.rotation.copy(m.magRotBase);
      m.mag.visible = true;
    }
    if (m.magR && m.magRBase) {
      m.magR.position.copy(m.magRBase);
      if (m.magRRotBase) m.magR.rotation.copy(m.magRRotBase);
      m.magR.visible = true;
    }
    if (m.magL && m.magLBase) {
      m.magL.position.copy(m.magLBase);
      if (m.magLRotBase) m.magL.rotation.copy(m.magLRotBase);
      m.magL.visible = true;
    }
    if (m.cylinder) { m.cylinder.position.x = 0; }
    if (m.slide && m.slideBase) m.slide.position.copy(m.slideBase);
    if (m.slideR && m.slideRBase) m.slideR.position.copy(m.slideRBase);
    if (m.slideL && m.slideLBase) m.slideL.position.copy(m.slideLBase);
    if (m.rightGun && m.rightGunBase) { m.rightGun.position.copy(m.rightGunBase); m.rightGun.rotation.copy(m.rightGunRot); }
    if (m.leftGun && m.leftGunBase) { m.leftGun.position.copy(m.leftGunBase); m.leftGun.rotation.copy(m.leftGunRot); }
    if (m.bolt && m.boltBase) {
      m.bolt.position.copy(m.boltBase);
      if (m.boltRot) m.bolt.rotation.copy(m.boltRot);
    }
    if (m.pump && m.pumpBase) m.pump.position.copy(m.pumpBase);
    if (m.pin) {
      m.pin.visible = true;
      if (m.pinBase) m.pin.position.copy(m.pinBase);
      else m.pin.position.x = -0.018;
    }
    if (m.bfly) {
      if (m.bfly.blade) m.bfly.blade.rotation.x = 0;
      if (m.bfly.bite) m.bfly.bite.rotation.x = 0;
    }
    if (m.karambit) {
      if (m.kbRot) m.karambit.rotation.copy(m.kbRot);
      else m.karambit.rotation.x = 0;
    }
    if (m.belt && m.beltBase) m.belt.position.copy(m.beltBase);
    if (m.barrel && m.barrelBase) m.barrel.position.copy(m.barrelBase);
    if (m.sheath && m.sheathBase) { m.sheath.position.copy(m.sheathBase); m.sheath.visible = false; }
    if (m.hammer) m.hammer.rotation.set(0, 0, 0);
    if (m.clawsR && m.clawsRBase) { m.clawsR.position.copy(m.clawsRBase); m.clawsR.rotation.copy(m.clawsRRot); }
    if (m.clawsL && m.clawsLBase) { m.clawsL.position.copy(m.clawsLBase); m.clawsL.rotation.copy(m.clawsLRot); }
    if (m.lever && m.leverBase) { m.lever.position.copy(m.leverBase); if (m.leverRot) m.lever.rotation.copy(m.leverRot); }
    if (m.shieldBody && m.shieldBase) { m.shieldBody.position.copy(m.shieldBase); if (m.shieldRot) m.shieldBody.rotation.copy(m.shieldRot); }
    if (m.flame && m.flameBase) {
      m.flame.position.copy(m.flameBase);
      if (m.flameRot) m.flame.rotation.copy(m.flameRot);
      m.flame.scale.set(1, 1, 1);
    }
  }
  setWeapon(id, skinId = 'default', wear, charmId) {
    const sk = skinId || (typeof Skins !== 'undefined' ? Skins.forWeapon(id) : 'default');
    const wVal = wear != null ? wear : (typeof Skins !== 'undefined' && Skins.wearForWeapon ? Skins.wearForWeapon(id) : 0);
    const wq = Math.round(clamp(Number(wVal) || 0, 0, 0.75) * 20) / 20;
    const rawCharm = charmId !== undefined
      ? charmId
      : (typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(id) : 'none');
    const ch = (typeof Skins !== 'undefined' && Skins.normalizeCharm) ? Skins.normalizeCharm(rawCharm) : (rawCharm || 'none');
    const keepProceduralOpticVM = typeof Optics !== 'undefined' && Optics.is3dOptic(id);
    const wantGLB = !keepProceduralOpticVM && typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled() && GLTFWeapons.isReady(id);
    if (this.curId === id && this.curSkin === sk && this.curWear === wq && this.cur && !!this.cur.isGLB === wantGLB) {
      if (typeof this.cur.attachCharm === 'function' && (this.cur.charmId || 'none') !== ch) {
        this.cur.attachCharm(ch);
      }
      this.curCharm = ch;
      return;
    }
    if (this.cur) {
      this.resetParts(this.cur);
      this.root.remove(this.cur.group);
    }
    this.cur = this.model(id, sk, wq); this.curId = id; this.curSkin = sk; this.curWear = wq; this.curCharm = ch;
    if (this.cur && typeof this.cur.attachCharm === 'function' && (this.cur.charmId || 'none') !== ch) {
      this.cur.attachCharm(ch);
    }
    this.root.add(this.cur.group);
    this.resetParts(this.cur);
    this.cur.group.visible = true;
    this._lastCosmeticSig = '';
    this.applyCosmetics(this.cur, { weaponId: id });
    this.clearPendingShells();
    this.barrelHeat = 0;
    this.heatEmitAcc = 0;
    this.wallPull = 0;
    this._resetScreenPunch();
    if (this.heatShimmerMesh) this.heatShimmerMesh.visible = false;
  }
  invalidateWeapon(id) {
    const prefix = id ? id + ':' : '';
    const wasCur = this.cur && (!id || this.curId === id);
    const prevId = this.curId;
    const prevSkin = this.curSkin;
    const prevWear = this.curWear;
    const prevCharm = this.curCharm;
    if (wasCur) {
      this.resetParts(this.cur);
      this.root.remove(this.cur.group);
      this.cur = null;
    }
    for (const k of Object.keys(this.models)) {
      if (!prefix || k.startsWith(prefix)) {
        if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(this.models[k].group);
        delete this.models[k];
      }
    }
    if (wasCur && prevId) {
      this.curId = null;
      this.setWeapon(prevId, prevSkin, prevWear, prevCharm);
    }
  }

  handle(ev, actor) {
    const wid = ev.id || (actor && actor.weapon && actor.weapon.id);
    const sk = (wid && actor && actor.skinOf)
      ? actor.skinOf(wid)
      : (wid && typeof Skins !== 'undefined' ? Skins.forWeapon(wid) : 'default');
    const wVal = (wid && actor && actor.wearOf)
      ? actor.wearOf(wid)
      : (wid && typeof Skins !== 'undefined' && Skins.wearForWeapon ? Skins.wearForWeapon(wid) : 0);
    const chVal = (wid && actor && actor.charmOf)
      ? actor.charmOf(wid)
      : (wid && typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(wid) : 'none');
    switch (ev.t) {
      case 'draw':
        this.resetParts(this.cur);
        this.setWeapon(ev.id, sk, wVal, chVal);
        this.resetParts(this.cur);
        this.drawT = 0;
        this.bfAnim = ev.id === 'butterfly' ? { k: 'draw', t: 0, s: {} } : null;
        this.kbAnim = ev.id === 'karambit' ? { k: 'draw', t: 0, s: {} } : null;
        this.knifeDrawT = ev.id === 'knife' ? 0 : 1;
        this.m9DrawT = ev.id === 'm9' ? 0 : 1;
        this.katanaDrawT = ev.id === 'katana' ? 0 : 1;
        this.tomahawkDrawT = ev.id === 'tomahawk' ? 0 : 1;
        this.knifeHitstop = 0; this.knifeBounce = 0; this.knifeFlash = 0;
        if (typeof Sound !== 'undefined' && Sound.has) {
          if (ev.id === 'knife' && Sound.has('knife_deploy')) Sound.play('knife_deploy', { vol: 0.56 });
          else if (ev.id === 'm9' && Sound.has('m9_flip')) Sound.play('m9_flip', { vol: 0.55 });
          else if (ev.id === 'katana' && Sound.has('katana_draw')) Sound.play('katana_draw', { vol: 0.62 });
          else if (ev.id === 'tomahawk' && Sound.has('knife_deploy')) Sound.play('knife_deploy', { vol: 0.52, rate: 0.78 });
        }
        this.drawDur = Math.max(0.35, ((WEAPONS[ev.id] && WEAPONS[ev.id].draw) || 1) * 0.6);
        this.reload = null; this.inspect = -1; this.knife = null; this.nade = null; this.plant = -1;
        this.clearPendingShells();
        this.katanaInspect = -1; this.tomahawkInspect = -1;
        this.bolt = -1; this.pump = -1; this.shellTilt = 0; this.shellReloadBlend = 0;
        this.slideBack = 0; this.slideBackR = 0; this.slideBackL = 0; this.boltKick = 0;
        this.zeusFlash = 0; this.opticBlend = 0; this.adsAmount = 0;
        this.beltShake = 0; this.barrettKick = 0; this.revHammer = 0; this.revFanT = 0;
        break;
      case 'fire': {
        const def = WEAPONS[ev.id];
        if (!def) break;
        const heavy = def.id === 'barrett' ? 4.4
          : def.id === 'scar20' ? 2.15
            : def.type === 'sniper' ? 3.0
              : def.id === 'aa12' ? 1.85
                : def.id === 'xm1014' ? 2.35
                  : def.type === 'shotgun' ? 2.75
                    : def.id === 'revolver' ? 2.95
                      : def.id === 'deagle' ? 2.55
                        : def.id === 'elite' ? 1.15
                          : def.type === 'lmg' ? 1.48
                            : def.type === 'zeus' ? 1.65
                              : def.id === 'ak47' ? 1.55
                                : def.id === 'galil' ? 1.38
                                  : def.id === 'sg553' ? 1.18
                                    : def.id === 'aug' ? 1.10
                                      : def.id === 'vector' ? 0.85
                                        : def.type === 'rifle' ? 1.28
                                          : def.type === 'smg' ? 1.05 : 1.32;
        const supMul = def.suppressed ? 0.82 : 1;
        const scMul = (actor && actor.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
        // 3D ADS 状态下视角后坐力紧致向后冲，避免镜筒剧烈跳出视线中心
        const adsMul = 1 - 0.52 * clamp(this.opticBlend || 0, 0, 1);
        const negevTight = (def.negevRamp && actor && actor.recoilIdx >= (def.negevRampShots || 10)) ? 0.42 : 1;
        const kMul = supMul * scMul * adsMul * negevTight;
        const reuseFeel = this._lastFeelObj && Math.abs((this.t || 0) - (this._lastFeelT || -1)) <= 0.020;
        const feel = reuseFeel ? this._lastFeelObj : this.onWeaponFireFeel(def, { scoped: !!(actor && actor.scoped) });
        this.kickZ.v += (1.75 * heavy + rand(0, 0.35)) * supMul * scMul * feel.kickZ;
        this.kickY.v += (0.48 * heavy + rand(0, 0.16)) * kMul * feel.kickY;
        this.kickRX.v += (5.8 * heavy + rand(0, 1.8)) * kMul * feel.kickRX;
        this.kickRY.v += rand(-1.9, 1.9) * Math.sqrt(heavy) * scMul * adsMul * negevTight * feel.kickRY;
        this.kickRZ.v += (rand(-1.8, 2.4) + 0.55) * Math.sqrt(heavy) * scMul * adsMul * negevTight * feel.kickRZ;

        // 双持贝瑞塔左右交替后坐与套筒动作
        if (def.dualWield && this.cur && this.cur.dualWield) {
          this.dualSide = ev.hand != null ? (ev.hand & 1) : ((this.dualSide + 1) & 1);
          if (this.dualSide === 1) {
            this.dualKickL.v += 2.8;
            this.slideBackL = 1;
          } else {
            this.dualKickR.v += 2.8;
            this.slideBackR = 1;
          }
        }
        // R8 左轮 8 发弹巢旋转 45° + 击锤击落 / 扇击拨锤动画
        if (def.id === 'revolver') {
          this.revCylTarget += (Math.PI * 2) / 8;
          this.revHammer = 0;
          if (ev.fan) this.revFanT = 1.0;
        }
        // 机枪黄铜弹链高频抖动
        if (def.type === 'lmg') this.beltShake = 1.0;
        // 巴雷特短后坐枪管复进
        if (def.id === 'barrett') this.barrettKick = 1.0;
        if (def.id === 'lever_rifle') this.leverAnim = 1.0;
        if (def.id === 'throwing_knife') this.tkThrowAnim = 1.0;
        if (ev.doubleBarrel) {
          this.kickZ.v += 2.2;
          this.kickRX.v += 6.5;
        }
        // G02 枪管积热
        this.barrelHeat = clamp((this.barrelHeat || 0) + ViewModel.heatGainFor(def), 0, 1);

        if (def.type === 'zeus') {
          this.zeusFlash = 1.0;
          this.flashT = 1.0;
        } else if (!def.suppressed) {
          this.flashT = 0;
          this.flashRoll = Math.random() * Math.PI * 2;
          const s = rand(0.92, 1.35) * (def.id === 'barrett' ? 2.25 : def.type === 'sniper' ? 1.7 : def.type === 'shotgun' ? 1.45 : def.type === 'lmg' ? 1.32 : def.type === 'pistol' ? 0.88 : 1.08);
          this.flash.scale.set(s, s, s);
        } else {
          this.flashT = 0.6;
        }
        if (this.cur && this.cur.slide && !def.dualWield) this.slideBack = ev.empty ? 2 : 1;
        if (this.cur && this.cur.bolt && (def.type !== 'sniper' || def.autoSniper || def.heavySniper)) this.boltKick = 1;
        if (def.type === 'sniper' && !def.autoSniper && !def.heavySniper) { this.bolt = -0.32; this.boltSnd = false; }
        if (def.type === 'shotgun' && this.cur && this.cur.pump) { this.pump = -0.18; this.pumpSnd = false; }
        if (this.reload) this._cancelReload();
        this.inspect = -1;
        break;
      }
      case 'charge':
        this.revHammer = clamp(ev.v != null ? ev.v : 1, 0, 1);
        break;
      case 'reload': this.reload = { t: 0, dur: ev.dur, empty: ev.empty, id: ev.id, shell: !!(WEAPONS[ev.id] && WEAPONS[ev.id].shellReload), s: {} }; this.inspect = -1; break;
      case 'shellLoad': {
        this.shellTilt = 1.0;
        if (this.reload && this.reload.shell) {
          this.reload.t = 0.25;
        } else {
          const d = WEAPONS[ev.id || this.curId];
          this.reload = { t: 0.25, dur: (d && d.reload) || 0.48, empty: false, id: ev.id || this.curId, shell: true, s: {} };
        }
        break;
      }
      case 'pump':
        this.reload = null;
        if (this.cur && this.cur.pump) { this.pump = 0; this.pumpSnd = true; }
        else if (this.cur && this.cur.bolt) { this.boltKick = 1; }
        break;
      case 'inspect':
        if (this.curId === 'butterfly') { if (!this.bfAnim) this.bfAnim = { k: 'inspect', t: 0, s: {} }; }
        else if (this.curId === 'karambit') { if (!this.kbAnim) this.kbAnim = { k: 'inspect', t: 0, s: {} }; }
        else if (this.curId === 'katana') {
          if (this.katanaInspect < 0) {
            this.katanaInspect = 0;
            this._katSnd = {};
          }
        } else if (this.curId === 'tomahawk') {
          if (this.tomahawkInspect < 0) {
            this.tomahawkInspect = 0;
            if (typeof Sound !== 'undefined' && Sound.has && Sound.has('tomahawk_chop')) Sound.play('tomahawk_chop', { vol: 0.42, rate: 1.25 });
          }
        } else if (!this.reload) this.inspect = 0;
        break;
      case 'slash': case 'stab':
        this.knife = { t: 0, type: ev.t, n: ev.n || 0, id: ev.id || this.curId, s: {} };
        this.inspect = -1;
        this.katanaInspect = -1;
        this.tomahawkInspect = -1;
        this.knifeDrawT = 1;
        this.m9DrawT = 1;
        this.katanaDrawT = 1;
        this.tomahawkDrawT = 1;
        this.knifeBounce = 0;
        if (this.bfAnim) this.bfAnim = null;
        if (this.kbAnim) this.kbAnim = null;
        break;
      case 'knife_hit': {
        const kind = ev.kind || 'wall';
        const heavy = !!ev.heavy;
        const dir = ev.dir || 1;
        if (kind === 'flesh' || kind === 'backstab') {
          const hs = kind === 'backstab' ? 0.072 : heavy ? 0.056 : 0.036;
          this.knifeHitstop = hs;
          this.knifeHitstopMax = hs;
          const w = kind === 'backstab' ? 1.55 : heavy ? 1.25 : 0.78;
          this.kickZ.v += 1.45 * w;
          this.kickY.v -= 0.55 * w;
          this.kickRX.v -= 3.6 * w;
          this.kickRY.v += dir * 2.4 * w;
          this.kickRZ.v -= dir * 3.8 * w;
          this.knifeFlash = kind === 'backstab' ? 1.0 : heavy ? 0.75 : 0.45;
        } else {
          const isMetal = kind === 'metal';
          const hs = isMetal ? (heavy ? 0.058 : 0.042) : (heavy ? 0.046 : 0.030);
          this.knifeHitstop = hs;
          this.knifeHitstopMax = hs;
          const w = isMetal ? (heavy ? 1.32 : 0.92) : (heavy ? 1.04 : 0.72);
          this.knifeBounce = clamp(w, 0.55, 1.32);
          this.knifeBounceDir = dir;
          this.kickZ.v += 2.35 * w;
          this.kickY.v += 0.95 * w;
          this.kickRX.v += 5.2 * w;
          this.kickRY.v -= dir * 3.2 * w;
          this.kickRZ.v += dir * 4.0 * w;
          this.knifeFlash = isMetal ? 0.58 : 0.28;
        }
        break;
      }
      case 'double_fire':
        this.kickZ.v += 2.6;
        this.kickRX.v += 7.2;
        this.flashT = 0;
        break;
      case 'lever_cycle':
        this.leverAnim = 1.0;
        break;
      case 'shield_toggle':
        break;
      case 'throwing_knife_throw':
        this.tkThrowAnim = 1.0;
        break;
      case 'pin': this.nade = { s: 'pin', t: 0 }; break;
      case 'throw': this.nade = { s: 'throw', t: 0 }; break;
      case 'plant': this.plant = 0; break;
      case 'plantcancel': this.plant = -1; break;
      case 'land': this.land.v -= clamp(ev.v * 0.135, 0, 1.65); break;
      case 'jump': this.land.v += 0.34; break;
      case 'slide': this.slideDir = actor.slideRollDir; break;
      default: break;
    }
  }

  update(dt, actor, camQuat, mdx, mdy, sunVis) {
    ViewModel._activeInstance = this;
    this.t += dt;
    this._decayScreenPunch(dt);

    const lhLight = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand);
    if (this.rimLight) this.rimLight.position.x = lhLight ? 1.6 : -1.6;
    if (this.fillLight) this.fillLight.position.x = lhLight ? -1.45 : 1.45;
    const qIn = (camQuat && camQuat.quaternion) ? camQuat.quaternion : camQuat;
    if (qIn && Number.isFinite(qIn.x) && Number.isFinite(qIn.y) && Number.isFinite(qIn.z) && Number.isFinite(qIn.w)) {
      this.camera.quaternion.copy(qIn);
    }
    this.camera.updateMatrixWorld(true);
    if (this.sunDir) { this.sun.position.copy(this.sunDir).multiplyScalar(10); }
    const sv = sunVis != null ? sunVis : 1;
    this.sun.intensity = this._sunBase * (0.26 + 0.74 * sv);
    this.hemi.intensity = this._hemiBase * (0.78 + 0.28 * sv);
    if (this.rimLight) this.rimLight.intensity = this._rimBase * (0.68 + 0.32 * sv);
    if (this.fillLight) this.fillLight.intensity = this._fillBase * (0.72 + 0.28 * sv);
    if (actor.team && this.team !== actor.team) this.setTeam(actor.team);
    if (this._lastActor !== actor) {
      this._lastActor = actor;
      this.resetParts(this.cur);
      this.drawT = 1; this.reload = null; this.inspect = -1; this.knife = null; this.nade = null; this.plant = -1;
      this.bolt = -1; this.pump = -1; this.shellTilt = 0; this.shellReloadBlend = 0;
      this.opticBlend = 0; this.adsAmount = 0;
      this.slideBack = 0; this.slideBackR = 0; this.slideBackL = 0; this.boltKick = 0;
      this.zeusFlash = 0; this.bfAnim = null; this.kbAnim = null;
      this.katanaInspect = -1; this.tomahawkInspect = -1;
      this.knifeDrawT = 1; this.m9DrawT = 1; this.katanaDrawT = 1; this.tomahawkDrawT = 1;
      this.knifeHitstop = 0; this.knifeBounce = 0; this.knifeFlash = 0;
      this.flashT = 1;
    }
    if (actor.events && actor.events.length) {
      if (actor.remote) {
        for (const ev of actor.events) {
          if (!this._seenEv.has(ev)) { this._seenEv.add(ev); this.handle(ev, actor); }
        }
      } else {
        for (const ev of actor.events) this.handle(ev, actor);
        actor.events.length = 0;
      }
    }
    if (actor.weapon) {
      const wid = actor.weapon.id;
      const wantSk = actor.skinOf
        ? actor.skinOf(wid)
        : (typeof Skins !== 'undefined' ? Skins.forWeapon(wid) : 'default');
      const wantWear = actor.wearOf
        ? actor.wearOf(wid)
        : (typeof Skins !== 'undefined' && Skins.wearForWeapon ? Skins.wearForWeapon(wid) : 0);
      const wantCharm = actor.charmOf
        ? actor.charmOf(wid)
        : (typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(wid) : 'none');
      const wq = Math.round(clamp(Number(wantWear) || 0, 0, 0.75) * 20) / 20;
      if (this.curId !== wid || this.curSkin !== wantSk || this.curWear !== wq || this.curCharm !== wantCharm) {
        this.setWeapon(wid, wantSk, wq, wantCharm);
      }
    }
    if (!this.cur) return;
    const def = actor.def, id = this.curId, m = this.cur;

    // 实时同步当前装备挂件与 3D OLED StatTrak 击杀数（支持本机、TestFire 临时预览与 1P 观战远端挂件，绝不串味）
    if (m.attachCharm) {
      const wantCharm = actor.charmOf
        ? actor.charmOf(id)
        : (actor.isPlayer && typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(id) : 'none');
      if ((m.charmId || 'none') !== wantCharm) m.attachCharm(wantCharm);
    }
    if (m.statTrak && typeof Gunsmith !== 'undefined' && Gunsmith.updateStatTrak) {
      const kCount = actor.isPlayer && typeof StatTrak !== 'undefined' && StatTrak.get ? StatTrak.get(id) : 0;
      Gunsmith.updateStatTrak(m.statTrak, kCount, false);
    }
    // Batch 6 C01/C02: 实时同步当前武器贴纸与铭牌（切皮肤、左右手切换或拾取他枪均保持正确状态）
    const cv9 = (typeof window !== 'undefined' && window.CosmeticsV9)
      ? window.CosmeticsV9
      : (typeof CosmeticsV9 !== 'undefined' ? CosmeticsV9 : null);
    if (cv9) {
      const lhNow = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand);
      const effTag = cv9.getEffectiveNameTag(actor.weapon || { id }, undefined, actor.isPlayer ? 'local' : (actor.id || ''));
      const stickersNow = actor.isPlayer ? cv9.getActiveStickers(id) : [];
      const sig = `${id}|${this.curSkin}|${lhNow ? 1 : 0}|${effTag}|${JSON.stringify(stickersNow)}`;
      if (sig !== this._lastCosmeticSig) {
        this._lastCosmeticSig = sig;
        this.applyCosmetics(m, {
          weaponId: id,
          leftHand: lhNow,
          stickers: stickersNow,
          nameTag: effTag,
          weaponInst: actor.weapon,
        });
      }
    }

    // 区分真 3D 光学 ADS（AUG / SG553 / P90 / Vector / Mk14 1.6x 低倍 / Crossbow）与双阶全屏高倍狙击镜（SSG08 / AWP / SCAR20 / Barrett / Mk14 4.2x 高倍）
    const isDmrLowMag = def.opticType === 'dmr' && (actor.scoped === 1 || !actor.scoped);
    const is3dOptic = !!(
      isDmrLowMag
      || (def.opticType && def.opticType !== 'sniper' && def.opticType !== 'dmr')
      || (typeof Optics !== 'undefined' && Optics.is3dOptic && Optics.is3dOptic(id))
      || def.scopeOverlay === 'dot'
    );
    const isOpticScope = !!(actor.scoped && is3dOptic);
    const type = def.type;
    const wWeight = type === 'sniper' || type === 'lmg' ? 1.28 : type === 'rifle' || type === 'shotgun' ? 1.05 : type === 'smg' ? 0.92 : 0.78;
    const hs = actor.hspeed ? actor.hspeed() : 0;
    const frac = clamp(hs / Math.max(def.speed || 220 * U, 1), 0, 1.45);
    const sxIn = actor.isPlayer ? (mdx || 0) : 0;
    const syIn = actor.isPlayer ? (mdy || 0) : 0;
    this.swayX = damp(this.swayX, clamp(-sxIn * 0.00075 * wWeight, -0.088, 0.088), 10, dt);
    this.swayY = damp(this.swayY, clamp(-syIn * 0.00072 * wWeight, -0.072, 0.072), 10, dt);

    // CS2 速度/腾空驱动动态开镜虚化与微呼吸惯性（在 sniper 隐藏 3D 枪模前先更新，确保 Canvas 狙击镜实时获取！）
    const rawBlur = (!actor.onGround ? 0.92 : 0)
      + clamp(Math.max(0, frac - 0.14) * 1.05, 0, 1.0)
      + clamp((Math.abs(this.swayX) + Math.abs(this.swayY)) * 1.8, 0, 0.25);
    this._opticBlur = damp(this._opticBlur || 0, clamp(rawBlur, 0, 1), 14, dt);
    const breathAmp = actor.duckAmt > 0.5 ? 0.55 : 1.0;
    const os = this._opticSway;
    os.swayX = this.swayX;
    os.swayY = this.swayY;
    os.breathX = Math.sin(this.t * 1.18) * 0.0045 * breathAmp;
    os.breathY = Math.cos(this.t * 1.72) * 0.0060 * breathAmp;
    os.moveFrac = frac;
    os.blur = this._opticBlur;
    os.recoilKick = clamp(Math.abs(this.kickRX.x) * 0.22 + Math.abs(this.kickZ.x) * 0.35, 0, 1);

    this.hidden = (!!actor.scoped && !is3dOptic) || !actor.alive;
    this.root.visible = !this.hidden;
    // G02 枪管散热衰减 & 隐藏/开镜/低画质状态热浪清理
    if (this.barrelHeat > 0) {
      this.barrelHeat = Math.max(0, this.barrelHeat - dt * (0.14 + 0.22 * this.barrelHeat));
    }
    if (!actor.alive) {
      this.barrelHeat = 0;
      this.wallPull = 0;
    }
    if (this.hidden) {
      this.flash.visible = false;
      if (this.slashArc) this.slashArc.visible = false;
      if (this.heatShimmerMesh) this.heatShimmerMesh.visible = false;
      this.mflight.intensity = 0;
      this.adsAmount = actor.alive && actor.scoped ? 1 : 0;
      os.adsAmount = this.adsAmount;
      if (!actor.alive && this.pendingShells.length) this.clearPendingShells();
      else if (actor.alive && this.pendingShells.length && typeof Effects !== 'undefined' && Effects.shell) {
        this._tickPendingShells(dt, actor, this.camera.quaternion);
      }
      // 狙击镜开镜态持续推进后坐弹簧，确保开火震动反馈至 Canvas 狙击镜
      this.kickZ.update(dt); this.kickY.update(dt);
      this.kickRX.update(dt); this.kickRY.update(dt); this.kickRZ.update(dt);
      return;
    }
    if (this.pendingShells.length && typeof Effects !== 'undefined' && Effects.shell) {
      this._tickPendingShells(dt, actor, this.camera.quaternion);
    }

    const S = Settings.data;
    const lh = !!S.leftHand;

    // 真 3D ADS 高阻尼弹簧平滑插值（优先支持 actor.adsAmount 连续状态，回退 actor.scoped）
    const wantAds = isOpticScope
      ? 1
      : (is3dOptic && typeof actor.adsAmount === 'number' ? clamp(actor.adsAmount, 0, 1) : 0);
    if (wantAds > 0.05 && this.inspect >= 0) this.inspect = -1;
    this.opticBlend = damp(this.opticBlend, wantAds, 16, dt);
    const ob = is3dOptic ? easeInOut(clamp(this.opticBlend, 0, 1)) : 0;
    this.adsAmount = ob;
    os.adsAmount = ob;

    // 匹配 Optics.SCOPE_SPECS 精密通光视野的动态 ViewModel FOV（AUG 36° / SG553 34° / Holo 54°）
    const optSpec = (typeof Optics !== 'undefined' && Optics.getScopeSpec) ? Optics.getScopeSpec(id) : null;
    const adsVmFov = (optSpec && optSpec.adsVmFov)
      || (def.opticType === 'sg553' ? 34 : def.opticType === 'aug' ? 36 : 54);
    const wantVmFov = lerp(S.vmFov || this._baseVmFov || 68, Math.min(S.vmFov || 68, adsVmFov), ob);
    const tgtCamFov = 2 * Math.atan(Math.tan(wantVmFov * 0.5 * DEG) * 0.75) / DEG;
    // 只收短持枪相机的远裁面。物镜之前的枪口、导轨和火光不会投进通光孔。
    const far = ob > 0.5 ? lerp(1.2, optSpec?.opticType === 'holo' ? 0.112 : 0.21, (ob - 0.5) * 2) : 20;
    if (Math.abs(this.camera.fov - tgtCamFov) > 0.05 || Math.abs(this.camera.far - far) > 0.0005) {
      this.camera.far = far;
      this.camera.fov = tgtCamFov;
      this.camera.updateProjectionMatrix();
    }

    const adsDamp = 1 - 0.84 * ob;
    const pose = ViewModel.POSE[id] || ViewModel.POSE[type] || ViewModel.POSE.rifle;
    const pos = _vmP.fromArray(pose.p), rot = _vmR.fromArray(pose.r);
    pos.x += (S.vmX - 1) * 0.008 * (1 - ob);
    pos.z -= (S.vmY - 1) * 0.01 * (1 - ob);
    pos.y += (S.vmZ + 1) * 0.008 * (1 - ob);

    // G05 近墙枪械柔顺回收（仅视觉，开镜/狙击/关闭开关自动归零，绝不改弹道与视角）
    const wThresh = ViewModel.wallThresholdFor(id, type);
    const wdRaw = (actor && Number.isFinite(actor.wallDistanceM)) ? actor.wallDistanceM : this.wallDistanceM;
    const wallOn = S.v8FeelFx !== false && S.v8WallPullback !== false && wThresh > 0 && !actor.scoped && (actor.zoom || 0) === 0;
    let targetPull = 0;
    if (wallOn && wdRaw != null && Number.isFinite(wdRaw)) {
      const dead = 0.02;
      if (wdRaw < wThresh - (this.wallPull > 0.01 ? -dead : dead)) {
        targetPull = clamp((wThresh - wdRaw) / Math.max(0.28, wThresh - 0.16), 0, 1);
      }
    }
    this.wallPull = damp(this.wallPull || 0, targetPull, targetPull > (this.wallPull || 0) ? 14 : 10, dt);
    const pullEff = this.wallPull * (1 - clamp(ob * 1.4, 0, 1));
    if (pullEff > 0.002) {
      // 标准右手空间计算；左手持枪由下方 2167 统一单次镜像，避免双重取反
      pos.z += pullEff * 0.135;
      pos.y -= pullEff * 0.045;
      pos.x -= pullEff * 0.032;
      rot.x += pullEff * 0.42;
      rot.y -= pullEff * 0.14;
      rot.z += pullEff * 0.16;
    }

    // G02 枪口上升细烟（低画质降频，热浪面片延后至 m.group.updateMatrix() 后零滞后定位）
    if (this.barrelHeat > 0.28 && S.v8FeelFx !== false && !this.hidden && typeof Effects !== 'undefined' && Effects.muzzleWisp) {
      const rate = S.quality === 'low' ? 2.8 : 6.0;
      this.heatEmitAcc += dt * rate * this.barrelHeat;
      if (this.heatEmitAcc >= 1) {
        this.heatEmitAcc -= 1;
        const mw = new THREE.Vector3();
        this.muzzleWorld(mw).add(this._worldCamPos(actor, _vmT2));
        Effects.muzzleWisp(mw, this.barrelHeat, { scoped: ob > 0.4 || (actor.zoom || 0) > 0 });
      }
    } else {
      this.heatEmitAcc = 0;
    }

    // 走动摆动、武器重量惯性与横移微倾
    if (this.fireVib > 0.00005) {
      this.fireVib = Math.max(0, this.fireVib * Math.exp(-18 * dt));
      const vib = this.fireVib * (1 - clamp(ob * 0.85, 0, 0.85));
      const ph = this.t * (this.fireVibFreq || 36) + (this.fireVibPhase || 0);
      pos.x += Math.sin(ph) * vib * 0.65;
      pos.y += Math.cos(ph * 1.35) * vib * 0.85;
      rot.z += Math.sin(ph * 0.9) * vib * 4.2;
    }
    const bobAmt = (S.vmBob ? frac * (actor.onGround ? 1 : 0.2) * (1 - actor.slideAmt) : 0) * adsDamp;
    this.bob += hs * dt * 1.62 * (actor.onGround ? 1 : 0.2);
    const sb = Math.sin(this.bob), cb = Math.cos(this.bob * 2);
    pos.x += sb * 0.0115 * bobAmt;
    pos.y += (cb * 0.5 - 0.5) * 0.013 * bobAmt + 0.003 * bobAmt;
    pos.z += Math.sin(this.bob * 2 + 0.6) * 0.004 * bobAmt;
    rot.z += sb * 0.022 * bobAmt;
    rot.x += cb * 0.008 * bobAmt;

    const sy = Math.sin(actor.yaw), cy = Math.cos(actor.yaw);
    const latV = (actor.vel.x * cy - actor.vel.z * sy) / Math.max(def.speed, 1);
    const fwdV = (-actor.vel.x * sy - actor.vel.z * cy) / Math.max(def.speed, 1);
    this.moveLagX = damp(this.moveLagX, clamp(-latV * 0.014 * wWeight, -0.022, 0.022), 11, dt);
    this.moveLagZ = damp(this.moveLagZ, clamp(fwdV * 0.012 * wWeight, -0.018, 0.018), 11, dt);
    this.strafeRoll = damp(this.strafeRoll, clamp(-latV * 0.048, -0.055, 0.055), 11, dt);
    pos.x += this.moveLagX * adsDamp;
    pos.z += this.moveLagZ * adsDamp;
    rot.z += this.strafeRoll * adsDamp;

    const targetAir = actor.onGround ? 0 : clamp(-actor.vel.y * 0.0042, -0.028, 0.032);
    this.airDip = damp(this.airDip, targetAir, 10, dt);
    pos.y += this.airDip * adsDamp;
    rot.x -= this.airDip * 1.4 * adsDamp;

    // 待机呼吸微动
    pos.y += Math.sin(this.t * 1.75) * 0.0014 * adsDamp;
    rot.x += Math.sin(this.t * 1.35) * 0.0024 * adsDamp;

    // 甩枪惯性（Optics.updateOptics 现已统一由 main.js 每帧单次驱动，消除重复更新）
    rot.y += this.swayX * adsDamp; rot.x += this.swayY * adsDamp; rot.z += this.swayX * 0.95 * adsDamp;
    pos.x += this.swayX * 0.075 * adsDamp; pos.y += this.swayY * 0.05 * adsDamp;

    // 下蹲 / 冲刺 / 滑铲（开镜态抑制偏移保持瞄准基线稳定）
    pos.y -= actor.duckAmt * 0.011 * (1 - ob); pos.x -= actor.duckAmt * 0.006 * (1 - ob); rot.z += actor.duckAmt * 0.055 * adsDamp;
    this.sprint = damp(this.sprint, actor.sprinting ? 1 : 0, 9, dt);
    pos.x += this.sprint * 0.02 * (1 - ob); pos.y -= this.sprint * 0.045 * (1 - ob); pos.z += this.sprint * 0.03 * (1 - ob);
    rot.x -= this.sprint * 0.28 * (1 - ob); rot.y += this.sprint * 0.7 * (1 - ob); rot.z += this.sprint * 0.2 * (1 - ob);
    this.slide = damp(this.slide, actor.sliding ? 1 : 0, 10, dt);
    rot.z += this.slide * 0.44 * this.slideDir * (1 - ob * 0.85);
    pos.y -= this.slide * 0.032 * (1 - ob); pos.x -= this.slide * 0.016 * this.slideDir * (1 - ob); rot.x += this.slide * 0.065 * (1 - ob);

    // 连射渐进上扬 + 着地 / 后坐弹簧
    const climbTarget = def.pattern ? clamp((actor.recoilIdx || 0) * 0.0045, 0, 0.045) * (1 - 0.72 * ob) : 0;
    this.sprayClimb = damp(this.sprayClimb, climbTarget, 14, dt);
    const ld = this.land.update(dt);
    pos.y += ld * 0.036 * (1 - 0.65 * ob); rot.x += ld * 0.08 * (1 - 0.65 * ob);
    const kz = this.kickZ.update(dt), ky = this.kickY.update(dt);
    const krx = this.kickRX.update(dt), kry = this.kickRY.update(dt), krz = this.kickRZ.update(dt);
    pos.z += kz * 0.025 * (1 - 0.35 * ob) + this.sprayClimb * 0.35;
    pos.y += ky * 0.016 * (1 - 0.78 * ob) + this.sprayClimb * 0.22;
    rot.x += krx * 0.0165 * (1 - 0.75 * ob) + this.sprayClimb * 1.1;
    rot.y += kry * 0.0125 * (1 - 0.75 * ob);
    rot.z += krz * 0.0125 * (1 - 0.78 * ob);

    // 左手默认目标（枪局部）
    const L = _vmL.copy(m.guard);
    let leftVis = !(type === 'knife' || type === 'throwing_knife' || type === 'grenade' || type === 'zeus' || m.isClaws);
    if (m.dualWield || def.riotShield) leftVis = true;
    let magOff = 0, magVis = true, magZ = 0;

    // 掏枪（含战术匕首斜抽、M9 翻转掏刀、赤霄唐刀左手扶鞘拔刃、战术战斧旋腕接斧）
    if (m.bfly || id === 'knife' || id === 'tomahawk') this.drawT = 1;
    if (this.drawT < 1) {
      this.drawT = Math.min(1, this.drawT + dt / this.drawDur);
      const k = 1 - easeOut(this.drawT);
      const settle = Math.sin(clamp((this.drawT - 0.65) / 0.35, 0, 1) * Math.PI) * 0.015;
      pos.y -= k * 0.23 - settle; rot.x -= k * 0.92 - settle * 1.6; rot.z += k * 0.32;
    }
    if (id === 'knife' && this.knifeDrawT < 1) {
      this.knifeDrawT = Math.min(1, this.knifeDrawT + dt / 0.48);
      const T = this.knifeDrawT;
      const u = easeOut(T);
      const snap = Math.sin(clamp((T - 0.54) / 0.46, 0, 1) * Math.PI);
      pos.x -= (1 - u) * 0.135;
      pos.y -= (1 - u) * 0.185 - snap * 0.016;
      pos.z += (1 - u) * 0.105;
      rot.x -= (1 - u) * 0.88 - snap * 0.14;
      rot.y += (1 - u) * 0.96 - snap * 0.08;
      rot.z += (1 - u) * 0.76 - snap * 0.12;
    }
    if (id === 'm9' && this.m9DrawT < 1) {
      this.m9DrawT = Math.min(1, this.m9DrawT + dt / 0.56);
      const flip = 1 - easeOut(this.m9DrawT);
      rot.x += flip * Math.PI * 2;
      pos.y += Math.sin(this.m9DrawT * Math.PI) * 0.065;
    }
    if (id === 'katana' && this.katanaDrawT < 1) {
      this.katanaDrawT = Math.min(1, this.katanaDrawT + dt / 0.68);
      const T = this.katanaDrawT;
      if (m.sheath && m.sheathBase) {
        m.sheath.visible = T < 0.85;
        m.sheath.position.set(m.sheathBase.x - easeOut(T) * 0.14, m.sheathBase.y - easeOut(T) * 0.16, m.sheathBase.z + easeOut(T) * 0.42);
        if (T < 0.72) {
          leftVis = true;
          L.copy(m.sheath.position).add(_vmT.set(0, -0.02, 0.06));
        }
      }
      const arc = Math.sin(T * Math.PI);
      rot.z -= arc * 0.48;
      rot.y += (1 - easeOut(T)) * 0.75;
    }
    if (id === 'tomahawk' && this.tomahawkDrawT < 1) {
      this.tomahawkDrawT = Math.min(1, this.tomahawkDrawT + dt / 0.58);
      const T = this.tomahawkDrawT;
      const u = easeOut(T);
      const settle = Math.sin(clamp((T - 0.62) / 0.38, 0, 1) * Math.PI);
      rot.x += (1 - u) * Math.PI * 1.18 - settle * 0.16;
      rot.y += (1 - u) * 0.32;
      rot.z -= (1 - u) * 0.46 - settle * 0.08;
      pos.y += Math.sin(T * Math.PI) * 0.072 - (1 - u) * 0.14;
      pos.z += (1 - u) * 0.085;
    }

    // 换弹（G03：战术保留收匣 vs 空仓抛匣上膛 + 安全取消零重复音效/零重复掉落 + 无独立部件/GLB 兜底）
    this.shellTilt = Math.max(0, this.shellTilt - dt * 3.8);
    const inShellReload = !!(this.reload && this.reload.shell);
    this.shellReloadBlend = damp(this.shellReloadBlend, inShellReload ? 1 : 0, 14, dt);
    const feelOn = S.v8FeelFx !== false;
    let magRotZ = 0, magRotX = 0, magX = 0;
    if (this.reload) {
      const r = this.reload; r.t += dt / Math.max(0.05, r.dur); const T = r.t;
      const cls = ViewModel.classifyReload(r.id || id);
      const isEmpty = !!r.empty;
      const hasMagPart = !!(m.mag && m.magBase && !m.isGLB);
      const snd = (key, at, name, vol = 0.55) => { if (!r.s[key] && T >= at) { r.s[key] = 1; Sound.play(name, { vol }); } };
      const charmKick = (key, at, phase, strength = 1.0) => {
        if (!r.s[key] && T >= at) {
          r.s[key] = 1;
          this.triggerCharmReloadImpulse(phase, strength);
        }
      };
      if (r.shell) {
        charmKick('ck_sh', 0.28, 'shell', 0.85);
        if (T >= 1 && !actor.reloading) this._cancelReload();
        else if (T > 1) r.t = 1;
      } else if (m.dualWield) {
        // 双持贝瑞塔低头换弹翻腕演出（空仓抛双匣，战术收匣）
        const dip = smoothstep(0, 0.18, T) * (1 - smoothstep(0.78, 0.96, T));
        pos.y -= dip * 0.26;
        rot.x -= dip * 0.85;
        if (feelOn && isEmpty && T >= 0.20 && !r.s.droppedMag) {
          r.s.droppedMag = 1;
          this._spawnDroppedMag(m, 'dual', lh, -0.45);
          this._spawnDroppedMag(m, 'dual', lh, 0.45);
        }
        charmKick('ck_o', 0.18, 'magout', 0.95);
        charmKick('ck_i', 0.58, 'magin', 1.05);
        snd('o', 0.18, 'magout'); snd('i', 0.58, 'magin');
        if (isEmpty || !feelOn) snd('b', 0.82, 'slideback');
        if (T >= 1) this._cancelReload();
      } else if (!feelOn) {
        // V8 手感开关关闭 -> 原版基线换弹路径
        const tilt = smoothstep(0, 0.14, T) * (1 - smoothstep(0.82, 0.97, T));
        const pistol = type === 'pistol';
        rot.z += tilt * (pistol ? 0.3 : 0.5); rot.x += tilt * 0.14; pos.x -= tilt * 0.025; pos.y -= tilt * 0.012; rot.y -= tilt * 0.12;
        if (T < 0.45) { magOff = T < 0.2 ? 0 : -Math.pow((T - 0.2) / 0.25, 2) * 0.4; magVis = T < 0.42; }
        else if (T < 0.64) { const k = easeOut(seg(T, 0.45, 0.64)); magOff = -(1 - k) * 0.22; magZ = (1 - k) * 0.04; }
        if (id === 'revolver' && m.cylinder) {
          const swing = smoothstep(0.10, 0.22, T) * (1 - smoothstep(0.76, 0.88, T));
          m.cylinder.position.x = -swing * 0.036;
          this.revCylTarget += swing * dt * 10;
        }
        const mw = m.magWell || m.guard;
        if (T < 0.16) L.lerpVectors(m.guard, _vmT.copy(mw).add(_vmT2.set(0, -0.07, 0)), seg(T, 0.06, 0.16));
        else if (T < 0.45) L.copy(mw).add(_vmT.set(0, -0.07 + magOff, 0));
        else if (T < 0.64) L.copy(mw).add(_vmT.set(0, -0.07 + magOff, magZ));
        else if (T < 0.74) { L.copy(mw).add(_vmT.set(0, -0.06, 0)); rot.x += Math.sin(seg(T, 0.64, 0.74) * Math.PI) * 0.03; }
        else if (r.empty && !pistol && m.bolt) {
          const k = seg(T, 0.74, 0.86);
          L.lerpVectors(_vmT.copy(mw).add(_vmT2.set(0, -0.06, 0)), _vmT2.copy(m.bolt.position || mw).add(_vmT3.set(0.03, 0.0, 0.02)), smoothstep(0, 0.4, k));
          if (k > 0.5) L.z += Math.sin((k - 0.5) * 2 * Math.PI) * 0.05;
          if (T > 0.86) L.lerpVectors(_vmT.copy(m.bolt.position).add(_vmT2.set(0.03, 0, 0.02)), m.guard, seg(T, 0.86, 0.97));
        } else L.lerpVectors(_vmT.copy(mw).add(_vmT2.set(0, -0.06, 0)), m.guard, seg(T, 0.74, 0.92));
        charmKick('ck_o', 0.18, 'magout', 0.95);
        charmKick('ck_i', 0.60, 'magin', 1.10);
        if (r.empty) charmKick('ck_b', 0.80, 'bolt', 1.0);
        snd('o', 0.18, 'magout'); snd('i', 0.6, 'magin');
        if (r.empty) snd('b', 0.8, pistol ? 'slideback' : (type === 'sniper' ? 'awpbolt' : 'bolt'));
        if (r.empty && T > 0.8) this.slideBack = 0;
        if (T >= 1) this._cancelReload();
      } else {
        const sx = lh ? -1 : 1;
        const pistol = cls === 'pistol' || cls === 'revolver';
        const heavy = cls === 'lmg' || cls === 'semi_sniper' || cls === 'drum_shotgun';
        const topMag = cls === 'smg_top';
        const tilt = smoothstep(0, 0.14, T) * (1 - smoothstep(isEmpty ? 0.86 : 0.78, 0.97, T));
        const tiltAmt = pistol ? 0.30 : heavy ? 0.56 : topMag ? 0.38 : 0.48;
        rot.z += tilt * tiltAmt;
        rot.x += tilt * (heavy ? 0.18 : 0.13);
        pos.x -= tilt * (heavy ? 0.032 : 0.024);
        pos.y -= tilt * (heavy ? 0.018 : 0.012);
        rot.y -= tilt * 0.11;

        if (cls === 'revolver' && m.cylinder) {
          const swing = smoothstep(0.10, 0.22, T) * (1 - smoothstep(0.76, 0.88, T));
          m.cylinder.position.x = -swing * 0.036 * sx;
          this.revCylTarget += swing * dt * 10;
          if (isEmpty && T >= 0.22 && !r.s.dumpedBrass) {
            r.s.dumpedBrass = 1;
            if (typeof Effects !== 'undefined' && Effects.shell) {
              const p0 = new THREE.Vector3();
              m.cylinder.getWorldPosition(p0);
              p0.add(this._worldCamPos(actor, _vmT2));
              for (let k = 0; k < 4; k++) {
                Effects.shell(p0, new THREE.Vector3((Math.random() - 0.5) * 0.9, -0.4 + Math.random() * 0.3, (Math.random() - 0.5) * 0.9), false, { fromBolt: true, kind: 'pistol', wid: 'revolver' });
              }
            }
          }
        } else if (!isEmpty) {
          // 战术换弹：左手卸下未打空弹匣收入胸挂/腰包（不落地、不拉枪机）
          if (T < 0.38) {
            const k = smoothstep(0.16, 0.38, T);
            magOff = -k * (topMag ? -0.14 : 0.24);
            magX = -k * 0.08 * sx;
            magRotZ = k * 0.28 * sx;
            magVis = hasMagPart && T < 0.36;
          } else if (T < 0.62) {
            const k = easeOut(seg(T, 0.42, 0.62));
            magOff = -(1 - k) * (topMag ? -0.13 : 0.22);
            magZ = (1 - k) * 0.04;
            magRotZ = (1 - k) * 0.14 * sx;
            magVis = hasMagPart;
          }
        } else {
          // 空仓换弹：抛弃空弹匣到地面（严格通过 r.s.droppedMag 锁存只掉落 1 个）+ 插入新弹匣 + 拉栓/复进
          if (T >= 0.19 && !r.s.droppedMag) {
            r.s.droppedMag = 1;
            this._spawnDroppedMag(m, cls, lh, 0);
          }
          if (T < 0.42) {
            const k = smoothstep(0.17, 0.34, T);
            magOff = topMag ? k * 0.12 : -k * 0.38;
            magRotX = k * 0.22;
            magVis = hasMagPart && T < 0.22;
          } else if (T < 0.60) {
            const k = easeOut(seg(T, 0.42, 0.60));
            magOff = topMag ? (1 - k) * 0.12 : -(1 - k) * 0.24;
            magZ = (1 - k) * 0.045;
            magVis = hasMagPart;
          }
        }

        // 左手 IK 路径（无独立弹匣模型 / GLB 自动安全兜底不穿掌）
        const mw = m.magWell || m.guard;
        const mwX = hasMagPart ? mw.x : (m.guard.x * 0.6);
        const mwY = hasMagPart ? mw.y : (m.guard.y - 0.05);
        const mwZ = hasMagPart ? mw.z : (m.guard.z + 0.08);
        if (T < 0.16) {
          L.lerpVectors(m.guard, _vmT.set(mwX, mwY - 0.06, mwZ), seg(T, 0.05, 0.16));
        } else if (T < 0.42) {
          const stowX = isEmpty ? 0 : -0.10 * sx;
          L.set(mwX + stowX * smoothstep(0.18, 0.40, T), mwY - 0.06 + (topMag ? 0.06 : clamp(magOff, -0.22, 0.14)), mwZ);
        } else if (T < 0.60) {
          L.set(mwX, mwY - 0.06 + (topMag ? 0.05 : clamp(magOff, -0.22, 0.14)), mwZ + magZ);
        } else if (T < 0.70) {
          L.set(mwX, mwY - 0.055, mwZ);
          rot.x += Math.sin(seg(T, 0.60, 0.70) * Math.PI) * (heavy ? 0.042 : 0.028);
        } else if (isEmpty && !pistol && m.bolt && !m.isGLB) {
          const k = seg(T, 0.72, 0.88);
          L.lerpVectors(_vmT.set(mwX, mwY - 0.055, mwZ), _vmT2.copy(m.boltBase || m.bolt.position).add(_vmT3.set(0.028, 0.0, 0.02)), smoothstep(0, 0.35, k));
          if (k > 0.35 && k < 0.85) {
            const pull = Math.sin(seg(k, 0.35, 0.85) * Math.PI);
            L.z += pull * 0.055;
            if (m.boltBase) {
              m.bolt.position.z = m.boltBase.z + pull * 0.052;
              if (cls === 'bolt_sniper') m.bolt.rotation.z = (m.boltRot ? m.boltRot.z : 0) + pull * 0.82;
            }
          } else if (T >= 0.88 && m.boltBase) {
            m.bolt.position.copy(m.boltBase);
            if (m.boltRot) m.bolt.rotation.copy(m.boltRot);
          }
          if (T > 0.88) L.lerpVectors(_vmT.copy(m.boltBase || m.bolt.position).add(_vmT2.set(0.028, 0, 0.02)), m.guard, seg(T, 0.88, 0.97));
        } else if (isEmpty && pistol && m.slide && m.slideBase && !m.isGLB) {
          const k = seg(T, 0.72, 0.86);
          const pull = k < 0.55 ? k / 0.55 : (1 - (k - 0.55) / 0.45);
          m.slide.position.z = m.slideBase.z + Math.max(0, pull) * 0.036;
          L.lerpVectors(_vmT.set(mwX, mwY - 0.055, mwZ), m.guard, seg(T, 0.72, 0.92));
        } else {
          L.lerpVectors(_vmT.set(mwX, mwY - 0.055, mwZ), m.guard, seg(T, 0.70, 0.90));
        }
        charmKick('ck_o', 0.17, 'magout', heavy ? 1.25 : 1.0);
        charmKick('ck_i', 0.58, 'magin', heavy ? 1.35 : 1.15);
        if (isEmpty) charmKick('ck_b', 0.78, 'bolt', heavy ? 1.2 : 1.0);
        snd('o', 0.17, 'magout');
        snd('i', 0.58, 'magin');
        if (isEmpty) snd('b', 0.78, pistol ? 'slideback' : (cls === 'bolt_sniper' ? 'awpbolt' : 'bolt'));
        if (isEmpty && T > 0.82) this.slideBack = 0;
        if (T >= 1) this._cancelReload();
      }
    } else if (id === 'revolver' && m.cylinder) {
      m.cylinder.position.x = damp(m.cylinder.position.x, 0, 18, dt);
    }

    if (this.shellReloadBlend > 0.002 || this.shellTilt > 0.002) {
      const srb = this.shellReloadBlend;
      const pulse = Math.sin(this.shellTilt * Math.PI);
      rot.z += srb * 0.44 + pulse * 0.14;
      rot.x += srb * 0.15 + pulse * 0.11;
      rot.y -= srb * 0.08;
      pos.x -= srb * 0.026 + pulse * 0.008;
      pos.y -= srb * 0.012 - pulse * 0.014;
      const mw = m.magWell || m.guard;
      L.lerpVectors(m.guard, _vmT.copy(mw).add(_vmT2.set(0.02, -0.045 + pulse * 0.042, 0.02 - pulse * 0.018)), clamp(srb + pulse * 0.25, 0, 1));
    }
    if (m.mag && m.magBase && !m.dualWield) {
      m.mag.position.copy(m.magBase);
      m.mag.position.x += magX;
      m.mag.position.y += magOff;
      m.mag.position.z += magZ;
      if (m.magRotBase) {
        m.mag.rotation.set(m.magRotBase.x + magRotX, m.magRotBase.y, m.magRotBase.z + magRotZ);
      }
      m.mag.visible = magVis;
    }

    // 双持贝瑞塔独立左右枪体弹簧后坐与套筒动画
    if (m.dualWield && m.rightGun && m.leftGun) {
      const kr = this.dualKickR.update(dt), kl = this.dualKickL.update(dt);
      m.rightGun.position.set(m.rightGunBase.x, m.rightGunBase.y + kr * 0.015, m.rightGunBase.z + kr * 0.032);
      m.rightGun.rotation.set(m.rightGunRot.x + kr * 0.24, m.rightGunRot.y, m.rightGunRot.z - kr * 0.08);
      m.leftGun.position.set(m.leftGunBase.x, m.leftGunBase.y + kl * 0.015, m.leftGunBase.z + kl * 0.032);
      m.leftGun.rotation.set(m.leftGunRot.x + kl * 0.24, m.leftGunRot.y, m.leftGunRot.z + kl * 0.08);
      if (this.slideBackR > 0) this.slideBackR = Math.max(0, this.slideBackR - dt * 18);
      if (this.slideBackL > 0) this.slideBackL = Math.max(0, this.slideBackL - dt * 18);
      if (m.slideR && m.slideRBase) m.slideR.position.z = m.slideRBase.z + this.slideBackR * 0.032;
      if (m.slideL && m.slideLBase) m.slideL.position.z = m.slideLBase.z + this.slideBackL * 0.032;
    }

    // R8 左轮弹巢旋转、左键 0.18s 归一化满幅蓄力扳锤与右键扇击拨锤动画
    if (id === 'revolver') {
      this.revCylAng = damp(this.revCylAng, this.revCylTarget, 22, dt);
      if (m.cylinder) m.cylinder.rotation.z = this.revCylAng;
      const chargeDur = Math.max(0.05, def.chargeFire || 0.18);
      const chargeAmt = typeof actor.revolverCharge === 'number'
        ? clamp(actor.revolverCharge / chargeDur, 0, 1)
        : this.revHammer;
      if (chargeAmt > 0.02) {
        pos.z += chargeAmt * 0.016;
        rot.x += chargeAmt * 0.068 + Math.sin(this.t * 52) * 0.0045 * chargeAmt;
      }
      if (m.hammer) m.hammer.rotation.x = -chargeAmt * 0.85 - this.revFanT * 0.55;
      if (this.revFanT > 0) {
        this.revFanT = Math.max(0, this.revFanT - dt * 7.5);
        const fan = Math.sin(this.revFanT * Math.PI);
        L.set(-0.02 + fan * 0.06, 0.075, -0.02 + fan * 0.04);
        leftVis = true;
      }
    }

    // M249 / Negev 机枪外露黄铜弹链高频抖动
    if (m.belt && m.beltBase) {
      if (this.beltShake > 0) {
        this.beltShake = Math.max(0, this.beltShake - dt * 10);
        m.belt.position.set(
          m.beltBase.x + Math.sin(this.t * 85) * 0.004 * this.beltShake,
          m.beltBase.y + Math.abs(Math.cos(this.t * 95)) * 0.006 * this.beltShake,
          m.beltBase.z,
        );
      } else {
        m.belt.position.copy(m.beltBase);
      }
    }

    // W03 杠杆步枪射后独立杠杆循环摆动动画
    if (m.lever && m.leverRot) {
      const lcLeft = (actor && actor.weapon && actor.weapon.id === 'lever_rifle') ? (actor.weapon.leverCycleLeft || 0) : 0;
      const lcDur = (actor && actor.weapon && actor.weapon.leverCycleDur) || 0.72;
      if (lcLeft > 0.001 && lcDur > 0) {
        const u = 1 - clamp(lcLeft / lcDur, 0, 1);
        const swing = Math.sin(u * Math.PI);
        m.lever.rotation.x = m.leverRot.x - swing * 0.92;
        rot.z += swing * 0.12;
        rot.x += swing * 0.06;
      } else if (this.leverAnim > 0) {
        this.leverAnim = Math.max(0, this.leverAnim - dt * 2.2);
        const swing = Math.sin(this.leverAnim * Math.PI);
        m.lever.rotation.x = m.leverRot.x - swing * 0.85;
      } else {
        m.lever.rotation.copy(m.leverRot);
      }
    }

    // W05 第一人称战术防暴盾举盾/收盾姿态插值（视野清晰区分：举盾防弹窗居中护面，收盾侧移露出手枪）
    if (def.riotShield && m.shieldBody && m.shieldBase && m.shieldRot) {
      const wantShield = !!(actor && (actor.shieldRaised || (actor.weapon && actor.weapon.shieldRaised)));
      this.shieldBlend = damp(this.shieldBlend || 0, wantShield ? 1 : 0, 14, dt);
      const sb = this.shieldBlend;
      m.shieldBody.position.set(
        lerp(m.shieldBase.x - 0.14, 0.01, sb),
        lerp(m.shieldBase.y - 0.12, 0.06, sb),
        lerp(m.shieldBase.z + 0.06, -0.05, sb),
      );
      m.shieldBody.rotation.set(
        lerp(m.shieldRot.x + 0.14, 0.0, sb),
        lerp(m.shieldRot.y + 0.58, 0.0, sb),
        lerp(m.shieldRot.z + 0.24, 0.0, sb),
      );
      pos.x += lerp(0.03, -0.06, sb);
      pos.y += lerp(-0.02, 0.04, sb);
      this._vmShieldState = wantShield ? 'raised' : 'stowed';
    }

    // W08 飞刀投掷前冲与甩腕动画
    if (id === 'throwing_knife' && this.tkThrowAnim > 0) {
      this.tkThrowAnim = Math.max(0, this.tkThrowAnim - dt * 3.4);
      const u = 1 - this.tkThrowAnim;
      const snap = Math.sin(u * Math.PI);
      pos.z -= snap * 0.24;
      pos.y += snap * 0.05;
      rot.x -= snap * 1.15;
    }

    // M82A1 巴雷特标志性短后坐重枪管向后缓冲复进
    if (m.barrel && m.barrelBase) {
      if (this.barrettKick > 0) {
        this.barrettKick = Math.max(0, this.barrettKick - dt * 6.5);
        m.barrel.position.z = m.barrelBase.z + Math.sin(this.barrettKick * Math.PI * 0.5) * 0.068;
      } else {
        m.barrel.position.copy(m.barrelBase);
      }
    }

    // Nova 泵动护木拉动
    if (this.pump > -1 && m.pump && m.pumpBase) {
      this.pump += dt / 0.42;
      const T = this.pump;
      if (T >= 0) {
        if (!this.pumpSnd) { this.pumpSnd = true; Sound.play('nova_pump', { vol: 0.5 }); }
        const pull = Math.sin(clamp(T, 0, 1) * Math.PI);
        m.pump.position.z = m.pumpBase.z + pull * 0.085;
        L.z += pull * 0.085;
        rot.x += pull * 0.04;
        if (T >= 1) { this.pump = -1; m.pump.position.copy(m.pumpBase); }
      }
    }
    // AWP / SSG08 手动拉栓
    if (this.bolt > -1 && m.bolt) {
      this.bolt += dt / 0.88;
      const T = this.bolt;
      if (T >= 0) {
        if (!this.boltSnd) { this.boltSnd = true; Sound.play('awpbolt', { vol: 0.55 }); }
        const up = smoothstep(0, 0.15, T) * (1 - smoothstep(0.75, 0.9, T));
        const back = smoothstep(0.2, 0.38, T) * (1 - smoothstep(0.5, 0.7, T));
        m.bolt.rotation.z = m.boltRot.z + up * 1.2;
        m.bolt.position.z = m.boltBase.z + back * 0.08;
        rot.z += up * 0.12; rot.x += up * 0.05;
        L.copy(m.bolt.position).add(_vmT.set(0.05, -0.01, 0.02));
        leftVis = true;
        if (T >= 1) { this.bolt = -1; m.bolt.position.copy(m.boltBase); m.bolt.rotation.copy(m.boltRot); }
      }
    }
    if (this.boltKick > 0 && m.bolt && m.boltBase && this.bolt < 0) {
      this.boltKick = Math.max(0, this.boltKick - dt * 16);
      m.bolt.position.z = m.boltBase.z + this.boltKick * 0.048;
    }
    if (m.slide && !m.dualWield) {
      this.slideBack = this.slideBack === 1 ? (this._sbT = (this._sbT || 0) + dt, this._sbT > 0.05 ? (this._sbT = 0, 0) : 1) : this.slideBack;
      m.slide.position.z = m.slideBase.z + (this.slideBack ? 0.035 : 0);
    }

    // G04 开镜立即打断检视，防止镜内遮挡
    if (this.inspect >= 0 && (actor.scoped || ob > 0.05 || (actor.zoom || 0) > 0)) {
      this.inspect = -1;
    }
    // G04 分枪类自然检视编排（保留冷兵器专属检视不变）
    let inspectCharmImpulse = 0;
    if (this.inspect >= 0) {
      const feelOn = S.v8FeelFx !== false;
      if (!feelOn) {
        this.inspect += dt / 2.8;
        const T = this.inspect;
        const a = smoothstep(0, 0.2, T) * (1 - smoothstep(0.45, 0.6, T));
        const b = smoothstep(0.5, 0.65, T) * (1 - smoothstep(0.85, 1, T));
        rot.y += a * 0.9 - b * 0.5; rot.z += a * 0.6 - b * 0.9; rot.x += a * 0.2 + b * 0.25;
        pos.x -= a * 0.06 + b * 0.03; pos.z += a * 0.05;
        if (T >= 1) this.inspect = -1;
      } else {
        const preview = ViewModel.computeFirearmInspect(id, type, clamp(this.inspect, 0, 1), lh);
        this.inspect += dt / preview.dur;
        const T = clamp(this.inspect, 0, 1);
        const ins = ViewModel.computeFirearmInspect(id, type, T, lh);
        pos.x += ins.px; pos.y += ins.py; pos.z += ins.pz;
        rot.x += ins.rx; rot.y += ins.ry; rot.z += ins.rz;
        if (ins.revSpin > 0 && m.cylinder) {
          this.revCylTarget += dt * 4.5 * ins.revSpin;
        }
        inspectCharmImpulse = ins.charmPulse || 0;
        if (T >= 1) this.inspect = -1;
      }
    }
    if (this.katanaInspect >= 0 && id === 'katana') {
      this.katanaInspect += dt / 3.1;
      const T = this.katanaInspect;
      if (!this._katSnd) this._katSnd = {};
      if (!this._katSnd.in && T >= 0.34) {
        this._katSnd.in = 1;
        if (typeof Sound !== 'undefined' && Sound.has && Sound.has('katana_sheath')) Sound.play('katana_sheath', { vol: 0.62 });
      }
      if (!this._katSnd.out && T >= 0.68) {
        this._katSnd.out = 1;
        if (typeof Sound !== 'undefined' && Sound.has && Sound.has('katana_draw')) Sound.play('katana_draw', { vol: 0.64 });
      }
      const admire = smoothstep(0, 0.16, T) * (1 - smoothstep(0.32, 0.44, T));
      const sheathe = smoothstep(0.32, 0.48, T) * (1 - smoothstep(0.66, 0.80, T));
      rot.y += admire * 0.72 - sheathe * 0.42;
      rot.z += admire * 0.55 + sheathe * 0.32;
      rot.x += admire * 0.12 - sheathe * 0.28;
      pos.x -= admire * 0.06 + sheathe * 0.05;
      if (m.sheath && m.sheathBase) {
        m.sheath.visible = T > 0.22 && T < 0.88;
        const slideIn = smoothstep(0.28, 0.46, T) * (1 - smoothstep(0.66, 0.84, T));
        m.sheath.position.set(
          lerp(m.sheathBase.x - 0.10, 0, slideIn),
          lerp(m.sheathBase.y - 0.12, 0.002, slideIn),
          lerp(m.sheathBase.z + 0.32, -0.38, slideIn),
        );
      }
      if (T >= 1) { this.katanaInspect = -1; if (m.sheath) m.sheath.visible = false; }
    }
    if (this.tomahawkInspect >= 0 && id === 'tomahawk') {
      this.tomahawkInspect += dt / 1.9;
      const T = this.tomahawkInspect;
      const spin = easeInOut(clamp(seg(T, 0.12, 0.82), 0, 1));
      rot.x += spin * Math.PI * 4;
      pos.y += Math.sin(clamp(seg(T, 0.10, 0.85), 0, 1) * Math.PI) * 0.095;
      pos.x -= Math.sin(T * Math.PI) * 0.04;
      if (T >= 1) this.tomahawkInspect = -1;
    }

    // 近战四段式真实出刀动作（蓄力前摇 → 爆发折斩对齐命中帧 → 命中卡肉/弹刀顿挫 → 弹性回位 + 1P 刀光弧带）
    this._bfKnifeBlade = 0;
    this._bfKnifeBite = 0;
    this._kbKnifeAng = 0;
    this._knifeElbow.set(0, 0, 0);
    this._knifeWristRoll = 0;
    this.knifeBounce = damp(this.knifeBounce, 0, 14, dt);
    this.knifeFlash = Math.max(0, this.knifeFlash - dt * 6.5);
    let arcVis = false, arcAlpha = 0, arcAngle = 0, arcScaleX = 1, arcScaleY = 1, arcOffX = 0, arcOffY = 0, arcProg = 0;
    if (this.knife) {
      const k = this.knife;
      const kid = k.id || id;
      const heavy = k.type === 'stab';
      const dur = kid === 'katana' ? (heavy ? 0.82 : 0.45)
        : kid === 'tomahawk' ? (heavy ? 0.88 : 0.48)
          : kid === 'zombie_claws' ? (heavy ? 0.58 : 0.38)
            : kid === 'm9' ? (heavy ? 0.82 : 0.43)
              : kid === 'butterfly' ? (heavy ? 0.80 : 0.42)
                : (heavy ? 0.78 : 0.40);
      if (this.knifeHitstop > 0) {
        this.knifeHitstop = Math.max(0, this.knifeHitstop - dt);
        k.t += (dt * 0.12) / dur;
      } else {
        k.t += dt / dur;
      }
      const T = clamp(k.t, 0, 1);
      const sd = (k.n % 2) ? -1 : 1;
      const combo3 = k.n % 3;
      const playK = (key, at, name, vol, rate = 1) => {
        if (!k.s[key] && T >= at && typeof Sound !== 'undefined' && Sound.has && Sound.has(name)) {
          k.s[key] = 1;
          Sound.play(name, { vol, rate });
        }
      };

      if (m.isClaws && m.clawsR && m.clawsL) {
        if (heavy) {
          // 异变利爪重击：双臂大张蓄力 → 交叉剪扑撕裂 → 回拉
          const wind = smoothstep(0.0, 0.19, T) * (1 - smoothstep(0.20, 0.30, T));
          const strike = smoothstep(0.19, 0.36, T) * (1 - smoothstep(0.48, 0.94, T));
          const xR = wind * 0.08 - strike * 0.14;
          const yC = wind * 0.05 + strike * 0.06 - smoothstep(0.32, 0.56, T) * (1 - smoothstep(0.56, 0.96, T)) * 0.07;
          const zC = wind * 0.06 - strike * 0.22;
          m.clawsR.position.set(m.clawsRBase.x + xR, m.clawsRBase.y + yC, m.clawsRBase.z + zC);
          m.clawsR.rotation.set(m.clawsRRot.x + wind * 0.38 - strike * 0.72, m.clawsRRot.y - wind * 0.35 + strike * 0.58, m.clawsRRot.z - wind * 0.4 + strike * 0.85);
          m.clawsL.position.set(m.clawsLBase.x - xR, m.clawsLBase.y + yC, m.clawsLBase.z + zC);
          m.clawsL.rotation.set(m.clawsLRot.x + wind * 0.38 - strike * 0.72, m.clawsLRot.y + wind * 0.35 - strike * 0.58, m.clawsLRot.z + wind * 0.4 - strike * 0.85);
          if (T >= 0.20 && T <= 0.44) {
            arcVis = true; arcProg = seg(T, 0.20, 0.44); arcAlpha = Math.sin(arcProg * Math.PI) * 0.78;
            arcAngle = 0.0; arcScaleX = 1.24; arcScaleY = 0.92; arcOffY = -0.02;
          }
        } else {
          // 异变利爪轻击：左右单爪急蓄斜挠
          const wind = smoothstep(0.0, 0.15, T) * (1 - smoothstep(0.16, 0.26, T));
          const sw = easeOut(clamp(seg(T, 0.15, 0.40), 0, 1));
          const env = smoothstep(0.13, 0.24, T) * (1 - smoothstep(0.42, 0.95, T));
          const target = sd > 0 ? m.clawsR : m.clawsL;
          const baseP = sd > 0 ? m.clawsRBase : m.clawsLBase;
          const baseR = sd > 0 ? m.clawsRRot : m.clawsLRot;
          target.position.set(
            baseP.x + (wind * 0.06 + (0.04 - sw * 0.24) * env) * sd,
            baseP.y + wind * 0.05 + (0.06 - sw * 0.12) * env,
            baseP.z + wind * 0.05 - Math.sin(sw * Math.PI) * 0.19 * env,
          );
          target.rotation.set(
            baseR.x + wind * 0.32 - 0.56 * env,
            baseR.y + (-wind * 0.3 + (0.72 - sw * 1.85) * env) * sd,
            baseR.z + (0.95 * env - wind * 0.25) * sd,
          );
          if (T >= 0.16 && T <= 0.42) {
            arcVis = true; arcProg = seg(T, 0.16, 0.42); arcAlpha = Math.sin(arcProg * Math.PI) * 0.72;
            arcAngle = sd > 0 ? -0.58 : 0.58; arcScaleX = 1.12; arcScaleY = 0.85;
          }
        }
      } else if (kid === 'katana') {
        if (!heavy) {
          // 赤霄唐横刀三段剑术连斩：0 右袈裟斩 / 1 逆袈裟上挑 / 2 一文字平斩
          const wind = smoothstep(0.0, 0.17, T) * (1 - smoothstep(0.18, 0.30, T));
          const sw = easeOut(clamp(seg(T, 0.17, 0.43), 0, 1));
          const env = smoothstep(0.15, 0.25, T) * (1 - smoothstep(0.46, 0.96, T));
          const thrustArc = Math.sin(sw * Math.PI);
          if (combo3 === 0) {
            pos.x += wind * 0.075 + (0.065 - sw * 0.27) * env;
            pos.y += wind * 0.095 + (0.09 - sw * 0.19) * env;
            pos.z += wind * 0.055 - thrustArc * 0.145 * env;
            rot.x += wind * 0.48 + (0.42 - sw * 0.78) * env;
            rot.y += -wind * 0.42 + (1.28 - sw * 2.68) * env;
            rot.z += -wind * 0.32 + (-0.98 + sw * 0.52) * env;
            this._knifeElbow.set(0.05 - sw * 0.12, 0.04 - sw * 0.06, -thrustArc * 0.08);
            this._knifeWristRoll = -0.35 * env;
            arcAngle = -0.62;
          } else if (combo3 === 1) {
            pos.x += -wind * 0.11 + (-0.12 + sw * 0.27) * env;
            pos.y += -wind * 0.08 + (-0.09 + sw * 0.19) * env;
            pos.z += wind * 0.05 - thrustArc * 0.14 * env;
            rot.x += -wind * 0.28 + (-0.24 + sw * 0.68) * env;
            rot.y += wind * 0.52 + (-1.22 + sw * 2.58) * env;
            rot.z += wind * 0.48 + (0.95 - sw * 0.55) * env;
            this._knifeElbow.set(-0.08 + sw * 0.11, -0.05 + sw * 0.06, -thrustArc * 0.08);
            this._knifeWristRoll = 0.42 * env;
            arcAngle = 2.48;
          } else {
            pos.x += wind * 0.095 + (0.09 - sw * 0.30) * env;
            pos.y += wind * 0.015 - 0.01 * env;
            pos.z += wind * 0.06 - thrustArc * 0.16 * env;
            rot.x += 0.14 * env;
            rot.y += -wind * 0.55 + (1.42 - sw * 2.85) * env;
            rot.z += -wind * 0.85 - 1.15 * env;
            this._knifeElbow.set(0.06 - sw * 0.13, 0.01, -thrustArc * 0.09);
            this._knifeWristRoll = -0.65 * env;
            arcAngle = -0.05;
          }
          if (T >= 0.18 && T <= 0.44) {
            arcVis = true; arcProg = seg(T, 0.18, 0.44); arcAlpha = Math.sin(arcProg * Math.PI) * 0.86;
            arcScaleX = 1.38; arcScaleY = 1.05;
          }
        } else {
          // 唐刀蓄力双手居合重突刺：收柄至右腰 → 爆发直刺穿心 → 沉稳拔刀
          const wind = smoothstep(0.0, 0.19, T) * (1 - smoothstep(0.20, 0.30, T));
          const lunge = easeOut(clamp(seg(T, 0.19, 0.37), 0, 1)) * (1 - smoothstep(0.54, 0.95, T));
          const twist = smoothstep(0.38, 0.56, T) * (1 - smoothstep(0.64, 0.94, T));
          pos.x += wind * 0.065 - lunge * 0.135;
          pos.y += -wind * 0.055 + lunge * 0.045;
          pos.z += wind * 0.125 - lunge * 0.31;
          rot.x += wind * 0.36 - lunge * 0.14;
          rot.y += -wind * 0.24 + lunge * 0.28;
          rot.z += -wind * 0.25 + lunge * 0.52 + twist * 0.28;
          this._knifeElbow.set(-lunge * 0.06, -wind * 0.04, wind * 0.08 - lunge * 0.16);
          leftVis = true;
          L.copy(m.guard);
          if (T >= 0.20 && T <= 0.40) {
            arcVis = true; arcProg = seg(T, 0.20, 0.40); arcAlpha = Math.sin(arcProg * Math.PI) * 0.72;
            arcAngle = -0.22; arcScaleX = 0.78; arcScaleY = 1.35; arcOffY = -0.01;
          }
        }
      } else if (kid === 'tomahawk') {
        if (!heavy) {
          // 战术双刃斧轻击：斧头沉重后摆蓄势 → 爆发侧劈 → 惯性下沉回拉
          const wind = smoothstep(0.0, 0.19, T) * (1 - smoothstep(0.20, 0.31, T));
          const sw = easeOut(clamp(seg(T, 0.19, 0.44), 0, 1));
          const env = smoothstep(0.17, 0.27, T) * (1 - smoothstep(0.48, 0.96, T));
          const dip = Math.sin(sw * Math.PI);
          pos.x += (wind * 0.08 + (0.05 - sw * 0.22) * env) * sd;
          pos.y += wind * 0.07 + (0.05 - sw * 0.14) * env;
          pos.z += wind * 0.075 - dip * 0.13 * env;
          rot.x += wind * 0.56 + (0.48 - sw * 0.92) * env;
          rot.y += (-wind * 0.35 + (1.08 - sw * 2.28) * env) * sd;
          rot.z += (-wind * 0.35 - 0.86 * env) * sd;
          this._knifeElbow.set((0.05 - sw * 0.10) * sd, wind * 0.05 - sw * 0.05, wind * 0.05 - dip * 0.08);
          if (T >= 0.20 && T <= 0.45) {
            arcVis = true; arcProg = seg(T, 0.20, 0.45); arcAlpha = Math.sin(arcProg * Math.PI) * 0.76;
            arcAngle = sd > 0 ? -0.52 : 2.52; arcScaleX = 1.08; arcScaleY = 0.96;
          }
        } else {
          // 战术双刃斧重击：高举过顶二拍蓄力 → 破甲纵劈猛砸 → 沉重提斧回位
          const raise = smoothstep(0.0, 0.25, T) * (1 - smoothstep(0.26, 0.37, T));
          const slam = easeOut(clamp(seg(T, 0.26, 0.43), 0, 1)) * (1 - smoothstep(0.58, 0.96, T));
          const followDip = smoothstep(0.40, 0.54, T) * (1 - smoothstep(0.56, 0.92, T));
          pos.x += raise * 0.02 - slam * 0.075;
          pos.y += raise * 0.175 - slam * 0.135 - followDip * 0.025;
          pos.z += raise * 0.08 - slam * 0.215;
          rot.x += raise * 1.08 - slam * 1.62 - followDip * 0.14;
          rot.y += slam * 0.18;
          rot.z += raise * 0.16 - slam * 0.26;
          this._knifeElbow.set(-slam * 0.05, raise * 0.12 - slam * 0.10, raise * 0.06 - slam * 0.13);
          if (T >= 0.26 && T <= 0.45) {
            arcVis = true; arcProg = seg(T, 0.26, 0.45); arcAlpha = Math.sin(arcProg * Math.PI) * 0.85;
            arcAngle = -1.55; arcScaleX = 1.15; arcScaleY = 1.22; arcOffX = 0.01;
          }
        }
      } else if (kid === 'butterfly') {
        if (!heavy) {
          // 蝴蝶刀轻击：快甩副柄甩腕斜切 + 回位脆响合柄
          const wind = smoothstep(0.0, 0.15, T) * (1 - smoothstep(0.16, 0.26, T));
          const sw = easeOut(clamp(seg(T, 0.15, 0.39), 0, 1));
          const env = smoothstep(0.13, 0.23, T) * (1 - smoothstep(0.44, 0.95, T));
          const dip = Math.sin(sw * Math.PI);
          pos.x += (wind * 0.055 + (0.045 - sw * 0.21) * env) * sd;
          pos.y += wind * 0.045 + (0.04 - sw * 0.11) * env;
          pos.z += wind * 0.05 - dip * 0.125 * env;
          rot.x += wind * 0.38 + (0.34 - sw * 0.62) * env;
          rot.y += (-wind * 0.32 + (1.12 - sw * 2.38) * env) * sd;
          rot.z += (-wind * 0.25 - 0.72 * env) * sd;
          this._bfKnifeBite = Math.sin(clamp(seg(T, 0.05, 0.68), 0, 1) * Math.PI) * 0.46;
          this._bfKnifeBlade = Math.sin(clamp(seg(T, 0.10, 0.52), 0, 1) * Math.PI) * 0.18;
          playK('bf_c', 0.62, 'bfly_click', 0.26, rand(1.02, 1.14));
          this._knifeElbow.set((0.04 - sw * 0.09) * sd, 0.02 - sw * 0.04, -dip * 0.07);
          if (T >= 0.16 && T <= 0.40) {
            arcVis = true; arcProg = seg(T, 0.16, 0.40); arcAlpha = Math.sin(arcProg * Math.PI) * 0.68;
            arcAngle = sd > 0 ? -0.58 : 2.56; arcScaleX = 0.88; arcScaleY = 0.76;
          }
        } else {
          // 蝴蝶刀重击：旋腕甩锁 → 爆发反手直刺 → 旋回稳握
          const wind = smoothstep(0.0, 0.21, T) * (1 - smoothstep(0.22, 0.32, T));
          const stab = easeOut(clamp(seg(T, 0.21, 0.38), 0, 1)) * (1 - smoothstep(0.56, 0.96, T));
          const flip = clamp(seg(T, 0.02, 0.24), 0, 1);
          this._bfKnifeBite = Math.sin(flip * Math.PI) * 2.35;
          this._bfKnifeBlade = Math.sin(flip * Math.PI) * 1.15;
          playK('bf_s', 0.04, 'bfly_swish', 0.34, 1.12);
          playK('bf_l', 0.21, 'bfly_click', 0.40, 1.05);
          pos.x += wind * 0.05 - stab * 0.095;
          pos.y += wind * 0.05 - stab * 0.025;
          pos.z += wind * 0.085 - stab * 0.245;
          rot.x += wind * 0.68 - stab * 0.42;
          rot.y += -wind * 0.22 + stab * 0.46;
          rot.z += wind * 0.48 - stab * 0.62;
          this._knifeElbow.set(-stab * 0.05, wind * 0.04, wind * 0.06 - stab * 0.14);
          if (T >= 0.22 && T <= 0.41) {
            arcVis = true; arcProg = seg(T, 0.22, 0.41); arcAlpha = Math.sin(arcProg * Math.PI) * 0.62;
            arcAngle = -0.35; arcScaleX = 0.64; arcScaleY = 1.08;
          }
        }
      } else if (kid === 'karambit') {
        if (!heavy) {
          // 爪子刀轻击：反握指环离心急甩割裂
          const wind = smoothstep(0.0, 0.14, T) * (1 - smoothstep(0.15, 0.25, T));
          const sw = easeOut(clamp(seg(T, 0.14, 0.37), 0, 1));
          const env = smoothstep(0.12, 0.22, T) * (1 - smoothstep(0.42, 0.94, T));
          const dip = Math.sin(sw * Math.PI);
          pos.x += (wind * 0.06 + (0.05 - sw * 0.22) * env) * sd;
          pos.y += wind * 0.03 + (0.04 - sw * 0.10) * env;
          pos.z += wind * 0.045 - dip * 0.12 * env;
          rot.x += wind * 0.28 + (0.22 - sw * 0.56) * env;
          rot.y += (-wind * 0.35 + (1.05 - sw * 2.35) * env) * sd;
          rot.z += (-wind * 0.38 - 0.85 * env) * sd;
          this._kbKnifeAng = -Math.sin(clamp(seg(T, 0.10, 0.72), 0, 1) * Math.PI) * 1.15 * sd;
          this._knifeElbow.set((0.04 - sw * 0.09) * sd, 0.01, -dip * 0.07);
          if (T >= 0.15 && T <= 0.39) {
            arcVis = true; arcProg = seg(T, 0.15, 0.39); arcAlpha = Math.sin(arcProg * Math.PI) * 0.72;
            arcAngle = sd > 0 ? -0.45 : 2.65; arcScaleX = 0.92; arcScaleY = 0.82;
          }
        } else {
          // 爪子刀重击：经典外拉大弧反手钩撕 + 回位 360° 旋指收招
          const wind = smoothstep(0.0, 0.21, T) * (1 - smoothstep(0.22, 0.32, T));
          const rip = easeOut(clamp(seg(T, 0.21, 0.39), 0, 1));
          const env = smoothstep(0.19, 0.29, T) * (1 - smoothstep(0.54, 0.94, T));
          const dip = Math.sin(rip * Math.PI);
          pos.x += wind * 0.105 + (0.08 - rip * 0.29) * env;
          pos.y += wind * 0.065 + (0.05 - rip * 0.15) * env;
          pos.z += wind * 0.075 - dip * 0.22 * env;
          rot.x += wind * 0.44 + (0.32 - rip * 0.78) * env;
          rot.y += -wind * 0.62 + (1.35 - rip * 2.85) * env;
          rot.z += -wind * 0.48 - 1.12 * env;
          const spinBack = easeInOut(clamp(seg(T, 0.52, 0.94), 0, 1));
          this._kbKnifeAng = -dip * 0.75 - spinBack * Math.PI * 2;
          playK('kb_sp', 0.52, 'karambit_spin', 0.30, 1.14);
          this._knifeElbow.set(0.07 - rip * 0.13, 0.04 - rip * 0.06, wind * 0.05 - dip * 0.12);
          if (T >= 0.21 && T <= 0.42) {
            arcVis = true; arcProg = seg(T, 0.21, 0.42); arcAlpha = Math.sin(arcProg * Math.PI) * 0.82;
            arcAngle = -0.32; arcScaleX = 1.06; arcScaleY = 0.94;
          }
        }
      } else if (kid === 'm9') {
        if (!heavy) {
          // M9 刺刀轻击：厚重军用博伊刀斜劈
          const wind = smoothstep(0.0, 0.17, T) * (1 - smoothstep(0.18, 0.28, T));
          const sw = easeOut(clamp(seg(T, 0.17, 0.41), 0, 1));
          const env = smoothstep(0.15, 0.25, T) * (1 - smoothstep(0.46, 0.96, T));
          const dip = Math.sin(sw * Math.PI);
          pos.x += (wind * 0.065 + (0.05 - sw * 0.21) * env) * sd;
          pos.y += wind * 0.065 + (0.055 - sw * 0.145) * env;
          pos.z += wind * 0.06 - dip * 0.135 * env;
          rot.x += wind * 0.46 + (0.38 - sw * 0.76) * env;
          rot.y += (-wind * 0.34 + (1.06 - sw * 2.26) * env) * sd;
          rot.z += (-wind * 0.28 - 0.76 * env) * sd;
          this._knifeElbow.set((0.05 - sw * 0.10) * sd, 0.03 - sw * 0.05, -dip * 0.08);
          if (T >= 0.18 && T <= 0.42) {
            arcVis = true; arcProg = seg(T, 0.18, 0.42); arcAlpha = Math.sin(arcProg * Math.PI) * 0.72;
            arcAngle = sd > 0 ? -0.62 : 2.52; arcScaleX = 0.98; arcScaleY = 0.86;
          }
        } else {
          // M9 刺刀重击：低位压腕蓄势 → 军用直线刺刀突刺 + 锯齿旋拔
          const wind = smoothstep(0.0, 0.20, T) * (1 - smoothstep(0.21, 0.31, T));
          const thrust = easeOut(clamp(seg(T, 0.20, 0.38), 0, 1)) * (1 - smoothstep(0.56, 0.96, T));
          const extract = smoothstep(0.42, 0.62, T) * (1 - smoothstep(0.64, 0.94, T));
          pos.x += wind * 0.045 - thrust * 0.095;
          pos.y += -wind * 0.048 + thrust * 0.025;
          pos.z += wind * 0.095 - thrust * 0.275;
          rot.x += wind * 0.32 - thrust * 0.16;
          rot.y += -wind * 0.18 + thrust * 0.36;
          rot.z += wind * 0.22 + thrust * 0.34 + extract * 0.32;
          this._knifeElbow.set(-thrust * 0.05, -wind * 0.03, wind * 0.07 - thrust * 0.15);
          if (T >= 0.21 && T <= 0.40) {
            arcVis = true; arcProg = seg(T, 0.21, 0.40); arcAlpha = Math.sin(arcProg * Math.PI) * 0.66;
            arcAngle = -0.18; arcScaleX = 0.72; arcScaleY = 1.18;
          }
        }
      } else {
        // 标准战术匕首：三段连击（右高→左低斜划 / 左低→右高反划 / 快速水平横切）+ 重击反手冰锥下扎
        if (!heavy) {
          const wind = smoothstep(0.0, 0.15, T) * (1 - smoothstep(0.16, 0.26, T));
          const sw = easeOut(clamp(seg(T, 0.15, 0.39), 0, 1));
          const env = smoothstep(0.13, 0.23, T) * (1 - smoothstep(0.44, 0.95, T));
          const dip = Math.sin(sw * Math.PI);
          if (combo3 === 0) {
            pos.x += wind * 0.065 + (0.05 - sw * 0.22) * env;
            pos.y += wind * 0.06 + (0.055 - sw * 0.135) * env;
            pos.z += wind * 0.05 - dip * 0.125 * env;
            rot.x += wind * 0.40 + (0.34 - sw * 0.66) * env;
            rot.y += -wind * 0.34 + (1.08 - sw * 2.32) * env;
            rot.z += -wind * 0.28 + (-0.78 + sw * 0.35) * env;
            this._knifeElbow.set(0.045 - sw * 0.10, 0.03 - sw * 0.05, -dip * 0.075);
            this._knifeWristRoll = -0.32 * env;
            arcAngle = -0.60;
          } else if (combo3 === 1) {
            pos.x += -wind * 0.085 + (-0.09 + sw * 0.22) * env;
            pos.y += -wind * 0.055 + (-0.06 + sw * 0.14) * env;
            pos.z += wind * 0.045 - dip * 0.12 * env;
            rot.x += -wind * 0.24 + (-0.20 + sw * 0.58) * env;
            rot.y += wind * 0.42 + (-1.05 + sw * 2.28) * env;
            rot.z += wind * 0.42 + (0.76 - sw * 0.38) * env;
            this._knifeElbow.set(-0.065 + sw * 0.095, -0.04 + sw * 0.05, -dip * 0.075);
            this._knifeWristRoll = 0.38 * env;
            arcAngle = 2.52;
          } else {
            pos.x += wind * 0.08 + (0.075 - sw * 0.25) * env;
            pos.y += 0.01 * env;
            pos.z += wind * 0.055 - dip * 0.135 * env;
            rot.x += 0.12 * env;
            rot.y += -wind * 0.46 + (1.22 - sw * 2.52) * env;
            rot.z += -wind * 0.72 - 1.02 * env;
            this._knifeElbow.set(0.05 - sw * 0.11, 0.0, -dip * 0.08);
            this._knifeWristRoll = -0.58 * env;
            arcAngle = -0.04;
          }
          if (T >= 0.16 && T <= 0.40) {
            arcVis = true; arcProg = seg(T, 0.16, 0.40); arcAlpha = Math.sin(arcProg * Math.PI) * 0.68;
            arcScaleX = 0.90; arcScaleY = 0.78;
          }
        } else {
          // 反手冰锥高蓄力 → 猛烈突刺扎入 → 停顿拔刀
          const wind = smoothstep(0.0, 0.21, T) * (1 - smoothstep(0.22, 0.32, T));
          const plunge = easeOut(clamp(seg(T, 0.21, 0.38), 0, 1)) * (1 - smoothstep(0.55, 0.96, T));
          pos.x += wind * 0.055 - plunge * 0.09;
          pos.y += wind * 0.075 - plunge * 0.045;
          pos.z += wind * 0.085 - plunge * 0.245;
          rot.x += wind * 0.74 - plunge * 0.48;
          rot.y += -wind * 0.24 + plunge * 0.44;
          rot.z += wind * 0.56 - plunge * 0.64;
          this._knifeElbow.set(-plunge * 0.05, wind * 0.05 - plunge * 0.03, wind * 0.06 - plunge * 0.14);
          this._knifeWristRoll = wind * 0.45 - plunge * 0.55;
          if (T >= 0.22 && T <= 0.40) {
            arcVis = true; arcProg = seg(T, 0.22, 0.40); arcAlpha = Math.sin(arcProg * Math.PI) * 0.64;
            arcAngle = -0.42; arcScaleX = 0.68; arcScaleY = 1.12;
          }
        }
      }

      // 命中卡肉瞬间高频微震（赋予刀锋切入血肉或撞击金属的真实阻力感）
      if (this.knifeHitstop > 0) {
        const vib = (this.knifeHitstop / Math.max(0.01, this.knifeHitstopMax)) * 0.0052;
        pos.x += Math.sin(this.t * 175) * vib;
        pos.y += Math.cos(this.t * 205) * vib * 0.8;
        rot.z += Math.sin(this.t * 155) * vib * 4.2;
      }

      if (k.t >= 1) {
        this.knife = null;
        if (m.isClaws && m.clawsR && m.clawsL) {
          m.clawsR.position.copy(m.clawsRBase); m.clawsR.rotation.copy(m.clawsRRot);
          m.clawsL.position.copy(m.clawsLBase); m.clawsL.rotation.copy(m.clawsLRot);
        }
      }
    } else if (m.isClaws && m.clawsR && m.clawsL) {
      // 异变利爪待机呼吸张爪脉动
      const br = Math.sin(this.t * 3.2);
      m.clawsR.position.set(m.clawsRBase.x, m.clawsRBase.y + br * 0.008, m.clawsRBase.z);
      m.clawsR.rotation.set(m.clawsRRot.x + br * 0.04, m.clawsRRot.y, m.clawsRRot.z - br * 0.04);
      m.clawsL.position.set(m.clawsLBase.x, m.clawsLBase.y - br * 0.008, m.clawsLBase.z);
      m.clawsL.rotation.set(m.clawsLRot.x - br * 0.04, m.clawsLRot.y, m.clawsLRot.z + br * 0.04);
    }

    // 弹刀回弹（砍中墙壁 / 钢板 / 木箱时刀锋受阻弹开）
    if (this.knifeBounce > 0.004 && type === 'knife') {
      const b = this.knifeBounce;
      pos.z += b * 0.062;
      pos.y += b * 0.024;
      rot.x += b * 0.34;
      rot.y -= b * 0.24 * this.knifeBounceDir;
      rot.z += b * 0.28 * this.knifeBounceDir;
    }

    // 更新 1P 弯曲刀光拖尾条带（严格限制亮度 <= 1.32 避开 Bloom 闪烁阈值）
    if (this.slashArc && this.slashArcMat) {
      if (arcVis && arcAlpha > 0.01 && !this.hidden) {
        this.slashArc.visible = true;
        const mSign = (lh && !m.isClaws) ? -1 : 1;
        const flashBoost = 1 + this.knifeFlash * 0.14;
        const cR = id === 'katana' ? 1.18 : id === 'zombie_claws' ? 1.22 : id === 'tomahawk' ? 1.10 : 1.02;
        const cG = id === 'katana' ? 0.42 : id === 'zombie_claws' ? 0.22 : id === 'tomahawk' ? 1.02 : 1.10;
        const cB = id === 'katana' ? 0.22 : id === 'zombie_claws' ? 0.20 : id === 'tomahawk' ? 0.90 : 1.20;
        this.slashArcMat.color.setRGB(
          Math.min(1.32, cR * flashBoost),
          Math.min(1.32, cG * flashBoost),
          Math.min(1.32, cB * flashBoost),
        );
        this.slashArcMat.opacity = clamp(arcAlpha * (0.68 + this.knifeFlash * 0.32), 0, 0.88);
        this.slashArc.position.set(arcOffX * mSign, -0.02 + arcOffY, -0.34);
        const sweepRot = (arcProg - 0.5) * 0.65;
        this.slashArc.rotation.set(0.18, 0, (arcAngle + sweepRot) * mSign);
        this.slashArc.scale.set(arcScaleX * mSign, arcScaleY, 1);
      } else {
        this.slashArc.visible = false;
      }
    }

    // 投掷物
    if (this.nade) {
      const n = this.nade; n.t += dt;
      if (n.s === 'pin') {
        const k = smoothstep(0, 0.3, n.t);
        pos.z += k * 0.06; pos.y += k * 0.02; rot.x -= k * 0.5;
        const pinX = m.pinBase ? m.pinBase.x : -0.018;
        if (m.pin) { m.pin.position.x = pinX - smoothstep(0.05, 0.25, n.t) * 0.08; m.pin.visible = n.t < 0.28; }
        leftVis = n.t < 0.35; L.set(lh ? 0.06 : -0.06, 0.06, 0);
      } else {
        const k = smoothstep(0, 0.12, n.t);
        pos.z -= k * 0.25; pos.y += k * 0.08; rot.x += k * 1.0;
        m.group.visible = n.t < 0.11;
      }
    } else if (type === 'grenade') { m.group.visible = true; if (m.pin) { m.pin.visible = true; m.pin.position.x = m.pinBase ? m.pinBase.x : -0.018; } }
    // C4 安放
    if (this.plant >= 0) {
      this.plant += dt;
      pos.y -= smoothstep(0, 0.4, this.plant) * 0.04; pos.z -= smoothstep(0, 0.4, this.plant) * 0.04;
      rot.x += Math.sin(this.plant * 22) * 0.008;
      L.set((lh ? 0.03 : -0.03) + Math.sin(this.plant * 17) * 0.01, 0.1, -0.01);
    }
    if (type === 'c4') { leftVis = true; if (this.plant < 0) L.set(lh ? 0.08 : -0.08, 0.0, 0.03); }

    // 燃烧弹火焰
    if (m.flame && m.flameRot) {
      const f = this.t;
      const fSy = 0.86 + 0.24 * Math.sin(f * 23.0) + 0.14 * Math.sin(f * 37.7 + 1.3);
      const fSx = 0.92 + 0.12 * Math.cos(f * 29.3);
      const fSz = 0.92 + 0.12 * Math.sin(f * 26.1 + 0.8);
      m.flame.scale.set(fSx, fSy, fSz);
      m.flame.rotation.z = m.flameRot.z + clamp(-this.swayX * 4.5 - this.moveLagX * 16, -0.55, 0.55) + Math.sin(f * 19.0) * 0.12;
      m.flame.rotation.x = m.flameRot.x + clamp(-this.swayY * 3.5 + this.moveLagZ * 16, -0.55, 0.55) + Math.cos(f * 15.7) * 0.10;
    }

    // Zeus x27 充能
    if (this.zeusFlash > 0) this.zeusFlash = Math.max(0, this.zeusFlash - dt * 8.0);
    if (m.charge && m.chargeMat) {
      const charged = !actor.weapon || actor.weapon.mag > 0;
      const pulse = 0.5 + 0.5 * Math.sin(this.t * 6.5) + 0.15 * Math.sin(this.t * 31.0);
      m.chargeMat.emissiveIntensity = this.zeusFlash > 0
        ? 5.8 * this.zeusFlash + 0.6
        : charged ? (1.75 + pulse * 1.45) : 0.25;
      if (m.spark) {
        m.spark.visible = this.zeusFlash > 0 || (charged && Math.sin(this.t * 47.0) > -0.35);
        m.spark.scale.set(1, this.zeusFlash > 0 ? 2.4 : (0.75 + 0.85 * Math.abs(Math.sin(this.t * 53.0))), 1);
      }
    }

    // 蝴蝶刀（检视/掏刀优先，出刀攻击时融合动态副柄摆动）
    if (m.bfly) {
      let A = this._bfKnifeBlade || 0, Bk = this._bfKnifeBite || 0;
      const an = this.bfAnim;
      if (an) {
        an.t += dt;
        const keys = ViewModel.BFLY[an.k], v = sampleKeys(keys, an.t, _bfv);
        A = v[1]; Bk = v[2];
        rot.x += v[3]; rot.y += v[4]; rot.z += v[5]; pos.x += v[6]; pos.y += v[7]; pos.z += v[8];
        this._bfRoll = keys[0].length > 9 ? v[9] : 0;
        for (const [tt, name] of ViewModel.BFLY_SND[an.k]) if (an.t >= tt && !an.s[tt]) { an.s[tt] = 1; Sound.play(name, { vol: name === 'bfly_click' ? 0.55 : 0.4, rate: rand(0.95, 1.08) }); }
        if (an.t >= keys[keys.length - 1][0]) this.bfAnim = null;
      }
      m.bfly.blade.rotation.x = A; m.bfly.bite.rotation.x = Bk;
      if (!an) this._bfRoll = 0;
    }

    // 爪子刀（检视/掏刀优先，出刀攻击时融合指环离心旋甩）
    if (m.karambit) {
      let ang = this._kbKnifeAng || 0;
      const ka = this.kbAnim;
      if (ka) {
        ka.t += dt;
        const dur = ka.k === 'draw' ? 0.62 : 2.1;
        const T = clamp(ka.t / dur, 0, 1);
        if (!ka.s.snd && ka.t >= 0.03) { ka.s.snd = 1; Sound.play('karambit_spin', { vol: 0.52 }); }
        if (ka.k === 'draw') {
          ang = (1 - easeOut(T)) * -Math.PI * 2;
          pos.y -= (1 - easeOut(T)) * 0.08;
        } else {
          if (!ka.s.snd2 && ka.t >= 0.9) { ka.s.snd2 = 1; Sound.play('karambit_spin', { vol: 0.45, rate: 0.92 }); }
          ang = easeInOut(T) * Math.PI * 4;
          const sw = Math.sin(T * Math.PI);
          rot.y += sw * 0.42; rot.z -= sw * 0.3; pos.x -= sw * 0.04; pos.y += sw * 0.02;
        }
        if (ka.t >= dur) this.kbAnim = null;
      }
      m.karambit.rotation.x = ang;
    }

    // 2 自由度弹簧挂件物理更新（响应平移/前后加速/跳跃/甩枪角速度/开火后坐 + G04 检视摆动脉冲）
    if (m.charmPivot && typeof Gunsmith !== 'undefined' && Gunsmith.updateCharmPhysics) {
      Gunsmith.updateCharmPhysics(
        m.charmPivot,
        dt,
        latV * 2.4 + this.swayX * 6.0 + inspectCharmImpulse * 4.5,
        actor.vel.y * 0.4 + ky * 2.2,
        fwdV * 2.0 + kz * 5.0,
        -sxIn * 0.055 + kry * 1.4 + inspectCharmImpulse * 2.5,
        -syIn * 0.055 + krx * 1.6,
      );
    }

    // 左手持枪镜像（双持贝瑞塔与生化利爪本身双侧对称无需水平翻转）
    if (lh && !m.dualWield && !m.isClaws) {
      pos.x = -pos.x;
      rot.y = -rot.y;
      rot.z = -rot.z;
      if (type === 'pistol' && !this.reload) L.x = -L.x;
    }
    this.fistR.visible = !lh || m.dualWield;
    this.fistL.visible = lh && !m.dualWield;
    this.supportR.visible = !lh && !m.dualWield;
    this.supportL.visible = lh && !m.dualWield;
    if (this.dualFistL) this.dualFistL.visible = !!m.dualWield;

    // 最后对齐，避免落地和后坐动画在相机后坐之外再次移动准心。
    // 毫米级真 3D ADS 光学中心对齐：将 adsAnchor 精确拉至相机中心 (0, 0, -eyeDist)
    if (ob > 0.001 && m.adsAnchor) {
      const ax = m.adsAnchor.position.x;
      const ay = m.adsAnchor.position.y;
      const az = m.adsAnchor.position.z;
      const eyeD = m.opticEyeDist || 0.125;
      const tgtX = -ax;
      const tgtY = -ay;
      const tgtZ = -eyeD - az;
      pos.x = lerp(pos.x, tgtX, ob);
      pos.y = lerp(pos.y, tgtY, ob);
      pos.z = lerp(pos.z, tgtZ, ob);
      rot.x = lerp(rot.x, 0, ob);
      rot.y = lerp(rot.y, 0, ob);
      rot.z = lerp(rot.z, 0, ob);
    }

    m.group.position.copy(pos);
    m.group.rotation.set(rot.x, rot.y, rot.z, 'YXZ');
    m.group.updateMatrix();
    m.group.matrixWorldNeedsUpdate = true;
    // G02 局部热浪面片在当帧矩阵更新后精准贴附枪口上方（零 1 帧滞后）
    if (this.heatShimmerMesh && this.heatShimmerMat) {
      const showShim = this.barrelHeat > 0.40
        && S.v8FeelFx !== false
        && S.v8HeatShimmer !== false
        && S.quality !== 'low'
        && !this.hidden
        && ob < 0.35
        && (actor.zoom || 0) === 0
        && m.muzzle;
      this.heatShimmerMesh.visible = !!showShim;
      if (showShim) {
        this.heatShimmerMat.uniforms.uTime.value = this.t;
        this.heatShimmerMat.uniforms.uHeat.value = this.barrelHeat;
        _vmA.copy(m.muzzle.position).applyMatrix4(m.group.matrix);
        this.heatShimmerMesh.position.set(_vmA.x, _vmA.y + 0.055, _vmA.z);
        this.heatShimmerMesh.lookAt(0, 0, 0);
      }
    }

    // 手臂装配（生化利爪直接使用异变手爪，隐藏人类战术手套袖管）
    if (m.isClaws) {
      this.armR.visible = this.armL.visible = this.handR.visible = this.handL.visible = false;
    } else {
      this.armR.visible = this.handR.visible = true;
      const sx = (lh && !m.dualWield) ? -1 : 1;
      const gripLocal = m.dualWield && m.rightGun
        ? _vmT.set(0, -0.032, 0.014).applyEuler(m.rightGun.rotation).add(m.rightGun.position)
        : m.grip;
      const grip = _vmA.copy(gripLocal).applyMatrix4(m.group.matrix);
      this.handR.position.copy(grip);
      this.handR.quaternion.setFromEuler(m.group.rotation);
      if (m.dualWield && m.rightGun) {
        this._dualQ.setFromEuler(m.rightGun.rotation);
        this.handR.quaternion.multiply(this._dualQ);
      }
      if (type === 'knife') {
        this.handR.rotateX(-Math.PI / 2);
        this.handR.rotateY((0.1 + this._knifeWristRoll * 0.45) * sx);
      } else if (type === 'grenade') this.handR.rotateX(-0.2);
      const er = pose.er || ViewModel.POSE.rifle.er;
      const elbowR = _vmB.set(
        pos.x + (er[0] + this._knifeElbow.x) * sx,
        pos.y + er[1] + this._knifeElbow.y,
        pos.z + er[2] + this._knifeElbow.z,
      );
      this.placeArm(this.armR, elbowR, _vmT2.copy(grip).add(_vmT3.set(0.01 * sx, -0.02, 0.05).applyQuaternion(this.handR.quaternion)));

      this.handL.visible = this.armL.visible = leftVis;
      if (leftVis) {
        const leftLocal = m.dualWield && m.leftGun
          ? _vmT.set(0, -0.032, 0.014).applyEuler(m.leftGun.rotation).add(m.leftGun.position)
          : L;
        const lw = _vmC.copy(leftLocal).applyMatrix4(m.group.matrix);
        this.handL.position.copy(lw);
        this.handL.quaternion.setFromEuler(m.group.rotation);
        if (m.dualWield && m.leftGun) {
          this._dualQ2.setFromEuler(m.leftGun.rotation);
          this.handL.quaternion.multiply(this._dualQ2);
        }
        const el = pose.el || ViewModel.POSE.rifle.el;
        const elbowL = _vmB.set(lw.x + el[0] * sx, lw.y + el[1], lw.z + el[2]);
        this.placeArm(this.armL, elbowL, _vmT2.copy(lw).add(_vmT3.set(-0.01 * sx, -0.025, 0.045).applyQuaternion(this.handL.quaternion)));
      }
    }

    if (m.bfly && this._bfRoll) { m.group.rotateZ(this._bfRoll * (lh ? -1 : 1)); m.group.updateMatrix(); }

    // 枪口焰 & 动态微光（双持交替左/右枪口）
    this.flashT += dt;
    const fv = this.flashT < 0.035;
    this.flash.visible = fv && !def.suppressed && type !== 'zeus';
    const activeMuzzleLocal = (m.dualWield && m.muzzleL && m.muzzleR)
      ? (this.dualSide === 1
        ? _vmT.copy(m.muzzleL.position).add(m.leftGun.position)
        : _vmT.copy(m.muzzleR.position).add(m.rightGun.position))
      : m.muzzle.position;
    if (this.zeusFlash > 0) {
      this.mflight.color.setHex(0x38f2ff);
      this.mflight.intensity = 4.2 * this.zeusFlash;
      const mp = _vmA.copy(activeMuzzleLocal).applyMatrix4(m.group.matrix);
      this.mflight.position.copy(mp);
    } else if (this.flashT < 0.05) {
      this.mflight.color.setHex(0xffb060);
      this.mflight.intensity = (def.suppressed ? 0.6 : 3.5) * (1 - this.flashT / 0.05);
      const mp = _vmA.copy(activeMuzzleLocal).applyMatrix4(m.group.matrix);
      this.flash.position.copy(mp);
      this.flash.quaternion.copy(this.handR.quaternion);
      this.flash.rotateZ(this.flashRoll);
      this.flashFront.rotation.z += 1.7;
      this.mflight.position.copy(mp);
    } else if (m.flame && m.group.visible) {
      this.mflight.color.setHex(0xff8428);
      this.mflight.intensity = 0.36 + 0.12 * Math.sin(this.t * 27.0);
      const mp = _vmA.copy(activeMuzzleLocal).applyMatrix4(m.group.matrix);
      this.mflight.position.copy(mp);
    } else {
      this.mflight.intensity = 0;
    }
  }
  placeArm(mesh, a, b) {
    const d = _vmD.subVectors(b, a); const L = d.length();
    if (L < 1e-4) return;
    mesh.position.copy(a).addScaledVector(d, 0.5);
    mesh.quaternion.setFromUnitVectors(UP, d.multiplyScalar(1 / L));
    mesh.scale.set(1, L / 0.332, 1);
  }
  ejectSign() {
    if (this.cur && this.cur.dualWield) return this.dualSide === 1 ? -1 : 1;
    return (typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand) ? -1 : 1;
  }
  _tickPendingShells(dt, actor, camQuat) {
    if (!this.pendingShells.length) return;
    const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
    const q = (camQuat && camQuat.quaternion) ? camQuat.quaternion : (camQuat || this.camera.quaternion);
    const wPos = this._worldCamPos(actor, _vmT2);
    for (let i = this.pendingShells.length - 1; i >= 0; i--) {
      const p = this.pendingShells[i];
      if (!actor || !actor.alive || p.gen !== this.shellGen || p.wid !== this.curId) {
        this.pendingShells.splice(i, 1);
        continue;
      }
      p.t -= dt;
      if (p.t <= 0) {
        this.pendingShells.splice(i, 1);
        const prof = ViewModel.getShellProfile(p.wid);
        const lh = !!S.leftHand;
        const sx = lh ? -1 : 1;
        const origin = new THREE.Vector3();
        if (this.hidden) {
          origin.copy(wPos);
          const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
          const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
          origin.addScaledVector(fwd, 0.34).addScaledVector(right, 0.14 * sx).addScaledVector(up, -0.10);
        } else {
          this.ejectWorld(origin).add(wPos);
        }
        const rightV = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
        const upV = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
        const fwdV = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
        const vel = new THREE.Vector3()
          .addScaledVector(rightV, prof.spdR * sx * (0.9 + Math.random() * 0.25))
          .addScaledVector(upV, prof.spdU * (0.85 + Math.random() * 0.30))
          .addScaledVector(fwdV, prof.spdB * (0.8 + Math.random() * 0.40));
        Effects.shell(origin, vel, p.kind !== 'pistol', { fromBolt: true, kind: p.kind, wid: p.wid });
      }
    }
  }
  ejectWorld(out) {
    if (!this.cur || !this.cur.eject) return out.set(0, 0, 0);
    const m = this.cur;
    const lh = (typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand) ? true : false;
    if (m.dualWield && m.ejectL && m.ejectR) {
      const ep = this.dualSide === 1
        ? _vmA.copy(m.ejectL.position).add(m.leftGun.position)
        : _vmA.copy(m.ejectR.position).add(m.rightGun.position);
      ep.applyMatrix4(m.group.matrix);
      out.copy(ep).applyMatrix4(this.camera.matrixWorld);
    } else {
      const sx = this.ejectSign();
      const ep = _vmA.copy(m.eject.position);
      ep.x *= sx;
      ep.applyMatrix4(m.group.matrix);
      out.copy(ep).applyMatrix4(this.camera.matrixWorld);
    }
    this.lastEjectMeta = {
      wid: this.curId,
      gen: this.shellGen,
      lh,
      dualSide: this.dualSide,
      pos: out.clone().add(this._worldCamPos(this._lastActor, _vmT2)),
      time: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
    return out;
  }
  muzzleWorld(out) {
    if (!this.cur) return out.set(0, 0, 0);
    const m = this.cur;
    const src = (m.dualWield && m.muzzleL && m.muzzleR)
      ? (this.dualSide === 1
        ? _vmA.copy(m.muzzleL.position).add(m.leftGun.position)
        : _vmA.copy(m.muzzleR.position).add(m.rightGun.position))
      : _vmA.copy(m.muzzle.position);
    src.applyMatrix4(m.group.matrix);
    return out.copy(src).applyMatrix4(this.camera.matrixWorld);
  }
}

ViewModel.POSE = {
  rifle:        { p: [0.13, -0.132, -0.36], r: [0.0, 0.05, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  famas:        { p: [0.128, -0.14, -0.34], r: [0.0, 0.048, 0], er: [0.12, -0.2, 0.24], el: [-0.125, -0.22, 0.21] },
  aug:          { p: [0.126, -0.146, -0.32], r: [0.0, 0.045, 0], er: [0.12, -0.2, 0.24], el: [-0.125, -0.22, 0.20] },
  sg553:        { p: [0.128, -0.148, -0.34], r: [0.0, 0.046, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.21] },
  lmg:          { p: [0.148, -0.165, -0.34], r: [0.0, 0.042, 0], er: [0.13, -0.21, 0.24], el: [-0.14, -0.22, 0.22] },
  m249:         { p: [0.148, -0.165, -0.35], r: [0.0, 0.042, 0], er: [0.13, -0.21, 0.24], el: [-0.14, -0.22, 0.22] },
  negev:        { p: [0.145, -0.162, -0.34], r: [0.0, 0.044, 0], er: [0.13, -0.21, 0.24], el: [-0.14, -0.22, 0.22] },
  shotgun:      { p: [0.135, -0.14, -0.35], r: [0.0, 0.05, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  xm1014:       { p: [0.132, -0.142, -0.35], r: [0.0, 0.048, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  aa12:         { p: [0.142, -0.155, -0.34], r: [0.0, 0.045, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  smg:          { p: [0.12, -0.125, -0.33], r: [0.0, 0.05, 0], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.2] },
  p90:          { p: [0.115, -0.135, -0.29], r: [0.0, 0.04, 0], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.2] },
  vector:       { p: [0.122, -0.132, -0.31], r: [0.0, 0.046, 0], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.2] },
  sniper:       { p: [0.135, -0.168, -0.33], r: [0.0, 0.045, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  scar20:       { p: [0.138, -0.162, -0.34], r: [0.0, 0.045, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  barrett:      { p: [0.152, -0.178, -0.31], r: [0.0, 0.040, 0], er: [0.13, -0.21, 0.24], el: [-0.14, -0.22, 0.22] },
  pistol:       { p: [0.095, -0.118, -0.34], r: [0.0, 0.07, 0], er: [0.12, -0.2, 0.26], el: [-0.13, -0.2, 0.24] },
  elite:        { p: [0.0, -0.118, -0.32], r: [0.0, 0.0, 0], er: [0.18, -0.2, 0.24], el: [-0.08, -0.2, 0.24] },
  revolver:     { p: [0.098, -0.115, -0.32], r: [0.0, 0.065, 0], er: [0.12, -0.2, 0.26], el: [-0.13, -0.2, 0.24] },
  zeus:         { p: [0.105, -0.125, -0.33], r: [0.0, 0.065, 0], er: [0.12, -0.2, 0.25], el: [-0.13, -0.2, 0.24] },
  knife:        { p: [0.15, -0.15, -0.3], r: [0.25, -0.35, -0.25], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  butterfly:    { p: [0.115, -0.125, -0.25], r: [0.12, 0.28, -0.55], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  karambit:     { p: [0.135, -0.145, -0.27], r: [0.22, -0.28, -0.45], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  m9:           { p: [0.155, -0.155, -0.30], r: [0.26, -0.32, -0.28], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  katana:       { p: [0.17, -0.15, -0.30], r: [0.32, 0.44, -0.62], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.22] },
  tomahawk:     { p: [0.165, -0.155, -0.31], r: [0.18, -0.24, -0.22], er: [0.11, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  zombie_claws: { p: [0.0, -0.145, -0.26], r: [0.12, 0.0, 0.0], er: [0.14, -0.2, 0.24], el: [-0.14, -0.2, 0.24] },
  grenade:      { p: [0.14, -0.15, -0.3], r: [0.2, 0.2, -0.2], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  molotov:      { p: [0.145, -0.115, -0.31], r: [0.1, 0.16, -0.14], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  c4:           { p: [0.0, -0.18, -0.36], r: [0.55, 0, 0], er: [0.14, -0.2, 0.22], el: [-0.14, -0.2, 0.22] },
  // Batch 5 W01–W08 1P 持枪基准姿态
  mk14_dmr:       { p: [0.132, -0.150, -0.35], r: [0.0, 0.046, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  db_shotgun:     { p: [0.138, -0.145, -0.34], r: [0.0, 0.050, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  lever_rifle:    { p: [0.132, -0.140, -0.34], r: [0.0, 0.048, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  mp5sd:          { p: [0.122, -0.128, -0.32], r: [0.0, 0.048, 0], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.20] },
  riot_shield:    { p: [0.020, -0.145, -0.34], r: [0.0, 0.020, 0], er: [0.14, -0.2, 0.24], el: [-0.14, -0.2, 0.22] },
  shield:         { p: [0.020, -0.145, -0.34], r: [0.0, 0.020, 0], er: [0.14, -0.2, 0.24], el: [-0.14, -0.2, 0.22] },
  crossbow:       { p: [0.128, -0.144, -0.33], r: [0.0, 0.042, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  flare_gun:      { p: [0.102, -0.120, -0.33], r: [0.0, 0.068, 0], er: [0.12, -0.2, 0.26], el: [-0.13, -0.2, 0.24] },
  flare:          { p: [0.102, -0.120, -0.33], r: [0.0, 0.068, 0], er: [0.12, -0.2, 0.26], el: [-0.13, -0.2, 0.24] },
  throwing_knife: { p: [0.140, -0.135, -0.28], r: [0.18, -0.22, -0.20], er: [0.10, -0.2, 0.24], el: [-0.10, -0.2, 0.20] },
};
const _vmP = new THREE.Vector3(), _vmR = new THREE.Vector3(), _vmL = new THREE.Vector3(), _vmT = new THREE.Vector3(), _vmT2 = new THREE.Vector3(), _vmT3 = new THREE.Vector3();
const _vmA = new THREE.Vector3(), _vmB = new THREE.Vector3(), _vmC = new THREE.Vector3(), _vmD = new THREE.Vector3();
const _vmWhite = new THREE.Color(0xffffff), _vmTmpCol = new THREE.Color();
const _vmZeroSway = { swayX: 0, swayY: 0, breathX: 0, breathY: 0, moveFrac: 0, blur: 0, adsAmount: 0, recoilKick: 0 };
ViewModel._activeInstance = null;

function sampleKeys(keys, t, out) {
  const n = keys.length;
  if (t <= keys[0][0]) { for (let i = 0; i < keys[0].length; i++) out[i] = keys[0][i]; return out; }
  if (t >= keys[n - 1][0]) { for (let i = 0; i < keys[n - 1].length; i++) out[i] = keys[n - 1][i]; return out; }
  let k = 0; while (k < n - 2 && t >= keys[k + 1][0]) k++;
  const a = keys[k], b = keys[k + 1], u = (t - a[0]) / (b[0] - a[0]), e = u * u * (3 - 2 * u);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * e;
  out[0] = t;
  return out;
}
const _bfv = [];
{
  const PI = Math.PI, P2 = PI * 2;
  ViewModel.BFLY = {
    draw: [
      [0.0, PI, PI, 0.55, 0.0, 0.35, 0.02, -0.1, 0.03],
      [0.16, PI, PI, 0.18, 0.0, 0.12, 0.0, -0.025, 0.0],
      [0.4, P2, PI, -0.28, 0.0, -0.06, 0.0, 0.0, -0.02],
      [0.62, P2, P2, 0.14, 0.0, 0.02, 0.0, 0.006, 0.0],
      [0.82, P2, P2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    ],
    inspect: [
      [0.0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0.5, 0, 0, -0.12, 0.38, 0.35, -0.03, 0.026, -0.03, 0],
      [1.05, 0, 0, -0.2, 0.42, 0.5, -0.032, 0.03, -0.03, 0],
      [1.3, 0, 0, 0.05, 0.2, 0.05, -0.01, 0.01, 0.0, 0],
      [1.55, 0, PI, 0.16, 0.15, 0.0, -0.01, 0.012, 0.0, 0],
      [1.85, PI, PI, -0.2, 0.12, 0.0, -0.01, 0.0, 0.0, 0],
      [2.0, PI, PI, 0.05, 0.1, 0.0, 0.0, 0.01, 0.0, 0],
      [2.65, PI, PI, 0.05, 0.1, 0.0, -0.01, 0.03, -0.01, P2],
      [2.8, PI, PI, 0.1, 0.1, 0.0, 0.0, 0.0, 0.0, P2],
      [3.1, P2, PI, -0.3, 0.1, 0.0, 0.0, 0.0, -0.02, P2],
      [3.38, P2, P2, 0.15, 0.1, 0.0, 0.0, 0.006, 0.0, P2],
      [3.6, P2, P2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, P2],
      [4.15, P2, P2, 0.3, -0.75, -0.15, -0.03, 0.03, -0.025, P2],
      [4.6, P2, P2, 0.34, -0.8, -0.22, -0.03, 0.032, -0.025, P2],
      [5.1, P2, P2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, P2],
    ],
  };
  ViewModel.BFLY_SND = {
    draw: [[0.18, 'bfly_swish'], [0.4, 'bfly_click'], [0.45, 'bfly_swish'], [0.62, 'bfly_click']],
    inspect: [[1.3, 'bfly_swish'], [1.55, 'bfly_click'], [1.6, 'bfly_swish'], [1.85, 'bfly_click'], [2.1, 'bfly_swish'], [2.85, 'bfly_swish'], [3.1, 'bfly_click'], [3.15, 'bfly_swish'], [3.38, 'bfly_click']],
  };
}
