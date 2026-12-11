'use strict';
// ======================================================================
//  viewmodel.js —— 第一人称持枪：独立场景/相机渲染（永不穿墙），
//                   摆动/甩枪/后坐/换弹/检视/滑铲倾斜/刀/投掷/安包动画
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
    // 相机空间轮廓缘光与地面反弹补光：确保任意朝向与室内阴影区下枪械金属倒角均有 CS2 级立体质感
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
    this.mflight = new THREE.PointLight(0xffb060, 0, 2.5, 2); this.root.add(this.mflight);
    this.models = {};
    this.cur = null; this.curId = null; this.curSkin = 'default';
    this.team = 'CT';
    this.t = 0; this.bob = 0; this.swayX = 0; this.swayY = 0; this.swayR = 0; this.strafeRoll = 0;
    this.moveLagX = 0; this.moveLagZ = 0; this.airDip = 0; this.sprayClimb = 0;
    this.kickZ = new Spring(230, 22); this.kickY = new Spring(210, 20); this.kickRX = new Spring(195, 20); this.kickRY = new Spring(185, 19); this.kickRZ = new Spring(190, 20);
    this.land = new Spring(135, 15);
    this.drawT = 1; this.drawDur = 0.6;
    this.reload = null; this.inspect = -1; this.knife = null; this.nade = null; this.plant = -1;
    this.bolt = -1; this.boltSnd = false; this.boltKick = 0;
    this.pump = -1; this.pumpSnd = false; this.shellTilt = 0; this.shellReloadBlend = 0;
    this.opticBlend = 0;
    this.kbAnim = null;
    this.sprint = 0; this.slide = 0; this.slideDir = 1; this.hidden = false;
    this.flashT = 1; this.flashRoll = 0; this.zeusFlash = 0;
    this.slideBack = 0;
    this._lastActor = null;
    this._seenEv = new WeakSet();
    this.buildArms();
    this.buildFlash();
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
      // 同步地图天光/地面反弹色到 1P 缘光与补光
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
    this.camera.fov = 2 * Math.atan(Math.tan(hfov4x3 * 0.5 * DEG) * 0.75) / DEG;
    this.camera.aspect = aspect; this.camera.updateProjectionMatrix();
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
        this.fistR.visible = !lh;
        this.fistL.visible = lh;
        this.supportR.visible = !lh;
        this.supportL.visible = lh;
        this.handR.add(this.fistR, this.fistL);
        this.handL.add(this.supportR, this.supportL);
        for (const o of [this.armR, this.armL, this.handR, this.handL]) {
          o.traverse((ch) => { if (ch.isMesh) { ch.frustumCulled = false; ch.castShadow = false; } });
          this.root.add(o);
        }
        this._armsAreGLB = true;
        this._armsTeam = this.team;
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
    // 独立构建对称左/右手握拳与辅手网格并按材质合批（零负缩放、法线绕序正确、大幅降 Draw Call）
    this.fistR = this.buildFistMesh(M.glove, 1);
    this.fistL = this.buildFistMesh(M.glove, -1);
    this.fistR.visible = !lh;
    this.fistL.visible = lh;
    this.handR.add(this.fistR, this.fistL);
    this.supportR = this.buildSupportHandMesh(M.glove, 1);
    this.supportL = this.buildSupportHandMesh(M.glove, -1);
    this.supportR.visible = !lh;
    this.supportL.visible = lh;
    this.handL.add(this.supportR, this.supportL);
    for (const o of [this.armR, this.armL, this.handR, this.handL]) this.root.add(o);
    this._armsAreGLB = false;
    this._armsTeam = this.team;
  }
  // 握拳几何合并构造：side = +1 右手 / -1 左手（全正缩放，无反面法线）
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
    // 手背 + 掌根 + 战术指关节护甲条
    addBox(0.025, 0.086, 0.072, 0.01, 0.026 * side, -0.004, 0.012, 0, -0.12 * side);
    addBox(0.012, 0.078, 0.024, 0.005, 0.036 * side, -0.002, -0.008, 0, -0.1 * side);
    addBox(0.03, 0.072, 0.032, 0.012, 0.004 * side, -0.012, 0.03, 0, 0);
    // 四指：近节(前方横过) → 中节(内侧) → 远节(收回掌心)
    const ys = [0.028, 0.008, -0.012, -0.031], sc = [1, 1.04, 0.98, 0.84];
    for (let i = 0; i < 4; i++) {
      const y = ys[i], k = sc[i], h = i === 3 ? 0.016 : 0.0185;
      segm(0.03, -0.012 * k, 0.004, -0.031 * k, y, 0.02, h);
      segm(0.004, -0.031 * k, -0.022 * k, -0.017 * k, y, 0.018, h * 0.97);
      segm(-0.022 * k, -0.017 * k, -0.022 * k, 0.004, y, 0.016, h * 0.94);
    }
    // 拇指：从掌根内上方绕过来压在食指中节上
    segm(0.006, 0.032, -0.02, 0.012, 0.042, 0.021, 0.02);
    segm(-0.02, 0.012, -0.028, -0.012, 0.045, 0.018, 0.018);
    // 手腕战术护口（衔接袖管消除缝隙）
    addBox(0.054, 0.038, 0.062, 0.014, 0.02 * side, -0.038, 0.048, 0.38, 0);
    const mesh = new THREE.Mesh(Models.mergeGeos(items), mat);
    mesh.frustumCulled = false;
    return mesh;
  }
  // 辅手托枪网格合并构造：side = +1 右手持枪时的左手托枪 / -1 左手持枪时的右手托枪
  buildSupportHandMesh(mat, side = 1) {
    const items = [];
    const tmp = new THREE.Object3D();
    const addBox = (w, h, d, r, x, y, z, rx = 0, ry = 0, rz = 0) => {
      tmp.position.set(x, y, z); tmp.rotation.set(rx, ry, rz); tmp.scale.set(1, 1, 1); tmp.updateMatrix();
      items.push({ geo: Models.rbox(w, h, d, r, 2), matrix: tmp.matrix.clone() });
    };
    // 掌心托底 + 腕口
    addBox(0.072, 0.028, 0.102, 0.012, 0, -0.023, 0.004);
    addBox(0.058, 0.034, 0.048, 0.013, -0.006 * side, -0.026, 0.056, 0.22, 0, 0);
    // 外侧四指逐节包握护木（增强 1P 辅手轮廓层次）
    for (let i = 0; i < 4; i++) {
      const z = -0.034 + i * 0.021;
      const h = i === 3 ? 0.044 : 0.052;
      addBox(0.021, h, 0.0185, 0.0075, 0.035 * side, 0.001, z, 0, 0, 0.12 * side);
    }
    // 内侧拇指扣握护木上沿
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
    // 使用 ZYX 欧拉顺序（先绕 Y 转 90° 使火焰沿 -Z 向前延伸，再绕 Z 滚转 90° 形成正交水平十字面）
    const s2 = mk(S.flashSide, 0.22, 0.09); s2.position.z = -0.1; s2.rotation.order = 'ZYX'; s2.rotation.set(0, Math.PI / 2, Math.PI / 2); this.flash.add(s2);
    this.flashSide1 = s1;
    this.flashSide2 = s2;
    this.flash.visible = false;
    this.root.add(this.flash);
  }

  model(id, skinId = 'default') {
    const key = id + ':' + (skinId || 'default');
    if (typeof GLTFWeapons !== 'undefined' && typeof GLTFWeapons.ensureLoaded === 'function') {
      GLTFWeapons.ensureLoaded(id);
    }
    const wantGLB = typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled() && GLTFWeapons.isReady(id);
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
      const m = Models.weapon(id, skinId);
      m.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
      if (m.mag) m.magBase = m.mag.position.clone();
      if (m.slide) m.slideBase = m.slide.position.clone();
      if (m.bolt) { m.boltBase = m.bolt.position.clone(); m.boltRot = m.bolt.rotation.clone(); }
      if (m.pump) m.pumpBase = m.pump.position.clone();
      if (m.pin) m.pinBase = m.pin.position.clone();
      if (m.karambit) m.kbRot = m.karambit.rotation.clone();
      if (m.flame) { m.flameBase = m.flame.position.clone(); m.flameRot = m.flame.rotation.clone(); }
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
    if (m.mag && m.magBase) { m.mag.position.copy(m.magBase); m.mag.visible = true; }
    if (m.slide && m.slideBase) m.slide.position.copy(m.slideBase);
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
    if (m.flame && m.flameBase) {
      m.flame.position.copy(m.flameBase);
      if (m.flameRot) m.flame.rotation.copy(m.flameRot);
      m.flame.scale.set(1, 1, 1);
    }
  }
  setWeapon(id, skinId = 'default') {
    const sk = skinId || (typeof Skins !== 'undefined' ? Skins.forWeapon(id) : 'default');
    const wantGLB = typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled() && GLTFWeapons.isReady(id);
    if (this.curId === id && this.curSkin === sk && this.cur && !!this.cur.isGLB === wantGLB) return;
    if (this.cur) {
      this.resetParts(this.cur);
      this.root.remove(this.cur.group);
    }
    this.cur = this.model(id, sk); this.curId = id; this.curSkin = sk;
    this.root.add(this.cur.group);
    this.resetParts(this.cur);
    this.cur.group.visible = true;
  }
  invalidateWeapon(id) {
    const prefix = id ? id + ':' : '';
    const wasCur = this.cur && (!id || this.curId === id);
    const prevId = this.curId;
    const prevSkin = this.curSkin;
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
      this.setWeapon(prevId, prevSkin);
    }
  }

  // 事件（来自 actor.events）
  handle(ev, actor) {
    const wid = ev.id || (actor && actor.weapon && actor.weapon.id);
    const sk = (wid && actor && actor.skinOf)
      ? actor.skinOf(wid)
      : (wid && typeof Skins !== 'undefined' ? Skins.forWeapon(wid) : 'default');
    switch (ev.t) {
      case 'draw':
        this.resetParts(this.cur);
        this.setWeapon(ev.id, sk);
        this.resetParts(this.cur);
        this.drawT = 0;
        this.bfAnim = ev.id === 'butterfly' ? { k: 'draw', t: 0, s: {} } : null;
        this.kbAnim = ev.id === 'karambit' ? { k: 'draw', t: 0, s: {} } : null;
        this.drawDur = Math.max(0.35, ((WEAPONS[ev.id] && WEAPONS[ev.id].draw) || 1) * 0.6);
        this.reload = null; this.inspect = -1; this.knife = null; this.nade = null; this.plant = -1;
        this.bolt = -1; this.pump = -1; this.shellTilt = 0; this.shellReloadBlend = 0;
        this.slideBack = 0; this.boltKick = 0; this.zeusFlash = 0; this.opticBlend = 0;
        break;
      case 'fire': {
        const def = WEAPONS[ev.id];
        if (!def) break;
        const heavy = def.type === 'sniper' ? 3.0
          : def.id === 'xm1014' ? 2.35
            : def.type === 'shotgun' ? 2.75
              : def.id === 'deagle' ? 2.55
                : def.type === 'zeus' ? 1.65
                  : def.id === 'ak47' ? 1.55
                    : def.id === 'galil' ? 1.38
                      : def.id === 'sg553' ? 1.34
                        : def.id === 'aug' ? 1.22
                          : def.type === 'rifle' ? 1.28
                            : def.type === 'smg' ? 1.05 : 1.32;
        const supMul = def.suppressed ? 0.82 : 1;
        const scMul = (actor && actor.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
        const kMul = supMul * scMul;
        this.kickZ.v += (1.75 * heavy + rand(0, 0.35)) * kMul;
        this.kickY.v += (0.48 * heavy + rand(0, 0.16)) * kMul;
        this.kickRX.v += (5.8 * heavy + rand(0, 1.8)) * kMul;
        this.kickRY.v += rand(-1.9, 1.9) * Math.sqrt(heavy) * scMul;
        this.kickRZ.v += (rand(-1.8, 2.4) + 0.55) * Math.sqrt(heavy) * scMul;
        if (def.type === 'zeus') {
          // 电击枪：高能青色电弧闪光，无火药枪口焰
          this.zeusFlash = 1.0;
          this.flashT = 1.0;
        } else if (!def.suppressed) {
          this.flashT = 0;
          this.flashRoll = Math.random() * Math.PI * 2;
          const s = rand(0.92, 1.35) * (def.type === 'sniper' ? 1.7 : def.type === 'shotgun' ? 1.45 : def.type === 'pistol' ? 0.88 : 1.08);
          this.flash.scale.set(s, s, s);
        } else {
          this.flashT = 0.6;
        }
        if (this.cur && this.cur.slide) this.slideBack = ev.empty ? 2 : 1;
        if (this.cur && this.cur.bolt && def.type !== 'sniper') this.boltKick = 1;
        if (def.type === 'sniper') { this.bolt = -0.32; this.boltSnd = false; }
        // 仅泵动霰弹枪（含 m.pump，如 Nova）在射击后触发拉泵；XM1014 为自动复进不拉泵
        if (def.type === 'shotgun' && this.cur && this.cur.pump) { this.pump = -0.18; this.pumpSnd = false; }
        this.reload = null; this.inspect = -1;
        break;
      }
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
        // 换弹结束的泵动音效由 actor.js 统一播报，此处设 pumpSnd = true 避免双响；XM1014 无泵改用拉机柄回膛
        this.reload = null;
        if (this.cur && this.cur.pump) { this.pump = 0; this.pumpSnd = true; }
        else if (this.cur && this.cur.bolt) { this.boltKick = 1; }
        break;
      case 'inspect':
        if (this.curId === 'butterfly') { if (!this.bfAnim) this.bfAnim = { k: 'inspect', t: 0, s: {} }; }
        else if (this.curId === 'karambit') { if (!this.kbAnim) this.kbAnim = { k: 'inspect', t: 0, s: {} }; }
        else if (!this.reload) this.inspect = 0;
        break;
      case 'slash': case 'stab': this.knife = { t: 0, type: ev.t, n: ev.n || 0 }; this.inspect = -1; if (this.bfAnim && this.bfAnim.k === 'inspect') this.bfAnim = null; break;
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
    this.t += dt;
    const lhLight = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand);
    if (this.rimLight) this.rimLight.position.x = lhLight ? 1.6 : -1.6;
    if (this.fillLight) this.fillLight.position.x = lhLight ? -1.45 : 1.45;
    this.camera.quaternion.copy(camQuat);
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
      this.bolt = -1; this.pump = -1; this.shellTilt = 0; this.shellReloadBlend = 0; this.opticBlend = 0;
      this.slideBack = 0; this.boltKick = 0; this.zeusFlash = 0; this.bfAnim = null; this.kbAnim = null;
      this.flashT = 1;
    }
    if (actor.events && actor.events.length) {
      if (actor.remote) {
        // 房主观战远端玩家时不清空 actor.events，避免截走要发给远端客户端的事件
        for (const ev of actor.events) {
          if (!this._seenEv.has(ev)) { this._seenEv.add(ev); this.handle(ev, actor); }
        }
      } else {
        for (const ev of actor.events) this.handle(ev, actor);
        actor.events.length = 0;
      }
    }
    if (actor.weapon) {
      const wantSk = actor.skinOf
        ? actor.skinOf(actor.weapon.id)
        : (typeof Skins !== 'undefined' ? Skins.forWeapon(actor.weapon.id) : 'default');
      if (this.curId !== actor.weapon.id || this.curSkin !== wantSk) this.setWeapon(actor.weapon.id, wantSk);
    }
    if (!this.cur) return;
    const def = actor.def, id = this.curId, m = this.cur;
    // 光学红点镜步枪（AUG/SG 553）开镜时保留 1P 枪模并微幅抵肩拉近；狙击镜全黑遮罩时隐藏枪模
    const isOpticScope = !!(actor.scoped && def.scopeOverlay === 'dot');
    this.hidden = (!!actor.scoped && !isOpticScope) || !actor.alive;
    this.root.visible = !this.hidden;
    if (this.hidden) { this.flash.visible = false; this.mflight.intensity = 0; return; }

    const S = Settings.data;
    const lh = !!S.leftHand;
    const type = def.type;
    this.opticBlend = damp(this.opticBlend, isOpticScope ? 1 : 0, 14, dt);
    const ob = this.opticBlend;
    const adsDamp = 1 - 0.55 * ob;
    const pose = ViewModel.POSE[id] || ViewModel.POSE[type] || ViewModel.POSE.rifle;
    const pos = _vmP.fromArray(pose.p), rot = _vmR.fromArray(pose.r);
    pos.x += (S.vmX - 1) * 0.008 * (1 - 0.7 * ob);
    pos.z -= (S.vmY - 1) * 0.01 * (1 - 0.5 * ob);
    pos.y += (S.vmZ + 1) * 0.008 * (1 - 0.7 * ob);
    if (ob > 0.001) {
      pos.x = lerp(pos.x, 0.048, ob * 0.72);
      pos.y += ob * 0.024;
      pos.z += ob * 0.042;
      rot.y *= (1 - 0.8 * ob);
    }

    // 走动摆动、武器重量惯性与横移微倾（增强真实持枪手感）
    const wWeight = type === 'sniper' ? 1.28 : type === 'rifle' || type === 'shotgun' ? 1.05 : type === 'smg' ? 0.92 : 0.78;
    const hs = actor.hspeed(), frac = clamp(hs / Math.max(def.speed, 1), 0, 1.45);
    const bobAmt = (S.vmBob ? frac * (actor.onGround ? 1 : 0.2) * (1 - actor.slideAmt) : 0) * adsDamp;
    this.bob += hs * dt * 1.62 * (actor.onGround ? 1 : 0.2);
    const sb = Math.sin(this.bob), cb = Math.cos(this.bob * 2);
    pos.x += sb * 0.0115 * bobAmt;
    pos.y += (cb * 0.5 - 0.5) * 0.013 * bobAmt + 0.003 * bobAmt;
    pos.z += Math.sin(this.bob * 2 + 0.6) * 0.004 * bobAmt;
    rot.z += sb * 0.022 * bobAmt;
    rot.x += cb * 0.008 * bobAmt;
    // 移动惯性（启停/急停时的枪身位移回正，强化急停手感）
    const sy = Math.sin(actor.yaw), cy = Math.cos(actor.yaw);
    const latV = (actor.vel.x * cy - actor.vel.z * sy) / Math.max(def.speed, 1);
    const fwdV = (-actor.vel.x * sy - actor.vel.z * cy) / Math.max(def.speed, 1);
    this.moveLagX = damp(this.moveLagX, clamp(-latV * 0.014 * wWeight, -0.022, 0.022), 11, dt);
    this.moveLagZ = damp(this.moveLagZ, clamp(fwdV * 0.012 * wWeight, -0.018, 0.018), 11, dt);
    this.strafeRoll = damp(this.strafeRoll, clamp(-latV * 0.048, -0.055, 0.055), 11, dt);
    pos.x += this.moveLagX * adsDamp;
    pos.z += this.moveLagZ * adsDamp;
    rot.z += this.strafeRoll * adsDamp;
    // 空中竖直浮沉惯性
    const targetAir = actor.onGround ? 0 : clamp(-actor.vel.y * 0.0042, -0.028, 0.032);
    this.airDip = damp(this.airDip, targetAir, 10, dt);
    pos.y += this.airDip * adsDamp;
    rot.x -= this.airDip * 1.4 * adsDamp;
    // 待机呼吸微动
    pos.y += Math.sin(this.t * 1.75) * 0.0014 * adsDamp; rot.x += Math.sin(this.t * 1.35) * 0.0024 * adsDamp;
    // 甩枪惯性（按武器重量分级，观战他人时传入 0 鼠标增量）
    const sxIn = actor.isPlayer ? (mdx || 0) : 0;
    const syIn = actor.isPlayer ? (mdy || 0) : 0;
    this.swayX = damp(this.swayX, clamp(-sxIn * 0.00075 * wWeight, -0.088, 0.088), 10, dt);
    this.swayY = damp(this.swayY, clamp(-syIn * 0.00072 * wWeight, -0.072, 0.072), 10, dt);
    rot.y += this.swayX * adsDamp; rot.x += this.swayY * adsDamp; rot.z += this.swayX * 0.95 * adsDamp;
    pos.x += this.swayX * 0.075 * adsDamp; pos.y += this.swayY * 0.05 * adsDamp;
    // 下蹲 / 冲刺 / 滑铲
    pos.y -= actor.duckAmt * 0.011; pos.x -= actor.duckAmt * 0.006; rot.z += actor.duckAmt * 0.055 * adsDamp;
    this.sprint = damp(this.sprint, actor.sprinting ? 1 : 0, 9, dt);
    pos.x += this.sprint * 0.02; pos.y -= this.sprint * 0.045; pos.z += this.sprint * 0.03;
    rot.x -= this.sprint * 0.28; rot.y += this.sprint * 0.7; rot.z += this.sprint * 0.2;
    this.slide = damp(this.slide, actor.sliding ? 1 : 0, 10, dt);
    rot.z += this.slide * 0.44 * this.slideDir; pos.y -= this.slide * 0.032; pos.x -= this.slide * 0.016 * this.slideDir; rot.x += this.slide * 0.065;
    // 连射渐进上扬 + 着地 / 后坐弹簧
    const climbTarget = def.pattern ? clamp((actor.recoilIdx || 0) * 0.0045, 0, 0.045) : 0;
    this.sprayClimb = damp(this.sprayClimb, climbTarget, 14, dt);
    const ld = this.land.update(dt);
    pos.y += ld * 0.036; rot.x += ld * 0.08;
    const kz = this.kickZ.update(dt), ky = this.kickY.update(dt);
    const krx = this.kickRX.update(dt), kry = this.kickRY.update(dt), krz = this.kickRZ.update(dt);
    pos.z += kz * 0.025 + this.sprayClimb * 0.35;
    pos.y += ky * 0.016 + this.sprayClimb * 0.22;
    rot.x += krx * 0.0165 + this.sprayClimb * 1.1;
    rot.y += kry * 0.0125;
    rot.z += krz * 0.0125;
    // 掏枪（含末尾轻度锁肩回弹）
    if (m.bfly) this.drawT = 1;
    if (this.drawT < 1) {
      this.drawT = Math.min(1, this.drawT + dt / this.drawDur);
      const k = 1 - easeOut(this.drawT);
      const settle = Math.sin(clamp((this.drawT - 0.65) / 0.35, 0, 1) * Math.PI) * 0.015;
      pos.y -= k * 0.23 - settle; rot.x -= k * 0.92 - settle * 1.6; rot.z += k * 0.32;
    }
    // 左手默认目标（枪局部）
    const L = _vmL.copy(m.guard);
    let leftVis = !(type === 'knife' || type === 'grenade' || type === 'zeus');
    let magOff = 0, magVis = true, magZ = 0;
    // 换弹（含 Nova / XM1014 逐发填装平滑倾斜与 shellTilt 入弹顶推）
    this.shellTilt = Math.max(0, this.shellTilt - dt * 3.8);
    const inShellReload = !!(this.reload && this.reload.shell);
    this.shellReloadBlend = damp(this.shellReloadBlend, inShellReload ? 1 : 0, 14, dt);
    if (this.reload) {
      const r = this.reload; r.t += dt / Math.max(0.05, r.dur); const T = r.t;
      const snd = (key, at, name, vol = 0.55) => { if (!r.s[key] && T >= at) { r.s[key] = 1; Sound.play(name, { vol }); } };
      if (r.shell) {
        if (T >= 1 && !actor.reloading) this.reload = null;
        else if (T > 1) r.t = 1;
      } else {
        const tilt = smoothstep(0, 0.14, T) * (1 - smoothstep(0.82, 0.97, T));
        const pistol = type === 'pistol';
        rot.z += tilt * (pistol ? 0.3 : 0.5); rot.x += tilt * 0.14; pos.x -= tilt * 0.025; pos.y -= tilt * 0.012; rot.y -= tilt * 0.12;
        if (T < 0.45) { magOff = T < 0.2 ? 0 : -Math.pow((T - 0.2) / 0.25, 2) * 0.4; magVis = T < 0.42; }
        else if (T < 0.64) { const k = easeOut(seg(T, 0.45, 0.64)); magOff = -(1 - k) * 0.22; magZ = (1 - k) * 0.04; }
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
        snd('o', 0.18, 'magout'); snd('i', 0.6, 'magin');
        if (r.empty) snd('b', pistol ? 0.8 : 0.8, pistol ? 'slideback' : (type === 'sniper' ? 'awpbolt' : 'bolt'));
        if (r.empty && T > 0.8) this.slideBack = 0;
        if (T >= 1) this.reload = null;
      }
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
    if (m.mag && m.magBase) { m.mag.position.copy(m.magBase); m.mag.position.y += magOff; m.mag.position.z += magZ; m.mag.visible = magVis; }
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
    // AWP / SSG08 拉栓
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
    // 自动武器枪机往复回膛
    if (this.boltKick > 0 && m.bolt && m.boltBase && this.bolt < 0) {
      this.boltKick = Math.max(0, this.boltKick - dt * 16);
      m.bolt.position.z = m.boltBase.z + this.boltKick * 0.048;
    }
    // 手枪套筒
    if (m.slide) {
      this.slideBack = this.slideBack === 1 ? (this._sbT = (this._sbT || 0) + dt, this._sbT > 0.05 ? (this._sbT = 0, 0) : 1) : this.slideBack;
      m.slide.position.z = m.slideBase.z + (this.slideBack ? 0.035 : 0);
    }
    // 检视
    if (this.inspect >= 0) {
      this.inspect += dt / 2.8;
      const T = this.inspect;
      const a = smoothstep(0, 0.2, T) * (1 - smoothstep(0.45, 0.6, T));
      const b = smoothstep(0.5, 0.65, T) * (1 - smoothstep(0.85, 1, T));
      rot.y += a * 0.9 - b * 0.5; rot.z += a * 0.6 - b * 0.9; rot.x += a * 0.2 + b * 0.25;
      pos.x -= a * 0.06 + b * 0.03; pos.z += a * 0.05;
      if (T >= 1) this.inspect = -1;
    }
    // 刀
    if (this.knife) {
      const k = this.knife; k.t += dt / (k.type === 'stab' ? 0.75 : 0.42);
      const T = k.t, sd = k.n % 2 ? -1 : 1;
      if (k.type === 'slash') {
        const s = Math.sin(clamp(T, 0, 1) * Math.PI);
        const sw = easeInOut(clamp(T * 1.3, 0, 1));
        rot.y += (0.9 - sw * 2.0) * sd * s * 1.2; rot.z += -0.6 * s * sd; rot.x += 0.3 * s;
        pos.x += (-0.08 * sw) * sd * s; pos.z -= 0.08 * s;
      } else {
        const wind = smoothstep(0, 0.25, T) * (1 - smoothstep(0.3, 0.4, T));
        const thrust = smoothstep(0.28, 0.4, T) * (1 - smoothstep(0.55, 0.95, T));
        pos.z += wind * 0.06 - thrust * 0.2; rot.x += wind * 0.5 - thrust * 0.2; pos.x -= thrust * 0.06; rot.y += thrust * 0.4;
      }
      if (T >= 1) this.knife = null;
    }
    // 投掷物（含诱饵弹 decoy 与燃烧弹 molotov）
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

    // 燃烧弹布条火焰动态跳动与视角/移动滞后拖曳
    if (m.flame && m.flameRot) {
      const f = this.t;
      const fSy = 0.86 + 0.24 * Math.sin(f * 23.0) + 0.14 * Math.sin(f * 37.7 + 1.3);
      const fSx = 0.92 + 0.12 * Math.cos(f * 29.3);
      const fSz = 0.92 + 0.12 * Math.sin(f * 26.1 + 0.8);
      m.flame.scale.set(fSx, fSy, fSz);
      m.flame.rotation.z = m.flameRot.z + clamp(-this.swayX * 4.5 - this.moveLagX * 16, -0.55, 0.55) + Math.sin(f * 19.0) * 0.12;
      m.flame.rotation.x = m.flameRot.x + clamp(-this.swayY * 3.5 + this.moveLagZ * 16, -0.55, 0.55) + Math.cos(f * 15.7) * 0.10;
    }
    // Zeus x27 电极青色高压充能脉动与放电回落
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

    // 蝴蝶刀：关键帧驱动刀刃/咬柄转角 + 手腕动作
    if (m.bfly) {
      let A = 0, Bk = 0;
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
    // 爪子刀：绕食指环高速旋转（掏出 / 检视）
    if (m.karambit) {
      let ang = 0;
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

    // 安全的左手持枪对称（不修改负缩放，使用独立对称左手握拳网格，避免反转面绕序）
    if (lh) {
      pos.x = -pos.x;
      rot.y = -rot.y;
      rot.z = -rot.z;
      if (type === 'pistol' && !this.reload) L.x = -L.x;
    }
    this.fistR.visible = !lh;
    this.fistL.visible = lh;
    this.supportR.visible = !lh;
    this.supportL.visible = lh;

    m.group.position.copy(pos);
    m.group.rotation.set(rot.x, rot.y, rot.z, 'YXZ');
    m.group.updateMatrix();
    m.group.matrixWorldNeedsUpdate = true;

    // 手臂
    const sx = lh ? -1 : 1;
    const grip = _vmA.copy(m.grip).applyMatrix4(m.group.matrix);
    this.handR.position.copy(grip);
    this.handR.quaternion.setFromEuler(m.group.rotation);
    if (type === 'knife') { this.handR.rotateX(-Math.PI / 2); this.handR.rotateY(0.1 * sx); }
    else if (type === 'grenade') this.handR.rotateX(-0.2);
    const er = pose.er || ViewModel.POSE.rifle.er;
    const elbowR = _vmB.set(pos.x + er[0] * sx, pos.y + er[1], pos.z + er[2]);
    this.placeArm(this.armR, elbowR, _vmT2.copy(grip).add(_vmT3.set(0.01 * sx, -0.02, 0.05).applyQuaternion(this.handR.quaternion)));
    this.handL.visible = this.armL.visible = leftVis;
    if (leftVis) {
      const lw = _vmC.copy(L).applyMatrix4(m.group.matrix);
      this.handL.position.copy(lw);
      this.handL.quaternion.setFromEuler(m.group.rotation);
      const el = pose.el || ViewModel.POSE.rifle.el;
      const elbowL = _vmB.set(lw.x + el[0] * sx, lw.y + el[1], lw.z + el[2]);
      this.placeArm(this.armL, elbowL, _vmT2.copy(lw).add(_vmT3.set(-0.01 * sx, -0.025, 0.045).applyQuaternion(this.handL.quaternion)));
    }
    // 蝴蝶刀在指间沿刀柄轴滚转（手不动）
    if (m.bfly && this._bfRoll) { m.group.rotateZ(this._bfRoll * sx); m.group.updateMatrix(); }
    // 枪口焰 & 动态微光（含电击青光与燃烧弹火光；先 copy quaternion 再叠随机 Z 旋角防覆盖）
    this.flashT += dt;
    const fv = this.flashT < 0.035;
    this.flash.visible = fv && !def.suppressed && type !== 'zeus';
    if (this.zeusFlash > 0) {
      this.mflight.color.setHex(0x38f2ff);
      this.mflight.intensity = 4.2 * this.zeusFlash;
      const mp = _vmA.copy(m.muzzle.position).applyMatrix4(m.group.matrix);
      this.mflight.position.copy(mp);
    } else if (this.flashT < 0.05) {
      this.mflight.color.setHex(0xffb060);
      this.mflight.intensity = (def.suppressed ? 0.6 : 3.5) * (1 - this.flashT / 0.05);
      const mp = _vmA.copy(m.muzzle.position).applyMatrix4(m.group.matrix);
      this.flash.position.copy(mp);
      this.flash.quaternion.copy(this.handR.quaternion);
      this.flash.rotateZ(this.flashRoll);
      this.flashFront.rotation.z += 1.7;
      this.mflight.position.copy(mp);
    } else if (m.flame && m.group.visible) {
      this.mflight.color.setHex(0xff8428);
      this.mflight.intensity = 0.36 + 0.12 * Math.sin(this.t * 27.0);
      const mp = _vmA.copy(m.muzzle.position).applyMatrix4(m.group.matrix);
      this.mflight.position.copy(mp);
    } else {
      this.mflight.intensity = 0;
    }
  }
  placeArm(mesh, a, b) {
    const d = _vmD.subVectors(b, a); const L = d.length();
    mesh.position.copy(a).addScaledVector(d, 0.5);
    mesh.quaternion.setFromUnitVectors(UP, d.multiplyScalar(1 / L));
    mesh.scale.set(1, L / 0.332, 1);
  }
  // 抛壳方向符号：右手模式 +1（向右外侧抛壳），左手模式 -1（向左外侧抛壳，不横穿屏幕中央）
  ejectSign() {
    return (typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand) ? -1 : 1;
  }
  ejectWorld(out) {
    if (!this.cur || !this.cur.eject) return out.set(0, 0, 0);
    const sx = this.ejectSign();
    const ep = _vmA.copy(this.cur.eject.position);
    ep.x *= sx;
    ep.applyMatrix4(this.cur.group.matrix);
    return out.copy(ep).applyMatrix4(this.camera.matrixWorld);
  }
  muzzleWorld(out) {
    if (!this.cur) return out.set(0, 0, 0);
    const mp = _vmA.copy(this.cur.muzzle.position).applyMatrix4(this.cur.group.matrix);
    return out.copy(mp).applyMatrix4(this.camera.matrixWorld);
  }
}
// 各类武器的基础持握位姿（相机空间）：p 位置 r 旋转 er 右肘偏移(相对枪) el 左肘偏移(相对左手)
ViewModel.POSE = {
  rifle:    { p: [0.13, -0.132, -0.36], r: [0.0, 0.05, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  famas:    { p: [0.128, -0.14, -0.34], r: [0.0, 0.048, 0], er: [0.12, -0.2, 0.24], el: [-0.125, -0.22, 0.21] },
  aug:      { p: [0.126, -0.146, -0.32], r: [0.0, 0.045, 0], er: [0.12, -0.2, 0.24], el: [-0.125, -0.22, 0.20] },
  sg553:    { p: [0.128, -0.148, -0.34], r: [0.0, 0.046, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.21] },
  shotgun:  { p: [0.135, -0.14, -0.35], r: [0.0, 0.05, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  xm1014:   { p: [0.132, -0.142, -0.35], r: [0.0, 0.048, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  smg:      { p: [0.12, -0.125, -0.33], r: [0.0, 0.05, 0], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.2] },
  p90:      { p: [0.115, -0.135, -0.29], r: [0.0, 0.04, 0], er: [0.12, -0.2, 0.24], el: [-0.12, -0.22, 0.2] },
  sniper:   { p: [0.135, -0.168, -0.33], r: [0.0, 0.045, 0], er: [0.12, -0.2, 0.24], el: [-0.13, -0.22, 0.22] },
  pistol:   { p: [0.095, -0.118, -0.34], r: [0.0, 0.07, 0], er: [0.12, -0.2, 0.26], el: [-0.13, -0.2, 0.24] },
  zeus:     { p: [0.105, -0.125, -0.33], r: [0.0, 0.065, 0], er: [0.12, -0.2, 0.25], el: [-0.13, -0.2, 0.24] },
  knife:    { p: [0.15, -0.15, -0.3], r: [0.25, -0.35, -0.25], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  butterfly:{ p: [0.115, -0.125, -0.25], r: [0.12, 0.28, -0.55], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  karambit: { p: [0.135, -0.145, -0.27], r: [0.22, -0.28, -0.45], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  grenade:  { p: [0.14, -0.15, -0.3], r: [0.2, 0.2, -0.2], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  molotov:  { p: [0.145, -0.115, -0.31], r: [0.1, 0.16, -0.14], er: [0.1, -0.2, 0.24], el: [-0.1, -0.2, 0.2] },
  c4:       { p: [0.0, -0.18, -0.36], r: [0.55, 0, 0], er: [0.14, -0.2, 0.22], el: [-0.14, -0.2, 0.22] },
};
const _vmP = new THREE.Vector3(), _vmR = new THREE.Vector3(), _vmL = new THREE.Vector3(), _vmT = new THREE.Vector3(), _vmT2 = new THREE.Vector3(), _vmT3 = new THREE.Vector3();
const _vmA = new THREE.Vector3(), _vmB = new THREE.Vector3(), _vmC = new THREE.Vector3(), _vmD = new THREE.Vector3();
const _vmWhite = new THREE.Color(0xffffff), _vmTmpCol = new THREE.Color();

// 关键帧采样：keys = [[t, ch1, ch2, ...]]，段内 smoothstep 缓动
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
// 蝴蝶刀关键帧：[时间, α刀刃, β咬柄, 手腕rx, ry, rz, 位移x, y, z]；合拢 = (π, π)，打开 = (0, 0) ≡ (2π, 2π)
{
  const PI = Math.PI, P2 = PI * 2;
  ViewModel.BFLY = {
    // 掏出：合拢状态抬起 → 刀刃连同咬柄向下甩出 → 咬柄从上方甩回掌心锁定
    draw: [
      [0.0, PI, PI, 0.55, 0.0, 0.35, 0.02, -0.1, 0.03],
      [0.16, PI, PI, 0.18, 0.0, 0.12, 0.0, -0.025, 0.0],
      [0.4, P2, PI, -0.28, 0.0, -0.06, 0.0, 0.0, -0.02],
      [0.62, P2, P2, 0.14, 0.0, 0.02, 0.0, 0.006, 0.0],
      [0.82, P2, P2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    ],
    // 检视：翻腕展示刀面 → 收刀（咬柄下甩合刃 → 整体上翻合拢）→ 合拢状态手指滚转一圈(zen rollover)
    //       → 甩开（刀刃下甩 → 咬柄回掌）→ 翻到另一面展示 → 复位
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
