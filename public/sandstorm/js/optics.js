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
  let _opticTime = 0;

  const _runtimeState = {
    adsAmount: 0,
    swayX: 0,
    swayY: 0,
    blur: 0,
    moveFrac: 0,
    weaponId: '',
  };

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
      adsVmFov: 54,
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
      adsVmFov: 54,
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
          float sheen = smoothstep(0.74, 0.99, dot(normalize(p + vec2(0.0005)), normalize(vec2(-0.55, 0.84))) * r);
          float alpha = 0.014 + rim * 0.11 + sheen * 0.06;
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
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: _opticTime },
        uAds: { value: 0.0 },
        uBlur: { value: 0.0 },
        uParallax: { value: new THREE.Vector2(0, 0) },
        uMode: { value: mode },
        uColor: { value: new THREE.Color(colorHex || 0x4cff8a) },
        uAccent: { value: new THREE.Color(accentHex || 0xc8ffdc) },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vViewLocal;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vec3 nV = normalize(normalMatrix * normal);
          vec3 vV = normalize(-mv.xyz);
          vec3 tV = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
          vec3 bV = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));
          vViewLocal = vec3(dot(vV, tV), dot(vV, bV), dot(vV, nV));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uAds;
        uniform float uBlur;
        uniform vec2 uParallax;
        uniform float uMode;
        uniform vec3 uColor;
        uniform vec3 uAccent;
        varying vec2 vUv;
        varying vec3 vViewLocal;

        float segDist(vec2 p, vec2 a, vec2 b) {
          vec2 pa = p - a, ba = b - a;
          float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
          return length(pa - ba * h);
        }

        void main() {
          vec2 raw = (vUv - 0.5) * 2.0;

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

          // 轻度真实准直视差（抵肩静止时紧锁光轴中心，甩枪时产生克制高阶漂浮感）
          vec2 para = uParallax * mix(0.18, 0.08, uAds) + clamp(vViewLocal.xy * 0.14, vec2(-0.10), vec2(0.10));
          vec2 p = raw - para;
          float r = length(p);

          // CS2 风格移动动态虚化：静止时极锐利纤细，跑动/腾空时平滑软化发散
          float blur = clamp(uBlur, 0.0, 1.0);
          float aa = mix(0.0055, 0.028, blur);
          float crispFade = mix(1.0, 0.66, blur);
          float core = 0.0;
          float glow = 0.0;

          if (uMode < 0.5) {
            // Mode 0: AUG 1.5x 施华洛世奇锐利细环 + 精密细十字 + 中心激光微点
            float ringD = abs(r - 0.19);
            float ringW = mix(0.0055, 0.014, blur);
            float ringLine = 1.0 - smoothstep(ringW, ringW + aa, ringD);
            float dotR = mix(0.013, 0.022, blur);
            float dotC = 1.0 - smoothstep(dotR, dotR + aa, r);
            // 外围纤细双阶准直丝（与内环断开 0.23..0.82，绝不遮挡目标头线）
            float barW = mix(0.0038, 0.011, blur);
            float hBar = (1.0 - smoothstep(barW, barW + aa, abs(p.y))) * smoothstep(0.22, 0.24, abs(p.x)) * (1.0 - smoothstep(0.76, 0.84, abs(p.x)));
            float vBar = (1.0 - smoothstep(barW, barW + aa, abs(p.x))) * smoothstep(0.22, 0.24, abs(p.y)) * (1.0 - smoothstep(0.76, 0.84, abs(p.y)));
            // 细密位副刻度
            float tickH = (1.0 - smoothstep(0.0032, 0.0032 + aa, abs(abs(p.x) - 0.44))) * step(abs(p.y), 0.026);
            float tickV = (1.0 - smoothstep(0.0032, 0.0032 + aa, abs(abs(p.y) - 0.44))) * step(abs(p.x), 0.026);
            core = clamp(ringLine * 0.95 + dotC + (hBar + vBar) * 0.62 + (tickH + tickV) * 0.45, 0.0, 1.0);
            glow = exp(-ringD * mix(28.0, 11.0, blur)) * 0.34 + exp(-r * mix(26.0, 10.0, blur)) * 0.52;
          } else if (uMode < 1.5) {
            // Mode 1: SG 553 2.5x Trijicon ACOG 锐利红尖顶 Chevron (^) + 精密 BDC 弹道阶梯
            float chevW = mix(0.0068, 0.016, blur);
            float legL = segDist(p, vec2(0.0, 0.006), vec2(-0.088, -0.076));
            float legR = segDist(p, vec2(0.0, 0.006), vec2(0.088, -0.076));
            float chevD = min(legL, legR);
            float chev = 1.0 - smoothstep(chevW, chevW + aa, chevD);
            float fineW = mix(0.0036, 0.011, blur);
            // 细锐 BDC 中轴与 200m / 300m / 400m / 500m 下坠测距横杠
            float postD = segDist(p, vec2(0.0, -0.095), vec2(0.0, -0.68));
            float post = (1.0 - smoothstep(fineW, fineW + aa, postD)) * 0.78;
            float t1 = 1.0 - smoothstep(fineW, fineW + aa, segDist(p, vec2(-0.080, -0.19), vec2(0.080, -0.19)));
            float t2 = 1.0 - smoothstep(fineW, fineW + aa, segDist(p, vec2(-0.062, -0.32), vec2(0.062, -0.32)));
            float t3 = 1.0 - smoothstep(fineW, fineW + aa, segDist(p, vec2(-0.048, -0.46), vec2(0.048, -0.46)));
            float t4 = 1.0 - smoothstep(fineW, fineW + aa, segDist(p, vec2(-0.036, -0.60), vec2(0.036, -0.60)));
            // 两侧精密水平辅丝（留出中央宽阔索敌窗）
            float wingL = (1.0 - smoothstep(fineW, fineW + aa, segDist(p, vec2(-0.22, 0.0), vec2(-0.76, 0.0)))) * 0.56;
            float wingR = (1.0 - smoothstep(fineW, fineW + aa, segDist(p, vec2(0.22, 0.0), vec2(0.76, 0.0)))) * 0.56;
            core = clamp(chev + post + (t1 + t2 + t3 + t4) * 0.82 + wingL + wingR, 0.0, 1.0);
            glow = exp(-chevD * mix(26.0, 10.0, blur)) * 0.55 + exp(-postD * mix(34.0, 14.0, blur)) * 0.16;
          } else {
            // Mode 2: 1.25x EOTech 极锐 65-MOA 缺口全息环 + 4 方位精微刻度 + 1-MOA 极细中心点
            float ringD = abs(r - 0.30);
            float ang = atan(p.y, p.x);
            float gap = smoothstep(0.06, 0.12, abs(sin(ang * 2.0)));
            float rW = mix(0.0068, 0.016, blur);
            float ringLine = (1.0 - smoothstep(rW, rW + aa, ringD)) * (0.20 + 0.80 * gap);
            float tW = mix(0.0052, 0.013, blur);
            float tickH = (1.0 - smoothstep(tW, tW + aa, abs(p.y))) * step(0.24, abs(p.x)) * step(abs(p.x), 0.39);
            float tickV = (1.0 - smoothstep(tW, tW + aa, abs(p.x))) * step(0.24, abs(p.y)) * step(abs(p.y), 0.39);
            float dotR = mix(0.017, 0.028, blur);
            float dotC = 1.0 - smoothstep(dotR, dotR + aa, r);
            core = clamp(ringLine * 0.92 + (tickH + tickV) * 0.88 + dotC, 0.0, 1.0);
            glow = exp(-ringD * mix(26.0, 10.0, blur)) * 0.28 + exp(-r * mix(24.0, 9.0, blur)) * 0.56;
          }

          float pulse = 0.96 + 0.04 * sin(uTime * 10.0);
          float vis = mix(0.58, 1.12, uAds) * pulse * aperture * crispFade;
          vec3 col = mix(uColor, uAccent, core * 0.72) * (core * 1.85 + glow * 0.72) * vis;
          float alpha = clamp((core * 0.96 + glow * 0.44) * vis, 0.0, 1.0);
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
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

    // 光轴抬高至 axisY=0.062，下方的提把底座最高仅到 y=0.036，严格低于管底 rInner=0.041，绝无底缘穿插！
    const axisY = 0.062;
    const tubeLen = 0.072; // 紧凑宽视场镜体，抵肩时前端清晰通光口径达屏幕高度 ~61%
    const rBackIn = 0.0196, rBackOut = 0.0214;
    const rFrontIn = 0.0252, rFrontOut = 0.0270;

    // 一体化倾斜提把支柱（底部贴合上机匣 y=0，顶面严控在 y=0.036 以下）
    grp.add(makeBox(0.018, 0.034, 0.020, ringMat, 0, 0.017, 0.028, -0.22));
    grp.add(makeBox(0.018, 0.034, 0.020, ringMat, 0, 0.017, -0.028, 0.22));
    grp.add(makeBox(0.020, 0.009, 0.068, bodyMat, 0, 0.005, 0));

    const scopeGrp = new THREE.Group();
    scopeGrp.position.set(0, axisY, 0);
    grp.add(scopeGrp);

    // 64 段超薄阳极氧化锥形主镜筒（1.8mm 纤薄管壁，零针孔感、零多边形棱角）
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

    // 侧面风偏调校旋钮 & 顶部俯仰旋钮（严丝合缝贴合外管壁，内端距内膛 rInnerMid>=1.3mm，零悬空且零穿膛）
    const windage = new THREE.Mesh(new THREE.CylinderGeometry(0.0046, 0.0050, 0.007, 16), ringMat);
    windage.rotation.z = Math.PI * 0.5;
    windage.position.set(0.0272, 0.0, 0.0);
    scopeGrp.add(windage);
    const elev = new THREE.Mesh(new THREE.CylinderGeometry(0.0046, 0.0050, 0.006, 16), ringMat);
    elev.position.set(0.0, 0.0270, 0.0);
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

    // 底座顶面严控在 y=0.022，光轴 axisY=0.052，管底 rFrontOut 位于 y=0.025，100% 净空无遮挡
    const axisY = 0.052;
    const tubeLen = 0.070;
    const rBackIn = 0.0188, rBackOut = 0.0206;
    const rFrontIn = 0.0252, rFrontOut = 0.0270;

    // 低轮廓皮卡汀尼快拆底座 + 双侧面锁紧手拧螺母
    grp.add(makeBox(0.022, 0.018, 0.058, ringMat, 0, 0.009, 0));
    grp.add(makeBox(0.016, 0.012, 0.044, bodyMat, 0, 0.021, 0));
    for (const tz of [-0.018, 0.018]) {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.027, 12), ringMat);
      bolt.rotation.z = Math.PI * 0.5;
      bolt.position.set(0, 0.008, tz);
      grp.add(bolt);
    }

    const scopeGrp = new THREE.Group();
    scopeGrp.position.set(0, axisY, 0);
    grp.add(scopeGrp);

    // 64 段超薄 ACOG 阳极氧化棱镜镜体（前端通光口径占屏高 ~63%，极窄 3.8% 精雕黑圈）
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
    // 顶部/右侧弹道风偏调校帽（严丝合缝贴合外管壁，内端距内膛 >=1.5mm，零悬空且零穿膛）
    const sideCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0048, 0.0065, 16), ringMat);
    sideCap.rotation.z = Math.PI * 0.5;
    sideCap.position.set(0.0268, 0.0, 0.004);
    scopeGrp.add(sideCap);
    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0044, 0.0046, 0.006, 16), ringMat);
    topCap.position.set(0, 0.0248, 0.020);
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

    // 宽敞通透视窗 + 极薄 2.1mm 阳极氧化弧形外罩 + 极浅 20mm 罩深（彻底根除“灰水泥电视机盒”！）
    const winW = opts.width || 0.038;
    const winH = opts.height || 0.030;
    const hoodLen = opts.length || 0.020;
    const baseH = 0.0085;
    const wallT = 0.0021;
    // 玻璃底缘位于 y = baseH + 0.0025 = 0.0110，底座与电池舱全部严格压在 y <= 0.0108 以下，100% 零遮挡视窗！
    const winBottom = baseH + 0.0024;
    const axisY = winBottom + winH * 0.5;

    // 紧凑低轮廓皮卡汀尼快拆底座 + 前伸电池舱（绝不凸入玻璃视窗！）
    grp.add(makeBox(winW + 0.004, baseH, 0.044, accentMat, 0, baseH * 0.5, -0.008));
    grp.add(makeBox(winW * 0.88, 0.0045, 0.022, hoodMat, 0, baseH + 0.001, -0.024));
    // 左侧快拆锁扣
    grp.add(makeBox(0.0032, 0.006, 0.018, accentMat, -(winW * 0.5 + 0.003), baseH * 0.5, -0.004));

    // 超薄倒角 U 型圆拱防撞外罩（使用 Shape 拉伸出真实 EOTech 拱形薄壁框架，壁厚仅 2.1mm）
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
      bevelThickness: 0.0008,
      bevelSize: 0.0007,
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

  // 每帧由 main.js 单次统一驱动：更新所有 3D 光学分划视差、微脉冲与 CS2 移动速度动态模糊
  function updateOptics(dt, time, state) {
    if (typeof time === 'number' && Number.isFinite(time)) _opticTime = time;
    else _opticTime += Math.min(dt || 0.016, 0.1);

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
      m.uniforms.uTime.value = _opticTime;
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
      chroma: (spec.chroma || 0.0012) * k,
      blur: spec.is3dAds ? Math.max(0, mv - 0.2) * 0.035 * k : Math.max(0, mv - 0.15) * 0.35 * k,
      dofEdge: (spec.dofEdge || 0.18) * k,
      is3dAds: !!spec.is3dAds,
    };
  }

  return {
    SCOPE_SPECS,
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
