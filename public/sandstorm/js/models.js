'use strict';
// ======================================================================
//  models.js —— 程序化武器模型 + 角色模型（骨骼层级 + 解析 IK + 命中盒）
//  武器局部坐标：原点≈握把，枪口朝 -Z，+Y 向上
// ======================================================================
const Models = (() => {
  let MAT = null;
  function mats() {
    if (MAT) return MAT;
    const S = (o) => new THREE.MeshStandardMaterial(Object.assign({ envMapIntensity: 1.0 }, o));
    const woodSet = (Tex.gun && Tex.gun.wood) || Tex.sets.beam;
    const woodTex = woodSet.map;
    const woodNrm = woodSet.normalMap || null;
    const GM = Tex.gun.metal, GP = Tex.gun.poly;
    const metal = { map: GM.map, roughnessMap: GM.roughnessMap, normalMap: GM.normalMap, normalScale: new THREE.Vector2(0.45, 0.45), roughness: 0.84 };
    const metalMachined = { map: GM.map, roughnessMap: GM.roughnessMap, normalMap: GM.normalMap, normalScale: new THREE.Vector2(0.36, 0.36), roughness: 0.64 };
    const polyT = { map: GP.map, roughnessMap: GP.roughnessMap, normalMap: GP.normalMap, normalScale: new THREE.Vector2(0.6, 0.6), roughness: 0.88 };
    MAT = {
      // 哑光磷化/喷砂军用钢机匣 vs 精加工枪铁（滑套/导轨/消音器/机匣盖）的 CS2 材质层次对比
      gun: S(Object.assign({ color: 0x282b30, metalness: 0.78, envMapIntensity: 0.92 }, metal)),
      gun2: S(Object.assign({ color: 0x4f545c, metalness: 0.88, envMapIntensity: 1.28 }, metalMachined)),
      dark: S(Object.assign({ color: 0x222428, metalness: 0.45, envMapIntensity: 0.68 }, metal, { roughness: 0.96 })),
      poly: S(Object.assign({ color: 0x202226, metalness: 0.04, envMapIntensity: 0.75 }, polyT)),
      wood: S(Object.assign({ map: woodTex, color: 0xd07c42, roughness: 0.34, metalness: 0.03, envMapIntensity: 0.92 }, woodNrm ? { normalMap: woodNrm, normalScale: new THREE.Vector2(0.24, 0.24) } : {})),
      mag: S(Object.assign({ color: 0x36312d, metalness: 0.72, envMapIntensity: 0.96 }, metal, { roughness: 0.78 })),
      green: S(Object.assign({ color: 0x4d6240, metalness: 0.05, envMapIntensity: 0.78 }, polyT, { roughness: 0.84 })),
      steel: S({ color: 0xd6dce2, roughness: 0.34, metalness: 1.0, envMapIntensity: 1.55, roughnessMap: GM.roughnessMap, normalMap: GM.normalMap, normalScale: new THREE.Vector2(0.16, 0.16) }),
      brass: S({ color: 0xe2b454, roughness: 0.24, metalness: 1.0, envMapIntensity: 1.48 }),
      // 深烟色多层增透镀膜光学镜片（抑制日光镜面泛白，保留细微冷绿反光）
      lens: S({ color: 0x040b10, roughness: 0.07, metalness: 0.35, envMapIntensity: 1.0, emissive: 0x01060a, emissiveIntensity: 0.05 }),
      // 透明镀膜全息/反射瞄具玻璃（双面可见）
      reflexLens: S({ color: 0x52c8e8, roughness: 0.03, metalness: 0.18, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 2.0, emissive: 0x0d2b38, emissiveIntensity: 0.18 }),
      // 氚光/光纤准星与红点发光点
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
      glove: S(Object.assign({ map: Tex.camo.dark.map, color: 0x9c9ea4, roughness: 0.76, metalness: 0.06, envMapIntensity: 0.68 }, Tex.camo.dark.normalMap ? { normalMap: Tex.camo.dark.normalMap, normalScale: new THREE.Vector2(0.75, 0.75) } : {})),
      sleeveCT: S({ map: Tex.camo.ct.map, normalMap: Tex.camo.ct.normalMap, normalScale: new THREE.Vector2(0.8, 0.8), color: 0x8e96a4, roughness: 0.92, metalness: 0.02, envMapIntensity: 0.52 }),
      sleeveT: S({ map: Tex.camo.t.map, normalMap: Tex.camo.t.normalMap, normalScale: new THREE.Vector2(0.8, 0.8), color: 0xb0a492, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.5 }),
      skin: S({ color: 0xc69676, roughness: 0.68, envMapIntensity: 0.55 }),
      bfBlade: S({ color: 0xe2e7ed, roughness: 0.24, metalness: 1.0, envMapIntensity: 1.65, roughnessMap: GM.roughnessMap, normalMap: GM.normalMap, normalScale: new THREE.Vector2(0.12, 0.12) }),
      bfHandle: S(Object.assign({ color: 0x34373e, metalness: 0.86, envMapIntensity: 1.18 }, metalMachined, { roughness: 0.72 })),
      bfGroove: S({ color: 0x565b63, roughness: 0.32, metalness: 0.96, envMapIntensity: 1.2 }),
      molyGlass: S({ color: 0x7ec288, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.54, envMapIntensity: 1.6 }),
      molyLiquid: S({ color: 0xd06814, roughness: 0.16, metalness: 0.05, emissive: 0x3a1400, emissiveIntensity: 0.3 }),
      molyCloth: S({ color: 0x2a2420, roughness: 0.95, envMapIntensity: 0.35 }),
      molyFlame: S({ color: 0xffd268, emissive: 0xff6b14, emissiveIntensity: 4.5, roughness: 0.4, transparent: true, opacity: 0.92 }),
      zeusYellow: S(Object.assign({ color: 0xf2c21a, metalness: 0.08, envMapIntensity: 0.88 }, polyT, { roughness: 0.72 })),
      zeusGlow: S({ color: 0x70fbff, emissive: 0x00e5ff, emissiveIntensity: 2.8, roughness: 0.16, metalness: 0.1 }),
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
  function capsule(r, len) {
    const key = ['cap', r, len].join('_');
    if (gcache[key]) return gcache[key];
    const g = new THREE.CapsuleGeometry(r, len, 4, 10);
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

  // ---------------- 武器 ----------------
  function weapon(id, skinId = 'default', opts = null) {
    if (!(opts && opts.procedural) && typeof GLTFWeapons !== 'undefined') {
      if (typeof GLTFWeapons.ensureLoaded === 'function') GLTFWeapons.ensureLoaded(id);
      if (typeof GLTFWeapons.instantiate === 'function') {
        const glbWep = GLTFWeapons.instantiate(id, skinId);
        if (glbWep) return glbWep;
      }
    }
    const baseM = mats();
    const sm = (skinId && skinId !== 'default' && typeof Skins !== 'undefined') ? Skins.mats(skinId) : null;
    const M = sm ? Object.assign({}, baseM, {
      gun: sm.primary, gun2: sm.accent, wood: sm.primary, green: sm.primary, mag: sm.accent,
      bfBlade: sm.blade, bladeMat: sm.blade, zeusBody: sm.primary,
    }) : Object.assign({}, baseM, { bladeMat: baseM.steel, zeusBody: baseM.zeusYellow });
    const g = new THREE.Group();
    const r = { group: g, muzzle: node(g, 0, 0, -0.5), eject: node(g, 0.03, 0.05, -0.1), mag: null, slide: null, bolt: null, pump: null, karambit: null,
      flame: null, charge: null, spark: null,
      grip: new THREE.Vector3(0, -0.045, 0.0), guard: new THREE.Vector3(0, 0, -0.3), id, skinId, pistol: false };
    const curvedMag = (parent, n, segLen, w, d, step, mat) => {
      let y = 0, z = 0, a = 0;
      for (let k = 0; k < n; k++) {
        const dy = -Math.cos(a), dz = -Math.sin(a);
        part(parent, rbox(w, segLen * 1.06, d, 0.004), mat, 0, y + dy * segLen / 2, z + dz * segLen / 2, a);
        y += dy * segLen; z += dz * segLen; a += step;
      }
    };
    if (id === 'ak47') {
      part(g, rbox(0.048, 0.07, 0.3, 0.006), M.gun, 0, 0.03, -0.12);
      part(g, rbox(0.044, 0.026, 0.27, 0.01), M.gun2, 0, 0.075, -0.115);
      part(g, rbox(0.03, 0.025, 0.04, 0.004), M.gun, 0, 0.075, -0.29);
      part(g, rbox(0.056, 0.056, 0.21, 0.012), M.wood, 0, 0.022, -0.38);
      part(g, rbox(0.042, 0.03, 0.17, 0.01), M.wood, 0, 0.073, -0.37);
      part(g, cylZ(0.009, 0.009, 0.08), M.gun, 0, 0.072, -0.495);
      part(g, cylZ(0.0105, 0.0105, 0.28), M.gun, 0, 0.035, -0.6);
      part(g, rbox(0.022, 0.05, 0.03, 0.004), M.gun, 0, 0.058, -0.69);
      part(g, rbox(0.004, 0.026, 0.004, 0.001), M.gun, 0, 0.095, -0.69);
      part(g, rbox(0.0036, 0.0038, 0.0046, 0.0008), M.sightGreen, 0, 0.107, -0.689); // 氚光准星点
      part(g, cylZ(0.014, 0.014, 0.045), M.gun2, 0, 0.035, -0.765);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.gun, 0, -0.036, -0.06);
      part(g, rbox(0.005, 0.022, 0.007, 0.002), M.steel, 0, -0.02, -0.07);
      part(g, rbox(0.032, 0.1, 0.046, 0.009), M.wood, 0, -0.045, -0.005, 0.28);
      part(g, rbox(0.042, 0.068, 0.27, 0.012), M.wood, 0, -0.008, 0.16, 0.1);
      part(g, rbox(0.046, 0.1, 0.014, 0.005), M.dark, 0, -0.03, 0.295, 0.1);
      part(g, rbox(0.024, 0.012, 0.065, 0.003), M.steel, 0.024, 0.062, -0.145);
      const mag = node(g, 0, -0.004, -0.17); curvedMag(mag, 5, 0.052, 0.028, 0.074, 0.13, M.mag); r.mag = mag;
      r.bolt = part(g, rbox(0.016, 0.012, 0.022, 0.003), M.steel, 0.032, 0.062, -0.2);
      r.muzzle.position.set(0, 0.035, -0.79); r.eject.position.set(0.03, 0.065, -0.12);
      r.guard.set(0, 0.0, -0.37); r.magWell = new THREE.Vector3(0, -0.004, -0.17);
    } else if (id === 'm4a4') {
      // 修复 M4A4 换肤槽位：上下机匣、护木、枪托采用 M.gun，导轨/弹匣井采用 M.gun2，弹匣采用 M.mag
      part(g, rbox(0.05, 0.056, 0.25, 0.006), M.gun, 0, 0.045, -0.1);
      part(g, rbox(0.024, 0.012, 0.33, 0.003), M.gun2, 0, 0.078, -0.16);
      for (let i = 0; i < 10; i++) part(g, rbox(0.026, 0.005, 0.012, 0.001), M.gun2, 0, 0.085, -0.31 + i * 0.03);
      part(g, rbox(0.03, 0.03, 0.03, 0.004), M.dark, 0, 0.1, -0.005);
      for (const sx of [-1, 1]) part(g, rbox(0.0032, 0.0032, 0.003, 0.0008), M.sightGreen, sx * 0.0065, 0.109, 0.010);
      part(g, rbox(0.02, 0.056, 0.024, 0.004), M.dark, 0, 0.085, -0.46);
      part(g, rbox(0.0036, 0.004, 0.0044, 0.0008), M.sightGreen, 0, 0.112, -0.459); // 氚光准星点
      part(g, rbox(0.044, 0.04, 0.2, 0.006), M.gun, 0, 0.005, -0.09);
      part(g, rbox(0.034, 0.05, 0.075, 0.005), M.gun2, 0, -0.025, -0.155);
      part(g, cylZ(0.03, 0.03, 0.22, 12), M.gun, 0, 0.04, -0.34);
      part(g, cylZ(0.035, 0.035, 0.016, 14), M.dark, 0, 0.04, -0.225);
      part(g, cylZ(0.009, 0.009, 0.18), M.dark, 0, 0.04, -0.54);
      part(g, cylZ(0.012, 0.012, 0.05, 8), M.gun2, 0, 0.04, -0.645);
      part(g, cylZ(0.016, 0.016, 0.18), M.dark, 0, 0.032, 0.11);
      part(g, rbox(0.044, 0.078, 0.14, 0.012), M.gun, 0, 0.005, 0.2);
      part(g, rbox(0.046, 0.082, 0.014, 0.005), M.poly, 0, 0.005, 0.272);
      part(g, rbox(0.03, 0.095, 0.042, 0.008), M.poly, 0, -0.045, 0.0, 0.3);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.dark, 0, -0.03, -0.065);
      part(g, rbox(0.03, 0.01, 0.014, 0.003), M.gun2, 0, 0.075, 0.03);
      const mag = node(g, 0, -0.045, -0.155); curvedMag(mag, 4, 0.045, 0.03, 0.068, 0.05, M.mag); r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.01, 0.02, 0.003), M.gun2, 0.028, 0.055, -0.08);
      r.muzzle.position.set(0, 0.04, -0.68); r.eject.position.set(0.03, 0.05, -0.08);
      r.guard.set(0, 0.005, -0.33); r.magWell = new THREE.Vector3(0, -0.045, -0.155);
    } else if (id === 'm4a1s') {
      part(g, rbox(0.048, 0.054, 0.24, 0.006), M.gun, 0, 0.045, -0.1);
      part(g, rbox(0.024, 0.012, 0.34, 0.003), M.gun2, 0, 0.077, -0.16);
      for (let i = 0; i < 10; i++) part(g, rbox(0.026, 0.005, 0.012, 0.001), M.gun2, 0, 0.084, -0.31 + i * 0.03);
      part(g, rbox(0.028, 0.028, 0.034, 0.004), M.dark, 0, 0.098, -0.005);
      for (const sx of [-1, 1]) part(g, rbox(0.003, 0.003, 0.003, 0.0008), M.sightGreen, sx * 0.006, 0.107, 0.012);
      part(g, rbox(0.016, 0.044, 0.02, 0.003), M.dark, 0, 0.082, -0.455);
      part(g, rbox(0.0034, 0.0038, 0.0042, 0.0008), M.sightGreen, 0, 0.103, -0.454); // 氚光准星点
      part(g, rbox(0.042, 0.038, 0.2, 0.006), M.dark, 0, 0.005, -0.09);
      part(g, rbox(0.032, 0.046, 0.068, 0.005), M.dark, 0, -0.024, -0.155);
      part(g, cylZ(0.026, 0.026, 0.23, 12), M.gun, 0, 0.04, -0.34);
      part(g, cylZ(0.009, 0.009, 0.14), M.dark, 0, 0.04, -0.52);
      // 标志性修长一体消音器
      part(g, cylZ(0.0185, 0.0185, 0.26, 16), M.gun2, 0, 0.04, -0.71);
      part(g, cylZ(0.02, 0.02, 0.02, 16), M.gun, 0, 0.04, -0.59);
      part(g, cylZ(0.016, 0.016, 0.18), M.dark, 0, 0.032, 0.11);
      part(g, rbox(0.042, 0.074, 0.15, 0.012), M.gun, 0, 0.004, 0.205);
      part(g, rbox(0.028, 0.092, 0.04, 0.008), M.dark, 0, -0.045, 0.0, 0.3);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.dark, 0, -0.03, -0.065);
      const mag = node(g, 0, -0.045, -0.155);
      part(mag, rbox(0.026, 0.145, 0.06, 0.004), M.mag, 0, -0.065, 0); r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.01, 0.02, 0.003), M.gun2, 0.028, 0.055, -0.08);
      r.muzzle.position.set(0, 0.04, -0.86); r.eject.position.set(0.03, 0.05, -0.08);
      r.guard.set(0, 0.005, -0.34); r.magWell = new THREE.Vector3(0, -0.045, -0.155);
    } else if (id === 'galil') {
      part(g, rbox(0.046, 0.066, 0.3, 0.006), M.gun, 0, 0.03, -0.12);
      part(g, rbox(0.042, 0.024, 0.27, 0.008), M.gun2, 0, 0.072, -0.115);
      part(g, rbox(0.05, 0.05, 0.22, 0.01), M.gun2, 0, 0.024, -0.38);
      part(g, rbox(0.028, 0.032, 0.14, 0.004), M.dark, 0, 0.074, -0.35);
      part(g, cylZ(0.009, 0.009, 0.28), M.dark, 0, 0.036, -0.59);
      part(g, cylZ(0.012, 0.012, 0.045), M.gun2, 0, 0.036, -0.74);
      part(g, rbox(0.02, 0.046, 0.024, 0.003), M.gun, 0, 0.06, -0.68);
      part(g, rbox(0.0036, 0.0038, 0.0044, 0.0008), M.sightGreen, 0, 0.084, -0.679); // 氚光准星点
      // 管状金属折叠托
      part(g, cylZ(0.008, 0.008, 0.25, 8), M.gun2, 0, 0.024, 0.16, -0.06);
      part(g, cylZ(0.008, 0.008, 0.25, 8), M.gun2, 0, -0.036, 0.16, 0.08);
      part(g, rbox(0.034, 0.095, 0.022, 0.005), M.dark, 0, -0.005, 0.285);
      part(g, rbox(0.03, 0.096, 0.044, 0.008), M.dark, 0, -0.045, 0.0, 0.26);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.dark, 0, -0.034, -0.06);
      const mag = node(g, 0, -0.006, -0.17); curvedMag(mag, 5, 0.056, 0.026, 0.07, 0.12, M.mag); r.mag = mag;
      r.bolt = part(g, rbox(0.014, 0.014, 0.024, 0.004), M.gun2, 0.032, 0.062, -0.18);
      r.muzzle.position.set(0, 0.036, -0.77); r.eject.position.set(0.03, 0.06, -0.11);
      r.guard.set(0, 0.002, -0.37); r.magWell = new THREE.Vector3(0, -0.006, -0.17);
    } else if (id === 'famas') {
      // FAMAS 法式无托突击步枪：后置弹匣 + 高耸提把/瞄准桥 + 一体化护木与折叠脚架
      // 主机身 & 后置托腮板（无托结构延伸至握把后方）
      part(g, rbox(0.048, 0.074, 0.44, 0.008), M.gun, 0, 0.032, 0.04);
      part(g, rbox(0.046, 0.058, 0.22, 0.008), M.gun, 0, 0.03, -0.24);
      part(g, rbox(0.05, 0.095, 0.024, 0.006), M.dark, 0, 0.022, 0.265); // 托底橡胶垫
      part(g, rbox(0.044, 0.024, 0.16, 0.008), M.gun2, 0, 0.072, 0.17); // 贴腮垫
      // 标志性高耸提把与顶部瞄准导轨桥
      part(g, rbox(0.024, 0.02, 0.36, 0.004), M.gun2, 0, 0.122, -0.06); // 提把顶梁
      for (let i = 0; i < 8; i++) part(g, rbox(0.026, 0.005, 0.014, 0.001), M.dark, 0, 0.134, -0.21 + i * 0.042);
      part(g, rbox(0.022, 0.056, 0.042, 0.004), M.gun2, 0, 0.094, 0.09, -0.28);  // 后支柱
      part(g, rbox(0.022, 0.056, 0.042, 0.004), M.gun2, 0, 0.094, -0.21, 0.28);  // 前支柱
      part(g, rbox(0.022, 0.046, 0.024, 0.003), M.dark, 0, 0.095, -0.06);        // 中加强柱
      part(g, rbox(0.014, 0.022, 0.016, 0.002), M.dark, 0, 0.142, 0.105);        // 照门
      part(g, rbox(0.005, 0.02, 0.008, 0.001), M.dark, 0, 0.142, -0.225);        // 准星
      part(g, rbox(0.0036, 0.0038, 0.0044, 0.0008), M.sightGreen, 0, 0.151, -0.224); // 氚光准星点
      // 提把下方居中拉机柄
      r.bolt = part(g, rbox(0.014, 0.014, 0.038, 0.003), M.steel, 0, 0.088, -0.14);
      // 护木散热槽 & 两侧折叠两脚架杆
      for (let i = 0; i < 4; i++) part(g, rbox(0.05, 0.014, 0.014, 0.002), M.dark, 0, 0.036, -0.18 - i * 0.036);
      for (const sx of [-1, 1]) part(g, cylZ(0.0055, 0.0055, 0.25, 8), M.dark, sx * 0.028, 0.052, -0.18);
      // 前置枪管与消焰器
      part(g, cylZ(0.0095, 0.0095, 0.22, 12), M.dark, 0, 0.042, -0.44);
      part(g, cylZ(0.013, 0.013, 0.048, 10), M.gun2, 0, 0.042, -0.56);
      // 握把与经典法式全包冬用护圈
      part(g, rbox(0.03, 0.096, 0.042, 0.008), M.poly, 0, -0.048, 0.0, 0.24);
      part(g, rbox(0.008, 0.008, 0.125, 0.002), M.dark, 0, -0.082, -0.068);
      part(g, rbox(0.008, 0.082, 0.01, 0.002), M.dark, 0, -0.042, -0.126);
      part(g, rbox(0.005, 0.022, 0.007, 0.002), M.steel, 0, -0.024, -0.058);
      // 后置无托弹匣（位于握把后方）
      const mag = node(g, 0, -0.018, 0.118);
      part(mag, rbox(0.026, 0.155, 0.062, 0.004), M.mag, 0, -0.072, 0, -0.08);
      r.mag = mag;
      r.muzzle.position.set(0, 0.042, -0.60); r.eject.position.set(0.028, 0.055, 0.10);
      r.grip.set(0, -0.048, 0.0); r.guard.set(0, 0.002, -0.25);
      r.magWell = new THREE.Vector3(0, -0.018, 0.118);
    } else if (id === 'nova') {
      // Nova 泵动霰弹枪
      part(g, rbox(0.048, 0.064, 0.28, 0.01), M.gun, 0, 0.03, -0.12);
      part(g, cylZ(0.0135, 0.0135, 0.50, 14), M.gun2, 0, 0.048, -0.49);
      part(g, cylZ(0.012, 0.012, 0.42, 12), M.dark, 0, 0.016, -0.45);
      part(g, rbox(0.012, 0.014, 0.018, 0.003), M.gun, 0, 0.066, -0.72);
      part(g, rbox(0.0042, 0.0042, 0.006, 0.0012), M.sightRed, 0, 0.074, -0.72); // 红色光纤珠状准星
      // 可滑动泵动护木 r.pump
      const pump = node(g, 0, 0.012, -0.36);
      part(pump, cylZ(0.025, 0.025, 0.17, 12), M.gun2, 0, 0, 0);
      for (let i = 0; i < 6; i++) part(pump, cylZ(0.0265, 0.0265, 0.008, 12), M.dark, 0, 0, -0.065 + i * 0.025);
      r.pump = pump;
      part(g, rbox(0.04, 0.072, 0.28, 0.012), M.gun, 0, -0.012, 0.14, 0.14);
      part(g, rbox(0.044, 0.105, 0.018, 0.005), M.dark, 0, -0.034, 0.28, 0.14);
      part(g, rbox(0.032, 0.088, 0.044, 0.01), M.dark, 0, -0.042, 0.0, 0.34);
      part(g, rbox(0.006, 0.006, 0.065, 0.002), M.dark, 0, -0.025, -0.065);
      r.bolt = part(g, rbox(0.01, 0.02, 0.045, 0.002), M.steel, 0.024, 0.042, -0.11);
      r.muzzle.position.set(0, 0.048, -0.75); r.eject.position.set(0.03, 0.045, -0.11);
      r.guard.set(0, 0.002, -0.36); r.magWell = new THREE.Vector3(0, -0.01, -0.14);
    } else if (id === 'xm1014') {
      // XM1014 (Benelli M4) 战术连发霰弹枪：棱纹护木 + 顶部导轨 + 侧挂霰弹架 + 伸缩战术枪托
      part(g, rbox(0.05, 0.068, 0.27, 0.008), M.gun, 0, 0.032, -0.11);
      // 顶部皮卡汀尼导轨 + 照门/准星
      part(g, rbox(0.024, 0.01, 0.22, 0.003), M.gun2, 0, 0.071, -0.11);
      for (let i = 0; i < 8; i++) part(g, rbox(0.026, 0.004, 0.012, 0.001), M.dark, 0, 0.077, -0.205 + i * 0.026);
      part(g, rbox(0.02, 0.022, 0.018, 0.003), M.dark, 0, 0.086, 0.005);
      for (const sx of [-1, 1]) part(g, rbox(0.003, 0.003, 0.003, 0.0008), M.sightGreen, sx * 0.0058, 0.093, 0.014);
      part(g, rbox(0.014, 0.022, 0.016, 0.003), M.dark, 0, 0.074, -0.68);
      part(g, rbox(0.004, 0.004, 0.005, 0.001), M.sightRed, 0, 0.086, -0.679); // 光纤准星点
      // 重型枪管 + 枪口收束环 + 下挂 7 发管状弹仓 + 抱箍
      part(g, cylZ(0.014, 0.014, 0.49, 14), M.gun2, 0, 0.05, -0.47);
      part(g, cylZ(0.0165, 0.0165, 0.045, 14), M.dark, 0, 0.05, -0.71);
      part(g, cylZ(0.013, 0.013, 0.46, 12), M.dark, 0, 0.016, -0.45);
      part(g, rbox(0.03, 0.048, 0.022, 0.004), M.gun2, 0, 0.032, -0.58);
      // 导气式棱纹战术护木（固定不可泵动）
      part(g, rbox(0.052, 0.058, 0.23, 0.012), M.gun, 0, 0.024, -0.365);
      for (let i = 0; i < 7; i++) part(g, rbox(0.055, 0.012, 0.012, 0.002), M.dark, 0, 0.024, -0.275 - i * 0.03);
      // 左侧 4 发 12 号霰弹侧挂架（标志性轮廓）
      part(g, rbox(0.008, 0.032, 0.11, 0.002), M.poly, -0.028, 0.036, -0.12);
      for (let i = 0; i < 4; i++) {
        part(g, cylY(0.0075, 0.0075, 0.046, 8), M.red, -0.035, 0.034, -0.155 + i * 0.024);
        part(g, cylY(0.008, 0.008, 0.012, 8), M.brass, -0.035, 0.058, -0.155 + i * 0.024);
      }
      // 战术可调骨架枪托 + 握把 + 护圈
      part(g, cylZ(0.015, 0.015, 0.24, 10), M.dark, 0, 0.022, 0.14);
      part(g, rbox(0.042, 0.068, 0.15, 0.011), M.gun, 0, -0.006, 0.21, 0.08);
      part(g, rbox(0.046, 0.105, 0.02, 0.006), M.poly, 0, -0.02, 0.285, 0.08);
      part(g, rbox(0.032, 0.095, 0.044, 0.009), M.poly, 0, -0.046, 0.0, 0.28);
      part(g, rbox(0.006, 0.006, 0.068, 0.002), M.dark, 0, -0.028, -0.065);
      // 右侧自动复进拉机柄（随每发射击后坐回膛）
      r.bolt = part(g, rbox(0.016, 0.012, 0.038, 0.003), M.steel, 0.03, 0.045, -0.10);
      r.muzzle.position.set(0, 0.05, -0.74); r.eject.position.set(0.032, 0.048, -0.10);
      r.grip.set(0, -0.045, 0.0); r.guard.set(0, 0.002, -0.36);
      r.magWell = new THREE.Vector3(0, -0.012, -0.13);
    } else if (id === 'aug') {
      // AUG 无托步枪：橄榄绿/可换肤一体无托机身 + 顶部集成瞄准镜 + 前折叠垂直握把 + 后置弹匣
      part(g, rbox(0.05, 0.094, 0.44, 0.014), M.green, 0, 0.018, 0.05);
      part(g, rbox(0.046, 0.066, 0.18, 0.012), M.green, 0, 0.026, -0.22);
      part(g, rbox(0.052, 0.104, 0.024, 0.006), M.poly, 0, 0.014, 0.275); // 托底胶垫
      // 上机匣与集成光学瞄准镜桥架
      part(g, rbox(0.044, 0.046, 0.26, 0.008), M.gun2, 0, 0.064, -0.15);
      part(g, rbox(0.022, 0.044, 0.032, 0.004), M.gun2, 0, 0.096, -0.05, -0.22);
      part(g, rbox(0.022, 0.044, 0.032, 0.004), M.gun2, 0, 0.096, -0.22, 0.22);
      part(g, cylZ(0.0155, 0.0155, 0.19, 14), M.gun2, 0, 0.122, -0.135);
      part(g, cylZ(0.020, 0.016, 0.044, 14), M.dark, 0, 0.122, -0.242);
      part(g, cylZ(0.016, 0.019, 0.038, 14), M.dark, 0, 0.122, -0.028);
      const augL1 = new THREE.Mesh(new THREE.CircleGeometry(0.0185, 16), M.lens); augL1.position.set(0, 0.122, -0.265); augL1.rotation.y = Math.PI; g.add(augL1);
      const augL2 = new THREE.Mesh(new THREE.CircleGeometry(0.0175, 16), M.lens); augL2.position.set(0, 0.122, -0.008); g.add(augL2);
      // 标志性全包护指环握把 + 前置折叠垂直握把
      part(g, rbox(0.03, 0.094, 0.044, 0.009), M.green, 0, -0.048, 0.0, 0.22);
      part(g, rbox(0.01, 0.01, 0.11, 0.003), M.green, 0, -0.088, -0.058);
      part(g, rbox(0.01, 0.086, 0.012, 0.003), M.green, 0, -0.046, -0.11);
      part(g, rbox(0.026, 0.092, 0.032, 0.008), M.poly, 0, -0.038, -0.29, 0.12);
      // 快拆重型枪管 + 郁金香消焰器 + 导气阀
      part(g, cylZ(0.010, 0.010, 0.28, 12), M.dark, 0, 0.054, -0.43);
      part(g, cylZ(0.0135, 0.012, 0.055, 10), M.gun2, 0, 0.054, -0.58);
      part(g, cylZ(0.008, 0.008, 0.06, 8), M.gun2, 0.016, 0.042, -0.35);
      // 左侧前置拉机柄
      r.bolt = part(g, rbox(0.016, 0.014, 0.028, 0.003), M.steel, -0.028, 0.068, -0.23);
      // 后置无托弹匣
      const mag = node(g, 0, -0.026, 0.125);
      curvedMag(mag, 4, 0.042, 0.028, 0.064, 0.04, M.mag);
      r.mag = mag;
      r.muzzle.position.set(0, 0.054, -0.61); r.eject.position.set(0.028, 0.052, 0.11);
      r.grip.set(0, -0.048, 0.0); r.guard.set(0, -0.055, -0.29);
      r.magWell = new THREE.Vector3(0, -0.026, 0.125);
      r.scope = true;
    } else if (id === 'sg553') {
      // SG 553 瑞士战术卡宾步枪：双层机匣 + 镂空折叠枪托 + 顶部 ACOG 瞄具 + 弧形战术弹匣
      part(g, rbox(0.048, 0.056, 0.28, 0.006), M.gun, 0, 0.042, -0.11);
      part(g, rbox(0.044, 0.04, 0.22, 0.006), M.gun2, 0, 0.004, -0.10);
      part(g, rbox(0.034, 0.044, 0.074, 0.005), M.gun2, 0, -0.022, -0.165);
      // 顶部全长导轨
      part(g, rbox(0.024, 0.01, 0.30, 0.003), M.dark, 0, 0.074, -0.14);
      for (let i = 0; i < 9; i++) part(g, rbox(0.026, 0.004, 0.012, 0.001), M.gun2, 0, 0.080, -0.275 + i * 0.032);
      // 顶部 ACOG 光学瞄准镜（带红色导光光纤管）
      part(g, rbox(0.026, 0.026, 0.072, 0.004), M.gun2, 0, 0.092, -0.09);
      part(g, cylZ(0.017, 0.016, 0.135, 14), M.dark, 0, 0.116, -0.09);
      part(g, cylZ(0.022, 0.017, 0.045, 14), M.dark, 0, 0.116, -0.175);
      part(g, cylZ(0.017, 0.020, 0.034, 14), M.dark, 0, 0.116, -0.015);
      part(g, cylZ(0.004, 0.004, 0.07, 8), M.sightRed, 0, 0.136, -0.11); // 光纤瞄点管
      const sgL1 = new THREE.Mesh(new THREE.CircleGeometry(0.0205, 16), M.lens); sgL1.position.set(0, 0.116, -0.198); sgL1.rotation.y = Math.PI; g.add(sgL1);
      const sgL2 = new THREE.Mesh(new THREE.CircleGeometry(0.0185, 16), M.lens); sgL2.position.set(0, 0.116, 0.003); g.add(sgL2);
      // 通风散热棱纹护木 + 导气箍 + 枪管 + 鸟笼消焰器
      part(g, rbox(0.052, 0.058, 0.22, 0.01), M.gun, 0, 0.036, -0.36);
      for (let i = 0; i < 5; i++) part(g, rbox(0.055, 0.012, 0.014, 0.002), M.dark, 0, 0.042, -0.285 - i * 0.036);
      part(g, rbox(0.024, 0.044, 0.03, 0.004), M.gun2, 0, 0.054, -0.49);
      part(g, cylZ(0.010, 0.010, 0.20, 12), M.dark, 0, 0.042, -0.57);
      part(g, cylZ(0.0135, 0.0135, 0.048, 10), M.gun2, 0, 0.042, -0.68);
      // 瑞士标志性镂空侧折叠枪托
      part(g, rbox(0.044, 0.054, 0.028, 0.005), M.gun2, 0, 0.028, 0.042); // 折叠铰链
      part(g, rbox(0.022, 0.022, 0.22, 0.005), M.gun, 0, 0.036, 0.16, -0.04);
      part(g, rbox(0.018, 0.018, 0.23, 0.005), M.gun, 0, -0.024, 0.16, 0.12);
      part(g, rbox(0.04, 0.098, 0.024, 0.006), M.poly, 0, -0.002, 0.275);
      // 握把 + 护圈
      part(g, rbox(0.03, 0.095, 0.044, 0.008), M.poly, 0, -0.046, 0.0, 0.28);
      part(g, rbox(0.006, 0.006, 0.07, 0.002), M.dark, 0, -0.03, -0.065);
      // 右侧拉机柄 + 30 发弧形弹匣
      r.bolt = part(g, rbox(0.016, 0.012, 0.024, 0.003), M.steel, 0.03, 0.052, -0.12);
      const mag = node(g, 0, -0.032, -0.165);
      curvedMag(mag, 5, 0.046, 0.029, 0.068, 0.09, M.mag);
      r.mag = mag;
      r.muzzle.position.set(0, 0.042, -0.71); r.eject.position.set(0.03, 0.052, -0.10);
      r.grip.set(0, -0.046, 0.0); r.guard.set(0, 0.004, -0.35);
      r.magWell = new THREE.Vector3(0, -0.032, -0.165);
      r.scope = true;
    } else if (id === 'p90') {
      // P90 无托冲锋枪 + 顶部水平弹匣
      part(g, rbox(0.046, 0.078, 0.34, 0.012), M.gun, 0, 0.015, -0.02);
      part(g, rbox(0.044, 0.056, 0.18, 0.01), M.gun, 0, 0.02, -0.24);
      part(g, rbox(0.034, 0.042, 0.09, 0.008), M.dark, 0, -0.028, -0.2);
      part(g, rbox(0.034, 0.085, 0.044, 0.01), M.dark, 0, -0.04, 0.02, 0.2);
      part(g, rbox(0.048, 0.1, 0.032, 0.008), M.dark, 0, -0.005, 0.16);
      part(g, cylZ(0.011, 0.011, 0.12), M.gun2, 0, 0.032, -0.36);
      // 镂空反射式红点瞄准桥（底座导轨 + 左右护壁 + 顶罩 + 双面镀膜反射镜片 + 发光红点准星）
      part(g, rbox(0.032, 0.038, 0.084, 0.004), M.gun2, 0, 0.065, -0.258);          // 瞄具桥座立柱
      part(g, rbox(0.030, 0.010, 0.076, 0.002), M.dark, 0, 0.087, -0.256);          // 瞄具底座导轨
      for (const sx of [-1, 1]) {
        part(g, rbox(0.005, 0.010, 0.056, 0.001), M.dark, sx * 0.018, 0.072, -0.262); // 两侧辅助皮轨
        part(g, rbox(0.0045, 0.024, 0.056, 0.0012), M.gun2, sx * 0.01275, 0.103, -0.256); // 光学护罩侧壁
      }
      part(g, rbox(0.030, 0.0045, 0.056, 0.0015), M.gun2, 0, 0.11625, -0.256);      // 光学护罩顶檐
      part(g, rbox(0.006, 0.003, 0.006, 0.0008), M.dark, 0, 0.0925, -0.236);        // 底部红点发射器
      const ret = new THREE.Mesh(new THREE.PlaneGeometry(0.020, 0.020), M.reflexLens);
      ret.name = 'p90_reflex_lens';
      ret.position.set(0, 0.103, -0.256);
      g.add(ret);
      const retDot = new THREE.Mesh(new THREE.CircleGeometry(0.0018, 12), M.sightRed);
      retDot.name = 'p90_red_dot';
      retDot.position.set(0, 0.103, -0.255);
      g.add(retDot);
      const mag = node(g, 0, 0.068, -0.08);
      part(mag, rbox(0.038, 0.024, 0.24, 0.006), M.mag, 0, 0, 0);
      r.mag = mag;
      r.muzzle.position.set(0, 0.032, -0.43); r.eject.position.set(0.01, -0.035, 0.04);
      r.guard.set(0, -0.032, -0.2); r.magWell = new THREE.Vector3(0, 0.072, -0.08);
    } else if (id === 'ssg08') {
      part(g, rbox(0.052, 0.056, 0.34, 0.01), M.gun, 0, 0.02, -0.26);
      part(g, rbox(0.042, 0.048, 0.22, 0.008), M.gun2, 0, 0.05, -0.06);
      part(g, rbox(0.044, 0.105, 0.29, 0.014), M.gun, 0, -0.01, 0.18);
      part(g, rbox(0.032, 0.095, 0.044, 0.01), M.dark, 0, -0.048, 0.01, 0.28);
      part(g, cylZ(0.011, 0.01, 0.46), M.gun2, 0, 0.05, -0.62);
      part(g, cylZ(0.014, 0.014, 0.05, 10), M.dark, 0, 0.05, -0.86);
      // 轻量化高倍狙击镜
      part(g, cylZ(0.015, 0.015, 0.26), M.dark, 0, 0.112, -0.06);
      part(g, cylZ(0.025, 0.018, 0.065), M.dark, 0, 0.112, -0.21);
      part(g, cylZ(0.019, 0.024, 0.055), M.dark, 0, 0.112, 0.09);
      part(g, rbox(0.018, 0.04, 0.018, 0.004), M.gun2, 0, 0.082, -0.13);
      part(g, rbox(0.018, 0.04, 0.018, 0.004), M.gun2, 0, 0.082, 0.02);
      const sl1 = new THREE.Mesh(new THREE.CircleGeometry(0.023, 18), M.lens); sl1.position.set(0, 0.112, -0.244); sl1.rotation.y = Math.PI; g.add(sl1);
      const sl2 = new THREE.Mesh(new THREE.CircleGeometry(0.022, 18), M.lens); sl2.position.set(0, 0.112, 0.119); g.add(sl2);
      const smag = node(g, 0, -0.022, -0.1); part(smag, rbox(0.034, 0.055, 0.065, 0.005), M.mag, 0, 0, 0); r.mag = smag;
      const sbolt = node(g, 0.022, 0.054, 0.03);
      part(sbolt, cylZ(0.0045, 0.0045, 0.046, 8), M.steel, 0.02, -0.01, 0, 0, Math.PI / 2 - 0.4, 0);
      part(sbolt, new THREE.SphereGeometry(0.011, 10, 8), M.gun2, 0.04, -0.022, 0);
      r.bolt = sbolt;
      r.muzzle.position.set(0, 0.05, -0.9); r.eject.position.set(0.03, 0.06, -0.04);
      r.guard.set(0, -0.01, -0.3); r.grip.set(0, -0.05, 0.015); r.magWell = new THREE.Vector3(0, -0.022, -0.1);
      r.scope = true;
    } else if (id === 'awp') {
      part(g, rbox(0.06, 0.062, 0.36, 0.014), M.green, 0, 0.015, -0.33);
      part(g, rbox(0.046, 0.052, 0.24, 0.008), M.gun, 0, 0.05, -0.06);
      part(g, rbox(0.052, 0.13, 0.32, 0.016), M.green, 0, -0.012, 0.2);
      part(g, rbox(0.036, 0.1, 0.05, 0.01), M.green, 0, -0.05, 0.02, 0.3);
      part(g, rbox(0.054, 0.14, 0.022, 0.006), M.poly, 0, -0.012, 0.37);
      part(g, cylZ(0.0128, 0.0115, 0.52), M.gun, 0, 0.05, -0.69);
      part(g, cylZ(0.017, 0.017, 0.065, 10), M.gun2, 0, 0.05, -0.97);
      part(g, cylZ(0.017, 0.017, 0.3), M.poly, 0, 0.118, -0.07);
      part(g, cylZ(0.031, 0.021, 0.075), M.poly, 0, 0.118, -0.255);
      part(g, cylZ(0.022, 0.027, 0.06), M.poly, 0, 0.118, 0.11);
      part(g, cylY(0.011, 0.011, 0.03), M.poly, 0, 0.142, -0.07);
      part(g, cylY(0.011, 0.011, 0.03), M.poly, 0.024, 0.118, -0.07, 0, 0, Math.PI / 2);
      part(g, rbox(0.02, 0.045, 0.02, 0.004), M.gun, 0, 0.085, -0.15);
      part(g, rbox(0.02, 0.045, 0.02, 0.004), M.gun, 0, 0.085, 0.02);
      const lens1 = new THREE.Mesh(new THREE.CircleGeometry(0.029, 20), M.lens); lens1.position.set(0, 0.118, -0.293); lens1.rotation.y = Math.PI; g.add(lens1);
      const lens2 = new THREE.Mesh(new THREE.CircleGeometry(0.025, 20), M.lens); lens2.position.set(0, 0.118, 0.141); g.add(lens2);
      const amag = node(g, 0, -0.02, -0.08); part(amag, rbox(0.04, 0.05, 0.08, 0.006), M.dark, 0, 0, 0);
      const bolt = node(g, 0.024, 0.055, 0.03);
      part(bolt, cylZ(0.005, 0.005, 0.05, 8), M.steel, 0.022, -0.012, 0, 0, Math.PI / 2 - 0.4, 0);
      part(bolt, new THREE.SphereGeometry(0.012, 10, 8), M.gun2, 0.044, -0.026, 0);
      r.bolt = bolt;
      r.mag = amag;
      r.muzzle.position.set(0, 0.05, -1.0); r.eject.position.set(0.03, 0.06, -0.04);
      r.guard.set(0, -0.012, -0.3); r.grip.set(0, -0.05, 0.02); r.magWell = new THREE.Vector3(0, -0.02, -0.08);
      r.scope = true;
    } else if (id === 'deagle' || id === 'usp' || id === 'glock' || id === 'p250') {
      r.pistol = true;
      const slide = node(g, 0, 0, 0);
      if (id === 'deagle') {
        part(slide, rbox(0.03, 0.04, 0.26, 0.004), M.gun2, 0, 0.055, -0.1);
        for (let i = 0; i < 6; i++) part(slide, rbox(0.031, 0.03, 0.003, 0.001), M.dark, 0, 0.055, 0.0 + i * 0.006);
        part(g, rbox(0.028, 0.026, 0.2, 0.004), M.gun, 0, 0.022, -0.13);
        part(g, rbox(0.026, 0.02, 0.07, 0.004), M.gun, 0, 0.0, -0.04);
        part(g, rbox(0.006, 0.006, 0.06, 0.002), M.gun, 0, -0.03, -0.06);
        part(g, rbox(0.034, 0.12, 0.056, 0.01), M.poly, 0, -0.055, 0.03, 0.22);
        part(g, rbox(0.01, 0.02, 0.015, 0.002), M.gun, 0, 0.075, 0.035);
        part(slide, rbox(0.004, 0.012, 0.006, 0.001), M.gun, 0, 0.081, -0.22);
        part(slide, rbox(0.0034, 0.0034, 0.004, 0.0008), M.sightGreen, 0, 0.0855, -0.219);
        for (const sx of [-1, 1]) part(slide, rbox(0.0028, 0.0028, 0.0028, 0.0006), M.sightGreen, sx * 0.0065, 0.078, 0.026);
        r.muzzle.position.set(0, 0.055, -0.235);
      } else if (id === 'usp') {
        part(slide, rbox(0.027, 0.033, 0.19, 0.004), M.gun, 0, 0.05, -0.07);
        part(slide, rbox(0.004, 0.01, 0.006, 0.001), M.dark, 0, 0.071, -0.156); // 消音加高准星
        part(slide, rbox(0.0032, 0.0032, 0.0036, 0.0008), M.sightGreen, 0, 0.0745, -0.155);
        part(slide, rbox(0.018, 0.008, 0.008, 0.0015), M.dark, 0, 0.070, 0.017);
        for (const sx of [-1, 1]) part(slide, rbox(0.0026, 0.0026, 0.0026, 0.0006), M.sightGreen, sx * 0.0055, 0.072, 0.021);
        part(g, rbox(0.026, 0.02, 0.16, 0.004), M.poly, 0, 0.025, -0.07);
        part(g, cylZ(0.016, 0.016, 0.17, 16), M.gun2, 0, 0.05, -0.25);
        part(g, rbox(0.03, 0.105, 0.05, 0.009), M.poly, 0, -0.045, 0.02, 0.22);
        part(g, rbox(0.006, 0.006, 0.055, 0.002), M.poly, 0, -0.028, -0.05);
        r.muzzle.position.set(0, 0.05, -0.34);
      } else if (id === 'p250') {
        part(slide, rbox(0.028, 0.035, 0.195, 0.005), M.gun, 0, 0.052, -0.072);
        part(slide, rbox(0.005, 0.008, 0.006, 0.001), M.gun2, 0, 0.074, -0.16);
        part(slide, rbox(0.0032, 0.0032, 0.0036, 0.0008), M.sightGreen, 0, 0.0775, -0.159);
        for (const sx of [-1, 1]) part(slide, rbox(0.0026, 0.0026, 0.0026, 0.0006), M.sightGreen, sx * 0.0055, 0.072, 0.019);
        part(g, rbox(0.026, 0.022, 0.17, 0.004), M.gun2, 0, 0.024, -0.075);
        part(g, rbox(0.031, 0.108, 0.052, 0.009), M.poly, 0, -0.046, 0.022, 0.23);
        part(g, rbox(0.006, 0.006, 0.055, 0.002), M.poly, 0, -0.028, -0.05);
        r.muzzle.position.set(0, 0.052, -0.19);
      } else {
        part(slide, rbox(0.026, 0.032, 0.185, 0.004), M.gun, 0, 0.05, -0.07);
        part(slide, rbox(0.004, 0.007, 0.006, 0.001), M.dark, 0, 0.0695, -0.154);
        part(slide, rbox(0.003, 0.003, 0.0034, 0.0007), M.sightGreen, 0, 0.0725, -0.153);
        for (const sx of [-1, 1]) part(slide, rbox(0.0024, 0.0024, 0.0024, 0.0005), M.sightGreen, sx * 0.0052, 0.0695, 0.017);
        part(g, rbox(0.025, 0.02, 0.16, 0.004), M.poly, 0, 0.025, -0.07);
        part(g, rbox(0.03, 0.105, 0.05, 0.009), M.poly, 0, -0.045, 0.02, 0.25);
        part(g, rbox(0.006, 0.006, 0.055, 0.002), M.poly, 0, -0.028, -0.05);
        r.muzzle.position.set(0, 0.05, -0.17);
      }
      r.slide = slide;
      const mag = node(g, 0, -0.1, 0.035); part(mag, rbox(0.026, 0.02, 0.045, 0.004), M.mag, 0, 0, 0, 0.22); r.mag = mag;
      r.eject.position.set(0.02, 0.065, -0.05);
      r.grip.set(0, -0.05, 0.03); r.guard.set(-0.012, -0.065, 0.03); r.magWell = new THREE.Vector3(0, -0.1, 0.035);
    } else if (id === 'mp9') {
      // 修复 MP9 换肤槽位：主机匣采用 M.gun，顶导轨/前握把/侧折叠托采用 M.gun2，弹匣采用 M.mag
      part(g, rbox(0.042, 0.062, 0.24, 0.008), M.gun, 0, 0.032, -0.08);
      part(g, rbox(0.024, 0.012, 0.21, 0.003), M.gun2, 0, 0.068, -0.09);
      for (let i = 0; i < 6; i++) part(g, rbox(0.026, 0.004, 0.012, 0.001), M.dark, 0, 0.075, -0.175 + i * 0.03);
      part(g, rbox(0.005, 0.01, 0.008, 0.001), M.dark, 0, 0.081, -0.188);
      part(g, rbox(0.0034, 0.0034, 0.004, 0.0008), M.sightGreen, 0, 0.085, -0.187);
      for (const sx of [-1, 1]) part(g, rbox(0.0028, 0.0028, 0.003, 0.0007), M.sightGreen, sx * 0.0055, 0.081, 0.008);
      part(g, cylZ(0.01, 0.01, 0.06), M.dark, 0, 0.035, -0.23);
      part(g, cylZ(0.013, 0.013, 0.025), M.gun2, 0, 0.035, -0.27);
      part(g, rbox(0.026, 0.075, 0.032, 0.008), M.gun2, 0, -0.03, -0.17, 0.12);
      part(g, rbox(0.032, 0.11, 0.045, 0.008), M.gun, 0, -0.05, 0.0, 0.18);
      part(g, rbox(0.012, 0.02, 0.2, 0.004), M.gun2, 0.026, 0.012, 0.06);
      part(g, rbox(0.024, 0.055, 0.016, 0.004), M.poly, 0.026, 0.006, 0.165);
      part(g, rbox(0.006, 0.006, 0.05, 0.002), M.dark, 0, -0.012, -0.06);
      r.bolt = part(g, rbox(0.012, 0.01, 0.022, 0.002), M.steel, 0.024, 0.048, -0.07);
      const mag = node(g, 0, -0.105, 0.01); part(mag, rbox(0.026, 0.078, 0.038, 0.004), M.mag, 0, -0.024, 0, 0.18); r.mag = mag;
      r.muzzle.position.set(0, 0.035, -0.29); r.eject.position.set(0.025, 0.05, -0.06);
      r.guard.set(0, -0.055, -0.168); r.magWell = new THREE.Vector3(0, -0.105, 0.01);
    } else if (id === 'zeus') {
      // Zeus x27 战术电击枪：明黄/可换肤外壳 + 黑色防滑下机身 + 双前置金属电极 + 青色高亮充能灯条
      r.pistol = true;
      part(g, rbox(0.040, 0.054, 0.19, 0.009), M.zeusBody, 0, 0.048, -0.065);
      part(g, rbox(0.036, 0.024, 0.165, 0.006), M.poly, 0, 0.018, -0.06);
      part(g, rbox(0.042, 0.012, 0.11, 0.003), M.dark, 0, 0.042, -0.07);
      part(g, rbox(0.034, 0.042, 0.022, 0.004), M.gun2, 0, 0.046, 0.032); // 尾部保险/电池盖
      // 人体工学握把与扳机护圈
      part(g, rbox(0.032, 0.106, 0.052, 0.009), M.poly, 0, -0.045, 0.016, 0.24);
      part(g, rbox(0.006, 0.006, 0.055, 0.002), M.dark, 0, -0.028, -0.048);
      part(g, rbox(0.006, 0.02, 0.008, 0.002), M.zeusBody, 0, -0.012, -0.042);
      // 前置电击弹匣仓 + 双平行高压金属电极 + 黄铜电极座
      part(g, rbox(0.038, 0.046, 0.044, 0.005), M.dark, 0, 0.046, -0.178);
      for (const sx of [-1, 1]) {
        part(g, cylZ(0.0055, 0.0055, 0.016, 8), M.brass, sx * 0.0115, 0.048, -0.203);
        part(g, cylZ(0.0026, 0.0018, 0.030, 8), M.steel, sx * 0.0115, 0.048, -0.220);
      }
      // 发光青色充能状态指示灯与电极电弧桥（独立动态节点，供 ViewModel 驱动脉动与放电）
      const charge = node(g, 0, 0, 0);
      part(charge, rbox(0.014, 0.006, 0.054, 0.002), M.zeusGlow, 0, 0.076, -0.042);
      for (const sx of [-1, 1]) part(charge, rbox(0.004, 0.008, 0.036, 0.0015), M.zeusGlow, sx * 0.021, 0.056, -0.045);
      const spark = part(charge, rbox(0.022, 0.0032, 0.0032, 0.001), M.zeusGlow, 0, 0.048, -0.228);
      r.charge = charge;
      r.spark = spark;
      r.muzzle.position.set(0, 0.048, -0.235); r.eject.position.set(0, 0.048, -0.18);
      r.grip.set(0, -0.048, 0.02); r.guard.set(-0.012, -0.062, 0.02);
    } else if (id === 'knife') {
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
    } else if (id === 'karambit') {
      // 爪子刀：以食指环(piv)为旋转轴心，支持绕指环高速转刀
      const piv = node(g, 0, -0.002, 0.042);
      const kb = node(piv, 0, 0, 0);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.0042, 8, 20), M.gun2);
      ring.rotation.y = Math.PI / 2;
      kb.add(ring);
      part(kb, rbox(0.022, 0.028, 0.095, 0.009), M.bfHandle, 0, 0.004, -0.058, 0.14);
      part(kb, rbox(0.026, 0.034, 0.012, 0.004), M.gun, 0, 0.012, -0.105, 0.25);
      // 经典鹰爪弧形刀刃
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
      // 蝴蝶刀：g = 安全柄坐标系（手握），piv = 安全柄销轴；blade 绕销轴转 α，bite(咬柄) 绕刀根第二销轴转 β
      // 打开 α=β=0；合拢 α=β=π（刀刃折回两柄之间）
      const PIN = 0.0025;
      const piv = node(g, 0, PIN, -0.062);
      const blade = node(piv, 0, 0, 0);
      const bite = node(blade, 0, -2 * PIN, 0);
      // 刀刃侧面轮廓（形状 x = 向前距离，y = 高度），刀身中心在 y=-PIN
      const yc = -PIN, bs = new THREE.Shape();
      bs.moveTo(-0.007, yc - 0.0105); bs.lineTo(-0.007, yc + 0.0105); bs.lineTo(0.014, yc + 0.0105);
      bs.lineTo(0.016, yc + 0.0092); bs.lineTo(0.082, yc + 0.0092);                       // 刀背
      bs.quadraticCurveTo(0.1, yc + 0.0085, 0.121, yc + 0.0005);                           // 假刃 → 刀尖
      bs.quadraticCurveTo(0.104, yc - 0.0098, 0.07, yc - 0.0102);                          // 刃口弧线
      bs.lineTo(0.024, yc - 0.0102);
      bs.quadraticCurveTo(0.019, yc - 0.0102, 0.018, yc - 0.0068);                         // 指凹(choil)
      bs.quadraticCurveTo(0.017, yc - 0.0045, 0.014, yc - 0.0045);
      bs.lineTo(0.012, yc - 0.0105); bs.lineTo(-0.007, yc - 0.0105);
      const bg = new THREE.ExtrudeGeometry(bs, { depth: 0.0016, bevelEnabled: true, bevelThickness: 0.0007, bevelSize: 0.0009, bevelSegments: 2, curveSegments: 10 });
      bg.translate(0, 0, -0.0008); bg.rotateY(Math.PI / 2); normUV(bg);
      part(blade, bg, M.bfBlade, 0, 0, 0);
      for (const sx of [-1, 1]) part(blade, rbox(0.0006, 0.0022, 0.052, 0.0003), M.bfGroove, sx * 0.0013, yc + 0.0045, -0.052);   // 血槽
      // 镂空刀柄（两片）
      const hs = new THREE.Shape(), HL = 0.128, HH = 0.0118;
      hs.moveTo(-0.008, -HH); hs.lineTo(HL - 0.004, -HH); hs.quadraticCurveTo(HL + 0.003, -HH, HL + 0.003, -HH + 0.007);
      hs.lineTo(HL + 0.003, HH - 0.007); hs.quadraticCurveTo(HL + 0.003, HH, HL - 0.004, HH); hs.lineTo(-0.008, HH);
      hs.quadraticCurveTo(-0.014, HH, -0.014, HH - 0.006); hs.lineTo(-0.014, -HH + 0.006); hs.quadraticCurveTo(-0.014, -HH, -0.008, -HH);
      for (const [a0, a1] of [[0.012, 0.042], [0.05, 0.08], [0.088, 0.112]]) {
        const h = new THREE.Path(), r = 0.0045;
        h.moveTo(a0 + r, -r); h.lineTo(a1 - r, -r); h.quadraticCurveTo(a1, -r, a1, 0); h.quadraticCurveTo(a1, r, a1 - r, r);
        h.lineTo(a0 + r, r); h.quadraticCurveTo(a0, r, a0, 0); h.quadraticCurveTo(a0, -r, a0 + r, -r);
        hs.holes.push(h);
      }
      const hg = new THREE.ExtrudeGeometry(hs, { depth: 0.0034, bevelEnabled: true, bevelThickness: 0.0008, bevelSize: 0.0008, bevelSegments: 2, curveSegments: 6 });
      hg.translate(0, 0, -0.0017); hg.rotateY(-Math.PI / 2);   // 形状 x → +Z（向后延伸）
      // 安全柄（静止，手握）在 +X 侧；咬柄在 -X 侧
      part(g, hg, M.bfHandle, 0.0052, 0, -0.062);
      part(bite, hg, M.bfHandle, -0.0052, PIN, 0);
      // 销钉 / 尾部螺丝 / 锁扣
      const pin = cylY(0.0028, 0.0028, 0.0165, 10);
      part(blade, pin, M.steel, 0, 0, 0, 0, 0, Math.PI / 2);
      part(blade, pin, M.steel, 0, -2 * PIN, 0, 0, 0, Math.PI / 2);
      part(g, cylY(0.0022, 0.0022, 0.011, 8), M.steel, 0.0052, 0, -0.062 + HL - 0.004, 0, 0, Math.PI / 2);
      part(bite, cylY(0.0022, 0.0022, 0.011, 8), M.steel, -0.0052, PIN, HL - 0.004, 0, 0, Math.PI / 2);
      part(bite, rbox(0.0045, 0.004, 0.03, 0.0012), M.steel, -0.0052, PIN + HH - 0.002, HL - 0.012, 0.12);
      r.bfly = { piv, blade, bite };
      r.grip.set(0, -0.002, 0.012); r.muzzle.position.set(0, 0, -0.19);
    } else if (id === 'he' || id === 'flash' || id === 'smoke' || id === 'decoy') {
      if (id === 'he') {
        const b = part(g, new THREE.SphereGeometry(0.032, 16, 12), M.heGreen, 0, 0, 0); b.scale.set(1, 1.18, 1);
      } else if (id === 'decoy') {
        // 诱饵弹：紧凑哑光战术圆柱罐体 + 标志性鲜红识别带 + 金属声学端盖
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
      // 燃烧弹：玻璃瓶 + 琥珀色燃油核心 + 深色瓶口布条 + 发光燃烧引信焰心（以布条尖端为枢轴摆动）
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
    // 按材质合并第一人称静态非动画子网格（保留 mag/bolt/slide/pump/pin/flame/charge/bfly/karambit 独立动画节点）
    const dynRoots = new Set();
    for (const d of [r.mag, r.slide, r.bolt, r.pump, r.pin, r.flame, r.charge, r.spark, r.karambit]) {
      if (d) dynRoots.add(d);
    }
    if (r.bfly) { dynRoots.add(r.bfly.piv); dynRoots.add(r.bfly.blade); dynRoots.add(r.bfly.bite); }
    mergeStaticSubmeshes(g, dynRoots);
    // 刚体整体运动的动画子节点内部也按材质合批（如弯曲弹匣/泵动护木/套筒/爪子刀）
    for (const sub of [r.mag, r.slide, r.pump, r.karambit]) {
      if (sub && !sub.isMesh) mergeStaticSubmeshes(sub, null);
    }
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    return r;
  }

  // 按材质合并静态子网格，大幅削减 1P ViewModel 绘制调用次数（不破坏动态节点）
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

  // 合并为每种材质一个网格（第三人称/掉落物）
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
    root.traverse((o) => { if (o.isMesh) meshes.push(o); });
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
  // 安全释放非共享几何体与蒙皮骨骼纹理（永不释放缓存共享几何体、Models.mats / Skins.mats 材质与纹理）
  function disposeObject(obj) {
    if (!obj || typeof obj.traverse !== 'function') return;
    const seenGeo = new Set();
    const seenSkel = new Set();
    obj.traverse((o) => {
      const g = o.geometry;
      if (g && typeof g.dispose === 'function' && !(g.userData && g.userData.shared) && !seenGeo.has(g)) {
        seenGeo.add(g);
        g.dispose();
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
      if (!id || k.startsWith(id + ':')) delete tpCache[k];
    }
  }
  function thirdPerson(id, skinId = 'default') {
    if (typeof GLTFWeapons !== 'undefined' && typeof GLTFWeapons.ensureLoaded === 'function') {
      GLTFWeapons.ensureLoaded(id);
    }
    const wantGLB = typeof GLTFWeapons !== 'undefined' && GLTFWeapons.isEnabled() && GLTFWeapons.isReady(id);
    const key = id + ':' + (skinId || 'default');
    if (tpCache[key] && !!tpCache[key].isGLB !== wantGLB) {
      delete tpCache[key];
    }
    if (!tpCache[key]) {
      const w = weapon(id, skinId);
      const holder = new THREE.Group(); holder.add(w.group);
      const merged = mergeChildren(w.group, holder);
      for (const m of merged) if (m.geometry) m.geometry.userData.shared = true;
      disposeObject(w.group);
      tpCache[key] = { meshes: merged, muzzle: w.muzzle.position.clone(), grip: w.grip.clone(), guard: w.guard.clone(), pistol: w.pistol, isGLB: !!w.isGLB };
    }
    const c = tpCache[key];
    const g = new THREE.Group();
    for (const m of c.meshes) { const mm = new THREE.Mesh(m.geometry, m.material); mm.castShadow = true; g.add(mm); }
    const muzzle = node(g, c.muzzle.x, c.muzzle.y, c.muzzle.z);
    return { group: g, muzzle, grip: c.grip, guard: c.guard, pistol: c.pistol, id, skinId: skinId || 'default', isGLB: !!c.isGLB };
  }

  // ---------------- 角色（刚性蒙皮 SkinnedMesh：哑光布料 / 软装具 / 半光泽头盔护具 3 层材质对比） ----------------
  const charMatCache = {};
  function charMats(team) {
    if (charMatCache[team]) return charMatCache[team];
    const camo = team === 'CT' ? Tex.camo.ct : Tex.camo.t;
    // CS2 风格阵营辨识度：CT 冷色深蓝灰迷彩 + 半光泽暗蓝战术头盔/插板/镜片/战靴；T 暖色沙土迷彩 + 棕色胸挂 + 绯红头巾/琥珀护目镜
    const r = {
      cloth: new THREE.MeshStandardMaterial({ map: camo.map, normalMap: camo.normalMap, normalScale: new THREE.Vector2(0.74, 0.74), vertexColors: true, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.62 }),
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

  // 放样体：沿 Y 轴的一串（超）椭圆截面 → 平滑的躯干/四肢/头部
  // ring = [y, rx, rz, cx=0, cz=0, p=2]；p>2 更方，p<2 更尖
  function loft(rings, seg = 14) {
    // 统一按 Y 递增排序，避免传入递减截面时产生负有向体积与反面法线（修复四肢内外翻转）
    if (rings.length >= 2 && rings[rings.length - 1][0] < rings[0][0]) {
      rings = rings.slice().reverse();
    }
    // ≥3 个截面的放样体两端自动加圆顶（关节处不露平切面）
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
      idx.push(a, b, a + 1, b, b + 1, a + 1);   // 外表面逆时针
    }
    // 两端封口：独立顶点 + 平面投影 UV（共用侧面 UV 会使 v 方向退化，法线贴图的切线空间出 NaN → 发白）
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

  // 角色几何（绑定姿态，骨骼局部坐标；角色面朝 -Z）
  function buildBody(H, team, add) {
    const C = charMats(team).col, CT = team === 'CT';
    const S = 'cloth', P = 'plain', G = 'gear';
    // ---- 骨盆 / 腰带 ----
    const pw = CT ? 1 : 1.04;
    add(H.hips, loft([[-0.15, 0.1, 0.08], [-0.1, 0.15 * pw, 0.1], [-0.04, 0.17 * pw, 0.108], [0.03, 0.168 * pw, 0.106], [0.08, 0.158, 0.1]], 16), S, C.pants, 0, 0, 0);
    add(H.hips, loft([[0.02, 0.172 * pw, 0.111, 0, 0, 2.4], [0.065, 0.17 * pw, 0.11, 0, 0, 2.4]], 18), P, C.belt, 0, 0, 0);
    add(H.hips, rbox(0.05, 0.04, 0.012, 0.004), G, CT ? [0.32, 0.34, 0.38] : [0.56, 0.46, 0.24], 0, 0.043, -0.112);
    for (const sx of [-1, 1]) add(H.hips, rbox(0.05, 0.07, 0.07, 0.012), P, C.pouch, sx * 0.165, 0.0, 0.03);
    // ---- 躯干 ----
    const tw = CT ? 1 : 1.03;
    add(H.spine, loft([
      [-0.02, 0.158, 0.1], [0.08, 0.15 * tw, 0.098], [0.17, 0.162 * tw, 0.106, 0, -0.004], [0.27, 0.182 * tw, 0.116, 0, -0.008],
      [0.35, 0.192, 0.117, 0, -0.006], [0.41, 0.186, 0.108], [0.455, 0.15, 0.092], [0.485, 0.085, 0.07], [0.5, 0.06, 0.058]], 18), S, C.shirt, 0, 0, 0);
    if (CT) {
      // 防弹插板背心 + 腰封 + 肩带 + 弹匣包 + 无线电
      add(H.spine, rbox(0.31, 0.3, 0.05, 0.02), G, C.vest, 0, 0.28, -0.118);
      add(H.spine, rbox(0.31, 0.32, 0.045, 0.02), G, C.vest, 0, 0.29, 0.115);
      add(H.spine, loft([[0.1, 0.176, 0.12, 0, 0, 2.6], [0.24, 0.19, 0.125, 0, 0, 2.6]], 18), P, C.vest, 0, 0, 0);
      for (const sx of [-1, 1]) add(H.spine, rbox(0.075, 0.03, 0.26, 0.012), P, C.strap, sx * 0.105, 0.445, 0);
      for (let i = 0; i < 3; i++) {
        add(H.spine, rbox(0.075, 0.11, 0.042, 0.01), P, C.pouch, -0.085 + i * 0.085, 0.2, -0.158);
        add(H.spine, rbox(0.078, 0.03, 0.046, 0.008), P, C.strap, -0.085 + i * 0.085, 0.255, -0.16);
      }
      add(H.spine, rbox(0.2, 0.08, 0.03, 0.01), P, C.pouch, 0, 0.36, -0.152);
      add(H.spine, rbox(0.06, 0.045, 0.006, 0.003), P, C.band, -0.06, 0.37, -0.168);          // 胸前臂章
      add(H.spine, rbox(0.05, 0.14, 0.04, 0.01), G, C.pouch, 0.16, 0.25, 0.06);                // 无线电
      add(H.spine, cylY(0.004, 0.004, 0.16, 5), G, C.strap, 0.17, 0.39, 0.07);                  // 天线
      add(H.spine, rbox(0.22, 0.16, 0.05, 0.015), P, C.pouch, 0, 0.27, 0.16);                  // 背部水袋
    } else {
      // 胸挂（AK 长弹匣包）+ 交叉背带 + 小背包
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
      add(H.spine, rbox(0.2, 0.06, 0.07, 0.02), P, C.strap, 0, 0.13, 0.16);                    // 睡袋卷
    }
    // ---- 脖子 ----
    if (CT) {
      add(H.neck, loft([[-0.03, 0.058, 0.062], [0.04, 0.052, 0.056], [0.09, 0.05, 0.054]], 12), P, C.skin, 0, 0, 0);
      add(H.neck, loft([[-0.045, 0.085, 0.082], [-0.005, 0.072, 0.072], [0.045, 0.062, 0.066]], 14), P, C.strap, 0, 0, 0);   // 战术领 / 护颈
    }
    else add(H.neck, loft([[-0.04, 0.09, 0.085], [0.0, 0.078, 0.076], [0.05, 0.066, 0.07], [0.09, 0.058, 0.062]], 14), P, C.wrap, 0, 0, 0);   // 围巾
    // ---- 头 ----
    const skin = C.skin;
    add(H.head, sphere(0.1, 18, 14), P, CT ? C.hair : C.wrap, 0, 0.118, 0.004, 0, 0.8, 0.98, 1.0);            // 颅骨
    add(H.head, loft([[-0.005, 0.03, 0.03, 0, -0.045], [0.02, 0.055, 0.055, 0, -0.03], [0.06, 0.07, 0.078, 0, -0.012], [0.1, 0.077, 0.088, 0, 0]], 14), P, skin, 0, 0, 0); // 下颌
    add(H.head, rbox(0.12, 0.05, 0.03, 0.012), P, skin, 0, 0.115, -0.08);                       // 眉眼区
    add(H.head, rbox(0.024, 0.04, 0.026, 0.009), P, skin, 0, 0.083, -0.095, -0.28);             // 鼻
    add(H.head, rbox(0.118, 0.016, 0.02, 0.006), P, [skin[0] * 0.7, skin[1] * 0.7, skin[2] * 0.7], 0, 0.128, -0.093); // 眉骨
    for (const sx of [-1, 1]) {
      add(H.head, sphere(0.012, 8, 6), G, [0.05, 0.04, 0.035], sx * 0.032, 0.11, -0.089);      // 眼
      add(H.head, sphere(0.024, 8, 6), P, skin, sx * 0.079, 0.1, 0.008, 0, 0.45, 1, 0.7);       // 耳
    }
    if (CT) {
      // FAST 头盔 + 侧导轨 + 夜视支架 + 降噪耳机 + 防弹眼镜（半光泽硬质护具）
      add(H.head, sphere(0.119, 20, 10, 0, Math.PI * 0.54), G, C.helmet, 0, 0.12, 0.006, 0, 0.94, 0.95, 1.04);
      add(H.head, loft([[0.11, 0.113, 0.126, 0, 0.006], [0.122, 0.113, 0.126, 0, 0.006]], 20), G, C.strap, 0, 0, 0);
      for (const sx of [-1, 1]) {
        add(H.head, rbox(0.012, 0.028, 0.11, 0.004), G, C.strap, sx * 0.112, 0.15, 0.0);
        add(H.head, cylY(0.034, 0.034, 0.028, 14), G, C.headset, sx * 0.088, 0.1, 0.006, 0, 1, 1, 1, Math.PI / 2);
      }
      add(H.head, rbox(0.045, 0.035, 0.022, 0.006), G, C.headset, 0, 0.2, -0.118);             // 夜视支架
      add(H.head, rbox(0.135, 0.032, 0.022, 0.01), G, C.lens, 0, 0.11, -0.1);                  // 防弹镜片
    } else {
      // 头巾包裹 + 蒙面，只露眼部；额头挂护目镜
      add(H.head, sphere(0.107, 18, 12, 0, Math.PI * 0.62), P, C.wrap, 0, 0.115, 0.006, 0, 0.84, 1.0, 1.0);
      add(H.head, loft([[-0.012, 0.036, 0.036, 0, -0.045], [0.02, 0.062, 0.062, 0, -0.03], [0.06, 0.078, 0.085, 0, -0.012], [0.098, 0.085, 0.094, 0, 0]], 14), P, C.wrap2, 0, 0, 0);
      add(H.head, rbox(0.06, 0.1, 0.02, 0.01), P, C.wrap2, 0, 0.07, 0.095, 0.3);                // 头巾尾
      add(H.head, rbox(0.17, 0.022, 0.03, 0.01), G, C.goggle, 0, 0.165, -0.085, -0.25);
      for (const sx of [-1, 1]) add(H.head, rbox(0.05, 0.03, 0.02, 0.01), G, C.lens, sx * 0.03, 0.168, -0.098, -0.25);
    }
    // ---- 手臂 ----
    for (const [sh, el, sx] of [[H.shL, H.elL, -1], [H.shR, H.elR, 1]]) {
      add(sh, loft([[0.045, 0.045, 0.045], [0.02, 0.064, 0.062], [-0.05, 0.06, 0.058], [-0.15, 0.05, 0.05], [-0.25, 0.046, 0.046], [-0.3, 0.044, 0.044]], 12), S, C.shirt, 0, 0, 0);
      add(sh, loft([[-0.075, 0.062, 0.06], [-0.115, 0.06, 0.058]], 12), P, C.band, 0, 0, 0);   // 阵营臂章
      if (CT) {
        add(sh, rbox(0.012, 0.06, 0.07, 0.004), G, [0.2, 0.22, 0.25], sx * 0.06, -0.03, 0);
        add(el, loft([[0.03, 0.047, 0.047], [-0.06, 0.048, 0.046], [-0.16, 0.04, 0.036], [-0.225, 0.035, 0.03]], 12), S, C.shirt, 0, 0, 0);
        add(el, loft([[-0.2, 0.039, 0.034], [-0.24, 0.039, 0.034]], 12), P, C.glove, 0, 0, 0);
      } else {
        add(el, loft([[0.035, 0.052, 0.052], [-0.03, 0.052, 0.05]], 12), S, C.shirt, 0, 0, 0);   // 卷起的袖口
        add(el, loft([[0.0, 0.044, 0.044], [-0.06, 0.046, 0.043], [-0.16, 0.038, 0.034], [-0.235, 0.032, 0.028]], 12), P, C.skin, 0, 0, 0);
      }
      // 手掌 + 握拳四指 + 拇指
      add(el, rbox(0.032, 0.085, 0.08, 0.014), P, C.glove, 0, -0.285, 0);
      add(el, rbox(0.034, 0.05, 0.075, 0.014), P, C.glove, -sx * 0.022, -0.33, -0.004, 0.25);
      add(el, rbox(0.022, 0.05, 0.022, 0.008), P, C.glove, -sx * 0.012, -0.28, -0.045, -0.3);
    }
    // ---- 腿 ----
    const lw = CT ? 1.08 : 1.14;
    for (const [hp, kn, sx] of [[H.hipL, H.knL, -1], [H.hipR, H.knR, 1]]) {
      add(hp, loft([[0.07, 0.085, 0.09], [-0.04, 0.089 * lw, 0.093 * lw], [-0.18, 0.077 * lw, 0.082 * lw], [-0.34, 0.06 * lw, 0.064 * lw], [-0.44, 0.056 * lw, 0.06 * lw]], 14), S, C.pants, 0, 0, 0);
      add(hp, rbox(0.03, 0.12, 0.1, 0.012), S, C.pants, sx * 0.08, -0.2, 0);                    // 侧袋
      add(kn, loft([[0.03, 0.057 * lw, 0.06 * lw], [-0.09, 0.058 * lw, 0.066 * lw, 0, 0.006], [-0.24, 0.046 * lw, 0.05 * lw], [-0.33, 0.042, 0.044]], 14), S, C.pants, 0, 0, 0);
      if (CT) add(kn, rbox(0.085, 0.11, 0.035, 0.012), G, C.knee, 0, -0.01, -0.058);
      // 战术靴（半光泽皮革靴面 + 哑光橡胶鞋底）
      add(kn, rbox(0.1, 0.11, 0.11, 0.025), G, C.boots, 0, -0.36, 0.0);
      add(kn, rbox(0.096, 0.07, 0.24, 0.025), G, C.boots, 0, -0.42, -0.055);
      add(kn, rbox(0.104, 0.022, 0.26, 0.008), P, C.sole, 0, -0.455, -0.055);
    }
    if (CT) add(H.hipR, rbox(0.04, 0.16, 0.08, 0.012), G, C.pouch, 0.1, -0.13, 0.0);           // 腿挂枪套
  }

  class Humanoid {
    constructor(team, opts = {}) {
      this.team = team;
      this._shadowOnly = !!opts.shadowOnly;
      this._proceduralOnly = !!opts.procedural;
      this._forceGLB = !!opts.forceGLB;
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
      const bones = [this.hips, this.spine, this.neck, this.head, this.shL, this.elL, this.shR, this.elR, this.hipL, this.knL, this.hipR, this.knR];
      R.updateMatrixWorld(true);
      // 几何按阵营缓存（绑定姿态相同）
      if (!skinGeoCache[team]) {
        const groups = { cloth: [], plain: [], gear: [] }, tmp = new THREE.Object3D();
        const add = (bone, geo, kind, color, x, y, z, rx = 0, sx = 1, sy = 1, sz = 1, rz = 0) => {
          tmp.position.set(x, y, z); tmp.rotation.set(rx, 0, rz); tmp.scale.set(sx, sy, sz); tmp.updateMatrix();
          groups[kind].push({ geo, matrix: new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, tmp.matrix), bi: bones.indexOf(bone), color });
        };
        buildBody(this, team, add);
        const clothGeo = buildSkinned(groups.cloth);
        const plainGeo = buildSkinned(groups.plain);
        const gearGeo = buildSkinned(groups.gear);
        clothGeo.userData.shared = true;
        plainGeo.userData.shared = true;
        gearGeo.userData.shared = true;
        skinGeoCache[team] = { cloth: clothGeo, plain: plainGeo, gear: gearGeo };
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
      this.isGLB = false;
      if (!this._proceduralOnly && typeof GLTFCharacters !== 'undefined' && typeof GLTFCharacters.ensureLoaded === 'function') {
        GLTFCharacters.ensureLoaded(team);
      }
      this.refreshBodyMesh(this._proceduralOnly);
      this.hitboxes = [];
      const hb = (bone, x, y, z, sx, sy, sz, group) => this.hitboxes.push({ bone, min: new THREE.Vector3(x - sx / 2, y - sy / 2, z - sz / 2), max: new THREE.Vector3(x + sx / 2, y + sy / 2, z + sz / 2), group });
      // 命中盒（骨骼局部，贴合模型）。头部用椭球：头盔算头，头顶上方空气与脖子不算爆头
      const CT = team === 'CT';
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

    _buildProceduralMeshes() {
      const M = charMats(this.team);
      const idMat = new THREE.Matrix4();
      const built = [];
      for (const kind of ['cloth', 'plain', 'gear']) {
        const geo = skinGeoCache[this.team][kind];
        if (!geo || !geo.attributes.position || !geo.attributes.position.count) continue;
        const mesh = new THREE.SkinnedMesh(geo, this._shadowOnly ? SHADOW_ONLY : M[kind]);
        mesh.castShadow = true; mesh.frustumCulled = false;
        if (this.layer != null) mesh.layers.set(this.layer);
        this.root.add(mesh);
        mesh.bind(this.skeleton, idMat);
        built.push(mesh);
      }
      this.meshes = built;
      this.isGLB = false;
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
      if (wantGLB) {
        const attached = GLTFCharacters.attachCharacter(this, this.team, this._forceGLB);
        if (attached && attached.length > 0) {
          this.meshes = attached;
          this.isGLB = true;
          return true;
        }
      }
      this._buildProceduralMeshes();
      return true;
    }

    setWeapon(id, skinId = 'default') {
      const key = id ? id + ':' + (skinId || 'default') : '';
      if (this.weapon && this.weaponKey === key) return;
      if (this.weapon) this.gunMount.remove(this.weapon.group);
      this.weapon = null; this.weaponKey = '';
      if (!id) return;
      const w = thirdPerson(id, skinId);
      if (this._shadowOnly) w.group.traverse((o) => { if (o.isMesh) o.material = SHADOW_ONLY; });
      if (this.layer) w.group.traverse((o) => o.layers.set(this.layer));
      this.gunMount.add(w.group);
      this.weapon = w;
      this.weaponKey = key;
      if (w.pistol) this.gunMount.position.set(0.03, 0.42, -0.4);
      else if (WEAPONS[id] && WEAPONS[id].type === 'knife') this.gunMount.position.set(0.2, 0.18, -0.32);
      else if (WEAPONS[id] && (WEAPONS[id].type === 'grenade' || WEAPONS[id].type === 'c4')) this.gunMount.position.set(0.18, 0.28, -0.3);
      else this.gunMount.position.set(0.12, 0.38, -0.08);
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

    // 两骨 IK：让手抓住武器
    solveArm(sh, el, target, poleX) {
      const k = this._ik;
      // 目标点转到 spine 局部
      const S = k.S.copy(sh.position);
      const T = k.T.copy(target);
      const a = 0.28, b = 0.27;
      const d = k.d.subVectors(T, S); let L = d.length();
      L = clamp(L, 0.12, a + b - 0.002); d.normalize();
      const cosA = clamp((a * a + L * L - b * b) / (2 * a * L), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
      const P = k.P.set(poleX, -1, 0.35);
      P.addScaledVector(d, -P.dot(d)).normalize();
      const E = k.E.copy(S).addScaledVector(d, a * cosA).addScaledVector(P, a * sinA);
      // 上臂：-Y 对准 E-S
      _v1.subVectors(E, S).normalize();
      sh.quaternion.setFromUnitVectors(_v2.set(0, -1, 0), _v1);
      // 前臂：在上臂局部系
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
      const c = this.crouch;
      this.hips.position.y = lerp(0.95, 0.62, c) + Math.abs(Math.cos(this.phase)) * 0.025 * amp * (1 - c * 0.5);
      const wkL = sw * 0.6 * amp, wkR = -sw * 0.6 * amp;
      const knL = -Math.max(0, Math.sin(this.phase + 1.2)) * 1.0 * amp - 0.06 * amp;
      const knR = -Math.max(0, Math.sin(this.phase + 1.2 + Math.PI)) * 1.0 * amp - 0.06 * amp;
      this.hipL.rotation.x = lerp(wkL, 1.2 + wkL * 0.35, c); this.hipR.rotation.x = lerp(wkR, 1.05 + wkR * 0.35, c);
      this.knL.rotation.x = lerp(knL, -1.59, c); this.knR.rotation.x = lerp(knR, -1.35, c);
      this.hipL.rotation.z = -0.03; this.hipR.rotation.z = 0.03;
      const pitch = s.pitch || 0;
      this.pitch = damp(this.pitch, pitch, 20, dt);
      this.spine.rotation.x = this.pitch * 0.65 + c * 0.12 + amp * 0.06;
      this.spine.rotation.y = Math.sin(this.phase) * 0.05 * amp;
      // 呼吸 + 跑动时上身随步伐起伏
      this.breath = (this.breath || Math.random() * 6) + dt;
      this.spine.rotation.x += Math.sin(this.breath * 1.7) * 0.012 * (1 - amp) + Math.abs(Math.sin(this.phase)) * 0.03 * amp;
      this.spine.rotation.z = Math.sin(this.phase) * 0.025 * amp;
      const fl = s.flinch || 0, flH = s.flinchHead || 0, flS = s.flinchSide || 0;
      if (fl > 0) { this.spine.rotation.x += fl * 0.22; this.spine.rotation.z += fl * flS * 0.14; }
      this.neck.rotation.x = this.pitch * 0.3 - c * 0.1 + flH * 0.34;
      this.neck.rotation.z = -this.spine.rotation.z + flH * flS * 0.18;
      this.gunMount.rotation.x = this.pitch * 0.35 - c * 0.02;
      if (s.reloading) { this.gunMount.rotation.z = -0.6; this.gunMount.rotation.x -= 0.5; }
      else this.gunMount.rotation.z = 0;
      // 手臂 IK
      const w = this.weapon;
      this.gunMount.updateMatrix();
      if (w) {
        const tR = this._ik.tR.copy(w.grip).applyMatrix4(this.gunMount.matrix);
        this.solveArm(this.shR, this.elR, tR, 1.0);
        if (WEAPONS[w.id] && (WEAPONS[w.id].type === 'knife' || WEAPONS[w.id].type === 'grenade' || WEAPONS[w.id].type === 'c4' || WEAPONS[w.id].type === 'zeus')) {
          this.solveArm(this.shL, this.elL, _v3.set(-0.26, 0.05, -0.06 + Math.sin(this.phase) * 0.05 * amp), -1.0);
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

  return { mats, weapon, thirdPerson, clearThirdPersonCache, charMats, Humanoid, rbox, cylZ, cylY, mergeGeos, disposeObject, SHADOW_ONLY };
})();
