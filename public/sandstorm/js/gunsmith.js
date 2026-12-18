'use strict';
// ======================================================================
//  gunsmith.js —— SANDSTORM v5.0 Gunsmith 2.0 程序化精工武器几何底座
//                 工艺级原语 (extrudeProfile / latheBarrel / slottedHandguard /
//                 ribbedMag) + 4 通道 PBR 分区 + 平面投影 UV + 3D OLED StatTrak
//                 + 6 款 3D 战术挂件与 2 自由度弹簧摆动物理
// ======================================================================
const Gunsmith = (() => {
  const ZONES = ['primary', 'accent', 'trim', 'rawMetal'];
  const CHARM_IDS = ['charm_karambit', 'charm_mars', 'charm_he', 'charm_dice', 'charm_virus', 'charm_crown'];
  const GEO_CACHE = Object.create(null);
  let _charmMats = null;
  let _statTrakHousingMat = null;
  let _statTrakBezelMat = null;

  // -------------------- 平面侧轴 UV 投影（消除武器涂装拉伸与接缝错位） --------------------
  function applyPlanarUV(geom, scale = 2.6, axis = 'side') {
    if (!geom || !geom.attributes || !geom.attributes.position) return geom;
    const pos = geom.attributes.position;
    let uv = geom.attributes.uv;
    if (!uv || uv.count !== pos.count) {
      uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
      geom.setAttribute('uv', uv);
    }
    const nrm = geom.attributes.normal;
    geom.computeBoundingBox();
    const bb = geom.boundingBox;
    const sc = typeof scale === 'number' && scale > 0 ? scale : 2.6;
    const minZ = bb ? bb.min.z : 0;
    const minY = bb ? bb.min.y : 0;
    const minX = bb ? bb.min.x : 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      let u, v;
      if (axis === 'top') {
        u = (z - minZ) * sc;
        v = (x - minX) * sc;
      } else if (axis === 'tri' && nrm) {
        const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
        if (ay > ax && ay > az) {
          u = -z * sc;
          v = x * sc;
        } else if (az > ax && az > ay) {
          u = x * sc;
          v = y * sc;
        } else {
          u = -z * sc;
          v = y * sc;
        }
      } else {
        // 默认武器侧轴投影：沿枪身长度 -Z 为 U，竖直高度 +Y 为 V
        u = -z * sc + 0.35;
        v = (y - minY) * sc + 0.12;
      }
      uv.setXY(i, u, v);
    }
    uv.needsUpdate = true;
    return geom;
  }

  // -------------------- 武器级统一平面 UV 投影（CS2/CF 无缝整枪涂装核心！） --------------------
  // 对整把武器所有涂装材质网格（排除瞄具/挂件/StatTrak），以整枪包围盒连续投影侧轴 UV：
  // U 沿枪尾 (+Z) -> 枪口 (-Z) 完整映射 [0.02, 0.98]，V 沿枪底 -> 枪顶映射 [0.06, 0.94]，
  // 顶/底面按法线平滑融入 X 坐标，彻底消除逐方块切割错位与顶面拉丝！
  function projectWeaponUVs(root, paintedMatSet, excludeRoots = null) {
    if (!root || !paintedMatSet || !paintedMatSet.size) return;
    root.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const relMat = new THREE.Matrix4();
    const nrmMat = new THREE.Matrix3();
    const vTmp = new THREE.Vector3();
    const nTmp = new THREE.Vector3();

    const isExcluded = (o) => {
      if (!excludeRoots || !excludeRoots.size) return false;
      for (let cur = o; cur && cur !== root; cur = cur.parent) {
        if (excludeRoots.has(cur)) return true;
      }
      return false;
    };

    const targets = [];
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;

    root.traverse((o) => {
      if (!o.isMesh || !o.geometry || !o.material) return;
      if (isExcluded(o)) return;
      if (!paintedMatSet.has(o.material)) return;
      const pos = o.geometry.attributes && o.geometry.attributes.position;
      if (!pos || pos.count === 0) return;
      relMat.multiplyMatrices(invRoot, o.matrixWorld);
      targets.push({ mesh: o, rel: relMat.clone() });
      for (let i = 0; i < pos.count; i++) {
        vTmp.fromBufferAttribute(pos, i).applyMatrix4(relMat);
        if (vTmp.x < minX) minX = vTmp.x;
        if (vTmp.x > maxX) maxX = vTmp.x;
        if (vTmp.y < minY) minY = vTmp.y;
        if (vTmp.y > maxY) maxY = vTmp.y;
        if (vTmp.z < minZ) minZ = vTmp.z;
        if (vTmp.z > maxZ) maxZ = vTmp.z;
      }
    });

    if (!targets.length || !Number.isFinite(minZ)) return;
    const spanZ = Math.max(0.14, maxZ - minZ);
    const spanY = Math.max(0.08, maxY - minY);
    const spanX = Math.max(0.03, maxX - minX);
    const midX = (minX + maxX) * 0.5;
    // 保持接近真实枪身纵横比（避免在狭长步枪上把图案压扁或过度裁切）
    const vSpanEff = Math.max(spanY, spanZ * 0.28);
    const vBase = (minY + maxY) * 0.5 - vSpanEff * 0.5;

    for (let t = 0; t < targets.length; t++) {
      const { mesh, rel } = targets[t];
      let geo = mesh.geometry;
      if (geo.userData && geo.userData.shared) {
        geo = geo.clone();
        geo.userData = Object.assign({}, geo.userData, { shared: false });
        mesh.geometry = geo;
      }
      const pos = geo.attributes.position;
      const nrm = geo.attributes.normal;
      let uv = geo.attributes.uv;
      if (!uv || uv.count !== pos.count) {
        uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
        geo.setAttribute('uv', uv);
      }
      nrmMat.getNormalMatrix(rel);
      for (let i = 0; i < pos.count; i++) {
        vTmp.fromBufferAttribute(pos, i).applyMatrix4(rel);
        const u = 0.02 + ((maxZ - vTmp.z) / spanZ) * 0.96;
        let v = 0.06 + ((vTmp.y - vBase) / vSpanEff) * 0.88;
        if (nrm) {
          nTmp.fromBufferAttribute(nrm, i).applyMatrix3(nrmMat).normalize();
          const ny = Math.abs(nTmp.y);
          if (ny > 0.65) {
            // 顶部/底部表面融入对称 X 偏移，让机匣顶盖与护木顶面呈现完整图案而无横条拉丝
            const xOff = ((vTmp.x - midX) / Math.max(spanX, 0.045)) * 0.14;
            v = clamp(v + xOff * smoothstep(0.65, 0.92, ny), 0.02, 0.98);
          }
        }
        uv.setXY(i, u, clamp(v, 0.02, 0.98));
      }
      uv.needsUpdate = true;
    }
  }

  // -------------------- 精工人体工学握把 / CNC 导轨 / 枪口深膛 / 机匣细节组件 --------------------
  // 正确面向 -Z（枪口）的人体工学斜向后握把：顶部 (0, 0) 严丝合缝连接机匣，底部自然向 +Z（后下方）倾斜
  function sculptGrip(width = 0.030, height = 0.102, depth = 0.044, opts = {}) {
    const rake = opts.rake != null ? opts.rake : 0.028; // 底部向 +Z 后倾距离
    const h = height;
    const d = depth;
    // sideProfile: shape +X -> 武器 -Z（枪口方向），shape -X -> 武器 +Z（射手方向），shape +Y -> 武器 +Y
    const pts = [
      [d * 0.45, 0.006],
      [-d * 0.52, 0.006],
      [-d * 0.62 - rake * 0.22, -h * 0.16], // 虎口弧凹（海狸尾贴合位）
      [-d * 0.56 - rake * 0.58, -h * 0.52], // 掌心饱满隆起
      [-d * 0.52 - rake, -h],
      [d * 0.40 - rake, -h],
      [d * 0.46 - rake * 0.72, -h * 0.72],  // 指槽微凸
      [d * 0.40 - rake * 0.52, -h * 0.52],
      [d * 0.48 - rake * 0.30, -h * 0.28],
      [d * 0.42 - rake * 0.12, -h * 0.12],
    ];
    return extrudeProfile(pts, width, Math.min(0.0045, width * 0.16), {
      sideProfile: true,
      bevelSegments: 2,
      uvScale: 3.2,
    });
  }

  // CNC 精雕皮卡汀尼导轨（底座 + 独立等距防滑导轨齿）
  function sculptRail(len = 0.24, w = 0.021, teeth = 0, mat = null) {
    const grp = new THREE.Group();
    const m = mat || new THREE.MeshStandardMaterial({ color: 0x1b1e25, metalness: 0.80, roughness: 0.36 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(w * 0.82, 0.0045, len), m);
    base.position.y = 0.0022;
    grp.add(base);
    const n = teeth > 0 ? teeth : Math.max(4, Math.min(24, Math.floor(len / 0.011)));
    const step = len / n;
    const tKey = `prail_${w.toFixed(4)}_${(step * 0.54).toFixed(4)}`;
    let tGeo = GEO_CACHE[tKey];
    if (!tGeo) {
      tGeo = new THREE.BoxGeometry(w, 0.0042, step * 0.54);
      tGeo.userData.shared = true;
      GEO_CACHE[tKey] = tGeo;
    }
    for (let i = 0; i < n; i++) {
      const tooth = new THREE.Mesh(tGeo, m);
      tooth.position.set(0, 0.0062, -len * 0.5 + (i + 0.5) * step);
      grp.add(tooth);
    }
    tagZone(grp, 'rawMetal');
    return grp;
  }

  // 真实凹陷深黑枪口膛口（外钢环 + 消光黑深膛，彻底告别实心灰色圆柱端面）
  function addMuzzleCrown(parent, rOuter, rInner, outerMat, darkMat, x, y, z) {
    const ringGeo = new THREE.RingGeometry(rInner, rOuter, 18);
    ringGeo.rotateY(Math.PI);
    const ring = new THREE.Mesh(ringGeo, outerMat);
    ring.position.set(x, y, z - 0.0004);
    parent.add(ring);
    const boreGeo = new THREE.CircleGeometry(rInner * 0.98, 16);
    boreGeo.rotateY(Math.PI);
    const bore = new THREE.Mesh(boreGeo, darkMat);
    bore.position.set(x, y, z - 0.0002);
    parent.add(bore);
  }

  // 机匣工业级细节套件（铆钉/快拆销、凹陷抛壳窗+亮钢枪机头、保险拨杆）
  function addReceiverDetails(parent, opts = {}, mats = {}) {
    const darkMat = mats.dark || mats.rawMetal;
    const steelMat = mats.steel || mats.rawMetal;
    const rawMat = mats.rawMetal || darkMat;
    if (opts.ejectionPort && darkMat) {
      const ep = opts.ejectionPort;
      const port = new THREE.Mesh(new THREE.BoxGeometry(0.003, ep.h || 0.018, ep.len || 0.068), darkMat);
      port.position.set(ep.x, ep.y, ep.z);
      parent.add(port);
      if (steelMat) {
        const boltFace = new THREE.Mesh(new THREE.BoxGeometry(0.0018, (ep.h || 0.018) * 0.72, (ep.len || 0.068) * 0.62), steelMat);
        boltFace.position.set(ep.x + (ep.x >= 0 ? 0.0008 : -0.0008), ep.y, ep.z + 0.004);
        parent.add(boltFace);
      }
    }
    if (Array.isArray(opts.pins) && rawMat) {
      const pinGeo = GEO_CACHE.rcv_pin || (GEO_CACHE.rcv_pin = (() => {
        const gg = new THREE.CylinderGeometry(0.0026, 0.0026, 1.0, 8);
        gg.rotateZ(Math.PI * 0.5);
        gg.userData.shared = true;
        return gg;
      })());
      for (let i = 0; i < opts.pins.length; i++) {
        const [py, pz, pw] = opts.pins[i];
        const pin = new THREE.Mesh(pinGeo, rawMat);
        pin.scale.set(pw || 0.052, 1, 1);
        pin.position.set(0, py, pz);
        parent.add(pin);
      }
    }
    if (opts.selector && rawMat) {
      const sl = opts.selector;
      const lever = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.006, 0.022), rawMat);
      lever.position.set(sl.x, sl.y, sl.z);
      lever.rotation.x = sl.rx || -0.28;
      parent.add(lever);
    }
  }

  // -------------------- 4 通道 PBR 涂装分区标记 --------------------
  function tagZone(obj, zone = 'primary') {
    const z = ZONES.includes(zone) ? zone : 'primary';
    if (!obj) return obj;
    if (!obj.userData) obj.userData = {};
    obj.userData.paintZone = z;
    if (typeof obj.traverse === 'function') {
      obj.traverse((ch) => {
        if (ch.isMesh) {
          if (!ch.userData) ch.userData = {};
          if (!ch.userData.paintZone) ch.userData.paintZone = z;
        }
      });
    }
    return obj;
  }

  function resolveZoneMat(zone, M) {
    if (!M) return null;
    if (zone === 'primary') return M.gun || M.primary;
    if (zone === 'accent') return M.gun2 || M.accent || M.gun;
    if (zone === 'trim') return M.trim || M.gun2 || M.dark;
    return M.rawMetal || M.steel || M.dark;
  }

  // -------------------- 1. extrudeProfile：斜切倒角机匣 / 镂空护圈 / 指槽握把 / 抛壳窗 --------------------
  // pts: [[x, y], ...]（当 opts.sideProfile !== false 时，x 映射为武器向前 -Z，y 映射为 +Y）
  function extrudeProfile(pts, depth = 0.04, bevel = 0.0024, opts = {}) {
    if (!Array.isArray(pts) || pts.length < 3) {
      return applyPlanarUV(new THREE.BoxGeometry(depth, 0.04, 0.1), opts.uvScale || 2.6);
    }
    const shape = new THREE.Shape();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const px = Array.isArray(p) ? p[0] : p.x;
      const py = Array.isArray(p) ? p[1] : p.y;
      if (i === 0) shape.moveTo(px, py);
      else shape.lineTo(px, py);
    }
    shape.closePath();

    if (Array.isArray(opts.holes)) {
      for (const holePts of opts.holes) {
        if (!Array.isArray(holePts) || holePts.length < 3) continue;
        const hp = new THREE.Path();
        for (let i = 0; i < holePts.length; i++) {
          const p = holePts[i];
          const hx = Array.isArray(p) ? p[0] : p.x;
          const hy = Array.isArray(p) ? p[1] : p.y;
          if (i === 0) hp.moveTo(hx, hy);
          else hp.lineTo(hx, hy);
        }
        hp.closePath();
        shape.holes.push(hp);
      }
    }

    const bev = Math.max(0, Math.min(bevel || 0, depth * 0.42));
    const coreDepth = Math.max(0.001, depth - bev * 2);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: coreDepth,
      bevelEnabled: bev > 0.0001,
      bevelThickness: bev,
      bevelSize: opts.bevelSize != null ? opts.bevelSize : bev,
      bevelSegments: opts.bevelSegments != null ? opts.bevelSegments : 2,
      curveSegments: opts.curveSegments != null ? opts.curveSegments : 8,
    });
    g.translate(0, 0, -coreDepth * 0.5);
    if (opts.sideProfile !== false) {
      // 形状 +X -> 武器 -Z（枪口方向），挤压厚度 Z -> 武器宽度 X
      g.rotateY(opts.rotateY != null ? opts.rotateY : Math.PI * 0.5);
    } else if (opts.rotateY) {
      g.rotateY(opts.rotateY);
    }
    if (opts.rotateX) g.rotateX(opts.rotateX);
    if (opts.rotateZ) g.rotateZ(opts.rotateZ);
    g.computeVertexNormals();
    applyPlanarUV(g, opts.uvScale || 2.6, opts.uvAxis || 'side');
    return g;
  }

  // -------------------- 2. latheBarrel：散热凹槽重枪管 / 多室制退器 / 滚花消音器 / 阶梯镜筒 --------------------
  // segments: [[radius, zPos], ...] 或 [{ r, z }, ...]，沿武器 -Z 轴旋转成形
  function latheBarrel(segments, radialSegs = 16, opts = {}) {
    if (!Array.isArray(segments) || segments.length < 2) {
      const fallback = new THREE.CylinderGeometry(0.01, 0.01, 0.25, radialSegs);
      fallback.rotateX(Math.PI * 0.5);
      return fallback;
    }
    const v2 = [];
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const r = Math.max(0, Array.isArray(s) ? s[0] : s.r);
      const z = Array.isArray(s) ? s[1] : s.z;
      // LatheGeometry 绕 +Y 旋转；随后 rotateX(-PI/2) 将 +Y 映射到 -Z（枪口方向）
      v2.push(new THREE.Vector2(r, -z));
    }
    const segs = Math.max(8, radialSegs | 0);
    const g = new THREE.LatheGeometry(v2, segs);
    g.rotateX(-Math.PI * 0.5);

    // 可选重型枪管纵向散热凹槽（flutes）或滚花纹理（knurl）
    const flutes = opts.flutes | 0;
    const fluteDepth = opts.fluteDepth || 0.0014;
    const knurl = opts.knurl || 0;
    if (flutes > 0 || knurl > 0) {
      const pos = g.attributes.position;
      const zMin = opts.fluteMinZ != null ? opts.fluteMinZ : -Infinity;
      const zMax = opts.fluteMaxZ != null ? opts.fluteMaxZ : Infinity;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const rad = Math.hypot(x, y);
        if (rad < 0.0025 || z < zMin || z > zMax) continue;
        const ang = Math.atan2(y, x);
        let dr = 0;
        if (flutes > 0) {
          const wave = Math.cos(ang * flutes);
          if (wave > 0.2) dr -= (wave - 0.2) * fluteDepth;
        }
        if (knurl > 0) {
          dr += Math.sin(ang * 16 + z * 260) * Math.sin(ang * 16 - z * 260) * knurl * 0.0007;
        }
        if (dr !== 0) {
          const nr = Math.max(0.002, rad + dr) / rad;
          pos.setXY(i, x * nr, y * nr);
        }
      }
      pos.needsUpdate = true;
    }

    g.computeVertexNormals();
    applyPlanarUV(g, opts.uvScale || 2.8, 'side');
    return g;
  }

  // -------------------- 3. slottedHandguard：M-LOK 散热长孔护木 + 全长皮卡汀尼导轨齿 --------------------
  function slottedHandguard(len = 0.22, w = 0.048, h = 0.052, slots = 4, mats = {}, opts = {}) {
    const grp = new THREE.Group();
    const priMat = mats.primary || mats.gun || new THREE.MeshStandardMaterial({ color: 0x2b2f36, metalness: 0.72, roughness: 0.45 });
    const trimMat = mats.trim || mats.gun2 || priMat;
    const darkMat = mats.dark || mats.rawMetal || trimMat;

    // 切削八角/倒角护木本体（沿 Z 延伸，中心在原点）
    const ch = Math.min(w, h) * 0.22;
    const hw = w * 0.5, hh = h * 0.5;
    const octPts = [
      [-hw + ch, -hh], [hw - ch, -hh],
      [hw, -hh + ch], [hw, hh - ch],
      [hw - ch, hh], [-hw + ch, hh],
      [-hw, hh - ch], [-hw, -hh + ch],
    ];
    const bodyGeo = extrudeProfile(octPts, len, 0.0018, { sideProfile: false, uvScale: 2.8, uvAxis: 'tri' });
    const body = new THREE.Mesh(bodyGeo, priMat);
    tagZone(body, 'primary');
    grp.add(body);

    // 两侧 M-LOK 散热槽长孔（深色凹槽 + 金属加强框）
    const slotCount = Math.max(2, slots | 0);
    const usable = len * 0.78;
    const step = usable / slotCount;
    const slotLen = step * 0.64;
    const slotH = Math.min(h * 0.20, 0.0095);
    const slotGeoKey = `mlok_${slotLen.toFixed(4)}_${slotH.toFixed(4)}`;
    let slotGeo = GEO_CACHE[slotGeoKey];
    if (!slotGeo) {
      slotGeo = new THREE.BoxGeometry(0.0026, slotH, slotLen);
      slotGeo.userData.shared = true;
      GEO_CACHE[slotGeoKey] = slotGeo;
    }
    const zStart = -usable * 0.5 + step * 0.5;
    for (let i = 0; i < slotCount; i++) {
      const sz = zStart + i * step;
      for (const sx of [-1, 1]) {
        const sMesh = new THREE.Mesh(slotGeo, darkMat);
        sMesh.position.set(sx * (hw - 0.0005), 0.002, sz);
        tagZone(sMesh, 'rawMetal');
        grp.add(sMesh);
        if (opts.doubleRow) {
          const sLow = new THREE.Mesh(slotGeo, darkMat);
          sLow.position.set(sx * (hw - 0.0005), -hh * 0.44, sz);
          tagZone(sLow, 'rawMetal');
          grp.add(sLow);
        }
      }
    }

    // 顶部全长皮卡汀尼导轨底座与加工导轨齿
    const railW = Math.min(w * 0.46, 0.022);
    const railBase = new THREE.Mesh(new THREE.BoxGeometry(railW * 0.86, 0.0055, len * 0.96), trimMat);
    railBase.position.set(0, hh + 0.0028, 0);
    tagZone(railBase, 'trim');
    grp.add(railBase);

    const teeth = Math.max(4, Math.floor(len / 0.018));
    const tStep = (len * 0.92) / teeth;
    const toothGeoKey = `pic_${railW.toFixed(4)}_${(tStep * 0.54).toFixed(4)}`;
    let toothGeo = GEO_CACHE[toothGeoKey];
    if (!toothGeo) {
      toothGeo = new THREE.BoxGeometry(railW, 0.0042, tStep * 0.54);
      toothGeo.userData.shared = true;
      GEO_CACHE[toothGeoKey] = toothGeo;
    }
    for (let i = 0; i < teeth; i++) {
      const tz = -len * 0.46 + tStep * (i + 0.5);
      const tMesh = new THREE.Mesh(toothGeo, trimMat);
      tMesh.position.set(0, hh + 0.0068, tz);
      tagZone(tMesh, 'trim');
      grp.add(tMesh);
    }

    // 可选底部导轨
    if (opts.bottomRail) {
      const bRail = new THREE.Mesh(new THREE.BoxGeometry(railW * 0.82, 0.005, len * 0.72), trimMat);
      bRail.position.set(0, -hh - 0.0025, -len * 0.04);
      tagZone(bRail, 'trim');
      grp.add(bRail);
    }

    return grp;
  }

  // -------------------- 4. ribbedMag：加强筋弧形弹匣(含观弹窗) / AA-12 弹鼓 / 机枪弹链盒 --------------------
  function ribbedMag(curve, ribs = 4, win = false, mats = {}, opts = {}) {
    const grp = new THREE.Group();
    const magMat = mats.mag || mats.accent || mats.gun2 || new THREE.MeshStandardMaterial({ color: 0x35322e, metalness: 0.65, roughness: 0.48 });
    const trimMat = mats.trim || mats.dark || magMat;
    const brassMat = mats.brass || new THREE.MeshStandardMaterial({ color: 0xe2b454, metalness: 0.96, roughness: 0.24 });
    const style = (opts && opts.style) || 'curved';

    if (style === 'drum') {
      // 大容量圆盘旋转弹鼓（AA-12 / 重火力）
      const radius = (opts && opts.radius) || 0.072;
      const depth = (opts && opts.depth) || 0.054;
      const drumGeo = new THREE.CylinderGeometry(radius, radius, depth, 20);
      drumGeo.rotateX(Math.PI * 0.5);
      applyPlanarUV(drumGeo, 3.0);
      const drum = new THREE.Mesh(drumGeo, magMat);
      drum.position.set(0, -radius * 0.92, 0);
      tagZone(drum, 'accent');
      grp.add(drum);
      // 供弹颈
      const tower = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.056, depth * 0.92), trimMat);
      tower.position.set(0, -0.022, 0);
      tagZone(tower, 'trim');
      grp.add(tower);
      // 中心旋钮盖与辐射加强筋
      const hubGeo = new THREE.CylinderGeometry(radius * 0.34, radius * 0.38, depth + 0.012, 14);
      hubGeo.rotateX(Math.PI * 0.5);
      const hub = new THREE.Mesh(hubGeo, trimMat);
      hub.position.set(0, -radius * 0.92, 0);
      tagZone(hub, 'trim');
      grp.add(hub);
      const ribCount = Math.max(4, ribs | 0);
      const ribGeo = new THREE.BoxGeometry(0.006, radius * 0.85, depth + 0.005);
      for (let i = 0; i < ribCount; i++) {
        const ang = (i / ribCount) * Math.PI * 2;
        const rMesh = new THREE.Mesh(ribGeo, trimMat);
        rMesh.position.set(Math.sin(ang) * radius * 0.44, -radius * 0.92 + Math.cos(ang) * radius * 0.44, 0);
        rMesh.rotation.z = -ang;
        tagZone(rMesh, 'trim');
        grp.add(rMesh);
      }
      return grp;
    }

    if (style === 'box') {
      // 机枪盒式弹链箱（M249 / Negev）+ 外露黄铜弹链节
      const bw = (opts && opts.w) || 0.088;
      const bh = (opts && opts.h) || 0.125;
      const bd = (opts && opts.d) || 0.095;
      const boxGeo = new THREE.BoxGeometry(bw, bh, bd);
      applyPlanarUV(boxGeo, 2.6, 'tri');
      const box = new THREE.Mesh(boxGeo, magMat);
      box.position.set(0, -bh * 0.5, 0);
      tagZone(box, 'accent');
      grp.add(box);
      // 加强筋
      for (let i = 0; i < Math.max(2, ribs | 0); i++) {
        const ry = -bh * (0.22 + (i / Math.max(1, ribs - 1)) * 0.58);
        const rib = new THREE.Mesh(new THREE.BoxGeometry(bw + 0.005, 0.006, bd * 0.86), trimMat);
        rib.position.set(0, ry, 0);
        tagZone(rib, 'trim');
        grp.add(rib);
      }
      // 顶部供弹喉与外露黄铜弹链（独立子组 belt，供开火时高频抖动）
      const belt = new THREE.Group();
      belt.name = 'ammo_belt';
      const roundCount = (opts && opts.beltRounds) || 7;
      const roundGeo = new THREE.CylinderGeometry(0.0042, 0.0046, 0.036, 8);
      roundGeo.rotateX(Math.PI * 0.5);
      const linkGeo = new THREE.BoxGeometry(0.011, 0.005, 0.014);
      for (let i = 0; i < roundCount; i++) {
        const t = i / Math.max(1, roundCount - 1);
        const bx = -bw * 0.44 + t * (bw * 0.28);
        const by = -0.01 + Math.sin(t * Math.PI * 0.72) * 0.056;
        const bz = 0.006 - t * 0.012;
        const rd = new THREE.Mesh(roundGeo, brassMat);
        rd.position.set(bx, by, bz);
        rd.rotation.z = -0.35 + t * 0.65;
        tagZone(rd, 'rawMetal');
        belt.add(rd);
        const lk = new THREE.Mesh(linkGeo, trimMat);
        lk.position.set(bx, by, bz + 0.004);
        lk.rotation.z = rd.rotation.z;
        tagZone(lk, 'rawMetal');
        belt.add(lk);
      }
      grp.add(belt);
      grp.userData.belt = belt;
      return grp;
    }

    // 默认弧形加强筋弹匣（含可选透明观弹窗显示黄铜弹头）
    const cfg = curve || {};
    const n = cfg.n || 5;
    const segLen = cfg.segLen || 0.044;
    const w = cfg.w || 0.028;
    const d = cfg.d || 0.068;
    const step = cfg.step != null ? cfg.step : 0.10;
    let y = 0, z = 0, a = 0;
    for (let k = 0; k < n; k++) {
      const dy = -Math.cos(a), dz = -Math.sin(a);
      const cy = y + dy * segLen * 0.5, cz = z + dz * segLen * 0.5;
      const segGeo = new THREE.BoxGeometry(w, segLen * 1.07, d);
      applyPlanarUV(segGeo, 3.0);
      const segMesh = new THREE.Mesh(segGeo, magMat);
      segMesh.position.set(0, cy, cz);
      segMesh.rotation.x = a;
      tagZone(segMesh, 'accent');
      grp.add(segMesh);

      // 冲压横向加强筋
      if (ribs > 0 && k < Math.min(n, ribs)) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(w + 0.0032, 0.0045, d * 0.88), trimMat);
        rib.position.set(0, cy, cz);
        rib.rotation.x = a;
        tagZone(rib, 'trim');
        grp.add(rib);
      }
      // 透明余弹观察窗（在侧面嵌入黄铜弹药可见条）
      if (win && k >= 1 && k <= n - 2) {
        const slot = new THREE.Mesh(new THREE.BoxGeometry(w + 0.0022, segLen * 0.68, d * 0.22), brassMat);
        slot.position.set(0, cy, cz + d * 0.08);
        slot.rotation.x = a;
        tagZone(slot, 'rawMetal');
        grp.add(slot);
      }
      y += dy * segLen;
      z += dz * segLen;
      a += step;
    }
    // 弹匣底盖防滑垫板
    const pad = new THREE.Mesh(new THREE.BoxGeometry(w + 0.004, 0.011, d + 0.008), trimMat);
    pad.position.set(0, y - Math.cos(a) * 0.004, z - Math.sin(a) * 0.004);
    pad.rotation.x = a;
    tagZone(pad, 'trim');
    grp.add(pad);
    return grp;
  }

  // -------------------- 5. 枪侧 3D OLED StatTrak 实时击杀计数器 --------------------
  function drawStatTrakCanvas(ctx, w, h, kills) {
    ctx.fillStyle = '#070402';
    ctx.fillRect(0, 0, w, h);
    // 橙色微发光边框与扫描线
    ctx.strokeStyle = 'rgba(255,126,28,0.45)';
    ctx.lineWidth = 3;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.fillStyle = 'rgba(255,110,20,0.08)';
    for (let y = 6; y < h - 6; y += 6) ctx.fillRect(6, y, w - 12, 2);
    // 顶部微标题
    ctx.fillStyle = '#ff8a2a';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('STATTRAK', 10, 6);
    // 6 位橙色自发光数字（先画暗底 888888 拟真数码管，再亮起真实计数）
    const numStr = String(Math.min(999999, Math.max(0, Math.floor(kills || 0)))).padStart(6, '0');
    ctx.font = 'bold 46px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,90,12,0.16)';
    ctx.fillText('888888', w * 0.5, h * 0.62);
    ctx.fillStyle = '#ff7b18';
    ctx.fillText(numStr, w * 0.5, h * 0.62);
    ctx.fillStyle = '#ffd27a';
    ctx.fillText(numStr, w * 0.5, h * 0.61);
  }

  function buildStatTrak(kills = 0, opts = {}) {
    const grp = new THREE.Group();
    grp.name = 'stattrak_module';
    if (!_statTrakHousingMat) {
      _statTrakHousingMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.78, roughness: 0.42, envMapIntensity: 1.1 });
      _statTrakBezelMat = new THREE.MeshStandardMaterial({ color: 0x525864, metalness: 0.92, roughness: 0.28, envMapIntensity: 1.3 });
    }
    // 斜切护框主体（挂载在机匣左侧 -X 侧，屏幕朝向 -X/+Z 轻微倾角方便 1P 阅读）
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.019, 0.038), _statTrakHousingMat);
    tagZone(body, 'rawMetal');
    grp.add(body);
    // 上下斜护檐
    for (const sy of [-1, 1]) {
      const lip = new THREE.Mesh(new THREE.BoxGeometry(0.013, 0.0025, 0.040), _statTrakBezelMat);
      lip.position.set(-0.001, sy * 0.0092, 0);
      tagZone(lip, 'rawMetal');
      grp.add(lip);
    }
    // 6 位自发光 OLED 屏幕
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    const kVal = Math.max(0, Math.floor(Number(kills) || 0));
    drawStatTrakCanvas(ctx, 256, 96, kVal);
    const tex = new THREE.CanvasTexture(canvas);
    tex.encoding = THREE.sRGBEncoding;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.userData = Object.assign(tex.userData || {}, { owned: true });
    const scrMat = new THREE.MeshStandardMaterial({
      map: tex,
      emissive: 0xff8020,
      emissiveMap: tex,
      emissiveIntensity: 1.85,
      roughness: 0.16,
      metalness: 0.1,
    });
    scrMat.userData = Object.assign(scrMat.userData || {}, { owned: true });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.033, 0.014), scrMat);
    scr.position.set(-0.0060, 0, 0);
    scr.rotation.y = -Math.PI * 0.5;
    grp.add(scr);

    grp.userData.statTrak = { canvas, ctx, tex, lastKills: kVal, scrMat };
    grp.visible = kVal > 0 || !!opts.forceShow;
    return grp;
  }

  function updateStatTrak(obj, kills, forceShow = false) {
    if (!obj || !obj.userData || !obj.userData.statTrak) return;
    const st = obj.userData.statTrak;
    const kVal = Math.max(0, Math.floor(Number(kills) || 0));
    obj.visible = kVal > 0 || !!forceShow;
    if (st.lastKills === kVal) return;
    st.lastKills = kVal;
    drawStatTrakCanvas(st.ctx, st.canvas.width, st.canvas.height, kVal);
    st.tex.needsUpdate = true;
  }

  // -------------------- 6. 6 款 3D 战术挂件 + 2 自由度弹簧摆动物理 --------------------
  function getCharmMats() {
    if (_charmMats) return _charmMats;
    const S = (o) => new THREE.MeshStandardMaterial(Object.assign({ envMapIntensity: 1.35 }, o));
    _charmMats = {
      ring: S({ color: 0xd0d6de, metalness: 0.96, roughness: 0.22 }),
      gold: S({ color: 0xf4c848, metalness: 0.96, roughness: 0.18, envMapIntensity: 1.65 }),
      copper: S({ color: 0xd97434, metalness: 0.88, roughness: 0.28 }),
      dark: S({ color: 0x1e2128, metalness: 0.55, roughness: 0.52 }),
      solar: S({ color: 0x1450b8, emissive: 0x0a2e82, emissiveIntensity: 0.55, metalness: 0.72, roughness: 0.16 }),
      beacon: S({ color: 0xff6230, emissive: 0xff3b10, emissiveIntensity: 2.2, roughness: 0.2 }),
      holoCyan: S({ color: 0x48eeff, emissive: 0x18c4ff, emissiveIntensity: 1.2, metalness: 0.25, roughness: 0.12, transparent: true, opacity: 0.82 }),
      holoPip: S({ color: 0xffffff, emissive: 0x90ffff, emissiveIntensity: 2.4, roughness: 0.1 }),
      glass: S({ color: 0x8ef5c4, metalness: 0.1, roughness: 0.08, transparent: true, opacity: 0.42 }),
      venom: S({ color: 0x2cff62, emissive: 0x16ff48, emissiveIntensity: 2.4, roughness: 0.18 }),
      gemBlue: S({ color: 0x38c2ff, emissive: 0x1680ff, emissiveIntensity: 1.6, metalness: 0.2, roughness: 0.1 }),
      gemRed: S({ color: 0xff3c6a, emissive: 0xe61448, emissiveIntensity: 1.6, metalness: 0.2, roughness: 0.1 }),
      heGreen: S({ color: 0xd8a832, metalness: 0.92, roughness: 0.22 }),
    };
    return _charmMats;
  }

  function buildCharm(charmId) {
    if (!charmId || charmId === 'none' || !CHARM_IDS.includes(charmId)) return null;
    const M = getCharmMats();
    const pivot = new THREE.Group();
    pivot.name = 'charm_' + charmId;

    // 挂环锚点（原点位于扣环顶部中心，挂件沿 -Y 自然下垂）
    const loop = new THREE.Mesh(new THREE.TorusGeometry(0.0042, 0.0011, 8, 16), M.ring);
    loop.position.set(0, -0.002, 0);
    pivot.add(loop);
    const link = new THREE.Mesh(new THREE.CylinderGeometry(0.0014, 0.0014, 0.006, 8), M.ring);
    link.position.set(0, -0.008, 0);
    pivot.add(link);

    const body = new THREE.Group();
    body.position.set(0, -0.012, 0);
    pivot.add(body);

    if (charmId === 'charm_karambit') {
      // 微型金爪刀
      const fr = new THREE.Mesh(new THREE.TorusGeometry(0.0042, 0.0012, 6, 14), M.gold);
      fr.position.set(0, -0.002, 0);
      body.add(fr);
      const hdl = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.013, 0.0055), M.dark);
      hdl.position.set(0.001, -0.011, 0);
      hdl.rotation.z = 0.22;
      body.add(hdl);
      const bladePts = [[0, 0], [0.006, -0.005], [0.009, -0.014], [0.004, -0.022], [0.002, -0.014], [-0.002, -0.005]];
      const bg = extrudeProfile(bladePts, 0.0022, 0.0005, { sideProfile: false });
      const bMesh = new THREE.Mesh(bg, M.gold);
      bMesh.position.set(0.002, -0.016, 0);
      body.add(bMesh);
    } else if (charmId === 'charm_mars') {
      // 火星探测舱
      const pod = new THREE.Mesh(new THREE.OctahedronGeometry(0.0095, 0), M.copper);
      pod.position.set(0, -0.010, 0);
      body.add(pod);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.010, 0.0014, 6, 14), M.gold);
      ring.position.set(0, -0.010, 0);
      ring.rotation.x = Math.PI * 0.5;
      body.add(ring);
      for (const sx of [-1, 1]) {
        const wing = new THREE.Mesh(new THREE.BoxGeometry(0.013, 0.0065, 0.0014), M.solar);
        wing.position.set(sx * 0.0155, -0.010, 0);
        body.add(wing);
      }
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.0024, 8, 8), M.beacon);
      led.position.set(0, -0.0195, 0);
      body.add(led);
    } else if (charmId === 'charm_he') {
      // 黄金高爆雷
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0036, 0.006, 10), M.ring);
      fuse.position.set(0, -0.003, 0);
      body.add(fuse);
      const spoon = new THREE.Mesh(new THREE.BoxGeometry(0.0024, 0.015, 0.0032), M.ring);
      spoon.position.set(0.0072, -0.011, 0);
      spoon.rotation.z = -0.18;
      body.add(spoon);
      const frag = new THREE.Mesh(new THREE.SphereGeometry(0.0092, 10, 8), M.heGreen);
      frag.scale.set(0.95, 1.22, 0.95);
      frag.position.set(0, -0.0155, 0);
      body.add(frag);
      for (const gy of [-0.011, -0.0155, -0.020]) {
        const band = new THREE.Mesh(new THREE.TorusGeometry(0.0086, 0.0009, 6, 12), M.dark);
        band.rotation.x = Math.PI * 0.5;
        band.position.set(0, gy, 0);
        body.add(band);
      }
    } else if (charmId === 'charm_dice') {
      // 全息骰子
      const cube = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.016, 0.016), M.holoCyan);
      cube.position.set(0, -0.012, 0);
      cube.rotation.set(0.35, 0.52, 0.25);
      body.add(cube);
      const pipGeo = new THREE.SphereGeometry(0.0014, 6, 6);
      const pipOffsets = [
        [0, 0, 0.0082], [-0.004, 0.004, 0.0082], [0.004, -0.004, 0.0082],
        [0.0082, 0, 0], [0.0082, 0.004, 0.004], [0.0082, -0.004, -0.004],
        [-0.0082, 0, 0], [0, 0.0082, 0], [0, -0.0082, 0],
      ];
      for (const [px, py, pz] of pipOffsets) {
        const pip = new THREE.Mesh(pipGeo, M.holoPip);
        pip.position.set(px, py, pz);
        cube.add(pip);
      }
    } else if (charmId === 'charm_virus') {
      // 生化病毒瓶（发光翡翠双螺旋病毒核心）
      const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.0062, 0.0062, 0.0045, 12), M.ring);
      capTop.position.set(0, -0.003, 0);
      body.add(capTop);
      const capBot = new THREE.Mesh(new THREE.CylinderGeometry(0.0062, 0.0062, 0.0045, 12), M.ring);
      capBot.position.set(0, -0.025, 0);
      body.add(capBot);
      const vial = new THREE.Mesh(new THREE.CylinderGeometry(0.0056, 0.0056, 0.019, 12), M.glass);
      vial.position.set(0, -0.014, 0);
      body.add(vial);
      // 内部双螺旋发光生化珠
      const orbGeo = new THREE.SphereGeometry(0.0019, 8, 6);
      for (let i = 0; i < 6; i++) {
        const a = i * 1.05;
        const yy = -0.007 - i * 0.0028;
        const o1 = new THREE.Mesh(orbGeo, M.venom);
        o1.position.set(Math.cos(a) * 0.0026, yy, Math.sin(a) * 0.0026);
        body.add(o1);
        const o2 = new THREE.Mesh(orbGeo, M.venom);
        o2.position.set(-Math.cos(a) * 0.0026, yy, -Math.sin(a) * 0.0026);
        body.add(o2);
      }
    } else if (charmId === 'charm_crown') {
      // 统帅皇冠
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0095, 0.0085, 0.006, 14), M.gold);
      band.position.set(0, -0.016, 0);
      body.add(band);
      const spikeGeo = new THREE.ConeGeometry(0.0030, 0.009, 6);
      const gemGeo = new THREE.OctahedronGeometry(0.0022, 0);
      for (let i = 0; i < 5; i++) {
        const ang = (i / 5) * Math.PI * 2;
        const sx = Math.cos(ang) * 0.0078, sz = Math.sin(ang) * 0.0078;
        const sp = new THREE.Mesh(spikeGeo, M.gold);
        sp.position.set(sx, -0.009, sz);
        body.add(sp);
        const gem = new THREE.Mesh(gemGeo, (i & 1) ? M.gemBlue : M.gemRed);
        gem.position.set(Math.cos(ang) * 0.0096, -0.016, Math.sin(ang) * 0.0096);
        body.add(gem);
      }
      const topOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.0032, 0), M.gemBlue);
      topOrb.position.set(0, -0.006, 0);
      body.add(topOrb);
    }

    pivot.userData.charmId = charmId;
    pivot.userData.charmPhys = { rx: 0, rz: 0, ry: 0, vx: 0, vz: 0, vy: 0 };
    return pivot;
  }

  // 2 自由度阻尼弹簧挂件物理更新（响应奔跑、急停、跳跃落地、甩枪角速度与后坐力）
  function updateCharmPhysics(charmPivot, dt, velX = 0, velY = 0, velZ = 0, yawVel = 0, pitchVel = 0) {
    if (!charmPivot || !charmPivot.userData) return;
    if (!charmPivot.userData.charmPhys) {
      charmPivot.userData.charmPhys = { rx: 0, rz: 0, ry: 0, vx: 0, vz: 0, vy: 0 };
    }
    const p = charmPivot.userData.charmPhys;
    const stepDt = Math.min(Math.max(dt || 0.016, 0.001), 0.05);
    const subSteps = stepDt > 0.02 ? 2 : 1;
    const h = stepDt / subSteps;
    // 刚度 k 与阻尼 c 调校为紧凑金属挂件自然清脆摆动
    const k = 115.0;
    const c = 8.4;
    const ky = 28.0;
    const cy = 5.2;

    const fx = clamp((velZ || 0) * 1.9 + (pitchVel || 0) * 1.4, -22, 22);
    const fz = clamp(-(velX || 0) * 2.1 - (yawVel || 0) * 1.7 + (velY || 0) * 0.45, -24, 24);
    const fy = clamp((yawVel || 0) * 2.2, -16, 16);

    for (let s = 0; s < subSteps; s++) {
      const ax = -k * p.rx - c * p.vx + fx;
      const az = -k * p.rz - c * p.vz + fz;
      const ay = -ky * p.ry - cy * p.vy + fy;
      p.vx += ax * h;
      p.vz += az * h;
      p.vy += ay * h;
      p.rx = clamp(p.rx + p.vx * h, -0.95, 0.95);
      p.rz = clamp(p.rz + p.vz * h, -1.05, 1.05);
      p.ry = clamp(p.ry + p.vy * h, -1.2, 1.2);
    }

    charmPivot.rotation.set(p.rx, p.ry, p.rz);
  }

  return {
    ZONES,
    CHARM_IDS,
    applyPlanarUV,
    projectWeaponUVs,
    sculptGrip,
    sculptRail,
    addMuzzleCrown,
    addReceiverDetails,
    tagZone,
    resolveZoneMat,
    extrudeProfile,
    latheBarrel,
    slottedHandguard,
    ribbedMag,
    buildStatTrak,
    updateStatTrak,
    buildCharm,
    updateCharmPhysics,
  };
})();
