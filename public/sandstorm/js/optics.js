'use strict';
// ======================================================================
//  optics.js —— SANDSTORM v5.1 CS2/CF 级真 3D 光学瞄具系统（True 3D ADS）
//               - 64 段超薄阳极氧化机加工镜环（零“卫生纸筒”针孔与多边形棱角）
//               - 严格几何净空：调校旋钮位于 rOuter 之外、导轨/提把低于光轴底部
//               - 前置孔径分划平面 + 严格径向/矩形 Shader 裁剪（零溢出镜壁）
//               - CS2 风格移动速度动态虚化 (uBlur) + 甩枪微视差准直分划
//               - 狙击镜高精度 Canvas 规格表（cs2_duplex / scar_bdc / barrett_cf）
// ======================================================================
const Optics = (() => {
  const RETICLE_MATS = [];
  const RETICLE_MAT_CACHE = new Map();
  const MAX_RETICLE_MATS = 16;
  let _glassMat = null;
  let _innerTubeMat = null;
  let _opticBodyMat = null;
  let _opticRingMat = null;
  let _fiberRedMat = null;
  let _sightGreenMat = null;

  const _runtimeState = {
    adsAmount: 0,
    swayX: 0,
    swayY: 0,
    blur: 0,
    moveFrac: 0,
    weaponId: '',
  };

  const OPTIC_SLOTS = Object.freeze(['reddot', 'holo', 'sniper1', 'sniper2']);
  const OPTIC_SLOT_META = Object.freeze({
    reddot: Object.freeze({ id: 'reddot', label: '红点瞄具', mag: '1.5×–2.5×', mode: 0, defaultColor: '#4cff8a' }),
    holo: Object.freeze({ id: 'holo', label: '全息瞄具', mag: '1.25×', mode: 2, defaultColor: '#ff3428' }),
    sniper1: Object.freeze({ id: 'sniper1', label: '狙击一档', mag: '2.5×', mode: 3, defaultColor: '#d8f4ff' }),
    sniper2: Object.freeze({ id: 'sniper2', label: '狙击二档', mag: '6.0×–8.0×', mode: 4, defaultColor: '#ff4838' }),
  });

  function resolveOpticSlot(weaponOrId, zoomLevel = 1) {
    if (!weaponOrId) return null;
    if (typeof weaponOrId === 'string' && OPTIC_SLOTS.includes(weaponOrId)) {
      return weaponOrId;
    }
    const id = typeof weaponOrId === 'string'
      ? weaponOrId
      : (weaponOrId.id || (weaponOrId.def && weaponOrId.def.id) || '');
    const spec = SCOPE_SPECS[id];
    const opticType = (spec && spec.opticType)
      || (typeof weaponOrId === 'object' && (weaponOrId.opticType || (weaponOrId.def && weaponOrId.def.opticType)))
      || '';
    const zLvl = Number(zoomLevel) || 0;
    if (opticType === 'holo' || id === 'p90' || id === 'vector') return 'holo';
    if (opticType === 'aug' || opticType === 'sg553' || id === 'aug' || id === 'sg553') return 'reddot';
    if (opticType === 'sniper' || id === 'mk14_dmr' || id === 'awp' || id === 'ssg08' || id === 'scar20' || id === 'barrett' || (typeof weaponOrId === 'object' && weaponOrId.type === 'sniper')) {
      return zLvl >= 2 ? 'sniper2' : 'sniper1';
    }
    return null;
  }

  function getProfile(slotOrWeapon, zoomLevel = 1) {
    const slot = OPTIC_SLOTS.includes(slotOrWeapon)
      ? slotOrWeapon
      : (resolveOpticSlot(slotOrWeapon, zoomLevel) || 'reddot');
    const meta = OPTIC_SLOT_META[slot] || OPTIC_SLOT_META.reddot;
    let raw = null;
    if (typeof Settings !== 'undefined') {
      if (typeof Settings.getOpticProfile === 'function') {
        raw = Settings.getOpticProfile(slot);
      } else if (Settings.data && Settings.data.opticProfiles && Settings.data.opticProfiles[slot]) {
        raw = Settings.data.opticProfiles[slot];
      }
    }
    const fallbackSens = (typeof Settings !== 'undefined' && Settings.data && Number.isFinite(Number(Settings.data.zoomSens)))
      ? clamp(Number(Settings.data.zoomSens), 0.2, 2.5)
      : 1.0;
    const color = (raw && typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color))
      ? raw.color.toLowerCase()
      : meta.defaultColor;
    const centerDot = raw && raw.centerDot !== undefined ? !!raw.centerDot : true;
    const lineWidth = raw && Number.isFinite(Number(raw.lineWidth))
      ? clamp(Number(raw.lineWidth), 0.5, 3.0)
      : 1.0;
    const sens = raw && Number.isFinite(Number(raw.sens))
      ? clamp(Number(raw.sens), 0.2, 2.5)
      : fallbackSens;
    return { slot, color, centerDot, lineWidth, sens };
  }

  function getSensitivity(weaponOrId, zoomLevel = 1) {
    const slot = resolveOpticSlot(weaponOrId, zoomLevel);
    if (!slot) {
      const legacy = (typeof Settings !== 'undefined' && Settings.data && Number.isFinite(Number(Settings.data.zoomSens)))
        ? clamp(Number(Settings.data.zoomSens), 0.2, 2.5)
        : 1.0;
      return legacy;
    }
    return getProfile(slot, zoomLevel).sens;
  }

  function applyProfilesToReticles() {
    for (let i = 0; i < RETICLE_MATS.length; i++) {
      const m = RETICLE_MATS[i];
      if (!m || !m.uniforms) continue;
      const mode = m.userData ? m.userData.opticMode : 0;
      const slot = mode >= 1.5 ? 'holo' : 'reddot';
      const prof = getProfile(slot, 1);
      if (m.uniforms.uColor && m.uniforms.uColor.value && typeof m.uniforms.uColor.value.set === 'function') {
        m.uniforms.uColor.value.set(prof.color);
      }
      if (m.uniforms.uLineWidth) m.uniforms.uLineWidth.value = prof.lineWidth;
      if (m.uniforms.uCenterDot) m.uniforms.uCenterDot.value = prof.centerDot ? 1.0 : 0.0;
    }
    if (typeof HUD !== 'undefined' && typeof HUD.invalidateScopeCache === 'function') {
      HUD.invalidateScopeCache();
    }
  }

  // T03 设置页实时近/远目标校准预览（纯 Canvas 2D，不改变任何弹道/准星落点，兼容左右手与任意分辨率/DPR）
  function renderCalibrationPreview(canvas, slot = 'reddot', distanceMode = 'near', leftHand = false) {
    const key = OPTIC_SLOTS.includes(slot) ? slot : 'reddot';
    const dist = distanceMode === 'far' ? 'far' : 'near';
    const lh = !!leftHand;
    const prof = getProfile(key, key === 'sniper2' ? 2 : 1);
    const meta = OPTIC_SLOT_META[key] || OPTIC_SLOT_META.reddot;
    const w = (canvas && (canvas.width || (canvas.clientWidth > 0 ? canvas.clientWidth : 320))) || 320;
    const h = (canvas && (canvas.height || (canvas.clientHeight > 0 ? canvas.clientHeight : 180))) || 180;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const result = {
      slot: key,
      distanceMode: dist,
      leftHand: lh,
      width: w,
      height: h,
      centerX: cx,
      centerY: cy,
      profile: prof,
      ballisticOffset: { x: 0, y: 0 },
    };
    if (!canvas || typeof canvas.getContext !== 'function') return result;
    const ctx = canvas.getContext('2d');
    if (!ctx) return result;

    const minDim = Math.min(w, h);
    const pxScale = Math.max(0.75, minDim / 180);
    const lw = Math.max(0.75, prof.lineWidth * 1.35 * pxScale);

    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // 1. 靶场远近背景（近距 15m 亮靶墙 / 远距 48m 浅雾远靶）
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    if (dist === 'far') {
      bgGrad.addColorStop(0, '#182433');
      bgGrad.addColorStop(0.55, '#2b3949');
      bgGrad.addColorStop(1, '#1a2028');
    } else {
      bgGrad.addColorStop(0, '#222b35');
      bgGrad.addColorStop(0.55, '#3b434b');
      bgGrad.addColorStop(1, '#23262b');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. 目标人形靶（严格对齐正中心 cx, cy，保证近/远对照与左右手持枪弹着点零偏移）
    const zoomFactor = key === 'sniper2' ? 2.35 : key === 'sniper1' ? 1.45 : key === 'reddot' ? 1.15 : 1.0;
    const baseTargetScale = dist === 'far' ? 0.34 : 0.92;
    const tScale = baseTargetScale * zoomFactor * pxScale;
    const headR = Math.max(3.5, 11 * tScale);
    const bodyW = headR * 2.7;
    const bodyH = headR * 3.8;
    // 靶头精确对准中心点 (cx, cy)
    ctx.fillStyle = dist === 'far' ? '#6a7886' : '#8592a0';
    ctx.strokeStyle = 'rgba(12,16,22,0.7)';
    ctx.lineWidth = Math.max(1, pxScale);
    ctx.beginPath();
    ctx.arc(cx, cy, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillRect(cx - bodyW * 0.5, cy + headR * 1.05, bodyW, bodyH);
    // 头部靶心微环
    ctx.strokeStyle = 'rgba(255,215,120,0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1.5, headR * 0.45), 0, Math.PI * 2);
    ctx.stroke();

    // 3. 镜框外罩（区分红点圆环 / 全息方框 / 狙击全黑遮罩，左右手持枪仅镜像外部旋钮位置，绝不偏移镜心）
    const sideSign = lh ? -1 : 1;
    const scopeR = minDim * 0.43;
    if (key === 'sniper1' || key === 'sniper2') {
      ctx.fillStyle = 'rgba(5, 7, 10, 0.92)';
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.arc(cx, cy, scopeR, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#1e2632';
      ctx.lineWidth = Math.max(2, 3 * pxScale);
      ctx.beginPath();
      ctx.arc(cx, cy, scopeR, 0, Math.PI * 2);
      ctx.stroke();
    } else if (key === 'holo') {
      const hw = minDim * 0.46;
      const hh = minDim * 0.36;
      ctx.strokeStyle = '#1d2430';
      ctx.lineWidth = Math.max(3, 5 * pxScale);
      ctx.strokeRect(cx - hw, cy - hh, hw * 2, hh * 2);
      // 侧方亮度键（随左右手镜像，镜心不变）
      ctx.fillStyle = '#2d3748';
      ctx.fillRect(cx + sideSign * (hw + 2 * pxScale) - 3 * pxScale, cy - 8 * pxScale, 6 * pxScale, 16 * pxScale);
    } else {
      ctx.strokeStyle = '#1b222c';
      ctx.lineWidth = Math.max(3, 4.5 * pxScale);
      ctx.beginPath();
      ctx.arc(cx, cy, scopeR, 0, Math.PI * 2);
      ctx.stroke();
      // 侧方风偏旋钮（随左右手镜像，镜心不变）
      ctx.fillStyle = '#2b3442';
      ctx.fillRect(cx + sideSign * (scopeR + 1 * pxScale) - 3 * pxScale, cy - 6 * pxScale, 6 * pxScale, 12 * pxScale);
    }

    // 4. 绘制对应槽位分划（颜色 / 中心点 / 线宽即时生效）
    ctx.strokeStyle = prof.color;
    ctx.fillStyle = prof.color;
    ctx.lineCap = 'round';

    if (key === 'reddot') {
      const gap = 12 * pxScale;
      const len = 26 * pxScale;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(cx - gap - len, cy); ctx.lineTo(cx - gap, cy);
      ctx.moveTo(cx + gap, cy); ctx.lineTo(cx + gap + len, cy);
      ctx.moveTo(cx, cy + gap); ctx.lineTo(cx, cy + gap + len);
      ctx.stroke();
      if (prof.centerDot) {
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.5, lw * 1.15), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (key === 'holo') {
      const ringR = 22 * pxScale;
      ctx.lineWidth = lw;
      const gapAng = 0.24;
      for (let q = 0; q < 4; q++) {
        const a0 = q * Math.PI * 0.5 + gapAng;
        const a1 = (q + 1) * Math.PI * 0.5 - gapAng;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, a0, a1);
        ctx.stroke();
      }
      if (prof.centerDot) {
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.5, lw * 1.15), 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // sniper1 / sniper2 密位十字线（二档更精细加密刻度）
      const thickOuter = lw * 1.75;
      const innerR = scopeR * (key === 'sniper2' ? 0.52 : 0.42);
      ctx.lineWidth = lw * 0.85;
      ctx.beginPath();
      ctx.moveTo(cx - scopeR, cy); ctx.lineTo(cx + scopeR, cy);
      ctx.moveTo(cx, cy - scopeR); ctx.lineTo(cx, cy + scopeR);
      ctx.stroke();
      // 外侧加粗双工柱
      ctx.lineWidth = thickOuter;
      ctx.beginPath();
      ctx.moveTo(cx - scopeR, cy); ctx.lineTo(cx - innerR, cy);
      ctx.moveTo(cx + innerR, cy); ctx.lineTo(cx + scopeR, cy);
      ctx.moveTo(cx, cy + innerR); ctx.lineTo(cx, cy + scopeR);
      ctx.stroke();
      // 密位刻度
      const ticks = key === 'sniper2' ? 6 : 4;
      const step = innerR / (ticks + 1);
      ctx.lineWidth = Math.max(0.8, lw * 0.75);
      for (let i = 1; i <= ticks; i++) {
        const t = i * step;
        const tw = (i % 2 === 0 ? 4.5 : 2.6) * pxScale;
        ctx.beginPath();
        ctx.moveTo(cx - tw, cy + t); ctx.lineTo(cx + tw, cy + t);
        ctx.moveTo(cx - t, cy - tw * 0.7); ctx.lineTo(cx - t, cy + tw * 0.7);
        ctx.moveTo(cx + t, cy - tw * 0.7); ctx.lineTo(cx + t, cy + tw * 0.7);
        ctx.stroke();
      }
      if (prof.centerDot) {
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.4, lw * 1.05), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. 角标信息（不遮挡镜心）
    ctx.fillStyle = 'rgba(220, 234, 248, 0.86)';
    ctx.font = `${Math.max(10, Math.round(11 * pxScale))}px sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(`${meta.label} · ${dist === 'far' ? '远靶 48m' : '近靶 15m'}`, 8, 16 * pxScale);
    ctx.textAlign = 'right';
    ctx.fillText(`灵敏度 ${prof.sens.toFixed(2)}× · ${lh ? '左手' : '右手'}`, w - 8, 16 * pxScale);
    ctx.restore();
    return result;
  }

  if (typeof Settings !== 'undefined' && typeof Settings.onChange === 'function') {
    Settings.onChange(() => applyProfilesToReticles());
  }

  // 各武器光学/狙击分划规格表（供 ViewModel、HUD 高清 Canvas 狙击镜与后处理统一读取）
  const SCOPE_SPECS = {
    aug: {
      id: 'aug',
      opticType: 'aug',
      is3dAds: true,
      style: '3d_ads',
      reticleStyle: '3d_ads',
      reticle: '1.5× Swarovski 棱镜环点',
      fov: 48,
      stages: [48],
      zoomLevels: [1.5],
      magLabels: ['1.5×'],
      zoomLabels: ['1.5×'],
      eyeDist: 0.098,
      adsVmFov: 36,
      color: '#4cff8a',
      accent: '#c8ffdc',
      accentColor: '#4cff8a',
      lensTint: 'rgba(56, 212, 168, 0.11)',
      blurScale: 0.75,
      rangefinder: false,
      vignette: 0.24,
      chroma: 0.0014,
      dofEdge: 0.20,
    },
    sg553: {
      id: 'sg553',
      opticType: 'sg553',
      is3dAds: true,
      style: '3d_ads',
      reticleStyle: '3d_ads',
      reticle: '2.5× ACOG 红尖顶 BDC',
      fov: 32,
      stages: [32],
      zoomLevels: [2.5],
      magLabels: ['2.5×'],
      zoomLabels: ['2.5×'],
      eyeDist: 0.104,
      adsVmFov: 34,
      color: '#ff2c22',
      accent: '#ffad96',
      accentColor: '#ff2c22',
      lensTint: 'rgba(196, 66, 54, 0.10)',
      blurScale: 0.85,
      rangefinder: false,
      vignette: 0.30,
      chroma: 0.0018,
      dofEdge: 0.26,
    },
    p90: {
      id: 'p90',
      opticType: 'holo',
      is3dAds: true,
      style: '3d_ads',
      reticleStyle: '3d_ads',
      reticle: '1.25× EOTech 全息环点',
      fov: 56,
      stages: [56],
      zoomLevels: [1.25],
      magLabels: ['1.25×'],
      zoomLabels: ['1.25×'],
      eyeDist: 0.088,
      adsVmFov: 45,
      color: '#ff3428',
      accent: '#ffa296',
      accentColor: '#ff3428',
      lensTint: 'rgba(72, 188, 212, 0.08)',
      blurScale: 0.45,
      rangefinder: false,
      vignette: 0.14,
      chroma: 0.0006,
      dofEdge: 0.10,
    },
    vector: {
      id: 'vector',
      opticType: 'holo',
      is3dAds: true,
      style: '3d_ads',
      reticleStyle: '3d_ads',
      reticle: '1.25× 反射式全息快瞄',
      fov: 56,
      stages: [56],
      zoomLevels: [1.25],
      magLabels: ['1.25×'],
      zoomLabels: ['1.25×'],
      eyeDist: 0.086,
      adsVmFov: 45,
      color: '#24ecff',
      accent: '#b6faff',
      accentColor: '#24ecff',
      lensTint: 'rgba(42, 204, 224, 0.09)',
      blurScale: 0.45,
      rangefinder: false,
      vignette: 0.14,
      chroma: 0.0006,
      dofEdge: 0.10,
    },
    ssg08: {
      id: 'ssg08',
      opticType: 'sniper',
      is3dAds: false,
      style: 'cs2_duplex',
      reticleStyle: 'cs2_duplex',
      reticle: 'SSG 08 CS2 战术密位镜',
      fov: 40,
      stages: [40, 15],
      zoomLevels: [2.2, 6.0],
      magLabels: ['2.2×', '6.0×'],
      zoomLabels: ['2.2×', '6.0×'],
      eyeDist: 0.095,
      color: '#d8f4ff',
      accent: '#3dff9e',
      accentColor: '#3dff9e',
      lensTint: 'rgba(54, 198, 178, 0.12)',
      blurScale: 0.85,
      vignette: 0.86,
      chroma: 0.0028,
      dofEdge: 0.25,
      bdcTicks: 5,
      windageTicks: 5,
      christmasTree: false,
      rangefinder: false,
    },
    awp: {
      id: 'awp',
      opticType: 'sniper',
      is3dAds: false,
      style: 'cs2_duplex',
      reticleStyle: 'cs2_duplex',
      reticle: 'AWP CS2 精雕双阶密位镜',
      fov: 40,
      stages: [40, 12],
      zoomLevels: [2.5, 8.0],
      magLabels: ['2.5×', '8.0×'],
      zoomLabels: ['2.5×', '8.0×'],
      eyeDist: 0.095,
      color: '#e8f4ff',
      accent: '#ff4838',
      accentColor: '#ff4838',
      lensTint: 'rgba(42, 168, 212, 0.14)',
      blurScale: 1.0,
      vignette: 0.90,
      chroma: 0.0034,
      dofEdge: 0.30,
      bdcTicks: 6,
      windageTicks: 6,
      christmasTree: false,
      rangefinder: false,
    },
    scar20: {
      id: 'scar20',
      opticType: 'sniper',
      is3dAds: false,
      style: 'scar_bdc',
      reticleStyle: 'scar_bdc',
      reticle: 'SCAR-20 战术尖顶弹道镜',
      fov: 40,
      stages: [40, 15],
      zoomLevels: [2.5, 6.0],
      magLabels: ['2.5×', '6.0×'],
      zoomLabels: ['2.5×', '6.0×'],
      eyeDist: 0.095,
      color: '#ffebd0',
      accent: '#ff9e2c',
      accentColor: '#ff9e2c',
      lensTint: 'rgba(218, 152, 52, 0.11)',
      blurScale: 0.95,
      vignette: 0.85,
      chroma: 0.0026,
      dofEdge: 0.24,
      bdcTicks: 6,
      windageTicks: 5,
      christmasTree: true,
      rangefinder: false,
    },
    barrett: {
      id: 'barrett',
      opticType: 'sniper',
      is3dAds: false,
      style: 'barrett_cf',
      reticleStyle: 'barrett_cf',
      reticle: 'M82A1 反器材圣诞树测距镜',
      fov: 36,
      stages: [36, 10],
      zoomLevels: [4.0, 8.0],
      magLabels: ['4.0×', '8.0×'],
      zoomLabels: ['4.0×', '8.0×'],
      eyeDist: 0.095,
      color: '#ffe8d8',
      accent: '#ff2e24',
      accentColor: '#ff2e24',
      lensTint: 'rgba(186, 56, 48, 0.13)',
      blurScale: 1.15,
      vignette: 0.92,
      chroma: 0.0038,
      dofEdge: 0.32,
      bdcTicks: 8,
      windageTicks: 6,
      christmasTree: true,
      rangefinder: true,
    },
  };

  // 独立军工阳极氧化黑光学镜体材质（绝不被枪械皮肤覆盖成哑光橙/彩虹块）
  function getOpticBodyMat() {
    if (_opticBodyMat) return _opticBodyMat;
    _opticBodyMat = new THREE.MeshStandardMaterial({
      color: 0x161a21,
      roughness: 0.34,
      metalness: 0.82,
      envMapIntensity: 1.35,
    });
    _opticBodyMat.userData.paintZone = 'rawMetal';
    return _opticBodyMat;
  }
  function getOpticRingMat() {
    if (_opticRingMat) return _opticRingMat;
    _opticRingMat = new THREE.MeshStandardMaterial({
      color: 0x222732,
      roughness: 0.28,
      metalness: 0.88,
      envMapIntensity: 1.50,
    });
    _opticRingMat.userData.paintZone = 'rawMetal';
    return _opticRingMat;
  }
  function getFiberRedMat() {
    if (_fiberRedMat) return _fiberRedMat;
    _fiberRedMat = new THREE.MeshStandardMaterial({
      color: 0xff3626,
      emissive: 0xff1e12,
      emissiveIntensity: 3.2,
      roughness: 0.14,
      metalness: 0.05,
    });
    return _fiberRedMat;
  }
  function getSightGreenMat() {
    if (_sightGreenMat) return _sightGreenMat;
    _sightGreenMat = new THREE.MeshStandardMaterial({
      color: 0x6cff96,
      emissive: 0x22ff5e,
      emissiveIntensity: 2.2,
      roughness: 0.16,
      metalness: 0.05,
    });
    return _sightGreenMat;
  }

  // 多层增透镀膜清澈光学玻璃（中央高透，仅边缘泛淡淡冷蓝/青反光，彻底无雾化）
  function getGlassMat() {
    if (_glassMat) return _glassMat;
    _glassMat = new THREE.ShaderMaterial({
      uniforms: {
        uTint: { value: new THREE.Color(0x36d4c8) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTint;
        varying vec2 vUv;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          float rim = smoothstep(0.68, 1.0, r);
          float sheen = smoothstep(0.74, 0.99, dot(p, vec2(-0.55, 0.84)));
          float alpha = rim * 0.045 + sheen * 0.025;
          vec3 col = uTint * (0.22 + rim * 0.52 + sheen * 0.78);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    return _glassMat;
  }

  // 消光哑黑光学内膛材质（BackSide 保证内壁深邃消光，无杂散亮条）
  function getInnerTubeMat() {
    if (_innerTubeMat) return _innerTubeMat;
    _innerTubeMat = new THREE.MeshStandardMaterial({
      color: 0x06070a,
      roughness: 0.96,
      metalness: 0.08,
      envMapIntensity: 0.18,
      side: THREE.BackSide,
    });
    return _innerTubeMat;
  }

  // 64 段超薄高精度中空光学镜筒（外阳极氧化壳 + 内消光膛 + 倒角前后薄壁端环）
  function addHollowTube(parent, rOuterFront, rOuterBack, rInnerFront, rInnerBack, len, zCenter, outerMat, seg = 64) {
    // CylinderGeometry(radiusTop, radiusBottom) 经 rotateX(+PI/2) 后：top(+Y) 映射到 +Z(后端/目镜)，bottom(-Y) 映射到 -Z(前端/物镜)
    const outGeo = new THREE.CylinderGeometry(rOuterBack, rOuterFront, len, seg, 1, true);
    outGeo.rotateX(Math.PI * 0.5);
    const outMesh = new THREE.Mesh(outGeo, outerMat);
    outMesh.position.z = zCenter;
    parent.add(outMesh);

    const inGeo = new THREE.CylinderGeometry(rInnerBack, rInnerFront, len * 0.998, seg, 1, true);
    inGeo.rotateX(Math.PI * 0.5);
    const inMesh = new THREE.Mesh(inGeo, getInnerTubeMat());
    inMesh.position.z = zCenter;
    parent.add(inMesh);

    // 前/后超薄中空端环（保证零封口、完美闭合壁厚）
    const ringF = new THREE.Mesh(new THREE.RingGeometry(rInnerFront, rOuterFront, seg), outerMat);
    ringF.position.z = zCenter - len * 0.5;
    ringF.rotation.y = Math.PI;
    parent.add(ringF);

    const ringB = new THREE.Mesh(new THREE.RingGeometry(rInnerBack, rOuterBack, seg), outerMat);
    ringB.position.z = zCenter + len * 0.5;
    parent.add(ringB);
  }

  // 视差准直自发光分划 Shader 工厂（严格裁剪在孔径 r<=0.92 内 + CS2 速度动态模糊 uBlur）
  // mode: 0=AUG 1.5x Swarovski, 1=SG553 2.5x ACOG Chevron+BDC, 2=Holo EOTech 65-MOA Ring+1-MOA Dot
  function createReticleMaterial(mode, colorHex, accentHex, blurScale = 0.8) {
    const cacheKey = `${mode}|${colorHex || 0}|${accentHex || 0}|${blurScale}`;
    const existing = RETICLE_MAT_CACHE.get(cacheKey);
    if (existing) {
      return existing;
    }
    const slot = mode >= 1.5 ? 'holo' : 'reddot';
    const initProf = getProfile(slot, 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uAds: { value: 0.0 },
        uBlur: { value: 0.0 },
        uParallax: { value: new THREE.Vector2(0, 0) },
        uMode: { value: mode },
        uColor: { value: new THREE.Color(initProf.color || colorHex || 0x4cff8a) },
        uAccent: { value: new THREE.Color(accentHex || 0xc8ffdc) },
        uLineWidth: { value: initProf.lineWidth },
        uCenterDot: { value: initProf.centerDot ? 1.0 : 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uAds;
        uniform float uBlur;
        uniform vec2 uParallax;
        uniform float uMode;
        uniform vec3 uColor;
        uniform vec3 uAccent;
        uniform float uLineWidth;
        uniform float uCenterDot;
        varying vec2 vUv;

        float segDist(vec2 p, vec2 a, vec2 b) {
          vec2 pa = p - a, ba = b - a;
          float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
          return length(pa - ba * h);
        }

        void main() {
          vec2 raw = (vUv - 0.5) * 2.0;

          vec2 footprint = max(fwidth(raw), vec2(0.00001));
          // 严格硬裁剪在透镜内孔径 (r <= 0.92 圆形，或全息圆角矩形内) —— 彻底杜绝分划溢出到金属镜壁！
          float aperture = 1.0;
          if (uMode < 1.5) {
            aperture = 1.0 - smoothstep(0.88, 0.92, length(raw));
          } else {
            vec2 q = abs(raw) - vec2(0.84, 0.80);
            float boxD = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
            aperture = 1.0 - smoothstep(0.05, 0.11, boxD);
          }
          if (aperture <= 0.002) discard;

          // 分划以视窗短轴为单位。全息窗横纵比由屏幕导数校正。
          float px = max(footprint.x, footprint.y);
          vec2 p = (raw - uParallax * (1.0 - uAds) * 0.16) * px / footprint;
          float r = length(p);
          float blur = clamp(uBlur, 0.0, 1.0);
          float aa = max(0.002, px * (0.85 + blur * 0.6));
          float lwMul = clamp(uLineWidth, 0.5, 3.0);
          float w = max(0.0022, px * 0.54) * lwMul;
          float dotR = max(0.007, 1.38 * px) * (0.7 + 0.3 * lwMul);
          float d = uCenterDot > 0.5 ? (r - dotR) : 10.0;
          if (uMode < 0.5) {
            // AUG 采用三条断开的细短线，目标头部上方留空。
            vec2 q = vec2(abs(p.x), p.y);
            float arm = segDist(q, vec2(0.105, 0.0), vec2(0.28, 0.0));
            float post = segDist(q, vec2(0.0, -0.105), vec2(0.0, -0.28));
            d = min(d, min(arm, post) - w);
          } else if (uMode < 1.5) {
            // SG 553 红尖顶，尖端在光轴上，保留两条短距离参考线。
            vec2 q = vec2(abs(p.x), p.y);
            float chev = segDist(q, vec2(0.0), vec2(0.060, -0.058)) - w * 1.45;
            d = min(d, chev);
            d = min(d, segDist(q, vec2(0.0, -0.16), vec2(0.044, -0.16)) - w);
            d = min(d, segDist(q, vec2(0.0, -0.25), vec2(0.027, -0.25)) - w);
          } else {
            // 四段开口圆环，无中心 atan(0,0) 奇点。
            float ring = max(abs(r - 0.178) - w, 0.026 - min(abs(p.x), abs(p.y)));
            d = min(d, ring);
          }
          float core = 1.0 - smoothstep(-aa * 0.5, aa * 0.5, d);
          float ink = 1.0 - smoothstep(0.0, aa * 1.65, d);
          float alpha = ink * aperture * smoothstep(0.65, 0.92, uAds) * (1.0 - 0.18 * blur);
          if (alpha < 0.008) discard;
          // 正常混合与深色描边，在雪地、天空和暗处都能读清，亮度低于 Bloom 阈值。
          vec3 col = mix(vec3(0.008), mix(uColor, uAccent, 0.08) * 1.23, core);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    mat.userData.isOpticReticle = true;
    mat.userData.opticMode = mode;
    mat.userData.blurScale = blurScale;
    mat.userData.reticleCacheKey = cacheKey;
    if (typeof mat.addEventListener === 'function') {
      mat.addEventListener('dispose', () => {
        if (RETICLE_MAT_CACHE.get(cacheKey) === mat) {
          RETICLE_MAT_CACHE.delete(cacheKey);
        }
        const idx = RETICLE_MATS.indexOf(mat);
        if (idx !== -1) RETICLE_MATS.splice(idx, 1);
      });
    }
    while (RETICLE_MATS.length >= MAX_RETICLE_MATS) {
      const oldest = RETICLE_MATS.shift();
      if (oldest) {
        const oldKey = oldest.userData && oldest.userData.reticleCacheKey;
        if (oldKey && RETICLE_MAT_CACHE.get(oldKey) === oldest) {
          RETICLE_MAT_CACHE.delete(oldKey);
        }
        if (typeof oldest.dispose === 'function') oldest.dispose();
      }
    }
    RETICLE_MAT_CACHE.set(cacheKey, mat);
    RETICLE_MATS.push(mat);
    return mat;
  }

  function disposeReticleMaterials() {
    const mats = RETICLE_MATS.splice(0, RETICLE_MATS.length);
    RETICLE_MAT_CACHE.clear();
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (m && typeof m.dispose === 'function') m.dispose();
    }
  }

  function getReticleMaterialCount() {
    return RETICLE_MATS.length;
  }

  function makeBox(w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    return m;
  }

  // -------------------- 1. AUG 1.5× 施华洛世奇超薄 64 段宽视野棱镜 --------------------
  function buildAugOptic() {
    const grp = new THREE.Group();
    grp.name = 'optic_aug';
    const bodyMat = getOpticBodyMat();
    const ringMat = getOpticRingMat();
    const sightGreen = getSightGreenMat();

    // 按眼距和筒长匹配前后孔径的投影视角，减少内壁遮挡。
    const axisY = 0.062;
    const tubeLen = 0.072;
    const rBackIn = 0.0190, rBackOut = 0.0202;
    const rFrontIn = 0.0320, rFrontOut = 0.0332;

    // 一体化倾斜提把支柱（底部贴合上机匣 y=0，顶面严控在 y=0.036 以下）
    grp.add(makeBox(0.018, 0.034, 0.020, ringMat, 0, 0.017, 0.028, -0.22));
    grp.add(makeBox(0.014, 0.031, 0.010, ringMat, 0, 0.0155, -0.024, 0.17));
    grp.add(makeBox(0.020, 0.009, 0.068, bodyMat, 0, 0.005, 0));

    const scopeGrp = new THREE.Group();
    scopeGrp.position.set(0, axisY, 0);
    grp.add(scopeGrp);

    // 宽口锥形镜筒
    addHollowTube(scopeGrp, rFrontOut, rBackOut, rFrontIn, rBackIn, tubeLen, 0, bodyMat, 64);
    // 前/后超薄机加工滚花加强环（严格位于外筒壁外侧，绝不侵入内膛）
    const collarF = new THREE.Mesh(new THREE.CylinderGeometry(rFrontOut + 0.0011, rFrontOut + 0.0011, 0.010, 64, 1, true), ringMat);
    collarF.rotation.x = Math.PI * 0.5;
    collarF.position.z = -tubeLen * 0.5 + 0.006;
    scopeGrp.add(collarF);
    const collarB = new THREE.Mesh(new THREE.CylinderGeometry(rBackOut + 0.0010, rBackOut + 0.0010, 0.008, 64, 1, true), ringMat);
    collarB.rotation.x = Math.PI * 0.5;
    collarB.position.z = tubeLen * 0.5 - 0.005;
    scopeGrp.add(collarB);

    // 侧面风偏和顶部俯仰调节旋钮
    const windage = new THREE.Mesh(new THREE.CylinderGeometry(0.0046, 0.0050, 0.007, 16), ringMat);
    windage.rotation.z = Math.PI * 0.5;
    windage.position.set(0.0304, 0.0, 0.0);
    scopeGrp.add(windage);
    const elev = new THREE.Mesh(new THREE.CylinderGeometry(0.0046, 0.0050, 0.006, 16), ringMat);
    elev.position.set(0.0, 0.0299, 0.0);
    scopeGrp.add(elev);
    // 顶部应急微机械照门/荧光准星（严格位于外筒顶部之上）
    scopeGrp.add(makeBox(0.007, 0.005, 0.006, ringMat, 0, rBackOut + 0.003, tubeLen * 0.36));
    scopeGrp.add(makeBox(0.003, 0.006, 0.004, ringMat, 0, rFrontOut + 0.003, -tubeLen * 0.38));
    scopeGrp.add(makeBox(0.0022, 0.0022, 0.0026, sightGreen, 0, rFrontOut + 0.0065, -tubeLen * 0.38));

    // 前置清澈增透镀膜镜片
    const lensF = new THREE.Mesh(new THREE.CircleGeometry(rFrontIn - 0.0003, 64), getGlassMat());
    lensF.position.set(0, 0, -tubeLen * 0.5 + 0.0015);
    scopeGrp.add(lensF);

    // 1.5× 施华洛世奇视差发光分划：置于前孔径平面 (z = -0.034)，严格裁剪在 rFrontIn*0.92 内，零溢出镜壁！
    const retMat = createReticleMaterial(0, 0x4cff8a, 0xd4ffe4, SCOPE_SPECS.aug.blurScale);
    const retMesh = new THREE.Mesh(new THREE.CircleGeometry(rFrontIn * 0.96, 64), retMat);
    retMesh.name = 'aug_reticle';
    retMesh.position.set(0, 0, -tubeLen * 0.5 + 0.0025);
    retMesh.renderOrder = 4;
    scopeGrp.add(retMesh);

    const adsAnchor = new THREE.Object3D();
    adsAnchor.name = 'adsAnchor';
    adsAnchor.position.set(0, axisY, tubeLen * 0.5);
    grp.add(adsAnchor);

    return { group: grp, adsAnchor, reticleMat: retMat, opticType: 'aug', eyeDist: SCOPE_SPECS.aug.eyeDist };
  }

  // -------------------- 2. SG 553 2.5× Trijicon ACOG 64 段超薄宽视野棱镜 --------------------
  function buildSg553Optic() {
    const grp = new THREE.Group();
    grp.name = 'optic_sg553';
    const bodyMat = getOpticBodyMat();
    const ringMat = getOpticRingMat();
    const fiberMat = getFiberRedMat();

    const axisY = 0.060;
    const tubeLen = 0.070;
    const rBackIn = 0.0188, rBackOut = 0.0200;
    const rFrontIn = 0.0320, rFrontOut = 0.0332;

    // 低轮廓皮卡汀尼快拆底座 + 双侧面锁紧手拧螺母
    grp.add(makeBox(0.022, 0.018, 0.058, ringMat, 0, 0.009, 0));
    grp.add(makeBox(0.014, 0.016, 0.016, bodyMat, 0, 0.025, 0));
    for (const tz of [-0.018, 0.018]) {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.027, 12), ringMat);
      bolt.rotation.z = Math.PI * 0.5;
      bolt.position.set(0, 0.008, tz);
      grp.add(bolt);
    }

    const scopeGrp = new THREE.Group();
    scopeGrp.position.set(0, axisY, 0);
    grp.add(scopeGrp);

    // 宽口锥形镜筒
    addHollowTube(scopeGrp, rFrontOut, rBackOut, rFrontIn, rBackIn, tubeLen, 0, bodyMat, 64);
    const bellCollar = new THREE.Mesh(new THREE.CylinderGeometry(rFrontOut + 0.0012, rFrontOut + 0.0012, 0.012, 64, 1, true), ringMat);
    bellCollar.rotation.x = Math.PI * 0.5;
    bellCollar.position.z = -tubeLen * 0.5 + 0.006;
    scopeGrp.add(bellCollar);

    // 标志性顶部红导光光纤管 + 两侧精雕铝护翼（严格始于 rOuter 之上，绝不穿入内膛）
    const fiber = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.046, 12), fiberMat);
    fiber.rotation.x = Math.PI * 0.5;
    fiber.position.set(0, rFrontOut + 0.0028, -0.006);
    scopeGrp.add(fiber);
    for (const sx of [-1, 1]) {
      scopeGrp.add(makeBox(0.0020, 0.0052, 0.042, ringMat, sx * 0.0046, rFrontOut + 0.0018, -0.006));
    }
    // 顶部与右侧调节帽
    const sideCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0048, 0.0065, 16), ringMat);
    sideCap.rotation.z = Math.PI * 0.5;
    sideCap.position.set(0.0288, 0.0, 0.004);
    scopeGrp.add(sideCap);
    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0044, 0.0046, 0.006, 16), ringMat);
    topCap.position.set(0, 0.0258, 0.020);
    scopeGrp.add(topCap);

    // 前置增透玻璃
    const lensF = new THREE.Mesh(new THREE.CircleGeometry(rFrontIn - 0.0003, 64), getGlassMat());
    lensF.position.set(0, 0, -tubeLen * 0.5 + 0.0015);
    scopeGrp.add(lensF);

    // 2.5× 锐利红尖顶 (Chevron) + BDC 分划（前置孔径平面，严格裁剪 r<=0.92，零溢出镜壁！）
    const retMat = createReticleMaterial(1, 0xff2a20, 0xffb49a, SCOPE_SPECS.sg553.blurScale);
    const retMesh = new THREE.Mesh(new THREE.CircleGeometry(rFrontIn * 0.96, 64), retMat);
    retMesh.name = 'sg553_reticle';
    retMesh.position.set(0, 0, -tubeLen * 0.5 + 0.0025);
    retMesh.renderOrder = 4;
    scopeGrp.add(retMesh);

    const adsAnchor = new THREE.Object3D();
    adsAnchor.name = 'adsAnchor';
    adsAnchor.position.set(0, axisY, tubeLen * 0.5);
    grp.add(adsAnchor);

    return { group: grp, adsAnchor, reticleMat: retMat, opticType: 'sg553', eyeDist: SCOPE_SPECS.sg553.eyeDist };
  }

  // -------------------- 3. P90 / Vector 极简超薄开放式 EOTech/微反射 1.25× 快瞄镜 --------------------
  function buildHoloOptic(M, opts = {}) {
    const grp = new THREE.Group();
    grp.name = 'optic_holo';
    const hoodMat = getOpticBodyMat();
    const accentMat = getOpticRingMat();

    // 开放式浅框，减少侧壁和电池舱侵入视窗。
    const winW = opts.width || 0.038;
    const winH = opts.height || 0.030;
    const hoodLen = opts.length || 0.020;
    const baseH = 0.0048;
    const wallT = 0.0012;
    const winBottom = baseH + 0.0024;
    const axisY = winBottom + winH * 0.5;

    // 紧凑低轮廓皮卡汀尼快拆底座 + 前伸电池舱（绝不凸入玻璃视窗！）
    grp.add(makeBox(winW + 0.002, baseH, 0.012, accentMat, 0, baseH * 0.5, -0.002));
    // 左侧快拆锁扣
    grp.add(makeBox(0.0032, 0.006, 0.018, accentMat, -(winW * 0.5 + 0.003), baseH * 0.5, -0.004));

    // 圆角薄壁外罩
    const hw = winW * 0.5;
    const ow = hw + wallT;
    const rC = 0.0055;
    const archShape = new THREE.Shape();
    archShape.moveTo(-ow, winBottom - 0.001);
    archShape.lineTo(-ow, winBottom + winH - rC);
    archShape.quadraticCurveTo(-ow, winBottom + winH + wallT, -ow + rC + wallT, winBottom + winH + wallT);
    archShape.lineTo(ow - rC - wallT, winBottom + winH + wallT);
    archShape.quadraticCurveTo(ow, winBottom + winH + wallT, ow, winBottom + winH - rC);
    archShape.lineTo(ow, winBottom - 0.001);
    archShape.lineTo(hw, winBottom - 0.001);
    archShape.lineTo(hw, winBottom + winH - rC * 0.85);
    archShape.quadraticCurveTo(hw, winBottom + winH, hw - rC, winBottom + winH);
    archShape.lineTo(-hw + rC, winBottom + winH);
    archShape.quadraticCurveTo(-hw, winBottom + winH, -hw, winBottom + winH - rC * 0.85);
    archShape.lineTo(-hw, winBottom - 0.001);
    archShape.closePath();

    const hoodGeo = new THREE.ExtrudeGeometry(archShape, {
      depth: hoodLen,
      bevelEnabled: true,
      bevelThickness: 0.00035,
      bevelSize: 0.0003,
      bevelSegments: 2,
      curveSegments: 12,
    });
    hoodGeo.translate(0, 0, -hoodLen * 0.5);
    const hoodMesh = new THREE.Mesh(hoodGeo, hoodMat);
    grp.add(hoodMesh);

    // 底部纤薄窗框压条（与底座平齐，不阻挡一毫米视窗）
    grp.add(makeBox(winW + 0.002, 0.0018, hoodLen * 0.92, accentMat, 0, winBottom - 0.0008, 0));
    // 两侧超微亮度调节按键（位于外壁之外）
    for (const sx of [-1, 1]) {
      grp.add(makeBox(0.0014, 0.0042, 0.0045, accentMat, sx * (ow + 0.0007), winBottom + 0.006, 0.003));
    }

    // 清澈镀膜全息镜片
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(winW - 0.0008, winH - 0.0008), getGlassMat());
    glass.position.set(0, axisY, -0.0015);
    grp.add(glass);

    // 1.25× 极锐全息环点分划 Shader（严格裁剪在圆角矩形窗内）
    const colorHex = opts.color != null ? opts.color : 0xff3428;
    const accentHex = opts.accent != null ? opts.accent : 0xffb2a6;
    const retMat = createReticleMaterial(2, colorHex, accentHex, 0.45);
    const retMesh = new THREE.Mesh(new THREE.PlaneGeometry(winW * 0.95, winH * 0.95), retMat);
    retMesh.name = 'holo_reticle';
    retMesh.position.set(0, axisY, 0.0);
    retMesh.renderOrder = 4;
    grp.add(retMesh);

    const adsAnchor = new THREE.Object3D();
    adsAnchor.name = 'adsAnchor';
    adsAnchor.position.set(0, axisY, hoodLen * 0.5);
    grp.add(adsAnchor);

    const eyeDist = opts.eyeDist || SCOPE_SPECS.p90.eyeDist;
    return { group: grp, adsAnchor, reticleMat: retMat, opticType: 'holo', eyeDist };
  }

  // -------------------- 4. 狙击枪 3D 精密阳极氧化高倍瞄准镜外模 --------------------
  function buildSniperScope(M, opts = {}) {
    const grp = new THREE.Group();
    grp.name = 'optic_sniper';
    // 强制采用独立军工哑光黑阳极氧化镜体与精雕铝镜环（绝不随皮肤变哑光橙块）
    const tubeMat = getOpticBodyMat();
    const ringMat = getOpticRingMat();

    const heavy = !!opts.heavy;
    const len = opts.length || (heavy ? 0.34 : 0.28);
    const tubeR = heavy ? 0.0175 : 0.0155;
    const objR = heavy ? 0.030 : 0.0255;
    const ocuR = heavy ? 0.023 : 0.021;
    const axisY = opts.axisY || 0.062;

    // 双重型 CNC 镂空悬臂镜环支架 + 锁紧螺栓
    for (const rz of [-len * 0.23, len * 0.21]) {
      grp.add(makeBox(0.020, axisY - tubeR * 0.85, 0.020, ringMat, 0, (axisY - tubeR * 0.85) * 0.5, rz));
      const clampRing = new THREE.Mesh(new THREE.CylinderGeometry(tubeR + 0.0038, tubeR + 0.0038, 0.020, 32, 1, true), ringMat);
      clampRing.rotation.x = Math.PI * 0.5;
      clampRing.position.set(0, axisY, rz);
      grp.add(clampRing);
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.028, 10), tubeMat);
      screw.rotation.z = Math.PI * 0.5;
      screw.position.set(0, 0.010, rz);
      grp.add(screw);
    }

    const scopeGrp = new THREE.Group();
    scopeGrp.position.set(0, axisY, 0);
    grp.add(scopeGrp);

    // 48 段高精度中空主镜筒 + 喇叭物镜遮光罩 + 目镜调焦环（完全中空）
    addHollowTube(scopeGrp, tubeR, tubeR, tubeR - 0.0024, tubeR - 0.0024, len * 0.56, 0, tubeMat, 48);
    addHollowTube(scopeGrp, objR, tubeR, objR - 0.0026, tubeR - 0.0024, len * 0.28, -len * 0.42, tubeMat, 48);
    addHollowTube(scopeGrp, tubeR, ocuR, tubeR - 0.0024, ocuR - 0.0026, len * 0.22, len * 0.39, tubeMat, 48);

    // 仰角 / 风偏 / 视差三向精密滚花战术调节鼓（严格始于 tubeR 之外，零穿模）
    const tElev = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0092, 0.015, 20), ringMat);
    tElev.position.set(0, tubeR + 0.0075, -0.008);
    scopeGrp.add(tElev);
    const tWind = new THREE.Mesh(new THREE.CylinderGeometry(0.0082, 0.0088, 0.014, 20), ringMat);
    tWind.rotation.z = Math.PI * 0.5;
    tWind.position.set(tubeR + 0.0072, 0, -0.008);
    scopeGrp.add(tWind);
    const tPara = new THREE.Mesh(new THREE.CylinderGeometry(0.0078, 0.0084, 0.013, 20), ringMat);
    tPara.rotation.z = Math.PI * 0.5;
    tPara.position.set(-(tubeR + 0.0068), 0, -0.008);
    scopeGrp.add(tPara);
    // 倍率快调拨杆
    scopeGrp.add(makeBox(0.0036, 0.014, 0.0046, ringMat, 0.014, 0.014, len * 0.26, 0, 0, -0.65));

    // 多层镀膜物镜/目镜玻璃
    const lensF = new THREE.Mesh(new THREE.CircleGeometry(objR - 0.0028, 48), getGlassMat());
    lensF.position.set(0, 0, -len * 0.54);
    scopeGrp.add(lensF);
    const lensB = new THREE.Mesh(new THREE.CircleGeometry(ocuR - 0.0028, 48), getGlassMat());
    lensB.position.set(0, 0, len * 0.48);
    scopeGrp.add(lensB);

    const adsAnchor = new THREE.Object3D();
    adsAnchor.name = 'adsAnchor';
    adsAnchor.position.set(0, axisY, len * 0.50);
    grp.add(adsAnchor);

    return { group: grp, adsAnchor, reticleMat: null, opticType: 'sniper', eyeDist: 0.095 };
  }

  function build(type, M, opts = {}) {
    if (type === 'aug') return buildAugOptic(M, opts);
    if (type === 'sg553') return buildSg553Optic(M, opts);
    if (type === 'holo') return buildHoloOptic(M, opts);
    if (type === 'sniper') return buildSniperScope(M, opts);
    return null;
  }

  function getScopeSpec(weaponId) {
    return SCOPE_SPECS[weaponId] || null;
  }

  function is3dOptic(weaponId) {
    const s = SCOPE_SPECS[weaponId];
    return !!(s && s.is3dAds);
  }

  // 统一更新第一人称分划。时间参数保留，兼容旧版调用。
  function updateOptics(dt, time, state) {
    const ads = state && typeof state.adsAmount === 'number' ? clamp(state.adsAmount, 0, 1) : 0;
    const px = state && typeof state.swayX === 'number' ? clamp(state.swayX * 1.35, -0.40, 0.40) : 0;
    const py = state && typeof state.swayY === 'number' ? clamp(state.swayY * 1.35, -0.40, 0.40) : 0;
    const mv = state && typeof state.moveFrac === 'number' ? clamp(state.moveFrac, 0, 1.5) : 0;
    const baseBlur = state && typeof state.blur === 'number'
      ? clamp(state.blur, 0, 1)
      : clamp(Math.max(0, mv - 0.18) * 0.95, 0, 1);

    _runtimeState.adsAmount = ads;
    _runtimeState.swayX = px;
    _runtimeState.swayY = py;
    _runtimeState.moveFrac = mv;
    _runtimeState.blur = baseBlur;
    if (state && state.weaponId) _runtimeState.weaponId = state.weaponId;

    for (let i = 0; i < RETICLE_MATS.length; i++) {
      const m = RETICLE_MATS[i];
      if (!m || !m.uniforms) continue;
      m.uniforms.uAds.value = ads;
      m.uniforms.uParallax.value.set(px, py);
      if (m.uniforms.uBlur) {
        const bs = (m.userData && m.userData.blurScale) || 0.8;
        m.uniforms.uBlur.value = clamp(baseBlur * bs, 0, 1);
      }
    }
  }

  function getRuntimeState() {
    return _runtimeState;
  }

  // 返回后处理光学景深暗角与色散参数
  function getVignetteParams(weaponId, adsAmount = 0, moveFrac = 0) {
    const spec = SCOPE_SPECS[weaponId];
    const k = clamp(Number(adsAmount) || 0, 0, 1);
    if (!spec || k <= 0.001) {
      return { vignette: 0, chroma: 0, blur: 0, dofEdge: 0, is3dAds: false };
    }
    const mv = clamp(Number(moveFrac) || 0, 0, 1.5);
    return {
      vignette: (spec.vignette || 0.22) * k,
      chroma: spec.chroma * k * 0.25,
      blur: spec.is3dAds ? Math.max(0, mv - 0.2) * 0.035 * k : Math.max(0, mv - 0.15) * 0.35 * k,
      dofEdge: (spec.dofEdge || 0.18) * k,
      is3dAds: !!spec.is3dAds,
    };
  }

  return {
    SCOPE_SPECS,
    OPTIC_SLOTS,
    OPTIC_SLOT_META,
    resolveOpticSlot,
    getProfile,
    getSensitivity,
    applyProfilesToReticles,
    renderCalibrationPreview,
    build,
    buildAugOptic,
    buildSg553Optic,
    buildHoloOptic,
    buildSniperScope,
    getScopeSpec,
    is3dOptic,
    updateOptics,
    getRuntimeState,
    getVignetteParams,
    disposeReticleMaterials,
    getReticleMaterialCount,
  };
})();
