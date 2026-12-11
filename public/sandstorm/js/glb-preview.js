'use strict';
// ======================================================================
//  glb-preview.js —— Sandstorm v5.0 全量 3D 资产总览对比工作台
//  · 完全外部同源脚本，严格遵守 script-src 'self' CSP（零内联脚本）
//  · 支持全部 27 款武器 / CT & T 12 骨 3P 人物动画 / 1P 战术手臂手套 / 21 款皮肤（含 Flow PBR 与动态 Shader）
//  · 保留外部 Tripo / Meshy / Hunyuan3D / Blender .glb 本地拖拽试装与校准
// ======================================================================
(() => {
  const $ = (id) => document.getElementById(id);

  const PROMPT_TEMPLATE = [
    'Ultra-crisp 3D game asset production orthographic turnaround concept sheet of a realistic tactical weapon for a modern competitive FPS.',
    'Clean neutral dark-slate engineering blueprint studio background (#1c2129) with subtle technical grid lines.',
    'Include: (1) Exact 90-degree flat orthographic LEFT SIDE PROFILE pointing left, (2) RIGHT SIDE PROFILE showing bolt carrier and safety selector, (3) TOP-DOWN orthographic view, (4) Detached modular 3D rig parts: magazine and bolt carrier assembly.',
    'Flat even studio diffuse lighting, zero cast shadows, sharp mechanical edges, ideal for Image-to-3D reconstruction (Tripo / Meshy / Hunyuan3D) and PBR texture baking. 16:9 widescreen.',
  ].join(' ');

  const WEAPON_GROUPS = [
    { id: 'rifle',   label: '突击步枪 (7)',     items: ['ak47', 'm4a4', 'm4a1s', 'aug', 'sg553', 'galil', 'famas'] },
    { id: 'sniper',  label: '狙击步枪 (2)',     items: ['awp', 'ssg08'] },
    { id: 'smg',     label: '微冲 / 霰弹 (4)',  items: ['p90', 'mp9', 'nova', 'xm1014'] },
    { id: 'pistol',  label: '手枪 (4)',         items: ['deagle', 'usp', 'p250', 'glock'] },
    { id: 'melee',   label: '近战 / 特战 (4)',  items: ['butterfly', 'karambit', 'knife', 'zeus'] },
    { id: 'utility', label: '投掷物 / C4 (6)',  items: ['he', 'flash', 'smoke', 'molotov', 'decoy', 'c4'] },
  ];
  const ALL_WEAPONS = WEAPON_GROUPS.flatMap((g) => g.items);

  const state = {
    domain: 'weapon',       // 'weapon' | 'character' | 'arms'
    view: 'split',          // 'split' | 'glb' | 'proc' | 'fp'
    weaponId: 'ak47',
    weaponCat: 'all',
    skinId: 'default',
    charTeam: 'CT',
    charAnim: 'idle',       // 'idle' | 'run' | 'crouch' | 'aim'
    charWeapon: 'm4a4',
    armsTeam: 'CT',
    armsLayout: 'exploded', // 'exploded' | 'rigged'
    armsLeftHand: false,
    wireframe: false,
    showRig: true,
    autoSpin: true,
    yaw: 1.12,
    pitch: 0.14,
    zoom: 1.0,
    dragging: false,
    lx: 0,
    ly: 0,
    inspectT: 0,
    t: 0,
    // 武器动画状态
    recoil: 0,
    recoilV: 0,
    boltBack: 0,
    slideBack: 0,
    pumpT: -1,
    sniperBoltT: -1,
    flashT: 0,
    reloadT: -1,
    bflyT: -1,
    bflyMode: 'draw',
    kbSpinT: -1,
    pinT: -1,
    zeusPulseT: 0,
    // 外部自定义 GLB 调整参数
    customName: null,
    customParsed: null,
    tuneScale: 1.0,
    tuneRotY: 0,
    tuneOffZ: 0,
  };

  let renderer, scene, camera, pmremGen, envRT, gridHelper;
  let stageRoot, procPivot, glbPivot;
  let procHandle = null, glbHandle = null;
  let procOriginPos = null, glbOriginPos = null;
  let procHumanoid = null, glbHumanoid = null;
  let skelHelper = null;
  let gizmoGroup = null;
  let flashMeshGLB = null, flashMeshProc = null;
  const rigMarkers = [];
  const labelEls = { proc: null, glb: null, rigs: [] };

  function setStatus(msg) {
    const el = $('liveStatus');
    if (el) el.textContent = msg;
  }

  function formatKB(bytes) {
    if (!bytes) return '0 KB';
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
    return (bytes / 1024).toFixed(1) + ' KB';
  }

  function weaponLabel(id) {
    if (typeof WEAPONS !== 'undefined' && WEAPONS[id]) return WEAPONS[id].name;
    const reg = GLTFWeapons.REGISTRY[id];
    return (reg && reg.label) || id.toUpperCase();
  }

  function measureMesh(root) {
    let vertices = 0, triangles = 0, drawCalls = 0;
    const mats = new Set(), texs = new Set();
    if (!root) return { vertices: 0, triangles: 0, drawCalls: 0, materials: 0, textures: 0 };
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      drawCalls++;
      const pos = o.geometry.attributes && o.geometry.attributes.position;
      if (pos) vertices += pos.count;
      if (o.geometry.index) triangles += Math.round(o.geometry.index.count / 3);
      else if (pos) triangles += Math.round(pos.count / 3);
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) {
        if (!m) continue;
        mats.add(m);
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
          if (m[k]) texs.add(m[k]);
        }
      }
    });
    return { vertices, triangles, drawCalls, materials: mats.size, textures: texs.size };
  }

  function bakeStudioEnv() {
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x131722);
    const addPanel = (w, h, col, x, y, z, rx, ry) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide }),
      );
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, 0);
      envScene.add(m);
    };
    addPanel(14, 14, new THREE.Color(2.5, 2.4, 2.25), 0, 6.2, 1.0, Math.PI / 2, 0);
    addPanel(10, 6, new THREE.Color(1.1, 1.85, 2.65), -6.5, 2.2, -2.5, 0, Math.PI / 2.2);
    addPanel(9, 5, new THREE.Color(2.3, 1.8, 1.25), 6.2, 2.0, 2.5, 0, -Math.PI / 2.2);
    addPanel(14, 14, new THREE.Color(0.28, 0.31, 0.40), 0, -5.0, 0, -Math.PI / 2, 0);
    pmremGen = new THREE.PMREMGenerator(renderer);
    pmremGen.compileEquirectangularShader();
    envRT = pmremGen.fromScene(envScene, 0.035);
    scene.environment = envRT.texture;
  }

  function makeFlashSprite() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 2, 64, 64, 62);
    grd.addColorStop(0, 'rgba(255,255,230,1)');
    grd.addColorStop(0.28, 'rgba(255,195,95,0.92)');
    grd.addColorStop(0.62, 'rgba(255,110,24,0.38)');
    grd.addColorStop(1, 'rgba(255,60,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    const grp = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color(3.6, 2.6, 1.5),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const p1 = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.16), mat);
    const p2 = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.10), mat);
    p2.rotation.y = Math.PI / 2;
    p2.position.z = -0.09;
    const p3 = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.10), mat);
    p3.rotation.order = 'ZYX';
    p3.rotation.set(0, Math.PI / 2, Math.PI / 2);
    p3.position.z = -0.09;
    grp.add(p1, p2, p3);
    grp.visible = false;
    return grp;
  }

  function applyWireframe(root, on) {
    if (!root) return;
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) {
        if ('wireframe' in m) m.wireframe = on;
      }
    });
  }

  function clearPivot(pivot) {
    while (pivot.children.length) {
      const ch = pivot.children[0];
      pivot.remove(ch);
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(ch);
    }
  }

  function clearGizmos() {
    if (gizmoGroup && gizmoGroup.parent) gizmoGroup.parent.remove(gizmoGroup);
    gizmoGroup = null;
    if (skelHelper && skelHelper.parent) skelHelper.parent.remove(skelHelper);
    skelHelper = null;
    rigMarkers.length = 0;
    labelEls.rigs.forEach((el) => el.remove());
    labelEls.rigs.length = 0;
  }

  function addGizmoMarker(parent, anchor, key, color, extraClass = '') {
    if (!anchor) return;
    const dotGeo = new THREE.SphereGeometry(state.domain === 'character' ? 0.018 : 0.008, 10, 10);
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false });
    const sph = new THREE.Mesh(dotGeo, mat);
    sph.renderOrder = 20;
    const v = new THREE.Vector3();
    anchor.updateMatrixWorld(true);
    parent.updateMatrixWorld(true);
    anchor.getWorldPosition(v);
    parent.worldToLocal(v);
    sph.position.copy(v);
    gizmoGroup.add(sph);
    rigMarkers.push({ key, anchor, sph, parent });

    const tag = document.createElement('div');
    tag.className = 'rig-tag' + (extraClass ? ' ' + extraClass : '');
    tag.textContent = key;
    $('stageLabels').appendChild(tag);
    labelEls.rigs.push(tag);
  }

  function rebuildRigGizmos() {
    clearGizmos();
    if (state.domain === 'weapon' && glbHandle) {
      gizmoGroup = new THREE.Group();
      glbHandle.group.add(gizmoGroup);
      const defs = [
        { key: 'Muzzle', obj: glbHandle.muzzle, col: 0xff6b3d },
        { key: 'Eject', obj: glbHandle.eject, col: 0xffd24d },
        { key: 'Mag', obj: glbHandle.mag, col: 0x5be397 },
        { key: 'Bolt', obj: glbHandle.bolt, col: 0x6eb8ff },
        { key: 'Slide', obj: glbHandle.slide, col: 0x6eb8ff },
        { key: 'Pump', obj: glbHandle.pump, col: 0x6eb8ff },
        { key: 'BflyPiv', obj: glbHandle.bfly && glbHandle.bfly.piv, col: 0xff80d4 },
        { key: 'Karambit', obj: glbHandle.karambit, col: 0xff80d4 },
        { key: 'Pin', obj: glbHandle.pin, col: 0xffe066 },
        { key: 'Flame', obj: glbHandle.flame, col: 0xff6e24 },
        { key: 'Charge', obj: glbHandle.charge, col: 0x26ecff },
        { key: 'Spark', obj: glbHandle.spark, col: 0x9cf8ff },
      ];
      for (const d of defs) {
        if (!d.obj) continue;
        // 避免近战/手雷在原点展示无效 Eject 标签
        if (d.key === 'Eject' && d.obj.position.lengthSq() < 1e-6) continue;
        addGizmoMarker(glbHandle.group, d.obj, d.key, d.col);
      }
      gizmoGroup.visible = state.showRig && glbPivot.visible;
    } else if (state.domain === 'character' && (glbHumanoid || procHumanoid)) {
      const target = glbHumanoid || procHumanoid;
      gizmoGroup = new THREE.Group();
      target.root.add(gizmoGroup);
      skelHelper = new THREE.SkeletonHelper(target.hips);
      if (skelHelper.material) {
        skelHelper.material.depthTest = false;
        skelHelper.material.transparent = true;
        skelHelper.material.opacity = 0.85;
      }
      skelHelper.renderOrder = 18;
      scene.add(skelHelper);
      for (const bn of GLTFCharacters.BONE_NAMES) {
        const bone = target[bn];
        if (bone) addGizmoMarker(target.root, bone, bn, bn === 'head' ? 0xff7060 : 0x6eb8ff, 'bone');
      }
      gizmoGroup.visible = state.showRig;
      skelHelper.visible = state.showRig;
    } else if (state.domain === 'arms' && glbPivot.children.length) {
      const grp = glbPivot.children[0];
      if (grp && grp.userData && grp.userData.armAnchors) {
        gizmoGroup = new THREE.Group();
        grp.add(gizmoGroup);
        for (const [k, obj] of Object.entries(grp.userData.armAnchors)) {
          addGizmoMarker(grp, obj, k, 0x5be397);
        }
        gizmoGroup.visible = state.showRig && glbPivot.visible;
      }
    }
  }

  // 构建 1P 手臂原版程序化对照模型（复用 ViewModel 尺寸与逻辑，不依赖完整 Engine）
  function buildProceduralArmsGroup(team, layout, leftHand) {
    const M = Models.mats();
    const slMat = team === 'T' ? M.sleeveT : M.sleeveCT;
    const gloveMat = M.glove;

    const sleevePts = [
      new THREE.Vector2(0.0, -0.166), new THREE.Vector2(0.026, -0.162), new THREE.Vector2(0.042, -0.145),
      new THREE.Vector2(0.045, -0.105), new THREE.Vector2(0.042, -0.025), new THREE.Vector2(0.036, 0.065),
      new THREE.Vector2(0.033, 0.112), new THREE.Vector2(0.0355, 0.122), new THREE.Vector2(0.035, 0.144),
      new THREE.Vector2(0.031, 0.156), new THREE.Vector2(0.018, 0.164), new THREE.Vector2(0.0, 0.166),
    ];
    const slGeo = new THREE.LatheGeometry(sleevePts, 18);
    slGeo.computeVertexNormals();
    const sleeve = new THREE.Mesh(slGeo, slMat);

    const buildFist = (side) => {
      const items = [];
      const tmp = new THREE.Object3D();
      const addBox = (w, h, d, r, x, y, z, rx = 0, ry = 0) => {
        tmp.position.set(x, y, z); tmp.rotation.set(rx, ry, 0); tmp.scale.set(1, 1, 1); tmp.updateMatrix();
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
      return new THREE.Mesh(Models.mergeGeos(items), gloveMat);
    };

    const buildSupport = (side) => {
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
        addBox(0.021, i === 3 ? 0.044 : 0.052, 0.0185, 0.0075, 0.035 * side, 0.001, z, 0, 0, 0.12 * side);
      }
      addBox(0.022, 0.046, 0.064, 0.009, -0.034 * side, 0.004, 0.008, -0.12, 0, -0.14 * side);
      return new THREE.Mesh(Models.mergeGeos(items), gloveMat);
    };

    return layoutArmsParts({
      sleeve,
      fistR: buildFist(1),
      fistL: buildFist(-1),
      supportR: buildSupport(1),
      supportL: buildSupport(-1),
    }, layout, leftHand, false);
  }

  function layoutArmsParts(parts, layout, leftHand, useGLBWeapon) {
    const grp = new THREE.Group();
    const anchors = {};
    if (layout === 'exploded') {
      // 五部件横向展示台：Sleeve 水平展示 + FistR/FistL + SupportR/SupportL
      parts.sleeve.rotation.z = Math.PI / 2;
      parts.sleeve.position.set(-0.24, 0, 0);
      parts.fistR.position.set(0.02, 0.02, 0.06);
      parts.fistL.position.set(0.02, 0.02, -0.09);
      parts.supportR.position.set(0.22, 0.01, 0.06);
      parts.supportL.position.set(0.22, 0.01, -0.09);
      grp.add(parts.sleeve, parts.fistR, parts.fistL, parts.supportR, parts.supportL);
      anchors.Sleeve = parts.sleeve;
      anchors.FistR = parts.fistR;
      anchors.FistL = parts.fistL;
      anchors.SupportR = parts.supportR;
      anchors.SupportL = parts.supportL;
    } else {
      // 持枪组装预览：双臂 + 握拳 + 辅手 + 标志性步枪
      const sx = leftHand ? -1 : 1;
      const w = useGLBWeapon && GLTFWeapons.isReady('m4a4')
        ? GLTFWeapons.instantiate('m4a4', state.skinId, true)
        : Models.weapon('m4a4', state.skinId, { procedural: !useGLBWeapon });
      grp.add(w.group);
      const fist = leftHand ? parts.fistL : parts.fistR;
      const sup = leftHand ? parts.supportL : parts.supportR;
      const slR = parts.sleeve;
      const slL = parts.sleeve.clone(true);

      fist.position.copy(w.grip);
      sup.position.copy(w.guard);

      const placeTube = (mesh, a, b) => {
        const d = new THREE.Vector3().subVectors(b, a);
        const L = Math.max(0.05, d.length());
        mesh.position.copy(a).addScaledVector(d, 0.5);
        mesh.quaternion.setFromUnitVectors(UP, d.normalize());
        mesh.scale.set(1, L / 0.332, 1);
      };
      const wristR = w.grip.clone().add(new THREE.Vector3(0.01 * sx, -0.02, 0.05));
      const elbowR = new THREE.Vector3(0.14 * sx, -0.18, 0.28);
      placeTube(slR, elbowR, wristR);

      const wristL = w.guard.clone().add(new THREE.Vector3(-0.01 * sx, -0.025, 0.045));
      const elbowL = w.guard.clone().add(new THREE.Vector3(-0.15 * sx, -0.19, 0.25));
      placeTube(slL, elbowL, wristL);

      grp.add(slR, slL, fist, sup);
      anchors.SleeveR = slR;
      anchors.SleeveL = slL;
      anchors.GripHand = fist;
      anchors.SupportHand = sup;
    }
    grp.userData.armAnchors = anchors;
    return grp;
  }

  function refreshMetrics() {
    const p = measureMesh(procPivot);
    const pills = $('rigPills');
    $('mProcTris').textContent = p.triangles.toLocaleString();
    $('mProcVerts').textContent = p.vertices.toLocaleString();
    $('mProcDc').textContent = String(p.drawCalls);
    $('mProcMat').textContent = `${p.materials} 材质 / 程序化`;

    if (state.domain === 'weapon') {
      const g = state.customParsed
        ? state.customParsed.stats
        : (GLTFWeapons.getStats(state.weaponId) || measureMesh(glbHandle ? glbHandle.group : null));
      const liveG = measureMesh(glbPivot);
      $('mGlbTris').textContent = (g.triangles || liveG.triangles || 0).toLocaleString();
      $('mGlbVerts').textContent = (g.vertices || liveG.vertices || 0).toLocaleString();
      $('mGlbDc').textContent = String(g.drawCalls || liveG.drawCalls || 0);
      const texLabel = state.customParsed && g.embeddedTextures > 0
        ? `${liveG.materials || g.materials || 0} 材质 / ${g.embeddedTextures} 内嵌图`
        : `${liveG.materials || g.materials || 0} 材质 / ${liveG.textures || 0} Flow 贴图`;
      $('mGlbMat').textContent = texLabel;
      $('mGlbSize').textContent = formatKB(g.fileBytes || 0);

      const rb = (g && g.rigBound) || {};
      const allRigNames = [
        ['Mag', rb.mag],
        ['Bolt', rb.bolt],
        ['Slide', rb.slide],
        ['Pump', rb.pump],
        ['Muzzle', rb.muzzle],
        ['Eject', rb.eject],
        ['Bfly', rb.bfly],
        ['Karambit', rb.karambit],
        ['Pin', rb.pin],
        ['Flame', rb.flame],
        ['Charge', rb.charge],
        ['Spark', rb.spark],
      ];
      const shown = allRigNames.filter(([k, ok]) => ok || ['Mag', 'Bolt', 'Muzzle', 'Eject'].includes(k));
      pills.innerHTML = shown.map(([k, ok]) =>
        `<span class="rig-pill${ok ? ' bound' : ''}">${ok ? '✓' : '·'} ${k}</span>`,
      ).join('');
    } else if (state.domain === 'character') {
      const g = GLTFCharacters.getCharStats(state.charTeam) || measureMesh(glbPivot);
      const liveG = measureMesh(glbPivot);
      $('mGlbTris').textContent = (g.triangles || liveG.triangles || 0).toLocaleString();
      $('mGlbVerts').textContent = (g.vertices || liveG.vertices || 0).toLocaleString();
      $('mGlbDc').textContent = String(g.drawCalls || liveG.drawCalls || 0);
      $('mGlbMat').textContent = `${liveG.materials || g.materials || 0} 材质 / ${liveG.textures || 0} Flow 贴图`;
      $('mGlbSize').textContent = formatKB(g.fileBytes || 0);

      const boundSet = new Set((g && g.boneNames) || []);
      pills.innerHTML = GLTFCharacters.BONE_NAMES.map((bn) => {
        const ok = boundSet.has(bn);
        return `<span class="rig-pill${ok ? ' bound' : ''}">${ok ? '✓' : '·'} ${bn}</span>`;
      }).join('');
    } else {
      const g = GLTFCharacters.getArmsStats(state.armsTeam) || measureMesh(glbPivot);
      const liveG = measureMesh(glbPivot);
      $('mGlbTris').textContent = (g.triangles || liveG.triangles || 0).toLocaleString();
      $('mGlbVerts').textContent = (g.vertices || liveG.vertices || 0).toLocaleString();
      $('mGlbDc').textContent = String(g.drawCalls || liveG.drawCalls || 0);
      $('mGlbMat').textContent = `${liveG.materials || g.materials || 0} 材质 / ${liveG.textures || 0} Flow 贴图`;
      $('mGlbSize').textContent = formatKB(g.fileBytes || 0);

      const pb = (g && g.partsBound) || {};
      pills.innerHTML = ['Sleeve', 'FistR', 'FistL', 'SupportR', 'SupportL'].map((k) =>
        `<span class="rig-pill${pb[k] ? ' bound' : ''}">${pb[k] ? '✓' : '·'} ${k}</span>`,
      ).join('');
    }
  }

  function updateWeaponActionLabels() {
    const id = state.weaponId;
    const pBtn = $('btnPrimaryAnim');
    const sBtn = $('btnSecondaryAnim');
    if (!pBtn || !sBtn) return;
    if (id === 'butterfly') {
      pBtn.textContent = '甩刀展开动画 (Bfly)';
      sBtn.textContent = '花式滚转检视';
    } else if (id === 'karambit') {
      pBtn.textContent = '指环高速转刀';
      sBtn.textContent = '双圈检视旋转';
    } else if (id === 'zeus') {
      pBtn.textContent = '高压电弧放电 (Spark)';
      sBtn.textContent = '充能灯脉动';
    } else if (id === 'molotov') {
      pBtn.textContent = '晃动燃烧火苗 (Flame)';
      sBtn.textContent = '投掷倾角预览';
    } else if (id === 'c4') {
      pBtn.textContent = '安放 / 屏幕脉冲测试 (C4)';
      sBtn.textContent = '复位 C4 姿态';
    } else if (id === 'he' || id === 'flash' || id === 'smoke' || id === 'decoy') {
      pBtn.textContent = '拔拉环测试 (Pin)';
      sBtn.textContent = '复位拉环';
    } else if (id === 'nova') {
      pBtn.textContent = '开火 + 拉泵护木 (Pump)';
      sBtn.textContent = '装填倾角';
    } else if (id === 'awp' || id === 'ssg08') {
      pBtn.textContent = '开火 + 旋转拉栓 (Bolt)';
      sBtn.textContent = '换弹（拔插弹匣）';
    } else if (id === 'deagle' || id === 'usp' || id === 'p250' || id === 'glock') {
      pBtn.textContent = '开火 + 套筒后座 (Slide)';
      sBtn.textContent = '换弹（拔插弹匣）';
    } else {
      pBtn.textContent = '开火测试（拉栓 + 枪口焰）';
      sBtn.textContent = '换弹测试（拔插弹匣）';
    }
  }

  function resetAnimStates() {
    state.recoil = 0; state.recoilV = 0; state.boltBack = 0; state.slideBack = 0;
    state.pumpT = -1; state.sniperBoltT = -1; state.flashT = 0; state.reloadT = -1;
    state.bflyT = -1; state.kbSpinT = -1; state.pinT = -1; state.zeusPulseT = 0;
  }

  function rebuildWeaponStage() {
    procHandle = Models.weapon(state.weaponId, state.skinId, { procedural: true });
    procHandle.group.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
    saveWeaponBases(procHandle);
    const pBox = new THREE.Box3().setFromObject(procHandle.group);
    const pCenter = pBox.getCenter(new THREE.Vector3());
    procOriginPos = pCenter.clone().negate();
    flashMeshProc = makeFlashSprite();
    flashMeshProc.position.copy(procHandle.muzzle.position);
    procHandle.group.add(flashMeshProc);
    procHandle.group.position.copy(procOriginPos);
    procPivot.add(procHandle.group);

    if (state.customParsed) {
      state.customParsed.entry.cfg.scale = state.tuneScale;
      state.customParsed.entry.cfg.rotation = [0, (state.tuneRotY * Math.PI) / 180, 0];
      state.customParsed.entry.cfg.offset = [0, 0, state.tuneOffZ];
      glbHandle = state.customParsed.instantiate(state.skinId);
    } else {
      glbHandle = GLTFWeapons.instantiate(state.weaponId, state.skinId, true);
    }

    if (glbHandle) {
      glbHandle.group.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
      saveWeaponBases(glbHandle);
      const gBox = new THREE.Box3().setFromObject(glbHandle.group);
      const gCenter = gBox.getCenter(new THREE.Vector3());
      glbOriginPos = gCenter.clone().negate();
      flashMeshGLB = makeFlashSprite();
      flashMeshGLB.position.copy(glbHandle.muzzle.position);
      glbHandle.group.add(flashMeshGLB);
      glbHandle.group.position.copy(glbOriginPos);
      glbPivot.add(glbHandle.group);
    }
    updateWeaponActionLabels();
  }

  function saveWeaponBases(h) {
    if (!h) return;
    if (h.mag) h.magBase = h.mag.position.clone();
    if (h.bolt) { h.boltBase = h.bolt.position.clone(); h.boltRot = h.bolt.rotation.clone(); }
    if (h.slide) h.slideBase = h.slide.position.clone();
    if (h.pump) h.pumpBase = h.pump.position.clone();
    if (h.pin) h.pinBase = h.pin.position.clone();
    if (h.flame) { h.flameBase = h.flame.position.clone(); h.flameRot = h.flame.rotation.clone(); }
    if (h.karambit) h.kbRot = h.karambit.rotation.clone();
  }

  function rebuildCharacterStage() {
    procHumanoid = new Models.Humanoid(state.charTeam, { procedural: true });
    if (state.charWeapon) procHumanoid.setWeapon(state.charWeapon, state.skinId);
    procHumanoid.root.position.set(0, -0.92, 0);
    procPivot.add(procHumanoid.root);

    if (GLTFCharacters.isReady(state.charTeam)) {
      glbHumanoid = new Models.Humanoid(state.charTeam, { forceGLB: true });
      if (state.charWeapon) glbHumanoid.setWeapon(state.charWeapon, state.skinId);
      glbHumanoid.root.position.set(0, -0.92, 0);
      glbPivot.add(glbHumanoid.root);
    } else {
      glbHumanoid = null;
    }
  }

  function rebuildArmsStage() {
    const procGrp = buildProceduralArmsGroup(state.armsTeam, state.armsLayout, state.armsLeftHand);
    const pBox = new THREE.Box3().setFromObject(procGrp);
    procGrp.position.sub(pBox.getCenter(new THREE.Vector3()));
    procPivot.add(procGrp);

    const glbArms = GLTFCharacters.getArms(state.armsTeam, true);
    if (glbArms) {
      const glbGrp = layoutArmsParts(glbArms, state.armsLayout, state.armsLeftHand, true);
      const gBox = new THREE.Box3().setFromObject(glbGrp);
      glbGrp.position.sub(gBox.getCenter(new THREE.Vector3()));
      glbPivot.add(glbGrp);
    }
  }

  function rebuildStage() {
    clearGizmos();
    clearPivot(procPivot);
    clearPivot(glbPivot);
    procHandle = null; glbHandle = null;
    procHumanoid = null; glbHumanoid = null;
    flashMeshProc = null; flashMeshGLB = null;
    resetAnimStates();

    if (state.domain === 'weapon') {
      rebuildWeaponStage();
    } else if (state.domain === 'character') {
      rebuildCharacterStage();
    } else {
      rebuildArmsStage();
    }

    applyWireframe(procPivot, state.wireframe);
    applyWireframe(glbPivot, state.wireframe);
    applyViewLayout();
    rebuildRigGizmos();
    refreshMetrics();
    refreshWeaponGridLoadedDots();
  }

  function applyViewLayout() {
    const isSplit = state.view === 'split';
    const isFP = state.view === 'fp' && state.domain === 'weapon';
    procPivot.visible = state.view === 'split' || state.view === 'proc';
    glbPivot.visible = state.view !== 'proc';

    if (gridHelper) {
      gridHelper.position.y = state.domain === 'character' ? -0.92 : -0.34;
    }

    if (state.domain === 'character') {
      procPivot.rotation.set(0, 0, 0);
      glbPivot.rotation.set(0, 0, 0);
      if (isSplit) {
        procPivot.position.set(-0.56, 0, 0);
        glbPivot.position.set(0.56, 0, 0);
      } else {
        procPivot.position.set(0, 0, 0);
        glbPivot.position.set(0, 0, 0);
      }
    } else if (state.domain === 'arms') {
      procPivot.rotation.set(0, 0, 0);
      glbPivot.rotation.set(0, 0, 0);
      if (isSplit) {
        procPivot.position.set(0, 0.21, 0);
        glbPivot.position.set(0, -0.17, 0);
      } else {
        procPivot.position.set(0, 0, 0);
        glbPivot.position.set(0, 0, 0);
      }
    } else {
      if (isSplit) {
        if (glbHandle && glbOriginPos) glbHandle.group.position.copy(glbOriginPos);
        if (procHandle && procOriginPos) procHandle.group.position.copy(procOriginPos);
        const sep = ['he', 'flash', 'smoke', 'molotov', 'decoy', 'c4', 'knife', 'butterfly', 'karambit'].includes(state.weaponId) ? 0.14 : 0.20;
        procPivot.position.set(0, sep + 0.08, 0);
        glbPivot.position.set(0, -sep * 0.72 + 0.08, 0);
        procPivot.rotation.set(0, 0, 0);
        glbPivot.rotation.set(0, 0, 0);
      } else if (isFP) {
        if (glbHandle) glbHandle.group.position.set(0, 0, 0);
        glbPivot.position.set(0.16, -0.15, -0.38);
        glbPivot.rotation.set(0.03, 0.04, 0);
        stageRoot.rotation.set(0, 0, 0);
      } else {
        if (glbHandle && glbOriginPos) glbHandle.group.position.copy(glbOriginPos);
        if (procHandle && procOriginPos) procHandle.group.position.copy(procOriginPos);
        procPivot.position.set(0, 0, 0);
        glbPivot.position.set(0, 0, 0);
        procPivot.rotation.set(0, 0, 0);
        glbPivot.rotation.set(0, 0, 0);
      }
    }

    if (labelEls.proc) {
      labelEls.proc.style.display = isSplit ? '' : 'none';
      labelEls.proc.textContent = state.domain === 'character'
        ? `原版程序化 ${state.charTeam} · models.js`
        : state.domain === 'arms'
          ? `原版程序化 1P 手臂 (${state.armsTeam})`
          : `原版程序化 · ${weaponLabel(state.weaponId)}`;
    }
    if (labelEls.glb) {
      labelEls.glb.style.display = isSplit ? '' : 'none';
      if (state.domain === 'character') {
        labelEls.glb.textContent = `GLB 12骨平滑蒙皮 · ${state.charTeam.toLowerCase()}.glb`;
      } else if (state.domain === 'arms') {
        labelEls.glb.textContent = `GLB 1P 战术手臂 · arms_${state.armsTeam.toLowerCase()}.glb`;
      } else {
        labelEls.glb.textContent = state.customName
          ? `当前 GLB · ${state.customName}`
          : `GLB 高精模型 · ${state.weaponId}.glb`;
      }
    }
    if (gizmoGroup) gizmoGroup.visible = state.showRig && glbPivot.visible;
    if (skelHelper) skelHelper.visible = state.showRig && state.domain === 'character';
  }

  function triggerPrimaryAnim() {
    const id = state.weaponId;
    if (id === 'butterfly') {
      state.bflyMode = 'draw';
      state.bflyT = 0;
      setStatus('触发蝴蝶刀 BflyPiv/BflyBlade/BflyBite 双销轴甩刀展开动画');
    } else if (id === 'karambit') {
      state.kbSpinT = 0;
      setStatus('触发爪子刀 Karambit 食指环枢轴高速旋转动画');
    } else if (id === 'zeus') {
      state.zeusPulseT = 1.0;
      state.recoilV += 3.2;
      setStatus('触发 Zeus x27 高压电弧放电：Charge / Spark 节点脉冲联动');
    } else if (id === 'he' || id === 'flash' || id === 'smoke' || id === 'decoy') {
      state.pinT = 0;
      setStatus('触发手雷 Pin 拉环拔销动画验证');
    } else if (id === 'molotov') {
      state.recoilV += 2.2;
      setStatus('燃烧弹 Flame 节点随晃动实时拖曳跳动');
    } else if (id === 'c4') {
      state.recoilV += 1.6;
      setStatus('触发 C4 安放倾角与 Keep_c4_screen 屏幕指示检查');
    } else if (id === 'nova') {
      state.recoilV += 6.2;
      state.flashT = 0.07;
      state.pumpT = 0;
      setStatus('触发 Nova 开火 + Pump 泵动护木往复滑移验证');
    } else if (id === 'awp' || id === 'ssg08') {
      state.recoilV += 6.5;
      state.flashT = 0.075;
      state.sniperBoltT = 0;
      setStatus('触发狙击枪开火 + Bolt 旋转上抬拉栓动作验证');
    } else if (id === 'deagle' || id === 'usp' || id === 'p250' || id === 'glock') {
      state.recoilV += 4.2;
      state.slideBack = 1.0;
      state.flashT = id === 'usp' ? 0.025 : 0.06;
      setStatus('触发手枪开火：Slide 套筒后座回膛 + Muzzle 枪口焰联动');
    } else {
      state.recoilV += 4.6;
      state.boltBack = 1.0;
      state.flashT = id === 'm4a1s' ? 0.025 : 0.065;
      setStatus('触发开火：Bolt 拉机柄后座回弹 + Muzzle 节点枪口焰联动');
    }
  }

  function triggerSecondaryAnim() {
    const id = state.weaponId;
    if (id === 'butterfly') {
      state.bflyMode = 'inspect';
      state.bflyT = 0;
      setStatus('触发蝴蝶刀花式滚转与收开刃检视动画');
    } else if (id === 'karambit') {
      state.kbSpinT = 0;
      state.inspectT = Math.PI * 2;
      setStatus('触发爪子刀双圈旋转 + 360° 检视');
    } else if (id === 'he' || id === 'flash' || id === 'smoke' || id === 'decoy') {
      state.pinT = -1;
      setStatus('已复位手雷 Pin 拉环');
    } else if (id === 'c4') {
      state.recoil = 0; state.recoilV = 0;
      setStatus('已复位 C4 炸弹姿态');
    } else {
      state.reloadT = 0;
      setStatus('触发换弹：Mag 节点沿弹匣井拔出装填 + 上膛联动');
    }
  }

  function updateWeaponAnims(dt) {
    const k = 210, c = 20;
    state.recoilV += (-k * state.recoil - c * state.recoilV) * dt;
    state.recoil += state.recoilV * dt;
    state.boltBack = Math.max(0, state.boltBack - dt * 11.5);
    state.slideBack = Math.max(0, state.slideBack - dt * 13.0);
    state.flashT = Math.max(0, state.flashT - dt);
    state.zeusPulseT = Math.max(0, state.zeusPulseT - dt * 2.5);

    let magDropY = 0, magDropZ = 0, magTiltX = 0, reloadRollZ = 0;
    if (state.reloadT >= 0) {
      state.reloadT += dt;
      const t = state.reloadT;
      if (t < 0.35) {
        const u = t / 0.35;
        reloadRollZ = 0.24 * Math.sin(u * Math.PI * 0.5);
        magDropY = -0.18 * u * u;
        magDropZ = -0.05 * u;
        magTiltX = 0.32 * u;
      } else if (t < 0.95) {
        const u = (t - 0.35) / 0.60;
        reloadRollZ = 0.24;
        magDropY = -0.18 - Math.sin(u * Math.PI) * 0.14;
        magDropZ = -0.05;
        magTiltX = 0.32;
      } else if (t < 1.30) {
        const u = 1 - (t - 0.95) / 0.35;
        reloadRollZ = 0.24 * u;
        magDropY = -0.18 * u * u;
        magDropZ = -0.05 * u;
        magTiltX = 0.32 * u;
      } else if (t < 1.65) {
        const u = (t - 1.30) / 0.35;
        state.boltBack = Math.max(state.boltBack, Math.sin(u * Math.PI));
        state.slideBack = Math.max(state.slideBack, Math.sin(u * Math.PI));
      } else {
        state.reloadT = -1;
      }
    }

    let pumpOff = 0;
    if (state.pumpT >= 0) {
      state.pumpT += dt / 0.44;
      if (state.pumpT >= 1) state.pumpT = -1;
      else pumpOff = Math.sin(state.pumpT * Math.PI) * 0.085;
    }

    let sBoltRot = 0, sBoltOff = 0;
    if (state.sniperBoltT >= 0) {
      state.sniperBoltT += dt / 0.85;
      if (state.sniperBoltT >= 1) state.sniperBoltT = -1;
      else {
        const T = state.sniperBoltT;
        sBoltRot = smoothstep(0, 0.18, T) * (1 - smoothstep(0.75, 0.92, T)) * 1.15;
        sBoltOff = smoothstep(0.22, 0.42, T) * (1 - smoothstep(0.55, 0.72, T)) * 0.08;
      }
    }

    let bfA = 0, bfB = 0;
    if (state.bflyT >= 0) {
      state.bflyT += dt;
      const dur = state.bflyMode === 'draw' ? 0.85 : 2.0;
      const u = clamp(state.bflyT / dur, 0, 1);
      if (state.bflyMode === 'draw') {
        bfA = u < 0.5 ? lerp(Math.PI, Math.PI * 2, easeInOut(u * 2)) : Math.PI * 2;
        bfB = u < 0.45 ? Math.PI : lerp(Math.PI, Math.PI * 2, easeInOut((u - 0.45) / 0.55));
      } else {
        const wave = Math.sin(u * Math.PI);
        bfA = wave * Math.PI;
        bfB = Math.sin(clamp(u * 1.4, 0, 1) * Math.PI) * Math.PI;
      }
      if (state.bflyT >= dur) { state.bflyT = -1; bfA = 0; bfB = 0; }
    }

    let kbAng = 0;
    if (state.kbSpinT >= 0) {
      state.kbSpinT += dt / 0.9;
      if (state.kbSpinT >= 1) state.kbSpinT = -1;
      else kbAng = easeInOut(state.kbSpinT) * Math.PI * 4;
    }

    let pinOff = 0;
    if (state.pinT >= 0) {
      state.pinT = Math.min(1.5, state.pinT + dt);
      pinOff = -smoothstep(0, 0.35, state.pinT) * 0.075;
    }

    const applyToHandle = (h, flashMesh, pivot, basePos) => {
      if (!h) return;
      if (h.bolt && h.boltBase) {
        h.bolt.position.set(h.boltBase.x, h.boltBase.y, h.boltBase.z + state.boltBack * 0.078 + sBoltOff);
        if (h.boltRot) h.bolt.rotation.z = h.boltRot.z + sBoltRot;
      }
      if (h.slide && h.slideBase) {
        h.slide.position.set(h.slideBase.x, h.slideBase.y, h.slideBase.z + state.slideBack * 0.036);
      }
      if (h.pump && h.pumpBase) {
        h.pump.position.set(h.pumpBase.x, h.pumpBase.y, h.pumpBase.z + pumpOff);
      }
      if (h.mag && h.magBase) {
        h.mag.position.set(h.magBase.x, h.magBase.y + magDropY, h.magBase.z + magDropZ);
        h.mag.rotation.x = magTiltX;
      }
      if (h.bfly) {
        if (h.bfly.blade) h.bfly.blade.rotation.x = bfA;
        if (h.bfly.bite) h.bfly.bite.rotation.x = bfB;
      }
      if (h.karambit) {
        h.karambit.rotation.x = (h.kbRot ? h.kbRot.x : 0) + kbAng;
      }
      if (h.pin && h.pinBase) {
        h.pin.position.set(h.pinBase.x + pinOff, h.pinBase.y, h.pinBase.z);
        h.pin.visible = state.pinT < 0 || state.pinT < 0.85;
      }
      if (h.flame && h.flameRot) {
        const f = state.t;
        h.flame.scale.set(0.92 + 0.12 * Math.cos(f * 27), 0.88 + 0.22 * Math.sin(f * 23), 0.92 + 0.12 * Math.sin(f * 25));
        h.flame.rotation.z = h.flameRot.z + Math.sin(f * 18) * 0.16 + state.recoil * 0.25;
      }
      if (h.spark) {
        h.spark.visible = state.zeusPulseT > 0 || Math.sin(state.t * 42) > -0.25;
        h.spark.scale.set(1, state.zeusPulseT > 0 ? 2.4 : (0.8 + 0.7 * Math.abs(Math.sin(state.t * 50))), 1);
      }
      if (flashMesh) {
        flashMesh.visible = state.flashT > 0;
        if (state.flashT > 0) {
          const s = 0.72 + (state.flashT / 0.075) * 0.65;
          flashMesh.scale.setScalar(s);
          flashMesh.rotation.z = Math.random() * Math.PI * 2;
        }
      }
      if (state.view === 'fp') {
        pivot.position.set(0.16, -0.15 + state.recoil * 0.015, -0.38 + state.recoil * 0.055);
        pivot.rotation.set(0.03 + state.recoil * 0.11, 0.04, reloadRollZ);
      } else if (basePos) {
        h.group.position.set(basePos.x, basePos.y + state.recoil * 0.008, basePos.z + state.recoil * 0.028);
        h.group.rotation.set(state.recoil * 0.065, 0, reloadRollZ * 0.8);
      }
    };

    applyToHandle(procHandle, flashMeshProc, procPivot, procOriginPos);
    applyToHandle(glbHandle, flashMeshGLB, glbPivot, glbOriginPos);
  }

  function updateCharacterAnims(dt) {
    const animState = state.charAnim === 'run'
      ? { speed: 5.5, crouch: false, pitch: 0.04 }
      : state.charAnim === 'crouch'
        ? { speed: 1.35, crouch: true, pitch: -0.05 }
        : state.charAnim === 'aim'
          ? { speed: 0.35, crouch: false, pitch: Math.sin(state.t * 1.8) * 0.42 }
          : { speed: 0, crouch: false, pitch: 0 };

    if (procHumanoid) {
      procHumanoid.update(dt, animState);
      procHumanoid.root.updateMatrixWorld(true);
    }
    if (glbHumanoid) {
      // 同步 phase，确保并排对比步伐一帧不差
      if (procHumanoid) glbHumanoid.phase = procHumanoid.phase;
      glbHumanoid.update(dt, animState);
      glbHumanoid.root.updateMatrixWorld(true);
    }
    // 实时跟随骨骼点更新 gizmo 球体位置
    if (state.showRig && rigMarkers.length) {
      const v = new THREE.Vector3();
      for (const mk of rigMarkers) {
        if (!mk.anchor || !mk.sph || !mk.parent) continue;
        mk.anchor.getWorldPosition(v);
        mk.parent.worldToLocal(v);
        mk.sph.position.copy(v);
      }
    }
  }

  function updateProjectedLabels() {
    const canvas = $('stageCanvas');
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    const project = (worldPos) => {
      const v = worldPos.clone().project(camera);
      if (v.z > 1) return null;
      return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
    };

    if (state.view === 'split') {
      const pTop = new THREE.Vector3();
      procPivot.getWorldPosition(pTop);
      pTop.y += state.domain === 'character' ? 0.96 : 0.14;
      const pp = project(pTop);
      if (pp && labelEls.proc) {
        labelEls.proc.style.left = pp.x + 'px';
        labelEls.proc.style.top = pp.y + 'px';
      }
      const gTop = new THREE.Vector3();
      glbPivot.getWorldPosition(gTop);
      gTop.y += state.domain === 'character' ? 0.96 : 0.165;
      const gp = project(gTop);
      if (gp && labelEls.glb) {
        labelEls.glb.style.left = gp.x + 'px';
        labelEls.glb.style.top = gp.y + 'px';
      }
    }

    const showRigs = state.showRig && (state.domain === 'character' || glbPivot.visible);
    for (let i = 0; i < rigMarkers.length; i++) {
      const el = labelEls.rigs[i];
      if (!el) continue;
      if (!showRigs) { el.style.display = 'none'; continue; }
      const wp = new THREE.Vector3();
      rigMarkers[i].anchor.getWorldPosition(wp);
      const pt = project(wp);
      if (!pt) { el.style.display = 'none'; }
      else {
        el.style.display = '';
        el.style.left = pt.x + 'px';
        el.style.top = pt.y + 'px';
      }
    }
  }

  function populateWeaponBrowser() {
    const sel = $('weaponSelect');
    if (sel) {
      sel.innerHTML = WEAPON_GROUPS.map((grp) =>
        `<optgroup label="${escHtml(grp.label)}">` +
        grp.items.map((id) => `<option value="${escHtml(id)}"${id === state.weaponId ? ' selected' : ''}>${escHtml(weaponLabel(id))} (${escHtml(id)})</option>`).join('') +
        `</optgroup>`,
      ).join('');
    }
    renderWeaponGrid();
  }

  function renderWeaponGrid() {
    const grid = $('weaponGrid');
    if (!grid) return;
    const ids = state.weaponCat === 'all'
      ? ALL_WEAPONS
      : (WEAPON_GROUPS.find((g) => g.id === state.weaponCat)?.items || ALL_WEAPONS);
    grid.innerHTML = ids.map((id) => {
      const loaded = GLTFWeapons.isReady(id);
      const active = id === state.weaponId && !state.customParsed;
      return `<button type="button" class="asset-chip${loaded ? ' loaded' : ''}" data-wid="${escHtml(id)}" aria-pressed="${active ? 'true' : 'false'}"><span>${escHtml(weaponLabel(id))}</span><i class="dot-ok" aria-hidden="true"></i></button>`;
    }).join('');
  }

  function refreshWeaponGridLoadedDots() {
    const grid = $('weaponGrid');
    if (!grid) return;
    grid.querySelectorAll('[data-wid]').forEach((btn) => {
      const id = btn.dataset.wid;
      btn.classList.toggle('loaded', GLTFWeapons.isReady(id));
      btn.setAttribute('aria-pressed', id === state.weaponId && !state.customParsed ? 'true' : 'false');
    });
  }

  async function selectWeapon(id) {
    if (!GLTFWeapons.REGISTRY[id]) return;
    state.weaponId = id;
    state.customParsed = null;
    state.customName = null;
    const sel = $('weaponSelect');
    if (sel && sel.value !== id) sel.value = id;
    refreshWeaponGridLoadedDots();

    if (!GLTFWeapons.isReady(id)) {
      setStatus(`正在按需加载 ${weaponLabel(id)} (${id}.glb) 与 Flow PBR 贴图…`);
      rebuildStage();
      await GLTFWeapons.load(id);
    }
    if (state.domain === 'weapon' && state.weaponId === id) {
      rebuildStage();
      const st = GLTFWeapons.getStats(id);
      setStatus(st
        ? `已就绪：${weaponLabel(id)} · GLB ${st.triangles.toLocaleString()} 面 / ${formatKB(st.fileBytes)}`
        : `${weaponLabel(id)} .glb 尚未就绪，当前显示程序化回退`);
    }
  }

  async function switchDomain(domain) {
    state.domain = domain;
    if (domain !== 'weapon' && state.view === 'fp') state.view = 'split';
    document.querySelectorAll('[data-domain]').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.domain === domain ? 'true' : 'false');
    });
    document.querySelectorAll('[data-view]').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.view === state.view ? 'true' : 'false');
    });
    $('btnViewFP').classList.toggle('hidden', domain !== 'weapon');
    $('weaponAnimBar').classList.toggle('hidden', domain !== 'weapon');
    $('charAnimBar').classList.toggle('hidden', domain !== 'character');
    $('armsAnimBar').classList.toggle('hidden', domain !== 'arms');
    $('skinStrip').classList.toggle('hidden', domain !== 'weapon');
    $('weaponBrowser').classList.toggle('hidden', domain !== 'weapon');
    $('characterBrowser').classList.toggle('hidden', domain !== 'character');
    $('armsBrowser').classList.toggle('hidden', domain !== 'arms');
    $('browserCardTitle').textContent = domain === 'weapon'
      ? '全量武器选择（27 款）'
      : domain === 'character'
        ? '3P 平滑蒙皮人物（CT / T）'
        : '1P 立体战术手臂与手套（CT / T）';

    if (domain === 'character') {
      state.yaw = 0.42; state.pitch = 0.08; state.zoom = 1.0;
      setStatus(`正在加载 ${state.charTeam} 12 骨平滑蒙皮模型 (${state.charTeam.toLowerCase()}.glb)…`);
      await Promise.all([
        GLTFCharacters.loadCharacter(state.charTeam),
        state.charWeapon ? GLTFWeapons.load(state.charWeapon) : Promise.resolve(),
      ]);
      rebuildStage();
      const st = GLTFCharacters.getCharStats(state.charTeam);
      setStatus(st
        ? `3P ${state.charTeam} 人物就绪：${st.triangles.toLocaleString()} 面 · ${st.boneCount}/12 骨绑定 · ${formatKB(st.fileBytes)}`
        : `3P ${state.charTeam} 人物 .glb 尚未生成，显示程序化基线`);
    } else if (domain === 'arms') {
      state.yaw = 0.55; state.pitch = 0.22; state.zoom = 1.0;
      setStatus(`正在加载 1P ${state.armsTeam} 战术手臂 (arms_${state.armsTeam.toLowerCase()}.glb)…`);
      await Promise.all([
        GLTFCharacters.loadArms(state.armsTeam),
        GLTFWeapons.load('m4a4'),
      ]);
      rebuildStage();
      const st = GLTFCharacters.getArmsStats(state.armsTeam);
      setStatus(st
        ? `1P ${state.armsTeam} 手臂手套就绪：${st.triangles.toLocaleString()} 面 · ${formatKB(st.fileBytes)}`
        : `1P ${state.armsTeam} 手臂 .glb 尚未生成，显示程序化基线`);
    } else {
      state.yaw = 1.12; state.pitch = 0.14; state.zoom = 1.0;
      await selectWeapon(state.weaponId);
    }
  }

  function initSkinsStrip() {
    const strip = $('skinStrip');
    for (const sk of Skins.LIST) {
      const b = document.createElement('button');
      b.type = 'button';
      const isSciFi = sk.id === 'mars_forge' || sk.id === 'nebula_carbon' || sk.id === 'orbital_white';
      b.className = 'skin-chip' + (isSciFi ? ' scifi' : '');
      b.dataset.skin = sk.id;
      b.setAttribute('aria-pressed', sk.id === state.skinId ? 'true' : 'false');
      b.innerHTML = `<span class="skin-swatch" style="background:${sk.swatch}" aria-hidden="true"></span><span>${sk.id === 'default' ? '原厂 PBR' : escHtml(sk.name)}</span>`;
      b.addEventListener('click', () => {
        state.skinId = sk.id;
        strip.querySelectorAll('.skin-chip').forEach((el) => {
          el.setAttribute('aria-pressed', el.dataset.skin === sk.id ? 'true' : 'false');
        });
        rebuildStage();
        setStatus(sk.id === 'default'
          ? '已恢复原厂 Flow PBR 写实材质（外挂 .glb 则保留自带贴图）'
          : `已应用皮肤「${sk.name} (${sk.en})」至 5 区材质槽（渐进载入 512px Flow WebP）`);
      });
      strip.appendChild(b);
    }
  }

  async function handleDroppedFile(file) {
    if (!file) return;
    if (state.domain !== 'weapon') await switchDomain('weapon');
    setStatus(`正在解析本地模型 ${file.name}…`);
    try {
      const buf = await file.arrayBuffer();
      const parsed = await GLTFWeapons.parseBuffer(buf, { id: state.weaponId, autoNormalize: true });
      state.customParsed = parsed;
      state.customName = file.name;
      state.tuneScale = parsed.stats.suggestedScale || 1;
      state.tuneRotY = 0;
      state.tuneOffZ = 0;
      syncTuneControls();
      $('dropTitle').textContent = `已加载：${file.name}`;
      $('dropSub').textContent = `原始尺寸 ${parsed.stats.rawSize.map((v) => v.toFixed(2)).join(' × ')} m · 建议倍率 ${state.tuneScale}×`;
      rebuildStage();
      setStatus(`成功加载本地模型 ${file.name}（${parsed.stats.triangles.toLocaleString()} 面，${formatKB(buf.byteLength)}）`);
    } catch (err) {
      console.error(err);
      setStatus(`解析 ${file.name} 失败：请确认是有效的 glTF 2.0 二进制 .glb 文件`);
    }
  }

  function syncTuneControls() {
    const s = $('rngScale'), r = $('rngRotY'), z = $('rngOffZ');
    s.value = String(clamp(state.tuneScale, 0.1, 3));
    r.value = String(state.tuneRotY);
    z.value = String(state.tuneOffZ);
    $('outScale').textContent = Number(s.value).toFixed(2) + '×';
    $('outRotY').textContent = r.value + '°';
    $('outOffZ').textContent = Number(z.value).toFixed(2) + 'm';
  }

  function bindUI() {
    document.querySelectorAll('[data-domain]').forEach((btn) => {
      btn.addEventListener('click', () => switchDomain(btn.dataset.domain));
    });

    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.view === 'fp' && state.domain !== 'weapon') return;
        state.view = btn.dataset.view;
        document.querySelectorAll('[data-view]').forEach((b) => {
          b.setAttribute('aria-pressed', b.dataset.view === state.view ? 'true' : 'false');
        });
        applyViewLayout();
      });
    });

    const syncSpinButtons = () => {
      for (const id of ['btnAutoSpin', 'btnCharSpin', 'btnArmsSpin']) {
        const el = $(id);
        if (el) el.setAttribute('aria-pressed', state.autoSpin ? 'true' : 'false');
      }
    };
    for (const id of ['btnAutoSpin', 'btnCharSpin', 'btnArmsSpin']) {
      const el = $(id);
      if (el) el.addEventListener('click', () => { state.autoSpin = !state.autoSpin; syncSpinButtons(); });
    }

    $('btnWireframe').addEventListener('click', (e) => {
      state.wireframe = !state.wireframe;
      e.currentTarget.setAttribute('aria-pressed', state.wireframe ? 'true' : 'false');
      applyWireframe(procPivot, state.wireframe);
      applyWireframe(glbPivot, state.wireframe);
    });

    $('btnRigGizmos').addEventListener('click', (e) => {
      state.showRig = !state.showRig;
      e.currentTarget.setAttribute('aria-pressed', state.showRig ? 'true' : 'false');
      if (gizmoGroup) gizmoGroup.visible = state.showRig && (state.domain === 'character' || glbPivot.visible);
      if (skelHelper) skelHelper.visible = state.showRig && state.domain === 'character';
    });

    $('btnResetCam').addEventListener('click', () => {
      state.yaw = state.domain === 'character' ? 0.42 : 1.12;
      state.pitch = state.domain === 'character' ? 0.08 : 0.14;
      state.zoom = 1.0;
    });

    $('btnPrimaryAnim').addEventListener('click', triggerPrimaryAnim);
    $('btnSecondaryAnim').addEventListener('click', triggerSecondaryAnim);
    $('btnInspectTest').addEventListener('click', () => { state.inspectT = Math.PI * 2; });

    // 武器选择器事件
    $('weaponSelect').addEventListener('change', (e) => selectWeapon(e.target.value));
    $('weaponCatTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-wcat]');
      if (!b) return;
      state.weaponCat = b.dataset.wcat;
      $('weaponCatTabs').querySelectorAll('[data-wcat]').forEach((x) => {
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
      });
      renderWeaponGrid();
    });
    $('weaponGrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-wid]');
      if (b) selectWeapon(b.dataset.wid);
    });

    // 3P 人物事件
    document.querySelectorAll('[data-char-team]').forEach((b) => {
      b.addEventListener('click', async () => {
        state.charTeam = b.dataset.charTeam;
        document.querySelectorAll('[data-char-team]').forEach((x) => {
          x.setAttribute('aria-pressed', x.dataset.charTeam === state.charTeam ? 'true' : 'false');
        });
        await switchDomain('character');
      });
    });
    $('charWeaponSelect').addEventListener('change', async (e) => {
      state.charWeapon = e.target.value;
      if (state.charWeapon) await GLTFWeapons.load(state.charWeapon);
      if (state.domain === 'character') rebuildStage();
    });
    document.querySelectorAll('[data-char-anim]').forEach((b) => {
      b.addEventListener('click', () => {
        state.charAnim = b.dataset.charAnim;
        document.querySelectorAll('[data-char-anim]').forEach((x) => {
          x.setAttribute('aria-pressed', x.dataset.charAnim === state.charAnim ? 'true' : 'false');
        });
        setStatus(`3P ${state.charTeam} 人物切换动作：${b.textContent}`);
      });
    });

    // 1P 手臂事件
    document.querySelectorAll('[data-arms-team]').forEach((b) => {
      b.addEventListener('click', async () => {
        state.armsTeam = b.dataset.armsTeam;
        document.querySelectorAll('[data-arms-team]').forEach((x) => {
          x.setAttribute('aria-pressed', x.dataset.armsTeam === state.armsTeam ? 'true' : 'false');
        });
        await switchDomain('arms');
      });
    });
    document.querySelectorAll('[data-arms-layout]').forEach((b) => {
      b.addEventListener('click', () => {
        state.armsLayout = b.dataset.armsLayout;
        document.querySelectorAll('[data-arms-layout]').forEach((x) => {
          x.setAttribute('aria-pressed', x.dataset.armsLayout === state.armsLayout ? 'true' : 'false');
        });
        if (state.domain === 'arms') rebuildStage();
      });
    });
    $('btnArmsHand').addEventListener('click', (e) => {
      state.armsLeftHand = !state.armsLeftHand;
      e.currentTarget.setAttribute('aria-pressed', state.armsLeftHand ? 'true' : 'false');
      if (state.domain === 'arms') rebuildStage();
    });

    // 鼠标拖拽旋转 & 滚轮缩放
    const canvas = $('stageCanvas');
    canvas.addEventListener('pointerdown', (e) => {
      state.dragging = true;
      state.lx = e.clientX;
      state.ly = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!state.dragging || (state.view === 'fp' && state.domain === 'weapon')) return;
      const dx = e.clientX - state.lx;
      const dy = e.clientY - state.ly;
      state.lx = e.clientX;
      state.ly = e.clientY;
      state.yaw += dx * 0.011;
      state.pitch = clamp(state.pitch + dy * 0.009, -0.95, 0.95);
    });
    canvas.addEventListener('pointerup', () => { state.dragging = false; });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      state.zoom = clamp(state.zoom - Math.sign(e.deltaY) * 0.1, 0.5, 2.4);
    }, { passive: false });

    // 三视图原生 <dialog> 与 Prompt 复制
    const dlg = $('conceptDialog');
    $('btnOpenConcept').addEventListener('click', () => { if (dlg && dlg.showModal) dlg.showModal(); });
    $('btnCloseConcept').addEventListener('click', () => { if (dlg) dlg.close(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    $('btnCopyPrompt').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(PROMPT_TEMPLATE);
        setStatus('已复制 Google Flow 正交三视图英文 Prompt 到剪贴板');
      } catch (e) {
        setStatus('浏览器限制剪贴板访问，可直接使用右侧文档说明');
      }
    });

    // 拖拽本地 .glb
    const dz = $('glbDropzone');
    const fi = $('glbFileInput');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleDroppedFile(file);
    });
    fi.addEventListener('change', () => {
      const file = fi.files && fi.files[0];
      if (file) handleDroppedFile(file);
      fi.value = '';
    });

    const onTune = () => {
      state.tuneScale = Number($('rngScale').value) || 1;
      state.tuneRotY = Number($('rngRotY').value) || 0;
      state.tuneOffZ = Number($('rngOffZ').value) || 0;
      syncTuneControls();
      if (state.customParsed) {
        rebuildStage();
      } else if (glbHandle) {
        glbHandle.group.scale.setScalar(state.tuneScale);
        glbHandle.group.rotation.y = (state.tuneRotY * Math.PI) / 180;
      }
    };
    $('rngScale').addEventListener('input', onTune);
    $('rngRotY').addEventListener('input', onTune);
    $('rngOffZ').addEventListener('input', onTune);

    $('btnRestoreSample').addEventListener('click', () => {
      state.customParsed = null;
      state.customName = null;
      state.tuneScale = 1; state.tuneRotY = 0; state.tuneOffZ = 0;
      syncTuneControls();
      $('dropTitle').textContent = '拖拽 .glb 文件到这里预览';
      $('dropSub').textContent = '支持 glTF 2.0 二进制 (.glb) · 自动检测米制尺度与动画节点';
      rebuildStage();
      setStatus(`已恢复内置资产：${state.domain === 'weapon' ? weaponLabel(state.weaponId) : state.domain}`);
    });

    $('btnCopyCfg').addEventListener('click', async () => {
      const snippet = JSON.stringify({
        url: `assets/models/weapons/${state.customName || (state.weaponId + '.glb')}`,
        scale: state.tuneScale,
        rotation: [0, +((state.tuneRotY * Math.PI) / 180).toFixed(4), 0],
        offset: [0, 0, state.tuneOffZ],
      }, null, 2);
      try {
        await navigator.clipboard.writeText(snippet);
        setStatus('已复制 REGISTRY 配置 JSON，可直接粘贴到 public/sandstorm/js/gltf-models.js');
      } catch (e) {
        setStatus('配置已生成：' + snippet.replace(/\s+/g, ' '));
      }
    });
  }

  async function boot() {
    const canvas = $('stageCanvas');
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.88;
    renderer.physicallyCorrectLights = true;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 30);
    camera.position.set(0, 0.03, 1.48);

    scene.add(new THREE.HemisphereLight(0xeef4ff, 0x303642, 0.78));
    const key = new THREE.DirectionalLight(0xfff3e0, 2.4); key.position.set(2.4, 3.2, 2.8);
    const rim = new THREE.DirectionalLight(0x7cc8ff, 1.5); rim.position.set(-2.6, 1.8, -2.4);
    const fill = new THREE.DirectionalLight(0xdce6fa, 0.7); fill.position.set(-2.0, -0.8, 2.2);
    scene.add(key, rim, fill);
    bakeStudioEnv();

    gridHelper = new THREE.GridHelper(3.2, 32, 0x3b4860, 0x1d2330);
    gridHelper.position.y = -0.34;
    gridHelper.material.transparent = true;
    gridHelper.material.opacity = 0.55;
    scene.add(gridHelper);

    stageRoot = new THREE.Group();
    procPivot = new THREE.Group();
    glbPivot = new THREE.Group();
    stageRoot.add(procPivot, glbPivot);
    scene.add(stageRoot);

    const stageLabels = $('stageLabels');
    labelEls.proc = document.createElement('div');
    labelEls.proc.className = 'model-tag proc';
    labelEls.glb = document.createElement('div');
    labelEls.glb.className = 'model-tag glb';
    stageLabels.append(labelEls.proc, labelEls.glb);

    // 解析 URL 快捷直链参数（?asset=awp&skin=mars_forge / ?mode=character&char=T / ?mode=arms&arms=CT）
    const params = new URLSearchParams(location.search);
    const qAsset = (params.get('asset') || '').trim().toLowerCase();
    if (qAsset && GLTFWeapons.REGISTRY[qAsset]) state.weaponId = qAsset;
    const qSkin = (params.get('skin') || '').trim().toLowerCase();
    if (qSkin && Skins.BY_ID[qSkin]) state.skinId = qSkin;
    const qChar = (params.get('char') || '').trim().toUpperCase();
    if (qChar === 'CT' || qChar === 'T') state.charTeam = qChar;
    const qArms = (params.get('arms') || '').trim().toUpperCase();
    if (qArms === 'CT' || qArms === 'T') state.armsTeam = qArms;
    const qMode = (params.get('mode') || '').trim().toLowerCase();

    populateWeaponBrowser();
    initSkinsStrip();
    syncTuneControls();
    bindUI();

    // 当 Flow 贴图异步升级完毕时刷新统计指标
    FlowTextureLib.onLoad(() => refreshMetrics());
    Skins.onUpgrade(() => refreshMetrics());
    GLTFWeapons.onReady(() => refreshWeaponGridLoadedDots());

    setStatus('正在初始化 PBR 纹理与 Flow 共享贴图库…');
    await Tex.init('medium', null, 'dust');
    FlowTextureLib.preloadCoreBase();
    GLTFWeapons.setEnabled(true);
    GLTFCharacters.setEnabled(true);

    if (qMode === 'character' || qMode === 'arms') {
      await switchDomain(qMode);
    } else {
      await selectWeapon(state.weaponId);
    }

    const onResize = () => {
      const rect = canvas.parentElement.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.fov = (state.view === 'fp' && state.domain === 'weapon') ? 54 : 40;
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', onResize);
    onResize();

    let lastT = performance.now();
    const tick = (now) => {
      requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
      lastT = now;
      state.t += dt;
      if (typeof Skins !== 'undefined' && Skins.update) Skins.update(dt, state.t);
      if (typeof Optics !== 'undefined' && Optics.updateOptics) Optics.updateOptics(dt, state.t);

      if (state.view === 'fp' && state.domain === 'weapon') {
        if (camera.fov !== 54) { camera.fov = 54; camera.updateProjectionMatrix(); }
        camera.position.set(0, 0, 0);
      } else {
        if (camera.fov !== 40) { camera.fov = 40; camera.updateProjectionMatrix(); }
        let baseZ = 1.38;
        if (state.domain === 'character') {
          baseZ = state.view === 'split' ? 3.55 : 2.95;
        } else if (state.domain === 'arms') {
          baseZ = state.view === 'split' ? 1.05 : 0.92;
        } else {
          const isSmall = ['he', 'flash', 'smoke', 'molotov', 'decoy', 'c4', 'knife', 'butterfly', 'karambit', 'deagle', 'usp', 'p250', 'glock', 'zeus'].includes(state.weaponId);
          const isLong = ['awp', 'ssg08', 'm4a1s'].includes(state.weaponId);
          baseZ = state.view === 'split'
            ? (isSmall ? 0.96 : isLong ? 1.76 : 1.48)
            : (isSmall ? 0.84 : isLong ? 1.62 : 1.32);
        }
        camera.position.set(0, state.domain === 'character' ? 0.06 : 0.02, baseZ / state.zoom);
        if (state.autoSpin && !state.dragging) state.yaw += dt * 0.28;
        if (state.inspectT > 0) {
          const step = Math.min(state.inspectT, dt * 7.2);
          state.yaw += step;
          state.inspectT -= step;
        }
        stageRoot.rotation.set(state.pitch, state.yaw, 0, 'YXZ');
      }

      if (state.domain === 'weapon') updateWeaponAnims(dt);
      else if (state.domain === 'character') updateCharacterAnims(dt);

      renderer.render(scene, camera);
      updateProjectedLabels();
    };
    requestAnimationFrame(tick);
  }

  boot().catch((err) => {
    console.error(err);
    setStatus('初始化失败：' + (err && err.message ? err.message : String(err)));
  });
})();
