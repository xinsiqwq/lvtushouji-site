'use strict';
// ======================================================================
//  models.js —— SANDSTORM v5.0 程序化精工武器模型 (32+1 款) + 角色模型
//               集成 Gunsmith 2.0 几何底座 / True 3D Optics 镂空瞄具 /
//               4 通道 PBR 分区 / StatTrak / 挂件锚点 / 生化母体猩红材质
//  武器局部坐标：原点≈握把，枪口朝 -Z，+Y 向上
// ======================================================================
const Models = (() => {
  let MAT = null;
  function mats() {
    if (MAT) return MAT;
    const S = (o) => new THREE.MeshStandardMaterial(Object.assign({ envMapIntensity: 1.0 }, o));
    const woodSet = (Tex.gun && Tex.gun.wood) || Tex.sets.beam;
    const woodTex = woodSet ? woodSet.map : null;
    const woodNrm = woodSet ? (woodSet.normalMap || null) : null;
    const GM = (Tex.gun && Tex.gun.metal) || {};
    const GP = (Tex.gun && Tex.gun.poly) || {};
    const metal = { map: GM.map || null, roughnessMap: GM.roughnessMap || null, normalMap: GM.normalMap || null, normalScale: new THREE.Vector2(0.45, 0.45), roughness: 0.84 };
    const metalMachined = { map: GM.map || null, roughnessMap: GM.roughnessMap || null, normalMap: GM.normalMap || null, normalScale: new THREE.Vector2(0.36, 0.36), roughness: 0.64 };
    const polyT = { map: GP.map || null, roughnessMap: GP.roughnessMap || null, normalMap: GP.normalMap || null, normalScale: new THREE.Vector2(0.6, 0.6), roughness: 0.88 };
    const darkCamo = Tex.camo && Tex.camo.dark;
    const ctCamo = Tex.camo && Tex.camo.ct;
    const tCamo = Tex.camo && Tex.camo.t;
    MAT = {
      // 4 通道基础枪械材质：primary(gun), accent(gun2), trim(trim), rawMetal(rawMetal)
      gun: S(Object.assign({ color: 0x282b30, metalness: 0.78, envMapIntensity: 0.92 }, metal)),
      gun2: S(Object.assign({ color: 0x4f545c, metalness: 0.88, envMapIntensity: 1.28 }, metalMachined)),
      trim: S(Object.assign({ color: 0x3b4048, metalness: 0.86, envMapIntensity: 1.22 }, metalMachined, { roughness: 0.56 })),
      rawMetal: S(Object.assign({ color: 0x363b42, metalness: 0.91, envMapIntensity: 1.26 }, metalMachined, { roughness: 0.52 })),
      dark: S(Object.assign({ color: 0x222428, metalness: 0.45, envMapIntensity: 0.68 }, metal, { roughness: 0.96 })),
      poly: S(Object.assign({ color: 0x202226, metalness: 0.04, envMapIntensity: 0.75 }, polyT)),
      wood: S(Object.assign({ map: woodTex, color: 0xd07c42, roughness: 0.34, metalness: 0.03, envMapIntensity: 0.92 }, woodNrm ? { normalMap: woodNrm, normalScale: new THREE.Vector2(0.24, 0.24) } : {})),
      mag: S(Object.assign({ color: 0x36312d, metalness: 0.72, envMapIntensity: 0.96 }, metal, { roughness: 0.78 })),
      green: S(Object.assign({ color: 0x4d6240, metalness: 0.05, envMapIntensity: 0.78 }, polyT, { roughness: 0.84 })),
      fde: S(Object.assign({ color: 0xb89b6e, metalness: 0.14, envMapIntensity: 0.85 }, polyT, { roughness: 0.74 })),
      fde2: S(Object.assign({ color: 0x826a48, metalness: 0.24, envMapIntensity: 0.82 }, metal, { roughness: 0.78 })),
      steel: S({ color: 0xd6dce2, roughness: 0.34, metalness: 1.0, envMapIntensity: 1.55, roughnessMap: GM.roughnessMap || null, normalMap: GM.normalMap || null, normalScale: new THREE.Vector2(0.16, 0.16) }),
      brass: S({ color: 0xe2b454, roughness: 0.24, metalness: 1.0, envMapIntensity: 1.48 }),
      // 保留 lens / reflexLens 供非瞄具部位兜底；真 3D 光学瞄具由 Optics 模块提供全镂空增透镜片
      lens: S({ color: 0x040b10, roughness: 0.07, metalness: 0.35, envMapIntensity: 1.0, emissive: 0x01060a, emissiveIntensity: 0.05 }),
      reflexLens: S({ color: 0x52c8e8, roughness: 0.03, metalness: 0.18, transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 2.0, emissive: 0x0d2b38, emissiveIntensity: 0.14 }),
      sightGreen: S({ color: 0x7eff98, emissive: 0x24ff5e, emissiveIntensity: 2.6, roughness: 0.2, metalness: 0.05 }),
      sightRed: S({ color: 0xff5a4a, emissive: 0xff2218, emissiveIntensity: 3.4, roughness: 0.15, metalness: 0.05, side: THREE.DoubleSide }),
      olive: S({ color: 0x4f5638, roughness: 0.74, envMapIntensity: 0.55 }),
      clay: S({ color: 0xc9bd96, roughness: 0.86, envMapIntensity: 0.45 }),
      screen: S({ color: 0x0b1a0b, emissive: 0x47ff6a, emissiveIntensity: 1.2, roughness: 0.24, envMapIntensity: 1.0 }),
      red: S({ color: 0x9c1616, roughness: 0.44, metalness: 0.08, envMapIntensity: 0.7 }),
      blue: S({ color: 0x163ca0, roughness: 0.44, metalness: 0.08, envMapIntensity: 0.7 }),
      heGreen: S({ color: 0x3e4f2d, roughness: 0.52, metalness: 0.24, envMapIntensity: 0.8 }),
      grey: S({ color: 0x767a80, roughness: 0.38, metalness: 0.62, envMapIntensity: 1.05 }),
      smokeG: S({ color: 0x58655e, roughness: 0.46, metalness: 0.36, envMapIntensity: 0.85 }),
      glove: S(Object.assign({ map: darkCamo ? darkCamo.map : null, color: 0x9c9ea4, roughness: 0.76, metalness: 0.06, envMapIntensity: 0.68 }, darkCamo && darkCamo.normalMap ? { normalMap: darkCamo.normalMap, normalScale: new THREE.Vector2(0.75, 0.75) } : {})),
      sleeveCT: S({ map: ctCamo ? ctCamo.map : null, normalMap: ctCamo ? ctCamo.normalMap : null, normalScale: new THREE.Vector2(0.8, 0.8), color: 0x8e96a4, roughness: 0.92, metalness: 0.02, envMapIntensity: 0.52 }),
      sleeveT: S({ map: tCamo ? tCamo.map : null, normalMap: tCamo ? tCamo.normalMap : null, normalScale: new THREE.Vector2(0.8, 0.8), color: 0xb0a492, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.5 }),
      skin: S({ color: 0xc69676, roughness: 0.68, envMapIntensity: 0.55 }),
      bfBlade: S({ color: 0xe2e7ed, roughness: 0.24, metalness: 1.0, envMapIntensity: 1.65, roughnessMap: GM.roughnessMap || null, normalMap: GM.normalMap || null, normalScale: new THREE.Vector2(0.12, 0.12) }),
      bfHandle: S(Object.assign({ color: 0x34373e, metalness: 0.86, envMapIntensity: 1.18 }, metalMachined, { roughness: 0.72 })),
      bfGroove: S({ color: 0x565b63, roughness: 0.32, metalness: 0.96, envMapIntensity: 1.2 }),
      molyGlass: S({ color: 0x7ec288, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.54, envMapIntensity: 1.6 }),
      molyLiquid: S({ color: 0xd06814, roughness: 0.16, metalness: 0.05, emissive: 0x3a1400, emissiveIntensity: 0.3 }),
      molyCloth: S({ color: 0x2a2420, roughness: 0.95, envMapIntensity: 0.35 }),
      molyFlame: S({ color: 0xffd268, emissive: 0xff6b14, emissiveIntensity: 4.5, roughness: 0.4, transparent: true, opacity: 0.92 }),
      zeusYellow: S(Object.assign({ color: 0xf2c21a, metalness: 0.08, envMapIntensity: 0.88 }, polyT, { roughness: 0.72 })),
      zeusGlow: S({ color: 0x70fbff, emissive: 0x00e5ff, emissiveIntensity: 2.8, roughness: 0.16, metalness: 0.1 }),
      // v5.0 新增冷兵器与生化材质
      katanaEdge: S({ color: 0xff5a38, emissive: 0xb81a10, emissiveIntensity: 0.85, roughness: 0.16, metalness: 0.92, envMapIntensity: 1.7 }),
      katanaWrap: S(Object.assign({ color: 0x18181e, metalness: 0.08, envMapIntensity: 0.58 }, polyT, { roughness: 0.88 })),
      carbon: S(Object.assign({ color: 0x22262e, metalness: 0.38, envMapIntensity: 1.05 }, metal, { roughness: 0.48 })),
      zombieFlesh: S({ color: 0x3c0a0d, emissive: 0x2a0406, emissiveIntensity: 0.65, roughness: 0.58, metalness: 0.08, envMapIntensity: 0.8 }),
      zombieVein: S({ color: 0xff3624, emissive: 0xff1e10, emissiveIntensity: 2.8, roughness: 0.22, metalness: 0.1 }),
      zombieClaw: S({ color: 0x1a060a, emissive: 0x800e14, emissiveIntensity: 0.72, roughness: 0.24, metalness: 0.52, envMapIntensity: 1.4 }),
      heroGold: S({ color: 0xffd058, emissive: 0xff8018, emissiveIntensity: 1.4, roughness: 0.18, metalness: 0.95, envMapIntensity: 1.7 }),
    };
    return MAT;
  }

  const gcache = {};
  function rbox(w, h, d, r = 0.004, s = 2) {
    const key = [w, h, d, r, s].join('_');
    if (gcache[key]) return gcache[key];
    const g = new THREE.BoxGeometry(w, h, d, s, s, s);
    r = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4);
    const p = g.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3();
    const hw = w / 2 - r, hh = h / 2 - r, hd = d / 2 - r;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      c.set(clamp(v.x, -hw, hw), clamp(v.y, -hh, hh), clamp(v.z, -hd, hd));
      v.sub(c); if (v.lengthSq() > 1e-12) v.normalize().multiplyScalar(r); v.add(c);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    g.userData.shared = true;
    return (gcache[key] = g);
  }
  function cylZ(r1, r2, len, seg = 14) {
    const key = ['cz', r1, r2, len, seg].join('_');
    if (gcache[key]) return gcache[key];
    const g = new THREE.CylinderGeometry(r1, r2, len, seg); g.rotateX(Math.PI / 2);
    g.userData.shared = true;
    return (gcache[key] = g);
  }
  function cylY(r1, r2, len, seg = 12) {
    const key = ['cy', r1, r2, len, seg].join('_');
    if (gcache[key]) return gcache[key];
    const g = new THREE.CylinderGeometry(r1, r2, len, seg);
    g.userData.shared = true;
    return (gcache[key] = g);
  }
  function part(parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
    parent.add(m); return m;
  }
  const node = (parent, x, y, z) => { const o = new THREE.Object3D(); o.position.set(x, y, z); parent.add(o); return o; };

  function normUV(g) {
    g.computeBoundingBox();
    const bb = g.boundingBox, p = g.attributes.position, uv = g.attributes.uv;
    if (!bb || !uv) return g;
    const dx = Math.max(1e-4, bb.max.x - bb.min.x);
    const dy = Math.max(1e-4, bb.max.y - bb.min.y);
    const dz = Math.max(1e-4, bb.max.z - bb.min.z);
    for (let i = 0; i < p.count; i++) {
      const u = dz >= dx ? (p.getZ(i) - bb.min.z) / dz : (p.getX(i) - bb.min.x) / dx;
      const v = (p.getY(i) - bb.min.y) / dy;
      uv.setXY(i, u, v);
    }
    uv.needsUpdate = true;
    return g;
  }

  // 安全调用 Gunsmith / Optics 辅助
  const GS = () => (typeof Gunsmith !== 'undefined' ? Gunsmith : null);
  const OP = () => (typeof Optics !== 'undefined' ? Optics : null);

  function addLatheBarrel(parent, segs, mat, x, y, z, radSeg = 14, opts = {}) {
    const gs = GS();
    const geo = gs ? gs.latheBarrel(segs, radSeg, opts) : cylZ(segs[0][0], segs[segs.length - 1][0], Math.abs(segs[segs.length - 1][1] - segs[0][1]) || 0.25, radSeg);
    return part(parent, geo, mat, x, y, z);
  }

  function addSlottedGuard(parent, len, w, h, slots, M, x, y, z, opts = {}) {
    const gs = GS();
    if (!gs) return part(parent, rbox(w, h, len, 0.008), M.gun, x, y, z);
    const hg = gs.slottedHandguard(len, w, h, slots, { primary: M.gun, trim: M.trim, dark: M.dark, rawMetal: M.rawMetal }, opts);
    hg.position.set(x, y, z);
    parent.add(hg);
    return hg;
  }

  function mountOptic(parent, r, type, M, x, y, z, opts = {}) {
    const op = OP();
    if (!op) return null;
    const built = op.build(type, M, opts);
    if (!built) return null;
    built.group.position.set(x, y, z);
    parent.add(built.group);
    r.opticRoot = built.group;
    r.opticType = built.opticType;
    r.opticEyeDist = built.eyeDist;
    r.reticleMat = built.reticleMat || null;
    // 在武器根节点下建立毫米级精确 adsAnchor（直接供 ViewModel 对齐相机中心）
    const ax = x + built.adsAnchor.position.x;
    const ay = y + built.adsAnchor.position.y;
    const az = z + built.adsAnchor.position.z;
    r.adsAnchor = node(parent, ax, ay, az);
    r.adsAnchor.name = 'adsAnchor';
    r.scope = true;
    return built;
  }

  function addRail(parent, len, w, M, x, y, z, teeth = 0) {
    const gs = GS();
    if (gs && gs.sculptRail) {
      const rl = gs.sculptRail(len, w, teeth, M.trim);
      rl.position.set(x, y, z);
      parent.add(rl);
      return rl;
    }
    return part(parent, rbox(w, 0.009, len, 0.002), M.trim, x, y + 0.004, z);
  }

  function addGrip(parent, w, h, d, mat, x, y, z, rake = 0.026) {
    const gs = GS();
    if (gs && gs.sculptGrip) {
      return part(parent, gs.sculptGrip(w, h, d, { rake }), mat, x, y, z);
    }
    return part(parent, rbox(w, h, d, 0.008), mat, x, y - h * 0.5, z + rake * 0.4, -0.22);
  }

  function addCrown(parent, rOut, rIn, M, x, y, z) {
    const gs = GS();
    if (gs && gs.addMuzzleCrown) gs.addMuzzleCrown(parent, rOut, rIn, M.rawMetal, M.dark, x, y, z);
  }

  // 辅助构建单把精雕 Beretta M92FS（供 Dual Elites 左右手对称构建：零悬空、人体工学斜握把严密融合机匣）
  function buildBeretta(parent, M, sideSign) {
    const gs = GS();
    const gun = node(parent, sideSign * 0.145, 0, 0);
    const slide = node(gun, 0, 0, 0);
    // 敞开式倒角滑套（前端渐收 + 后部防滑锯齿 + 发光氚光准星/照门）
    if (gs && gs.extrudeProfile) {
      const sPts = [[-0.020, 0.032], [0.168, 0.032], [0.172, 0.056], [0.156, 0.062], [-0.016, 0.062], [-0.022, 0.048]];
      part(slide, gs.extrudeProfile(sPts, 0.027, 0.0032, { sideProfile: true }), M.gun, 0, 0, 0);
    } else {
      part(slide, rbox(0.027, 0.029, 0.190, 0.004), M.gun, 0, 0.047, -0.075);
    }
    for (let i = 0; i < 6; i++) {
      part(slide, rbox(0.0282, 0.020, 0.0024, 0.0008), M.dark, 0, 0.047, 0.008 - i * 0.0055);
    }
    // 顶部敞开抛壳窗凹槽 + 精密外露枪管 + 深黑枪口膛口
    part(slide, rbox(0.018, 0.006, 0.056, 0.001), M.dark, 0, 0.061, -0.064);
    part(slide, rbox(0.0036, 0.007, 0.006, 0.001), M.trim, 0, 0.066, -0.162);
    part(slide, rbox(0.0028, 0.0028, 0.0030, 0.0006), M.sightGreen, 0, 0.070, -0.161);
    for (const sx of [-1, 1]) part(slide, rbox(0.0024, 0.0024, 0.0024, 0.0005), M.sightGreen, sx * 0.0052, 0.066, 0.014);
    part(gun, cylZ(0.0076, 0.0076, 0.185, 14), M.rawMetal, 0, 0.049, -0.098);
    addCrown(gun, 0.0076, 0.0048, M, 0, 0.049, -0.191);
    // 雕塑下机匣框架 + 海狸尾护手延伸 + 完整扳机护圈与击锤（严丝合缝连接握把）
    if (gs && gs.extrudeProfile) {
      const fPts = [[-0.032, 0.018], [-0.010, 0.032], [0.162, 0.032], [0.162, 0.016], [0.088, 0.012], [0.078, -0.024], [0.024, -0.024], [0.018, 0.008], [-0.026, 0.008]];
      const fHoles = [[[0.032, -0.017], [0.070, -0.017], [0.074, 0.008], [0.028, 0.008]]];
      part(gun, gs.extrudeProfile(fPts, 0.025, 0.0024, { sideProfile: true, holes: fHoles }), M.gun2, 0, 0, 0);
    } else {
      part(gun, rbox(0.025, 0.022, 0.175, 0.004), M.gun2, 0, 0.022, -0.070);
      part(gun, rbox(0.006, 0.006, 0.052, 0.002), M.trim, 0, -0.022, -0.048);
    }
    part(gun, rbox(0.0045, 0.017, 0.006, 0.0015), M.steel, 0, -0.006, -0.046, -0.18);
    part(gun, rbox(0.007, 0.014, 0.012, 0.002), M.rawMetal, 0, 0.042, 0.022, -0.35);
    // 真正向后下方自然倾斜的人体工学握把（顶部 y=+0.016 深入融合下机匣，底部向 +Z 后倾，零悬空缝隙！）
    addGrip(gun, 0.029, 0.098, 0.044, M.poly, 0, 0.014, 0.004, 0.024);
    // 两侧纹理护片
    for (const sx of [-1, 1]) {
      part(gun, rbox(0.003, 0.068, 0.030, 0.002), M.gun2, sx * 0.0145, -0.036, 0.016, -0.22);
    }
    const mag = node(gun, 0, -0.088, 0.028);
    part(mag, rbox(0.025, 0.016, 0.042, 0.004), M.mag, 0, 0, 0, -0.22);
    const muzzle = node(gun, 0, 0.049, -0.196);
    const eject = node(gun, sideSign * 0.018, 0.062, -0.058);
    // 精确手掌中心锚点（直接包裹握把中上部，紧贴海狸尾下方，彻底消除悬空！）
    const grip = new THREE.Vector3(sideSign * 0.145, -0.032, 0.014);
    return { gun, slide, mag, muzzle, eject, grip };
  }

  // ---------------- 武器构建器（全库 32 + 1 款 + 投掷物/C4；支持 27 款高精度 .glb 优先加载） ----------------
  function weapon(id, skinId = 'default', opts = {}) {
    const wearVal = opts && typeof opts.wear === 'number'
      ? opts.wear
      : (typeof Skins !== 'undefined' && Skins.wearForWeapon && opts && opts.viewmodel ? Skins.wearForWeapon(id) : 0);
    // 第一人称需要带通光孔和分划的模型，第三人称与掉落物仍使用 GLB。
    const keepProceduralOpticVM = opts.viewmodel && typeof Optics !== 'undefined' && Optics.is3dOptic(id);
    if (!(opts && opts.procedural) && !keepProceduralOpticVM && typeof GLTFWeapons !== 'undefined') {
      if (typeof GLTFWeapons.ensureLoaded === 'function') GLTFWeapons.ensureLoaded(id);
      if (typeof GLTFWeapons.instantiate === 'function') {
        const glbWep = GLTFWeapons.instantiate(id, skinId, false, wearVal);
        if (glbWep) {
          const isTP = !!(opts && opts.thirdPerson);
          const gs = GS();
          if (!isTP && gs) {
            glbWep.attachCharm = (charmId) => {
              if (!glbWep.charmAnchor) return null;
              if (glbWep.charmPivot && glbWep.charmPivot.parent) {
                glbWep.charmPivot.parent.remove(glbWep.charmPivot);
                disposeObject(glbWep.charmPivot);
              }
              glbWep.charmPivot = null;
              glbWep.charmId = charmId || 'none';
              if (charmId && charmId !== 'none') {
                const pv = gs.buildCharm(charmId);
                if (pv) {
                  glbWep.charmAnchor.add(pv);
                  glbWep.charmPivot = pv;
                }
              }
              return glbWep.charmPivot;
            };
            const initCharm = opts && opts.charm !== undefined
              ? opts.charm
              : (opts && opts.viewmodel && typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(id) : 'none');
            if (initCharm && initCharm !== 'none') glbWep.attachCharm(initCharm);
            if (glbWep.statTrakAnchor && gs.buildStatTrak) {
              const initKills = opts && opts.kills != null
                ? opts.kills
                : (typeof StatTrak !== 'undefined' && StatTrak.get ? StatTrak.get(id) : 0);
              const st = gs.buildStatTrak(initKills, { forceShow: !!(opts && opts.forceStatTrak) });
              glbWep.statTrakAnchor.add(st);
              glbWep.statTrak = st;
            }
          }
          return glbWep;
        }
      }
    }
    const baseM = mats();
    const sm = (skinId && skinId !== 'default' && typeof Skins !== 'undefined') ? Skins.mats(skinId, wearVal) : null;
    // CS2/CF 严格涂装遮罩：绝不覆盖 rawMetal（枪管/枪机/制退器/导轨）与 trim（瞄具座/护圈/机加工黑钢）
    // 与 dark/poly（深黑战术握把/托垫/弹匣），让精雕黑钢与高饱和涂装形成极锐利轮廓反差！
    const fullWrapSkins = new Set([
      'asiimov', 'printstream', 'cyber', 'arctic', 'dragon',
      'magma', 'singularity', 'biovenom', 'royal_aurora',
      'mars_forge', 'nebula_carbon', 'orbital_white',
    ]);
    const M = sm ? Object.assign({}, baseM, {
      gun: sm.primary,
      gun2: sm.accent,
      trim: baseM.trim,
      rawMetal: baseM.rawMetal,
      wood: fullWrapSkins.has(skinId) ? sm.primary : sm.accent,
      green: sm.primary,
      fde: sm.primary,
      fde2: sm.accent,
      mag: baseM.mag,
      bfBlade: sm.blade,
      bladeMat: sm.blade,
      zeusBody: sm.primary,
    }) : Object.assign({}, baseM, { bladeMat: baseM.steel, zeusBody: baseM.zeusYellow });

    const g = new THREE.Group();
    const r = {
      group: g,
      muzzle: node(g, 0, 0, -0.5),
      eject: node(g, 0.03, 0.05, -0.1),
      mag: null, slide: null, bolt: null, pump: null, karambit: null,
      flame: null, charge: null, spark: null,
      opticRoot: null, adsAnchor: null, opticType: null, opticEyeDist: 0.125, reticleMat: null,
      charmAnchor: null, charmPivot: null, statTrakAnchor: null, statTrak: null,
      leftGun: null, rightGun: null, slideL: null, slideR: null, muzzleL: null, muzzleR: null, ejectL: null, ejectR: null,
      cylinder: null, hammer: null, belt: null, barrel: null, sheath: null, clawsL: null, clawsR: null,
      dualWield: false, isClaws: false,
      grip: new THREE.Vector3(0, -0.045, 0.0),
      guard: new THREE.Vector3(0, 0, -0.3),
      id, skinId: skinId || 'default', wear: wearVal, pistol: false,
    };

    const curvedMag = (parent, n, segLen, w, d, step, mat, withWindow = false) => {
      const gs = GS();
      if (gs && gs.ribbedMag) {
        const rm = gs.ribbedMag({ n, segLen, w, d, step }, Math.min(4, n), withWindow, { mag: mat, trim: M.trim, brass: M.brass });
        parent.add(rm);
        return;
      }
      let y = 0, z = 0, a = 0;
      for (let k = 0; k < n; k++) {
        const dy = -Math.cos(a), dz = -Math.sin(a);
        part(parent, rbox(w, segLen * 1.06, d, 0.004), mat, 0, y + dy * segLen / 2, z + dz * segLen / 2, a);
        y += dy * segLen; z += dz * segLen; a += step;
      }
    };

    const isThirdPerson = !!(opts && opts.thirdPerson);
    const gs = GS();

    // ==================== 现有突击步枪（CS2/CF 级精雕轮廓升级） ====================
    if (id === 'ak47') {
      // 雕塑斜切冲压机匣 + 弧形防尘顶盖 + 铆钉/快慢机/抛壳窗细节
      if (gs && gs.extrudeProfile) {
        const rcvPts = [
          [-0.035, 0.002], [0.275, 0.002], [0.275, 0.068], [0.235, 0.072],
          [0.015, 0.070], [-0.035, 0.064],
        ];
        part(g, gs.extrudeProfile(rcvPts, 0.046, 0.0038, { sideProfile: true }), M.gun, 0, 0, 0);
        // 弧顶冲压机匣盖
        const lidPts = [[-0.028, 0.066], [0.238, 0.068], [0.228, 0.088], [0.006, 0.088], [-0.026, 0.078]];
        part(g, gs.extrudeProfile(lidPts, 0.040, 0.0065, { sideProfile: true }), M.gun2, 0, 0, 0);
        // 标志性斜切渐宽上下护木（带散热凹槽）
        const lhgPts = [[0.276, 0.000], [0.478, 0.006], [0.486, 0.052], [0.276, 0.054]];
        part(g, gs.extrudeProfile(lhgPts, 0.052, 0.0085, { sideProfile: true }), M.wood, 0, 0, 0);
        const uhgPts = [[0.296, 0.056], [0.464, 0.056], [0.456, 0.086], [0.304, 0.086]];
        part(g, gs.extrudeProfile(uhgPts, 0.040, 0.0075, { sideProfile: true }), M.wood, 0, 0, 0);
        // 标志性下垂弧背 AK 枪托（彻底告别直楞方木块！）
        const stkPts = [
          [-0.032, 0.058], [-0.032, 0.004], [-0.292, -0.064], [-0.296, 0.026],
        ];
        part(g, gs.extrudeProfile(stkPts, 0.042, 0.008, { sideProfile: true }), M.wood, 0, 0, 0);
      } else {
        part(g, rbox(0.048, 0.068, 0.30, 0.006), M.gun, 0, 0.03, -0.12);
        part(g, rbox(0.056, 0.054, 0.21, 0.011), M.wood, 0, 0.022, -0.38);
        part(g, rbox(0.042, 0.068, 0.27, 0.012), M.wood, 0, -0.008, 0.16, -0.1);
      }
      // 护木散热槽 + 金属照门座 + 导气管 + 45° 导气箍
      for (const sx of [-1, 1]) {
        part(g, rbox(0.003, 0.008, 0.10, 0.001), M.dark, sx * 0.026, 0.034, -0.38);
      }
      part(g, rbox(0.028, 0.024, 0.052, 0.004), M.rawMetal, 0, 0.078, -0.285);
      part(g, cylZ(0.009, 0.009, 0.11, 12), M.rawMetal, 0, 0.070, -0.50);
      part(g, rbox(0.020, 0.038, 0.026, 0.004), M.rawMetal, 0, 0.054, -0.55, -0.32);
      // 车削阶梯枪管 + 标志性斜切防跳补偿器 + 凹陷深黑膛口 + 环护准星
      addLatheBarrel(g, [[0.0115, 0.0], [0.0102, -0.23], [0.0132, -0.265], [0.0138, -0.315], [0.011, -0.325]], M.rawMetal, 0, 0.035, -0.46, 16);
      addCrown(g, 0.011, 0.0062, M, 0, 0.035, -0.785);
      part(g, rbox(0.020, 0.050, 0.028, 0.003), M.rawMetal, 0, 0.058, -0.69);
      for (const sx of [-1, 1]) part(g, rbox(0.003, 0.024, 0.008, 0.001), M.rawMetal, sx * 0.008, 0.092, -0.69);
      part(g, rbox(0.0035, 0.022, 0.0035, 0.0008), M.rawMetal, 0, 0.092, -0.69);
      part(g, rbox(0.0034, 0.0036, 0.0044, 0.0008), M.sightGreen, 0, 0.104, -0.689);
      // 枪托钢尾垫 + 铆钉 + 快慢机 + 抛壳窗 + 扳机护圈 + 精雕斜握把
      part(g, rbox(0.044, 0.094, 0.014, 0.004), M.rawMetal, 0, -0.020, 0.298, -0.08);
      part(g, rbox(0.006, 0.006, 0.068, 0.002), M.rawMetal, 0, -0.034, -0.060);
      part(g, rbox(0.005, 0.022, 0.007, 0.002), M.steel, 0, -0.018, -0.066, -0.18);
      addGrip(g, 0.031, 0.100, 0.044, M.poly, 0, 0.004, -0.008, 0.026);
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, {
          ejectionPort: { x: 0.023, y: 0.058, z: -0.145, h: 0.018, len: 0.078 },
          pins: [[0.018, -0.085, 0.049], [0.018, -0.145, 0.049], [0.046, -0.245, 0.049]],
          selector: { x: 0.025, y: 0.038, z: -0.065, rx: 0.14 },
        }, M);
      }
      const mag = node(g, 0, 0.000, -0.17); curvedMag(mag, 5, 0.052, 0.028, 0.074, 0.13, M.mag, false); r.mag = mag;
      r.bolt = part(g, rbox(0.018, 0.010, 0.020, 0.002), M.steel, 0.030, 0.058, -0.195);
      r.muzzle.position.set(0, 0.035, -0.79); r.eject.position.set(0.03, 0.065, -0.12);
      r.grip.set(0, -0.042, 0.006); r.guard.set(0, 0.004, -0.37); r.magWell = new THREE.Vector3(0, 0.0, -0.17);
      r.charmAnchor = node(g, -0.028, 0.032, -0.33);
      r.statTrakAnchor = node(g, -0.028, 0.042, -0.15);
    } else if (id === 'm4a4') {
      // CS2 精雕 AR-15 上下机匣 + 喇叭弹匣井 + CNC 全长导轨 + 低轮廓折叠照门 + 梯形战术枪托
      if (gs && gs.extrudeProfile) {
        const upPts = [[-0.024, 0.024], [0.228, 0.024], [0.228, 0.074], [-0.016, 0.074], [-0.024, 0.058]];
        part(g, gs.extrudeProfile(upPts, 0.048, 0.0042, { sideProfile: true }), M.gun, 0, 0, 0);
        const lowPts = [
          [-0.018, 0.024], [0.214, 0.024], [0.204, -0.048], [0.118, -0.048],
          [0.104, -0.006], [0.024, -0.006], [-0.016, 0.002],
        ];
        part(g, gs.extrudeProfile(lowPts, 0.042, 0.0038, { sideProfile: true }), M.gun2, 0, 0, 0);
        // SOPMOD 梯形收缩枪托 + 弧形腮垫
        const stkPts = [[-0.125, 0.052], [-0.268, 0.052], [-0.268, -0.046], [-0.205, -0.044], [-0.125, 0.008]];
        part(g, gs.extrudeProfile(stkPts, 0.044, 0.007, { sideProfile: true }), M.gun, 0, 0, 0);
      } else {
        part(g, rbox(0.05, 0.056, 0.25, 0.006), M.gun, 0, 0.045, -0.1);
        part(g, rbox(0.044, 0.04, 0.2, 0.006), M.gun2, 0, 0.005, -0.09);
        part(g, rbox(0.044, 0.078, 0.14, 0.012), M.gun, 0, 0.005, 0.2);
      }
      // CNC 真导轨 + 低轮廓双耳折叠后照门（彻底告别旧版悬浮黑方块！）
      addRail(g, 0.24, 0.022, M, 0, 0.074, -0.10);
      part(g, rbox(0.020, 0.010, 0.024, 0.002), M.trim, 0, 0.088, -0.006);
      for (const sx of [-1, 1]) {
        part(g, rbox(0.004, 0.014, 0.010, 0.001), M.trim, sx * 0.0075, 0.097, -0.002);
        part(g, rbox(0.0026, 0.0026, 0.0028, 0.0006), M.sightGreen, sx * 0.0062, 0.102, 0.003);
      }
      // 三角前准星支架 + 荧光准星
      part(g, rbox(0.018, 0.054, 0.022, 0.003), M.rawMetal, 0, 0.080, -0.465);
      part(g, rbox(0.0034, 0.0038, 0.0042, 0.0008), M.sightGreen, 0, 0.108, -0.464);
      // 辅助推机柄 & 抛壳防弹块 + 铆钉销
      part(g, cylZ(0.0065, 0.0065, 0.024, 10), M.rawMetal, 0.026, 0.044, -0.022, 0, 0.35);
      part(g, rbox(0.030, 0.010, 0.014, 0.003), M.rawMetal, 0, 0.072, 0.026);
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, {
          ejectionPort: { x: 0.025, y: 0.048, z: -0.10, h: 0.016, len: 0.066 },
          pins: [[0.014, -0.022, 0.046], [0.014, -0.186, 0.046]],
          selector: { x: -0.023, y: 0.008, z: -0.036, rx: -0.35 },
        }, M);
      }
      // Gunsmith 2.0 M-LOK 镂空八角护木 + 车削枪管鸟笼消焰器 + 深黑膛口
      addSlottedGuard(g, 0.22, 0.050, 0.052, 4, M, 0, 0.042, -0.34, { bottomRail: true });
      addLatheBarrel(g, [[0.010, 0.0], [0.009, -0.18], [0.0125, -0.195], [0.012, -0.24], [0.0092, -0.245]], M.rawMetal, 0, 0.04, -0.44, 16);
      addCrown(g, 0.0095, 0.0052, M, 0, 0.04, -0.686);
      part(g, cylZ(0.0155, 0.0155, 0.19, 14), M.rawMetal, 0, 0.032, 0.11);
      part(g, rbox(0.046, 0.098, 0.016, 0.005), M.poly, 0, 0.003, 0.274);
      addGrip(g, 0.030, 0.096, 0.042, M.poly, 0, 0.002, -0.006, 0.028);
      part(g, rbox(0.006, 0.006, 0.072, 0.002), M.trim, 0, -0.026, -0.068);
      part(g, rbox(0.0045, 0.018, 0.006, 0.0015), M.steel, 0, -0.012, -0.068, -0.2);
      const mag = node(g, 0, -0.045, -0.155); curvedMag(mag, 4, 0.045, 0.03, 0.068, 0.05, M.mag, true); r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.01, 0.02, 0.003), M.steel, 0.026, 0.050, -0.09);
      r.muzzle.position.set(0, 0.04, -0.69); r.eject.position.set(0.03, 0.05, -0.08);
      r.grip.set(0, -0.042, 0.008); r.guard.set(0, 0.005, -0.33); r.magWell = new THREE.Vector3(0, -0.045, -0.155);
      r.charmAnchor = node(g, -0.028, 0.038, -0.31);
      r.statTrakAnchor = node(g, -0.028, 0.045, -0.11);
    } else if (id === 'm4a1s') {
      // M4A1-S 精雕修长消音卡宾（精雕上下机匣 + 经典低轮廓提把照门 + 滚花修长消音器）
      if (gs && gs.extrudeProfile) {
        const upPts = [[-0.024, 0.024], [0.222, 0.024], [0.222, 0.072], [-0.016, 0.072], [-0.024, 0.058]];
        part(g, gs.extrudeProfile(upPts, 0.046, 0.0040, { sideProfile: true }), M.gun, 0, 0, 0);
        const lowPts = [
          [-0.018, 0.024], [0.210, 0.024], [0.200, -0.046], [0.120, -0.046],
          [0.106, -0.006], [0.024, -0.006], [-0.016, 0.002],
        ];
        part(g, gs.extrudeProfile(lowPts, 0.040, 0.0036, { sideProfile: true }), M.gun2, 0, 0, 0);
        const stkPts = [[-0.125, 0.050], [-0.268, 0.050], [-0.268, -0.042], [-0.208, -0.040], [-0.125, 0.008]];
        part(g, gs.extrudeProfile(stkPts, 0.042, 0.0068, { sideProfile: true }), M.gun, 0, 0, 0);
      } else {
        part(g, rbox(0.048, 0.054, 0.24, 0.006), M.gun, 0, 0.045, -0.1);
        part(g, rbox(0.042, 0.038, 0.2, 0.006), M.gun2, 0, 0.005, -0.09);
      }
      addRail(g, 0.23, 0.021, M, 0, 0.072, -0.10);
      part(g, rbox(0.018, 0.010, 0.024, 0.002), M.trim, 0, 0.086, -0.006);
      for (const sx of [-1, 1]) {
        part(g, rbox(0.0036, 0.013, 0.010, 0.001), M.trim, sx * 0.007, 0.095, -0.002);
        part(g, rbox(0.0024, 0.0024, 0.0026, 0.0006), M.sightGreen, sx * 0.0058, 0.100, 0.003);
      }
      part(g, rbox(0.015, 0.044, 0.020, 0.003), M.rawMetal, 0, 0.078, -0.455);
      part(g, rbox(0.0032, 0.0036, 0.0040, 0.0008), M.sightGreen, 0, 0.101, -0.454);
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, {
          ejectionPort: { x: 0.024, y: 0.048, z: -0.10, h: 0.015, len: 0.064 },
          pins: [[0.014, -0.022, 0.044], [0.014, -0.184, 0.044]],
          selector: { x: -0.022, y: 0.008, z: -0.036, rx: -0.35 },
        }, M);
      }
      addSlottedGuard(g, 0.23, 0.046, 0.048, 4, M, 0, 0.041, -0.34);
      // 修长滚花消音器 + 深黑膛口
      addLatheBarrel(g, [[0.0095, 0.0], [0.0095, -0.12], [0.0195, -0.135], [0.0185, -0.15], [0.0185, -0.39], [0.0155, -0.405]], M.rawMetal, 0, 0.04, -0.45, 20, { knurl: 0.72 });
      addCrown(g, 0.0155, 0.0068, M, 0, 0.04, -0.856);
      part(g, cylZ(0.015, 0.015, 0.18, 14), M.rawMetal, 0, 0.032, 0.11);
      part(g, rbox(0.044, 0.094, 0.016, 0.005), M.poly, 0, 0.004, 0.274);
      addGrip(g, 0.029, 0.094, 0.040, M.poly, 0, 0.002, -0.006, 0.028);
      part(g, rbox(0.006, 0.006, 0.070, 0.002), M.trim, 0, -0.026, -0.066);
      const mag = node(g, 0, -0.045, -0.155);
      part(mag, rbox(0.026, 0.145, 0.06, 0.004), M.mag, 0, -0.065, 0); r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.01, 0.02, 0.003), M.steel, 0.025, 0.050, -0.09);
      r.muzzle.position.set(0, 0.04, -0.86); r.eject.position.set(0.03, 0.05, -0.08);
      r.grip.set(0, -0.042, 0.008); r.guard.set(0, 0.005, -0.34); r.magWell = new THREE.Vector3(0, -0.045, -0.155);
      r.charmAnchor = node(g, -0.026, 0.038, -0.31);
      r.statTrakAnchor = node(g, -0.027, 0.045, -0.11);
    } else if (id === 'galil') {
      part(g, rbox(0.046, 0.066, 0.3, 0.006), M.gun, 0, 0.03, -0.12);
      part(g, rbox(0.042, 0.024, 0.27, 0.008), M.gun2, 0, 0.072, -0.115);
      addSlottedGuard(g, 0.22, 0.050, 0.050, 4, M, 0, 0.026, -0.38);
      addLatheBarrel(g, [[0.0095, 0.0], [0.009, -0.25], [0.0125, -0.27], [0.012, -0.31]], M.rawMetal, 0, 0.036, -0.45, 14);
      part(g, rbox(0.02, 0.046, 0.024, 0.003), M.rawMetal, 0, 0.06, -0.68);
      part(g, rbox(0.0036, 0.0038, 0.0044, 0.0008), M.sightGreen, 0, 0.084, -0.679);
      part(g, cylZ(0.008, 0.008, 0.25, 8), M.trim, 0, 0.024, 0.16, -0.06);
      part(g, cylZ(0.008, 0.008, 0.25, 8), M.trim, 0, -0.036, 0.16, 0.08);
      part(g, rbox(0.034, 0.095, 0.022, 0.005), M.dark, 0, -0.005, 0.285);
      part(g, rbox(0.03, 0.096, 0.044, 0.008), M.poly, 0, -0.045, 0.0, 0.26);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.trim, 0, -0.034, -0.06);
      const mag = node(g, 0, -0.006, -0.17); curvedMag(mag, 5, 0.056, 0.026, 0.07, 0.12, M.mag, false); r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.014, 0.024, 0.004), M.steel, 0.032, 0.062, -0.18);
      r.muzzle.position.set(0, 0.036, -0.77); r.eject.position.set(0.03, 0.06, -0.11);
      r.guard.set(0, 0.002, -0.37); r.magWell = new THREE.Vector3(0, -0.006, -0.17);
      r.charmAnchor = node(g, -0.027, 0.026, -0.32);
      r.statTrakAnchor = node(g, -0.026, 0.040, -0.14);
    } else if (id === 'famas') {
      part(g, rbox(0.048, 0.074, 0.44, 0.008), M.gun, 0, 0.032, 0.04);
      part(g, rbox(0.046, 0.058, 0.22, 0.008), M.gun, 0, 0.03, -0.24);
      part(g, rbox(0.05, 0.095, 0.024, 0.006), M.dark, 0, 0.022, 0.265);
      part(g, rbox(0.044, 0.024, 0.16, 0.008), M.gun2, 0, 0.072, 0.17);
      part(g, rbox(0.024, 0.02, 0.36, 0.004), M.gun2, 0, 0.122, -0.06);
      for (let i = 0; i < 8; i++) part(g, rbox(0.026, 0.005, 0.014, 0.001), M.trim, 0, 0.134, -0.21 + i * 0.042);
      part(g, rbox(0.022, 0.056, 0.042, 0.004), M.gun2, 0, 0.094, 0.09, -0.28);
      part(g, rbox(0.022, 0.056, 0.042, 0.004), M.gun2, 0, 0.094, -0.21, 0.28);
      part(g, rbox(0.022, 0.046, 0.024, 0.003), M.dark, 0, 0.095, -0.06);
      part(g, rbox(0.014, 0.022, 0.016, 0.002), M.dark, 0, 0.142, 0.105);
      part(g, rbox(0.005, 0.02, 0.008, 0.001), M.dark, 0, 0.142, -0.225);
      part(g, rbox(0.0036, 0.0038, 0.0044, 0.0008), M.sightGreen, 0, 0.151, -0.224);
      r.bolt = part(g, rbox(0.014, 0.014, 0.038, 0.003), M.steel, 0, 0.088, -0.14);
      for (let i = 0; i < 4; i++) part(g, rbox(0.05, 0.014, 0.014, 0.002), M.dark, 0, 0.036, -0.18 - i * 0.036);
      for (const sx of [-1, 1]) part(g, cylZ(0.0055, 0.0055, 0.25, 8), M.rawMetal, sx * 0.028, 0.052, -0.18);
      addLatheBarrel(g, [[0.010, 0.0], [0.0095, -0.22], [0.013, -0.235], [0.0125, -0.275]], M.rawMetal, 0, 0.042, -0.32, 14);
      part(g, rbox(0.03, 0.096, 0.042, 0.008), M.poly, 0, -0.048, 0.0, 0.24);
      part(g, rbox(0.008, 0.008, 0.125, 0.002), M.dark, 0, -0.082, -0.068);
      part(g, rbox(0.008, 0.082, 0.01, 0.002), M.dark, 0, -0.042, -0.126);
      part(g, rbox(0.005, 0.022, 0.007, 0.002), M.steel, 0, -0.024, -0.058);
      const mag = node(g, 0, -0.018, 0.118);
      part(mag, rbox(0.026, 0.155, 0.062, 0.004), M.mag, 0, -0.072, 0, -0.08);
      r.mag = mag;
      r.muzzle.position.set(0, 0.042, -0.60); r.eject.position.set(0.028, 0.055, 0.10);
      r.grip.set(0, -0.048, 0.0); r.guard.set(0, 0.002, -0.25);
      r.magWell = new THREE.Vector3(0, -0.018, 0.118);
      r.charmAnchor = node(g, -0.027, 0.032, -0.24);
      r.statTrakAnchor = node(g, -0.027, 0.044, -0.05);
    } else if (id === 'aug') {
      // AUG 无托步枪：流线型一体聚合物枪身 + 真 3D 64 段超薄施华洛世奇宽视野镜
      if (gs && gs.extrudeProfile) {
        const bodyPts = [
          [-0.275, -0.036], [-0.275, 0.056], [-0.06, 0.060], [0.24, 0.060],
          [0.31, 0.048], [0.31, 0.008], [0.16, -0.006], [0.02, -0.008],
          [-0.08, -0.028], [-0.24, -0.036],
        ];
        part(g, gs.extrudeProfile(bodyPts, 0.048, 0.0085, { sideProfile: true }), M.green, 0, 0, 0);
      } else {
        part(g, rbox(0.05, 0.092, 0.44, 0.014), M.green, 0, 0.018, 0.05);
        part(g, rbox(0.046, 0.064, 0.18, 0.012), M.green, 0, 0.026, -0.22);
      }
      part(g, rbox(0.050, 0.100, 0.022, 0.006), M.poly, 0, 0.010, 0.282);
      // 紧凑铝合金机匣座（严格低于光轴下缘，绝不阻挡 3D 光学视窗！）
      part(g, rbox(0.042, 0.030, 0.22, 0.006), M.gun2, 0, 0.062, -0.135);
      mountOptic(g, r, 'aug', M, 0, 0.078, -0.135);
      // 人体工学握把 + 经典全包护指弓 + 前置折叠垂直握把
      addGrip(g, 0.030, 0.096, 0.042, M.green, 0, 0.000, -0.006, 0.022);
      part(g, rbox(0.010, 0.010, 0.115, 0.003), M.green, 0, -0.084, -0.056);
      part(g, rbox(0.010, 0.084, 0.012, 0.003), M.green, 0, -0.042, -0.112);
      part(g, rbox(0.025, 0.088, 0.030, 0.008), M.poly, 0, -0.038, -0.29, -0.10);
      // 车削凹槽快拆枪管 + 郁金香消焰器 + 深黑枪口膛口
      addLatheBarrel(g, [[0.011, 0.0], [0.010, -0.25], [0.0135, -0.275], [0.012, -0.32]], M.rawMetal, 0, 0.054, -0.29, 16, { flutes: 6, fluteMinZ: -0.24, fluteMaxZ: -0.03 });
      addCrown(g, 0.012, 0.006, M, 0, 0.054, -0.611);
      part(g, cylZ(0.008, 0.008, 0.06, 10), M.rawMetal, 0.016, 0.042, -0.35);
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, { ejectionPort: { x: 0.025, y: 0.044, z: 0.11, h: 0.016, len: 0.062 }, pins: [[0.024, -0.08, 0.050], [0.024, 0.04, 0.050]] }, M);
      }
      r.bolt = part(g, rbox(0.015, 0.012, 0.026, 0.003), M.steel, -0.027, 0.064, -0.225);
      const mag = node(g, 0, -0.026, 0.125);
      curvedMag(mag, 4, 0.042, 0.028, 0.064, 0.04, M.mag, true);
      r.mag = mag;
      r.muzzle.position.set(0, 0.054, -0.62); r.eject.position.set(0.028, 0.052, 0.11);
      r.grip.set(0, -0.044, 0.006); r.guard.set(0, -0.055, -0.29);
      r.magWell = new THREE.Vector3(0, -0.026, 0.125);
      r.charmAnchor = node(g, -0.027, 0.030, -0.24);
      r.statTrakAnchor = node(g, -0.028, 0.042, -0.05);
    } else if (id === 'sg553') {
      // SG 553 瑞士战术卡宾：精雕上下机匣 + CNC 全长导轨 + 64 段超薄 2.5× ACOG 红尖顶棱镜
      if (gs && gs.extrudeProfile) {
        const upPts = [[-0.030, 0.022], [0.246, 0.022], [0.246, 0.072], [-0.022, 0.072], [-0.030, 0.058]];
        part(g, gs.extrudeProfile(upPts, 0.046, 0.0040, { sideProfile: true }), M.gun, 0, 0, 0);
        const lowPts = [[-0.024, 0.022], [0.218, 0.022], [0.208, -0.042], [0.128, -0.042], [0.110, -0.004], [-0.020, -0.002]];
        part(g, gs.extrudeProfile(lowPts, 0.042, 0.0036, { sideProfile: true }), M.gun2, 0, 0, 0);
      } else {
        part(g, rbox(0.048, 0.054, 0.28, 0.006), M.gun, 0, 0.042, -0.11);
        part(g, rbox(0.044, 0.04, 0.22, 0.006), M.gun2, 0, 0.004, -0.10);
      }
      addRail(g, 0.28, 0.022, M, 0, 0.072, -0.12);
      // 挂载真 3D 64 段宽视野 ACOG 棱镜镜体 + 顶部红光纤管
      mountOptic(g, r, 'sg553', M, 0, 0.080, -0.095);
      addSlottedGuard(g, 0.22, 0.050, 0.054, 4, M, 0, 0.038, -0.36);
      part(g, rbox(0.022, 0.038, 0.028, 0.004), M.rawMetal, 0, 0.050, -0.49);
      addLatheBarrel(g, [[0.0105, 0.0], [0.010, -0.18], [0.0135, -0.195], [0.0135, -0.24]], M.rawMetal, 0, 0.042, -0.47, 16);
      addCrown(g, 0.0135, 0.0062, M, 0, 0.042, -0.711);
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, {
          ejectionPort: { x: 0.024, y: 0.048, z: -0.11, h: 0.016, len: 0.068 },
          pins: [[0.014, -0.02, 0.045], [0.014, -0.19, 0.045]],
          selector: { x: -0.022, y: 0.010, z: -0.04, rx: -0.3 },
        }, M);
      }
      // 瑞士标志性镂空侧折叠枪托 + 人体工学握把
      part(g, rbox(0.044, 0.054, 0.028, 0.005), M.trim, 0, 0.028, 0.042);
      part(g, rbox(0.020, 0.020, 0.22, 0.005), M.gun, 0, 0.036, 0.16, -0.04);
      part(g, rbox(0.016, 0.016, 0.23, 0.005), M.gun, 0, -0.024, 0.16, 0.12);
      part(g, rbox(0.04, 0.098, 0.024, 0.006), M.poly, 0, -0.002, 0.275);
      addGrip(g, 0.030, 0.096, 0.042, M.poly, 0, 0.002, -0.006, 0.026);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.trim, 0, -0.026, -0.065);
      r.bolt = part(g, rbox(0.016, 0.012, 0.024, 0.003), M.steel, 0.03, 0.052, -0.12);
      const mag = node(g, 0, -0.032, -0.165);
      curvedMag(mag, 5, 0.046, 0.029, 0.068, 0.09, M.mag, true);
      r.mag = mag;
      r.muzzle.position.set(0, 0.042, -0.71); r.eject.position.set(0.03, 0.052, -0.10);
      r.grip.set(0, -0.042, 0.008); r.guard.set(0, 0.004, -0.35);
      r.magWell = new THREE.Vector3(0, -0.032, -0.165);
      r.charmAnchor = node(g, -0.028, 0.036, -0.31);
      r.statTrakAnchor = node(g, -0.027, 0.042, -0.12);
    }

    // ==================== 重火力机枪（M249 & Negev） ====================
    else if (id === 'm249') {
      // M249 战术轻机枪：重型方正机匣 + 顶部翻盖供弹导轨 + 散热孔护筒 + 外露黄铜弹链盒 + 折叠两脚架
      part(g, rbox(0.064, 0.082, 0.34, 0.007), M.gun, 0, 0.036, -0.13);
      part(g, rbox(0.056, 0.024, 0.25, 0.005), M.gun2, 0, 0.084, -0.10); // 顶部供弹翻盖
      for (let i = 0; i < 8; i++) part(g, rbox(0.026, 0.005, 0.012, 0.001), M.trim, 0, 0.099, -0.20 + i * 0.028);
      part(g, rbox(0.018, 0.022, 0.016, 0.003), M.trim, 0, 0.104, 0.01); // 后照门
      // 散热打孔重型护木与提把
      addSlottedGuard(g, 0.27, 0.060, 0.062, 5, M, 0, 0.036, -0.42, { doubleRow: true, bottomRail: true });
      part(g, rbox(0.016, 0.036, 0.012, 0.003), M.rawMetal, 0.024, 0.088, -0.34, 0, 0, -0.35); // 侧倾提把立柱
      part(g, cylZ(0.0085, 0.0085, 0.10, 10), M.poly, 0.038, 0.106, -0.36);
      // 凹槽重型枪管 + 鸟笼多室制退器 + 导气筒 + 折叠两脚架
      addLatheBarrel(g, [[0.013, 0.0], [0.012, -0.22], [0.0145, -0.24], [0.0115, -0.29], [0.0155, -0.31], [0.0155, -0.355]], M.rawMetal, 0, 0.050, -0.52, 16, { flutes: 6, fluteMinZ: -0.22, fluteMaxZ: -0.02 });
      part(g, cylZ(0.011, 0.011, 0.20, 10), M.rawMetal, 0, 0.018, -0.58);
      part(g, rbox(0.014, 0.034, 0.018, 0.003), M.rawMetal, 0, 0.074, -0.78);
      part(g, rbox(0.0038, 0.0038, 0.0046, 0.0008), M.sightGreen, 0, 0.092, -0.78);
      for (const sx of [-1, 1]) {
        part(g, cylZ(0.006, 0.006, 0.26, 8), M.trim, sx * 0.034, 0.006, -0.45);
      }
      // 重型机枪枪托 + 精雕握把 + 深黑膛口
      part(g, rbox(0.050, 0.092, 0.25, 0.012), M.gun, 0, 0.006, 0.155, -0.04);
      part(g, rbox(0.054, 0.105, 0.018, 0.005), M.poly, 0, 0.002, 0.285);
      addGrip(g, 0.034, 0.098, 0.046, M.poly, 0, 0.000, -0.006, 0.026);
      part(g, rbox(0.007, 0.007, 0.075, 0.002), M.trim, 0, -0.032, -0.068);
      addCrown(g, 0.0155, 0.0075, M, 0, 0.050, -0.876);
      // 100 发盒式弹链箱 + 外露黄铜弹链（r.belt 随开火高频抖动）
      const mag = node(g, 0, -0.008, -0.18);
      if (gs && gs.ribbedMag) {
        const boxMag = gs.ribbedMag(null, 4, false, { mag: M.mag, trim: M.trim, brass: M.brass }, { style: 'box', w: 0.092, h: 0.125, d: 0.096, beltRounds: 7 });
        mag.add(boxMag);
        r.belt = boxMag.userData.belt || null;
      } else {
        part(mag, rbox(0.092, 0.125, 0.096, 0.008), M.mag, 0, -0.062, 0);
      }
      r.mag = mag;
      r.bolt = part(g, rbox(0.018, 0.014, 0.030, 0.003), M.steel, 0.038, 0.056, -0.15);
      r.muzzle.position.set(0, 0.050, -0.89); r.eject.position.set(0.04, 0.052, -0.12);
      r.guard.set(0, -0.01, -0.40); r.magWell = new THREE.Vector3(0, -0.008, -0.18);
      r.charmAnchor = node(g, -0.035, 0.036, -0.35);
      r.statTrakAnchor = node(g, -0.036, 0.052, -0.12);
    } else if (id === 'negev') {
      // Negev 暴风重机枪：紧凑重型斜切机匣 + 四面散热导轨护筒 + 150 发大容量弹鼓链箱 + 骨架折叠托
      part(g, rbox(0.062, 0.078, 0.30, 0.007), M.gun, 0, 0.034, -0.11);
      part(g, rbox(0.054, 0.022, 0.22, 0.005), M.gun2, 0, 0.080, -0.09);
      for (let i = 0; i < 7; i++) part(g, rbox(0.026, 0.005, 0.012, 0.001), M.trim, 0, 0.094, -0.18 + i * 0.028);
      addSlottedGuard(g, 0.25, 0.062, 0.062, 5, M, 0, 0.034, -0.38, { doubleRow: true, bottomRail: true });
      // 前置倾斜稳定握把 + 重型枪管与双室大口径制退器
      part(g, rbox(0.026, 0.082, 0.032, 0.008), M.poly, 0, -0.032, -0.36, 0.16);
      addLatheBarrel(g, [[0.0135, 0.0], [0.0125, -0.20], [0.016, -0.22], [0.013, -0.25], [0.0175, -0.27], [0.0175, -0.315]], M.rawMetal, 0, 0.044, -0.49, 16, { flutes: 8, fluteMinZ: -0.20, fluteMaxZ: -0.02 });
      part(g, rbox(0.014, 0.034, 0.016, 0.003), M.rawMetal, 0, 0.068, -0.71);
      part(g, rbox(0.0038, 0.0038, 0.0046, 0.0008), M.sightGreen, 0, 0.086, -0.71);
      // 骨架式金属侧折枪托
      part(g, rbox(0.044, 0.056, 0.028, 0.005), M.trim, 0, 0.028, 0.052);
      part(g, cylZ(0.009, 0.009, 0.23, 8), M.gun2, 0, 0.042, 0.17, -0.03);
      part(g, cylZ(0.0085, 0.0085, 0.23, 8), M.gun2, 0, -0.024, 0.17, 0.10);
      part(g, rbox(0.046, 0.104, 0.022, 0.006), M.poly, 0, 0.006, 0.285);
      addGrip(g, 0.034, 0.098, 0.046, M.poly, 0, 0.000, -0.006, 0.026);
      part(g, rbox(0.007, 0.007, 0.072, 0.002), M.trim, 0, -0.032, -0.065);
      addCrown(g, 0.0175, 0.0085, M, 0, 0.044, -0.806);
      // 150 发突击弹链箱 + 外露双排黄铜弹链
      const mag = node(g, 0, -0.006, -0.175);
      if (gs && gs.ribbedMag) {
        const boxMag = gs.ribbedMag(null, 5, false, { mag: M.mag, trim: M.trim, brass: M.brass }, { style: 'box', w: 0.106, h: 0.132, d: 0.102, beltRounds: 8 });
        mag.add(boxMag);
        r.belt = boxMag.userData.belt || null;
      } else {
        part(mag, rbox(0.106, 0.132, 0.102, 0.01), M.mag, 0, -0.066, 0);
      }
      r.mag = mag;
      r.bolt = part(g, rbox(0.018, 0.014, 0.028, 0.003), M.steel, 0.036, 0.054, -0.12);
      r.muzzle.position.set(0, 0.044, -0.82); r.eject.position.set(0.038, 0.050, -0.11);
      r.guard.set(0, -0.045, -0.36); r.magWell = new THREE.Vector3(0, -0.006, -0.175);
      r.charmAnchor = node(g, -0.034, 0.034, -0.32);
      r.statTrakAnchor = node(g, -0.035, 0.050, -0.10);
    }

    // ==================== 冲锋枪（P90 / MP9 / Kriss Vector） ====================
    else if (id === 'p90') {
      // P90 无托冲锋枪：经典镂空拇指孔人体工学流线枪身 + 极薄 EOTech 开放式全息快瞄镜
      if (gs && gs.extrudeProfile) {
        const p90Pts = [
          [-0.175, -0.056], [-0.175, 0.054], [0.22, 0.056], [0.33, 0.048],
          [0.33, -0.008], [0.25, -0.052], [0.16, -0.052], [0.13, -0.014],
          [0.04, -0.014], [0.00, -0.088], [-0.045, -0.088], [-0.175, -0.056],
        ];
        const p90Holes = [[[-0.125, -0.034], [-0.032, -0.034], [-0.022, 0.024], [-0.125, 0.024]]];
        part(g, gs.extrudeProfile(p90Pts, 0.046, 0.0075, { sideProfile: true, holes: p90Holes }), M.gun, 0, 0, 0);
      } else {
        part(g, rbox(0.046, 0.078, 0.34, 0.012), M.gun, 0, 0.015, -0.02);
        part(g, rbox(0.044, 0.056, 0.18, 0.01), M.gun, 0, 0.02, -0.24);
      }
      part(g, rbox(0.048, 0.106, 0.026, 0.007), M.poly, 0, -0.002, 0.178);
      addLatheBarrel(g, [[0.011, 0.0], [0.011, -0.10], [0.014, -0.12], [0.013, -0.15]], M.rawMetal, 0, 0.030, -0.29, 16);
      addCrown(g, 0.013, 0.006, M, 0, 0.030, -0.441);
      // 紧凑阳极氧化瞄具桥（顶部严控在 y=0.078 以下，绝不伸入全息玻璃窗！）
      part(g, rbox(0.028, 0.026, 0.068, 0.004), M.trim, 0, 0.064, -0.256);
      mountOptic(g, r, 'holo', M, 0, 0.078, -0.256, { color: 0xff3428, accent: 0xffb2a6, eyeDist: 0.088, width: 0.042, height: 0.034, length: 0.009 });
      const mag = node(g, 0, 0.062, -0.072);
      part(mag, rbox(0.038, 0.020, 0.23, 0.006), M.mag, 0, 0, 0);
      r.mag = mag;
      r.muzzle.position.set(0, 0.030, -0.44); r.eject.position.set(0.01, -0.035, 0.04);
      r.grip.set(0, -0.044, 0.012); r.guard.set(0, -0.032, -0.20); r.magWell = new THREE.Vector3(0, 0.068, -0.072);
      r.charmAnchor = node(g, -0.026, 0.030, -0.22);
      r.statTrakAnchor = node(g, -0.026, 0.036, -0.08);
    } else if (id === 'vector') {
      // Kriss Vector 维克托：标志性 Super-V 向下倾斜后坐外壳 + CNC 全长顶轨 + 超薄青色 EOTech 反射镜
      if (gs && gs.extrudeProfile) {
        const vecPts = [
          [-0.02, 0.072], [0.27, 0.072], [0.27, 0.008], [0.23, -0.012],
          [0.185, -0.074], [0.132, -0.074], [0.095, 0.004], [0.045, 0.004], [-0.02, 0.022],
        ];
        part(g, gs.extrudeProfile(vecPts, 0.046, 0.0045, { sideProfile: true }), M.gun, 0, 0, 0);
      } else {
        part(g, rbox(0.046, 0.064, 0.29, 0.008), M.gun, 0, 0.042, -0.125);
        part(g, rbox(0.042, 0.085, 0.088, 0.008), M.gun, 0, -0.024, -0.165, -0.24);
      }
      addRail(g, 0.27, 0.022, M, 0, 0.072, -0.125);
      mountOptic(g, r, 'holo', M, 0, 0.081, -0.115, { color: 0x24ecff, accent: 0xb6faff, eyeDist: 0.086, width: 0.040, height: 0.034, length: 0.009 });
      addLatheBarrel(g, [[0.012, 0.0], [0.012, -0.075], [0.0165, -0.085], [0.0165, -0.135]], M.rawMetal, 0, 0.022, -0.26, 16);
      addCrown(g, 0.0165, 0.0072, M, 0, 0.022, -0.396);
      part(g, rbox(0.036, 0.038, 0.065, 0.005), M.gun2, 0, 0.024, -0.295);
      // 折叠骨架托 + 精雕握把
      part(g, rbox(0.038, 0.048, 0.024, 0.004), M.trim, 0, 0.046, 0.032);
      part(g, rbox(0.018, 0.020, 0.20, 0.004), M.gun2, 0, 0.050, 0.14);
      part(g, rbox(0.016, 0.016, 0.20, 0.004), M.gun2, 0, -0.010, 0.14, 0.16);
      part(g, rbox(0.036, 0.088, 0.022, 0.006), M.poly, 0, 0.018, 0.242);
      addGrip(g, 0.030, 0.095, 0.042, M.poly, 0, 0.014, 0.002, 0.024);
      part(g, rbox(0.006, 0.006, 0.058, 0.002), M.trim, 0, -0.022, -0.055);
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, { ejectionPort: { x: 0.024, y: 0.048, z: -0.15, h: 0.015, len: 0.052 }, pins: [[0.034, -0.04, 0.048], [0.020, -0.16, 0.048]] }, M);
      }
      const mag = node(g, 0, -0.066, -0.162);
      part(mag, rbox(0.025, 0.165, 0.038, 0.004), M.mag, 0, -0.075, -0.024, 0.26);
      part(mag, rbox(0.028, 0.012, 0.044, 0.003), M.trim, 0, -0.155, -0.046, 0.26);
      r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.012, 0.024, 0.003), M.steel, -0.026, 0.048, -0.20);
      r.muzzle.position.set(0, 0.022, -0.40); r.eject.position.set(0.026, 0.048, -0.15);
      r.grip.set(0, -0.036, 0.014); r.guard.set(0, -0.038, -0.185); r.magWell = new THREE.Vector3(0, -0.066, -0.162);
      r.charmAnchor = node(g, -0.026, 0.024, -0.22);
      r.statTrakAnchor = node(g, -0.027, 0.044, -0.09);
    } else if (id === 'mp9') {
      part(g, rbox(0.042, 0.062, 0.24, 0.008), M.gun, 0, 0.032, -0.08);
      part(g, rbox(0.024, 0.012, 0.21, 0.003), M.trim, 0, 0.068, -0.09);
      for (let i = 0; i < 6; i++) part(g, rbox(0.026, 0.004, 0.012, 0.001), M.dark, 0, 0.075, -0.175 + i * 0.03);
      part(g, rbox(0.005, 0.01, 0.008, 0.001), M.dark, 0, 0.081, -0.188);
      part(g, rbox(0.0034, 0.0034, 0.004, 0.0008), M.sightGreen, 0, 0.085, -0.187);
      for (const sx of [-1, 1]) part(g, rbox(0.0028, 0.0028, 0.003, 0.0007), M.sightGreen, sx * 0.0055, 0.081, 0.008);
      addLatheBarrel(g, [[0.010, 0.0], [0.010, -0.06], [0.013, -0.07], [0.013, -0.095]], M.rawMetal, 0, 0.035, -0.195, 14);
      part(g, rbox(0.026, 0.075, 0.032, 0.008), M.gun2, 0, -0.03, -0.17, 0.12);
      part(g, rbox(0.032, 0.11, 0.045, 0.008), M.gun, 0, -0.05, 0.0, 0.18);
      part(g, rbox(0.012, 0.02, 0.2, 0.004), M.gun2, 0.026, 0.012, 0.06);
      part(g, rbox(0.024, 0.055, 0.016, 0.004), M.poly, 0.026, 0.006, 0.165);
      part(g, rbox(0.006, 0.006, 0.05, 0.002), M.trim, 0, -0.012, -0.06);
      r.bolt = part(g, rbox(0.012, 0.01, 0.022, 0.002), M.steel, 0.024, 0.048, -0.07);
      const mag = node(g, 0, -0.105, 0.01); part(mag, rbox(0.026, 0.078, 0.038, 0.004), M.mag, 0, -0.024, 0, 0.18); r.mag = mag;
      r.muzzle.position.set(0, 0.035, -0.295); r.eject.position.set(0.025, 0.05, -0.06);
      r.guard.set(0, -0.055, -0.168); r.magWell = new THREE.Vector3(0, -0.105, 0.01);
      r.charmAnchor = node(g, -0.024, 0.032, -0.15);
      r.statTrakAnchor = node(g, -0.024, 0.042, -0.07);
    }

    // ==================== 霰弹枪（Nova / XM1014 / AA-12） ====================
    else if (id === 'nova') {
      part(g, rbox(0.048, 0.064, 0.28, 0.01), M.gun, 0, 0.03, -0.12);
      part(g, cylZ(0.0135, 0.0135, 0.50, 14), M.rawMetal, 0, 0.048, -0.49);
      part(g, cylZ(0.012, 0.012, 0.42, 12), M.dark, 0, 0.016, -0.45);
      part(g, rbox(0.012, 0.014, 0.018, 0.003), M.rawMetal, 0, 0.066, -0.72);
      part(g, rbox(0.0042, 0.0042, 0.006, 0.0012), M.sightRed, 0, 0.074, -0.72);
      const pump = node(g, 0, 0.012, -0.36);
      part(pump, cylZ(0.025, 0.025, 0.17, 12), M.gun2, 0, 0, 0);
      for (let i = 0; i < 6; i++) part(pump, cylZ(0.0265, 0.0265, 0.008, 12), M.dark, 0, 0, -0.065 + i * 0.025);
      r.pump = pump;
      part(g, rbox(0.04, 0.072, 0.28, 0.012), M.gun, 0, -0.012, 0.14, 0.14);
      part(g, rbox(0.044, 0.105, 0.018, 0.005), M.poly, 0, -0.034, 0.28, 0.14);
      part(g, rbox(0.032, 0.088, 0.044, 0.01), M.poly, 0, -0.042, 0.0, 0.34);
      part(g, rbox(0.006, 0.006, 0.065, 0.002), M.trim, 0, -0.025, -0.065);
      r.bolt = part(g, rbox(0.01, 0.02, 0.045, 0.002), M.steel, 0.024, 0.042, -0.11);
      r.muzzle.position.set(0, 0.048, -0.75); r.eject.position.set(0.03, 0.045, -0.11);
      r.guard.set(0, 0.002, -0.36); r.magWell = new THREE.Vector3(0, -0.01, -0.14);
      r.charmAnchor = node(g, -0.027, 0.030, -0.22);
      r.statTrakAnchor = node(g, -0.027, 0.038, -0.10);
    } else if (id === 'xm1014') {
      part(g, rbox(0.05, 0.068, 0.27, 0.008), M.gun, 0, 0.032, -0.11);
      part(g, rbox(0.024, 0.01, 0.22, 0.003), M.trim, 0, 0.071, -0.11);
      for (let i = 0; i < 8; i++) part(g, rbox(0.026, 0.004, 0.012, 0.001), M.dark, 0, 0.077, -0.205 + i * 0.026);
      part(g, rbox(0.02, 0.022, 0.018, 0.003), M.dark, 0, 0.086, 0.005);
      for (const sx of [-1, 1]) part(g, rbox(0.003, 0.003, 0.003, 0.0008), M.sightGreen, sx * 0.0058, 0.093, 0.014);
      part(g, rbox(0.014, 0.022, 0.016, 0.003), M.rawMetal, 0, 0.074, -0.68);
      part(g, rbox(0.004, 0.004, 0.005, 0.001), M.sightRed, 0, 0.086, -0.679);
      part(g, cylZ(0.014, 0.014, 0.49, 14), M.rawMetal, 0, 0.05, -0.47);
      part(g, cylZ(0.0165, 0.0165, 0.045, 14), M.trim, 0, 0.05, -0.71);
      part(g, cylZ(0.013, 0.013, 0.46, 12), M.dark, 0, 0.016, -0.45);
      part(g, rbox(0.03, 0.048, 0.022, 0.004), M.trim, 0, 0.032, -0.58);
      part(g, rbox(0.052, 0.058, 0.23, 0.012), M.gun, 0, 0.024, -0.365);
      for (let i = 0; i < 7; i++) part(g, rbox(0.055, 0.012, 0.012, 0.002), M.dark, 0, 0.024, -0.275 - i * 0.03);
      part(g, rbox(0.008, 0.032, 0.11, 0.002), M.poly, -0.028, 0.036, -0.12);
      for (let i = 0; i < 4; i++) {
        part(g, cylY(0.0075, 0.0075, 0.046, 8), M.red, -0.035, 0.034, -0.155 + i * 0.024);
        part(g, cylY(0.008, 0.008, 0.012, 8), M.brass, -0.035, 0.058, -0.155 + i * 0.024);
      }
      part(g, cylZ(0.015, 0.015, 0.24, 10), M.rawMetal, 0, 0.022, 0.14);
      part(g, rbox(0.042, 0.068, 0.15, 0.011), M.gun, 0, -0.006, 0.21, 0.08);
      part(g, rbox(0.046, 0.105, 0.02, 0.006), M.poly, 0, -0.02, 0.285, 0.08);
      part(g, rbox(0.032, 0.095, 0.044, 0.009), M.poly, 0, -0.046, 0.0, 0.28);
      part(g, rbox(0.006, 0.006, 0.068, 0.002), M.trim, 0, -0.028, -0.065);
      r.bolt = part(g, rbox(0.016, 0.012, 0.038, 0.003), M.steel, 0.03, 0.045, -0.10);
      r.muzzle.position.set(0, 0.05, -0.74); r.eject.position.set(0.032, 0.048, -0.10);
      r.grip.set(0, -0.045, 0.0); r.guard.set(0, 0.002, -0.36);
      r.magWell = new THREE.Vector3(0, -0.012, -0.13);
      r.charmAnchor = node(g, -0.028, 0.024, -0.32);
      r.statTrakAnchor = node(g, -0.029, 0.050, -0.04);
    } else if (id === 'aa12') {
      // AA-12 全自动弹鼓连喷：标志性一体长方复合机匣 + 顶部高位准星桥 + 20 发巨型圆盘弹鼓
      if (gs && gs.extrudeProfile) {
        const aaPts = [
          [-0.27, -0.034], [-0.27, 0.068], [0.46, 0.068], [0.48, 0.054],
          [0.48, 0.012], [0.22, 0.002], [0.06, 0.002], [0.02, -0.014], [-0.14, -0.018],
        ];
        part(g, gs.extrudeProfile(aaPts, 0.054, 0.006, { sideProfile: true, uvScale: 2.5 }), M.gun, 0, 0, 0);
      } else {
        part(g, rbox(0.054, 0.082, 0.74, 0.010), M.gun, 0, 0.026, -0.10);
      }
      // 顶部加高照门/准星提把桥 + 棱纹防滑护木
      part(g, rbox(0.024, 0.020, 0.24, 0.004), M.trim, 0, 0.078, -0.14);
      part(g, rbox(0.022, 0.030, 0.020, 0.003), M.gun2, 0, 0.094, -0.01);
      part(g, rbox(0.014, 0.034, 0.020, 0.003), M.gun2, 0, 0.095, -0.44);
      part(g, rbox(0.0042, 0.0042, 0.005, 0.001), M.sightRed, 0, 0.112, -0.44);
      for (let i = 0; i < 6; i++) part(g, rbox(0.058, 0.014, 0.014, 0.002), M.dark, 0, 0.022, -0.28 - i * 0.032);
      // 粗口径重型霰弹枪管
      addLatheBarrel(g, [[0.0175, 0.0], [0.0165, -0.18], [0.0195, -0.195], [0.019, -0.235]], M.rawMetal, 0, 0.044, -0.47, 16);
      part(g, rbox(0.056, 0.104, 0.022, 0.006), M.poly, 0, 0.018, 0.278);
      part(g, rbox(0.032, 0.096, 0.044, 0.009), M.poly, 0, -0.048, 0.0, 0.26);
      part(g, rbox(0.007, 0.007, 0.068, 0.002), M.trim, 0, -0.032, -0.062);
      // 20 发标志性超大圆盘旋转弹鼓
      const mag = node(g, 0, -0.002, -0.175);
      if (gs && gs.ribbedMag) {
        mag.add(gs.ribbedMag(null, 8, false, { mag: M.mag, trim: M.trim }, { style: 'drum', radius: 0.074, depth: 0.052 }));
      } else {
        part(mag, cylZ(0.074, 0.074, 0.052, 20), M.mag, 0, -0.070, 0);
      }
      r.mag = mag;
      r.bolt = part(g, rbox(0.016, 0.014, 0.032, 0.003), M.steel, 0.030, 0.052, -0.15);
      r.muzzle.position.set(0, 0.044, -0.71); r.eject.position.set(0.034, 0.052, -0.14);
      r.guard.set(0, -0.004, -0.36); r.magWell = new THREE.Vector3(0, -0.002, -0.175);
      r.charmAnchor = node(g, -0.030, 0.034, -0.34);
      r.statTrakAnchor = node(g, -0.031, 0.046, -0.10);
    }

    // ==================== 狙击步枪（SSG08 / AWP / SCAR-20 / Barrett M82A1） ====================
    else if (id === 'ssg08') {
      part(g, rbox(0.052, 0.056, 0.34, 0.01), M.gun, 0, 0.02, -0.26);
      part(g, rbox(0.042, 0.048, 0.22, 0.008), M.gun2, 0, 0.05, -0.06);
      part(g, rbox(0.044, 0.105, 0.29, 0.014), M.gun, 0, -0.01, 0.18);
      part(g, rbox(0.032, 0.095, 0.044, 0.01), M.poly, 0, -0.048, 0.01, 0.28);
      addLatheBarrel(g, [[0.012, 0.0], [0.010, -0.44], [0.0145, -0.46], [0.014, -0.50]], M.rawMetal, 0, 0.05, -0.39, 14, { flutes: 6, fluteMinZ: -0.42, fluteMaxZ: -0.04 });
      // 真 3D 精工高倍狙击镜（无死黑封片）
      mountOptic(g, r, 'sniper', M, 0, 0.062, -0.06, { heavy: false, length: 0.28, axisY: 0.052 });
      const smag = node(g, 0, -0.022, -0.1); part(smag, rbox(0.034, 0.055, 0.065, 0.005), M.mag, 0, 0, 0); r.mag = smag;
      const sbolt = node(g, 0.022, 0.054, 0.03);
      part(sbolt, cylZ(0.0045, 0.0045, 0.046, 8), M.steel, 0.02, -0.01, 0, 0, Math.PI / 2 - 0.4, 0);
      part(sbolt, new THREE.SphereGeometry(0.011, 10, 8), M.trim, 0.04, -0.022, 0);
      r.bolt = sbolt;
      r.muzzle.position.set(0, 0.05, -0.90); r.eject.position.set(0.03, 0.06, -0.04);
      r.guard.set(0, -0.01, -0.3); r.grip.set(0, -0.05, 0.015); r.magWell = new THREE.Vector3(0, -0.022, -0.1);
      r.charmAnchor = node(g, -0.028, 0.024, -0.28);
      r.statTrakAnchor = node(g, -0.026, 0.050, -0.08);
    } else if (id === 'awp') {
      // AWP 北极战争精雕一体拇指孔狙击底盘（真正镂空拇指孔 + 托腮垫 + 凹槽浮置重管）
      if (gs && gs.extrudeProfile) {
        const awpPts = [
          [-0.365, -0.068], [-0.365, 0.048], [-0.14, 0.052], [-0.04, 0.040],
          [0.08, 0.044], [0.51, 0.046], [0.52, 0.008], [0.16, -0.014],
          [0.06, -0.026], [0.00, -0.092], [-0.05, -0.092], [-0.14, -0.048],
        ];
        const awpHoles = [[[-0.24, -0.034], [-0.085, -0.034], [-0.075, 0.018], [-0.24, 0.018]]];
        part(g, gs.extrudeProfile(awpPts, 0.054, 0.009, { sideProfile: true, holes: awpHoles }), M.green, 0, 0, 0);
      } else {
        part(g, rbox(0.06, 0.062, 0.36, 0.014), M.green, 0, 0.015, -0.33);
        part(g, rbox(0.052, 0.13, 0.32, 0.016), M.green, 0, -0.012, 0.2);
      }
      part(g, rbox(0.044, 0.044, 0.24, 0.006), M.gun2, 0, 0.052, -0.06);
      part(g, rbox(0.054, 0.122, 0.020, 0.006), M.poly, 0, -0.010, 0.372);
      part(g, rbox(0.046, 0.024, 0.13, 0.007), M.poly, 0, 0.058, 0.23);
      addLatheBarrel(g, [[0.014, 0.0], [0.012, -0.50], [0.018, -0.525], [0.0175, -0.585]], M.rawMetal, 0, 0.05, -0.43, 18, { flutes: 6, fluteMinZ: -0.48, fluteMaxZ: -0.05 });
      addCrown(g, 0.0175, 0.0085, M, 0, 0.05, -1.016);
      mountOptic(g, r, 'sniper', M, 0, 0.070, -0.07, { heavy: true, length: 0.32, axisY: 0.056 });
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, { ejectionPort: { x: 0.023, y: 0.056, z: -0.05, h: 0.016, len: 0.072 } }, M);
      }
      const amag = node(g, 0, -0.02, -0.08); part(amag, rbox(0.04, 0.05, 0.08, 0.006), M.mag, 0, 0, 0);
      const bolt = node(g, 0.024, 0.055, 0.03);
      part(bolt, cylZ(0.005, 0.005, 0.05, 10), M.steel, 0.022, -0.012, 0, 0, Math.PI / 2 - 0.4, 0);
      part(bolt, new THREE.SphereGeometry(0.012, 12, 10), M.trim, 0.044, -0.026, 0);
      r.bolt = bolt;
      r.mag = amag;
      r.muzzle.position.set(0, 0.05, -1.02); r.eject.position.set(0.03, 0.06, -0.04);
      r.guard.set(0, -0.012, -0.3); r.grip.set(0, -0.048, 0.018); r.magWell = new THREE.Vector3(0, -0.02, -0.08);
      r.charmAnchor = node(g, -0.033, 0.022, -0.34);
      r.statTrakAnchor = node(g, -0.028, 0.052, -0.08);
    } else if (id === 'scar20') {
      // SCAR-20 精确射手连狙：FN 经典沙色(FDE)一体长导轨机匣 + 自由浮置重枪管 + 可调托腮狙击托 + 20 发 DMR 弹匣
      const scarPri = sm ? M.gun : M.fde;
      const scarAcc = sm ? M.gun2 : M.fde2;
      part(g, rbox(0.052, 0.062, 0.34, 0.006), scarPri, 0, 0.046, -0.14);
      part(g, rbox(0.044, 0.038, 0.24, 0.005), scarAcc, 0, 0.004, -0.11);
      part(g, rbox(0.036, 0.048, 0.082, 0.005), scarAcc, 0, -0.026, -0.165);
      const scarGuard = gs ? gs.slottedHandguard(0.28, 0.050, 0.056, 5, { primary: scarPri, trim: M.trim, dark: M.dark, rawMetal: M.rawMetal }, { bottomRail: true }) : null;
      if (scarGuard) { scarGuard.position.set(0, 0.046, -0.44); g.add(scarGuard); }
      else part(g, rbox(0.050, 0.056, 0.28, 0.007), scarPri, 0, 0.046, -0.44);
      addRail(g, 0.34, 0.022, M, 0, 0.078, -0.14);
      addLatheBarrel(g, [[0.0125, 0.0], [0.0115, -0.26], [0.0165, -0.28], [0.0135, -0.30], [0.0165, -0.32], [0.016, -0.35]], M.rawMetal, 0, 0.048, -0.58, 16, { flutes: 6, fluteMinZ: -0.25, fluteMaxZ: -0.02 });
      addCrown(g, 0.016, 0.0078, M, 0, 0.048, -0.931);
      mountOptic(g, r, 'sniper', M, 0, 0.086, -0.11, { heavy: false, length: 0.31, axisY: 0.052 });
      part(g, rbox(0.046, 0.072, 0.26, 0.010), scarPri, 0, 0.014, 0.165);
      part(g, rbox(0.042, 0.024, 0.14, 0.008), M.poly, 0, 0.058, 0.155);
      part(g, rbox(0.050, 0.110, 0.022, 0.006), M.poly, 0, 0.002, 0.298);
      addGrip(g, 0.031, 0.096, 0.044, M.poly, 0, 0.000, -0.006, 0.026);
      part(g, rbox(0.006, 0.006, 0.068, 0.002), M.trim, 0, -0.030, -0.065);
      const mag = node(g, 0, -0.046, -0.165);
      part(mag, rbox(0.030, 0.140, 0.072, 0.004), M.mag, 0, -0.062, 0, 0.04);
      r.mag = mag;
      r.bolt = part(g, rbox(0.016, 0.012, 0.026, 0.003), M.steel, -0.030, 0.056, -0.24);
      r.muzzle.position.set(0, 0.048, -0.94); r.eject.position.set(0.032, 0.054, -0.11);
      r.grip.set(0, -0.042, 0.008); r.guard.set(0, 0.006, -0.38); r.magWell = new THREE.Vector3(0, -0.046, -0.165);
      r.charmAnchor = node(g, -0.029, 0.040, -0.36);
      r.statTrakAnchor = node(g, -0.029, 0.048, -0.13);
    } else if (id === 'barrett') {
      // M82A1 巴雷特反器材重狙：斜切倒角巨型上下机匣 + CNC 超长顶轨 + 修正后的扁平双室箭头巨型制退器 + 深黑 .50 BMG 膛口
      if (gs && gs.extrudeProfile) {
        const upPts = [[-0.33, 0.032], [0.27, 0.032], [0.27, 0.094], [0.23, 0.100], [-0.31, 0.100], [-0.33, 0.082]];
        part(g, gs.extrudeProfile(upPts, 0.064, 0.0055, { sideProfile: true }), M.gun, 0, 0, 0);
        const lowPts = [[-0.33, 0.034], [0.27, 0.034], [0.26, -0.014], [-0.08, -0.014], [-0.14, -0.030], [-0.33, -0.032]];
        part(g, gs.extrudeProfile(lowPts, 0.058, 0.005, { sideProfile: true }), M.gun2, 0, 0, 0);
      } else {
        part(g, rbox(0.066, 0.088, 0.44, 0.007), M.gun, 0, 0.036, -0.06);
        part(g, rbox(0.062, 0.030, 0.36, 0.005), M.gun2, 0, 0.086, -0.08);
      }
      addRail(g, 0.54, 0.024, M, 0, 0.100, -0.18, 22);
      // 镂空长方散热护筒 + 侧面提把
      addSlottedGuard(g, 0.36, 0.058, 0.064, 6, M, 0, 0.048, -0.45, { doubleRow: true });
      part(g, rbox(0.014, 0.034, 0.012, 0.003), M.rawMetal, -0.030, 0.086, -0.34, 0, 0, 0.42);
      part(g, cylZ(0.0085, 0.0085, 0.13, 12), M.poly, -0.044, 0.102, -0.34);
      // 独立短后坐凹槽巨管 + 精确单轴旋转的扁平双室箭头制退器（彻底修复旧版双旋转贴黑块 bug！）
      const barrelNode = node(g, 0, 0.054, -0.62);
      addLatheBarrel(barrelNode, [[0.019, 0.0], [0.0165, -0.42]], M.rawMetal, 0, 0, 0, 18, { flutes: 8, fluteMinZ: -0.40, fluteMaxZ: -0.02 });
      if (gs && gs.extrudeProfile) {
        // 顶视平面形状 (x=横向宽度, y=沿 +Z 方向)：单次 rotateX(+PI/2) 即可让 +Y 映射到 +Z、-Y 映射到 -Z(枪口方向)！
        const brakeTopPts = [
          [-0.017, 0.012], [0.017, 0.012],
          [0.040, -0.018], [0.040, -0.052], [0.024, -0.058],
          [0.038, -0.072], [0.038, -0.106], [0.022, -0.122],
          [-0.022, -0.122], [-0.038, -0.106], [-0.038, -0.072],
          [-0.024, -0.058], [-0.040, -0.052], [-0.040, -0.018],
        ];
        const bGeo = gs.extrudeProfile(brakeTopPts, 0.034, 0.0028, { sideProfile: false, rotateX: Math.PI * 0.5 });
        part(barrelNode, bGeo, M.rawMetal, 0, 0, -0.425);
        // 真实双排倾斜侧壁加强隔板与深黑 .50 BMG 膛口
        for (const bz of [-0.456, -0.508]) {
          part(barrelNode, rbox(0.068, 0.016, 0.014, 0.002), M.dark, 0, 0, bz);
        }
        addCrown(barrelNode, 0.015, 0.0095, M, 0, 0, -0.548);
      } else {
        part(barrelNode, rbox(0.074, 0.034, 0.122, 0.005), M.rawMetal, 0, 0, -0.485);
      }
      r.barrel = barrelNode;
      // 折叠重型双脚架 + 阳极氧化黑重狙镜（镜环永不染橙！）
      for (const sx of [-1, 1]) {
        part(g, cylZ(0.0072, 0.0072, 0.28, 10), M.rawMetal, sx * 0.036, 0.004, -0.48);
        part(g, rbox(0.020, 0.014, 0.024, 0.003), M.trim, sx * 0.036, 0.002, -0.34);
      }
      mountOptic(g, r, 'sniper', M, 0, 0.108, -0.10, { heavy: true, length: 0.36, axisY: 0.058 });
      if (gs && gs.addReceiverDetails) {
        gs.addReceiverDetails(g, {
          ejectionPort: { x: 0.033, y: 0.058, z: -0.09, h: 0.022, len: 0.115 },
          pins: [[0.026, -0.24, 0.066], [0.026, 0.04, 0.066], [0.026, 0.24, 0.066]],
          selector: { x: -0.031, y: 0.018, z: -0.04, rx: -0.28 },
        }, M);
      }
      part(g, rbox(0.066, 0.126, 0.028, 0.006), M.poly, 0, 0.032, 0.344);
      addGrip(g, 0.034, 0.102, 0.046, M.poly, 0, 0.000, -0.004, 0.028);
      part(g, rbox(0.007, 0.007, 0.075, 0.002), M.trim, 0, -0.032, -0.062);
      const mag = node(g, 0, -0.014, -0.20);
      part(mag, rbox(0.038, 0.145, 0.118, 0.006), M.mag, 0, -0.068, 0, 0.08);
      part(mag, rbox(0.042, 0.012, 0.124, 0.003), M.trim, 0, -0.142, -0.006, 0.08);
      r.mag = mag;
      r.bolt = part(g, rbox(0.020, 0.014, 0.034, 0.003), M.steel, 0.038, 0.058, -0.10);
      r.muzzle.position.set(0, 0.054, -1.17); r.eject.position.set(0.04, 0.060, -0.08);
      r.guard.set(0, -0.004, -0.40); r.grip.set(0, -0.044, 0.010); r.magWell = new THREE.Vector3(0, -0.014, -0.20);
      r.charmAnchor = node(g, -0.036, 0.040, -0.42);
      r.statTrakAnchor = node(g, -0.038, 0.052, -0.08);
    }

    // ==================== 手枪（Deagle / USP / P250 / Glock / Dual Elites / R8 Revolver） ====================
    else if (id === 'elite') {
      r.pistol = true;
      r.dualWield = true;
      if (isThirdPerson) {
        // 第三人称与掉落物保持单手持握紧凑居中网格，避免挂接穿模
        const single = buildBeretta(g, M, 0);
        single.gun.position.set(0, 0, 0);
        r.slide = single.slide; r.mag = single.mag;
        r.muzzle.position.copy(single.muzzle.position);
        r.eject.position.copy(single.eject.position);
        r.grip.set(0, -0.048, 0.024); r.guard.set(-0.012, -0.06, 0.024);
      } else {
        const right = buildBeretta(g, M, 1);
        const left = buildBeretta(g, M, -1);
        r.rightGun = right.gun; r.leftGun = left.gun;
        r.slideR = right.slide; r.slideL = left.slide;
        r.slide = right.slide;
        r.magR = right.mag; r.magL = left.mag; r.mag = right.mag;
        r.muzzleR = right.muzzle; r.muzzleL = left.muzzle;
        r.ejectR = right.eject; r.ejectL = left.eject;
        r.muzzle.position.set(0.145, 0.052, -0.195);
        r.eject.position.set(0.165, 0.064, -0.055);
        r.grip.copy(right.grip);
        r.guard.copy(left.grip);
        r.magWell = new THREE.Vector3(0.145, -0.098, 0.032);
        r.charmAnchor = node(right.gun, -0.018, 0.022, -0.12);
        r.statTrakAnchor = node(right.gun, -0.018, 0.046, -0.06);
      }
    } else if (id === 'revolver') {
      // R8 战术左轮：一体雕塑主框架 + 镂空弹巢窗 + 重型全包下凸耳枪管 + CNC 上下皮轨 + 嵌入式水滴击锤 + 严密融合握把（彻底零悬空！）
      r.pistol = true;
      if (gs && gs.extrudeProfile) {
        // 一体主框架 + 弹巢窗口 + 扳机护圈 + 后弧脊（+X -> 向前 -Z）
        const revPts = [
          [-0.022, 0.006], [-0.010, 0.044], [0.008, 0.068], [0.256, 0.068],
          [0.262, 0.054], [0.256, 0.024], [0.108, 0.022], [0.095, 0.008],
          [0.084, -0.026], [0.024, -0.026], [0.016, 0.004], [-0.022, 0.006],
        ];
        const revHoles = [
          // 弹巢窗口镂空
          [[0.036, 0.016], [0.100, 0.016], [0.100, 0.060], [0.036, 0.060]],
          // 扳机护圈镂空
          [[0.032, -0.018], [0.076, -0.018], [0.082, 0.008], [0.026, 0.008]],
        ];
        part(g, gs.extrudeProfile(revPts, 0.026, 0.0032, { sideProfile: true, holes: revHoles }), M.gun, 0, 0, 0);
      } else {
        part(g, rbox(0.028, 0.052, 0.12, 0.005), M.gun, 0, 0.038, -0.055);
        part(g, rbox(0.024, 0.042, 0.155, 0.005), M.gun, 0, 0.046, -0.178);
      }
      // 精密内枪管 + 深黑大口径膛口 + 顶部/底部 CNC 皮卡汀尼导轨 + 红光纤准星
      part(g, cylZ(0.0082, 0.0082, 0.160, 14), M.rawMetal, 0, 0.054, -0.184);
      addCrown(g, 0.0088, 0.0054, M, 0, 0.054, -0.265);
      addRail(g, 0.145, 0.018, M, 0, 0.068, -0.176, 12);
      part(g, rbox(0.017, 0.007, 0.115, 0.002), M.trim, 0, 0.021, -0.184);
      part(g, rbox(0.004, 0.010, 0.008, 0.001), M.trim, 0, 0.078, -0.246);
      part(g, rbox(0.0034, 0.0034, 0.004, 0.0008), M.sightRed, 0, 0.082, -0.245);
      for (const sx of [-1, 1]) part(g, rbox(0.0026, 0.0026, 0.0026, 0.0006), M.sightGreen, sx * 0.0052, 0.072, -0.018);
      // 8 发独立旋转凹槽弹巢（精准嵌合在镂空弹巢窗口内，每发旋转 45°）
      const cyl = node(g, 0, 0.038, -0.068);
      if (gs && gs.latheBarrel) {
        part(cyl, gs.latheBarrel([[0.0225, 0.027], [0.023, -0.027]], 24, { flutes: 8, fluteDepth: 0.0030 }), M.gun2, 0, 0, 0);
      } else {
        part(cyl, cylZ(0.0225, 0.0225, 0.054, 18), M.gun2, 0, 0, 0);
      }
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        part(cyl, cylZ(0.0042, 0.0042, 0.005, 8), M.brass, Math.cos(a) * 0.0135, Math.sin(a) * 0.0135, 0.027);
      }
      r.cylinder = cyl;
      // 嵌入式雕塑水滴形旋转击锤（严格嵌合于机匣后槽，彻底消除悬浮银块！）
      const hammer = node(g, 0, 0.044, -0.004);
      if (gs && gs.extrudeProfile) {
        const hPts = [[0.004, -0.004], [-0.016, 0.008], [-0.020, 0.020], [-0.008, 0.022], [0.006, 0.008]];
        part(hammer, gs.extrudeProfile(hPts, 0.008, 0.0014, { sideProfile: true }), M.rawMetal, 0, 0, 0);
      } else {
        part(hammer, rbox(0.008, 0.020, 0.014, 0.002), M.rawMetal, 0, 0.008, 0.006, -0.35);
      }
      r.hammer = hammer;
      part(g, rbox(0.0048, 0.019, 0.006, 0.0015), M.steel, 0, -0.006, -0.050, -0.22);
      // 人体工学包胶左轮握把（顶部严丝合缝融合入机匣底脊，底部自然向 +Z 后倾，严密贴合右手！）
      addGrip(g, 0.032, 0.104, 0.044, M.poly, 0, 0.014, 0.004, 0.030);
      r.muzzle.position.set(0, 0.054, -0.268); r.eject.position.set(0.024, 0.042, -0.068);
      r.grip.set(0, -0.034, 0.018); r.guard.set(-0.012, -0.050, 0.018);
      r.magWell = new THREE.Vector3(0, 0.038, -0.068);
      r.charmAnchor = node(g, -0.016, 0.022, -0.17);
      r.statTrakAnchor = node(g, -0.016, 0.046, -0.14);
    } else if (id === 'deagle' || id === 'usp' || id === 'glock' || id === 'p250') {
      r.pistol = true;
      const slide = node(g, 0, 0, 0);
      if (id === 'deagle') {
        // 沙漠之鹰：标志性三角厚重前枪管 + 倒角滑套 + 散热锯齿 + 精雕握把 + 深黑 .50 AE 膛口
        if (gs && gs.extrudeProfile) {
          const dSlidePts = [[-0.026, 0.036], [0.224, 0.036], [0.232, 0.068], [0.214, 0.076], [-0.022, 0.076], [-0.030, 0.056]];
          part(slide, gs.extrudeProfile(dSlidePts, 0.031, 0.0038, { sideProfile: true }), M.gun2, 0, 0, 0);
          const dFramePts = [[-0.032, 0.018], [-0.012, 0.036], [0.226, 0.036], [0.220, 0.014], [0.095, 0.010], [0.086, -0.026], [0.024, -0.026], [0.016, 0.006], [-0.026, 0.006]];
          const dHoles = [[[0.032, -0.018], [0.078, -0.018], [0.082, 0.008], [0.026, 0.008]]];
          part(g, gs.extrudeProfile(dFramePts, 0.028, 0.003, { sideProfile: true, holes: dHoles }), M.gun, 0, 0, 0);
        } else {
          part(slide, rbox(0.03, 0.04, 0.26, 0.004), M.gun2, 0, 0.055, -0.1);
          part(g, rbox(0.028, 0.026, 0.2, 0.004), M.gun, 0, 0.022, -0.13);
        }
        for (let i = 0; i < 7; i++) part(slide, rbox(0.0322, 0.026, 0.0026, 0.0008), M.dark, 0, 0.056, 0.018 - i * 0.0055);
        addCrown(g, 0.010, 0.0064, M, 0, 0.056, -0.233);
        addGrip(g, 0.033, 0.106, 0.050, M.poly, 0, 0.012, 0.006, 0.026);
        part(g, rbox(0.009, 0.018, 0.014, 0.002), M.rawMetal, 0, 0.068, 0.028, -0.32);
        part(slide, rbox(0.004, 0.011, 0.006, 0.001), M.trim, 0, 0.081, -0.22);
        part(slide, rbox(0.0032, 0.0032, 0.004, 0.0008), M.sightGreen, 0, 0.085, -0.219);
        for (const sx of [-1, 1]) part(slide, rbox(0.0028, 0.0028, 0.0028, 0.0006), M.sightGreen, sx * 0.0065, 0.079, 0.020);
        r.muzzle.position.set(0, 0.056, -0.236);
      } else if (id === 'usp') {
        part(slide, rbox(0.027, 0.033, 0.19, 0.004), M.gun, 0, 0.05, -0.07);
        for (let i = 0; i < 6; i++) part(slide, rbox(0.028, 0.022, 0.0022, 0.0006), M.dark, 0, 0.050, 0.014 - i * 0.005);
        part(slide, rbox(0.004, 0.01, 0.006, 0.001), M.dark, 0, 0.071, -0.156);
        part(slide, rbox(0.0032, 0.0032, 0.0036, 0.0008), M.sightGreen, 0, 0.0745, -0.155);
        part(slide, rbox(0.018, 0.008, 0.008, 0.0015), M.dark, 0, 0.070, 0.017);
        for (const sx of [-1, 1]) part(slide, rbox(0.0026, 0.0026, 0.0026, 0.0006), M.sightGreen, sx * 0.0055, 0.072, 0.021);
        part(g, rbox(0.026, 0.02, 0.16, 0.004), M.poly, 0, 0.025, -0.07);
        addLatheBarrel(g, [[0.014, 0.0], [0.016, -0.015], [0.016, -0.165], [0.0135, -0.175]], M.rawMetal, 0, 0.05, -0.165, 18, { knurl: 0.65 });
        addCrown(g, 0.0135, 0.006, M, 0, 0.05, -0.341);
        addGrip(g, 0.030, 0.100, 0.046, M.poly, 0, 0.016, 0.004, 0.024);
        part(g, rbox(0.006, 0.006, 0.055, 0.002), M.poly, 0, -0.024, -0.05);
        r.muzzle.position.set(0, 0.05, -0.345);
      } else if (id === 'p250') {
        part(slide, rbox(0.028, 0.035, 0.195, 0.005), M.gun, 0, 0.052, -0.072);
        part(slide, rbox(0.005, 0.008, 0.006, 0.001), M.trim, 0, 0.074, -0.16);
        part(slide, rbox(0.0032, 0.0032, 0.0036, 0.0008), M.sightGreen, 0, 0.0775, -0.159);
        for (const sx of [-1, 1]) part(slide, rbox(0.0026, 0.0026, 0.0026, 0.0006), M.sightGreen, sx * 0.0055, 0.072, 0.019);
        part(g, rbox(0.026, 0.022, 0.17, 0.004), M.gun2, 0, 0.024, -0.075);
        addCrown(g, 0.0075, 0.0048, M, 0, 0.052, -0.171);
        addGrip(g, 0.031, 0.102, 0.048, M.poly, 0, 0.014, 0.006, 0.024);
        part(g, rbox(0.006, 0.006, 0.055, 0.002), M.poly, 0, -0.024, -0.05);
        r.muzzle.position.set(0, 0.052, -0.19);
      } else {
        part(slide, rbox(0.026, 0.032, 0.185, 0.004), M.gun, 0, 0.05, -0.07);
        part(slide, rbox(0.004, 0.007, 0.006, 0.001), M.dark, 0, 0.0695, -0.154);
        part(slide, rbox(0.003, 0.003, 0.0034, 0.0007), M.sightGreen, 0, 0.0725, -0.153);
        for (const sx of [-1, 1]) part(slide, rbox(0.0024, 0.0024, 0.0024, 0.0005), M.sightGreen, sx * 0.0052, 0.0695, 0.017);
        part(g, rbox(0.025, 0.02, 0.16, 0.004), M.poly, 0, 0.025, -0.07);
        addCrown(g, 0.0072, 0.0046, M, 0, 0.050, -0.164);
        addGrip(g, 0.030, 0.100, 0.046, M.poly, 0, 0.015, 0.004, 0.026);
        part(g, rbox(0.006, 0.006, 0.055, 0.002), M.poly, 0, -0.024, -0.05);
        r.muzzle.position.set(0, 0.05, -0.17);
      }
      r.slide = slide;
      const mag = node(g, 0, -0.090, 0.030); part(mag, rbox(0.026, 0.018, 0.044, 0.004), M.mag, 0, 0, 0, -0.22); r.mag = mag;
      r.eject.position.set(0.02, 0.065, -0.05);
      r.grip.set(0, -0.036, 0.018); r.guard.set(-0.012, -0.052, 0.018); r.magWell = new THREE.Vector3(0, -0.090, 0.030);
      r.charmAnchor = node(g, -0.018, 0.022, -0.13);
      r.statTrakAnchor = node(g, -0.018, 0.025, -0.06);
    }

    // ==================== Zeus 电击枪 ====================
    else if (id === 'zeus') {
      r.pistol = true;
      part(g, rbox(0.040, 0.054, 0.19, 0.009), M.zeusBody, 0, 0.048, -0.065);
      part(g, rbox(0.036, 0.024, 0.165, 0.006), M.poly, 0, 0.018, -0.06);
      part(g, rbox(0.042, 0.012, 0.11, 0.003), M.dark, 0, 0.042, -0.07);
      part(g, rbox(0.034, 0.042, 0.022, 0.004), M.gun2, 0, 0.046, 0.032);
      part(g, rbox(0.032, 0.106, 0.052, 0.009), M.poly, 0, -0.045, 0.016, 0.24);
      part(g, rbox(0.006, 0.006, 0.055, 0.002), M.dark, 0, -0.028, -0.048);
      part(g, rbox(0.006, 0.02, 0.008, 0.002), M.zeusBody, 0, -0.012, -0.042);
      part(g, rbox(0.038, 0.046, 0.044, 0.005), M.dark, 0, 0.046, -0.178);
      for (const sx of [-1, 1]) {
        part(g, cylZ(0.0055, 0.0055, 0.016, 8), M.brass, sx * 0.0115, 0.048, -0.203);
        part(g, cylZ(0.0026, 0.0018, 0.030, 8), M.steel, sx * 0.0115, 0.048, -0.220);
      }
      const charge = node(g, 0, 0, 0);
      part(charge, rbox(0.014, 0.006, 0.054, 0.002), M.zeusGlow, 0, 0.076, -0.042);
      for (const sx of [-1, 1]) part(charge, rbox(0.004, 0.008, 0.036, 0.0015), M.zeusGlow, sx * 0.021, 0.056, -0.045);
      const spark = part(charge, rbox(0.022, 0.0032, 0.0032, 0.001), M.zeusGlow, 0, 0.048, -0.228);
      r.charge = charge;
      r.spark = spark;
      r.muzzle.position.set(0, 0.048, -0.235); r.eject.position.set(0, 0.048, -0.18);
      r.grip.set(0, -0.048, 0.02); r.guard.set(-0.012, -0.062, 0.02);
      r.charmAnchor = node(g, -0.023, 0.030, -0.11);
    }

    // ==================== 近战冷兵器（6 款 + 生化利爪） ====================
    else if (id === 'knife') {
      const sh = new THREE.Shape();
      sh.moveTo(0, 0); sh.lineTo(0.17, 0.004); sh.quadraticCurveTo(0.2, 0.0, 0.215, -0.012);
      sh.quadraticCurveTo(0.16, -0.03, 0.06, -0.03); sh.lineTo(0, -0.026); sh.lineTo(0, 0);
      const bg = new THREE.ExtrudeGeometry(sh, { depth: 0.003, bevelEnabled: true, bevelThickness: 0.0012, bevelSize: 0.0015, bevelSegments: 1, curveSegments: 8 });
      bg.translate(0, 0.012, -0.0015); bg.rotateY(Math.PI / 2); normUV(bg);
      part(g, bg, M.bladeMat, 0, 0, -0.06);
      part(g, rbox(0.026, 0.05, 0.01, 0.003), M.gun, 0, 0.0, -0.058);
      part(g, rbox(0.022, 0.03, 0.11, 0.008), M.poly, 0, -0.002, 0.0);
      part(g, rbox(0.024, 0.032, 0.012, 0.004), M.gun, 0, -0.002, 0.06);
      r.grip.set(0, -0.002, 0.0); r.muzzle.position.set(0, 0.0, -0.27);
      r.charmAnchor = node(g, -0.014, -0.004, 0.056);
    } else if (id === 'karambit') {
      const piv = node(g, 0, -0.002, 0.042);
      const kb = node(piv, 0, 0, 0);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.0042, 8, 20), M.gun2);
      ring.rotation.y = Math.PI / 2;
      kb.add(ring);
      part(kb, rbox(0.022, 0.028, 0.095, 0.009), M.bfHandle, 0, 0.004, -0.058, 0.14);
      part(kb, rbox(0.026, 0.034, 0.012, 0.004), M.gun, 0, 0.012, -0.105, 0.25);
      const ks = new THREE.Shape();
      ks.moveTo(0.0, 0.018);
      ks.quadraticCurveTo(0.06, 0.024, 0.105, -0.004);
      ks.quadraticCurveTo(0.132, -0.026, 0.146, -0.062);
      ks.quadraticCurveTo(0.105, -0.032, 0.065, -0.014);
      ks.quadraticCurveTo(0.03, -0.004, 0.0, -0.008);
      ks.closePath();
      const kbg = new THREE.ExtrudeGeometry(ks, { depth: 0.0024, bevelEnabled: true, bevelThickness: 0.001, bevelSize: 0.0012, bevelSegments: 2, curveSegments: 14 });
      kbg.translate(0, 0, -0.0012); kbg.rotateY(Math.PI / 2); normUV(kbg);
      part(kb, kbg, M.bladeMat, 0, 0.016, -0.105);
      r.karambit = kb;
      r.grip.set(0, -0.002, -0.005); r.muzzle.position.set(0, -0.03, -0.25);
    } else if (id === 'butterfly') {
      const PIN = 0.0025;
      const piv = node(g, 0, PIN, -0.062);
      const blade = node(piv, 0, 0, 0);
      const bite = node(blade, 0, -2 * PIN, 0);
      const yc = -PIN, bs = new THREE.Shape();
      bs.moveTo(-0.007, yc - 0.0105); bs.lineTo(-0.007, yc + 0.0105); bs.lineTo(0.014, yc + 0.0105);
      bs.lineTo(0.016, yc + 0.0092); bs.lineTo(0.082, yc + 0.0092);
      bs.quadraticCurveTo(0.1, yc + 0.0085, 0.121, yc + 0.0005);
      bs.quadraticCurveTo(0.104, yc - 0.0098, 0.07, yc - 0.0102);
      bs.lineTo(0.024, yc - 0.0102);
      bs.quadraticCurveTo(0.019, yc - 0.0102, 0.018, yc - 0.0068);
      bs.quadraticCurveTo(0.017, yc - 0.0045, 0.014, yc - 0.0045);
      bs.lineTo(0.012, yc - 0.0105); bs.lineTo(-0.007, yc - 0.0105);
      const bg = new THREE.ExtrudeGeometry(bs, { depth: 0.0016, bevelEnabled: true, bevelThickness: 0.0007, bevelSize: 0.0009, bevelSegments: 2, curveSegments: 10 });
      bg.translate(0, 0, -0.0008); bg.rotateY(Math.PI / 2); normUV(bg);
      part(blade, bg, M.bfBlade, 0, 0, 0);
      for (const sx of [-1, 1]) part(blade, rbox(0.0006, 0.0022, 0.052, 0.0003), M.bfGroove, sx * 0.0013, yc + 0.0045, -0.052);
      const hs = new THREE.Shape(), HL = 0.128, HH = 0.0118;
      hs.moveTo(-0.008, -HH); hs.lineTo(HL - 0.004, -HH); hs.quadraticCurveTo(HL + 0.003, -HH, HL + 0.003, -HH + 0.007);
      hs.lineTo(HL + 0.003, HH - 0.007); hs.quadraticCurveTo(HL + 0.003, HH, HL - 0.004, HH); hs.lineTo(-0.008, HH);
      hs.quadraticCurveTo(-0.014, HH, -0.014, HH - 0.006); hs.lineTo(-0.014, -HH + 0.006); hs.quadraticCurveTo(-0.014, -HH, -0.008, -HH);
      for (const [a0, a1] of [[0.012, 0.042], [0.05, 0.08], [0.088, 0.112]]) {
        const h = new THREE.Path(), rr = 0.0045;
        h.moveTo(a0 + rr, -rr); h.lineTo(a1 - rr, -rr); h.quadraticCurveTo(a1, -rr, a1, 0); h.quadraticCurveTo(a1, rr, a1 - rr, rr);
        h.lineTo(a0 + rr, rr); h.quadraticCurveTo(a0, rr, a0, 0); h.quadraticCurveTo(a0, -rr, a0 + rr, -rr);
        hs.holes.push(h);
      }
      const hg = new THREE.ExtrudeGeometry(hs, { depth: 0.0034, bevelEnabled: true, bevelThickness: 0.0008, bevelSize: 0.0008, bevelSegments: 2, curveSegments: 6 });
      hg.translate(0, 0, -0.0017); hg.rotateY(-Math.PI / 2);
      part(g, hg, M.bfHandle, 0.0052, 0, -0.062);
      part(bite, hg, M.bfHandle, -0.0052, PIN, 0);
      const pin = cylY(0.0028, 0.0028, 0.0165, 10);
      part(blade, pin, M.steel, 0, 0, 0, 0, 0, Math.PI / 2);
      part(blade, pin, M.steel, 0, -2 * PIN, 0, 0, 0, Math.PI / 2);
      part(g, cylY(0.0022, 0.0022, 0.011, 8), M.steel, 0.0052, 0, -0.062 + HL - 0.004, 0, 0, Math.PI / 2);
      part(bite, cylY(0.0022, 0.0022, 0.011, 8), M.steel, -0.0052, PIN, HL - 0.004, 0, 0, Math.PI / 2);
      part(bite, rbox(0.0045, 0.004, 0.03, 0.0012), M.steel, -0.0052, PIN + HH - 0.002, HL - 0.012, 0.12);
      r.bfly = { piv, blade, bite };
      r.grip.set(0, -0.002, 0.012); r.muzzle.position.set(0, 0, -0.19);
    } else if (id === 'm9') {
      // M9 战术刺刀：厚重锯齿刀背 + 血槽 + 护手刺刀环 + 军绿棱纹防滑柄 + 钢尾槌
      const pts = [
        [0, -0.016], [0, 0.016], [0.025, 0.016],
        // 刀背 6 组标志性锯齿
        [0.034, 0.020], [0.044, 0.015], [0.054, 0.020], [0.064, 0.015], [0.074, 0.020],
        [0.084, 0.015], [0.094, 0.020], [0.104, 0.015], [0.114, 0.020], [0.124, 0.015],
        // 削尖博伊刀尖（Clip Point）
        [0.165, 0.014], [0.228, -0.001], [0.190, -0.018], [0.095, -0.019], [0, -0.016],
      ];
      const bg = gs
        ? gs.extrudeProfile(pts, 0.0042, 0.0013, { sideProfile: true, uvScale: 4.5 })
        : rbox(0.004, 0.034, 0.225, 0.001);
      part(g, bg, M.bladeMat, 0, 0.002, -0.065);
      // 双侧长血槽
      for (const sx of [-1, 1]) part(g, rbox(0.0012, 0.005, 0.105, 0.0005), M.bfGroove, sx * 0.0024, 0.006, -0.135);
      // 护手横挡 + 顶部刺刀卡枪环
      part(g, rbox(0.022, 0.064, 0.010, 0.003), M.rawMetal, 0, 0.004, -0.064);
      const lugRing = new THREE.Mesh(new THREE.TorusGeometry(0.012, 0.0032, 8, 16), M.rawMetal);
      lugRing.position.set(0, 0.042, -0.064);
      g.add(lugRing);
      // 圆柱棱纹军绿战术柄 + 钢制配重尾槌
      part(g, cylZ(0.0155, 0.015, 0.118, 14), M.green, 0, -0.002, 0.0);
      for (let i = 0; i < 6; i++) part(g, cylZ(0.0168, 0.0168, 0.005, 14), M.dark, 0, -0.002, -0.042 + i * 0.017);
      part(g, cylZ(0.0165, 0.015, 0.016, 14), M.rawMetal, 0, -0.002, 0.065);
      r.grip.set(0, -0.002, 0.0); r.muzzle.position.set(0, 0, -0.295);
      r.charmAnchor = node(g, -0.014, -0.004, 0.064);
    } else if (id === 'katana') {
      // 赤霄战术唐横刀：修长弧刃 + 炽红刀锋高光 + 战术六角护手 + 菱格长柄 + 可动碳纤刀鞘
      const bladePts = [
        [0.0, -0.011], [0.0, 0.012],
        [0.16, 0.014], [0.34, 0.019], [0.48, 0.025], [0.56, 0.026],
        [0.62, 0.012], [0.54, 0.002], [0.36, -0.003], [0.18, -0.008], [0.0, -0.011],
      ];
      const kGeo = gs
        ? gs.extrudeProfile(bladePts, 0.0036, 0.0012, { sideProfile: true, uvScale: 2.2 })
        : rbox(0.004, 0.024, 0.60, 0.001);
      part(g, kGeo, M.bladeMat, 0, 0.002, -0.10);
      // 刀刃炽红高光锋线（默认涂装呈现“赤霄”赤红火纹刃线）
      const edgePts = [
        [0.02, -0.0115], [0.18, -0.0085], [0.36, -0.0035], [0.54, 0.0015], [0.618, 0.012],
        [0.54, 0.005], [0.36, 0.0005], [0.18, -0.005], [0.02, -0.008],
      ];
      if (gs) {
        part(g, gs.extrudeProfile(edgePts, 0.0040, 0.0006, { sideProfile: true, uvScale: 2.4 }), sm ? M.trim : M.katanaEdge, 0, 0.002, -0.10);
      }
      // 铜金刀镞(Habaki) + 战术六角护手(Tsuba)
      part(g, rbox(0.012, 0.028, 0.026, 0.003), M.brass, 0, 0.002, -0.112);
      part(g, cylZ(0.032, 0.032, 0.008, 6), M.trim, 0, 0.002, -0.095);
      part(g, cylZ(0.026, 0.026, 0.010, 6), M.brass, 0, 0.002, -0.095);
      // 长柄双手柄卷(Tsuka) + 菱形防滑缠带 + 尾帽(Kashira)
      part(g, rbox(0.019, 0.030, 0.22, 0.007), M.katanaWrap, 0, -0.002, 0.018);
      for (let i = 0; i < 8; i++) {
        part(g, rbox(0.021, 0.014, 0.010, 0.002), sm ? M.trim : M.red, 0, -0.002, -0.070 + i * 0.024, 0, 0, Math.PI * 0.25);
      }
      part(g, rbox(0.021, 0.032, 0.018, 0.004), M.brass, 0, -0.002, 0.132);
      // 独立碳纤战术刀鞘（仅 1P 检视/拔刀演出可见，默认隐藏防阻挡视野）
      if (!isThirdPerson) {
        const sheath = node(g, -0.08, -0.09, -0.24);
        part(sheath, rbox(0.016, 0.032, 0.56, 0.005), M.carbon, 0, 0, 0);
        part(sheath, rbox(0.019, 0.036, 0.024, 0.004), M.brass, 0, 0, 0.275);
        part(sheath, rbox(0.019, 0.036, 0.024, 0.004), M.brass, 0, 0, -0.275);
        sheath.visible = false;
        r.sheath = sheath;
      }
      r.grip.set(0, -0.002, -0.015);
      r.guard.set(0, -0.002, 0.075);
      r.muzzle.position.set(0, 0.014, -0.72);
      r.charmAnchor = node(g, -0.014, -0.004, 0.130);
    } else if (id === 'tomahawk') {
      // 战术双刃战斧：碳纤镂空长柄 + 钨钢前弧破甲斧刃 + 后破甲锥刺
      if (gs && gs.extrudeProfile) {
        const haftPts = [[-0.08, -0.015], [0.28, -0.016], [0.28, 0.016], [-0.08, 0.015]];
        const holes = [
          [[0.08, -0.006], [0.13, -0.006], [0.13, 0.006], [0.08, 0.006]],
          [[0.15, -0.006], [0.20, -0.006], [0.20, 0.006], [0.15, 0.006]],
        ];
        part(g, gs.extrudeProfile(haftPts, 0.018, 0.003, { sideProfile: true, holes, uvScale: 3.5 }), M.carbon, 0, 0, 0);
      } else {
        part(g, rbox(0.018, 0.032, 0.36, 0.005), M.carbon, 0, 0, -0.10);
      }
      // 伞绳防滑握柄
      for (let i = 0; i < 6; i++) part(g, rbox(0.022, 0.035, 0.014, 0.004), M.poly, 0, 0, 0.055 - i * 0.019);
      // 钨钢双刃破甲斧头（前方下垂弧形主斧刃 + 后方三角破甲尖刺）
      const headPts = [
        [-0.012, -0.018], [0.024, -0.018],
        // 下方主战斧刃（指向 -Y / 挥砍面）
        [0.055, -0.048], [0.058, -0.108], [0.022, -0.118], [-0.018, -0.095], [-0.012, -0.042],
        // 向上延伸后破甲尖锥
        [-0.018, 0.018], [0.018, 0.082], [0.032, 0.022],
      ];
      // 注意：战斧持握时斧柄沿 -Z，主斧刃朝下/前 (-Y/-Z)，直接侧向拉伸
      const axeGeo = gs
        ? gs.extrudeProfile([
            [-0.018, -0.024], [0.028, -0.024], [0.044, -0.098], [0.002, -0.116], [-0.034, -0.086], [-0.018, -0.032],
            [-0.020, 0.022], [0.004, 0.088], [0.026, 0.024],
          ], 0.010, 0.0025, { sideProfile: true, uvScale: 4.0 })
        : rbox(0.012, 0.16, 0.075, 0.003);
      part(g, axeGeo, M.bladeMat, 0, 0.0, -0.255);
      // 锁紧战术铆钉座
      part(g, rbox(0.024, 0.038, 0.052, 0.004), M.trim, 0, 0, -0.255);
      r.grip.set(0, 0, 0.01); r.muzzle.position.set(0, -0.06, -0.31);
      r.charmAnchor = node(g, -0.012, 0.0, 0.072);
    } else if (id === 'zombie_claws') {
      // 第一人称异变母体猩红发光利爪（左右双手同步渲染，充满压迫感）
      r.isClaws = true;
      const buildClawHand = (side) => {
        const hand = node(g, side * 0.155, -0.02, -0.05);
        // 畸变暗红手掌 + 发光熔岩血管筋腱
        part(hand, rbox(0.062, 0.036, 0.095, 0.012), M.zombieFlesh, 0, 0, 0);
        part(hand, rbox(0.014, 0.040, 0.075, 0.005), M.zombieVein, side * 0.012, 0.004, -0.008, 0, side * 0.12);
        part(hand, rbox(0.010, 0.038, 0.068, 0.004), M.zombieVein, -side * 0.014, 0.004, -0.014, 0, -side * 0.14);
        // 4 根修长弯曲黑曜猩红骨爪 + 侧拇指利爪
        const fingerX = [-0.024, -0.008, 0.009, 0.025];
        const fingerLen = [0.115, 0.138, 0.130, 0.105];
        for (let i = 0; i < 4; i++) {
          const fx = fingerX[i] * side;
          const fl = fingerLen[i];
          part(hand, rbox(0.011, 0.014, 0.048, 0.004), M.zombieFlesh, fx, 0.002, -0.062, -0.12);
          // 弯曲爪刃（2 段尖锥）
          const claw1 = new THREE.Mesh(new THREE.ConeGeometry(0.0072, fl * 0.65, 6), M.zombieClaw);
          claw1.rotation.x = -Math.PI * 0.5 - 0.24;
          claw1.position.set(fx, -0.004, -0.098);
          hand.add(claw1);
          const clawTip = new THREE.Mesh(new THREE.ConeGeometry(0.0048, fl * 0.52, 6), M.zombieVein);
          clawTip.rotation.x = -Math.PI * 0.5 - 0.52;
          clawTip.position.set(fx, -0.020, -0.132 - i * 0.004);
          hand.add(clawTip);
        }
        // 侧拇指毒爪
        const thumb = new THREE.Mesh(new THREE.ConeGeometry(0.0068, 0.078, 6), M.zombieClaw);
        thumb.rotation.set(-Math.PI * 0.5 - 0.25, side * 0.55, 0);
        thumb.position.set(-side * 0.044, -0.008, -0.055);
        hand.add(thumb);
        return hand;
      };
      if (isThirdPerson) {
        r.clawsR = buildClawHand(0);
        r.clawsR.position.set(0, 0, -0.04);
      } else {
        r.clawsR = buildClawHand(1);
        r.clawsL = buildClawHand(-1);
      }
      r.grip.set(0.155, -0.02, 0.02);
      r.guard.set(-0.155, -0.02, 0.02);
      r.muzzle.position.set(0, 0, -0.26);
    }

    // ==================== 投掷物 / 燃烧弹 / C4 ====================
    else if (id === 'he' || id === 'flash' || id === 'smoke' || id === 'decoy') {
      if (id === 'he') {
        const b = part(g, new THREE.SphereGeometry(0.032, 16, 12), M.heGreen, 0, 0, 0); b.scale.set(1, 1.18, 1);
      } else if (id === 'decoy') {
        part(g, cylY(0.024, 0.024, 0.092, 16), M.dark, 0, 0, 0);
        part(g, cylY(0.0248, 0.0248, 0.016, 16), M.red, 0, 0.014, 0);
        part(g, cylY(0.0246, 0.0246, 0.007, 16), M.red, 0, -0.020, 0);
        part(g, cylY(0.021, 0.024, 0.01, 16), M.gun2, 0, 0.048, 0);
        part(g, cylY(0.024, 0.021, 0.01, 16), M.gun2, 0, -0.048, 0);
      } else {
        part(g, cylY(0.026, 0.026, 0.1, 16), id === 'flash' ? M.grey : M.smokeG, 0, 0, 0);
        part(g, cylY(0.0265, 0.0265, 0.012, 16), M.dark, 0, id === 'flash' ? 0.025 : -0.02, 0);
      }
      part(g, cylY(0.011, 0.011, 0.025, 10), M.gun2, 0, 0.05, 0);
      part(g, rbox(0.012, 0.075, 0.006, 0.002), M.gun2, 0.015, 0.02, 0, 0, 0, -0.15);
      const pin = new THREE.Mesh(new THREE.TorusGeometry(0.012, 0.0022, 6, 16), M.steel); pin.position.set(-0.018, 0.058, 0); pin.rotation.y = Math.PI / 2; g.add(pin);
      r.pin = pin; r.grip.set(0, 0, 0);
    } else if (id === 'molotov') {
      part(g, cylY(0.032, 0.032, 0.11, 14), M.molyGlass, 0, -0.005, 0);
      part(g, cylY(0.013, 0.032, 0.038, 14), M.molyGlass, 0, 0.069, 0);
      part(g, cylY(0.012, 0.013, 0.044, 12), M.molyGlass, 0, 0.108, 0);
      part(g, cylY(0.027, 0.027, 0.088, 12), M.molyLiquid, 0, -0.014, 0);
      part(g, cylY(0.0155, 0.0165, 0.032, 12), M.molyCloth, 0, 0.106, 0);
      part(g, rbox(0.012, 0.052, 0.022, 0.004), M.molyCloth, 0.008, 0.145, -0.004, 0.18, 0, -0.22);
      const flame = node(g, 0.012, 0.164, -0.007);
      part(flame, cylY(0.001, 0.016, 0.044, 8), M.molyFlame, 0, 0.021, -0.001, 0.1, 0, -0.15);
      part(flame, cylY(0.001, 0.01, 0.034, 8), M.molyFlame, 0.004, 0.028, 0.001, -0.1, 0, 0.12);
      r.flame = flame;
      r.grip.set(0, -0.01, 0); r.muzzle.position.set(0, 0.19, 0);
    } else if (id === 'c4') {
      part(g, rbox(0.18, 0.05, 0.12, 0.006), M.olive, 0, 0, 0);
      for (let i = 0; i < 3; i++) part(g, rbox(0.055, 0.035, 0.11, 0.008), M.clay, -0.06 + i * 0.06, 0.04, 0);
      part(g, rbox(0.07, 0.022, 0.075, 0.004), M.dark, 0.0, 0.07, 0.0);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) part(g, rbox(0.012, 0.006, 0.01, 0.002), M.grey, -0.02 + i * 0.02, 0.083, -0.012 + j * 0.014);
      part(g, rbox(0.04, 0.004, 0.018, 0.001), M.screen, 0, 0.083, -0.03);
      part(g, cylZ(0.003, 0.003, 0.12, 6), M.red, 0.07, 0.035, 0);
      part(g, cylZ(0.003, 0.003, 0.12, 6), M.blue, 0.075, 0.03, 0);
      r.grip.set(0, -0.03, 0.04);
    }

    // ==================== Batch 5 候选武器 1P/3P 程序化精工模型（W01–W08） ====================
    else if (id === 'mk14_dmr') {
      // W01: Mk14 EBR 可变倍率精确步枪（战术铝制底盘 + LPVO 1.6x/4.2x 变倍镜 + 凹槽重管）
      part(g, rbox(0.048, 0.064, 0.34, 0.006), M.gun, 0, 0.030, -0.13);
      part(g, rbox(0.044, 0.034, 0.24, 0.005), M.gun2, 0, 0.004, -0.12);
      addRail(g, 0.36, 0.022, M, 0, 0.064, -0.18);
      addSlottedGuard(g, 0.28, 0.048, 0.050, 5, M, 0, 0.036, -0.42, { bottomRail: true });
      addLatheBarrel(g, [[0.0115, 0.0], [0.0108, -0.26], [0.0145, -0.285], [0.0142, -0.34]], M.rawMetal, 0, 0.042, -0.54, 16, { flutes: 6, fluteMinZ: -0.24, fluteMaxZ: -0.02 });
      addCrown(g, 0.0142, 0.0068, M, 0, 0.042, -0.881);
      // 战术可调腮托枪托
      part(g, cylZ(0.014, 0.014, 0.20, 12), M.rawMetal, 0, 0.032, 0.12);
      part(g, rbox(0.042, 0.024, 0.12, 0.005), M.poly, 0, 0.052, 0.16);
      part(g, rbox(0.044, 0.098, 0.024, 0.006), M.poly, 0, 0.004, 0.26);
      addGrip(g, 0.030, 0.096, 0.042, M.poly, 0, 0.002, -0.006, 0.026);
      part(g, rbox(0.006, 0.006, 0.068, 0.002), M.trim, 0, -0.026, -0.066);
      // LPVO 变倍瞄具（保留 1P/3P 明确长筒轮廓 + 外置侧向调倍拨杆，严格保持中心通光孔 100% 净空！）
      mountOptic(g, r, 'aug', M, 0, 0.072, -0.105);
      r.opticType = 'dmr';
      // 侧向调倍拨杆置于镜筒外径 (x=0.028 > rBackOut 0.0202) 之外，绝不遮挡视轴
      part(g, rbox(0.012, 0.006, 0.008, 0.001), M.trim, 0.028, 0.134, -0.086);
      part(g, rbox(0.005, 0.012, 0.006, 0.001), M.sightGreen, 0.034, 0.139, -0.086);
      const mag = node(g, 0, -0.032, -0.175);
      part(mag, rbox(0.030, 0.138, 0.070, 0.004), M.mag, 0, -0.062, 0);
      r.mag = mag;
      r.bolt = part(g, rbox(0.018, 0.012, 0.024, 0.003), M.steel, 0.030, 0.048, -0.14);
      r.muzzle.position.set(0, 0.042, -0.89);
      r.eject.position.set(0.032, 0.054, -0.13);
      r.grip.set(0, -0.042, 0.006);
      r.guard.set(0, 0.004, -0.40);
      r.magWell = new THREE.Vector3(0, -0.032, -0.175);
      r.charmAnchor = node(g, -0.028, 0.036, -0.34);
      r.statTrakAnchor = node(g, -0.028, 0.044, -0.14);
    } else if (id === 'db_shotgun') {
      // W02: 双管霰弹枪（经典胡桃木托 + 折管式机匣 + 左右并列双管）
      part(g, rbox(0.052, 0.056, 0.16, 0.007), M.gun2, 0, 0.024, -0.10);
      part(g, rbox(0.042, 0.064, 0.28, 0.012), M.wood, 0, -0.014, 0.13, -0.12);
      part(g, rbox(0.044, 0.088, 0.018, 0.006), M.dark, 0, -0.028, 0.272, -0.10);
      part(g, rbox(0.056, 0.040, 0.22, 0.010), M.wood, 0, 0.008, -0.30);
      // 并列双枪管 + 中央肋条 + 黄铜准星珠
      for (const sx of [-1, 1]) {
        part(g, cylZ(0.0145, 0.0138, 0.56, 16), M.rawMetal, sx * 0.0155, 0.036, -0.46);
        addCrown(g, 0.0138, 0.0102, M, sx * 0.0155, 0.036, -0.741);
      }
      part(g, rbox(0.008, 0.008, 0.54, 0.002), M.trim, 0, 0.049, -0.46);
      part(g, new THREE.SphereGeometry(0.0042, 8, 6), M.brass, 0, 0.056, -0.725);
      // 折管开锁拨片 + 双扳机护圈
      r.bolt = part(g, rbox(0.010, 0.008, 0.044, 0.002), M.steel, 0, 0.056, -0.035);
      part(g, rbox(0.008, 0.006, 0.072, 0.002), M.trim, 0, -0.030, -0.072);
      addGrip(g, 0.032, 0.086, 0.042, M.wood, 0, 0.002, 0.002, 0.030);
      r.muzzle.position.set(0, 0.036, -0.75);
      r.eject.position.set(0.0, 0.055, -0.14);
      r.grip.set(0, -0.038, 0.008);
      r.guard.set(0, -0.002, -0.30);
      r.magWell = new THREE.Vector3(0, 0.024, -0.18);
      r.charmAnchor = node(g, -0.030, 0.022, -0.26);
      r.statTrakAnchor = node(g, -0.028, 0.030, -0.10);
    } else if (id === 'lever_rifle') {
      // W03: 温彻斯特杠杆步枪（精雕胡桃木托 + 管状弹仓 + 标志性大圆环杠杆）
      part(g, rbox(0.040, 0.062, 0.22, 0.006), M.gun, 0, 0.028, -0.11);
      part(g, rbox(0.038, 0.068, 0.28, 0.012), M.wood, 0, -0.012, 0.14, -0.10);
      part(g, rbox(0.040, 0.092, 0.016, 0.005), M.brass, 0, -0.026, 0.282, -0.08);
      part(g, rbox(0.044, 0.042, 0.24, 0.009), M.wood, 0, 0.016, -0.34);
      // 细长重枪管 + 下置管状弹仓 + 铜箍
      addLatheBarrel(g, [[0.0115, 0.0], [0.0102, -0.58]], M.rawMetal, 0, 0.046, -0.22, 16);
      addCrown(g, 0.0102, 0.0058, M, 0, 0.046, -0.801);
      part(g, cylZ(0.010, 0.010, 0.50, 12), M.gun2, 0, 0.020, -0.47);
      part(g, rbox(0.028, 0.044, 0.016, 0.003), M.brass, 0, 0.026, -0.46);
      part(g, rbox(0.006, 0.018, 0.010, 0.001), M.rawMetal, 0, 0.064, -0.77);
      part(g, rbox(0.0036, 0.0038, 0.0044, 0.0008), M.sightGreen, 0, 0.074, -0.77);
      // 独立活动大杠杆（随射击循环摆动）
      const lever = node(g, 0, -0.002, -0.10);
      part(lever, rbox(0.009, 0.009, 0.115, 0.003), M.steel, 0, -0.042, 0.036);
      part(lever, rbox(0.009, 0.042, 0.010, 0.003), M.steel, 0, -0.022, -0.018);
      part(lever, rbox(0.009, 0.040, 0.010, 0.003), M.steel, 0, -0.022, 0.092);
      r.lever = lever;
      r.hammer = part(g, rbox(0.008, 0.020, 0.014, 0.002), M.steel, 0, 0.056, 0.005, -0.35);
      r.bolt = part(g, rbox(0.026, 0.014, 0.068, 0.003), M.steel, 0, 0.058, -0.10);
      addGrip(g, 0.030, 0.082, 0.040, M.wood, 0, 0.000, 0.004, 0.030);
      r.muzzle.position.set(0, 0.046, -0.81);
      r.eject.position.set(0.024, 0.064, -0.10);
      r.grip.set(0, -0.038, 0.010);
      r.guard.set(0, 0.002, -0.35);
      r.magWell = new THREE.Vector3(0.024, 0.028, -0.14);
      r.charmAnchor = node(g, -0.025, 0.024, -0.28);
      r.statTrakAnchor = node(g, -0.024, 0.036, -0.12);
    } else if (id === 'mp5sd') {
      // W04: MP5-SD 消音冲锋枪（一体化滚花橡胶护木消音筒 + 弧形 30 发弹匣 + 伸缩托）
      part(g, rbox(0.042, 0.058, 0.24, 0.007), M.gun, 0, 0.032, -0.10);
      part(g, cylZ(0.013, 0.013, 0.24, 14), M.gun2, 0, 0.062, -0.15);
      // 经典 MP5-SD 一体式圆柱滚花消音前筒（核心辨识特征）
      addLatheBarrel(g, [[0.024, 0.0], [0.024, -0.20], [0.021, -0.215], [0.021, -0.40], [0.018, -0.415]], M.poly, 0, 0.040, -0.21, 20, { knurl: 0.78 });
      addCrown(g, 0.018, 0.0072, M, 0, 0.040, -0.626);
      // 环护前准星与鼓式照门
      part(g, rbox(0.016, 0.024, 0.018, 0.003), M.rawMetal, 0, 0.074, -0.44);
      part(g, rbox(0.0034, 0.0036, 0.0042, 0.0008), M.sightGreen, 0, 0.088, -0.44);
      part(g, cylY(0.010, 0.010, 0.018, 12), M.trim, 0, 0.074, -0.01);
      // A3 伸缩金属丝托
      for (const sx of [-1, 1]) part(g, cylZ(0.006, 0.006, 0.22, 8), M.rawMetal, sx * 0.022, 0.026, 0.13);
      part(g, rbox(0.046, 0.088, 0.022, 0.006), M.poly, 0, 0.012, 0.245);
      addGrip(g, 0.028, 0.092, 0.040, M.poly, 0, 0.000, -0.006, 0.024);
      part(g, rbox(0.006, 0.006, 0.062, 0.002), M.trim, 0, -0.026, -0.062);
      const mag = node(g, 0, -0.012, -0.165);
      curvedMag(mag, 5, 0.042, 0.022, 0.040, 0.11, M.mag, false);
      r.mag = mag;
      r.bolt = part(g, rbox(0.018, 0.009, 0.016, 0.002), M.steel, -0.024, 0.066, -0.25);
      r.muzzle.position.set(0, 0.040, -0.63);
      r.eject.position.set(0.026, 0.048, -0.10);
      r.grip.set(0, -0.040, 0.006);
      r.guard.set(0, 0.014, -0.32);
      r.magWell = new THREE.Vector3(0, -0.012, -0.165);
      r.charmAnchor = node(g, -0.025, 0.032, -0.26);
      r.statTrakAnchor = node(g, -0.024, 0.038, -0.11);
    } else if (id === 'riot_shield') {
      // W05: 娱乐模式战术防暴盾 + 副手战术手枪（盾体与透明防弹视窗极高辨识度，1P/3P 举盾/收盾一眼可辨）
      r.riotShield = true;
      const shieldBody = node(g, isThirdPerson ? -0.10 : -0.115, isThirdPerson ? 0.06 : 0.04, isThirdPerson ? -0.22 : -0.18);
      const sw = isThirdPerson ? 0.56 : 0.44;
      const sh = isThirdPerson ? 1.02 : 0.64;
      // 防弹盾主体上下护板（镂空保留中央观察视窗）
      part(shieldBody, rbox(sw, sh * 0.56, 0.026, 0.010), M.gun, 0, -sh * 0.22, 0);
      part(shieldBody, rbox(sw, sh * 0.20, 0.026, 0.008), M.gun, 0, sh * 0.40, 0);
      for (const sx of [-1, 1]) {
        part(shieldBody, rbox(sw * 0.16, sh * 0.24, 0.028, 0.006), M.gun2, sx * (sw * 0.42), sh * 0.18, 0);
      }
      // 中央防弹透明玻璃视窗 + 金属窗框 + 战术警示条
      part(shieldBody, rbox(sw * 0.68, sh * 0.22, 0.014, 0.003), M.reflexLens, 0, sh * 0.18, 0);
      part(shieldBody, rbox(sw * 0.88, 0.034, 0.030, 0.004), M.blue, 0, -sh * 0.02, -0.004);
      part(shieldBody, rbox(sw * 0.86, 0.024, 0.028, 0.004), M.trim, 0, -sh * 0.34, -0.004);
      // 背面握持把手
      part(shieldBody, rbox(0.028, 0.16, 0.024, 0.005), M.poly, 0.04, 0.0, 0.034);
      r.shieldBody = shieldBody;

      // 右侧配套副手战术手枪
      const pistolRoot = node(g, isThirdPerson ? 0.14 : 0.145, -0.02, -0.02);
      const slide = part(pistolRoot, rbox(0.028, 0.028, 0.18, 0.004), M.gun2, 0, 0.044, -0.068);
      part(pistolRoot, rbox(0.025, 0.020, 0.165, 0.004), M.poly, 0, 0.022, -0.064);
      part(pistolRoot, cylZ(0.007, 0.007, 0.17, 12), M.rawMetal, 0, 0.045, -0.075);
      addGrip(pistolRoot, 0.028, 0.092, 0.042, M.poly, 0, 0.012, 0.002, 0.022);
      r.slide = slide;
      r.mag = node(pistolRoot, 0, -0.082, 0.022);
      part(r.mag, rbox(0.022, 0.014, 0.036, 0.003), M.mag, 0, 0, 0);
      r.muzzle.position.set(isThirdPerson ? 0.14 : 0.145, 0.025, -0.19);
      r.eject.position.set(0.168, 0.044, -0.07);
      r.grip.set(isThirdPerson ? 0.14 : 0.145, -0.044, 0.008);
      r.guard.set(isThirdPerson ? -0.06 : -0.075, 0.02, -0.14);
      r.charmAnchor = node(g, 0.125, 0.024, -0.11);
      r.statTrakAnchor = node(g, 0.125, 0.036, -0.05);
    } else if (id === 'crossbow') {
      // W06: 战术复合弓弩（碳纤轨道枪身 + 对称复合弓片/滑轮 + 弓弦 + 待发碳纤维弩箭 + 全息瞄具）
      part(g, rbox(0.046, 0.054, 0.42, 0.007), M.carbon, 0, 0.026, -0.16);
      part(g, rbox(0.038, 0.078, 0.22, 0.010), M.poly, 0, -0.008, 0.14, -0.06);
      addRail(g, 0.34, 0.022, M, 0, 0.055, -0.19);
      mountOptic(g, r, 'holo', M, 0, 0.064, -0.09);
      // 前置弓头与左右对称弧形复合弓片 + 偏心滑轮
      part(g, rbox(0.072, 0.044, 0.046, 0.006), M.gun2, 0, 0.034, -0.40);
      for (const sx of [-1, 1]) {
        part(g, rbox(0.24, 0.018, 0.026, 0.004), M.carbon, sx * 0.14, 0.036, -0.37, 0, -sx * 0.28, 0);
        part(g, rbox(0.14, 0.014, 0.022, 0.004), M.gun2, sx * 0.28, 0.036, -0.31, 0, -sx * 0.56, 0);
        part(g, cylY(0.024, 0.024, 0.014, 14), M.brass, sx * 0.33, 0.036, -0.26);
      }
      // 弓弦（左/右两段斜拉至挂弦卡槽）
      const bowStr = node(g, 0, 0.036, -0.18);
      part(bowStr, rbox(0.35, 0.003, 0.003, 0.001), M.steel, -0.165, 0, -0.04, 0, 0.24, 0);
      part(bowStr, rbox(0.35, 0.003, 0.003, 0.001), M.steel, 0.165, 0, -0.04, 0, -0.24, 0);
      r.bowString = bowStr;
      // 碳纤维弩箭（含锐利箭头与亮色尾羽）
      const arrow = node(g, 0, 0.052, -0.34);
      part(arrow, cylZ(0.0042, 0.0042, 0.38, 8), M.rawMetal, 0, 0, 0);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.009, 0.042, 6), M.steel);
      tip.rotation.x = -Math.PI * 0.5;
      tip.position.set(0, 0, -0.205);
      arrow.add(tip);
      for (const ang of [0, 2.094, 4.188]) {
        part(arrow, rbox(0.002, 0.016, 0.044, 0.0006), M.sightRed, Math.sin(ang) * 0.008, Math.cos(ang) * 0.008, 0.145, 0, 0, -ang);
      }
      r.bolt = arrow;
      addGrip(g, 0.030, 0.094, 0.042, M.poly, 0, 0.000, -0.004, 0.024);
      part(g, rbox(0.006, 0.006, 0.068, 0.002), M.trim, 0, -0.026, -0.064);
      r.muzzle.position.set(0, 0.052, -0.56);
      r.eject.position.set(0, 0.062, -0.16);
      r.grip.set(0, -0.042, 0.008);
      r.guard.set(0, 0.000, -0.28);
      r.charmAnchor = node(g, -0.026, 0.028, -0.26);
      r.statTrakAnchor = node(g, -0.026, 0.036, -0.12);
    } else if (id === 'flare_gun') {
      // W07: 战术信号枪（高辨识度安全橙红折管大口径信号手枪 + 发光弹膛指示灯）
      r.pistol = true;
      part(g, rbox(0.034, 0.042, 0.11, 0.006), M.red, 0, 0.032, -0.042);
      part(g, cylZ(0.018, 0.019, 0.175, 16), M.red, 0, 0.046, -0.148);
      addCrown(g, 0.018, 0.0135, M, 0, 0.046, -0.236);
      // 顶部照门 + 弹膛发光信号指示条
      part(g, rbox(0.010, 0.010, 0.014, 0.002), M.gun2, 0, 0.068, -0.22);
      part(g, rbox(0.036, 0.010, 0.028, 0.002), M.molyFlame, 0, 0.048, -0.068);
      r.hammer = part(g, rbox(0.009, 0.018, 0.014, 0.002), M.steel, 0, 0.052, 0.018, -0.4);
      part(g, rbox(0.008, 0.008, 0.056, 0.002), M.dark, 0, -0.018, -0.046);
      addGrip(g, 0.032, 0.096, 0.044, M.dark, 0, 0.008, 0.004, 0.024);
      r.muzzle.position.set(0, 0.046, -0.245);
      r.eject.position.set(0, 0.062, -0.07);
      r.grip.set(0, -0.038, 0.010);
      r.guard.set(0, -0.038, 0.010);
      r.charmAnchor = node(g, -0.020, 0.030, -0.09);
      r.statTrakAnchor = node(g, -0.020, 0.038, -0.04);
    } else if (id === 'throwing_knife') {
      // W08: 可回收战术飞刀（双刃配重飞镖匕首 + 伞绳镂空柄 + 尾环，与近战刀/地刺完全区分）
      part(g, rbox(0.0045, 0.024, 0.145, 0.0012), M.bladeMat, 0, 0.0, -0.105);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.064, 4), M.bladeMat);
      tip.rotation.x = -Math.PI * 0.5;
      tip.rotation.z = Math.PI * 0.25;
      tip.scale.set(0.32, 1.0, 1.0);
      tip.position.set(0, 0.0, -0.205);
      g.add(tip);
      // 血槽与赤红战术配重护手
      part(g, rbox(0.006, 0.007, 0.085, 0.001), M.dark, 0, 0.0, -0.10);
      part(g, rbox(0.012, 0.032, 0.012, 0.002), M.red, 0, 0.0, -0.028);
      part(g, rbox(0.009, 0.018, 0.088, 0.003), M.katanaWrap, 0, 0.0, 0.022);
      const ringM = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.0032, 8, 16), M.steel);
      ringM.rotation.y = Math.PI * 0.5;
      ringM.position.set(0, 0.0, 0.080);
      g.add(ringM);
      r.muzzle.position.set(0, 0, -0.24);
      r.grip.set(0, 0, 0.018);
      r.guard.set(0, 0, 0.018);
    }

    // 挂载 3D OLED StatTrak 与 3D 战术挂件（仅 1P ViewModel / 军械库展示，跳过第三人称低模）
    if (!isThirdPerson && gs) {
      r.attachCharm = (charmId) => {
        if (!r.charmAnchor) return null;
        if (r.charmPivot && r.charmPivot.parent) {
          r.charmPivot.parent.remove(r.charmPivot);
          disposeObject(r.charmPivot);
        }
        r.charmPivot = null;
        r.charmId = charmId || 'none';
        if (charmId && charmId !== 'none') {
          const pv = gs.buildCharm(charmId);
          if (pv) {
            r.charmAnchor.add(pv);
            r.charmPivot = pv;
          }
        }
        return r.charmPivot;
      };
      const initCharm = opts && opts.charm !== undefined
        ? opts.charm
        : (opts && opts.viewmodel && typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(id) : 'none');
      if (initCharm && initCharm !== 'none') r.attachCharm(initCharm);

      if (r.statTrakAnchor) {
        const initKills = opts.kills != null
          ? opts.kills
          : (typeof StatTrak !== 'undefined' && StatTrak.get ? StatTrak.get(id) : 0);
        const st = gs.buildStatTrak(initKills, { forceShow: !!opts.forceStatTrak });
        r.statTrakAnchor.add(st);
        r.statTrak = st;
      }
    }
    r.wearApplied = true;

    // 统一整枪武器坐标系平面 UV 投影（彻底消除逐方块切割、拉伸与接缝错位，让 1024px 皮肤与动态流光一气呵成！）
    if (gs && gs.projectWeaponUVs) {
      const paintedMats = new Set([M.gun, M.gun2, M.wood, M.green, M.fde, M.fde2, M.bladeMat, M.bfBlade, M.zeusBody]);
      if (sm) {
        if (sm.primary) paintedMats.add(sm.primary);
        if (sm.accent) paintedMats.add(sm.accent);
        if (sm.blade) paintedMats.add(sm.blade);
      }
      const uvExcl = new Set();
      for (const ex of [r.opticRoot, r.charmAnchor, r.statTrakAnchor, r.sheath, r.flame, r.spark]) {
        if (ex) uvExcl.add(ex);
      }
      gs.projectWeaponUVs(g, paintedMats, uvExcl);
    }

    // 按材质合并静态非动画子网格（完整保留动态部件、真 3D 光学瞄具、挂件锚点与 StatTrak 模块）
    const dynRoots = new Set();
    for (const d of [
      r.mag, r.magL, r.magR, r.slide, r.slideL, r.slideR, r.bolt, r.pump, r.pin, r.flame,
      r.charge, r.spark, r.karambit, r.opticRoot, r.adsAnchor, r.charmAnchor, r.statTrakAnchor,
      r.leftGun, r.rightGun, r.cylinder, r.hammer, r.belt, r.barrel, r.sheath, r.clawsL, r.clawsR,
      r.lever, r.shieldBody, r.bowString,
    ]) {
      if (d) dynRoots.add(d);
    }
    if (r.bfly) { dynRoots.add(r.bfly.piv); dynRoots.add(r.bfly.blade); dynRoots.add(r.bfly.bite); }
    mergeStaticSubmeshes(g, dynRoots);
    for (const sub of [r.mag, r.slide, r.pump, r.karambit]) {
      if (sub && !sub.isMesh && !r.belt) mergeStaticSubmeshes(sub, null);
    }
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    return r;
  }

  function mergeStaticSubmeshes(root, excludeSet) {
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const isExcluded = (o) => {
      if (!excludeSet || !excludeSet.size) return false;
      for (let cur = o; cur && cur !== root; cur = cur.parent) {
        if (excludeSet.has(cur)) return true;
      }
      return false;
    };
    const byMat = new Map();
    const collect = (nodeObj) => {
      for (let i = 0; i < nodeObj.children.length; i++) {
        const ch = nodeObj.children[i];
        if (excludeSet && excludeSet.has(ch)) continue;
        if (ch.isMesh) {
          if (!isExcluded(ch)) {
            let arr = byMat.get(ch.material);
            if (!arr) { arr = []; byMat.set(ch.material, arr); }
            arr.push(ch);
          }
        } else if (ch.children && ch.children.length) {
          collect(ch);
        }
      }
    };
    collect(root);
    const disposed = new Set();
    for (const [mat, list] of byMat) {
      if (list.length < 2) continue;
      const items = [];
      for (const m of list) {
        items.push({ geo: m.geometry, matrix: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld) });
      }
      const merged = new THREE.Mesh(mergeGeos(items), mat);
      merged.castShadow = true;
      root.add(merged);
      for (const m of list) {
        if (m.parent) m.parent.remove(m);
        const geo = m.geometry;
        if (geo && typeof geo.dispose === 'function' && !(geo.userData && geo.userData.shared) && !disposed.has(geo)) {
          disposed.add(geo);
          geo.dispose();
        }
      }
    }
  }

  function mergeGeos(items) {
    let vc = 0, ic = 0;
    for (const it of items) { vc += it.geo.attributes.position.count; ic += it.geo.index ? it.geo.index.count : it.geo.attributes.position.count; }
    const pos = new Float32Array(vc * 3), nrm = new Float32Array(vc * 3), uv = new Float32Array(vc * 2);
    const idx = vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);
    let vo = 0, io = 0; const v = new THREE.Vector3(), nm = new THREE.Matrix3();
    for (const it of items) {
      const g = it.geo, p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
      nm.getNormalMatrix(it.matrix);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(it.matrix); pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z;
        if (n) { v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); nrm[(vo + i) * 3] = v.x; nrm[(vo + i) * 3 + 1] = v.y; nrm[(vo + i) * 3 + 2] = v.z; }
        else { nrm[(vo + i) * 3 + 1] = 1; }
        if (u) { uv[(vo + i) * 2] = u.getX(i); uv[(vo + i) * 2 + 1] = u.getY(i); }
      }
      if (g.index) for (let k = 0; k < g.index.count; k++) idx[io++] = g.index.getX(k) + vo;
      else for (let k = 0; k < p.count; k++) idx[io++] = k + vo;
      vo += p.count;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    out.computeBoundingSphere();
    return out;
  }

  function mergeChildren(root, relativeTo) {
    relativeTo.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(relativeTo.matrixWorld).invert();
    const byMat = new Map();
    const meshes = [];
    root.traverse((o) => {
      if (o.isMesh && o.visible) {
        // 第三人称合并跳过透明分划平面（节省远端 Draw Call）
        if (o.material && o.material.userData && o.material.userData.isOpticReticle) return;
        meshes.push(o);
      }
    });
    for (const m of meshes) {
      if (!m.geometry || !m.geometry.attributes || !m.geometry.attributes.position) continue;
      const matObj = Array.isArray(m.material) ? m.material[0] : m.material;
      if (!matObj) continue;
      const mat = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
      if (!byMat.has(matObj)) byMat.set(matObj, []);
      byMat.get(matObj).push({ geo: m.geometry, matrix: mat });
    }
    const out = [];
    for (const [mat, items] of byMat) { const mesh = new THREE.Mesh(mergeGeos(items), mat); mesh.castShadow = true; out.push(mesh); }
    return out;
  }

  function disposeObject(obj) {
    if (!obj || typeof obj.traverse !== 'function') return;
    const seenGeo = new Set();
    const seenSkel = new Set();
    const seenMat = new Set();
    const seenTex = new Set();
    const disposeTex = (t) => {
      if (t && typeof t.dispose === 'function' && t.userData && t.userData.owned && !seenTex.has(t)) {
        seenTex.add(t);
        t.dispose();
      }
    };
    const disposeMat = (m) => {
      if (!m || seenMat.has(m)) return;
      if (m.userData && m.userData.owned) {
        seenMat.add(m);
        for (const tk of ['map', 'emissiveMap', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap']) {
          disposeTex(m[tk]);
        }
        if (typeof m.dispose === 'function') m.dispose();
      }
    };
    obj.traverse((o) => {
      const g = o.geometry;
      if (g && typeof g.dispose === 'function' && !(g.userData && g.userData.shared) && !seenGeo.has(g)) {
        seenGeo.add(g);
        g.dispose();
      }
      if (o.material) {
        if (Array.isArray(o.material)) o.material.forEach(disposeMat);
        else disposeMat(o.material);
      }
      if (o.userData && o.userData.statTrak) {
        disposeTex(o.userData.statTrak.tex);
        disposeMat(o.userData.statTrak.scrMat);
      }
      if (o.isSkinnedMesh && o.skeleton && typeof o.skeleton.dispose === 'function' && !seenSkel.has(o.skeleton)) {
        seenSkel.add(o.skeleton);
        o.skeleton.dispose();
      }
    });
  }

  const tpCache = {};
  function clearThirdPersonCache(id) {
    for (const k of Object.keys(tpCache)) {
      if (!id || k.startsWith(id + ':')) {
        const entry = tpCache[k];
        if (entry && Array.isArray(entry.meshes)) {
          for (const m of entry.meshes) {
            if (m && m.geometry && typeof m.geometry.dispose === 'function') {
              m.geometry.dispose();
            }
          }
        }
        delete tpCache[k];
      }
    }
  }
  function thirdPerson(id, skinId = 'default', wear = 0) {
    // 远景 3P 机器人与地面武器使用合批轻量程序化几何（~450 tris / 2-3 DC，关闭远景枪械阴影），
    // 将 5k+ 面高精度 GLB 专供 1P ViewModel / 3D 军械工坊 / 检视台，彻底消除多人同屏高模掉帧
    const wq = Math.round(clamp(Number(wear) || 0, 0, 0.75) * 10) / 10;
    const key = id + ':' + (skinId || 'default') + ':' + wq.toFixed(1);
    if (!tpCache[key]) {
      const w = weapon(id, skinId, { thirdPerson: true, procedural: true, wear: wq });
      const holder = new THREE.Group(); holder.add(w.group);
      const merged = mergeChildren(w.group, holder);
      for (const m of merged) if (m.geometry) m.geometry.userData.shared = true;
      disposeObject(w.group);
      tpCache[key] = { meshes: merged, muzzle: w.muzzle.position.clone(), grip: w.grip.clone(), guard: w.guard.clone(), pistol: w.pistol, riotShield: !!w.riotShield, isGLB: false };
    }
    const c = tpCache[key];
    const g = new THREE.Group();
    for (const m of c.meshes) { const mm = new THREE.Mesh(m.geometry, m.material); mm.castShadow = false; g.add(mm); }
    const muzzle = node(g, c.muzzle.x, c.muzzle.y, c.muzzle.z);
    return { group: g, muzzle, grip: c.grip, guard: c.guard, pistol: c.pistol, riotShield: !!c.riotShield, id, skinId: skinId || 'default', isGLB: false };
  }

  // ---------------- 角色材质（含 CT / T / 赤岩异变母体 / 终极特勤剑圣） ----------------
  const charMatCache = {};
  let _zombieCharMats = null;
  let _motherZombieCharMats = null;
  let _zombieVeinTex = null;
  let _heroCharMats = null;

  // 程序化 512px 暗黑坏死碳甲 + 猩红脉动动脉血管贴图（告别旧版整身平涂荧光红剪影）
  function getZombieVeinMaps() {
    if (_zombieVeinTex) return _zombieVeinTex;
    const S = 512;
    const cAlb = document.createElement('canvas'); cAlb.width = cAlb.height = S;
    const gA = cAlb.getContext('2d');
    const cEmi = document.createElement('canvas'); cEmi.width = cEmi.height = S;
    const gE = cEmi.getContext('2d');
    // 深暗腐化黑曜组织底色
    gA.fillStyle = '#1b090c';
    gA.fillRect(0, 0, S, S);
    gE.fillStyle = '#000000';
    gE.fillRect(0, 0, S, S);
    // 暗沉血斑与肌理起伏
    for (let i = 0; i < 65; i++) {
      const x = ((i * 97) % S), y = ((i * 151) % S);
      const rad = 18 + (i % 7) * 9;
      gA.fillStyle = i % 2 ? 'rgba(54, 12, 16, 0.45)' : 'rgba(12, 5, 7, 0.55)';
      gA.beginPath(); gA.arc(x, y, rad, 0, Math.PI * 2); gA.fill();
    }
    // 分叉发光猩红动脉裂脉（仅脉络自发光，周围皮肤保持阴郁暗红恐怖质感）
    for (let v = 0; v < 26; v++) {
      let vx = ((v * 83 + 19) % S);
      let vy = ((v * 137 + 41) % S);
      const isMain = v % 3 === 0;
      gA.strokeStyle = isMain ? '#a8141c' : '#6e0d12';
      gA.lineWidth = isMain ? 3.2 : 1.8;
      gE.strokeStyle = isMain ? '#ff2a1c' : '#a81210';
      gE.lineWidth = isMain ? 2.6 : 1.3;
      gA.beginPath(); gE.beginPath();
      gA.moveTo(vx, vy); gE.moveTo(vx, vy);
      for (let s = 0; s < 8; s++) {
        vx += Math.sin(v * 2.1 + s * 1.4) * 28;
        vy += Math.cos(v * 1.7 + s * 1.9) * 28;
        gA.lineTo(vx, vy); gE.lineTo(vx, vy);
      }
      gA.stroke(); gE.stroke();
    }
    const map = new THREE.CanvasTexture(cAlb);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(2, 2);
    map.encoding = THREE.sRGBEncoding;
    const emissiveMap = new THREE.CanvasTexture(cEmi);
    emissiveMap.wrapS = emissiveMap.wrapT = THREE.RepeatWrapping;
    emissiveMap.repeat.set(2, 2);
    emissiveMap.encoding = THREE.sRGBEncoding;
    return (_zombieVeinTex = { map, emissiveMap });
  }

  function zombieMats(isMother = false) {
    const camo = (Tex.camo && Tex.camo.t) || {};
    const vt = getZombieVeinMaps();
    if (isMother) {
      if (_motherZombieCharMats) return _motherZombieCharMats;
      // 赤岩异变母体：深黑碳化生物甲 + 炽烈猩红血管脉络（克制且极具恐怖质感）
      _motherZombieCharMats = {
        cloth: new THREE.MeshStandardMaterial({
          map: vt.map,
          emissiveMap: vt.emissiveMap,
          normalMap: camo.normalMap || null,
          normalScale: new THREE.Vector2(0.95, 0.95),
          color: 0xb88084,
          emissive: 0xff281c,
          emissiveIntensity: 1.55,
          roughness: 0.54,
          metalness: 0.16,
          envMapIntensity: 1.05,
        }),
        plain: new THREE.MeshStandardMaterial({
          map: vt.map,
          emissiveMap: vt.emissiveMap,
          color: 0x8e565c,
          emissive: 0xff2218,
          emissiveIntensity: 1.35,
          roughness: 0.44,
          metalness: 0.22,
          envMapIntensity: 1.10,
        }),
        gear: new THREE.MeshStandardMaterial({
          color: 0x18070a,
          emissive: 0xff3a1e,
          emissiveIntensity: 1.65,
          roughness: 0.22,
          metalness: 0.64,
          envMapIntensity: 1.55,
        }),
      };
      return _motherZombieCharMats;
    }
    if (_zombieCharMats) return _zombieCharMats;
    // 普通感染体：暗沉坏死褐红腐甲 + 微弱猩红血脉
    _zombieCharMats = {
      cloth: new THREE.MeshStandardMaterial({
        map: vt.map,
        emissiveMap: vt.emissiveMap,
        normalMap: camo.normalMap || null,
        normalScale: new THREE.Vector2(0.85, 0.85),
        color: 0x947074,
        emissive: 0xd01818,
        emissiveIntensity: 0.85,
        roughness: 0.64,
        metalness: 0.10,
        envMapIntensity: 0.85,
      }),
      plain: new THREE.MeshStandardMaterial({
        map: vt.map,
        emissiveMap: vt.emissiveMap,
        color: 0x765054,
        emissive: 0xb81614,
        emissiveIntensity: 0.72,
        roughness: 0.52,
        metalness: 0.14,
        envMapIntensity: 0.90,
      }),
      gear: new THREE.MeshStandardMaterial({
        color: 0x160709,
        emissive: 0xd8281c,
        emissiveIntensity: 1.05,
        roughness: 0.30,
        metalness: 0.50,
        envMapIntensity: 1.25,
      }),
    };
    return _zombieCharMats;
  }

  function heroMats() {
    if (_heroCharMats) return _heroCharMats;
    const camo = (Tex.camo && Tex.camo.ct) || {};
    _heroCharMats = {
      cloth: new THREE.MeshStandardMaterial({
        map: camo.map || null,
        normalMap: camo.normalMap || null,
        normalScale: new THREE.Vector2(0.75, 0.75),
        color: 0x263248,
        emissive: 0x1a3870,
        emissiveIntensity: 0.38,
        roughness: 0.72,
        metalness: 0.22,
        envMapIntensity: 1.15,
      }),
      plain: new THREE.MeshStandardMaterial({
        color: 0x222a38,
        emissive: 0x305898,
        emissiveIntensity: 0.28,
        roughness: 0.54,
        metalness: 0.35,
      }),
      gear: new THREE.MeshStandardMaterial({
        color: 0xf4c44e,
        emissive: 0xff8c20,
        emissiveIntensity: 0.85,
        roughness: 0.22,
        metalness: 0.88,
        envMapIntensity: 1.65,
      }),
    };
    return _heroCharMats;
  }

  function charMats(team) {
    if (team === 'ZOMBIE') return zombieMats();
    if (team === 'HERO') return heroMats();
    if (charMatCache[team]) return charMatCache[team];
    const camo = (team === 'CT' ? Tex.camo.ct : Tex.camo.t) || {};
    const r = {
      cloth: new THREE.MeshStandardMaterial({ map: camo.map || null, normalMap: camo.normalMap || null, normalScale: new THREE.Vector2(0.74, 0.74), vertexColors: true, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.62 }),
      plain: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.03, envMapIntensity: 0.68 }),
      gear:  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.24, envMapIntensity: 1.32 }),
      col: team === 'CT'
        ? { shirt: [0.84, 0.94, 1.12], pants: [0.72, 0.80, 0.96], vest: [0.11, 0.135, 0.17], pouch: [0.14, 0.16, 0.19], strap: [0.085, 0.095, 0.11],
            skin: [0.54, 0.39, 0.30], helmet: [0.18, 0.22, 0.27], lens: [0.06, 0.15, 0.24], headset: [0.16, 0.18, 0.20], boots: [0.09, 0.095, 0.105],
            sole: [0.04, 0.042, 0.045], glove: [0.095, 0.105, 0.12], knee: [0.115, 0.13, 0.15], band: [0.12, 0.44, 1.0], belt: [0.07, 0.075, 0.085], hair: [0.12, 0.09, 0.07] }
        : { shirt: [1.02, 0.92, 0.78], pants: [0.76, 0.68, 0.54], vest: [0.28, 0.21, 0.13], pouch: [0.34, 0.27, 0.17], strap: [0.22, 0.17, 0.11],
            skin: [0.46, 0.32, 0.22], wrap: [0.46, 0.10, 0.07], wrap2: [0.34, 0.075, 0.055], lens: [0.18, 0.11, 0.04], goggle: [0.36, 0.30, 0.20], boots: [0.26, 0.19, 0.12],
            sole: [0.08, 0.06, 0.05], glove: [0.28, 0.20, 0.13], band: [0.98, 0.44, 0.06], belt: [0.20, 0.15, 0.10], pack: [0.34, 0.29, 0.20] },
    };
    return (charMatCache[team] = r);
  }

  function loft(rings, seg = 14) {
    if (rings.length >= 2 && rings[rings.length - 1][0] < rings[0][0]) {
      rings = rings.slice().reverse();
    }
    if (rings.length >= 3) {
      const r0 = rings[0], r1 = rings[rings.length - 1];
      const d0 = Math.sign(r0[0] - rings[1][0]) || -1, d1 = Math.sign(r1[0] - rings[rings.length - 2][0]) || 1;
      const m0 = Math.min(r0[1], r0[2]), m1 = Math.min(r1[1], r1[2]);
      rings = [[r0[0] + d0 * m0 * 0.55, r0[1] * 0.55, r0[2] * 0.55, r0[3], r0[4], r0[5]], [r0[0] + d0 * m0 * 0.3, r0[1] * 0.88, r0[2] * 0.88, r0[3], r0[4], r0[5]], ...rings,
        [r1[0] + d1 * m1 * 0.3, r1[1] * 0.88, r1[2] * 0.88, r1[3], r1[4], r1[5]], [r1[0] + d1 * m1 * 0.55, r1[1] * 0.55, r1[2] * 0.55, r1[3], r1[4], r1[5]]];
    }
    const nR = rings.length, pos = [], uv = [], idx = [];
    let circ = 0; for (const r of rings) circ += Math.PI * (r[1] + r[2]); circ /= nR;
    for (let i = 0; i < nR; i++) {
      const [y, rx, rz, cx = 0, cz = 0, p = 2] = rings[i];
      for (let j = 0; j <= seg; j++) {
        const a = j / seg * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        const e = 2 / p;
        pos.push(cx + rx * Math.sign(c) * Math.pow(Math.abs(c), e), y, cz + rz * Math.sign(s) * Math.pow(Math.abs(s), e));
        uv.push(j / seg * circ / 0.45, y / 0.45);
      }
    }
    for (let i = 0; i < nR - 1; i++) for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j, b = a + seg + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    for (const [ri, flip] of [[0, true], [nR - 1, false]]) {
      const [y, , , cx = 0, cz = 0] = rings[ri];
      const ci = pos.length / 3; pos.push(cx, y, cz); uv.push(cx / 0.45, cz / 0.45);
      for (let j = 0; j <= seg; j++) { const k = (ri * (seg + 1) + j) * 3; pos.push(pos[k], pos[k + 1], pos[k + 2]); uv.push(pos[k] / 0.45, pos[k + 2] / 0.45); }
      for (let j = 0; j < seg; j++) { const a = ci + 1 + j; if (flip) idx.push(ci, a, a + 1); else idx.push(ci, a + 1, a); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }
  const sphere = (r, ws = 14, hs = 10, t0 = 0, t1 = Math.PI) => new THREE.SphereGeometry(r, ws, hs, 0, Math.PI * 2, t0, t1);

  const SHADOW_ONLY = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const skinGeoCache = {};
  function buildSkinned(items) {
    let vc = 0, ic = 0;
    for (const it of items) { vc += it.geo.attributes.position.count; ic += it.geo.index ? it.geo.index.count : it.geo.attributes.position.count; }
    const pos = new Float32Array(vc * 3), nrm = new Float32Array(vc * 3), uv = new Float32Array(vc * 2), col = new Float32Array(vc * 3);
    const si = new Uint16Array(vc * 4), sw = new Float32Array(vc * 4);
    const idx = vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);
    let vo = 0, io = 0; const v = new THREE.Vector3(), nm = new THREE.Matrix3();
    for (const it of items) {
      const g = it.geo, p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
      nm.getNormalMatrix(it.matrix);
      for (let i = 0; i < p.count; i++) {
        const k = vo + i;
        v.fromBufferAttribute(p, i).applyMatrix4(it.matrix); pos[k * 3] = v.x; pos[k * 3 + 1] = v.y; pos[k * 3 + 2] = v.z;
        v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); nrm[k * 3] = v.x; nrm[k * 3 + 1] = v.y; nrm[k * 3 + 2] = v.z;
        if (u) { uv[k * 2] = u.getX(i); uv[k * 2 + 1] = u.getY(i); }
        col[k * 3] = it.color[0]; col[k * 3 + 1] = it.color[1]; col[k * 3 + 2] = it.color[2];
        si[k * 4] = it.bi; sw[k * 4] = 1;
      }
      if (g.index) for (let q = 0; q < g.index.count; q++) idx[io++] = g.index.getX(q) + vo;
      else for (let q = 0; q < p.count; q++) idx[io++] = q + vo;
      vo += p.count;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    out.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    out.computeBoundingSphere();
    return out;
  }

  function buildBody(H, team, add) {
    const C = charMats(team).col, CT = team === 'CT';
    const S = 'cloth', P = 'plain', G = 'gear';
    const pw = CT ? 1 : 1.04;
    add(H.hips, loft([[-0.15, 0.1, 0.08], [-0.1, 0.15 * pw, 0.1], [-0.04, 0.17 * pw, 0.108], [0.03, 0.168 * pw, 0.106], [0.08, 0.158, 0.1]], 16), S, C.pants, 0, 0, 0);
    add(H.hips, loft([[0.02, 0.172 * pw, 0.111, 0, 0, 2.4], [0.065, 0.17 * pw, 0.11, 0, 0, 2.4]], 18), P, C.belt, 0, 0, 0);
    add(H.hips, rbox(0.05, 0.04, 0.012, 0.004), G, CT ? [0.32, 0.34, 0.38] : [0.56, 0.46, 0.24], 0, 0.043, -0.112);
    for (const sx of [-1, 1]) add(H.hips, rbox(0.05, 0.07, 0.07, 0.012), P, C.pouch, sx * 0.165, 0.0, 0.03);
    const tw = CT ? 1 : 1.03;
    add(H.spine, loft([
      [-0.02, 0.158, 0.1], [0.08, 0.15 * tw, 0.098], [0.17, 0.162 * tw, 0.106, 0, -0.004], [0.27, 0.182 * tw, 0.116, 0, -0.008],
      [0.35, 0.192, 0.117, 0, -0.006], [0.41, 0.186, 0.108], [0.455, 0.15, 0.092], [0.485, 0.085, 0.07], [0.5, 0.06, 0.058]], 18), S, C.shirt, 0, 0, 0);
    if (CT) {
      add(H.spine, rbox(0.31, 0.3, 0.05, 0.02), G, C.vest, 0, 0.28, -0.118);
      add(H.spine, rbox(0.31, 0.32, 0.045, 0.02), G, C.vest, 0, 0.29, 0.115);
      add(H.spine, loft([[0.1, 0.176, 0.12, 0, 0, 2.6], [0.24, 0.19, 0.125, 0, 0, 2.6]], 18), P, C.vest, 0, 0, 0);
      for (const sx of [-1, 1]) add(H.spine, rbox(0.075, 0.03, 0.26, 0.012), P, C.strap, sx * 0.105, 0.445, 0);
      for (let i = 0; i < 3; i++) {
        add(H.spine, rbox(0.075, 0.11, 0.042, 0.01), P, C.pouch, -0.085 + i * 0.085, 0.2, -0.158);
        add(H.spine, rbox(0.078, 0.03, 0.046, 0.008), P, C.strap, -0.085 + i * 0.085, 0.255, -0.16);
      }
      add(H.spine, rbox(0.2, 0.08, 0.03, 0.01), P, C.pouch, 0, 0.36, -0.152);
      add(H.spine, rbox(0.06, 0.045, 0.006, 0.003), P, C.band, -0.06, 0.37, -0.168);
      add(H.spine, rbox(0.05, 0.14, 0.04, 0.01), G, C.pouch, 0.16, 0.25, 0.06);
      add(H.spine, cylY(0.004, 0.004, 0.16, 5), G, C.strap, 0.17, 0.39, 0.07);
      add(H.spine, rbox(0.22, 0.16, 0.05, 0.015), P, C.pouch, 0, 0.27, 0.16);
    } else {
      add(H.spine, rbox(0.32, 0.15, 0.05, 0.015), P, C.vest, 0, 0.19, -0.122);
      for (let i = 0; i < 4; i++) {
        add(H.spine, rbox(0.06, 0.13, 0.045, 0.01), P, C.pouch, -0.105 + i * 0.07, 0.19, -0.158);
        add(H.spine, rbox(0.062, 0.025, 0.048, 0.006), P, C.strap, -0.105 + i * 0.07, 0.25, -0.16);
      }
      for (const sx of [-1, 1]) {
        add(H.spine, rbox(0.05, 0.02, 0.25, 0.008), P, C.strap, sx * 0.1, 0.45, 0);
        add(H.spine, rbox(0.045, 0.34, 0.018, 0.006), P, C.strap, sx * 0.07, 0.3, 0.118, 0, 1, 1, 1, sx * 0.45);
      }
      add(H.spine, rbox(0.24, 0.27, 0.09, 0.03), P, C.pack, 0, 0.27, 0.165);
      add(H.spine, rbox(0.2, 0.06, 0.07, 0.02), P, C.strap, 0, 0.13, 0.16);
    }
    if (CT) {
      add(H.neck, loft([[-0.03, 0.058, 0.062], [0.04, 0.052, 0.056], [0.09, 0.05, 0.054]], 12), P, C.skin, 0, 0, 0);
      add(H.neck, loft([[-0.045, 0.085, 0.082], [-0.005, 0.072, 0.072], [0.045, 0.062, 0.066]], 14), P, C.strap, 0, 0, 0);
    } else {
      add(H.neck, loft([[-0.04, 0.09, 0.085], [0.0, 0.078, 0.076], [0.05, 0.066, 0.07], [0.09, 0.058, 0.062]], 14), P, C.wrap, 0, 0, 0);
    }
    const skin = C.skin;
    add(H.head, sphere(0.1, 18, 14), P, CT ? C.hair : C.wrap, 0, 0.118, 0.004, 0, 0.8, 0.98, 1.0);
    add(H.head, loft([[-0.005, 0.03, 0.03, 0, -0.045], [0.02, 0.055, 0.055, 0, -0.03], [0.06, 0.07, 0.078, 0, -0.012], [0.1, 0.077, 0.088, 0, 0]], 14), P, skin, 0, 0, 0);
    add(H.head, rbox(0.12, 0.05, 0.03, 0.012), P, skin, 0, 0.115, -0.08);
    add(H.head, rbox(0.024, 0.04, 0.026, 0.009), P, skin, 0, 0.083, -0.095, -0.28);
    add(H.head, rbox(0.118, 0.016, 0.02, 0.006), P, [skin[0] * 0.7, skin[1] * 0.7, skin[2] * 0.7], 0, 0.128, -0.093);
    for (const sx of [-1, 1]) {
      add(H.head, sphere(0.012, 8, 6), G, [0.05, 0.04, 0.035], sx * 0.032, 0.11, -0.089);
      add(H.head, sphere(0.024, 8, 6), P, skin, sx * 0.079, 0.1, 0.008, 0, 0.45, 1, 0.7);
    }
    if (CT) {
      add(H.head, sphere(0.119, 20, 10, 0, Math.PI * 0.54), G, C.helmet, 0, 0.12, 0.006, 0, 0.94, 0.95, 1.04);
      add(H.head, loft([[0.11, 0.113, 0.126, 0, 0.006], [0.122, 0.113, 0.126, 0, 0.006]], 20), G, C.strap, 0, 0, 0);
      for (const sx of [-1, 1]) {
        add(H.head, rbox(0.012, 0.028, 0.11, 0.004), G, C.strap, sx * 0.112, 0.15, 0.0);
        add(H.head, cylY(0.034, 0.034, 0.028, 14), G, C.headset, sx * 0.088, 0.1, 0.006, 0, 1, 1, 1, Math.PI / 2);
      }
      add(H.head, rbox(0.045, 0.035, 0.022, 0.006), G, C.headset, 0, 0.2, -0.118);
      add(H.head, rbox(0.135, 0.032, 0.022, 0.01), G, C.lens, 0, 0.11, -0.1);
    } else {
      add(H.head, sphere(0.107, 18, 12, 0, Math.PI * 0.62), P, C.wrap, 0, 0.115, 0.006, 0, 0.84, 1.0, 1.0);
      add(H.head, loft([[-0.012, 0.036, 0.036, 0, -0.045], [0.02, 0.062, 0.062, 0, -0.03], [0.06, 0.078, 0.085, 0, -0.012], [0.098, 0.085, 0.094, 0, 0]], 14), P, C.wrap2, 0, 0, 0);
      add(H.head, rbox(0.06, 0.1, 0.02, 0.01), P, C.wrap2, 0, 0.07, 0.095, 0.3);
      add(H.head, rbox(0.17, 0.022, 0.03, 0.01), G, C.goggle, 0, 0.165, -0.085, -0.25);
      for (const sx of [-1, 1]) add(H.head, rbox(0.05, 0.03, 0.02, 0.01), G, C.lens, sx * 0.03, 0.168, -0.098, -0.25);
    }
    for (const [sh, el, sx] of [[H.shL, H.elL, -1], [H.shR, H.elR, 1]]) {
      add(sh, loft([[0.045, 0.045, 0.045], [0.02, 0.064, 0.062], [-0.05, 0.06, 0.058], [-0.15, 0.05, 0.05], [-0.25, 0.046, 0.046], [-0.3, 0.044, 0.044]], 12), S, C.shirt, 0, 0, 0);
      add(sh, loft([[-0.075, 0.062, 0.06], [-0.115, 0.06, 0.058]], 12), P, C.band, 0, 0, 0);
      if (CT) {
        add(sh, rbox(0.012, 0.06, 0.07, 0.004), G, [0.2, 0.22, 0.25], sx * 0.06, -0.03, 0);
        add(el, loft([[0.03, 0.047, 0.047], [-0.06, 0.048, 0.046], [-0.16, 0.04, 0.036], [-0.225, 0.035, 0.03]], 12), S, C.shirt, 0, 0, 0);
        add(el, loft([[-0.2, 0.039, 0.034], [-0.24, 0.039, 0.034]], 12), P, C.glove, 0, 0, 0);
      } else {
        add(el, loft([[0.035, 0.052, 0.052], [-0.03, 0.052, 0.05]], 12), S, C.shirt, 0, 0, 0);
        add(el, loft([[0.0, 0.044, 0.044], [-0.06, 0.046, 0.043], [-0.16, 0.038, 0.034], [-0.235, 0.032, 0.028]], 12), P, C.skin, 0, 0, 0);
      }
      add(el, rbox(0.032, 0.085, 0.08, 0.014), P, C.glove, 0, -0.285, 0);
      add(el, rbox(0.034, 0.05, 0.075, 0.014), P, C.glove, -sx * 0.022, -0.33, -0.004, 0.25);
      add(el, rbox(0.022, 0.05, 0.022, 0.008), P, C.glove, -sx * 0.012, -0.28, -0.045, -0.3);
    }
    const lw = CT ? 1.08 : 1.14;
    for (const [hp, kn, sx] of [[H.hipL, H.knL, -1], [H.hipR, H.knR, 1]]) {
      add(hp, loft([[0.07, 0.085, 0.09], [-0.04, 0.089 * lw, 0.093 * lw], [-0.18, 0.077 * lw, 0.082 * lw], [-0.34, 0.06 * lw, 0.064 * lw], [-0.44, 0.056 * lw, 0.06 * lw]], 14), S, C.pants, 0, 0, 0);
      add(hp, rbox(0.03, 0.12, 0.1, 0.012), S, C.pants, sx * 0.08, -0.2, 0);
      add(kn, loft([[0.03, 0.057 * lw, 0.06 * lw], [-0.09, 0.058 * lw, 0.066 * lw, 0, 0.006], [-0.24, 0.046 * lw, 0.05 * lw], [-0.33, 0.042, 0.044]], 14), S, C.pants, 0, 0, 0);
      if (CT) add(kn, rbox(0.085, 0.11, 0.035, 0.012), G, C.knee, 0, -0.01, -0.058);
      add(kn, rbox(0.1, 0.11, 0.11, 0.025), G, C.boots, 0, -0.36, 0.0);
      add(kn, rbox(0.096, 0.07, 0.24, 0.025), G, C.boots, 0, -0.42, -0.055);
      add(kn, rbox(0.104, 0.022, 0.26, 0.008), P, C.sole, 0, -0.455, -0.055);
    }
    if (CT) add(H.hipR, rbox(0.04, 0.16, 0.08, 0.012), G, C.pouch, 0.1, -0.13, 0.0);
  }

  class Humanoid {
    constructor(team, opts = {}) {
      this.team = team;
      this._shadowOnly = !!opts.shadowOnly;
      this._proceduralOnly = !!opts.procedural;
      this._forceGLB = !!opts.forceGLB;
      this._zombieMode = false;
      this._motherMode = false;
      this._heroMode = false;
      const R = this.root = new THREE.Group();
      const B = (parent, x, y, z, name) => {
        const b = new THREE.Bone();
        b.name = name;
        b.position.set(x, y, z);
        parent.add(b);
        return b;
      };
      this.hips = B(R, 0, 0.95, 0, 'hips');
      this.spine = B(this.hips, 0, 0.04, 0, 'spine');
      this.neck = B(this.spine, 0, 0.48, 0, 'neck');
      this.head = B(this.neck, 0, 0.08, 0, 'head');
      this.shL = B(this.spine, -0.2, 0.42, 0, 'shL'); this.elL = B(this.shL, 0, -0.28, 0, 'elL');
      this.shR = B(this.spine, 0.2, 0.42, 0, 'shR'); this.elR = B(this.shR, 0, -0.28, 0, 'elR');
      this.hipL = B(this.hips, -0.095, -0.06, 0, 'hipL'); this.knL = B(this.hipL, 0, -0.42, 0, 'knL');
      this.hipR = B(this.hips, 0.095, -0.06, 0, 'hipR'); this.knR = B(this.hipR, 0, -0.42, 0, 'knR');
      this.gunMount = node(this.spine, 0.12, 0.38, -0.08);
      this._gunBasePos = new THREE.Vector3(0.12, 0.38, -0.08);
      this._meleeActive = false;
      const bones = [this.hips, this.spine, this.neck, this.head, this.shL, this.elL, this.shR, this.elR, this.hipL, this.knL, this.hipR, this.knR];
      R.updateMatrixWorld(true);
      const baseTeam = team === 'T' ? 'T' : 'CT';
      if (!skinGeoCache[baseTeam]) {
        const groups = { cloth: [], plain: [], gear: [] }, tmp = new THREE.Object3D();
        const add = (bone, geo, kind, color, x, y, z, rx = 0, sx = 1, sy = 1, sz = 1, rz = 0) => {
          tmp.position.set(x, y, z); tmp.rotation.set(rx, 0, rz); tmp.scale.set(sx, sy, sz); tmp.updateMatrix();
          groups[kind].push({ geo, matrix: new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, tmp.matrix), bi: bones.indexOf(bone), color });
        };
        buildBody(this, baseTeam, add);
        const clothGeo = buildSkinned(groups.cloth);
        const plainGeo = buildSkinned(groups.plain);
        const gearGeo = buildSkinned(groups.gear);
        clothGeo.userData.shared = true;
        plainGeo.userData.shared = true;
        gearGeo.userData.shared = true;
        skinGeoCache[baseTeam] = { cloth: clothGeo, plain: plainGeo, gear: gearGeo };
        const tmpSeen = new Set();
        for (const list of [groups.cloth, groups.plain, groups.gear]) {
          for (const it of list) {
            const gg = it.geo;
            if (gg && typeof gg.dispose === 'function' && !(gg.userData && gg.userData.shared) && !tmpSeen.has(gg)) {
              tmpSeen.add(gg); gg.dispose();
            }
          }
        }
      }
      this.skeleton = new THREE.Skeleton(bones);
      this.meshes = [];
      this._meshKinds = [];
      this._origMaterials = [];
      this.isGLB = false;
      if (!this._proceduralOnly && typeof GLTFCharacters !== 'undefined' && typeof GLTFCharacters.ensureLoaded === 'function') {
        GLTFCharacters.ensureLoaded(team);
      }
      this.refreshBodyMesh(this._proceduralOnly);
      this.hitboxes = [];
      const hb = (bone, x, y, z, sx, sy, sz, group) => this.hitboxes.push({ bone, min: new THREE.Vector3(x - sx / 2, y - sy / 2, z - sz / 2), max: new THREE.Vector3(x + sx / 2, y + sy / 2, z + sz / 2), group });
      const CT = baseTeam === 'CT';
      this.hitboxes.push({ bone: this.head, group: 'head', ell: { c: new THREE.Vector3(0, CT ? 0.112 : 0.106, -0.006), r: new THREE.Vector3(CT ? 0.104 : 0.088, CT ? 0.116 : 0.112, CT ? 0.112 : 0.104) } });
      hb(this.neck, 0, 0.02, 0, 0.1, 0.08, 0.1, 'chest');
      hb(this.spine, 0, 0.32, -0.01, 0.4, 0.28, 0.3, 'chest');
      hb(this.spine, 0, 0.1, -0.005, 0.32, 0.16, 0.22, 'stomach');
      hb(this.hips, 0, -0.04, 0, 0.34, 0.2, 0.22, 'stomach');
      for (const b of [this.shL, this.shR]) hb(b, 0, -0.13, 0, 0.12, 0.33, 0.12, 'arm');
      for (const b of [this.elL, this.elR]) hb(b, 0, -0.17, 0, 0.09, 0.34, 0.09, 'arm');
      for (const b of [this.hipL, this.hipR]) hb(b, 0, -0.2, 0, 0.18, 0.46, 0.18, 'leg');
      for (const b of [this.knL, this.knR]) hb(b, 0, -0.23, -0.03, 0.12, 0.48, 0.2, 'leg');

      this.phase = Math.random() * 6;
      this.weapon = null;
      this.ragdoll = null;
      this.pitch = 0;
      this.crouch = 0;
      this._ik = { S: new THREE.Vector3(), T: new THREE.Vector3(), E: new THREE.Vector3(), P: new THREE.Vector3(), d: new THREE.Vector3(), tR: new THREE.Vector3(), q: new THREE.Quaternion(), m: new THREE.Matrix4() };
    }

    _classifyMeshKind(mesh) {
      const nm = ((mesh && mesh.material && mesh.material.name) || (mesh && mesh.name) || '').toLowerCase();
      if (nm.includes('gear') || nm.includes('lens') || nm.includes('accent') || nm.includes('helmet') || nm.includes('vest')) return 'gear';
      if (nm.includes('plain') || nm.includes('glove') || nm.includes('skin') || nm.includes('wrap')) return 'plain';
      return 'cloth';
    }

    _applyStateMaterials() {
      if (this._shadowOnly) {
        for (let i = 0; i < this.meshes.length; i++) {
          if (this.meshes[i]) this.meshes[i].material = SHADOW_ONLY;
        }
        return;
      }
      if (this._zombieMode || this._heroMode) {
        const matSet = this._zombieMode ? zombieMats(this._motherMode) : heroMats();
        for (let i = 0; i < this.meshes.length; i++) {
          const kind = this._meshKinds[i] || 'cloth';
          if (matSet[kind]) this.meshes[i].material = matSet[kind];
        }
      } else {
        const fallback = charMats(this.team);
        for (let i = 0; i < this.meshes.length; i++) {
          const orig = this._origMaterials[i];
          const kind = this._meshKinds[i] || 'cloth';
          this.meshes[i].material = orig || fallback[kind];
        }
      }
    }

    _buildProceduralMeshes() {
      const baseTeam = this.team === 'T' ? 'T' : 'CT';
      const M = charMats(baseTeam);
      const idMat = new THREE.Matrix4();
      const built = [];
      const kinds = [];
      const origs = [];
      for (const kind of ['cloth', 'plain', 'gear']) {
        const geo = skinGeoCache[baseTeam][kind];
        if (!geo || !geo.attributes.position || !geo.attributes.position.count) continue;
        const mesh = new THREE.SkinnedMesh(geo, this._shadowOnly ? SHADOW_ONLY : M[kind]);
        mesh.castShadow = true; mesh.frustumCulled = false;
        if (this.layer != null) mesh.layers.set(this.layer);
        this.root.add(mesh);
        mesh.bind(this.skeleton, idMat);
        built.push(mesh);
        kinds.push(kind);
        origs.push(M[kind]);
      }
      this.meshes = built;
      this._meshKinds = kinds;
      this._origMaterials = origs;
      this.isGLB = false;
      this._applyStateMaterials();
    }

    refreshBodyMesh(forceProcedural = false) {
      if (this.ragdoll) return false;
      const wantGLB = !forceProcedural && !this._proceduralOnly &&
        typeof GLTFCharacters !== 'undefined' &&
        (this._forceGLB || GLTFCharacters.isEnabled()) &&
        GLTFCharacters.isReady(this.team);
      if (wantGLB === this.isGLB && this.meshes && this.meshes.length > 0) return false;
      for (const old of this.meshes) {
        if (old && old.parent) old.parent.remove(old);
      }
      this.meshes = [];
      this._meshKinds = [];
      this._origMaterials = [];
      if (wantGLB) {
        const attached = GLTFCharacters.attachCharacter(this, this.team, this._forceGLB);
        if (attached && attached.length > 0) {
          this.meshes = attached;
          this._meshKinds = attached.map((m) => this._classifyMeshKind(m));
          this._origMaterials = attached.map((m) => m.material);
          this.isGLB = true;
          this._applyStateMaterials();
          return true;
        }
      }
      this._buildProceduralMeshes();
      return true;
    }

    // 切换赤岩异变母体（猩红发光）或终极剑圣英雄材质，支持回合结束瞬间还原（同时兼容 12 骨 GLB 与程序化骨架）
    setZombie(isZombie, isHero = false, isMother = false) {
      const z = !!isZombie;
      const mth = z && !!isMother;
      const h = !z && !!isHero;
      if (this._zombieMode === z && this._motherMode === mth && this._heroMode === h) return;
      this._zombieMode = z;
      this._motherMode = mth;
      this._heroMode = h;
      this._applyStateMaterials();
      const sc = mth ? 1.10 : z ? 1.05 : h ? 1.04 : 1.0;
      this.root.scale.set(sc, sc, sc);
    }

    // 大头模式（bighead 词条）头部骨骼缩放
    setHeadScale(scale = 1.0) {
      const s = clamp(Number(scale) || 1.0, 0.5, 3.0);
      if (this.head) this.head.scale.set(s, s, s);
    }

    setWeapon(id, skinId = 'default', wear = 0) {
      const key = id ? id + ':' + (skinId || 'default') + ':' + (Number(wear) || 0).toFixed(1) : '';
      if (this.weapon && this.weaponKey === key) return;
      if (this.weapon) this.gunMount.remove(this.weapon.group);
      this.weapon = null; this.weaponKey = '';
      if (!id) return;
      const w = thirdPerson(id, skinId, wear);
      if (this._shadowOnly) w.group.traverse((o) => { if (o.isMesh) o.material = SHADOW_ONLY; });
      if (this.layer) w.group.traverse((o) => o.layers.set(this.layer));
      this.gunMount.add(w.group);
      this.weapon = w;
      this.weaponKey = key;
      if (w.riotShield) this.gunMount.position.set(0.02, 0.34, -0.22);
      else if (w.pistol) this.gunMount.position.set(0.03, 0.42, -0.4);
      else if (WEAPONS[id] && (WEAPONS[id].type === 'knife' || WEAPONS[id].type === 'throwing_knife')) this.gunMount.position.set(0.2, 0.18, -0.32);
      else if (WEAPONS[id] && (WEAPONS[id].type === 'grenade' || WEAPONS[id].type === 'c4')) this.gunMount.position.set(0.18, 0.28, -0.3);
      else this.gunMount.position.set(0.12, 0.38, -0.08);
      this._gunBasePos.copy(this.gunMount.position);
      this._meleeActive = false;
      this._shieldBlend = 0;
    }
    markShadowOnly() {
      this._shadowOnly = true;
      for (const m of this.meshes) {
        if (m && m.isMesh) m.material = SHADOW_ONLY;
      }
      if (this.weapon && this.weapon.group) {
        this.weapon.group.traverse((o) => { if (o.isMesh) o.material = SHADOW_ONLY; });
      }
    }

    solveArm(sh, el, target, poleX) {
      const k = this._ik;
      const S = k.S.copy(sh.position);
      const T = k.T.copy(target);
      const a = 0.28, b = 0.27;
      const d = k.d.subVectors(T, S); let L = d.length();
      L = clamp(L, 0.12, a + b - 0.002); d.normalize();
      const cosA = clamp((a * a + L * L - b * b) / (2 * a * L), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
      const P = k.P.set(poleX, -1, 0.35);
      P.addScaledVector(d, -P.dot(d)).normalize();
      const E = k.E.copy(S).addScaledVector(d, a * cosA).addScaledVector(P, a * sinA);
      _v1.subVectors(E, S).normalize();
      sh.quaternion.setFromUnitVectors(_v2.set(0, -1, 0), _v1);
      _v1.subVectors(T.copy(target), E).normalize();
      k.q.copy(sh.quaternion).invert();
      _v1.applyQuaternion(k.q);
      el.quaternion.setFromUnitVectors(_v2.set(0, -1, 0), _v1);
    }

    update(dt, s) {
      if (this.ragdoll) return;
      const speed = s.speed || 0;
      const amp = clamp(speed / 5.2, 0, 1);
      this.phase += speed * dt / 1.5 * Math.PI;
      const sw = Math.sin(this.phase);
      this.crouch = damp(this.crouch, s.crouch ? 1 : 0, 14, dt);
      this.air = damp(this.air || 0, s.airborne ? 1 : 0, 14, dt);
      const c = this.crouch, air = this.air;
      this.hips.position.y = lerp(0.95, 0.62, c) + Math.abs(Math.cos(this.phase)) * 0.025 * amp * (1 - c * 0.5) * (1 - air) + air * 0.06;
      const wkL = sw * 0.6 * amp, wkR = -sw * 0.6 * amp;
      const knL = -Math.max(0, Math.sin(this.phase + 1.2)) * 1.0 * amp - 0.06 * amp;
      const knR = -Math.max(0, Math.sin(this.phase + 1.2 + Math.PI)) * 1.0 * amp - 0.06 * amp;
      const gHipL = lerp(wkL, 1.2 + wkL * 0.35, c), gHipR = lerp(wkR, 1.05 + wkR * 0.35, c);
      const gKnL = lerp(knL, -1.59, c), gKnR = lerp(knR, -1.35, c);
      this.hipL.rotation.x = lerp(gHipL, 0.62, air); this.hipR.rotation.x = lerp(gHipR, 0.24, air);
      this.knL.rotation.x = lerp(gKnL, -1.05, air); this.knR.rotation.x = lerp(gKnR, -0.55, air);
      this.hipL.rotation.z = -0.03 - air * 0.04; this.hipR.rotation.z = 0.03 + air * 0.04;
      const pitch = s.pitch || 0;
      this.pitch = damp(this.pitch, pitch, 20, dt);
      this.spine.rotation.x = this.pitch * 0.65 + c * 0.12 + amp * 0.06;
      this.spine.rotation.y = Math.sin(this.phase) * 0.05 * amp;
      this.breath = (this.breath || Math.random() * 6) + dt;
      this.spine.rotation.x += Math.sin(this.breath * 1.7) * 0.012 * (1 - amp) + Math.abs(Math.sin(this.phase)) * 0.03 * amp;
      this.spine.rotation.z = Math.sin(this.phase) * 0.025 * amp;
      const fl = s.flinch || 0, flH = s.flinchHead || 0, flS = s.flinchSide || 0;
      if (fl > 0) { this.spine.rotation.x += fl * 0.22; this.spine.rotation.z += fl * flS * 0.14; }
      this.neck.rotation.x = this.pitch * 0.3 - c * 0.1 + flH * 0.34;
      this.neck.rotation.z = -this.spine.rotation.z + flH * flS * 0.18;
      this.gunMount.rotation.x = this.pitch * 0.35 - c * 0.02;
      this.gunMount.rotation.y = 0;
      if (s.reloading) { this.gunMount.rotation.z = -0.6; this.gunMount.rotation.x -= 0.5; }
      else this.gunMount.rotation.z = 0;

      // W05 第三人称战术防暴盾举盾/收盾明确姿态切换（队友/敌方/旁观一眼识别）
      if (this.weapon && this.weapon.riotShield) {
        const raised = !!(s.shieldRaised || s.sh);
        this._shieldBlend = damp(this._shieldBlend || 0, raised ? 1 : 0, 14, dt);
        const sb = this._shieldBlend;
        // 举盾：正前胸口居中竖直护盾；收盾：向左侧外展压低露出右手手枪
        this.gunMount.position.set(
          lerp(this._gunBasePos.x - 0.10, 0.08, sb),
          lerp(this._gunBasePos.y - 0.10, 0.36, sb),
          lerp(this._gunBasePos.z + 0.08, -0.32, sb),
        );
        this.gunMount.rotation.y += lerp(0.68, 0.0, sb);
        this.gunMount.rotation.z += lerp(0.32, 0.0, sb);
        this.gunMount.rotation.x += lerp(-0.18, 0.04, sb);
        this._shieldPoseState = raised ? 'raised' : 'stowed';
      } else {
        this._shieldPoseState = 'none';
      }

      // 第三人称真实出刀挥砍 / 突刺 / 战斧劈砍全身协调动画（扭腰转肩 + 手臂 IK 挥斩）
      const mT = s.meleeT || 0;
      let meleeLeftLunge = 0;
      if (mT > 0 && mT < 1) {
        if (!this._meleeActive) {
          this._gunBasePos.copy(this.gunMount.position);
          this._meleeActive = true;
        }
        this.gunMount.position.copy(this._gunBasePos);
        const heavy = s.meleeType === 'stab';
        const sd = s.meleeSide || 1;
        const mid = s.meleeId || (this.weapon ? this.weapon.id : 'knife');
        if (heavy && mid === 'tomahawk') {
          const raise = smoothstep(0, 0.26, mT) * (1 - smoothstep(0.27, 0.38, mT));
          const slam = easeOut(clamp(seg(mT, 0.26, 0.44), 0, 1)) * (1 - smoothstep(0.56, 0.96, mT));
          this.spine.rotation.x += -raise * 0.18 + slam * 0.26;
          this.spine.rotation.y += raise * 0.16 - slam * 0.22;
          this.gunMount.position.x -= slam * 0.14;
          this.gunMount.position.y += raise * 0.28 - slam * 0.18;
          this.gunMount.position.z += raise * 0.08 - slam * 0.24;
          this.gunMount.rotation.x += raise * 1.05 - slam * 1.45;
          this.gunMount.rotation.z -= slam * 0.28;
        } else if (heavy) {
          const wind = smoothstep(0, 0.22, mT) * (1 - smoothstep(0.23, 0.32, mT));
          const lunge = easeOut(clamp(seg(mT, 0.21, 0.38), 0, 1)) * (1 - smoothstep(0.55, 0.95, mT));
          this.spine.rotation.y += -wind * 0.28 + lunge * 0.44;
          this.spine.rotation.x += lunge * 0.16;
          this.gunMount.position.x += wind * 0.08 - lunge * 0.18;
          this.gunMount.position.y += -wind * 0.04 + lunge * 0.06;
          this.gunMount.position.z += wind * 0.14 - lunge * 0.30;
          this.gunMount.rotation.x += wind * 0.42 - lunge * 0.56;
          this.gunMount.rotation.y += lunge * 0.28;
          this.gunMount.rotation.z += wind * 0.35 - lunge * 0.45;
          meleeLeftLunge = mid === 'zombie_claws' ? lunge : (mid === 'katana' ? lunge * 0.85 : 0);
        } else {
          const wind = smoothstep(0, 0.16, mT) * (1 - smoothstep(0.17, 0.27, mT));
          const sw = easeOut(clamp(seg(mT, 0.16, 0.41), 0, 1));
          const env = smoothstep(0.14, 0.24, mT) * (1 - smoothstep(0.45, 0.95, mT));
          const dip = Math.sin(sw * Math.PI);
          this.spine.rotation.y += (-wind * 0.24 + (0.28 - sw * 0.68) * env) * sd;
          this.spine.rotation.x += dip * 0.10 * env;
          this.gunMount.position.x += (wind * 0.12 + (0.08 - sw * 0.38) * env) * sd;
          this.gunMount.position.y += wind * 0.07 + (0.08 - sw * 0.14) * env;
          this.gunMount.position.z += wind * 0.06 - dip * 0.20 * env;
          this.gunMount.rotation.x += (0.26 - sw * 0.58) * env;
          this.gunMount.rotation.y += (0.85 - sw * 2.05) * env * sd;
          this.gunMount.rotation.z += -0.68 * env * sd;
          if (mid === 'zombie_claws' && sd < 0) meleeLeftLunge = dip * env;
        }
      } else if (this._meleeActive) {
        this.gunMount.position.copy(this._gunBasePos);
        this._meleeActive = false;
      }

      const w = this.weapon;
      this.gunMount.updateMatrix();
      if (w) {
        const tR = this._ik.tR.copy(w.grip).applyMatrix4(this.gunMount.matrix);
        this.solveArm(this.shR, this.elR, tR, 1.0);
        if (WEAPONS[w.id] && (WEAPONS[w.id].type === 'knife' || WEAPONS[w.id].type === 'grenade' || WEAPONS[w.id].type === 'c4' || WEAPONS[w.id].type === 'zeus')) {
          if (meleeLeftLunge > 0.01 && w.id === 'katana') {
            const left = _v3.copy(w.guard).applyMatrix4(this.gunMount.matrix);
            this.solveArm(this.shL, this.elL, left, -1.0);
          } else {
            this.solveArm(this.shL, this.elL, _v3.set(-0.26 + meleeLeftLunge * 0.14, 0.05 + meleeLeftLunge * 0.18, -0.06 - meleeLeftLunge * 0.34 + Math.sin(this.phase) * 0.05 * amp), -1.0);
          }
        } else {
          const left = _v3.copy(w.guard).applyMatrix4(this.gunMount.matrix);
          left.z += w.pistol ? 0.0 : 0.04;
          this.solveArm(this.shL, this.elL, left, -1.0);
        }
      } else {
        this.solveArm(this.shR, this.elR, _v3.set(0.26, 0.05, 0.0), 1);
        this.solveArm(this.shL, this.elL, _v3.set(-0.26, 0.05, 0.0), -1);
      }
    }
  }

  function applyZombieMaterial(humanoid, isMother = false) {
    if (!humanoid) return;
    if (typeof humanoid.setZombie === 'function') {
      humanoid.setZombie(true, false, !!isMother);
    }
  }
  function applyHeroMaterial(humanoid) {
    if (!humanoid) return;
    if (typeof humanoid.setZombie === 'function') {
      humanoid.setZombie(false, true, false);
    }
  }

  return { mats, weapon, thirdPerson, clearThirdPersonCache, charMats, zombieMats, heroMats, applyZombieMaterial, applyHeroMaterial, Humanoid, rbox, cylZ, cylY, mergeGeos, disposeObject, SHADOW_ONLY };
})();
