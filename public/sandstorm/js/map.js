'use strict';
// ======================================================================
//  map.js —— 多地图系统（炽沙小镇 / 极地科研站 / 黄昏货运港 / 赤岩前哨 / 运输船）
//           网格雕刻 + 贪心合并建筑 + 顶点 AO 烘焙 + 俯视雷达生成
// ======================================================================
const MapGen = (() => {
  const N = 48, CELL = 2, O = -48; // 48x48 格，每格 2m，覆盖 [-48, 48]
  const cx0 = (c) => O + c * CELL;

  const FACES = {
    px: { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], vert: true },
    nx: { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], vert: true },
    pz: { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], vert: true },
    nz: { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0], vert: true },
    py: { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    ny: { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  };
  const FACE_KEYS = ['px', 'nx', 'pz', 'nz', 'py', 'ny'];
  const TEXS = {
    sand: 4, snow: 4, ice: 4, asphalt: 4, mars_sand: 4, mars_rock: 4, mars_panel: 4, ship_deck: 4, ship_floor: 4,
    sandstone: 4, plaster: 4, concrete: 4, tile: 4, metal: 3, beam: 2.5, trim: 2,
    sack: 1.2, paint: 2, glass: 2, darkmetal: 2, rubber: 2, cloth: 2, lamp: 1,
    wet_asphalt: 4, obsidian: 3.5, cyber_panel: 3, lab_floor: 2.2, lab_wall: 3.5, acid: 3,
    orbital_deck: 3.0, orbital_wall: 4.0,
    bluestone: 3.0, terracotta: 2.6, wood_timber: 2.4, foundry_floor: 3.2, furnace_glow: 2.5,
    abyss_hull: 3.5, mall_tile: 3.0, subway_tile: 2.4, resort_wood: 2.6, hull_glass: 2.5,
    neon_cyan: 2, neon_magenta: 2, neon_amber: 2, neon_lime: 2, neon_crimson: 2, neon_gold: 2,
  };
  const FACEUV = { crate: true, door: true };
  const PHYS_MAT = {
    sand: 'sand', snow: 'snow', ice: 'ice', asphalt: 'asphalt',
    mars_sand: 'mars_sand', mars_rock: 'mars_rock', mars_panel: 'mars_panel', ship_deck: 'ship_deck', ship_floor: 'ship_deck',
    sandstone: 'stone', plaster: 'plaster', concrete: 'concrete', tile: 'tile',
    crate: 'wood', metal: 'metal', door: 'wood', beam: 'wood', trim: 'stone',
    sack: 'sand', paint: 'metal', darkmetal: 'metal', glass: 'glass', rubber: 'wood', cloth: 'wood',
    wet_asphalt: 'asphalt', obsidian: 'obsidian', cyber_panel: 'metal', lab_floor: 'tile', lab_wall: 'concrete', acid: 'acid',
    orbital_deck: 'metal', orbital_wall: 'obsidian',
    bluestone: 'stone', terracotta: 'stone', wood_timber: 'wood', foundry_floor: 'metal', furnace_glow: 'metal',
    abyss_hull: 'metal', mall_tile: 'tile', subway_tile: 'tile', resort_wood: 'wood', hull_glass: 'glass',
    neon_cyan: 'neon', neon_magenta: 'neon', neon_amber: 'neon', neon_lime: 'neon', neon_crimson: 'neon', neon_gold: 'neon',
  };

  const DUST_STYLES = [
    { mat: 'plaster', tint: [1.0, 0.96, 0.88] },
    { mat: 'plaster', tint: [0.98, 0.85, 0.66] },
    { mat: 'plaster', tint: [0.86, 0.9, 0.96] },
    { mat: 'sandstone', tint: [1, 1, 1] },
    { mat: 'sandstone', tint: [0.94, 0.87, 0.78] },
    { mat: 'plaster', tint: [1.0, 0.8, 0.66] },
    { mat: 'concrete', tint: [1.0, 0.97, 0.92] },
    { mat: 'sandstone', tint: [1.04, 0.95, 0.86] },
  ];

  const FROST_STYLES = [
    { mat: 'concrete', tint: [0.92, 0.96, 1.0] },
    { mat: 'ice', tint: [0.88, 0.95, 1.02] },
    { mat: 'metal', tint: [0.76, 0.84, 0.92] },
    { mat: 'concrete', tint: [0.84, 0.9, 0.98] },
    { mat: 'concrete', tint: [0.88, 0.93, 0.99] },
    { mat: 'ice', tint: [0.8, 0.9, 1.0] },
  ];

  const HARBOR_STYLES = [
    { mat: 'concrete', tint: [0.88, 0.85, 0.82] },
    { mat: 'metal', tint: [0.46, 0.56, 0.64] },
    { mat: 'metal', tint: [0.68, 0.42, 0.34] },
    { mat: 'concrete', tint: [0.82, 0.78, 0.72] },
    { mat: 'concrete', tint: [0.76, 0.78, 0.82] },
    { mat: 'metal', tint: [0.48, 0.58, 0.48] },
  ];

  const MARS_STYLES = [
    { mat: 'mars_rock', tint: [0.98, 0.90, 0.84] },
    { mat: 'mars_panel', tint: [0.96, 0.94, 0.92] },
    { mat: 'mars_rock', tint: [0.88, 0.78, 0.72] },
    { mat: 'mars_panel', tint: [0.88, 0.90, 0.94] },
    { mat: 'mars_rock', tint: [1.02, 0.86, 0.76] },
    { mat: 'metal', tint: [0.76, 0.44, 0.28] },
  ];

  const MAPS = [
    {
      id: 'dust',
      name: '炽沙小镇',
      en: 'SANDSTORM · DUST',
      desc: '经典双道沙漠爆破图 · 长通道与中门对狙',
      weather: 'dust',
      shadowBounds: { l: -69, r: 69, t: 52, b: -43 },
      lighting: {
        el: 38, az: 215,
        exposure: 0.52, env: 0.48, sun: 3.65, sunColor: 0xffe8c8,
        hemi: 0.22, hemiSky: 0xaad0ff, hemiGround: 0xb59167,
        turbidity: 3.4, rayleigh: 1.75, mie: 0.0035,
        ground: [0.48, 0.38, 0.26],
        fogColor: [0.88, 0.83, 0.75], fogDensity: 0.0024,
        tintHi: [0.012, 0.006, -0.008], tintLo: [-0.008, 0.002, 0.014],
      },
    },
    {
      id: 'frost',
      name: '极地科研站',
      en: 'ARCTIC LAB · FROST',
      desc: '室内低温核心厅、高架连廊与折角雪壕冰桥 · 非对称极地攻防',
      weather: 'snow',
      shadowBounds: { l: -69, r: 69, t: 41, b: -32 },
      lighting: {
        el: 26, az: 145,
        exposure: 0.50, env: 0.52, sun: 3.25, sunColor: 0xfff5e8,
        hemi: 0.24, hemiSky: 0x9ac8ff, hemiGround: 0x7b92a8,
        turbidity: 1.9, rayleigh: 1.45, mie: 0.0045,
        ground: [0.68, 0.76, 0.85],
        fogColor: [0.80, 0.88, 0.96], fogDensity: 0.0032,
        tintHi: [0.004, 0.006, 0.010], tintLo: [-0.014, 0.002, 0.020],
      },
    },
    {
      id: 'harbor',
      name: '黄昏货运港',
      en: 'SUNSET DOCK · HARBOR',
      desc: 'S 型中路货柜场、东侧龙门天桥与 L 型海关栈桥 · 夕阳波光港湾',
      weather: 'embers',
      shadowBounds: { l: -57, r: 57, t: 28, b: -19 },
      lighting: {
        el: 18, az: 262,
        exposure: 0.53, env: 0.48, sun: 3.55, sunColor: 0xffb876,
        hemi: 0.22, hemiSky: 0x8ea6e2, hemiGround: 0x70533f,
        turbidity: 5.2, rayleigh: 2.4, mie: 0.0075,
        ground: [0.38, 0.28, 0.22],
        fogColor: [0.82, 0.64, 0.52], fogDensity: 0.0029,
        tintHi: [0.018, 0.006, -0.010], tintLo: [-0.004, 0.002, 0.018],
      },
    },
    {
      id: 'mars',
      name: '赤岩前哨',
      en: 'ARES OUTPOST · MARS',
      desc: '火星赤铁矿峡谷与加压科研穹顶 · 橘红沙暴天穹',
      weather: 'mars',
      shadowBounds: { l: -68, r: 68, t: 40, b: -29 },
      lighting: {
        el: 24, az: 240,
        exposure: 0.52, env: 0.48, sun: 3.45, sunColor: 0xffc69a,
        hemi: 0.22, hemiSky: 0xe09b7e, hemiGround: 0x7d3d26,
        turbidity: 6.4, rayleigh: 0.95, mie: 0.0095,
        ground: [0.50, 0.25, 0.16],
        fogColor: [0.78, 0.49, 0.36], fogDensity: 0.0033,
        tintHi: [0.018, 0.005, -0.010], tintLo: [0.008, -0.002, 0.002],
      },
    },
    {
      id: 'ship',
      name: '运输船',
      en: 'TRANSPORT SHIP · CF',
      desc: '经典海上货轮对称激战 · 贯穿集装箱、木箱穿点、东舷狙击台与西舷暗道',
      weather: 'sea',
      shadowBounds: { l: -34, r: 34, t: 56, b: -44 },
      lighting: {
        el: 46, az: 168,
        exposure: 0.47, env: 0.49, sun: 3.45, sunColor: 0xfff3de,
        hemi: 0.24, hemiSky: 0x96d0ff, hemiGround: 0x3d6282,
        turbidity: 1.8, rayleigh: 1.35, mie: 0.0026,
        ground: [0.18, 0.36, 0.54],
        fogColor: [0.72, 0.85, 0.96], fogDensity: 0.0015,
        tintHi: [0.006, 0.006, 0.004], tintLo: [-0.012, 0.004, 0.018],
      },
    },
  ];
  const MAP_BY_ID = Object.fromEntries(MAPS.map((m) => [m.id, m]));
  // 支持 MapGen.MAPS[id] 按 ID 索引同时保持 Array 迭代纯净
  for (const m of MAPS) Object.defineProperty(MAPS, m.id, { value: m, enumerable: false, configurable: true });
  const CUSTOM_BUILDERS = Object.create(null);

  const PILOT_BREAKABLES = {
    dust: {
      glass: [
        { id: 'dust_glass_b_window', min: [-16.85, 1.04, -27.85], max: [-16.75, 2.72, -24.15], hp: 35, kind: 'glass' },
        { id: 'dust_glass_a_short', min: [14.95, 1.04, -15.85], max: [15.05, 2.44, -13.75], hp: 35, kind: 'glass' },
        { id: 'dust_glass_a_long', min: [28.15, 1.14, 21.15], max: [28.25, 2.54, 24.85], hp: 35, kind: 'glass' },
        { id: 'dust_glass_b_plat', min: [-32.16, 0.94, -35.85], max: [-32.06, 2.34, -34.15], hp: 35, kind: 'glass' },
      ],
      wood: [
        { id: 'dust_wood_mid_left', min: [-1.96, 0.02, -22.06], max: [-0.28, 2.48, -21.94], hp: 80, kind: 'wood' },
        { id: 'dust_wood_along_left', min: [34.04, 0.02, 16.94], max: [36.56, 2.58, 17.06], hp: 80, kind: 'wood' },
      ],
      lamps: [
        { id: 'dust_lamp_mid', x: 0.0, y: 2.58, z: -21.5, hp: 15, ceilingY: 3.0 },
        { id: 'dust_lamp_along', x: 37.0, y: 2.78, z: 17.0, hp: 15, ceilingY: 3.2 },
        { id: 'dust_lamp_btun_n', x: -33.0, y: 2.75, z: -5.6, hp: 15, ceilingY: 3.2 },
        { id: 'dust_lamp_btun_m', x: -33.0, y: 2.75, z: 5.2, hp: 15, ceilingY: 3.2 },
        { id: 'dust_lamp_btun_s', x: -33.0, y: 2.75, z: 16.0, hp: 15, ceilingY: 3.2 },
        { id: 'dust_lamp_ltun', x: -18.2, y: 2.75, z: 6.0, hp: 15, ceilingY: 3.2 },
      ],
      chandeliers: [
        { id: 'dust_ch_btun', x: -33.0, pivotY: 3.16, z: 8.8, armLen: 0.52, hp: 25 },
        { id: 'dust_ch_ltun', x: -23.6, pivotY: 3.16, z: 6.0, armLen: 0.50, hp: 25 },
      ],
    },
    frost: {
      glass: [
        { id: 'frost_glass_core_w', min: [-11.85, 1.24, -15.80], max: [-11.75, 2.84, -11.20], hp: 35, kind: 'glass' },
        { id: 'frost_glass_b_obs', min: [-15.20, 1.04, -25.60], max: [-15.10, 2.58, -23.60], hp: 35, kind: 'glass' },
      ],
      wood: [
        { id: 'frost_wood_b_panel', min: [-28.06, 0.02, -9.80], max: [-27.94, 2.38, -7.80], hp: 75, kind: 'wood' },
      ],
      lamps: [
        { id: 'frost_lamp_core_n', x: -5.0, y: 3.78, z: -12.0, hp: 15, ceilingY: 4.2 },
        { id: 'frost_lamp_core_s', x: 5.0, y: 3.78, z: 6.0, hp: 15, ceilingY: 4.2 },
        { id: 'frost_lamp_b_n', x: -34.0, y: 3.78, z: -34.0, hp: 15, ceilingY: 4.2 },
        { id: 'frost_lamp_b_m', x: -24.0, y: 3.78, z: -27.0, hp: 15, ceilingY: 4.2 },
        { id: 'frost_lamp_btun_1', x: -33.0, y: 3.38, z: 1.0, hp: 15, ceilingY: 3.8 },
        { id: 'frost_lamp_btun_2', x: -20.0, y: 3.38, z: 4.0, hp: 15, ceilingY: 3.8 },
      ],
      chandeliers: [
        { id: 'frost_ch_core', x: 2.0, pivotY: 4.16, z: -3.0, armLen: 0.68, hp: 25 },
        { id: 'frost_ch_b_hall', x: -29.0, pivotY: 4.16, z: -24.0, armLen: 0.68, hp: 25 },
      ],
    },
    harbor: {
      glass: [
        { id: 'harbor_glass_customs', min: [-19.25, 1.04, -11.90], max: [-19.15, 2.58, -9.70], hp: 35, kind: 'glass' },
      ],
      wood: [
        { id: 'harbor_wood_b_panel', min: [-26.06, 0.02, -19.80], max: [-25.94, 2.38, -17.80], hp: 75, kind: 'wood' },
      ],
      lamps: [
        { id: 'harbor_lamp_b_nw', x: -34.0, y: 3.78, z: -36.0, hp: 15, ceilingY: 4.2 },
        { id: 'harbor_lamp_b_ne', x: -24.0, y: 3.78, z: -30.0, hp: 15, ceilingY: 4.2 },
        { id: 'harbor_lamp_b_sw', x: -34.0, y: 3.78, z: -24.0, hp: 15, ceilingY: 4.2 },
        { id: 'harbor_lamp_customs', x: -19.0, y: 2.78, z: -10.0, hp: 15, ceilingY: 3.2 },
        { id: 'harbor_lamp_fork', x: -19.0, y: 3.58, z: 8.0, hp: 15, ceilingY: 4.0 },
      ],
      chandeliers: [
        { id: 'harbor_ch_b_hall', x: -29.0, pivotY: 4.16, z: -30.0, armLen: 0.68, hp: 25 },
        { id: 'harbor_ch_fork', x: -16.0, pivotY: 3.96, z: 8.0, armLen: 0.56, hp: 25 },
      ],
    },
    mars: {
      glass: [
        { id: 'mars_glass_b_obs', min: [-15.15, 1.04, -25.55], max: [-15.05, 2.58, -23.45], hp: 35, kind: 'glass' },
      ],
      wood: [
        { id: 'mars_wood_mid_panel', min: [-9.20, 0.02, -4.06], max: [-7.20, 2.38, -3.94], hp: 75, kind: 'wood' },
      ],
      lamps: [
        { id: 'mars_lamp_mid_w', x: -4.0, y: 4.38, z: -4.0, hp: 15, ceilingY: 4.8 },
        { id: 'mars_lamp_mid_e', x: 4.0, y: 4.38, z: -4.0, hp: 15, ceilingY: 4.8 },
        { id: 'mars_lamp_mid_s', x: 0.0, y: 4.38, z: 11.5, hp: 15, ceilingY: 4.8 },
        { id: 'mars_lamp_btun_1', x: -34.0, y: 3.78, z: 1.0, hp: 15, ceilingY: 4.2 },
        { id: 'mars_lamp_btun_2', x: -34.0, y: 3.78, z: 7.0, hp: 15, ceilingY: 4.2 },
        { id: 'mars_lamp_ltun', x: -19.0, y: 3.48, z: 2.0, hp: 15, ceilingY: 3.9 },
      ],
      chandeliers: [
        { id: 'mars_ch_mid', x: 0.0, pivotY: 4.76, z: -4.0, armLen: 0.72, hp: 25 },
        { id: 'mars_ch_btun', x: -34.0, pivotY: 4.16, z: 13.0, armLen: 0.62, hp: 25 },
      ],
    },
  };

  function registerMap(meta, builderFn) {
    if (!meta || !meta.id || typeof builderFn !== 'function') return;
    const idx = MAPS.findIndex((m) => m.id === meta.id);
    if (idx >= 0) MAPS[idx] = meta;
    else MAPS.push(meta);
    MAP_BY_ID[meta.id] = meta;
    Object.defineProperty(MAPS, meta.id, { value: meta, enumerable: false, configurable: true });
    CUSTOM_BUILDERS[meta.id] = builderFn;
  }

  const activeWaterMats = new Set();
  const activeAnimators = new Set();
  let _animClock = 0;
  function createWaterMaterial(meta, waterTex) {
    const L = meta.lighting;
    const isHarbor = meta.id === 'harbor';
    const el = L.el * DEG, az = L.az * DEG;
    const sunDir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    const sunCol = new THREE.Color(L.sunColor || 0xffe4c0);
    if (sunCol.convertSRGBToLinear) sunCol.convertSRGBToLinear();
    const skyCol = new THREE.Color(L.hemiSky || 0x9cd2ff);
    if (skyCol.convertSRGBToLinear) skyCol.convertSRGBToLinear();
    const fogCol = new THREE.Color(L.fogColor[0], L.fogColor[1], L.fogColor[2]);
    const deepCol = isHarbor ? new THREE.Color(0.016, 0.036, 0.062) : new THREE.Color(0.009, 0.044, 0.112);
    const shallowCol = isHarbor ? new THREE.Color(0.068, 0.122, 0.156) : new THREE.Color(0.028, 0.178, 0.305);
    const foamCol = isHarbor ? new THREE.Color(0.76, 0.68, 0.60) : new THREE.Color(0.78, 0.88, 0.94);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uNormalMap: { value: waterTex ? waterTex.normalMap : null },
        uSunDir: { value: sunDir },
        uSunColor: { value: sunCol },
        uSkyColor: { value: skyCol },
        uHorizonColor: { value: fogCol.clone() },
        uDeepColor: { value: deepCol },
        uShallowColor: { value: shallowCol },
        uFoamColor: { value: foamCol },
        uFogColor: { value: fogCol },
        uFogDensity: { value: L.fogDensity || 0.0025 },
        uWaveScale: { value: isHarbor ? 0.055 : 0.042 },
        uIsHarbor: { value: isHarbor ? 1.0 : 0.0 },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        varying float vFogDepth;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vec4 mv = viewMatrix * wp;
          vFogDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uTime, uFogDensity, uWaveScale, uIsHarbor;
        uniform sampler2D uNormalMap;
        uniform vec3 uSunDir, uSunColor, uSkyColor, uHorizonColor, uDeepColor, uShallowColor, uFoamColor, uFogColor;
        varying vec3 vWorldPos;
        varying float vFogDepth;
        void main() {
          vec2 wp = vWorldPos.xz;
          vec2 uv1 = wp * uWaveScale + vec2(uTime * 0.032, uTime * 0.019);
          mat2 rot2 = mat2(0.7986, -0.6018, 0.6018, 0.7986);
          mat2 rot3 = mat2(-0.4226, 0.9063, -0.9063, -0.4226);
          vec2 uv2 = (rot2 * wp) * (uWaveScale * 2.15) + vec2(-uTime * 0.025, uTime * 0.041);
          vec2 uv3 = (rot3 * wp) * (uWaveScale * 4.35) + vec2(uTime * 0.046, -uTime * 0.033);
          vec3 n1 = texture2D(uNormalMap, uv1).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(uNormalMap, uv2).xyz * 2.0 - 1.0;
          vec3 n3 = texture2D(uNormalMap, uv3).xyz * 2.0 - 1.0;
          float swellX = sin(wp.x * 0.052 + wp.y * 0.029 + uTime * 0.82) * 0.052;
          float swellZ = cos(wp.y * 0.045 - wp.x * 0.024 + uTime * 0.68) * 0.052;
          float dist = length(cameraPosition - vWorldPos);
          float detailFade = 1.0 / (1.0 + dist * 0.0040);
          float fineFade = 1.0 / (1.0 + dist * 0.012);
          vec2 nMix = (n1.xy * 0.50 + n2.xy * 0.34) * detailFade + n3.xy * 0.16 * fineFade;
          vec3 N = normalize(vec3(nMix.x * 0.46 + swellX, 1.0, nMix.y * 0.46 + swellZ));
          vec3 V = normalize(cameraPosition - vWorldPos);
          float NoV = clamp(dot(N, V), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(max(1.0 - NoV, 0.0001), 5.0);
          float crest = clamp((n1.x + n2.y + n3.x * 0.5) * 0.30 + 0.5, 0.0, 1.0);
          vec2 hullD = max(abs(wp - vec2(0.0, 11.25)) - vec2(21.8, 54.75), vec2(0.0));
          float edgeDist = mix(length(hullD), max(length(wp) - 48.0, 0.0), uIsHarbor);
          float shoreBand = 1.0 - smoothstep(0.0, mix(6.5, 9.0, uIsHarbor), edgeDist);
          vec3 waterBody = mix(uDeepColor, uShallowColor, clamp(0.24 + 0.46 * crest + 0.30 * shoreBand, 0.0, 1.0));
          float NoL = max(dot(N, uSunDir), 0.0);
          float sss = pow(max(dot(V, normalize(-uSunDir + N * 0.45)), 0.0001), 3.2) * (0.35 + 0.65 * crest) * (1.0 - fresnel * 0.65);
          vec3 bodyLit = waterBody * (0.48 + 0.72 * NoL) + uShallowColor * uSunColor * sss * mix(0.75, 0.45, uIsHarbor);
          vec3 R = reflect(-V, N);
          float skyGrad = pow(max(R.y, 0.0001), 0.46);
          vec3 reflSky = mix(uHorizonColor * 0.92, uSkyColor * 1.12, skyGrad);
          float sunPath = pow(max(dot(R, uSunDir), 0.0001), mix(18.0, 8.0, uIsHarbor));
          reflSky += uSunColor * sunPath * mix(0.24, 0.50, uIsHarbor);
          vec3 col = mix(bodyLit, reflSky, clamp(fresnel * 0.94, 0.0, 0.94));
          vec3 H = normalize(uSunDir + V);
          float NoH = max(dot(N, H), 0.0001);
          float specBroad = pow(NoH, 48.0) * 0.42;
          float specGlint = pow(NoH, 280.0) * 2.4 * detailFade;
          float specSparkle = pow(NoH, 820.0) * 4.2 * fineFade;
          col += uSunColor * (specBroad + specGlint + specSparkle) * (0.32 + 0.68 * fresnel);
          float foamWave = sin(edgeDist * 2.6 - uTime * 2.1 + (n1.x + n2.y) * 2.4) * 0.5 + 0.5;
          float foam = smoothstep(2.6, 0.12, edgeDist) * smoothstep(0.42, 0.88, foamWave + crest * 0.35) * 0.42 * detailFade;
          col = mix(col, uFoamColor * (0.65 + 0.45 * NoL), foam);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    return mat;
  }
  function updateWater(dt) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    _animClock += dt;
    if (activeWaterMats.size) {
      for (const m of activeWaterMats) {
        if (m && m.uniforms && m.uniforms.uTime) m.uniforms.uTime.value += dt;
      }
    }
    if (activeAnimators.size) {
      for (const fn of activeAnimators) {
        try { fn(dt, _animClock); } catch (e) { /* keep frame loop safe */ }
      }
    }
  }

  function injectAO(m) {
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float ao;\nvarying float vAO;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAO = ao;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vAO;')
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
float aoClamped = clamp(vAO, 0.0, 1.0);
float aoCurve = mix(0.28, 1.0, pow(max(aoClamped, 0.0001), 0.9));
vec3 mbA = 2.0404 * diffuseColor.rgb - 0.3324;
vec3 mbB = -4.7951 * diffuseColor.rgb + 0.6417;
vec3 mbC = 2.7552 * diffuseColor.rgb + 0.6903;
vec3 multiBounceAO = clamp(aoCurve * ((aoCurve * mbA + mbB) * aoCurve + mbC), vec3(0.24), vec3(1.0));
float specAO = mix(0.20, 1.0, aoClamped * aoClamped);
float dirAO = mix(0.76, 1.0, smoothstep(0.10, 0.92, aoClamped));
reflectedLight.indirectDiffuse *= multiBounceAO;
reflectedLight.indirectSpecular *= specAO;
reflectedLight.directDiffuse *= dirAO;`);
    };
    m.customProgramCacheKey = () => 'bakedAO';
    return m;
  }

  function build(mapId, world, scene, progress) {
    // 兼容旧的 3/4 参签名 build(world, scene, progress, mapId)
    if (typeof mapId !== 'string') {
      const maybeId = typeof progress === 'string' ? progress : 'dust';
      progress = scene;
      scene = world;
      world = mapId;
      mapId = maybeId;
    }
    const meta = MAP_BY_ID[mapId] || MAPS[0];
    mapId = meta.id;

    const T = Tex.sets, SP = Tex.sprites;
    const ownedMats = [];
    const ownedAnimators = [];
    const ownedTextures = [];
    const trackMat = (m) => { ownedMats.push(m); return m; };
    const trackTex = (tx) => { if (tx) ownedTextures.push(tx); return tx; };
    const addAnimator = (fn) => {
      if (typeof fn !== 'function') return;
      ownedAnimators.push(fn);
      activeAnimators.add(fn);
    };
    const extraGroup = new THREE.Group();
    extraGroup.name = 'v5_interactive';

    // ---------------- 材质（按地图实际使用惰性构建，避免生成无关地形贴图） ----------------
    const M_STORE = {};
    const std = (set, o) => trackMat(injectAO(new THREE.MeshStandardMaterial(Object.assign({
      map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap,
      roughness: 1, metalness: 0, vertexColors: true, envMapIntensity: 0.9,
    }, o))));
    const plain = (o) => trackMat(injectAO(new THREE.MeshStandardMaterial(Object.assign({ vertexColors: true, envMapIntensity: 0.9 }, o))));

    const tone = {
      sand: 0.68, snow: 0.88, ice: 0.82, asphalt: 0.72,
      mars_sand: 0.82, mars_rock: 0.84, mars_panel: 0.88, ship_deck: 0.76,
      plaster: 0.74, sandstone: 0.84, tile: 0.6, concrete: 0.82, trim: 0.84, crate: 0.9, sack: 0.85,
    };
    const matSpecs = {
      sand: () => std(T.sand),
      snow: () => std(T.snow),
      ice: () => std(T.ice, { metalness: 0.12 }),
      asphalt: () => std(T.asphalt),
      mars_sand: () => std(T.mars_sand),
      mars_rock: () => std(T.mars_rock),
      mars_panel: () => std(T.mars_panel, { metalness: 0.34 }),
      ship_deck: () => std(T.ship_deck, { metalness: 0.36 }),
      ship_floor: () => getMat('ship_deck'),
      sandstone: () => std(T.sandstone),
      plaster: () => std(T.plaster),
      concrete: () => std(T.concrete),
      tile: () => std(T.tile),
      crate: () => std(T.crate),
      metal: () => std(T.metal, { metalness: 0.45 }),
      door: () => std(T.door),
      beam: () => std(T.beam),
      trim: () => std(T.trim),
      sack: () => std(T.sackcloth),
      wet_asphalt: () => std(T.asphalt || T.concrete, { color: 0x3b4556, roughness: 0.16, metalness: 0.28, envMapIntensity: 1.9 }),
      obsidian: () => std(T.concrete, { color: 0x2a2d3a, roughness: 0.34, metalness: 0.42, envMapIntensity: 1.35 }),
      cyber_panel: () => std(T.metal, { color: 0x3c4b5f, roughness: 0.42, metalness: 0.52, envMapIntensity: 1.05 }),
      orbital_deck: () => std(T.concrete, { color: 0x273244, roughness: 0.66, metalness: 0.26, envMapIntensity: 0.52, shadowSide: THREE.BackSide }),
      orbital_wall: () => std(T.concrete, { color: 0x1b2230, roughness: 0.72, metalness: 0.30, envMapIntensity: 0.45, shadowSide: THREE.BackSide }),
      lab_floor: () => std(T.tile || T.concrete, { color: 0x455866, roughness: 0.48, metalness: 0.24, envMapIntensity: 0.85 }),
      lab_wall: () => std(T.concrete, { color: 0x2e3d49, roughness: 0.66, metalness: 0.22, envMapIntensity: 0.65 }),
      acid: () => trackMat(new THREE.MeshStandardMaterial({ color: 0x0c3c2e, emissive: 0x16e088, emissiveIntensity: 1.85, roughness: 0.16, metalness: 0.1, vertexColors: true })),
      bluestone: () => std(T.tile || T.concrete, { color: 0x6c7a86, roughness: 0.78, metalness: 0.08, envMapIntensity: 0.58 }),
      terracotta: () => std(T.sandstone || T.plaster, { color: 0x625a56, roughness: 0.84, metalness: 0.06, envMapIntensity: 0.48 }),
      wood_timber: () => std(T.beam || T.door, { color: 0x6e3124, roughness: 0.72, metalness: 0.08, envMapIntensity: 0.55 }),
      foundry_floor: () => std(T.ship_deck || T.metal, { color: 0x3b4048, roughness: 0.58, metalness: 0.46, envMapIntensity: 0.72 }),
      // L07 熔炉柔光严格低于 Bloom 1.38 阈值（杜绝高反差闪烁）
      furnace_glow: () => trackMat(new THREE.MeshStandardMaterial({ color: 0x5c2210, emissive: 0xe8641c, emissiveIntensity: 1.24, roughness: 0.44, metalness: 0.18, vertexColors: true })),
      abyss_hull: () => std(T.metal || T.concrete, { color: 0x263f54, roughness: 0.52, metalness: 0.44, envMapIntensity: 0.78 }),
      mall_tile: () => std(T.tile || T.concrete, { color: 0xc2b9aa, roughness: 0.42, metalness: 0.12, envMapIntensity: 0.82 }),
      subway_tile: () => std(T.tile || T.concrete, { color: 0x9aa4ad, roughness: 0.46, metalness: 0.14, envMapIntensity: 0.78 }),
      resort_wood: () => std(T.beam || T.crate, { color: 0xb68a5c, roughness: 0.74, metalness: 0.06, envMapIntensity: 0.56 }),
      hull_glass: () => trackMat(new THREE.MeshStandardMaterial({ color: 0x4ca8cc, emissive: 0x0b3a54, emissiveIntensity: 0.42, transparent: true, opacity: 0.30, roughness: 0.12, metalness: 0.22, depthWrite: false })),
    };
    const getMat = (k) => {
      if (M_STORE[k]) return M_STORE[k];
      const factory = matSpecs[k];
      if (!factory) return undefined;
      const mat = factory();
      if (tone[k] != null) mat.color.setScalar(tone[k]);
      M_STORE[k] = mat;
      return mat;
    };
    const M = typeof Proxy !== 'undefined'
      ? new Proxy(M_STORE, {
          get(target, prop) {
            if (typeof prop === 'string' && !(prop in target) && matSpecs[prop]) {
              return getMat(prop);
            }
            return target[prop];
          },
        })
      : M_STORE;

    M.paint = plain({ color: 0xffffff, roughness: 0.4, metalness: 0.3 });
    M.glass = plain({ color: 0x10161b, roughness: 0.06, metalness: 0.5 });
    M.darkmetal = plain({ color: 0x2a2c2e, roughness: 0.5, metalness: 0.65 });
    M.rubber = plain({ color: 0x171717, roughness: 0.9 });
    M.cloth = plain({ color: 0xffffff, roughness: 0.95, side: THREE.DoubleSide });
    M.lamp = plain({
      color: 0x111111,
      emissive: mapId === 'mars' ? 0x8ce8ff : mapId === 'frost' ? 0x9edbff : mapId === 'ship' ? 0xe8f6ff : mapId === 'harbor' ? 0xff9b48 : mapId === 'skyline' ? 0x36e6ff : mapId === 'biolab' ? 0x26f5d0 : mapId === 'orbital' ? 0x9b7bff : mapId === 'citadel' ? 0xffb84d : 0xffd49a,
      emissiveIntensity: 5,
    });
    const neonMat = (r, g, b) => trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b) }));
    // 霓虹边条严格控制在 HDR Bloom 阈值(1.38)之下，呈现鲜明赛博色泽同时彻底杜绝移动时细边泛光频闪
    M.neon_cyan = neonMat(0.24, 1.12, 1.32);
    M.neon_magenta = neonMat(1.28, 0.24, 1.06);
    M.neon_amber = neonMat(1.32, 0.86, 0.22);
    M.neon_lime = neonMat(0.28, 1.28, 0.62);
    M.neon_crimson = neonMat(1.32, 0.22, 0.34);
    M.neon_gold = neonMat(1.34, 1.06, 0.30);

    // ---------------- 公共建造原语 ----------------
    const solidG = new Uint8Array(N * N).fill(1);
    const carve = (c0, r0, c1, r1) => {
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) solidG[r * N + c] = 0;
    };
    const isSolid = (c, r) => c < 0 || r < 0 || c >= N || r >= N || solidG[r * N + c] === 1;

    const vis = [];
    const solid = (x0, y0, z0, x1, y1, z1, mat, o = {}) => {
      const extra = { ramp: !!o.ramp, noDecal: !!o.noDecal || !!o.ramp };
      if (o.hullViewport) extra.hullViewport = true;
      if (o.breakable !== undefined) extra.breakable = o.breakable;
      if (o.viewportId) extra.viewportId = o.viewportId;
      const b = world.add(x0, y0, z0, x1, y1, z1, o.phys || PHYS_MAT[o.top || mat] || 'stone', extra);
      if (!o.noVis) vis.push(Object.assign({ x0: b.minX, y0: b.minY, z0: b.minZ, x1: b.maxX, y1: b.maxY, z1: b.maxZ, mat }, o));
      return b;
    };
    const decor = (x0, y0, z0, x1, y1, z1, mat, o = {}) => vis.push(Object.assign({
      x0: Math.min(x0, x1), y0: Math.min(y0, y1), z0: Math.min(z0, z1),
      x1: Math.max(x0, x1), y1: Math.max(y0, y1), z1: Math.max(z0, z1), mat,
    }, o));

    const props = { barrels: [], wheels: [], palms: [], wires: [], lamps: [], signs: [], ramps: [] };
    const crate = (x, z, s = 1.63, y = 0, tint) => {
      const t = tint || [0.92 + Math.random() * 0.14, 0.9 + Math.random() * 0.12, 0.88 + Math.random() * 0.1];
      return solid(x - s / 2, y, z - s / 2, x + s / 2, y + s, z + s / 2, 'crate', { tint: t });
    };
    const barrel = (x, z, y = 0, color = [0.55, 0.16, 0.12]) => {
      solid(x - 0.3, y, z - 0.3, x + 0.3, y + 0.9, z + 0.3, 'metal', { noVis: true });
      props.barrels.push({ x, y, z, color });
    };
    const sandbags = (x0, z0, x1, z1, h = 0.95, bagMat = 'sack') => {
      solid(x0, 0, z0, x1, h, z1, bagMat, { noVis: true });
      const alongX = (x1 - x0) >= (z1 - z0);
      const L = alongX ? x1 - x0 : z1 - z0;
      const rows = Math.max(1, Math.round(h / 0.19));
      const rowStep = h / rows;
      for (let r = 0; r < rows; r++) {
        const y0 = r * rowStep, y1 = (r + 1) * rowStep, off = (r % 2) * 0.3;
        for (let u = -off; u < L - 0.05; u += 0.62) {
          const a = Math.max(0, u), bb = Math.min(L, u + 0.6); if (bb - a < 0.15) continue;
          const sh = (Math.random() - 0.5) * 0.024, k = 0.9 + Math.random() * 0.15;
          if (alongX) decor(x0 + a, y0, z0 + sh, x0 + bb, y1, z1 + sh, bagMat, { tint: [k, k, k * 0.97] });
          else decor(x0 + sh, y0, z0 + a, x1 + sh, y1, z0 + bb, bagMat, { tint: [k, k, k * 0.97] });
        }
      }
    };
    const car = (cx, cz, alongX, tint) => {
      const L = 4.3, W = 1.8;
      const bx = (a0, a1, w0, w1, y0, y1, mat, o = {}) => {
        if (alongX) decor(cx + a0, y0, cz + w0, cx + a1, y1, cz + w1, mat, Object.assign({ tint }, o));
        else decor(cx + w0, y0, cz + a0, cx + w1, y1, cz + a1, mat, Object.assign({ tint }, o));
      };
      if (alongX) { solid(cx - L / 2, 0, cz - W / 2, cx + L / 2, 0.95, cz + W / 2, 'paint', { noVis: true }); solid(cx - 1.25, 0.95, cz - 0.82, cx + 0.95, 1.5, cz + 0.82, 'paint', { noVis: true }); }
      else { solid(cx - W / 2, 0, cz - L / 2, cx + W / 2, 0.95, cz + L / 2, 'paint', { noVis: true }); solid(cx - 0.82, 0.95, cz - 1.25, cx + 0.82, 1.5, cz + 0.95, 'paint', { noVis: true }); }
      bx(-L / 2, L / 2, -W / 2, W / 2, 0.32, 0.95, 'paint');
      bx(-L / 2 - 0.08, -L / 2 + 0.05, -W / 2 + 0.05, W / 2 - 0.05, 0.3, 0.55, 'darkmetal', { tint: [1, 1, 1] });
      bx(L / 2 - 0.05, L / 2 + 0.08, -W / 2 + 0.05, W / 2 - 0.05, 0.3, 0.55, 'darkmetal', { tint: [1, 1, 1] });
      bx(-1.2, 0.9, -0.78, 0.78, 0.95, 1.42, 'glass', { tint: [1, 1, 1] });
      bx(-1.25, 0.95, -0.82, 0.82, 1.42, 1.5, 'paint');
      for (const a of [-1.2, 0.85]) for (const w of [-0.8, 0.74]) bx(a, a + 0.07, w, w + 0.06, 0.95, 1.42, 'paint');
      for (const a of [-L / 2 + 0.78, L / 2 - 0.78]) for (const s of [-1, 1]) {
        props.wheels.push(alongX ? { x: cx + a, y: 0.33, z: cz + s * (W / 2 - 0.02), rotY: 0 } : { x: cx + s * (W / 2 - 0.02), y: 0.33, z: cz + a, rotY: Math.PI / 2 });
      }
    };
    const addContainerRim = (x0, z0, x1, z1, yTop, tint, rimTint) => {
      const rh = 0.12, ov = 0.04, rt = 0.10, ry0 = yTop - rh, deckY = yTop - 0.06;
      decor(x0 + rt, deckY - 0.04, z0 + rt, x1 - rt, deckY, z1 - rt, 'metal', {
        tint: [tint[0] * 0.88, tint[1] * 0.88, tint[2] * 0.88], faces: ['py'], cull: false, ao: false,
      });
      decor(x0 - ov, ry0, z0 - ov, x1 + ov, yTop, z0 + rt, 'darkmetal', { tint: rimTint, cull: false });
      decor(x0 - ov, ry0, z1 - rt, x1 + ov, yTop, z1 + ov, 'darkmetal', { tint: rimTint, cull: false });
      decor(x0 - ov, ry0, z0 + rt, x0 + rt, yTop, z1 - rt, 'darkmetal', { tint: rimTint, faces: ['px', 'nx', 'py', 'ny'], cull: false });
      decor(x1 - rt, ry0, z0 + rt, x1 + ov, yTop, z1 - rt, 'darkmetal', { tint: rimTint, faces: ['px', 'nx', 'py', 'ny'], cull: false });
    };
    const container = (x0, z0, x1, z1, h, tint, y0 = 0) => {
      solid(x0, y0, z0, x1, y0 + h, z1, 'metal', { noVis: true });
      decor(x0, y0, z0, x1, y0 + h - 0.12, z1, 'metal', { tint, skipTop: true });
      addContainerRim(x0, z0, x1, z1, y0 + h, tint, [0.8, 0.8, 0.82]);
    };
    const hollowContainer = (x0, z0, x1, z1, h, tint) => {
      const t = 0.28;
      solid(x0, 0, z0, x0 + t, h - 0.25, z1, 'metal', { tint, skipTop: true });
      solid(x1 - t, 0, z0, x1, h - 0.25, z1, 'metal', { tint, skipTop: true });
      solid(x0, h - 0.25, z0, x1, h, z1, 'metal', { noVis: true });
      decor(x0, h - 0.25, z0, x1, h - 0.12, z1, 'metal', { tint, skipTop: true });
      addContainerRim(x0, z0, x1, z1, h, tint, [0.82, 0.82, 0.84]);
      lamp((x0 + x1) * 0.5, h - 0.53, (z0 + z1) * 0.5);
    };
    const ramp = (x0, z0, x1, z1, y0, y1, axis, rising, mat = 'concrete', yBase) => {
      const steps = Math.max(2, Math.ceil(Math.abs(y1 - y0) / 0.1));
      const base = yBase != null ? yBase : Math.min(0, y0, y1);
      for (let i = 0; i < steps; i++) {
        const top = y0 + (i + 0.5) / steps * (y1 - y0);
        if (axis === 'x') {
          const a = rising > 0 ? x0 + (x1 - x0) * i / steps : x1 - (x1 - x0) * i / steps;
          const b2 = rising > 0 ? x0 + (x1 - x0) * (i + 1) / steps : x1 - (x1 - x0) * (i + 1) / steps;
          solid(a, base, z0, b2, top, z1, mat, { ramp: true, noVis: true });
        } else {
          const a = rising > 0 ? z0 + (z1 - z0) * i / steps : z1 - (z1 - z0) * i / steps;
          const b2 = rising > 0 ? z0 + (z1 - z0) * (i + 1) / steps : z1 - (z1 - z0) * (i + 1) / steps;
          solid(x0, base, a, x1, top, b2, mat, { ramp: true, noVis: true });
        }
      }
      props.ramps.push({ x0, z0, x1, z1, y0, y1, axis, rising, mat, yBase: base });
    };
    const stairs = (x0, z0, x1, z1, y0, y1, axis, rising, n, mat = 'trim', yBase) => {
      const base = yBase != null ? yBase : Math.min(0, y0, y1);
      for (let i = 0; i < n; i++) {
        const top = y0 + (i + 1) / n * (y1 - y0);
        if (axis === 'x') {
          const a = rising > 0 ? x0 + (x1 - x0) * i / n : x1 - (x1 - x0) * (i + 1) / n;
          const b2 = rising > 0 ? x0 + (x1 - x0) * (i + 1) / n : x1 - (x1 - x0) * i / n;
          solid(a, base, z0, b2, top, z1, mat, { tint: [0.95, 0.9, 0.84] });
        } else {
          const a = rising > 0 ? z0 + (z1 - z0) * i / n : z1 - (z1 - z0) * (i + 1) / n;
          const b2 = rising > 0 ? z0 + (z1 - z0) * (i + 1) / n : z1 - (z1 - z0) * i / n;
          solid(x0, base, a, x1, top, b2, mat, { tint: [0.95, 0.9, 0.84] });
        }
      }
    };
    const palm = (x, z, h) => {
      solid(x - 0.24, 0, z - 0.24, x + 0.24, Math.min(h, 3.6), z + 0.24, 'wood', { noVis: true, noDecal: true });
      props.palms.push({ x, z, h });
    };
    const wire = (a, b2, sag = 0.8) => props.wires.push({ a, b: b2, sag });
    const lamp = (x, y, z) => props.lamps.push({ x, y, z });

    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const hold = (x, y, z, lx, ly, lz) => ({ pos: V(x, y, z), look: V(lx, ly + 1.5, lz) });

    // ---------------- v5.0 立体机关与场景特效建造原语 ----------------
    const surfPrism = (def) => {
      const sf = world.addSurfPrism(def);
      if (!sf) return null;
      const bodyPos = [], bodyNrm = [], bodyUv = [];
      const slopePos = [], slopeNrm = [], slopeUv = [];
      for (const tri of sf.tris) {
        const dstP = tri.isSlope ? slopePos : bodyPos;
        const dstN = tri.isSlope ? slopeNrm : bodyNrm;
        const dstU = tri.isSlope ? slopeUv : bodyUv;
        const alongZ = Math.abs(tri.nx) >= Math.abs(tri.nz);
        for (const p of [tri.v0, tri.v1, tri.v2]) {
          dstP.push(p[0], p[1], p[2]);
          dstN.push(tri.nx, tri.ny, tri.nz);
          dstU.push(alongZ ? p[2] * 0.25 : p[0] * 0.25, p[1] * 0.35);
        }
      }
      if (bodyPos.length) {
        const bg = new THREE.BufferGeometry();
        bg.setAttribute('position', new THREE.Float32BufferAttribute(bodyPos, 3));
        bg.setAttribute('normal', new THREE.Float32BufferAttribute(bodyNrm, 3));
        bg.setAttribute('uv', new THREE.Float32BufferAttribute(bodyUv, 2));
        const bm = trackMat(new THREE.MeshStandardMaterial({
          color: 0x1e2536, roughness: 0.32, metalness: 0.68, envMapIntensity: 1.3,
          side: sf.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
        }));
        const mesh = new THREE.Mesh(bg, bm);
        mesh.receiveShadow = true; mesh.castShadow = true;
        extraGroup.add(mesh);
      }
      if (slopePos.length) {
        const sg = new THREE.BufferGeometry();
        sg.setAttribute('position', new THREE.Float32BufferAttribute(slopePos, 3));
        sg.setAttribute('normal', new THREE.Float32BufferAttribute(slopeNrm, 3));
        sg.setAttribute('uv', new THREE.Float32BufferAttribute(slopeUv, 2));
        const neonCol = new THREE.Color(def.emissive || 0x22e8ff);
        const surfShader = trackMat(new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uAccent: { value: neonCol },
            uBase: { value: new THREE.Color(def.color || 0x162235) },
          },
          vertexShader: `
            varying vec2 vUv;
            varying vec3 vNrm;
            void main() {
              vUv = uv;
              vNrm = normalize(normalMatrix * normal);
              gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }`,
          fragmentShader: `
            uniform float uTime;
            uniform vec3 uAccent, uBase;
            varying vec2 vUv;
            varying vec3 vNrm;
            void main() {
              float chev = fract(vUv.x * 1.2 - uTime * 1.15 - abs(fract(vUv.y * 0.85) - 0.5) * 1.4);
              float stripe = smoothstep(0.82, 0.94, chev) * (1.0 - smoothstep(0.95, 1.0, chev));
              float edgeY = smoothstep(0.08, 0.0, fract(vUv.y)) + smoothstep(0.92, 1.0, fract(vUv.y));
              float shade = 0.62 + 0.38 * clamp(vNrm.y * 0.6 + 0.5, 0.0, 1.0);
              vec3 col = uBase * shade + uAccent * (stripe * 1.45 + edgeY * 0.55 + 0.14);
              gl_FragColor = vec4(col, 1.0);
            }`,
          side: sf.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
        }));
        addAnimator((dt) => { surfShader.uniforms.uTime.value += dt; });
        const sm = new THREE.Mesh(sg, surfShader);
        sm.receiveShadow = true;
        extraGroup.add(sm);
      }
      // 霓虹脊线/边缘发光导轨（防泛光频闪）
      const railCol = new THREE.Color(def.emissive || 0x28f0ff).multiplyScalar(1.24);
      const railMat = trackMat(new THREE.MeshBasicMaterial({ color: railCol }));
      const sx = sf.maxX - sf.minX, sz = sf.maxZ - sf.minZ;
      if (def.min && def.max) {
        const alongZ = (def.slopeAxis !== 'z');
        const ridgeX = (sf.minX + sf.maxX) * 0.5;
        const ridgeZ = (sf.minZ + sf.maxZ) * 0.5;
        if (alongZ) {
          const rg = new THREE.BoxGeometry(0.11, 0.11, Math.max(0.2, sz));
          const m = new THREE.Mesh(rg, railMat);
          m.position.set(def.wedge === 'single' ? (def.slopeDir < 0 ? sf.minX : sf.maxX) : ridgeX, sf.maxY + 0.02, ridgeZ);
          extraGroup.add(m);
          for (const ex of [sf.minX, sf.maxX]) {
            if (def.wedge === 'single' && ((def.slopeDir < 0 && ex === sf.minX) || (def.slopeDir >= 0 && ex === sf.maxX))) continue;
            const bm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, Math.max(0.2, sz)), railMat);
            bm.position.set(ex, sf.minY + 0.04, ridgeZ);
            extraGroup.add(bm);
          }
        } else {
          const rg = new THREE.BoxGeometry(Math.max(0.2, sx), 0.11, 0.11);
          const m = new THREE.Mesh(rg, railMat);
          m.position.set(ridgeX, sf.maxY + 0.02, def.wedge === 'single' ? (def.slopeDir < 0 ? sf.minZ : sf.maxZ) : ridgeZ);
          extraGroup.add(m);
          for (const ez of [sf.minZ, sf.maxZ]) {
            if (def.wedge === 'single' && ((def.slopeDir < 0 && ez === sf.minZ) || (def.slopeDir >= 0 && ez === sf.maxZ))) continue;
            const bm = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.2, sx), 0.08, 0.08), railMat);
            bm.position.set(ridgeX, sf.minY + 0.04, ez);
            extraGroup.add(bm);
          }
        }
      }
      return sf;
    };

    const jumpPad = (def) => {
      const pad = world.addJumpPad(def);
      if (!pad) return null;
      const g = new THREE.Group();
      const w = Math.max(1.2, pad.maxX - pad.minX);
      const d = Math.max(1.2, pad.maxZ - pad.minZ);
      const rad = Math.min(w, d) * 0.48;
      g.position.set(pad.center.x, pad.minY, pad.center.z);

      const baseMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1d2430, roughness: 0.35, metalness: 0.78 }));
      const base = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad * 1.12, 0.16, 8), baseMat);
      base.position.y = 0.095;
      base.receiveShadow = true; base.castShadow = true;
      g.add(base);

      const glowHex = def.color || 0x22f2ff;
      const coreCol = new THREE.Color(glowHex).multiplyScalar(1.24);
      const coreMat = trackMat(new THREE.MeshBasicMaterial({ color: coreCol }));
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.72, rad * 0.72, 0.04, 16), coreMat);
      disc.position.y = 0.185;
      g.add(disc);

      // 3 层动态上升发光气流光环
      const rings = [];
      const ringGeo = new THREE.TorusGeometry(rad * 0.78, 0.036, 8, 24);
      ringGeo.rotateX(Math.PI / 2);
      for (let i = 0; i < 3; i++) {
        const rm = trackMat(new THREE.MeshBasicMaterial({
          color: coreCol.clone(), transparent: true, opacity: 0.85,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }));
        const ring = new THREE.Mesh(ringGeo, rm);
        ring.position.y = 0.22 + i * 0.55;
        g.add(ring);
        rings.push({ mesh: ring, mat: rm, phase: i / 3 });
      }
      addAnimator((_dt, t) => {
        for (let i = 0; i < rings.length; i++) {
          const r = rings[i];
          const p = (t * 0.95 + r.phase) % 1;
          r.mesh.position.y = 0.22 + p * 1.75;
          const sc = 0.88 + p * 0.36;
          r.mesh.scale.set(sc, 1, sc);
          r.mat.opacity = Math.sin(p * Math.PI) * 0.88;
        }
      });
      extraGroup.add(g);
      return pad;
    };

    const ladder = (def) => {
      const lad = world.addLadder(def);
      if (!lad) return null;
      const g = new THREE.Group();
      const h = Math.max(0.8, lad.topY - lad.bottomY);
      const span = Math.abs(lad.nx) > Math.abs(lad.nz) ? Math.max(0.65, lad.maxZ - lad.minZ) : Math.max(0.65, lad.maxX - lad.minX);
      const halfSpan = Math.min(span * 0.42, 0.42);
      const backOff = -0.18;
      const rx = lad.cx + lad.nx * backOff, rz = lad.cz + lad.nz * backOff;
      const tx = -lad.nz, tz = lad.nx;

      const railMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x8ea0b2, roughness: 0.32, metalness: 0.85 }));
      const rungMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xc8d6e5, roughness: 0.28, metalness: 0.82 }));
      const markMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.32, 0.92, 0.22) }));

      const railGeo = new THREE.CylinderGeometry(0.032, 0.032, h, 8);
      for (const s of [-1, 1]) {
        const rail = new THREE.Mesh(railGeo, railMat);
        rail.position.set(rx + tx * halfSpan * s, lad.bottomY + h * 0.5, rz + tz * halfSpan * s);
        rail.castShadow = true;
        g.add(rail);
      }
      const rungGeo = new THREE.CylinderGeometry(0.022, 0.022, halfSpan * 2, 8);
      const count = Math.max(3, Math.floor(h / 0.34));
      for (let i = 0; i < count; i++) {
        const ry = lad.bottomY + 0.22 + (i / Math.max(1, count - 1)) * (h - 0.36);
        const rung = new THREE.Mesh(rungGeo, rungMat);
        rung.position.set(rx, ry, rz);
        if (Math.abs(lad.nx) > Math.abs(lad.nz)) {
          rung.rotation.set(Math.PI / 2, 0, 0);
        } else {
          rung.rotation.set(0, 0, Math.PI / 2);
        }
        rung.castShadow = true;
        g.add(rung);
      }
      for (const yy of [lad.bottomY + 0.08, lad.topY - 0.06]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(lad.nx) > 0.5 ? 0.06 : halfSpan * 2.1, 0.06, Math.abs(lad.nx) > 0.5 ? halfSpan * 2.1 : 0.06), markMat);
        bar.position.set(rx + lad.nx * 0.04, yy, rz + lad.nz * 0.04);
        g.add(bar);
      }
      extraGroup.add(g);
      return lad;
    };

    const breakable = (def) => {
      const isLamp = def && def.visualKind === 'lamp';
      const isChandelier = def && def.visualKind === 'chandelier';
      const br = world.addBreakable((isLamp || isChandelier) ? Object.assign({}, def, { kind: 'glass' }) : def);
      if (!br) return null;
      if (isLamp) br.visualKind = 'lamp';
      if (isChandelier) br.visualKind = 'chandelier';
      const sx = Math.max(0.06, br.maxX - br.minX);
      const sy = Math.max(0.06, br.maxY - br.minY);
      const sz = Math.max(0.06, br.maxZ - br.minZ);
      const frameMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x26303c, roughness: 0.4, metalness: 0.78 }));

      const intact = new THREE.Group();
      intact.position.set(br.center.x, br.center.y, br.center.z);
      const cracked = new THREE.Group();
      cracked.position.set(br.center.x, br.center.y, br.center.z);
      cracked.visible = false;
      const broken = new THREE.Group();
      broken.position.set(br.center.x, br.center.y, br.center.z);
      broken.visible = false;
      const envTex = (typeof EnvInteract !== 'undefined' && typeof EnvInteract.getSharedTextures === 'function')
        ? EnvInteract.getSharedTextures()
        : null;

      if (isLamp) {
        // G10 + F02 可击灭悬吊灯具（亮度低于 Bloom 阈值 1.38，顶部严格留 >=0.02m 吊顶安全间隙）
        const cordM = trackMat(new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.85 }));
        const shadeM = trackMat(new THREE.MeshStandardMaterial({ color: 0x2a313c, roughness: 0.45, metalness: 0.65, side: THREE.DoubleSide }));
        const bulbM = trackMat(new THREE.MeshStandardMaterial({ color: 0xfff3d0, emissive: 0xffd27a, emissiveIntensity: 1.26, roughness: 0.2 }));
        const deadSocketM = trackMat(new THREE.MeshStandardMaterial({ color: 0x12151a, roughness: 0.9 }));
        const haloM = trackMat(new THREE.MeshBasicMaterial({
          color: new THREE.Color(1.05, 0.84, 0.48), transparent: true, opacity: 0.14,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }));
        const cordLen = 0.26;
        const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, cordLen, 5), cordM);
        cord.position.y = 0.22;
        const shade = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.13, 12, 1, true), shadeM);
        shade.position.y = 0.07;
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.068, 10, 8), bulbM);
        const halo = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), haloM);
        intact.add(cord, shade, bulb, halo);
        const bCord = cord.clone();
        const bShade = shade.clone();
        bShade.rotation.z = 0.28;
        const bSock = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.025, 0.055, 8), deadSocketM);
        bSock.position.y = 0.01;
        broken.add(bCord, bShade, bSock);
      } else if (br.kind === 'wood') {
        // F02 渐进木门/木板（0 完好 -> 1 裂损+装饰弹孔[绝不改穿透] -> 2 击穿通行）
        const woodMat = M.door || trackMat(new THREE.MeshStandardMaterial({ color: 0x7c5333, roughness: 0.82 }));
        const panel = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), woodMat);
        panel.castShadow = true; panel.receiveShadow = true;
        intact.add(panel);
        const thinX = sx < sz;
        for (const s of [-1, 1]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(thinX ? sx + 0.04 : 0.08, sy, thinX ? 0.08 : sz + 0.04), frameMat);
          if (thinX) post.position.z = s * (sz * 0.5 - 0.04); else post.position.x = s * (sx * 0.5 - 0.04);
          intact.add(post); broken.add(post.clone());
          const bar = new THREE.Mesh(new THREE.BoxGeometry(thinX ? sx + 0.04 : sx, 0.08, thinX ? sz : sz + 0.04), frameMat);
          bar.position.y = s * (sy * 0.5 - 0.04);
          intact.add(bar); broken.add(bar.clone());
        }
        // Stage 1 破损木刺覆盖层（双侧外偏 0.018m + polygonOffset 防共面闪烁）
        const splMat = trackMat(new THREE.MeshBasicMaterial({
          map: envTex && envTex.splinter ? envTex.splinter : null,
          color: envTex && envTex.splinter ? 0xffffff : 0x2c180a,
          transparent: true, opacity: 0.88, depthWrite: false, side: THREE.DoubleSide,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        }));
        const pw = thinX ? sz * 0.86 : sx * 0.86;
        const ph = sy * 0.86;
        for (const side of [-1, 1]) {
          const ov = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), splMat);
          if (thinX) { ov.position.x = side * (sx * 0.5 + 0.018); ov.rotation.y = Math.PI * 0.5; }
          else { ov.position.z = side * (sz * 0.5 + 0.018); }
          cracked.add(ov);
        }
      } else if (br.kind === 'glass') {
        const glassMat = trackMat(new THREE.MeshStandardMaterial({
          color: 0x8be4ff, emissive: 0x124864, emissiveIntensity: 0.55,
          transparent: true, opacity: 0.36, roughness: 0.06, metalness: 0.25,
          depthWrite: false, side: THREE.DoubleSide,
        }));
        const pane = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), glassMat);
        intact.add(pane);
        const edgeGlow = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.32, 1.05, 1.32) }));
        const crackMat = trackMat(new THREE.MeshBasicMaterial({
          map: envTex && envTex.crack ? envTex.crack : null,
          color: 0xe6f8ff,
          transparent: true, opacity: 0.82, depthWrite: false, side: THREE.DoubleSide,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        }));
        const isHoriz = sy <= Math.min(sx, sz) * 0.4;
        if (isHoriz) {
          for (const s of [-1, 1]) {
            const b1 = new THREE.Mesh(new THREE.BoxGeometry(sx, sy + 0.02, 0.08), frameMat);
            b1.position.z = s * (sz * 0.5 - 0.04); intact.add(b1); broken.add(b1.clone());
            const b2 = new THREE.Mesh(new THREE.BoxGeometry(0.08, sy + 0.02, sz), frameMat);
            b2.position.x = s * (sx * 0.5 - 0.04); intact.add(b2); broken.add(b2.clone());
          }
          const strip = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.85, 0.02, 0.05), edgeGlow);
          strip.position.y = sy * 0.5 + 0.005; intact.add(strip);
          const cOv = new THREE.Mesh(new THREE.PlaneGeometry(sx * 0.9, sz * 0.9), crackMat);
          cOv.rotation.x = -Math.PI * 0.5;
          cOv.position.y = sy * 0.5 + 0.018;
          cracked.add(cOv);
        } else {
          const thinX = sx < sz;
          const bw = thinX ? sx + 0.03 : 0.07;
          const bd = thinX ? 0.07 : sz + 0.03;
          for (const s of [-1, 1]) {
            const post = new THREE.Mesh(new THREE.BoxGeometry(bw, sy, bd), frameMat);
            if (thinX) post.position.z = s * (sz * 0.5 - 0.035); else post.position.x = s * (sx * 0.5 - 0.035);
            intact.add(post); broken.add(post.clone());
            const bar = new THREE.Mesh(new THREE.BoxGeometry(thinX ? sx + 0.03 : sx, 0.07, thinX ? sz : sz + 0.03), frameMat);
            bar.position.y = s * (sy * 0.5 - 0.035);
            intact.add(bar); broken.add(bar.clone());
          }
          const midStripe = new THREE.Mesh(new THREE.BoxGeometry(thinX ? sx + 0.02 : sx * 0.88, 0.05, thinX ? sz * 0.88 : sz + 0.02), edgeGlow);
          intact.add(midStripe);
          const cw = thinX ? sz * 0.88 : sx * 0.88;
          const ch = sy * 0.88;
          for (const side of [-1, 1]) {
            const cOv = new THREE.Mesh(new THREE.PlaneGeometry(cw, ch), crackMat);
            if (thinX) { cOv.position.x = side * (sx * 0.5 + 0.016); cOv.rotation.y = Math.PI * 0.5; }
            else { cOv.position.z = side * (sz * 0.5 + 0.016); }
            cracked.add(cOv);
          }
        }
      } else {
        const slatMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x62707e, roughness: 0.38, metalness: 0.78 }));
        const thinX = sx < sz;
        const nSlats = Math.max(4, Math.min(10, Math.round(sy / 0.24)));
        for (let i = 0; i < nSlats; i++) {
          const yy = -sy * 0.44 + (i / Math.max(1, nSlats - 1)) * (sy * 0.88);
          const slat = new THREE.Mesh(
            new THREE.BoxGeometry(thinX ? Math.max(sx, 0.08) : sx * 0.92, 0.06, thinX ? sz * 0.92 : Math.max(sz, 0.08)),
            slatMat,
          );
          slat.position.y = yy;
          if (thinX) slat.rotation.z = 0.35; else slat.rotation.x = 0.35;
          slat.castShadow = true;
          intact.add(slat);
        }
        for (const s of [-1, 1]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(thinX ? sx + 0.05 : 0.08, sy, thinX ? 0.08 : sz + 0.05), frameMat);
          if (thinX) post.position.z = s * (sz * 0.5 - 0.04); else post.position.x = s * (sx * 0.5 - 0.04);
          intact.add(post); broken.add(post.clone());
          const bar = new THREE.Mesh(new THREE.BoxGeometry(thinX ? sx + 0.05 : sx, 0.08, thinX ? sz : sz + 0.05), frameMat);
          bar.position.y = s * (sy * 0.5 - 0.04);
          intact.add(bar); broken.add(bar.clone());
        }
      }

      br.mesh = intact;
      br.crackedMesh = cracked;
      br.brokenMesh = broken;
      extraGroup.add(intact);
      extraGroup.add(cracked);
      extraGroup.add(broken);
      return br;
    };

    // F02: 悬吊吊灯原语（挂点严格低于天花板 >=0.02m，受击/爆炸触发阻尼单摆摆动）
    const chandelier = (def) => {
      if (!def) return null;
      const x = Number(def.x) || 0;
      const pivotY = Number(def.pivotY != null ? def.pivotY : (def.y != null ? def.y + 0.5 : 3.16));
      const z = Number(def.z) || 0;
      const armLen = def.armLen != null ? Math.max(0.32, Number(def.armLen)) : 0.62;
      const chId = def.id || ('ch_' + world.chandeliers.length);
      const grp = new THREE.Group();
      grp.position.set(x, pivotY, z);

      const rodM = trackMat(new THREE.MeshStandardMaterial({ color: 0x262d38, roughness: 0.42, metalness: 0.78 }));
      const ringM = trackMat(new THREE.MeshStandardMaterial({ color: 0x3b4452, roughness: 0.36, metalness: 0.72 }));
      const bulbM = trackMat(new THREE.MeshStandardMaterial({ color: 0xfff0c8, emissive: 0xffc970, emissiveIntensity: 1.24, roughness: 0.2 }));
      const deadM = trackMat(new THREE.MeshStandardMaterial({ color: 0x161a20, roughness: 0.85 }));

      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, armLen, 6), rodM);
      rod.position.y = -armLen * 0.5;
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.30, 0.022, 6, 18), ringM);
      hoop.rotation.x = Math.PI * 0.5;
      hoop.position.y = -armLen;
      grp.add(rod, hoop);

      const intactBulbs = new THREE.Group();
      const brokenBulbs = new THREE.Group();
      brokenBulbs.visible = false;
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        const bx = Math.cos(ang) * 0.30, bz = Math.sin(ang) * 0.30;
        const b1 = new THREE.Mesh(new THREE.SphereGeometry(0.052, 8, 6), bulbM);
        b1.position.set(bx, -armLen - 0.05, bz);
        intactBulbs.add(b1);
        const b2 = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.018, 0.04, 6), deadM);
        b2.position.set(bx, -armLen - 0.03, bz);
        brokenBulbs.add(b2);
      }
      grp.add(intactBulbs, brokenBulbs);
      extraGroup.add(grp);

      const ch = world.addChandelier({
        id: chId,
        pivot: [x, pivotY, z],
        armLen,
        mesh: grp,
        breakableId: chId,
      });
      const bobY = pivotY - armLen;
      const br = world.addBreakable({
        id: chId,
        min: [x - 0.34, bobY - 0.12, z - 0.34],
        max: [x + 0.34, bobY + 0.14, z + 0.34],
        hp: def.hp != null ? def.hp : 25,
        kind: 'glass',
        visualKind: 'chandelier',
        maxStage: 1,
        chandelierId: chId,
        mesh: intactBulbs,
        brokenMesh: brokenBulbs,
      });
      if (ch && br) ch.breakableId = br.id;
      return ch;
    };

    // F03: 按 E 动态旋转门原语（门框/门楣/门板严格留 >=0.02m 间隙，零共面闪烁）
    const interactiveDoor = (def) => {
      if (!def || typeof world.addDoor !== 'function') return null;
      const pivot = new THREE.Group();
      const h = Array.isArray(def.hinge) ? def.hinge : [def.hinge.x || 0, def.hinge.y || 0, def.hinge.z || 0];
      const w = def.width != null ? Math.max(0.8, Number(def.width)) : 1.65;
      const hh = def.height != null ? Math.max(1.8, Number(def.height)) : 2.36;
      const th = def.thickness != null ? Number(def.thickness) : 0.10;
      const fClr = 0.02;
      const cd = Array.isArray(def.closedDir) ? def.closedDir : [1, 0];
      const cLen = Math.hypot(cd[0], cd[1]) || 1;
      const cdx = cd[0] / cLen, cdz = cd[1] / cLen;
      const n0x = -cdz, n0z = cdx;

      pivot.position.set(h[0], h[1], h[2]);
      const leafMat = def.mat === 'metal'
        ? trackMat(new THREE.MeshStandardMaterial({ color: 0x455568, roughness: 0.42, metalness: 0.68 }))
        : (M.door || trackMat(new THREE.MeshStandardMaterial({ color: 0x7a502d, roughness: 0.78 })));
      const handleMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd4b26a, roughness: 0.32, metalness: 0.82 }));
      const trimFrameMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x262e38, roughness: 0.5, metalness: 0.65 }));

      // 门板在铰链本地坐标沿 closedDir 伸展 [0.02 .. w-0.02]，高 [0.02 .. hh+0.02]
      const leafLen = Math.max(0.4, w - 0.04);
      const leafGeo = new THREE.BoxGeometry(
        Math.abs(cdx) > Math.abs(cdz) ? leafLen : th,
        hh,
        Math.abs(cdx) > Math.abs(cdz) ? th : leafLen,
      );
      const leafMesh = new THREE.Mesh(leafGeo, leafMat);
      leafMesh.position.set(cdx * (w * 0.5), fClr + hh * 0.5, cdz * (w * 0.5));
      leafMesh.castShadow = true;
      leafMesh.receiveShadow = true;
      pivot.add(leafMesh);

      // 双侧把手（各外偏 thickness*0.5 + 0.028m，零重叠）
      const hDist = w * 0.84;
      for (const side of [-1, 1]) {
        const knob = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.045, 0.06), handleMat);
        knob.position.set(
          cdx * hDist + n0x * side * (th * 0.5 + 0.032),
          fClr + 1.04,
          cdz * hDist + n0z * side * (th * 0.5 + 0.032),
        );
        pivot.add(knob);
      }

      // 铰链端门框柱与顶部过梁（与门扇留 >=0.02m 清晰间距，杜绝 Z-fighting）
      const frameGrp = new THREE.Group();
      const postH = hh + 0.02;
      const postW = 0.08;
      const postMesh = new THREE.Mesh(
        new THREE.BoxGeometry(Math.abs(cdx) > Math.abs(cdz) ? postW : th + 0.04, postH, Math.abs(cdx) > Math.abs(cdz) ? th + 0.04 : postW),
        trimFrameMat,
      );
      postMesh.position.set(h[0] - cdx * (postW * 0.5 + 0.02), h[1] + fClr + postH * 0.5, h[2] - cdz * (postW * 0.5 + 0.02));
      const lintelW = w + postW + 0.06;
      const lintelMesh = new THREE.Mesh(
        new THREE.BoxGeometry(Math.abs(cdx) > Math.abs(cdz) ? lintelW : th + 0.05, 0.10, Math.abs(cdx) > Math.abs(cdz) ? th + 0.05 : lintelW),
        trimFrameMat,
      );
      lintelMesh.position.set(h[0] + cdx * (w * 0.5 - 0.02), h[1] + fClr + hh + 0.02 + 0.05, h[2] + cdz * (w * 0.5 - 0.02));
      frameGrp.add(postMesh, lintelMesh);
      extraGroup.add(frameGrp, pivot);

      return world.addDoor(Object.assign({}, def, { mesh: pivot, floorClearance: fClr }));
    };

    // F04: 浅水区 / 沙地区地表标记原语（水面抬高 >=0.026m + polygonOffset 防共面闪烁）
    const surfaceZone = (def) => {
      if (!def || typeof world.addSurfaceZone !== 'function') return null;
      const z = world.addSurfaceZone(def);
      if (!z) return null;
      if (z.surface === 'water' && !def.noVis) {
        const w = Math.max(0.5, z.maxX - z.minX);
        const d = Math.max(0.5, z.maxZ - z.minZ);
        const waterPuddleMat = trackMat(new THREE.MeshStandardMaterial({
          color: mapId === 'frost' ? 0x4ca6c8 : 0x2a667c,
          roughness: 0.10,
          metalness: 0.25,
          transparent: true,
          opacity: 0.62,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }));
        const geo = new THREE.PlaneGeometry(w, d);
        geo.rotateX(-Math.PI * 0.5);
        const mesh = new THREE.Mesh(geo, waterPuddleMat);
        mesh.position.set((z.minX + z.maxX) * 0.5, z.minY + 0.028, (z.minZ + z.maxZ) * 0.5);
        mesh.receiveShadow = true;
        extraGroup.add(mesh);
      }
      return z;
    };

    // F05: 轻量可击飞物理道具原语（decor 无碰撞易拉罐/锥桶 vs cover 同步路障/油桶）
    const microProp = (def) => {
      if (!def || typeof world.addMicroProp !== 'function') return null;
      const kind = def.kind === 'cover' ? 'cover' : 'decor';
      const propType = def.propType || (kind === 'cover' ? 'barrel' : 'can');
      const grp = new THREE.Group();
      if (propType === 'can') {
        const cMat = trackMat(new THREE.MeshStandardMaterial({ color: def.color || 0xd83232, roughness: 0.35, metalness: 0.72 }));
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.16, 10), cMat);
        m.position.y = 0.08;
        grp.add(m);
      } else if (propType === 'cone') {
        const coneMat = trackMat(new THREE.MeshStandardMaterial({ color: def.color || 0xff6b1a, roughness: 0.58 }));
        const baseMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x20242a, roughness: 0.85 }));
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.52, 10), coneMat);
        cone.position.y = 0.29;
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.05, 0.34), baseMat);
        base.position.y = 0.025;
        grp.add(base, cone);
      } else if (propType === 'barricade') {
        const barMat = trackMat(new THREE.MeshStandardMaterial({ color: def.color || 0xd89428, roughness: 0.62 }));
        const legMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.55, metalness: 0.6 }));
        const board = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.28, 0.10), barMat);
        board.position.y = 0.68;
        board.castShadow = true;
        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.82, 0.38), legMat);
        legL.position.set(-0.36, 0.41, 0);
        const legR = legL.clone();
        legR.position.x = 0.36;
        grp.add(board, legL, legR);
      } else {
        const dMat = trackMat(new THREE.MeshStandardMaterial({ color: def.color || 0x9e3224, roughness: 0.46, metalness: 0.55 }));
        const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.90, 14), dMat);
        drum.position.y = 0.45;
        drum.castShadow = true; drum.receiveShadow = true;
        grp.add(drum);
      }
      extraGroup.add(grp);
      return world.addMicroProp(Object.assign({}, def, { kind, propType, mesh: grp }));
    };

    const spawnPilotBreakables = (pilotCfg) => {
      if (!pilotCfg) return;
      if (Array.isArray(pilotCfg.glass)) {
        for (const gDef of pilotCfg.glass) {
          breakable({ id: gDef.id, min: gDef.min, max: gDef.max, hp: gDef.hp, kind: gDef.kind || 'glass' });
        }
      }
      if (Array.isArray(pilotCfg.wood)) {
        for (const wDef of pilotCfg.wood) {
          breakable({ id: wDef.id, min: wDef.min, max: wDef.max, hp: wDef.hp || 75, kind: 'wood' });
        }
      }
      if (Array.isArray(pilotCfg.lamps)) {
        for (const lDef of pilotCfg.lamps) {
          breakable({
            id: lDef.id,
            min: [lDef.x - 0.22, lDef.y - 0.14, lDef.z - 0.22],
            max: [lDef.x + 0.22, lDef.y + 0.20, lDef.z + 0.22],
            hp: lDef.hp || 15,
            kind: 'glass',
            visualKind: 'lamp',
          });
        }
      }
      if (Array.isArray(pilotCfg.chandeliers)) {
        for (const cDef of pilotCfg.chandeliers) {
          chandelier(cDef);
        }
      }
    };

    const checkpointBeacon = (cp) => {
      if (!cp || !cp.pos) return;
      const g = new THREE.Group();
      const px = cp.pos.x, py = cp.pos.y, pz = cp.pos.z;
      g.position.set(px, py, pz);
      g.rotation.y = cp.yaw || 0;
      const isFin = !!cp.isFinish;
      // 遵循深空红线：细霓虹亮度控制在 Bloom 阈值 1.38 以下，且立柱与横梁留出 >=0.02m 安全间隙零重叠
      const col = isFin ? new THREE.Color(1.32, 1.05, 0.24) : new THREE.Color(0.22, 1.12, 1.32);
      const bm = trackMat(new THREE.MeshBasicMaterial({ color: col }));
      const ringM = trackMat(new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity: 0.65,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      const pillarH = isFin ? 4.08 : 3.08;
      for (const s of [-1, 1]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.14, pillarH, 0.14), bm);
        p.position.set(s * (isFin ? 2.4 : 1.7), pillarH * 0.5, 0);
        g.add(p);
      }
      const topBar = new THREE.Mesh(new THREE.BoxGeometry(isFin ? 4.94 : 3.54, 0.14, 0.14), bm);
      topBar.position.set(0, pillarH + 0.02 + 0.07, 0);
      g.add(topBar);
      const padRing = new THREE.Mesh(new THREE.RingGeometry(isFin ? 1.5 : 1.0, isFin ? 1.9 : 1.25, 28), ringM);
      padRing.rotation.x = -Math.PI / 2;
      padRing.position.y = 0.04;
      g.add(padRing);
      const dia = new THREE.Mesh(new THREE.OctahedronGeometry(isFin ? 0.55 : 0.34, 0), bm);
      dia.position.y = isFin ? 5.0 : 3.8;
      g.add(dia);
      addAnimator((dt, t) => {
        dia.rotation.y += dt * 1.8;
        dia.position.y = (isFin ? 5.0 : 3.8) + Math.sin(t * 2.6 + (cp.index || 0)) * 0.22;
      });
      extraGroup.add(g);
    };

    // ---------------- v5.1 动态跑酷机关与视觉引导原语 ----------------
    const movingPlatform = (def) => {
      const sz = Array.isArray(def.size) ? def.size : [3.4, 0.5, 3.4];
      const w = Math.max(0.5, sz[0]), h = Math.max(0.2, sz[1]), d = Math.max(0.5, sz[2]);
      const accentHex = def.color || 0x22e8ff;
      const g = new THREE.Group();
      const bodyMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0x243144, roughness: 0.52, metalness: 0.42, envMapIntensity: 0.65,
        shadowSide: THREE.BackSide,
      }));
      const deck = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), bodyMat);
      deck.castShadow = true; deck.receiveShadow = true;
      g.add(deck);

      const glowCol = new THREE.Color(accentHex).multiplyScalar(1.24);
      const trimMat = trackMat(new THREE.MeshBasicMaterial({ color: glowCol }));
      const bar1 = new THREE.Mesh(new THREE.BoxGeometry(w + 0.11, 0.06, 0.05), trimMat);
      bar1.position.set(0, h * 0.44, d * 0.5 + 0.035);
      const bar2 = bar1.clone(); bar2.position.z = -(d * 0.5 + 0.035);
      const bar3 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.06, d + 0.015), trimMat);
      bar3.position.set(w * 0.5 + 0.035, h * 0.44, 0);
      const bar4 = bar3.clone(); bar4.position.x = -(w * 0.5 + 0.035);
      g.add(bar1, bar2, bar3, bar4);

      // 底部悬浮磁力发光盘
      const hoverMat = trackMat(new THREE.MeshBasicMaterial({
        color: glowCol, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const thrust = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(w, d) * 0.28, Math.min(w, d) * 0.16, 0.14, 12), hoverMat);
      thrust.position.y = -h * 0.5 - 0.07;
      g.add(thrust);
      extraGroup.add(g);

      // 运动轨迹导轨线（清晰指示往返路径）
      if (def.startPos && def.endPos) {
        const sp = def.startPos, ep = def.endPos;
        const dx = ep[0] - sp[0], dy = ep[1] - sp[1], dz = ep[2] - sp[2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 0.2) {
          const trackMatRail = trackMat(new THREE.MeshBasicMaterial({
            color: new THREE.Color(accentHex).multiplyScalar(0.9), transparent: true, opacity: 0.32, depthWrite: false,
          }));
          const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, dist, 6), trackMatRail);
          rail.position.set((sp[0] + ep[0]) * 0.5, (sp[1] + ep[1]) * 0.5 - h * 0.55, (sp[2] + ep[2]) * 0.5);
          rail.quaternion.setFromUnitVectors(UP, new THREE.Vector3(dx / dist, dy / dist, dz / dist));
          extraGroup.add(rail);
        }
      }

      return world.addMovingPlatform(Object.assign({}, def, { mesh: g }));
    };

    const crumbleTile = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(0.4, Math.abs(mx[0] - mn[0]));
      const sy = Math.max(0.14, Math.abs(mx[1] - mn[1]));
      const sz = Math.max(0.4, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;

      const intact = new THREE.Group();
      intact.position.set(cx, cy, cz);
      const broken = new THREE.Group();
      broken.position.set(cx, cy, cz);
      broken.visible = false;

      const paneMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0x38d8ff, emissive: 0x0c4460, emissiveIntensity: 0.55,
        transparent: true, opacity: 0.44, roughness: 0.14, metalness: 0.22,
        depthWrite: false, side: THREE.DoubleSide,
      }));
      const pane = new THREE.Mesh(new THREE.BoxGeometry(sx - 0.14, sy * 0.72, sz - 0.14), paneMat);
      intact.add(pane);

      const frameMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x222c3b, roughness: 0.48, metalness: 0.72 }));
      const edgeMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.24, 1.08, 1.32) }));
      for (const s of [-1, 1]) {
        const f1 = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, 0.08), frameMat);
        f1.position.z = s * (sz * 0.5 - 0.04); intact.add(f1);
        const f2 = new THREE.Mesh(new THREE.BoxGeometry(0.08, sy, Math.max(0.1, sz - 0.17)), frameMat);
        f2.position.x = s * (sx * 0.5 - 0.04); intact.add(f2);
        const e1 = new THREE.Mesh(new THREE.BoxGeometry(sx - 0.04, 0.035, 0.035), edgeMat);
        e1.position.set(0, sy * 0.5 + 0.022, s * (sz * 0.5 - 0.04)); intact.add(e1);
        const e2 = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, Math.max(0.1, sz - 0.16)), edgeMat);
        e2.position.set(s * (sx * 0.5 - 0.04), sy * 0.5 + 0.022, 0); intact.add(e2);
      }
      // 碎裂态四角残框（提示重生位置）
      const ghostFrameMat = trackMat(new THREE.MeshBasicMaterial({
        color: 0xff9820, transparent: true, opacity: 0.22, depthWrite: false,
      }));
      for (const sx2 of [-1, 1]) for (const sz2 of [-1, 1]) {
        const corner = new THREE.Mesh(new THREE.BoxGeometry(0.24, sy * 0.5, 0.24), ghostFrameMat);
        corner.position.set(sx2 * (sx * 0.5 - 0.12), 0, sz2 * (sz * 0.5 - 0.12));
        broken.add(corner);
      }
      extraGroup.add(intact);
      extraGroup.add(broken);
      return world.addCrumbleTile(Object.assign({}, def, { mesh: intact, brokenMesh: broken, paneMat, edgeMat }));
    };

    const hazardLaser = (def) => {
      const p0 = def.p0, p1 = def.p1;
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
      const len = Math.max(0.2, Math.hypot(dx, dy, dz));
      const rad = def.radius != null ? def.radius : 0.16;
      const g = new THREE.Group();
      const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
      const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);

      const coreMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.32, 0.42, 0.36) }));
      const haloMat = trackMat(new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.34, 0.16, 0.28), transparent: true, opacity: 0.52,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const capMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x262c36, roughness: 0.4, metalness: 0.8 }));

      const core = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.34, rad * 0.34, len, 10), coreMat);
      core.quaternion.copy(q);
      const halo = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.88, rad * 0.88, len, 12), haloMat);
      halo.quaternion.copy(q);
      g.add(core, halo);
      for (const s of [-0.5, 0.5]) {
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.22, 10), capMat);
        cap.quaternion.copy(q);
        cap.position.set(dir.x * len * s, dir.y * len * s, dir.z * len * s);
        g.add(cap);
      }
      extraGroup.add(g);

      // 发射滑轨支柱
      if (def.moveAxis && def.moveRange > 0.05) {
        const ax = def.moveAxis;
        const axLen = Math.hypot(ax[0], ax[1], ax[2]) || 1;
        const ux = ax[0] / axLen, uy = ax[1] / axLen, uz = ax[2] / axLen;
        const railGeo = new THREE.CylinderGeometry(0.055, 0.055, def.moveRange * 2 + 0.3, 8);
        const rq = new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(ux, uy, uz));
        for (const ep of [p0, p1]) {
          const rMesh = new THREE.Mesh(railGeo, capMat);
          rMesh.position.set(ep[0], ep[1], ep[2]);
          rMesh.quaternion.copy(rq);
          extraGroup.add(rMesh);
        }
      }
      return world.addHazardLaser(Object.assign({}, def, { mesh: g }));
    };

    const stageGate = (opts = {}) => {
      const pos = opts.pos || [0, 0, 0];
      const w = opts.width || 4.8;
      const h = opts.height || 3.8;
      const colHex = opts.color || 0x22e8ff;
      const g = new THREE.Group();
      g.position.set(Array.isArray(pos) ? pos[0] : pos.x, Array.isArray(pos) ? pos[1] : pos.y, Array.isArray(pos) ? pos[2] : pos.z);
      g.rotation.y = opts.yaw || 0;
      const archMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1b2433, roughness: 0.55, metalness: 0.62 }));
      const glowMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(colHex).multiplyScalar(1.24) }));
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.32, h - 0.02, 0.42), archMat);
        post.position.set(s * (w * 0.5), h * 0.5 + 0.01, 0);
        post.castShadow = true;
        g.add(post);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.06, h * 0.84, 0.46), glowMat);
        strip.position.set(s * (w * 0.5 - s * 0.195), h * 0.5 + 0.02, 0);
        g.add(strip);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(w + 0.55, 0.34, 0.48), archMat);
      beam.position.set(0, h + 0.19, 0);
      g.add(beam);
      const topGlow = new THREE.Mesh(new THREE.BoxGeometry(w - 0.42, 0.07, 0.50), glowMat);
      topGlow.position.set(0, h - 0.04, 0);
      g.add(topGlow);
      extraGroup.add(g);
      return g;
    };

    const speedRing = (opts = {}) => {
      const pos = opts.pos || [0, 2, 0];
      const rad = opts.radius || 2.1;
      const colHex = opts.color || 0x22e8ff;
      const g = new THREE.Group();
      g.position.set(Array.isArray(pos) ? pos[0] : pos.x, Array.isArray(pos) ? pos[1] : pos.y, Array.isArray(pos) ? pos[2] : pos.z);
      g.rotation.set(opts.pitch || 0, opts.yaw || 0, opts.roll || 0);
      const col = new THREE.Color(colHex).multiplyScalar(1.24);
      const outerMat = trackMat(new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const innerMat = trackMat(new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const outer = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.065, 8, 36), outerMat);
      const inner = new THREE.Mesh(new THREE.TorusGeometry(rad * 0.86, 0.035, 6, 28), innerMat);
      g.add(outer, inner);
      addAnimator((dt) => {
        inner.rotation.z += dt * 1.4;
        outer.rotation.z -= dt * 0.55;
      });
      extraGroup.add(g);
      return g;
    };

    const floorChevron = (opts = {}) => {
      const x = opts.x || 0, y = opts.y || 0, z = opts.z || 0;
      const w = opts.width || 1.6, l = opts.length || 3.2;
      const col = new THREE.Color(opts.color || 0x22e8ff);
      const mat = trackMat(new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uColor: { value: col } },
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `
          uniform float uTime;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            float cy = fract(vUv.y * 3.0 - uTime * 1.6 + abs(vUv.x - 0.5) * 1.35);
            float bar = smoothstep(0.66, 0.80, cy) * (1.0 - smoothstep(0.86, 0.96, cy));
            float edge = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
            float a = bar * edge * 0.85;
            if (a < 0.02) discard;
            gl_FragColor = vec4(uColor * 1.22, a);
          }`,
      }));
      const geo = new THREE.PlaneGeometry(w, l);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y + 0.036, z);
      mesh.rotation.y = opts.yaw || 0;
      extraGroup.add(mesh);
      addAnimator((dt) => { mat.uniforms.uTime.value += dt; });
      return mesh;
    };

    // ---------------- v5.2 3D I Wanna 整蛊视觉原语 ----------------
    const spikeTrap = (def) => {
      const mn = def.min, mx = def.max;
      const dirArr = Array.isArray(def.dir) ? def.dir : [0, 1, 0];
      const dir = new THREE.Vector3(dirArr[0], dirArr[1], dirArr[2]).normalize();
      const sx = Math.max(Math.abs(dir.x) > 0.5 ? 0.04 : 0.35, Math.abs(mx[0] - mn[0]));
      const sy = Math.max(Math.abs(dir.y) > 0.5 ? 0.04 : 0.35, Math.abs(mx[1] - mn[1]));
      const sz = Math.max(Math.abs(dir.z) > 0.5 ? 0.04 : 0.35, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;
      const rise = def.rise != null ? def.rise : 0.9;

      // 隐藏式凹槽盖板（轻微沿法向偏移 + polygonOffset，彻底杜绝与地板/墙壁 Z-fighting 闪烁）
      const padMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0x201c26, roughness: 0.65, metalness: 0.55,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      const pad = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), padMat);
      pad.position.set(cx + dir.x * 0.018, cy + dir.y * 0.018, cz + dir.z * 0.018);
      extraGroup.add(pad);

      // 绯红发光四棱锥尖刺群（自动适配朝上/朝下/水平侧墙 3 轴分布）
      const spikeGrp = new THREE.Group();
      spikeGrp.position.set(cx + dir.x * 0.018, cy + dir.y * 0.018, cz + dir.z * 0.018);
      const spikeMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0xff2244, emissive: 0xd81032, emissiveIntensity: 1.30, roughness: 0.25, metalness: 0.45,
      }));
      const qDir = new THREE.Quaternion().setFromUnitVectors(UP, dir);
      const isHoriz = Math.abs(dir.y) < 0.5;
      if (isHoriz) {
        const spanA = Math.abs(dir.x) > 0.5 ? sz : sx;
        const spanB = sy;
        const na = Math.max(1, Math.min(6, Math.round(spanA / 0.55)));
        const nb = Math.max(1, Math.min(4, Math.round(spanB / 0.55)));
        const coneR = Math.min(0.22, Math.min(spanA / na, spanB / nb) * 0.45);
        const coneGeo = new THREE.ConeGeometry(coneR, rise, 4);
        coneGeo.translate(0, rise * 0.5, 0);
        coneGeo.applyQuaternion(qDir);
        for (let ia = 0; ia < na; ia++) {
          for (let ib = 0; ib < nb; ib++) {
            const oa = -spanA * 0.5 + (ia + 0.5) * (spanA / na);
            const ob = -spanB * 0.5 + (ib + 0.5) * (spanB / nb);
            const m = new THREE.Mesh(coneGeo, spikeMat);
            if (Math.abs(dir.x) > 0.5) m.position.set(0, ob, oa);
            else m.position.set(oa, ob, 0);
            spikeGrp.add(m);
          }
        }
      } else {
        const nx = Math.max(1, Math.min(6, Math.round(sx / 0.55)));
        const nz = Math.max(1, Math.min(6, Math.round(sz / 0.55)));
        const coneR = Math.min(0.24, Math.min(sx / nx, sz / nz) * 0.46);
        const coneGeo = new THREE.ConeGeometry(coneR, rise, 4);
        coneGeo.translate(0, rise * 0.5, 0);
        coneGeo.applyQuaternion(qDir);
        for (let ix = 0; ix < nx; ix++) {
          for (let iz = 0; iz < nz; iz++) {
            const ox = -sx * 0.5 + (ix + 0.5) * (sx / nx);
            const oz = -sz * 0.5 + (iz + 0.5) * (sz / nz);
            const m = new THREE.Mesh(coneGeo, spikeMat);
            m.position.set(ox, 0, oz);
            spikeGrp.add(m);
          }
        }
      }
      extraGroup.add(spikeGrp);
      return world.addSpikeTrap(Object.assign({}, def, { mesh: spikeGrp }));
    };

    const trollProjectile = (def) => {
      const kind = def.kind || 'apple';
      const r = def.radius != null ? def.radius : 0.55;
      const g = new THREE.Group();
      if (kind === 'apple') {
        // 标志性 3D 美味火星红苹果（高光圆润红果 + 棕色果蒂 + 鲜绿嫩叶）
        const bodyMat = trackMat(new THREE.MeshStandardMaterial({
          color: 0xe6182c, emissive: 0x52040c, emissiveIntensity: 0.65, roughness: 0.16, metalness: 0.12,
        }));
        const body = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14), bodyMat);
        body.scale.set(1.04, 0.92, 1.04);
        const stemMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c3618, roughness: 0.85 }));
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.08, r * 0.11, r * 0.48, 6), stemMat);
        stem.position.set(0, r * 0.96, 0);
        stem.rotation.z = -0.18;
        const leafMat = trackMat(new THREE.MeshStandardMaterial({
          color: 0x28e058, emissive: 0x0b521e, emissiveIntensity: 0.45, roughness: 0.4, side: THREE.DoubleSide,
        }));
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(r * 0.34, 8, 6), leafMat);
        leaf.scale.set(1.3, 0.25, 0.65);
        leaf.position.set(r * 0.28, r * 1.04, 0);
        leaf.rotation.z = 0.42;
        g.add(body, stem, leaf);
      } else if (kind === 'saw') {
        const discMat = trackMat(new THREE.MeshStandardMaterial({
          color: 0xcbd5e1, emissive: 0x3b0816, emissiveIntensity: 0.4, roughness: 0.25, metalness: 0.88,
        }));
        const rimMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.32, 0.20, 0.32) }));
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.84, r * 0.84, 0.09, 20), discMat);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.28, r * 0.28, 0.14, 12), rimMat);
        g.add(disc, hub);
        const toothGeo = new THREE.ConeGeometry(r * 0.18, r * 0.36, 3);
        toothGeo.rotateZ(-Math.PI / 2);
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          const tooth = new THREE.Mesh(toothGeo, rimMat);
          tooth.position.set(Math.cos(a) * r * 0.92, 0, Math.sin(a) * r * 0.92);
          tooth.rotation.y = -a;
          g.add(tooth);
        }
      } else {
        const bodyMat = trackMat(new THREE.MeshStandardMaterial({
          color: 0xf4f6fa, emissive: 0x220810, emissiveIntensity: 0.3, roughness: 0.3, metalness: 0.65,
        }));
        const noseMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.32, 0.24, 0.28) }));
        const flameMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.34, 0.85, 0.22) }));
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.34, r * 0.34, r * 1.6, 12), bodyMat);
        const nose = new THREE.Mesh(new THREE.ConeGeometry(r * 0.34, r * 0.65, 12), noseMat);
        nose.position.y = r * 1.12;
        const tail = new THREE.Mesh(new THREE.ConeGeometry(r * 0.26, r * 0.55, 10), flameMat);
        tail.rotation.x = Math.PI;
        tail.position.y = -r * 1.05;
        g.add(cyl, nose, tail);
        // 弹头严格朝向速度方向，杜绝竖立横飞穿帮
        if (Array.isArray(def.vel)) {
          const vDir = new THREE.Vector3(def.vel[0] || 0, def.vel[1] || 0, def.vel[2] || 0);
          if (vDir.lengthSq() > 1e-6) {
            vDir.normalize();
            g.quaternion.setFromUnitVectors(UP, vDir);
          }
        }
      }
      extraGroup.add(g);
      return world.addTrollProjectile(Object.assign({}, def, { mesh: g }));
    };

    const fakeBlock = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(0.25, Math.abs(mx[0] - mn[0]));
      const sy = Math.max(0.16, Math.abs(mx[1] - mn[1]));
      const sz = Math.max(0.25, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;
      const kind = def.kind === 'invisible' ? 'invisible' : 'phantom';

      if (kind === 'phantom') {
        // 幽灵假平台：外观与真平台完全一致，踩上去瞬间穿模变半透
        const paneMat = trackMat(new THREE.MeshStandardMaterial({
          color: 0x273244, roughness: 0.64, metalness: 0.28, envMapIntensity: 0.52,
          shadowSide: THREE.BackSide,
        }));
        const g = new THREE.Group();
        g.position.set(cx, cy, cz);
        const box = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), paneMat);
        g.add(box);
        const trimMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.24, 1.12, 1.32) }));
        const b1 = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.10, 0.08, 0.05), trimMat);
        b1.position.set(0, sy * 0.5 - 0.05, sz * 0.5 + 0.038);
        const b2 = b1.clone(); b2.position.z = -(sz * 0.5 + 0.038);
        const b3 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, sz + 0.02), trimMat);
        b3.position.set(sx * 0.5 + 0.038, sy * 0.5 - 0.05, 0);
        const b4 = b3.clone(); b4.position.x = -(sx * 0.5 + 0.038);
        g.add(b1, b2, b3, b4);
        extraGroup.add(g);
        return world.addFakeBlock(Object.assign({}, def, { kind: 'phantom', mesh: g, paneMat, trimMat }));
      }

      // 隐形实体砖：初始完全不可见，撞击/踩踏/射击后点亮琥珀色发光线框
      const paneMat = trackMat(new THREE.MeshBasicMaterial({
        color: 0xf59e0b, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide,
      }));
      const pane = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), paneMat);
      pane.position.set(cx, cy, cz);
      pane.visible = false;
      const wireMat = trackMat(new THREE.LineBasicMaterial({
        color: 0xffc838, transparent: true, opacity: 0.92,
      }));
      const tmpEdgeBox = new THREE.BoxGeometry(sx, sy, sz);
      const edgeGeo = new THREE.EdgesGeometry(tmpEdgeBox);
      tmpEdgeBox.dispose();
      const wireMesh = new THREE.LineSegments(edgeGeo, wireMat);
      wireMesh.position.set(cx, cy, cz);
      wireMesh.visible = false;
      extraGroup.add(pane, wireMesh);
      return world.addFakeBlock(Object.assign({}, def, { kind: 'invisible', mesh: pane, wireMesh, paneMat, wireMat }));
    };

    const saveCrystal = (def) => {
      const p = def.pos || [0, 1, 0];
      const r = def.radius != null ? def.radius : 0.65;
      const g = new THREE.Group();
      g.position.set(p[0], p[1], p[2]);
      const coreMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0x22ff88, emissive: 0x0b9944, emissiveIntensity: 1.30, roughness: 0.18, metalness: 0.35,
      }));
      const diamond = new THREE.Mesh(new THREE.OctahedronGeometry(r * 0.72, 0), coreMat);
      diamond.scale.set(0.85, 1.25, 0.85);
      const ringMat = trackMat(new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.28, 1.28, 0.62), transparent: true, opacity: 0.65, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.92, 0.035, 8, 24), ringMat);
      ring.rotation.x = Math.PI * 0.42;
      g.add(diamond, ring);
      extraGroup.add(g);
      return world.addSaveCrystal(Object.assign({}, def, { mesh: g, coreMat }));
    };

    const trollSign = (pos, yaw, title, sub, color = '#38e8ff') => {
      const c = document.createElement('canvas');
      c.width = 512; c.height = 200;
      const g2 = c.getContext && c.getContext('2d');
      if (g2 && typeof g2.fillText === 'function') {
        g2.fillStyle = 'rgba(10, 14, 24, 0.92)';
        g2.fillRect(6, 6, 500, 188);
        g2.strokeStyle = color;
        g2.lineWidth = 6;
        g2.strokeRect(8, 8, 496, 184);
        g2.fillStyle = color;
        g2.font = 'bold 46px "Microsoft YaHei", "PingFang SC", sans-serif';
        g2.textAlign = 'center';
        g2.textBaseline = 'middle';
        g2.fillText(String(title || ''), 256, 78);
        if (sub) {
          g2.fillStyle = '#e2e8f0';
          g2.font = '600 28px "Microsoft YaHei", "PingFang SC", sans-serif';
          g2.fillText(String(sub), 256, 142);
        }
      }
      const tex = trackTex(new THREE.CanvasTexture(c));
      const mat = trackMat(new THREE.MeshBasicMaterial({
        map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false,
      }));
      const board = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 1.48), mat);
      board.position.set(pos[0], pos[1], pos[2]);
      board.rotation.y = yaw || 0;
      extraGroup.add(board);
      return board;
    };

    // v5.2+ 扩展 3D I Wanna 机关视觉：天降压块 / 巨型摆锤锯 / 传送带 / 弹簧板 / 节奏闪烁台 / 低重力力场
    const crusher = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(0.6, Math.abs(mx[0] - mn[0]));
      const sy = Math.max(0.6, Math.abs(mx[1] - mn[1]));
      const sz = Math.max(0.6, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;
      const g = new THREE.Group();
      g.position.set(cx, cy, cz);
      const bodyMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0x1a1622, roughness: 0.42, metalness: 0.72,
      }));
      const warnMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.30, 0.26, 0.16) }));
      const core = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), bodyMat);
      g.add(core);
      const botBand = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.06, 0.14, sz + 0.06), warnMat);
      botBand.position.y = -sy * 0.5 + 0.09;
      g.add(botBand);
      // 底部警示倒刺
      const spGeo = new THREE.ConeGeometry(0.16, 0.32, 4);
      spGeo.rotateX(Math.PI);
      const spMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xff2a3c, emissive: 0xb00c20, emissiveIntensity: 1.2, roughness: 0.3 }));
      for (const ox of [-sx * 0.28, sx * 0.28]) {
        for (const oz of [-sz * 0.28, sz * 0.28]) {
          const sp = new THREE.Mesh(spGeo, spMat);
          sp.position.set(ox, -sy * 0.5 - 0.16, oz);
          g.add(sp);
        }
      }
      extraGroup.add(g);
      return world.addCrusher(Object.assign({}, def, { mesh: g }));
    };

    const pendulumSaw = (def) => {
      const pv = def.pivot || [0, 8, 0];
      const armLen = def.armLen != null ? def.armLen : 4.2;
      const r = def.radius != null ? def.radius : 0.85;
      const g = new THREE.Group();
      g.position.set(pv[0], pv[1], pv[2]);
      const rodMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x2a3345, roughness: 0.4, metalness: 0.82 }));
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.45, 12), rodMat);
      hub.rotation.x = def.plane === 'z' ? 0 : Math.PI / 2;
      hub.rotation.z = def.plane === 'z' ? Math.PI / 2 : 0;
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, armLen, 10), rodMat);
      arm.position.y = -armLen * 0.5;
      g.add(hub, arm);
      const bladeGrp = new THREE.Group();
      bladeGrp.position.y = -armLen;
      if (def.plane === 'z') bladeGrp.rotation.y = Math.PI / 2;
      const discMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xdbe4f0, emissive: 0x450818, emissiveIntensity: 0.55, roughness: 0.22, metalness: 0.9 }));
      const edgeMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.32, 0.22, 0.34) }));
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.86, r * 0.86, 0.10, 24), discMat);
      disc.rotation.x = Math.PI / 2;
      bladeGrp.add(disc);
      const toothGeo = new THREE.ConeGeometry(r * 0.16, r * 0.34, 3);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const tMesh = new THREE.Mesh(toothGeo, edgeMat);
        tMesh.position.set(Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.92, 0);
        tMesh.rotation.z = a - Math.PI / 2;
        bladeGrp.add(tMesh);
      }
      g.add(bladeGrp);
      extraGroup.add(g);
      return world.addPendulumSaw(Object.assign({}, def, { mesh: g, bladeMesh: bladeGrp }));
    };

    const conveyor = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(0.6, Math.abs(mx[0] - mn[0]));
      const sz = Math.max(0.6, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, topY = Math.max(mn[1], mx[1]), cz = (mn[2] + mx[2]) * 0.5;
      const vel = def.vel || [0, 0, -4.5];
      // PlaneGeometry 经 rotateX(-PI/2) 后局部 +vUv.y 指向 -Z；经 rotation.y=yaw 旋转后指向 (-sin(yaw), 0, -cos(yaw))
      // 因此 yaw = atan2(-vel[0], -vel[2]) 才能让发光箭头严格顺着物理推力方向滚动！
      const yaw = Math.atan2(-vel[0], -vel[2]);
      const spd = Math.hypot(vel[0], vel[2]) || 4.0;
      const mat = trackMat(new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uSpeed: { value: spd * 0.45 } },
        transparent: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `
          uniform float uTime; uniform float uSpeed; varying vec2 vUv;
          void main(){
            float c = fract(vUv.y * 5.0 - uTime * uSpeed + abs(vUv.x - 0.5) * 1.6);
            float stripe = smoothstep(0.62, 0.72, c) * (1.0 - smoothstep(0.84, 0.92, c));
            vec3 base = vec3(0.08, 0.11, 0.16);
            vec3 hi = vec3(1.15, 0.68, 0.12);
            gl_FragColor = vec4(mix(base, hi, stripe), 1.0);
          }`,
      }));
      const isAlongX = Math.abs(vel[0]) > Math.abs(vel[2]);
      const geo = new THREE.PlaneGeometry(isAlongX ? sz : sx, isAlongX ? sx : sz);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(cx, topY + 0.024, cz);
      mesh.rotation.y = yaw;
      extraGroup.add(mesh);
      addAnimator((dt) => { mat.uniforms.uTime.value += dt; });
      return world.addConveyor(Object.assign({}, def, { mesh }));
    };

    const springTrap = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(0.8, Math.abs(mx[0] - mn[0]));
      const sz = Math.max(0.8, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, topY = Math.max(mn[1], mx[1]), cz = (mn[2] + mx[2]) * 0.5;
      const g = new THREE.Group();
      g.position.set(cx, topY + 0.025, cz);
      const baseMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1e2636, roughness: 0.45, metalness: 0.7 }));
      const coilMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.24, 1.28, 0.88) }));
      const cap = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.9, 0.10, sz * 0.9), baseMat);
      cap.position.y = 0.08;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(Math.min(sx, sz) * 0.36, 0.05, 8, 20), coilMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.145;
      g.add(cap, ring);
      extraGroup.add(g);
      return world.addSpringTrap(Object.assign({}, def, { mesh: g }));
    };

    const vanishBlock = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(0.5, Math.abs(mx[0] - mn[0]));
      const sy = Math.max(0.22, Math.abs(mx[1] - mn[1]));
      const sz = Math.max(0.5, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;
      const colHex = def.color || 0x38e8ff;
      const paneMat = trackMat(new THREE.MeshStandardMaterial({
        color: colHex, emissive: colHex, emissiveIntensity: 0.48,
        transparent: true, opacity: 0.52, roughness: 0.25, metalness: 0.2, depthWrite: false,
      }));
      const wireMat = trackMat(new THREE.LineBasicMaterial({ color: colHex, transparent: true, opacity: 0.85 }));
      const g = new THREE.Group();
      g.position.set(cx, cy, cz);
      const pane = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), paneMat);
      const tmpVanishBox = new THREE.BoxGeometry(sx + 0.015, sy + 0.015, sz + 0.015);
      const wire = new THREE.LineSegments(new THREE.EdgesGeometry(tmpVanishBox), wireMat);
      tmpVanishBox.dispose();
      g.add(pane, wire);
      extraGroup.add(g);
      return world.addVanishBlock(Object.assign({}, def, { mesh: g, paneMat, wireMat }));
    };

    const gravityZone = (def) => {
      const mn = def.min, mx = def.max;
      const sx = Math.max(2, Math.abs(mx[0] - mn[0]));
      const sy = Math.max(2, Math.abs(mx[1] - mn[1]));
      const sz = Math.max(2, Math.abs(mx[2] - mn[2]));
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;
      const g = new THREE.Group();
      g.position.set(cx, cy, cz);
      const colHex = def.color || 0x8b5cf6;
      const edgeHex = def.edgeColor || 0xa855f7;
      const volMat = trackMat(new THREE.MeshBasicMaterial({
        color: colHex, transparent: true, opacity: 0.055, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      const wireMat = trackMat(new THREE.LineBasicMaterial({
        color: edgeHex, transparent: true, opacity: 0.38, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const tmpGravBox = new THREE.BoxGeometry(sx, sy, sz);
      const gravWire = new THREE.LineSegments(new THREE.EdgesGeometry(tmpGravBox), wireMat);
      tmpGravBox.dispose();
      g.add(
        new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), volMat),
        gravWire,
      );
      extraGroup.add(g);
      return world.addGravityZone(Object.assign({}, def, { mesh: g }));
    };

    // 赛博夜雨粒子（skyline）
    const addCyberRain = (opts = {}) => {
      const count = opts.count || 460;
      const spread = opts.spread || 44;
      const topY = opts.topY || 26;
      const botY = opts.botY || -2;
      const pos = new Float32Array(count * 6);
      const speed = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const x = (Math.random() - 0.5) * spread * 2;
        const y = botY + Math.random() * (topY - botY);
        const z = (Math.random() - 0.5) * spread * 2;
        speed[i] = 17 + Math.random() * 9;
        const k = i * 6;
        pos[k] = x; pos[k + 1] = y; pos[k + 2] = z;
        pos[k + 3] = x + 0.14; pos[k + 4] = y + 0.95; pos[k + 5] = z + 0.08;
      }
      const geo = new THREE.BufferGeometry();
      const attr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', attr);
      const mat = trackMat(new THREE.LineBasicMaterial({
        color: 0x76d8ff, transparent: true, opacity: 0.42,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const lines = new THREE.LineSegments(geo, mat);
      lines.frustumCulled = false;
      lines.renderOrder = 8;
      extraGroup.add(lines);
      addAnimator((dt) => {
        const arr = attr.array;
        for (let i = 0; i < count; i++) {
          const dy = speed[i] * dt;
          const k = i * 6;
          arr[k + 1] -= dy;
          arr[k + 4] -= dy;
          if (arr[k + 1] < botY) {
            const ny = topY + Math.random() * 2;
            arr[k + 1] = ny;
            arr[k + 4] = ny + 0.95;
          }
        }
        attr.needsUpdate = true;
      });
    };

    // 火星轨道行星 + 星环 + 深空宇宙星云穹顶（完全遮蔽白天程序天空，彻底消除过曝发白！）
    const addOrbitalSky = () => {
      const spaceDomeMat = trackMat(new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        side: THREE.BackSide,
        fog: false,
        depthWrite: false,
        vertexShader: `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `
          uniform float uTime;
          varying vec3 vDir;
          float hash3(vec3 p) {
            p = fract(p * 0.3183099 + 0.1);
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }
          void main() {
            vec3 d = normalize(vDir);
            // 深空靛黑基底 + 微弱天顶/地平梯度
            vec3 zenith = vec3(0.014, 0.020, 0.048);
            vec3 nadir  = vec3(0.010, 0.012, 0.028);
            vec3 horiz  = vec3(0.036, 0.052, 0.098);
            vec3 col = mix(nadir, zenith, smoothstep(-0.6, 0.65, d.y));
            col = mix(col, horiz, exp(-abs(d.y) * 5.2) * 0.55);

            // 斜向星河星云带（深紫 + 苍青 + 火星暖散射）
            float bandCoord = d.y * 0.72 + d.x * 0.45 - d.z * 0.52;
            float band = exp(-bandCoord * bandCoord * 7.5);
            float swirl = sin(d.x * 7.0 + d.z * 5.0) * 0.5 + 0.5;
            float swirl2 = cos(d.y * 9.0 - d.x * 6.0 + d.z * 4.0) * 0.5 + 0.5;
            vec3 nebCol = mix(vec3(0.11, 0.04, 0.22), vec3(0.03, 0.14, 0.22), swirl);
            col += nebCol * band * (0.45 + 0.55 * swirl2);

            // 朝向火星方向的微弱橙红大气辉光（pow 底数严格 >= 0.0001 杜绝 GLSL NaN）
            vec3 marsDir = normalize(vec3(-0.58, -0.10, -0.80));
            float mGlow = pow(max(0.0001, dot(d, marsDir)), 5.0);
            col += vec3(0.28, 0.08, 0.04) * mGlow * 0.55;

            // 平滑抗锯齿深空星点（大半径柔光渐变 + 严格低于 Bloom 阈值，彻底消除移动/转视角时单像素星点闪烁）
            vec3 cell = floor(d * 64.0);
            float rnd = hash3(cell);
            if (rnd > 0.968) {
              vec3 center = (cell + 0.5) / 64.0;
              float dist = length(d - normalize(center)) * 64.0;
              float star = smoothstep(0.42, 0.04, dist);
              star *= star;
              vec3 sCol = mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.85, 0.68), fract(rnd * 37.0));
              col += sCol * star * 0.44;
            }
            gl_FragColor = vec4(col, 1.0);
          }`,
      }));
      const spaceDome = new THREE.Mesh(new THREE.SphereGeometry(760, 48, 28), spaceDomeMat);
      spaceDome.frustumCulled = false;
      spaceDome.renderOrder = -10;
      extraGroup.add(spaceDome);

      const starCount = 750;
      const sPos = new Float32Array(starCount * 3);
      const sCol = new Float32Array(starCount * 3);
      for (let i = 0; i < starCount; i++) {
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(2 * Math.random() - 1);
        const rr = 460 + Math.random() * 190;
        sPos[i * 3] = Math.sin(ph) * Math.cos(th) * rr;
        sPos[i * 3 + 1] = Math.cos(ph) * rr;
        sPos[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * rr;
        const tint = Math.random();
        sCol[i * 3] = tint > 0.7 ? 0.92 : 0.68;
        sCol[i * 3 + 1] = tint > 0.4 ? 0.84 : 0.74;
        sCol[i * 3 + 2] = tint < 0.55 ? 0.94 : 0.70;
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
      starGeo.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
      // 柔和圆形高斯星点贴图，杜绝 1px 方形硬点移动时锯齿跳闪
      let starTex = null;
      try {
        const sc = document.createElement('canvas');
        sc.width = sc.height = 32;
        const sctx = sc.getContext('2d');
        if (sctx) {
          const g = sctx.createRadialGradient(16, 16, 0, 16, 16, 15);
          g.addColorStop(0.0, 'rgba(255,255,255,0.95)');
          g.addColorStop(0.35, 'rgba(235,245,255,0.55)');
          g.addColorStop(1.0, 'rgba(255,255,255,0.0)');
          sctx.fillStyle = g;
          sctx.fillRect(0, 0, 32, 32);
          starTex = trackTex(new THREE.CanvasTexture(sc));
          starTex.needsUpdate = true;
        }
      } catch (_) {}
      const starMat = trackMat(new THREE.PointsMaterial({
        size: 4.8, map: starTex, vertexColors: true, transparent: true, opacity: 0.68,
        fog: false, sizeAttenuation: true, depthWrite: false,
      }));
      const stars = new THREE.Points(starGeo, starMat);
      stars.frustumCulled = false;
      extraGroup.add(stars);

      const marsMat = trackMat(new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        fog: false,
        vertexShader: `
          varying vec3 vNorm;
          varying vec3 vView;
          varying vec3 vPos;
          void main() {
            vPos = position;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vNorm = normalize(normalMatrix * normal);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: `
          uniform float uTime;
          varying vec3 vNorm, vView, vPos;
          void main() {
            vec3 n = normalize(vNorm);
            vec3 sun = normalize(vec3(0.68, 0.42, 0.60));
            float diff = clamp(dot(n, sun), 0.0, 1.0);
            float bands = sin(vPos.y * 0.055 + sin(vPos.x * 0.03 + uTime * 0.035) * 2.4) * 0.5 + 0.5;
            float canyon = sin(vPos.x * 0.08 + vPos.z * 0.05) * cos(vPos.y * 0.07) * 0.5 + 0.5;
            vec3 rust = mix(vec3(0.36, 0.10, 0.05), vec3(0.86, 0.34, 0.14), bands * 0.65 + canyon * 0.35);
            vec3 pole = vec3(0.88, 0.82, 0.78);
            rust = mix(rust, pole, smoothstep(125.0, 148.0, abs(vPos.y)) * 0.65);
            float ndv = clamp(dot(n, normalize(vView)), 0.0, 1.0);
            float rim = pow(max(1.0 - ndv, 0.0001), 3.2);
            vec3 col = rust * (0.08 + 0.96 * diff) + vec3(1.18, 0.42, 0.18) * rim * (0.30 + 0.78 * diff);
            gl_FragColor = vec4(col, 1.0);
          }`,
      }));
      const mars = new THREE.Mesh(new THREE.SphereGeometry(152, 48, 32), marsMat);
      mars.position.set(-210, -28, -265);
      extraGroup.add(mars);

      const ringGrp = new THREE.Group();
      ringGrp.position.set(-210, -28, -265);
      ringGrp.rotation.set(1.16, 0.24, -0.34);
      const r1Mat = trackMat(new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.50, 0.98, 1.28), transparent: true, opacity: 0.34,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false, fog: false,
      }));
      const r2Mat = trackMat(new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.08, 0.52, 1.20), transparent: true, opacity: 0.26,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false, fog: false,
      }));
      ringGrp.add(new THREE.Mesh(new THREE.RingGeometry(186, 208, 72), r1Mat));
      ringGrp.add(new THREE.Mesh(new THREE.RingGeometry(218, 232, 72), r2Mat));
      extraGroup.add(ringGrp);

      // 空间站巨型轨道环桁架剪影（环绕整座跑酷圣殿，强化宏大科幻建筑尺度）
      const trussMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1a2232, roughness: 0.65, metalness: 0.72, fog: false }));
      const haloMat = trackMat(new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.32, 0.92, 1.26), transparent: true, opacity: 0.40,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false, fog: false,
      }));
      const stationRing = new THREE.Mesh(new THREE.TorusGeometry(74, 0.55, 8, 72), haloMat);
      stationRing.position.set(0, 14, -4);
      stationRing.rotation.set(Math.PI * 0.47, 0.12, 0.08);
      extraGroup.add(stationRing);
      const outerTruss = new THREE.Mesh(new THREE.TorusGeometry(82, 1.15, 6, 48), trussMat);
      outerTruss.position.set(0, 14, -4);
      outerTruss.rotation.set(Math.PI * 0.47, 0.12, 0.08);
      extraGroup.add(outerTruss);
      const vertRing = new THREE.Mesh(new THREE.TorusGeometry(88, 0.75, 6, 48), trussMat);
      vertRing.position.set(0, 10, -4);
      vertRing.rotation.set(0.18, 0.65, 0);
      extraGroup.add(vertRing);

      addAnimator((dt) => {
        spaceDomeMat.uniforms.uTime.value += dt;
        marsMat.uniforms.uTime.value += dt;
        mars.rotation.y += dt * 0.022;
        ringGrp.rotation.z += dt * 0.036;
        stars.rotation.y += dt * 0.0035;
      });
    };

    // 幽蓝冷却反应釜核心（biolab）
    const addReactorCore = (x, yBot, yTop, z, rad = 2.6) => {
      const h = Math.max(2, yTop - yBot);
      const g = new THREE.Group();
      g.position.set(x, yBot, z);
      const coreMat = trackMat(new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `
          uniform float uTime;
          varying vec2 vUv;
          void main() {
            float wave = sin(vUv.y * 28.0 - uTime * 4.5) * 0.5 + 0.5;
            float pulse = 0.72 + 0.28 * sin(uTime * 2.8 + vUv.y * 6.0);
            vec3 col = mix(vec3(0.08, 1.5, 2.2), vec3(0.55, 3.4, 4.0), wave * pulse);
            gl_FragColor = vec4(col, 0.82);
          }`,
      }));
      const core = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.62, rad * 0.62, h, 24, 1, true), coreMat);
      core.position.y = h * 0.5;
      g.add(core);

      const glassMat = trackMat(new THREE.MeshStandardMaterial({
        color: 0x6ceeff, emissive: 0x0b4c60, emissiveIntensity: 0.6,
        transparent: true, opacity: 0.28, roughness: 0.08, metalness: 0.25, depthWrite: false,
      }));
      const shell = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, h, 24, 1, true), glassMat);
      shell.position.y = h * 0.5;
      g.add(shell);

      const capMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x222c38, roughness: 0.35, metalness: 0.82 }));
      const botCap = new THREE.Mesh(new THREE.CylinderGeometry(rad * 1.18, rad * 1.25, 0.7, 16), capMat);
      botCap.position.y = 0.35;
      const topCap = new THREE.Mesh(new THREE.CylinderGeometry(rad * 1.25, rad * 1.18, 0.7, 16), capMat);
      topCap.position.y = h - 0.35;
      g.add(botCap, topCap);

      const ringMat = trackMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 2.8, 3.8) }));
      const orbRings = [];
      for (let i = 0; i < 4; i++) {
        const rg = new THREE.TorusGeometry(rad * (1.14 + (i % 2) * 0.14), 0.08, 8, 32);
        const rm = new THREE.Mesh(rg, ringMat);
        rm.rotation.x = Math.PI / 2 + (i % 2 === 0 ? 0.14 : -0.14);
        rm.position.y = h * (0.22 + i * 0.19);
        g.add(rm);
        orbRings.push({ mesh: rm, dir: i % 2 === 0 ? 1 : -1, sp: 0.55 + i * 0.2 });
      }
      addAnimator((dt) => {
        coreMat.uniforms.uTime.value += dt;
        for (const r of orbRings) r.mesh.rotation.z += dt * r.dir * r.sp;
      });
      extraGroup.add(g);
    };

    // ---------------- 按地图 ID 雕刻布局与配置 ----------------
    let STYLES = DUST_STYLES;
    let borderStyle = { mat: 'sandstone', tint: [0.97, 0.92, 0.84] };
    let borderH = 11;
    let floorMat = () => 'sand';
    let windowStyle = 'mediterranean';
    let points = {}, sites = {}, buyZones = {}, holds = {}, routes = {}, callouts = [];
    let spawns = { T: [], CT: [], DM: [] };
    let wingmanSite = 'A';
    let wingmanSpawns = { T: [], CT: [] };
    let wingmanBuyZones = null;
    let rangeAnchor = { pos: [0, 0, 24], yaw: 0 };
    let rangeSpots = [[2.5, 0, 4], [-2.5, 0, -4], [1.5, 0, -12], [-1.5, 0, -17], [1.2, 0, -28], [2.2, 0, 10.5]];
    let zombieHoldSpots = null;
    let supplyDropSpots = null;
    let parkourCheckpoints = [];
    let isIwanna = !!meta.isIwanna;
    let mvpStage = null;
    let voidY = -12;
    let fallY = null;
    let radarFloors = null;
    let hasLowGravity = false;
    let skipAutoBuildings = false;
    let skipAutoFloor = false;
    let skipSkyline = false;
    let skipMountains = false;

    if (CUSTOM_BUILDERS[mapId]) {
      const res = CUSTOM_BUILDERS[mapId]({
        world, scene, extraGroup, meta, M, T, SP,
        solid, decor, crate, barrel, sandbags, car, container, hollowContainer,
        ramp, stairs, palm, wire, lamp, V, hold, props,
        surfPrism, jumpPad, ladder, breakable, chandelier, interactiveDoor, surfaceZone, microProp, checkpointBeacon,
        movingPlatform, crumbleTile, hazardLaser, stageGate, speedRing, floorChevron,
        spikeTrap, trollProjectile, fakeBlock, saveCrystal, trollSign,
        crusher, pendulumSaw, conveyor, springTrap, vanishBlock, gravityZone,
        addCyberRain, addOrbitalSky, addReactorCore,
        trackMat, addAnimator, carve,
        setFloorMat: (fn) => { floorMat = fn; },
        setStyles: (st, bSt, bH, wSt) => {
          if (st) STYLES = st;
          if (bSt) borderStyle = bSt;
          if (bH != null) borderH = bH;
          if (wSt) windowStyle = wSt;
        },
      }) || {};
      if (res.points) points = res.points;
      if (res.sites) sites = res.sites;
      if (res.buyZones) buyZones = res.buyZones;
      if (res.holds) holds = res.holds;
      if (res.routes) routes = res.routes;
      if (res.callouts) callouts = res.callouts;
      if (res.spawns) spawns = Object.assign({ T: [], CT: [], DM: [] }, res.spawns);
      if (res.wingmanSite) wingmanSite = res.wingmanSite;
      if (res.wingmanSpawns) wingmanSpawns = res.wingmanSpawns;
      if (res.wingmanBuyZones) wingmanBuyZones = res.wingmanBuyZones;
      if (res.rangeAnchor) rangeAnchor = res.rangeAnchor;
      if (res.rangeSpots) rangeSpots = res.rangeSpots;
      if (res.zombieHoldSpots) zombieHoldSpots = res.zombieHoldSpots;
      if (res.supplyDropSpots) supplyDropSpots = res.supplyDropSpots;
      if (res.parkourCheckpoints) parkourCheckpoints = res.parkourCheckpoints;
      if (res.isIwanna != null) isIwanna = !!res.isIwanna;
      if (res.mvpStage) mvpStage = res.mvpStage;
      if (res.voidY != null) voidY = res.voidY;
      if (res.fallY != null) fallY = res.fallY;
      if (Array.isArray(res.radarFloors)) radarFloors = res.radarFloors;
      if (res.hasLowGravity != null) hasLowGravity = !!res.hasLowGravity;
      skipAutoBuildings = res.skipAutoBuildings !== false;
      skipAutoFloor = !!res.skipAutoFloor;
      skipSkyline = res.skipSkyline !== false;
      skipMountains = res.skipMountains !== false;
    } else if (mapId === 'ship') {
      // ================================================================
      //  运输船（TRANSPORT SHIP · CF 经典远洋货轮对称激战）
      // ================================================================
      STYLES = HARBOR_STYLES;
      windowStyle = 'industrial';

      // 可玩甲板：x ∈ [-20, 20] (40m), z ∈ [-40, 40] (80m)
      carve(14, 4, 33, 43);
      floorMat = (c, r) => {
        if (c >= 19 && c <= 28 && (r <= 8 || r >= 39)) return 'concrete';
        return 'ship_floor';
      };

      // ---- 船体舷墙、水线外板与栏杆（让玩家可远眺蔚蓝海面但不可掉下甲板） ----
      solid(-21.6, 0, -40.0, -20.0, 2.35, 40.0, 'metal', { tint: [0.24, 0.30, 0.38] });
      solid(20.0, 0, -40.0, 21.6, 2.35, 40.0, 'metal', { tint: [0.24, 0.30, 0.38] });
      solid(-21.2, 2.35, -40.0, -20.0, 6.2, 40.0, 'metal', { noVis: true, noDecal: true });
      solid(20.0, 2.35, -40.0, 21.2, 6.2, 40.0, 'metal', { noVis: true, noDecal: true });
      // 船体水下红锈水线与深蓝干舷（海面在 y = -2.2）
      decor(-21.8, -2.5, -42.5, -20.0, -0.7, 42.5, 'paint', { tint: [0.58, 0.20, 0.16], ao: false, cull: false, noShadow: true });
      decor(20.0, -2.5, -42.5, 21.8, -0.7, 42.5, 'paint', { tint: [0.58, 0.20, 0.16], ao: false, cull: false, noShadow: true });
      decor(-21.8, -0.7, -42.5, -20.0, 0.0, 42.5, 'paint', { tint: [0.16, 0.22, 0.30], ao: false, cull: false, noShadow: true });
      decor(20.0, -0.7, -42.5, 21.8, 0.0, 42.5, 'paint', { tint: [0.16, 0.22, 0.30], ao: false, cull: false, noShadow: true });
      // 两舷安全栏杆与加强钢肋（栏杆分段避开龙门吊支腿，杜绝重叠/埋入）
      const railSegs = [[-40, -18.48], [-17.52, -0.48], [0.48, 17.52], [18.48, 40]];
      for (const sx of [-20.18, 20.18]) {
        for (const [rz0, rz1] of railSegs) {
          decor(sx - 0.05, 2.82, rz0, sx + 0.05, 2.90, rz1, 'darkmetal', { tint: [0.78, 0.82, 0.86], ao: false });
          decor(sx - 0.05, 3.28, rz0, sx + 0.05, 3.36, rz1, 'darkmetal', { tint: [0.82, 0.86, 0.90], ao: false });
        }
        for (let z = -38; z <= 38; z += 4) {
          if (Math.abs(Math.abs(z) - 18) < 0.6 || Math.abs(z) < 0.6) continue;
          decor(sx - 0.06, 2.35, z - 0.06, sx + 0.06, 3.28, z + 0.06, 'darkmetal', { tint: [0.72, 0.76, 0.82], ao: false });
        }
      }
      for (let z = -36; z <= 36; z += 8) {
        const az = Math.abs(z);
        const wy0 = (az >= 11.6 && az <= 13.2) ? 1.05 : 0;
        const ey0 = (az >= 24.5 && az <= 35.0) ? 1.15 : 0;
        decor(-20.0, wy0, z - 0.18, -19.72, 2.35, z + 0.18, 'darkmetal', { tint: [0.55, 0.62, 0.70] });
        decor(19.72, ey0, z - 0.18, 20.0, 2.35, z + 0.18, 'darkmetal', { tint: [0.55, 0.62, 0.70], skipBottom: ey0 > 0 });
      }

      // ---- 船尾舰桥建筑（CT 北端 z <= -40）与船首货舱甲板（T 南端 z >= 40） ----
      solid(-21.6, 0, -42.5, 21.6, 5.4, -40.0, 'metal', { tint: [0.30, 0.36, 0.44] });
      solid(-21.6, 0, 40.0, 21.6, 5.4, 42.5, 'metal', { tint: [0.30, 0.36, 0.44] });
      // CT 舰桥多层白色上层建筑 + 驾驶室蓝玻 + 红白烟囱 + 雷达桅杆
      decor(-20.5, 0, -54.5, 20.5, 9.6, -42.5, 'paint', { tint: [0.88, 0.91, 0.94], ao: false, cull: false });
      decor(-17.5, 9.6, -52.5, 17.5, 13.8, -43.5, 'paint', { tint: [0.92, 0.94, 0.96], ao: false, cull: false });
      decor(-14.5, 11.2, -43.55, 14.5, 13.0, -43.25, 'glass', { tint: [0.5, 0.72, 0.92], ao: false, cull: false });
      decor(-19.5, 13.8, -45.2, 19.5, 14.5, -42.8, 'paint', { tint: [0.22, 0.34, 0.48], ao: false, cull: false });
      decor(-12.0, 13.8, -51.5, 12.0, 16.4, -45.2, 'paint', { tint: [0.90, 0.92, 0.95], ao: false, cull: false });
      // 远洋轮红白涂装烟囱与雷达桅
      decor(-3.6, 16.4, -50.8, 3.6, 19.8, -46.8, 'paint', { tint: [0.78, 0.22, 0.16], ao: false, cull: false, skipTop: true });
      decor(-3.65, 19.8, -50.85, 3.65, 21.2, -46.75, 'darkmetal', { tint: [0.22, 0.24, 0.28], ao: false, cull: false });
      decor(-0.35, 16.4, -44.8, 0.35, 25.5, -44.1, 'darkmetal', { tint: [0.85, 0.88, 0.92], ao: false, cull: false });
      decor(-4.8, 22.5, -44.65, 4.8, 23.0, -44.25, 'darkmetal', { tint: [0.85, 0.88, 0.92], ao: false, cull: false });
      // T 船首高甲板与渐收船艏（面向大海）
      decor(-20.8, -2.5, 42.5, 20.8, 5.4, 50.5, 'paint', { tint: [0.20, 0.26, 0.34], ao: false, cull: false });
      decor(-16.2, -2.5, 50.5, 16.2, 5.8, 57.0, 'paint', { tint: [0.18, 0.24, 0.32], ao: false, cull: false });
      decor(-10.5, -2.5, 57.0, 10.5, 6.2, 63.0, 'paint', { tint: [0.18, 0.24, 0.32], ao: false, cull: false });
      decor(-4.8, -2.5, 63.0, 4.8, 6.5, 68.0, 'paint', { tint: [0.58, 0.20, 0.16], ao: false, cull: false });
      decor(-0.4, 5.4, 48.0, 0.4, 17.5, 48.8, 'paint', { tint: [0.90, 0.92, 0.95], ao: false, cull: false });
      decor(-5.5, 13.2, 48.2, 5.5, 13.7, 48.6, 'paint', { tint: [0.90, 0.92, 0.95], ao: false, cull: false });

      // ---- CT 基地（北）与 T 基地（南）掩体堡垒（经典三出口 + 顶棚防偷窥） ----
      // CT 掩体墙（中门宽 5m，左右侧宽 4.5m）
      solid(-10.5, 0, -31.1, -2.5, 3.1, -30.4, 'metal', { tint: [0.20, 0.34, 0.50] });
      solid(2.5, 0, -31.1, 10.5, 3.1, -30.4, 'metal', { tint: [0.20, 0.34, 0.50] });
      solid(-2.5, 2.65, -31.1, 2.5, 3.1, -30.4, 'darkmetal', { tint: [0.68, 0.74, 0.82] });
      solid(-10.5, 0, -40.0, -9.9, 3.45, -35.5, 'metal', { tint: [0.22, 0.34, 0.48] });
      solid(9.9, 0, -40.0, 10.5, 3.45, -35.5, 'metal', { tint: [0.22, 0.34, 0.48] });
      solid(-10.8, 3.45, -40.0, 10.8, 3.85, -30.2, 'ship_deck', { tint: [0.68, 0.74, 0.82] });
      lamp(-5.2, 3.17, -35.5); lamp(0, 3.17, -35.5); lamp(5.2, 3.17, -35.5);
      // T 掩体墙（镜像对称）
      solid(-10.5, 0, 30.4, -2.5, 3.1, 31.1, 'metal', { tint: [0.48, 0.34, 0.22] });
      solid(2.5, 0, 30.4, 10.5, 3.1, 31.1, 'metal', { tint: [0.48, 0.34, 0.22] });
      solid(-2.5, 2.65, 30.4, 2.5, 3.1, 31.1, 'darkmetal', { tint: [0.76, 0.70, 0.62] });
      solid(-10.5, 0, 35.5, -9.9, 3.45, 40.0, 'metal', { tint: [0.46, 0.34, 0.24] });
      solid(9.9, 0, 35.5, 10.5, 3.45, 40.0, 'metal', { tint: [0.46, 0.34, 0.24] });
      solid(-10.8, 3.45, 30.2, 10.8, 3.85, 40.0, 'ship_deck', { tint: [0.72, 0.70, 0.68] });
      lamp(-5.2, 3.17, 35.5); lamp(0, 3.17, 35.5); lamp(5.2, 3.17, 35.5);

      // ---- 西舷覆盖暗道（经典 CF 船舷暗道：南北双口 + 中段 6.8m 侧门直插中路） ----
      solid(-15.8, 0, -22.0, -15.4, 3.2, -3.4, 'metal', { tint: [0.28, 0.34, 0.42] });
      solid(-15.8, 0, 3.4, -15.4, 3.2, 22.0, 'metal', { tint: [0.28, 0.34, 0.42] });
      solid(-15.8, 2.65, -3.4, -15.4, 3.2, 3.4, 'darkmetal', { tint: [0.68, 0.72, 0.78] });
      solid(-20.0, 3.2, -22.0, -15.4, 3.6, 22.0, 'ship_deck', { tint: [0.64, 0.70, 0.78] });
      for (const lz of [-18, -9, 0, 9, 18]) lamp(-17.8, 2.92, lz);
      solid(-19.9, 0, -13.0, -18.8, 1.05, -11.8, 'darkmetal', { tint: [0.62, 0.68, 0.76] });
      solid(-19.9, 0, 11.8, -18.8, 1.05, 13.0, 'darkmetal', { tint: [0.62, 0.68, 0.76] });

      // ---- 东舷对称狙击高台（CT / T 双高台对狙，斜坡上下流畅导航） ----
      solid(14.6, 0, -35.0, 20.0, 1.15, -24.5, 'ship_deck', { top: 'ship_deck', tint: [0.76, 0.80, 0.86] });
      ramp(15.2, -39.2, 19.6, -35.0, 0, 1.15, 'z', 1, 'ship_deck');
      ramp(15.2, -24.5, 19.6, -20.5, 0, 1.15, 'z', -1, 'ship_deck');
      solid(14.6, 1.15, -25.1, 16.6, 2.1, -24.6, 'darkmetal', { tint: [0.74, 0.78, 0.84] });
      crate(17.6, -26.4, 1.15, 1.15);

      solid(14.6, 0, 24.5, 20.0, 1.15, 35.0, 'ship_deck', { top: 'ship_deck', tint: [0.76, 0.80, 0.86] });
      ramp(15.2, 35.0, 19.6, 39.2, 0, 1.15, 'z', -1, 'ship_deck');
      ramp(15.2, 20.5, 19.6, 24.5, 0, 1.15, 'z', 1, 'ship_deck');
      solid(14.6, 1.15, 24.6, 16.6, 2.1, 25.1, 'darkmetal', { tint: [0.74, 0.78, 0.84] });
      crate(17.6, 26.4, 1.15, 1.15);

      // ---- 核心集装箱阵（含两座经典 CF 可穿行中空集装箱） ----
      hollowContainer(-8.0, -9.5, -4.4, 2.5, 2.95, [0.14, 0.40, 0.74]);   // 中西·经典深蓝贯穿集装箱
      hollowContainer(4.4, -2.5, 8.0, 9.5, 2.95, [0.78, 0.24, 0.16]);     // 中东·经典红橙贯穿集装箱
      container(-12.6, -21.0, -9.2, -13.0, 2.75, [0.18, 0.50, 0.28]);     // 西北绿箱
      container(-12.6, 13.0, -9.2, 21.0, 2.75, [0.18, 0.50, 0.28]);       // 西南绿箱
      container(9.2, -18.0, 12.6, -10.5, 2.75, [0.16, 0.42, 0.72]);       // 东北蓝箱
      container(9.2, 10.5, 12.6, 18.0, 2.75, [0.76, 0.26, 0.16]);         // 东南红箱
      container(13.2, -4.2, 16.4, 4.2, 2.75, [0.82, 0.58, 0.14]);         // 东舷中段明黄箱

      // ---- 经典 CF 可穿射木箱与跳箱（MATS.wood 穿透系数 1.8，步枪/狙击可穿点） ----
      crate(-3.2, -24.5, 1.55); crate(-3.2, -22.9, 1.02);
      crate(3.2, -24.5, 1.55);
      crate(3.2, 24.5, 1.55); crate(3.2, 22.9, 1.02);
      crate(-3.2, 24.5, 1.55);
      crate(-2.7, 9.5, 1.48); crate(2.7, -9.5, 1.48);
      crate(-6.2, 4.2, 1.48); crate(-6.2, 5.65, 0.98);
      crate(6.2, -4.2, 1.48); crate(6.2, -5.65, 0.98);
      crate(-13.8, -25.0, 1.48); crate(-13.8, 25.0, 1.48);
      barrel(18.5, -8.5, 0, [0.78, 0.24, 0.16]); barrel(18.5, -7.6, 0, [0.16, 0.44, 0.72]);
      barrel(18.5, 8.5, 0, [0.78, 0.24, 0.16]); barrel(18.5, 7.6, 0, [0.82, 0.58, 0.14]);
      barrel(-13.6, -4.8, 0, [0.16, 0.44, 0.72]); barrel(-13.6, 4.8, 0, [0.78, 0.24, 0.16]);
      props.signs.push({ tex: SP.siteA, x: 12.64, y: 1.55, z: -14.25, ry: Math.PI / 2, s: 1.7 });
      props.signs.push({ tex: SP.siteB, x: -9.16, y: 1.55, z: -17.0, ry: Math.PI / 2, s: 1.7 });

      // ---- 甲板龙门货吊横梁与锚固照明（零悬空灯具） ----
      for (const gz of [-18, 0, 18]) {
        decor(-21.2, 6.4, gz - 0.55, 21.2, 7.15, gz + 0.55, 'paint', { tint: [0.86, 0.58, 0.14], ao: false });
        decor(-21.3, 2.35, gz - 0.48, -20.0, 6.4, gz + 0.48, 'paint', { tint: [0.82, 0.54, 0.14], ao: false });
        decor(20.0, 2.35, gz - 0.48, 21.3, 6.4, gz + 0.48, 'paint', { tint: [0.82, 0.54, 0.14], ao: false });
        lamp(-7.5, 6.12, gz); lamp(7.5, 6.12, gz);
      }
      wire(V(-14, 6.45, -18), V(-14, 6.45, 0), 0.7);
      wire(V(14, 6.45, -18), V(14, 6.45, 0), 0.7);
      wire(V(-14, 6.45, 0), V(-14, 6.45, 18), 0.7);
      wire(V(14, 6.45, 0), V(14, 6.45, 18), 0.7);

      // ---- 远海货轮轮廓装饰（增强海上纵深感，不投阴影） ----
      for (const [sx, sz, rotScale] of [[-155, -70, 1], [175, 45, 1.15], [140, -165, 0.85]]) {
        const L = 44 * rotScale, W = 12 * rotScale;
        decor(sx - W / 2, -2.5, sz - L / 2, sx + W / 2, 2.8 * rotScale, sz + L / 2, 'paint', { tint: [0.16, 0.22, 0.30], ao: false, cull: false, noShadow: true });
        decor(sx - W * 0.44, 2.8 * rotScale, sz - L * 0.42, sx + W * 0.44, 8.2 * rotScale, sz - L * 0.22, 'paint', { tint: [0.88, 0.90, 0.94], ao: false, cull: false, noShadow: true });
        decor(sx - W * 0.4, 2.8 * rotScale, sz - L * 0.1, sx + W * 0.4, 5.4 * rotScale, sz + L * 0.32, 'paint', { tint: [0.68, 0.24, 0.18], ao: false, cull: false, noShadow: true });
      }

      for (let x = -8.5; x <= 8.5; x += 2.4) for (let z = -38.5; z <= -32.5; z += 2.6) spawns.CT.push(V(x, 0, z));
      for (let x = -8.5; x <= 8.5; x += 2.4) for (let z = 32.5; z <= 38.5; z += 2.6) spawns.T.push(V(x, 0, z));
      wingmanSite = 'A';
      wingmanSpawns = {
        CT: [V(7.5, 0, -35.5), V(4.0, 0, -35.5), V(17.5, 1.15, -31.5), V(12.0, 0, -34.0)],
        T: [V(17.5, 1.15, 29.5), V(11.5, 0, 26.0), V(6.0, 0, 26.0), V(2.0, 0, 20.0)],
      };
      wingmanBuyZones = { CT: { min: [0, -40], max: [20, -26] }, T: { min: [0, 16], max: [20, 36] } };

      points = {
        t_spawn: V(0, 0, 35.5), ct_spawn: V(0, 0, -35.5),
        top_mid: V(0, 0, 20), mid: V(0, 0, 0), xbox: V(-2.2, 0, 4.5), mid_doors: V(0, 0, -27.5), ct_mid: V(0, 0, -32.0),
        outside_long: V(11.5, 0, 26), long_doors: V(17.5, 1.15, 29.5), long: V(17.8, 0, 10), long_corner: V(17.8, 0, 1.5),
        a_ramp: V(17.5, 0.55, -22.5), a_site: V(15.2, 0, -14.5), a_short: V(6.2, 0, -1.5), short: V(1.5, 0, -3.5), ct_to_a: V(9.5, 0, -32.5),
        upper_tunnel: V(-17.8, 0, 26), b_tunnel: V(-17.8, 0, 4), lower_tunnel: V(-6.2, 0, 1.0), b_exit: V(-17.8, 0, -28.0),
        b_site: V(-6.5, 0, -16.5), b_plat: V(-14.0, 0, -17.0), b_doors: V(-11.5, 0, -32.5), b_window: V(-17.8, 0, -2.0),
      };
      sites = {
        A: { min: [6, -22], max: [19, -9], center: V(15.2, 0, -14.5) },
        B: { min: [-15, -22], max: [-4, -10], center: V(-6.5, 0, -16.5) },
      };
      buyZones = { T: { min: [-14, 29], max: [14, 40] }, CT: { min: [-14, -40], max: [14, -29] } };
      holds = {
        A: [hold(16.5, 0, -15.5, 17.8, 0, 4), hold(14.2, 0, -19.8, 12.0, 0, -29), hold(7.8, 0, -16.5, 6.2, 0, 2), hold(17.6, 0, -11.5, 17.8, 0, 6)],
        B: [hold(-13.8, 0, -16.5, -17.8, 0, 0), hold(-6.8, 0, -18.5, -6.2, 0, -2), hold(-5.2, 0, -12.8, -6.2, 0, 2), hold(-10.8, 0, -11.5, -14.0, 0, 2)],
        mid: [hold(0, 0, -21, 0, 0, 10), hold(-2.2, 0, -18, 2.2, 0, 8)],
      };
      routes = {
        A: [['outside_long', 'long_doors', 'long', 'long_corner', 'a_site'], ['top_mid', 'mid', 'a_short', 'a_site']],
        B: [['upper_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'xbox', 'lower_tunnel', 'b_site']],
      };
      callouts = [
        { name: 'CT 舰桥基地', x0: -14, x1: 14, z0: -40, z1: -29 },
        { name: 'T 船首基地', x0: -14, x1: 14, z0: 29, z1: 40 },
        { name: '西舷暗道', x0: -20, x1: -15.4, z0: -23, z1: 23 },
        { name: 'CT 东舷狙击台', x0: 14.4, x1: 20, z0: -39, z1: -20 },
        { name: 'T 东舷狙击台', x0: 14.4, x1: 20, z0: 20, z1: 39 },
        { name: 'A 东舷货区', x0: 6, x1: 20, z0: -22, z1: -9 },
        { name: 'B 西舷货区', x0: -15.4, x1: -4, z0: -22, z1: -10 },
        { name: 'CT 前甲板', x0: -20, x1: 20, z0: -29, z1: -20 },
        { name: 'T 前甲板', x0: -20, x1: 20, z0: 20, z1: 29 },
        { name: '中路集装箱区', x0: -15.4, x1: 20, z0: -20, z1: 20 },
      ];
      rangeAnchor = { pos: [0, 0, 20], yaw: 0 };
      rangeSpots = [[-1.6, 0, 8], [1.6, 0, 2], [-1.5, 0, -6], [1.6, 0, -12], [0, 0, -18], [-1.8, 0, 12]];

    } else if (mapId === 'mars') {
      // ================================================================
      //  赤岩前哨（ARES OUTPOST · MARS）
      // ================================================================
      STYLES = MARS_STYLES;
      borderStyle = { mat: 'mars_rock', tint: [0.94, 0.84, 0.76] };
      borderH = 12;
      windowStyle = 'mars';

      carve(17, 2, 30, 7);    // CT 北轨道通讯站
      carve(20, 8, 27, 12);   // CT 中路气闸入口
      carve(19, 13, 28, 34);  // 中路气闸大道
      carve(19, 35, 28, 39);  // T 中路峡口
      carve(15, 40, 32, 45);  // T 南陨坑着陆场
      // 东侧 A 区：加压科研穹顶
      carve(32, 3, 44, 16);
      carve(30, 4, 32, 8);    // CT → A 通讯通道
      carve(33, 35, 44, 42);  // T → A 陨坑边缘
      carve(39, 17, 44, 34);  // A 东岩峡道
      carve(29, 17, 38, 21);  // 中路 → A 空中连廊
      // 西侧 B 区：峡谷反应堆与太阳能阵列坑
      carve(3, 3, 15, 16);
      carve(15, 4, 17, 7);    // CT → B 气闸门
      carve(16, 11, 20, 13);  // CT → B 观察窗
      carve(4, 36, 14, 42);   // T → B 西峡口
      carve(4, 17, 9, 35);    // B 西压隧道
      carve(10, 23, 18, 26);  // 中路 → B 侧翼连道

      floorMat = (c, r) => {
        if (c >= 32 && c <= 44 && r >= 3 && r <= 16) return 'mars_panel';
        if (c >= 5 && c <= 13 && r >= 5 && r <= 14) return 'concrete';
        if (c >= 17 && c <= 30 && r >= 2 && r <= 7) return 'mars_panel';
        if (c >= 18 && c <= 29 && r >= 40 && r <= 44) return 'concrete';
        if (c >= 20 && c <= 27 && r >= 17 && r <= 27) return 'mars_panel';
        if (c >= 29 && c <= 38 && r >= 17 && r <= 21) return 'mars_panel';
        if (c >= 4 && c <= 9 && r >= 20 && r <= 32) return 'mars_panel';
        return 'mars_sand';
      };

      // A 加压科研穹顶
      solid(26, 0, -39, 39, 1.0, -25, 'mars_panel', { top: 'mars_panel', tint: [0.94, 0.96, 1.0] });
      ramp(32, -25, 39, -20, 0, 1.0, 'z', -1, 'mars_panel');
      stairs(22, -35, 26, -30, 0, 1.0, 'x', 1, 5, 'mars_panel');
      // 穹顶加压弧梁与天窗格栅（延展至两侧岩壁与纵向纵梁，严密对接无共面重叠）
      decor(16.0, 5.4, -42.0, 16.65, 6.0, -19.33, 'mars_panel', { tint: [0.88, 0.90, 0.94], ao: false });
      for (const z of [-37.98, -31.98, -25.98, -19.98]) {
        decor(16.65, 5.4, z, 42.0, 6.0, z + 0.65, 'mars_panel', { tint: [0.9, 0.92, 0.96], ao: false });
      }
      decor(22, 6.0, -38.5, 23.2, 6.35, -19.5, 'darkmetal', { tint: [0.75, 0.78, 0.84], ao: false });
      decor(35, 6.0, -38.5, 36.2, 6.35, -19.5, 'darkmetal', { tint: [0.75, 0.78, 0.84], ao: false });
      lamp(29, 5.05, -37.67); lamp(35.6, 5.05, -31.67); lamp(22.6, 5.05, -25.67);
      // 科研舱与掩体
      container(29, -37.5, 33.5, -34.5, 2.3, [0.88, 0.44, 0.16], 1.0);
      crate(36.2, -30.5, 1.5, 1.0, [0.9, 0.92, 0.96]);
      crate(22.5, -21, 1.6, 0, [0.9, 0.92, 0.96]);
      solid(19.5, 0, -34, 20.5, 1.1, -30, 'mars_panel', { tint: [0.96, 0.56, 0.24] });
      barrel(39.8, -22, 0, [0.88, 0.42, 0.12]); barrel(39.8, -21.1, 0, [0.22, 0.66, 0.82]);
      props.signs.push({ tex: SP.siteA, x: 31.0, y: 2.9, z: -41.96, ry: 0, s: 2.2 });
      props.signs.push({ tex: SP.siteA, x: 41.96, y: 2.5, z: -17.0, ry: -Math.PI / 2, s: 1.6 });

      // A 东岩峡道 + 空中连廊天桥
      solid(16, 0, -13.5, 27, 1.2, -9.5, 'mars_panel', { top: 'mars_panel', tint: [0.9, 0.92, 0.96] });
      ramp(11.5, -13.5, 16, -9.5, 0, 1.2, 'x', 1, 'mars_panel');
      ramp(27, -13.5, 31.5, -9.5, 0, 1.2, 'x', -1, 'mars_panel');
      container(31.2, 2, 34.0, 8.5, 2.3, [0.84, 0.86, 0.90]);
      crate(39.2, -4, 1.6, 0, [0.9, 0.9, 0.92]);
      crate(38.5, 15, 1.6, 0, [0.9, 0.9, 0.92]);
      barrel(40.8, 8, 0, [0.88, 0.42, 0.12]); barrel(40.8, 8.9, 0, [0.22, 0.66, 0.82]);

      // B 峡谷反应堆与太阳能阵列
      solid(-37, 0, -36, -25, 0.95, -24, 'mars_panel', { top: 'concrete', tint: [0.88, 0.88, 0.92] });
      ramp(-35, -24, -29, -19.5, 0, 0.95, 'z', -1, 'mars_panel');
      ramp(-25, -35, -21, -29, 0, 0.95, 'x', -1, 'mars_panel');
      // 反应堆核心塔
      solid(-32.5, 0.95, -31.5, -29.5, 3.6, -28.5, 'mars_panel', { tint: [0.84, 0.88, 0.94] });
      decor(-32.6, 1.8, -31.6, -29.4, 2.2, -28.4, 'lamp', { tint: [1, 1, 1], ao: false });
      decor(-33.1, 3.5, -32.1, -28.9, 3.85, -27.9, 'darkmetal', { tint: [0.7, 0.72, 0.76] });
      // 西崖太阳能阵列
      solid(-41.2, 0, -39, -39.2, 1.8, -33, 'darkmetal', { tint: [0.6, 0.64, 0.7] });
      decor(-41.3, 1.8, -39.2, -38.8, 2.05, -32.8, 'glass', { tint: [0.25, 0.45, 0.75] });
      solid(-41.2, 0, -27, -39.2, 1.8, -21, 'darkmetal', { tint: [0.6, 0.64, 0.7] });
      decor(-41.3, 1.8, -27.2, -38.8, 2.05, -20.8, 'glass', { tint: [0.25, 0.45, 0.75] });
      crate(-22.5, -22, 1.6, 0, [0.9, 0.88, 0.84]); crate(-22.5, -22, 1.15, 1.6, [0.9, 0.88, 0.84]);
      barrel(-38.5, -28, 0, [0.88, 0.42, 0.12]); barrel(-20, -37.5, 0, [0.22, 0.66, 0.82]);
      solid(-15.6, 0, -25.6, -14.6, 1.0, -23.4, 'mars_panel', { tint: [0.94, 0.54, 0.22] });
      // 反应堆横跨检修桁架与吊灯（两端锚入西岩壁与东墙柱）
      decor(-42, 4.9, -30.4, -16, 5.45, -29.6, 'mars_panel', { tint: [0.88, 0.90, 0.94], ao: false });
      lamp(-35.5, 4.55, -30); lamp(-25.5, 4.55, -30);
      props.signs.push({ tex: SP.siteB, x: -41.96, y: 2.9, z: -30, ry: Math.PI / 2, s: 2.2 });

      // B 西压隧道与侧翼连道（跳过与可击灭灯具重叠的静态灯）
      const pilotMars = PILOT_BREAKABLES.mars;
      const nearMarsLamp = (lx, ly, lz) => pilotMars.lamps.some((pl) => Math.hypot(pl.x - lx, pl.y - ly, pl.z - lz) < 1.85);
      solid(-40, 4.2, -8, -28, 4.7, 18, 'mars_panel', { tint: [0.84, 0.86, 0.90] });
      for (let z = -5; z <= 15; z += 6) if (!nearMarsLamp(-34, 3.85, z)) lamp(-34, 3.85, z);
      crate(-31.2, 5.5, 1.5, 0, [0.9, 0.9, 0.92]);
      crate(-37.5, -5.5, 1.5, 0, [0.9, 0.9, 0.92]);
      barrel(-38.8, 16, 0, [0.88, 0.42, 0.12]);
      solid(-26, 3.9, -2.0, -12, 4.4, 6.0, 'mars_panel', { tint: [0.86, 0.88, 0.92] });
      if (!nearMarsLamp(-19, 3.55, 2)) lamp(-19, 3.55, 2);

      // 中路气闸大道（中轴 x ∈ [-5.4, 5.4] 保持通透，兼作靶场 2.0 射击长廊）
      solid(-10.0, 4.8, -6, 10.0, 5.4, -2, 'mars_panel', { tint: [0.92, 0.94, 0.98] });
      if (!nearMarsLamp(-4, 4.5, -4)) lamp(-4, 4.5, -4);
      if (!nearMarsLamp(4, 4.5, -4)) lamp(4, 4.5, -4);
      solid(-10.0, 4.8, 10, 10.0, 5.4, 13, 'mars_panel', { tint: [0.92, 0.94, 0.98] });
      if (!nearMarsLamp(0, 4.5, 11.5)) lamp(0, 4.5, 11.5);
      spawnPilotBreakables(pilotMars);
      // F03 动态气闸门 + F05 轻型物理道具（火星前哨）
      interactiveDoor({ id: 'mars_door_b_airlock', hinge: [-16.0, 0, -37.6], closedDir: [0, 1], width: 1.65, height: 2.36, mat: 'metal' });
      interactiveDoor({ id: 'mars_door_a_comms', hinge: [16.0, 0, -37.6], closedDir: [0, 1], width: 1.65, height: 2.36, mat: 'metal' });
      microProp({ id: 'mars_can_1', kind: 'decor', propType: 'can', pos: [5.5, 0, 18.0], color: 0xe64828 });
      microProp({ id: 'mars_cone_1', kind: 'decor', propType: 'cone', pos: [-6.5, 0, 19.5] });
      microProp({ id: 'mars_drum_1', kind: 'cover', propType: 'barrel', pos: [7.8, 0, 10.0], color: 0xd85a24 });
      container(-9.4, -13, -6.8, -7, 2.2, [0.86, 0.42, 0.18]);
      crate(7.6, 2.5, 1.5, 0, [0.92, 0.92, 0.94]);
      crate(7.6, -15, 1.5, 0, [0.92, 0.92, 0.94]);
      crate(-7.6, 7.5, 1.5, 0, [0.92, 0.92, 0.94]);
      barrel(-6.8, 15.5, 0, [0.88, 0.42, 0.12]);
      solid(-7.8, 0, -26.5, -4.6, 1.0, -25.6, 'mars_panel', { tint: [0.94, 0.54, 0.22] });
      solid(4.6, 0, 26.5, 7.8, 1.0, 27.4, 'mars_panel', { tint: [0.94, 0.54, 0.22] });

      // CT 轨道通讯站 & T 陨坑着陆场（火星探测车 + 通讯天线 + 着陆信标）
      car(-8.5, -39.5, true, [0.92, 0.93, 0.96]);
      container(5.5, -42, 11.5, -38.8, 2.4, [0.22, 0.56, 0.78]);
      decor(8.2, 2.34, -40.7, 8.8, 6.2, -40.1, 'darkmetal', { tint: [0.8, 0.84, 0.9], skipBottom: true });
      decor(7.6, 5.6, -41.2, 9.4, 5.9, -39.6, 'mars_panel', { tint: [0.96, 0.96, 0.98] });

      car(10.5, 37.5, true, [0.88, 0.46, 0.18]);
      container(-14, 34.5, -8.5, 37.5, 2.4, [0.88, 0.88, 0.92]);
      for (const [bx, bz] of [[-6, 33.5], [6, 33.5], [-6, 42.5], [6, 42.5]]) {
        decor(bx - 0.25, 0.01, bz - 0.25, bx + 0.25, 0.12, bz + 0.25, 'lamp', { tint: [1, 1, 1], ao: false });
      }
      wire(V(-10, 4.4, -16), V(10, 4.4, -16), 0.75);
      wire(V(-10, 4.4, 16), V(10, 4.4, 16), 0.75);
      wire(V(30, 4.4, 4), V(42, 4.4, 4), 0.8);

      for (let x = -11; x <= 11; x += 2.6) for (let z = -42.5; z <= -33.5; z += 2.6) spawns.CT.push(V(x, 0, z));
      for (let x = -14; x <= 13; x += 3) for (let z = 33.5; z <= 42.5; z += 2.8) spawns.T.push(V(x, 0, z));
      wingmanSite = 'A';
      wingmanSpawns = {
        CT: [V(14.0, 0, -37.5), V(14.0, 0, -34.0), V(22.0, 0, -39.0), V(25.0, 0, -36.5)],
        T: [V(36.0, 0, 12.0), V(37.5, 0, 17.5), V(4.0, 0, 2.0), V(7.0, 0, -3.0)],
      };
      wingmanBuyZones = { CT: { min: [8, -43], max: [28, -30] }, T: { min: [0, -6], max: [42, 22] } };

      points = {
        t_spawn: V(0, 0, 38), ct_spawn: V(0, 0, -37),
        top_mid: V(0, 0, 22), mid: V(0, 0, 0), xbox: V(-4.5, 0, 5), mid_doors: V(0, 0, -22), ct_mid: V(0, 0, -29),
        outside_long: V(28, 0, 32), long_doors: V(36, 0, 18), long: V(36, 0, 0), long_corner: V(36, 0, -13),
        a_ramp: V(35, 0.5, -22.5), a_site: V(32, 1.0, -31), a_short: V(21, 1.2, -11.5), short: V(13.5, 0.5, -11.5), ct_to_a: V(13.5, 0, -36),
        upper_tunnel: V(-34, 0, 32), b_tunnel: V(-34, 0, 0), lower_tunnel: V(-18, 0, 2), b_exit: V(-34, 0, -14),
        b_site: V(-28, 0.95, -27), b_plat: V(-35.5, 0.95, -34), b_doors: V(-14.5, 0, -36), b_window: V(-14, 0, -22),
      };
      sites = {
        A: { min: [21, -40], max: [41, -18], center: V(32, 1.0, -31) },
        B: { min: [-41, -40], max: [-19, -18], center: V(-28, 0.95, -27) },
      };
      buyZones = { T: { min: [-18, 30], max: [16, 44] }, CT: { min: [-14, -44], max: [14, -32] } };
      holds = {
        A: [hold(32, 1.0, -32, 36, 0, -14), hold(27.5, 1.0, -28, 21, 1.2, -11.5), hold(37.5, 1.0, -37, 35, 0.5, -22), hold(28.5, 1.0, -38.5, 14, 0, -36)],
        B: [hold(-35.5, 0.95, -34, -34, 0, -15), hold(-27, 0.95, -33, -34, 0, -16), hold(-27.5, 0.95, -25.5, -14, 0, -22), hold(-35.5, 0.95, -26.5, -34, 0, -15)],
        mid: [hold(0, 0, -28, 0, 0, 0), hold(-3.5, 0, -27, 0, 0, -6)],
      };
      routes = {
        A: [['outside_long', 'long_doors', 'long', 'long_corner', 'a_ramp', 'a_site'], ['top_mid', 'mid', 'short', 'a_short', 'a_site']],
        B: [['upper_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'lower_tunnel', 'b_tunnel', 'b_exit', 'b_site']],
      };
      callouts = [
        { name: 'CT 轨道通讯站', x0: -14, x1: 14, z0: -46, z1: -32 },
        { name: 'T 陨坑着陆场', x0: -18, x1: 16, z0: 32, z1: 46 },
        { name: 'A 加压科研穹顶', x0: 16, x1: 44, z0: -42, z1: -14 },
        { name: 'B 峡谷反应堆', x0: -44, x1: -16, z0: -42, z1: -14 },
        { name: 'A 东岩峡道', x0: 28, x1: 44, z0: -14, z1: 38 },
        { name: 'B 西压隧道', x0: -42, x1: -28, z0: -14, z1: 38 },
        { name: 'A 空中连廊', x0: 10, x1: 30, z0: -14, z1: -4 },
        { name: '中路气闸大道', x0: -12, x1: 12, z0: -32, z1: 32 },
      ];
      rangeAnchor = { pos: [0, 0, 22], yaw: 0 };
      rangeSpots = [[-4.2, 0, 8], [4.2, 0, 1], [-2.8, 0, -8], [3.2, 0, -15], [0, 0, -20], [4.0, 0, 13]];

    } else if (mapId === 'frost') {
      // ================================================================
      //  极地科研站（ARCTIC LAB · FROST — 非对称室内核心厅 + 折角雪壕冰桥）
      // ================================================================
      STYLES = FROST_STYLES;
      borderStyle = { mat: 'ice', tint: [0.85, 0.92, 0.98] };
      borderH = 10;
      windowStyle = 'arctic';

      // 非对称指挥停机坪 & 南侧破冰补给站
      carve(19, 3, 30, 8);    // CT 北指挥停机坪 (x: -10..14, z: -42..-30)
      carve(23, 9, 28, 15);   // CT 中路气闸走廊 (x: -2..10, z: -30..-16)
      carve(18, 16, 29, 28);  // 中央室内低温核心厅 Cryo-Core Hall (x: -12..12, z: -16..10)
      carve(22, 29, 27, 38);  // T 中路进厅通道 (x: -4..8, z: 10..30)
      carve(14, 39, 29, 44);  // T 南破冰补给站 (x: -20..12, z: 30..42)
      // 东侧 A 区：折角雪壕 + 冻结冰桥 + A 反应釜广场（打破 60m 直通线）
      carve(34, 4, 44, 13);   // A 反应釜广场 (x: 20..42, z: -40..-20)
      carve(31, 4, 33, 8);    // CT → A 闸口 (x: 14..20, z: -40..-30)
      carve(29, 11, 33, 13);  // 中路北侧 → A 小道 (x: 10..20, z: -26..-20)
      carve(30, 38, 37, 42);  // T → 东雪壕南口 (x: 12..28, z: 28..38)
      carve(34, 28, 37, 37);  // 下雪壕南段 (x: 20..28, z: 8..28)
      carve(34, 22, 43, 27);  // 折角冻结冰桥枢纽 (x: 20..40, z: -4..8)
      carve(30, 22, 33, 25);  // 核心厅东出口 → 冰桥 (x: 12..20, z: -4..4)
      carve(41, 14, 44, 21);  // 上雪壕北段 (x: 34..42, z: -20..-4)
      // 西侧 B 区：全封闭多入口科研机库 + 中路高架俯瞰连廊 (+1.2m)
      carve(4, 5, 14, 18);    // B 科研机库主厅 (x: -40..-18, z: -38..-10)
      carve(15, 5, 18, 8);    // CT → B 西北气闸门 (x: -18..-10, z: -38..-30)
      carve(15, 10, 22, 12);  // CT 中路 → B 观察走廊 (x: -18..-2, z: -28..-22)
      carve(15, 16, 17, 18);  // 核心厅 → B 高架俯瞰连廊 (x: -18..-12, z: -16..-10)
      carve(5, 36, 13, 41);   // T → B 西雪场 (x: -38..-20, z: 24..36)
      carve(5, 19, 9, 35);    // B 西实验长廊 (x: -38..-28, z: -10..24)
      carve(10, 24, 17, 27);  // 核心厅西下层检修道 → B 长廊 (x: -28..-12, z: 0..8)

      floorMat = (c, r) => {
        if (c >= 34 && c <= 44 && r >= 4 && r <= 13) return 'concrete';
        if (c >= 4 && c <= 14 && r >= 5 && r <= 18) return 'concrete';
        if (c >= 19 && c <= 30 && r >= 3 && r <= 8) return 'concrete';
        if (c >= 18 && c <= 29 && r >= 16 && r <= 28) return 'concrete';
        if (c >= 5 && c <= 9 && r >= 19 && r <= 32) return 'concrete';
        if (c >= 10 && c <= 17 && r >= 24 && r <= 27) return 'concrete';
        // 冻结冰桥与中北滑冰区（微低摩擦冰面质感）
        if (c >= 32 && c <= 42 && r >= 22 && r <= 27) return 'ice';
        if (c >= 23 && c <= 28 && r >= 10 && r <= 15) return 'ice';
        return 'snow';
      };

      // ---- 中央室内低温核心厅（全顶棚 + 发光低温核心柱 + 东侧通透靶场走廊 x ∈ [1, 8]） ----
      const pilotFrost = PILOT_BREAKABLES.frost;
      const nearFrostLamp = (lx, ly, lz) => pilotFrost.lamps.some((pl) => Math.hypot(pl.x - lx, pl.y - ly, pl.z - lz) < 1.85);
      solid(-12.0, 4.2, -16.0, 12.0, 4.6, 10.0, 'metal', { tint: [0.74, 0.82, 0.90] });
      for (const lz of [-12, -3, 6]) {
        if (!nearFrostLamp(-5.0, 3.82, lz)) lamp(-5.0, 3.82, lz);
        if (!nearFrostLamp(5.0, 3.82, lz)) lamp(5.0, 3.82, lz);
      }
      // 低温反应核心柱（偏西放置，保证东侧通道供快速对枪与靶场长廊）
      solid(-5.5, 0, -4.5, -2.5, 0.85, -1.5, 'concrete', { tint: [0.86, 0.92, 0.98] });
      solid(-4.9, 0.85, -3.9, -3.1, 4.2, -2.1, 'ice', { tint: [0.76, 0.92, 1.0] });
      decor(-5.05, 1.85, -4.05, -2.95, 2.25, -1.95, 'lamp', { tint: [1, 1, 1], ao: false });
      crate(-2.0, 14.0, 1.5, 0, [0.84, 0.92, 0.98]);
      crate(9.8, -9.0, 1.5, 0, [0.84, 0.92, 0.98]);
      barrel(10.2, 6.2, 0, [0.16, 0.45, 0.72]); barrel(-1.8, -21.5, 0, [0.82, 0.42, 0.14]);
      solid(-1.5, 0, -25.8, -0.7, 1.0, -22.2, 'ice', { tint: [0.82, 0.92, 1.0] });

      // ---- 中路 → B 高架俯瞰连廊 (+1.2m 冰面高台 + 双斜坡 + 俯瞰护栏) ----
      solid(-12.0, 0, -16.0, -7.8, 1.2, -4.0, 'concrete', { top: 'ice', tint: [0.88, 0.94, 1.0] });
      ramp(-12.0, -4.0, -7.8, 1.2, 0, 1.2, 'z', -1, 'concrete');
      solid(-18.0, 0, -16.0, -12.0, 1.2, -10.0, 'concrete', { top: 'ice', tint: [0.88, 0.94, 1.0] });
      solid(-18.0, 4.2, -16.0, -12.0, 4.6, -10.0, 'metal', { tint: [0.74, 0.82, 0.90] });
      lamp(-15.0, 3.82, -13.0);
      solid(-22.0, 0, -16.0, -18.0, 1.2, -10.0, 'concrete', { top: 'ice', tint: [0.88, 0.94, 1.0] });
      solid(-22.0, 1.2, -16.0, -18.0, 2.05, -15.65, 'darkmetal', { tint: [0.72, 0.80, 0.90] });
      ramp(-27.2, -15.4, -22.0, -10.6, 0, 1.2, 'x', 1, 'concrete');

      // ---- 东侧折角雪壕、冻结冰桥 & A 反应釜广场 ----
      solid(26.0, 0, -36.0, 37.0, 0.9, -25.0, 'concrete', { top: 'ice', tint: [0.88, 0.94, 1.0] });
      ramp(31.0, -25.0, 37.0, -20.5, 0, 0.9, 'z', -1, 'concrete');
      stairs(22.5, -34.0, 26.0, -29.0, 0, 0.9, 'x', 1, 5, 'concrete');
      container(29.5, -35.2, 33.5, -31.8, 2.3, [0.20, 0.54, 0.78], 0.9);
      crate(35.2, -27.2, 1.45, 0.9, [0.86, 0.92, 0.98]);
      crate(22.2, -23.0, 1.55, 0, [0.86, 0.92, 0.98]);
      barrel(39.8, -22.5, 0, [0.16, 0.45, 0.72]); barrel(39.8, -21.6, 0, [0.82, 0.42, 0.14]);
      // 冰桥护栏与折角掩体
      solid(25.5, 0, 7.3, 35.5, 0.95, 7.9, 'darkmetal', { tint: [0.68, 0.78, 0.88] });
      solid(25.5, 0, -3.9, 32.5, 0.95, -3.3, 'darkmetal', { tint: [0.68, 0.78, 0.88] });
      crate(29.5, 2.0, 1.55, 0, [0.84, 0.92, 0.98]);
      container(20.6, 15.0, 23.2, 21.5, 2.4, [0.24, 0.44, 0.64]);
      crate(35.8, -11.5, 1.5, 0, [0.84, 0.92, 0.98]);
      barrel(26.8, 27.5, 0, [0.82, 0.42, 0.14]);
      props.signs.push({ tex: SP.siteA, x: 31.0, y: 2.7, z: -39.96, ry: 0, s: 2.1 });
      props.signs.push({ tex: SP.siteA, x: 41.96, y: 2.6, z: -22.5, ry: -Math.PI / 2, s: 1.6 });

      // ---- 西侧全封闭 B 科研机库 & 实验长廊（顶棚严密衔接墙体，零重叠接缝） ----
      solid(-40.0, 4.2, -38.0, -18.0, 4.6, -10.0, 'metal', { tint: [0.74, 0.82, 0.90] });
      for (let z = -34; z <= -14; z += 7) {
        if (!nearFrostLamp(-34.0, 3.82, z)) lamp(-34.0, 3.82, z);
        if (!nearFrostLamp(-24.0, 3.82, z)) lamp(-24.0, 3.82, z);
      }
      container(-37.0, -35.0, -32.5, -28.0, 2.3, [0.82, 0.36, 0.18]);
      crate(-24.8, -34.0, 1.55, 0, [0.85, 0.92, 0.98]);
      crate(-29.5, -21.0, 1.55, 0, [0.85, 0.92, 0.98]); crate(-29.5, -21.0, 1.15, 1.55, [0.85, 0.92, 0.98]);
      barrel(-38.8, -22.5, 0, [0.16, 0.45, 0.72]);
      solid(-15.5, 0, -25.8, -14.8, 1.0, -23.4, 'ice', { tint: [0.82, 0.92, 1.0] });
      props.signs.push({ tex: SP.siteB, x: -39.96, y: 2.7, z: -28.0, ry: Math.PI / 2, s: 2.2 });
      // 西实验长廊 + 下层检修连道顶棚
      solid(-38.0, 3.8, -10.0, -28.0, 4.2, 18.0, 'metal', { tint: [0.76, 0.84, 0.92] });
      for (let z = -6; z <= 15; z += 7) if (!nearFrostLamp(-33.0, 3.42, z)) lamp(-33.0, 3.42, z);
      crate(-30.5, 10.5, 1.45, 0, [0.84, 0.90, 0.98]);
      crate(-36.2, -3.5, 1.45, 0, [0.84, 0.90, 0.98]);
      solid(-28.0, 3.8, 0.0, -12.0, 4.2, 8.0, 'metal', { tint: [0.76, 0.84, 0.92] });
      if (!nearFrostLamp(-20.0, 3.42, 4.0)) lamp(-20.0, 3.42, 4.0);
      spawnPilotBreakables(pilotFrost);
      // F03 动态气闸门 + F04 融冰浅水池 + F05 轻型物理道具（极地科研站）
      interactiveDoor({ id: 'frost_door_core_n', hinge: [0.2, 0, -16.0], closedDir: [1, 0], width: 1.65, height: 2.36, mat: 'metal' });
      interactiveDoor({ id: 'frost_door_b_hangar', hinge: [-18.0, 0, -34.0], closedDir: [0, 1], width: 1.65, height: 2.36, mat: 'metal' });
      surfaceZone({ id: 'frost_melt_pool', surface: 'water', min: [22.0, 0, -1.0], max: [27.0, 0.06, 4.0], waterLevel: 0.04 });
      microProp({ id: 'frost_can_1', kind: 'decor', propType: 'can', pos: [6.5, 0, -6.0], color: 0x38bdf8 });
      microProp({ id: 'frost_cone_1', kind: 'decor', propType: 'cone', pos: [14.5, 0, -1.5] });
      microProp({ id: 'frost_barricade_1', kind: 'cover', propType: 'barricade', pos: [6.2, 0, 12.0] });
      microProp({ id: 'frost_drum_1', kind: 'cover', propType: 'barrel', pos: [-16.0, 0, 4.0], color: 0x2563eb });

      // ---- CT & T 出生点载具与雪地掩体 + 严密锚墙架空缆线 ----
      car(-4.5, -39.0, true, [0.86, 0.92, 0.98]);
      container(6.5, -40.8, 12.2, -37.6, 2.35, [0.22, 0.52, 0.76]);
      container(-15.5, 35.0, -10.0, 38.0, 2.35, [0.82, 0.36, 0.18]);
      car(6.5, 37.5, true, [0.35, 0.45, 0.56]);
      sandbags(-1.0, 24.5, 2.2, 25.2, 0.95, 'ice');
      wire(V(-2, 4.4, -22), V(10, 4.4, -22), 0.75);
      wire(V(-4, 4.4, 20), V(8, 4.4, 20), 0.75);
      wire(V(20, 4.4, 16), V(28, 4.4, 16), 0.65);

      for (let x = -8.0; x <= 11.5; x += 2.6) for (let z = -40.5; z <= -32.0; z += 2.6) spawns.CT.push(V(x, 0, z));
      for (let x = -17.5; x <= 9.5; x += 3.0) for (let z = 32.0; z <= 40.5; z += 2.8) spawns.T.push(V(x, 0, z));
      wingmanSite = 'A';
      wingmanSpawns = {
        CT: [V(16.0, 0, -37.5), V(16.0, 0, -33.5), V(23.5, 0, -38.0), V(26.5, 0, -37.5)],
        T: [V(24.5, 0, 14.0), V(24.5, 0, 18.5), V(6.5, 0, 6.0), V(4.0, 0, 10.5)],
      };
      wingmanBuyZones = { CT: { min: [12, -41], max: [30, -30] }, T: { min: [0, 2], max: [28, 22] } };

      points = {
        t_spawn: V(-4, 0, 36), ct_spawn: V(2, 0, -36),
        top_mid: V(4, 0, 20), mid: V(3, 0, -2), xbox: V(-9.5, 1.2, -10), mid_doors: V(4, 0, -14), ct_mid: V(4, 0, -24),
        outside_long: V(24, 0, 31), long_doors: V(25.5, 0, 18), long: V(31, 0, 2), long_corner: V(38, 0, -12),
        a_ramp: V(34, 0.45, -22.5), a_site: V(31, 0.9, -29), a_short: V(15, 0, -22.5), short: V(15, 0, 0), ct_to_a: V(15.5, 0, -34.5),
        upper_tunnel: V(-33, 0, 28), b_tunnel: V(-33, 0, 4), lower_tunnel: V(-20, 0, 4), b_exit: V(-33, 0, -8),
        b_site: V(-30, 0, -27), b_plat: V(-20, 1.2, -13), b_doors: V(-14, 0, -34), b_window: V(-12, 0, -25),
      };
      sites = {
        A: { min: [21, -39], max: [41, -21], center: V(31, 0.9, -29) },
        B: { min: [-39, -37], max: [-20, -17], center: V(-30, 0, -27) },
      };
      buyZones = { T: { min: [-20, 29], max: [12, 42] }, CT: { min: [-10, -42], max: [14, -30] } };
      holds = {
        A: [hold(31.5, 0.9, -29.0, 38, 0, -14), hold(27.5, 0.9, -27.0, 16, 0, -22), hold(38.5, 0, -35.5, 38, 0, -18), hold(27.5, 0.9, -34.5, 16, 0, -34)],
        B: [hold(-37.5, 0, -36.5, -33, 0, -14), hold(-28.0, 0, -35.0, -33, 0, -14), hold(-37.5, 0, -25.0, -22, 0, -24), hold(-29.0, 0, -26.5, -20, 1.2, -13)],
        mid: [hold(4.0, 0, -23.0, 4.0, 0, 4.0), hold(-9.5, 1.2, -11.5, 4.0, 0, 4.0)],
      };
      routes = {
        A: [['outside_long', 'long_doors', 'long', 'long_corner', 'a_ramp', 'a_site'], ['top_mid', 'mid', 'short', 'long', 'long_corner', 'a_site'], ['top_mid', 'mid', 'a_short', 'a_site']],
        B: [['upper_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'lower_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'xbox', 'b_plat', 'b_site']],
      };
      callouts = [
        { name: 'CT 指挥停机坪', x0: -10, x1: 14, z0: -42, z1: -30 },
        { name: 'T 破冰补给站', x0: -20, x1: 12, z0: 30, z1: 42 },
        { name: 'A 反应釜广场', x0: 20, x1: 42, z0: -40, z1: -20 },
        { name: 'B 科研机库', x0: -40, x1: -18, z0: -38, z1: -10 },
        { name: '低温核心厅', x0: -12, x1: 12, z0: -16, z1: 10 },
        { name: 'B 高架俯瞰廊', x0: -26, x1: -8, z0: -16, z1: -6 },
        { name: '冻结冰桥', x0: 14, x1: 40, z0: -4, z1: 8 },
        { name: '东折角雪壕', x0: 20, x1: 42, z0: -20, z1: 36 },
        { name: 'B 实验长廊', x0: -38, x1: -28, z0: -10, z1: 30 },
      ];
      rangeAnchor = { pos: [4.5, 0, 22], yaw: 0 };
      rangeSpots = [[2.5, 0, 8], [6.5, 0, 2], [2.2, 0, -6], [6.2, 0, -12], [4.0, 0, -20], [5.8, 0, 14]];

    } else if (mapId === 'harbor') {
      // ================================================================
      //  黄昏货运港（SUNSET DOCK · HARBOR — S 型中路货柜场 + 龙门天桥 + L 型栈桥）
      // ================================================================
      STYLES = HARBOR_STYLES;
      borderStyle = { mat: 'concrete', tint: [0.76, 0.72, 0.68] };
      borderH = 9.5;
      windowStyle = 'industrial';

      // CT 北海关调度场 & T 南货运入口
      carve(19, 2, 30, 7);    // CT 海关调度广场 (x: -10..14, z: -44..-32)
      carve(24, 8, 30, 17);   // 中路北段（偏东 x: 0..14, z: -32..-12）
      carve(18, 18, 30, 31);  // 中路错位货柜场 (x: -12..14, z: -12..16)
      carve(18, 30, 24, 39);  // 中路南段（偏西 x: -12..2, z: 12..32）
      carve(15, 40, 30, 45);  // T 南货运码头 (x: -18..14, z: 32..44)
      // 东侧 A 区：龙门吊露天堆场 + 东侧高架龙门天桥 (+1.3m 双斜坡)
      carve(33, 3, 45, 16);   // A 龙门吊码头堆场 (x: 18..44, z: -42..-14)
      carve(31, 3, 32, 7);    // CT → A 海关闸口 (x: 14..18, z: -42..-32)
      carve(31, 17, 36, 21);  // 中路 → A 龙门天桥南口 (x: 14..26, z: -14..-4)
      carve(31, 38, 43, 43);  // T → 东外码头 (x: 14..40, z: 28..40)
      carve(39, 17, 44, 37);  // 东侧货柜栈桥大道 (x: 30..42, z: -14..28)
      // 西侧 B 区：L 型海关栈桥与一号装卸仓（含海关视窗开口与叉车通道）
      carve(3, 4, 15, 13);    // B 一号装卸仓北翼 (x: -42..-16, z: -40..-20)
      carve(3, 14, 10, 21);   // B 西海关栈桥南翼（构成 L 型）(x: -42..-26, z: -20..-4)
      carve(16, 4, 18, 7);    // CT → B 卷帘门 (x: -16..-10, z: -40..-32)
      carve(11, 18, 17, 19);  // 中路 ↔ B 海关视窗切口廊 (x: -26..-12, z: -12..-8)
      carve(5, 36, 14, 42);   // T → 西货场入口 (x: -38..-18, z: 24..38)
      carve(5, 22, 10, 35);   // 西栈桥货运通道 (x: -38..-26, z: -4..24)
      carve(11, 26, 17, 29);  // 南中路 → 西栈桥叉车通道 (x: -26..-12, z: 4..12)

      floorMat = (c, r) => {
        if (c >= 33 && c <= 45 && r >= 3 && r <= 16) return 'concrete';
        if (c >= 3 && c <= 15 && r >= 4 && r <= 13) return 'concrete';
        if (c >= 3 && c <= 10 && r >= 14 && r <= 21) return 'concrete';
        if (c >= 19 && c <= 30 && r >= 2 && r <= 7) return 'concrete';
        return 'asphalt';
      };

      // ---- 东侧高架龙门天桥 (+1.3m，双斜坡 + 战术护栏缺口俯瞰 A 堆场) ----
      solid(18.0, 0, -28.0, 23.0, 1.3, -15.0, 'concrete', { top: 'metal', tint: [0.68, 0.72, 0.76] });
      ramp(18.4, -15.0, 22.8, -10.0, 0, 1.3, 'z', -1, 'concrete');
      ramp(18.4, -33.0, 22.8, -28.0, 0, 1.3, 'z', 1, 'concrete');
      solid(22.65, 1.3, -27.5, 23.0, 2.2, -23.5, 'darkmetal', { tint: [0.74, 0.78, 0.82] });
      solid(22.65, 1.3, -20.8, 23.0, 2.2, -15.5, 'darkmetal', { tint: [0.74, 0.78, 0.82] });

      // ---- A 龙门吊露天堆场（双组橙色龙门吊 + 实心碰撞立柱 + 锚梁照明灯） ----
      solid(29.0, 0, -36.5, 41.0, 0.9, -26.5, 'concrete', { top: 'concrete', tint: [0.84, 0.80, 0.76] });
      ramp(34.5, -26.5, 40.5, -22.0, 0, 0.9, 'z', -1, 'concrete');
      stairs(25.5, -34.0, 29.0, -29.0, 0, 0.9, 'x', 1, 5, 'concrete');
      container(31.5, -36.0, 37.0, -33.6, 2.4, [0.16, 0.44, 0.48], 0.9);
      container(32.5, -36.0, 37.0, -33.6, 2.2, [0.76, 0.36, 0.16], 3.3);
      container(38.0, -31.8, 40.4, -27.4, 2.3, [0.18, 0.32, 0.56], 0.9);
      crate(30.5, -28.8, 1.45, 0.9);
      // 龙门吊北跨（实心立柱带完整碰撞）
      decor(18.2, 7.6, -39.5, 43.6, 8.5, -37.3, 'paint', { tint: [0.88, 0.34, 0.12], ao: false });
      solid(18.2, 0, -39.4, 19.4, 7.6, -37.4, 'paint', { tint: [0.82, 0.30, 0.12] });
      solid(42.4, 0, -39.4, 43.6, 7.6, -37.4, 'paint', { tint: [0.82, 0.30, 0.12] });
      lamp(26.0, 7.20, -38.4); lamp(36.0, 7.20, -38.4);
      // 龙门吊南跨（西柱落于天桥面 y=1.3，东柱落于码头地坪）
      decor(18.0, 7.6, -24.0, 43.6, 8.35, -22.0, 'paint', { tint: [0.88, 0.34, 0.12], ao: false });
      solid(18.0, 1.3, -23.9, 18.9, 7.6, -22.1, 'paint', { tint: [0.82, 0.30, 0.12] });
      solid(42.5, 0, -23.9, 43.6, 7.6, -22.1, 'paint', { tint: [0.82, 0.30, 0.12] });
      lamp(28.0, 7.20, -23.0); lamp(37.5, 7.20, -23.0);
      // 东栈桥错位货柜（打破直线狙击）
      container(30.6, 9.0, 33.4, 16.0, 2.5, [0.74, 0.52, 0.16]);
      container(38.6, -6.0, 41.4, 1.0, 2.5, [0.16, 0.44, 0.48]);
      crate(39.0, 17.5); crate(32.5, -12.0);
      barrel(41.2, 5.5, 0, [0.76, 0.24, 0.12]); barrel(41.2, 6.4, 0, [0.18, 0.36, 0.62]);
      props.signs.push({ tex: SP.siteA, x: 34.0, y: 2.8, z: -41.96, ry: 0, s: 2.2 });
      props.signs.push({ tex: SP.siteA, x: 43.96, y: 2.6, z: -18.0, ry: -Math.PI / 2, s: 1.6 });

      // ---- 西侧 L 型海关栈桥 & B 一号装卸仓（屋顶与门楣严密对接，零共面重叠） ----
      const pilotHarbor = PILOT_BREAKABLES.harbor;
      const nearHarborLamp = (lx, ly, lz) => pilotHarbor.lamps.some((pl) => Math.hypot(pl.x - lx, pl.y - ly, pl.z - lz) < 1.85);
      solid(-42.0, 4.2, -40.0, -16.0, 4.6, -20.0, 'concrete', { tint: [0.72, 0.70, 0.68] });
      solid(-42.0, 3.8, -20.5, -26.0, 4.2, -20.0, 'darkmetal', { tint: [0.58, 0.60, 0.64] });
      for (let z = -36; z <= -24; z += 6) {
        if (!nearHarborLamp(-34.0, 3.82, z)) lamp(-34.0, 3.82, z);
        if (!nearHarborLamp(-24.0, 3.82, z)) lamp(-24.0, 3.82, z);
      }
      container(-39.0, -37.0, -33.0, -34.4, 2.4, [0.68, 0.22, 0.18]);
      crate(-27.8, -31.5); crate(-27.8, -31.5, 1.2, 1.63);
      crate(-34.8, -24.5); crate(-22.5, -24.5);
      barrel(-40.2, -26.5, 0, [0.76, 0.24, 0.12]);
      props.signs.push({ tex: SP.siteB, x: -41.96, y: 2.8, z: -30.0, ry: Math.PI / 2, s: 2.2 });
      // 西栈桥南翼 + 海关视窗切口 + 叉车通道
      container(-40.2, -15.5, -37.4, -9.0, 2.4, [0.18, 0.34, 0.56]);
      crate(-30.5, -13.5, 1.5);
      crate(-34.2, 4.0); crate(-34.2, 4.0, 1.2, 1.63);
      barrel(-36.5, 22.0, 0, [0.74, 0.52, 0.16]);
      // 海关视窗切口（顶梁 + 半高柜台窗口 + 旁侧通道）
      solid(-26.0, 3.2, -12.0, -12.0, 4.4, -8.0, 'concrete', { tint: [0.78, 0.76, 0.74] });
      if (!nearHarborLamp(-19.0, 2.82, -10.0)) lamp(-19.0, 2.82, -10.0);
      solid(-19.6, 0, -12.0, -18.8, 1.0, -9.6, 'concrete', { tint: [0.76, 0.72, 0.68] });
      // 叉车通道顶棚与吸顶灯
      solid(-26.0, 4.0, 4.0, -12.0, 4.4, 12.0, 'concrete', { tint: [0.74, 0.72, 0.70] });
      if (!nearHarborLamp(-19.0, 3.62, 8.0)) lamp(-19.0, 3.62, 8.0);
      spawnPilotBreakables(pilotHarbor);
      // F03 动态港务门 + F04 码头浅水区（与混凝土硬地严格区分）+ F05 物理易拉罐/路障/油桶
      interactiveDoor({ id: 'harbor_door_b_customs', hinge: [-16.0, 0, -36.8], closedDir: [0, 1], width: 1.65, height: 2.36, mat: 'metal' });
      interactiveDoor({ id: 'harbor_door_forklift', hinge: [-12.0, 0, 6.2], closedDir: [0, 1], width: 1.65, height: 2.36, mat: 'wood' });
      surfaceZone({ id: 'harbor_water_mid', surface: 'water', min: [-8.0, 0, 14.0], max: [-1.0, 0.06, 21.0], waterLevel: 0.04 });
      surfaceZone({ id: 'harbor_water_east', surface: 'water', min: [31.0, 0, -2.0], max: [36.5, 0.06, 5.0], waterLevel: 0.04 });
      microProp({ id: 'harbor_can_1', kind: 'decor', propType: 'can', pos: [4.2, 0, 14.5], color: 0xe63946 });
      microProp({ id: 'harbor_can_2', kind: 'decor', propType: 'can', pos: [4.5, 0, 14.8], color: 0x2a9d8f });
      microProp({ id: 'harbor_cone_1', kind: 'decor', propType: 'cone', pos: [10.0, 0, -14.0] });
      microProp({ id: 'harbor_barricade_1', kind: 'cover', propType: 'barricade', pos: [34.0, 0, 19.0] });
      microProp({ id: 'harbor_drum_1', kind: 'cover', propType: 'barrel', pos: [-5.5, 0, -1.0], color: 0xb91c1c });

      // ---- S 型错位中路货柜场（南偏西/北偏东 + 交错集装箱掩体，中东通道 x ∈ [2, 11.5] 留作靶场长廊） ----
      container(-3.5, 6.0, 13.5, 9.2, 2.7, [0.16, 0.44, 0.48]);
      container(-11.5, -5.5, 1.5, -2.2, 2.7, [0.76, 0.34, 0.14]);
      crate(-9.5, 9.5, 1.5);
      crate(12.2, -2.0, 1.5);
      crate(-3.8, 1.5, 1.4);
      sandbags(-9.5, 19.5, -6.0, 20.2, 0.95);
      sandbags(1.2, -30.5, 4.8, -29.8, 0.95);
      car(-4.5, -39.5, true, [0.24, 0.34, 0.44]);
      car(7.5, 37.5, true, [0.74, 0.22, 0.16]);
      container(-13.5, 35.0, -7.8, 37.6, 2.4, [0.74, 0.52, 0.16]);
      wire(V(0, 4.4, -22), V(14, 4.4, -22), 0.75);
      wire(V(-12, 4.4, 18), V(2, 4.4, 18), 0.75);
      wire(V(30, 4.4, 4), V(42, 4.4, 4), 0.75);

      for (let x = -8.0; x <= 11.5; x += 2.6) for (let z = -42.5; z <= -34.0; z += 2.6) spawns.CT.push(V(x, 0, z));
      for (let x = -15.5; x <= 11.5; x += 3.0) for (let z = 34.0; z <= 42.5; z += 2.8) spawns.T.push(V(x, 0, z));
      wingmanSite = 'A';
      wingmanSpawns = {
        CT: [V(15.5, 0, -38.5), V(15.5, 0, -34.5), V(23.5, 0, -39.5), V(26.5, 0, -38.5)],
        T: [V(36.0, 0, 12.0), V(36.5, 0, 17.5), V(8.0, 0, -2.0), V(10.5, 0, -7.0)],
      };
      wingmanBuyZones = { CT: { min: [12, -43], max: [29, -32] }, T: { min: [4, -10], max: [42, 22] } };

      points = {
        t_spawn: V(-2, 0, 38), ct_spawn: V(2, 0, -38),
        top_mid: V(-4, 0, 20), mid: V(0, 0, 2), xbox: V(-6, 0, 4), mid_doors: V(6, 0, -16), ct_mid: V(6, 0, -26),
        outside_long: V(28, 0, 33), long_doors: V(36, 0, 16), long: V(35, 0, 0), long_corner: V(36, 0, -10.5),
        a_ramp: V(37.5, 0.45, -24.5), a_site: V(33, 0.9, -30), a_short: V(16, 0, -8.5), short: V(10, 0, -8.5), ct_to_a: V(15, 0, -36.5),
        upper_tunnel: V(-32, 0, 30), b_tunnel: V(-32, 0, 4), lower_tunnel: V(-18, 0, 8), b_exit: V(-33.5, 0, -9.5),
        b_site: V(-31, 0, -29), b_plat: V(-38.5, 0, -31), b_doors: V(-14, 0, -36), b_window: V(-15, 0, -10),
      };
      sites = {
        A: { min: [24, -40], max: [42, -21], center: V(33, 0.9, -30) },
        B: { min: [-41, -39], max: [-19, -21], center: V(-31, 0, -29) },
      };
      buyZones = { T: { min: [-18, 31], max: [14, 44] }, CT: { min: [-10, -44], max: [14, -32] } };
      holds = {
        A: [hold(32.0, 0.9, -30.5, 36, 0, -14), hold(29.5, 0.9, -34.5, 16, 0, -36), hold(39.0, 0.9, -34.5, 37, 0, -20), hold(20.5, 1.3, -25.5, 34, 0.9, -28)],
        B: [hold(-39.0, 0, -30.5, -33, 0, -14), hold(-28.0, 0, -36.5, -16, 0, -36), hold(-28.5, 0, -25.5, -34, 0, -14), hold(-36.5, 0, -22.5, -33, 0, -10)],
        mid: [hold(6.0, 0, -24.0, 4.0, 0, 0.0), hold(10.0, 0, -16.0, -2.0, 0, 4.0)],
      };
      routes = {
        A: [['outside_long', 'long_doors', 'long', 'long_corner', 'a_ramp', 'a_site'], ['top_mid', 'mid', 'short', 'a_short', 'a_site']],
        B: [['upper_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'lower_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'mid', 'b_window', 'b_exit', 'b_site']],
      };
      callouts = [
        { name: '海关调度场', x0: -10, x1: 14, z0: -44, z1: -32 },
        { name: '南货运码头', x0: -18, x1: 14, z0: 32, z1: 44 },
        { name: 'A 龙门吊堆场', x0: 23, x1: 44, z0: -42, z1: -14 },
        { name: 'A 龙门高架天桥', x0: 16, x1: 23.5, z0: -33, z1: -10 },
        { name: 'B 一号装卸仓', x0: -42, x1: -16, z0: -40, z1: -20 },
        { name: '西海关栈桥', x0: -42, x1: -26, z0: -20, z1: 24 },
        { name: '海关视窗切口', x0: -26, x1: -12, z0: -12, z1: -8 },
        { name: '东栈桥大道', x0: 30, x1: 42, z0: -14, z1: 36 },
        { name: 'S 型中路货柜场', x0: -12, x1: 14, z0: -32, z1: 32 },
      ];
      rangeAnchor = { pos: [6.5, 0, 3.5], yaw: 0 };
      rangeSpots = [[3.5, 0, -6], [9.5, 0, -10], [4.0, 0, -16], [9.5, 0, -21], [6.5, 0, -27], [8.5, 0, -3]];

    } else {
      // ================================================================
      //  炽沙小镇（SANDSTORM · DUST）
      // ================================================================
      carve(18, 2, 29, 7);    // CT 出生点
      carve(21, 8, 26, 11);   // CT 中路
      carve(23, 12, 24, 13);  // 中门
      carve(22, 14, 25, 29);  // 中路
      carve(20, 30, 27, 37);  // T 中路
      carve(15, 38, 31, 45);  // T 出生点
      carve(31, 34, 44, 39);  // A 大外
      carve(41, 31, 43, 33);  // A 大门
      carve(39, 15, 44, 30);  // A 大道
      carve(33, 3, 44, 14);   // A 包点
      carve(26, 16, 35, 18);  // A 小道
      carve(33, 15, 35, 15);
      carve(30, 4, 32, 7);    // CT → A
      carve(3, 3, 14, 14);    // B 包点
      carve(15, 4, 17, 6);    // B 门
      carve(15, 10, 20, 11);  // B 窗
      carve(6, 38, 14, 42);   // B 外/上洞
      carve(6, 15, 8, 37);    // B 洞
      carve(9, 26, 21, 27);   // 下水道

      floorMat = (c, r) => {
        if (c >= 33 && c <= 44 && r >= 3 && r <= 14) return 'tile';
        if (c >= 3 && c <= 14 && r >= 3 && r <= 14) return 'tile';
        if (c >= 18 && c <= 29 && r >= 2 && r <= 7) return 'concrete';
        if ((c >= 6 && c <= 8 && r >= 20 && r <= 37) || (r >= 26 && r <= 27 && c >= 9 && c <= 21)) return 'concrete';
        return 'sand';
      };

      // A 包点
      solid(26, 0, -42, 42, 1.1, -30, 'sandstone', { top: 'tile', tint: [0.95, 0.9, 0.82] });
      decor(26, 1.1, -30.12, 42, 1.22, -29.92, 'trim', { tint: [0.9, 0.85, 0.78] });
      ramp(36, -30, 42, -26, 0, 1.1, 'z', -1, 'tile');
      stairs(23, -36, 26, -33, 0, 1.1, 'x', 1, 5);
      crate(33.3, -37.8, 1.63, 1.1); crate(33.3, -37.8, 1.2, 2.73);
      crate(38.8, -34.2, 1.63, 1.1);
      crate(41.0, -41.0, 1.63, 1.1);
      crate(21.8, -24.0); crate(28.8, -21.2); crate(28.8, -21.2, 1.2, 1.63);
      barrel(40.9, -22.5, 0, [0.2, 0.32, 0.5]); barrel(41.0, -21.6, 0, [0.2, 0.32, 0.5]);
      sandbags(18.3, -30.6, 21.5, -30.0, 0.95);
      props.signs.push({ tex: SP.siteA, x: 30, y: 2.9, z: -41.98, ry: 0, s: 2.2 });
      props.signs.push({ tex: SP.siteA, x: 27.0, y: 2.0, z: -18.02, ry: Math.PI, s: 1.4 });
      // A 大道 / 大门 / 大外
      container(30.4, -9, 32.84, -3, 2.6, [0.34, 0.5, 0.68]);
      crate(40.3, 9.8); crate(31.3, -15.7);
      barrel(41.4, 3.0); barrel(41.4, 2.15, 0, [0.6, 0.45, 0.15]);
      solid(34, 3.2, 14, 40, 4.8, 20, 'sandstone', { tint: [0.95, 0.9, 0.82] });
      // A 大门左侧升级为 F02 渐进破损木门 (dust_wood_along_left)，右侧配置 F03 动态门 (dust_door_along)
      crate(22.8, 24.8); crate(24.45, 24.8); crate(23.6, 24.8, 1.2, 1.63);
      solid(28, 0, 21, 28.4, 1.1, 25, 'sandstone', { tint: [0.92, 0.86, 0.78] });
      car(36, 26.5, true, [0.72, 0.18, 0.14]);
      // A 小道
      solid(14.8, 0, -16, 15.2, 1.0, -13.6, 'sandstone', { tint: [0.95, 0.9, 0.82] });
      crate(21.3, -11.0); barrel(9, -15.3, 0, [0.25, 0.4, 0.22]);
      // 中路
      crate(-2.2, 9.4);
      barrel(3.3, -6.0); barrel(3.3, -5.15, 0, [0.25, 0.4, 0.22]);
      solid(-2, 3.0, -24, 2, 4.6, -20, 'sandstone', { tint: [0.95, 0.9, 0.82] });
      // 中门左侧升级为 F02 渐进破损木门 (dust_wood_mid_left)，右侧配置 F03 动态旋转门 (dust_door_mid)
      crate(5.8, 22.8); sandbags(-7.5, 26.2, -4.5, 26.8);
      // CT
      sandbags(2.5, -27.3, 5.5, -26.7);
      crate(-4.7, -30.2);
      car(-6, -40.2, true, [0.85, 0.83, 0.78]);
      crate(6.8, -42.2); crate(8.45, -42.2); crate(7.6, -42.2, 1.2, 1.63);
      palm(9.5, -34.5, 7.5); palm(-10.5, -34, 6.5);
      // B 包点
      solid(-42, 0, -42, -32, 0.9, -34, 'sandstone', { top: 'tile', tint: [0.95, 0.9, 0.82] });
      ramp(-32, -40, -29, -36, 0, 0.9, 'x', -1, 'tile');
      car(-24, -37, true, [0.36, 0.42, 0.3]);
      crate(-26.7, -25.7); crate(-26.7, -25.7, 1.2, 1.63);
      crate(-37.7, -38.2, 1.63, 0.9);
      crate(-31.0, -20.2);
      barrel(-41.3, -26, 0, [0.6, 0.45, 0.15]); barrel(-41.3, -25.15);
      solid(-17, 0, -28, -16.6, 1.0, -24, 'sandstone', { tint: [0.95, 0.9, 0.82] });
      solid(-18.07, 0, -40, -17.93, 2.6, -37.4, 'door', { phys: 'wood' });
      props.signs.push({ tex: SP.siteB, x: -41.98, y: 2.8, z: -30, ry: Math.PI / 2, s: 2.2 });
      props.signs.push({ tex: SP.siteB, x: -30.02, y: 2.0, z: -14.5, ry: -Math.PI / 2, s: 1.3 });
      // G10 试点地图（dust）：跳过与可击灭灯具重叠的静态灯具，改由 breakable(visualKind:'lamp') 创建
      const pilotDust = PILOT_BREAKABLES.dust;
      const nearPilotLamp = (lx, ly, lz) => pilotDust.lamps.some((pl) => Math.hypot(pl.x - lx, pl.y - ly, pl.z - lz) < 1.85);
      // B 洞 / 下水道
      solid(-36, 3.2, -12, -30, 3.6, 26, 'beam', { tint: [1, 1, 1] });
      for (let z = -11; z < 26; z += 3.6) { decor(-36, 2.95, z, -30, 3.2, z + 0.24, 'beam', { tint: [0.85, 0.85, 0.85] }); if (z + 1.8 < 25.5 && !nearPilotLamp(-33, 2.75, z + 1.8)) lamp(-33, 2.75, z + 1.8); }
      solid(-30, 3.2, 4, -9, 3.6, 8, 'beam', { tint: [1, 1, 1] });
      for (let x = -29; x < -9; x += 3.6) { decor(x, 2.95, 4, x + 0.24, 3.2, 8, 'beam', { tint: [0.85, 0.85, 0.85] }); if (x + 1.8 < -9.5 && !nearPilotLamp(x + 1.8, 2.75, 6)) lamp(x + 1.8, 2.75, 6); }
      solid(-36, 3.4, 29.5, -25, 3.8, 38, 'beam', { tint: [1, 1, 1] });
      crate(-34.8, 2.8); crate(-21.2, 35.8); barrel(-35.4, 31.4); barrel(-34.6, 31.4, 0, [0.6, 0.45, 0.15]);
      // T 出生点
      solid(2, 0, 36, 7, 3.0, 38.4, 'metal', { tint: [0.4, 0.5, 0.36] });
      solid(7, 0, 36.1, 8.7, 2.3, 38.3, 'paint', { tint: [0.75, 0.7, 0.6] });
      decor(7.05, 1.4, 36.15, 8.75, 2.1, 38.25, 'glass', { tint: [1, 1, 1] });
      for (const x of [3, 5.8, 7.8]) for (const s of [-1, 1]) props.wheels.push({ x, y: 0.42, z: 37.2 + s * 1.18, rotY: 0, r: 0.42 });
      crate(-9.2, 31.8); crate(-7.55, 31.8); crate(-8.4, 31.8, 1.2, 1.63);
      sandbags(-3, 30.0, 1.5, 30.6);
      palm(-15.5, 42.5, 7); palm(13.5, 30.5, 8); palm(-16, 30, 6);
      wire(V(-4, 4.4, -2), V(4, 4.4, 3), 0.7);
      wire(V(-4, 4.4, 4), V(4, 4.4, 6), 0.6);
      wire(V(30, 4.4, 6), V(42, 4.4, 4), 0.85);
      wire(V(14, 4.4, 26), V(14, 4.4, 32), 0.5);
      wire(V(-18, 4.4, 33), V(-6, 4.4, 28), 0.75);
      wire(V(-12, 4.5, -44), V(12, 4.5, -44), 1.1);
      spawnPilotBreakables(pilotDust);
      // F03 动态门（中门右扇、A 大门右扇、B 门右扇，门缝/门楣 >=0.02m）
      interactiveDoor({ id: 'dust_door_mid', hinge: [1.92, 0, -22.0], closedDir: [-1, 0], width: 1.48, height: 2.36, mat: 'wood' });
      interactiveDoor({ id: 'dust_door_along', hinge: [36.68, 0, 17.0], closedDir: [1, 0], width: 1.65, height: 2.36, mat: 'wood' });
      interactiveDoor({ id: 'dust_door_b', hinge: [-18.0, 0, -37.28], closedDir: [0, 1], width: 1.62, height: 2.36, mat: 'wood' });
      // F04 炽沙沙地区域 + F05 轻量物理道具（易拉罐/路障/可击飞油桶）
      surfaceZone({ id: 'dust_sand_mid', surface: 'sand', min: [-4.0, 0, -18.0], max: [4.0, 0.05, 18.0], noVis: true });
      surfaceZone({ id: 'dust_sand_along', surface: 'sand', min: [30.0, 0, -18.0], max: [42.0, 0.05, 12.0], noVis: true });
      microProp({ id: 'dust_can_1', kind: 'decor', propType: 'can', pos: [1.5, 0, 15.0], color: 0xe11d48 });
      microProp({ id: 'dust_can_2', kind: 'decor', propType: 'can', pos: [1.8, 0, 15.3], color: 0x0284c7 });
      microProp({ id: 'dust_cone_1', kind: 'decor', propType: 'cone', pos: [31.0, 0, 11.5] });
      microProp({ id: 'dust_barricade_1', kind: 'cover', propType: 'barricade', pos: [35.0, 0, -10.5] });
      microProp({ id: 'dust_drum_1', kind: 'cover', propType: 'barrel', pos: [-2.4, 0, -8.5], color: 0x991b1b });

      for (let x = -13; x <= 11; x += 3) for (let z = 33; z <= 42; z += 3) spawns.T.push(V(x, 0, z));
      for (let x = -10; x <= 10; x += 2.5) for (let z = -42.5; z <= -34; z += 2.6) spawns.CT.push(V(x, 0, z));
      wingmanSite = 'A';
      wingmanSpawns = {
        CT: [V(14.0, 0, -37.5), V(14.0, 0, -34.5), V(21.0, 0, -39.5), V(23.5, 0, -37.5)],
        T: [V(36.0, 0, 12.0), V(38.0, 0, 17.5), V(2.0, 0, 4.0), V(2.0, 0, -2.0)],
      };
      wingmanBuyZones = { CT: { min: [8, -44], max: [26, -32] }, T: { min: [-2, -6], max: [42, 22] } };

      points = {
        t_spawn: V(0, 0, 38), ct_spawn: V(0, 0, -38),
        top_mid: V(0, 0, 20), mid: V(0, 0, 0), xbox: V(-1, 0, 12), mid_doors: V(1, 0, -22), ct_mid: V(0, 0, -28),
        outside_long: V(25, 0, 27), long_doors: V(38, 0, 17), long: V(36, 0, 0), long_corner: V(36, 0, -13),
        a_ramp: V(39, 0.55, -28), a_site: V(32, 1.1, -35), a_short: V(21, 0, -14), short: V(12, 0, -13), ct_to_a: V(13.5, 0, -36),
        upper_tunnel: V(-27, 0, 33), b_tunnel: V(-33, 0, 0), lower_tunnel: V(-18, 0, 6), b_exit: V(-33, 0, -14),
        b_site: V(-28, 0, -30), b_plat: V(-38, 0.9, -36), b_doors: V(-14.5, 0, -37.5), b_window: V(-12, 0, -26),
      };
      sites = {
        A: { min: [24, -42], max: [42, -24], center: V(33, 1.1, -35) },
        B: { min: [-42, -42], max: [-24, -24], center: V(-30, 0, -32) },
      };
      buyZones = { T: { min: [-18, 28], max: [16, 44] }, CT: { min: [-12, -44], max: [12, -32] } };
      holds = {
        A: [hold(34, 1.1, -33, 36, 0, -12), hold(27, 1.1, -40, 21, 0, -15), hold(40, 1.1, -38, 38, 0, -24), hold(27.5, 1.1, -31.5, 14, 0, -36)],
        B: [hold(-37, 0.9, -36, -33, 0, -16), hold(-26.5, 0, -31.5, -33, 0, -18), hold(-28, 0, -41, -20, 0, -26), hold(-34.5, 0, -26.5, -33, 0, -16)],
        mid: [hold(0, 0, -29, 0, 0, 0), hold(3, 0, -29.5, -1, 0, -10)],
      };
      routes = {
        A: [['outside_long', 'long_doors', 'long', 'long_corner', 'a_ramp', 'a_site'], ['top_mid', 'mid', 'short', 'a_short', 'a_site']],
        B: [['upper_tunnel', 'b_tunnel', 'b_exit', 'b_site'], ['top_mid', 'lower_tunnel', 'b_tunnel', 'b_exit', 'b_site']],
      };
      callouts = [
        { name: 'CT 出生点', x0: -12, x1: 12, z0: -46, z1: -32 },
        { name: 'T 出生点', x0: -18, x1: 16, z0: 28, z1: 46 },
        { name: 'A 包点', x0: 22, x1: 44, z0: -44, z1: -20 },
        { name: 'B 包点', x0: -44, x1: -22, z0: -44, z1: -20 },
        { name: 'A 大道', x0: 28, x1: 44, z0: -20, z1: 32 },
        { name: 'B 洞', x0: -38, x1: -28, z0: -20, z1: 36 },
        { name: '下水道', x0: -28, x1: -6, z0: 2, z1: 10 },
        { name: 'A 小道', x0: 6, x1: 28, z0: -18, z1: -10 },
        { name: '中路', x0: -8, x1: 8, z0: -32, z1: 28 },
      ];
    }

    // ---------------- 建筑（贪心合并同风格格子；运输船为远洋货轮，跳过建筑群） ----------------
    const H = (s) => Tex.hash2(s[0], s[1], s[2]);
    const keyOf = (c, r) => {
      if (c <= 1 || r <= 1 || c >= N - 2 || r >= N - 2) return 1000;
      const bx = Math.floor(c / 4), bz = Math.floor(r / 4);
      const st = Math.floor(H([bx, bz, 3]) * STYLES.length);
      const hh = Math.round(H([bx, bz, 9]) * 8);
      return st * 100 + hh;
    };
    const visited = new Uint8Array(N * N);
    const bldgGrid = new Array(N * N);
    const buildings = [];
    if (mapId !== 'ship' && !skipAutoBuildings) {
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        if (!isSolid(c, r) || visited[r * N + c]) continue;
        const k = keyOf(c, r);
        let w = 1;
        while (c + w < N && isSolid(c + w, r) && !visited[r * N + c + w] && keyOf(c + w, r) === k) w++;
        let h = 1;
        outer: while (r + h < N) {
          for (let i = 0; i < w; i++) if (!isSolid(c + i, r + h) || visited[(r + h) * N + c + i] || keyOf(c + i, r + h) !== k) break outer;
          h++;
        }
        const border = k === 1000;
        const style = border ? borderStyle : STYLES[Math.floor(k / 100)];
        const height = border ? borderH : 4.6 + (k % 100) * 0.5;
        const b = { c0: c, r0: r, c1: c + w - 1, r1: r + h - 1, x0: cx0(c), z0: cx0(r), x1: cx0(c + w), z1: cx0(r + h), height, style, border };
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
          visited[(r + j) * N + c + i] = 1;
          bldgGrid[(r + j) * N + c + i] = b;
        }
        buildings.push(b);
        solid(b.x0, 0, b.z0, b.x1, height, b.z1, style.mat, {
          tint: style.tint,
          top: style.mat === 'plaster' ? 'concrete' : undefined,
          topNoAO: true,
        });
      }
    }

    // ---------------- 地面（按材质合并；先完成所有碰撞体并构建 world 网格，供立面细节剔除埋入构件） ----------------
    if (!skipAutoFloor) {
      const fv = new Uint8Array(N * N);
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        if (isSolid(c, r) || fv[r * N + c]) continue;
        const m = floorMat(c, r);
        let w = 1; while (c + w < N && !isSolid(c + w, r) && !fv[r * N + c + w] && floorMat(c + w, r) === m) w++;
        let h = 1;
        outer2: while (r + h < N) { for (let i = 0; i < w; i++) if (isSolid(c + i, r + h) || fv[(r + h) * N + c + i] || floorMat(c + i, r + h) !== m) break outer2; h++; }
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) fv[(r + j) * N + c + i] = 1;
        solid(cx0(c), -1, cx0(r), cx0(c + w), 0, cx0(r + h), m, { faces: ['py'], cull: false, noShadow: true });
      }
    }

    world.build();

    // 建筑立面细节：防内角重叠踢脚/檐口、凹陷式三段门框/窗框、屋顶女儿墙与防埋入裁剪
    const bldgAt = (c, r) => (c >= 0 && r >= 0 && c < N && r < N ? bldgGrid[r * N + c] : null);
    const hasTrim = (bb) => !!(bb && !(windowStyle === 'mars' && bb.style.mat === 'mars_rock'));
    const neighborOverlapDepth = (nb, y0, y1) => {
      if (!hasTrim(nb)) return 0;
      let d = 0;
      if (0 < y1 - 1e-4 && 0.42 > y0 + 1e-4) d = Math.max(d, 0.07);
      if (nb.height - 0.50 < y1 - 1e-4 && nb.height - 0.42 > y0 + 1e-4) d = Math.max(d, 0.07);
      if (nb.height - 0.28 < y1 - 1e-4 && nb.height > y0 + 1e-4) d = Math.max(d, 0.16);
      return d;
    };
    const subtractIntervals = (u0, u1, cuts) => {
      let segs = [[u0, u1]];
      for (const [a0, a1] of cuts) {
        if (a1 <= u0 + 1e-4 || a0 >= u1 - 1e-4) continue;
        const next = [];
        for (const [s0, s1] of segs) {
          if (a1 <= s0 + 1e-4 || a0 >= s1 - 1e-4) { next.push([s0, s1]); continue; }
          if (a0 > s0 + 0.04) next.push([s0, a0]);
          if (a1 < s1 - 0.04) next.push([a1, s1]);
        }
        segs = next;
        if (!segs.length) break;
      }
      return segs;
    };
    const rng = (a, b2, c) => Tex.hash2(a * 7 + 13, b2 * 11 + 5, c);
    for (const b of buildings) {
      if (!hasTrim(b)) continue;
      const sides = [
        { f: 'nz', fixed: b.z0, along: 'x', a0: b.c0, a1: b.c1, out: (i) => [i, b.r0 - 1] },
        { f: 'pz', fixed: b.z1, along: 'x', a0: b.c0, a1: b.c1, out: (i) => [i, b.r1 + 1] },
        { f: 'nx', fixed: b.x0, along: 'z', a0: b.r0, a1: b.r1, out: (i) => [b.c0 - 1, i] },
        { f: 'px', fixed: b.x1, along: 'z', a0: b.r0, a1: b.r1, out: (i) => [b.c1 + 1, i] },
      ];
      const trimMat = windowStyle === 'arctic' ? 'concrete' : (windowStyle === 'industrial' || windowStyle === 'mars') ? 'darkmetal' : 'trim';
      const trimTint = windowStyle === 'arctic'
        ? [0.56, 0.66, 0.78]
        : windowStyle === 'mars'
          ? [0.78, 0.80, 0.84]
          : [b.style.tint[0] * 0.92, b.style.tint[1] * 0.9, b.style.tint[2] * 0.88];
      const sillTint = [trimTint[0] * 0.84, trimTint[1] * 0.84, trimTint[2] * 0.84];
      const doorMat = windowStyle === 'mediterranean' ? 'door' : 'darkmetal';
      const doorTint = windowStyle === 'mediterranean' ? [1, 1, 1] : [0.68, 0.73, 0.79];

      for (const s of sides) {
        const sign = (s.f === 'nz' || s.f === 'nx') ? -1 : 1;
        let i = s.a0;
        while (i <= s.a1) {
          const [oc, orr] = s.out(i);
          if (isSolid(oc, orr)) { i++; continue; }
          let j = i;
          while (j + 1 <= s.a1) { const [c2, r2] = s.out(j + 1); if (isSolid(c2, r2)) break; j++; }
          const p0 = cx0(i), p1 = cx0(j + 1);

          const facadeWorldCuts = (u0, u1, y0, y1, d0, d1) => {
            const vA = Math.min(s.fixed + sign * d0, s.fixed + sign * d1);
            const vB = Math.max(s.fixed + sign * d0, s.fixed + sign * d1);
            const eps = 0.004;
            const list = s.along === 'x'
              ? world.query(u0 + eps, y0 + eps, vA + eps, u1 - eps, y1 - eps, vB - eps)
              : world.query(vA + eps, y0 + eps, u0 + eps, vB - eps, y1 - eps, u1 - eps);
            const cuts = [];
            for (const wb of list) {
              if (wb.maxY <= y0 + eps || wb.minY >= y1 - eps) continue;
              if (s.along === 'x') {
                if (wb.maxZ <= vA + eps || wb.minZ >= vB - eps) continue;
                if (wb.maxX <= u0 + eps || wb.minX >= u1 - eps) continue;
                cuts.push([wb.minX, wb.maxX]);
              } else {
                if (wb.maxX <= vA + eps || wb.minX >= vB - eps) continue;
                if (wb.maxZ <= u0 + eps || wb.minZ >= u1 - eps) continue;
                cuts.push([wb.minZ, wb.maxZ]);
              }
            }
            return cuts;
          };
          const facadeBlocked = (u0, u1, y0, y1, d0, d1) => facadeWorldCuts(u0, u1, y0, y1, d0, d1).length > 0;
          const box = (u0, u1, y0, y1, d0, d1, mat, tint, extra) => {
            const opt = extra ? Object.assign({ tint }, extra) : { tint };
            if (s.along === 'x') decor(u0, y0, s.fixed + sign * d0, u1, y1, s.fixed + sign * d1, mat, opt);
            else decor(s.fixed + sign * d0, y0, u0, s.fixed + sign * d1, y1, u1, mat, opt);
          };

          // 先布置门、窗与空调外机，并记录门洞区间以便踢脚线干净让开
          const doorCuts = [];
          for (let k = i; k <= j; k++) {
            const c0 = cx0(k) + 0.5, c1 = cx0(k) + 1.5;
            const rr = rng(k, s.f.charCodeAt(1) + b.c0 * 3 + b.r0, 1);
            const rows = [];
            if (b.height >= 4.6) rows.push(2.7);
            if (b.height >= 7.2) rows.push(5.2);
            let hasWin27 = false;
            for (const wy of rows) {
              if (rng(k, wy * 10 + b.c0, 2) < 0.42) {
                if (facadeBlocked(c0 - 0.12, c1 + 0.12, wy - 0.14, wy + 1.38, 0.0, 0.14)) continue;
                if (wy === 2.7) hasWin27 = true;
                const shutter = windowStyle === 'mediterranean' && rng(k, wy, 3) < 0.5;
                // 窗台 + 三段凹陷窗框 + 凹陷玻璃/百叶（零共面重叠，清晰层次）
                box(c0 - 0.12, c1 + 0.12, wy - 0.14, wy - 0.02, 0, 0.14, trimMat, sillTint);
                box(c0 - 0.08, c0, wy - 0.02, wy + 1.28, 0, 0.08, trimMat, trimTint);
                box(c1, c1 + 0.08, wy - 0.02, wy + 1.28, 0, 0.08, trimMat, trimTint);
                box(c0 - 0.10, c1 + 0.10, wy + 1.28, wy + 1.38, 0, 0.09, trimMat, trimTint);
                box(c0, c1, wy - 0.02, wy + 1.28, 0, shutter ? 0.05 : 0.035, shutter ? 'door' : 'glass', [1, 1, 1]);
              }
            }
            if (rr < 0.13 && j - i >= 1) {
              if (!facadeBlocked(c0 - 0.12, c1 + 0.12, 0.02, 2.38, 0.0, 0.12)) {
                // 三段门框（左框、右框、门楣）+ 门槛 + 凹陷可见门板 + 门把手
                box(c0 - 0.10, c1 + 0.10, 0, 0.05, 0, 0.09, trimMat, sillTint);
                box(c0 - 0.10, c0, 0.05, 2.25, 0, 0.08, trimMat, trimTint);
                box(c1, c1 + 0.10, 0.05, 2.25, 0, 0.08, trimMat, trimTint);
                box(c0 - 0.12, c1 + 0.12, 2.25, 2.38, 0, 0.10, trimMat, trimTint);
                box(c0, c1, 0.05, 2.25, 0, 0.04, doorMat, doorTint);
                box(c1 - 0.17, c1 - 0.07, 1.02, 1.07, 0.04, 0.075, 'darkmetal', [0.86, 0.80, 0.64]);
                doorCuts.push([c0 - 0.10, c1 + 0.10]);
              }
            } else if (rr > 0.9 && b.height > 5 && !hasWin27) {
              if (!facadeBlocked(c0 + 0.08, c1 - 0.08, 3.58, 4.22, 0.0, 0.36)) {
                box(c0 + 0.1, c1 - 0.1, 3.6, 4.2, 0, 0.35, 'darkmetal', [0.9, 0.9, 0.88]);
              }
            }
          }

          // 水平线脚：内角避让垂直墙线脚 + 精确避开门洞与实心平台/顶棚
          const emitStrip = (y0, y1, depth, mat, tint, extraCuts) => {
            let u0 = p0, u1 = p1;
            if (s.along === 'z') {
              const nbStart = bldgAt(oc, i - 1);
              const nbEnd = bldgAt(oc, j + 1);
              u0 += neighborOverlapDepth(nbStart, y0, y1);
              u1 -= neighborOverlapDepth(nbEnd, y0, y1);
            }
            if (u1 - u0 < 0.08) return;
            const cuts = facadeWorldCuts(u0, u1, y0, y1, 0, depth);
            if (extraCuts) for (const c of extraCuts) cuts.push(c);
            for (const [s0, s1] of subtractIntervals(u0, u1, cuts)) {
              if (s.along === 'x') decor(s0, y0, s.fixed, s1, y1, s.fixed + sign * depth, mat, { tint });
              else decor(s.fixed, y0, s0, s.fixed + sign * depth, y1, s1, mat, { tint });
            }
          };
          emitStrip(0, 0.42, 0.07, trimMat, [trimTint[0] * 0.8, trimTint[1] * 0.8, trimTint[2] * 0.8], doorCuts);
          emitStrip(b.height - 0.28, b.height, 0.16, trimMat, trimTint);
          emitStrip(b.height - 0.5, b.height - 0.42, 0.07, trimMat, trimTint);

          // CS2 风格屋顶内退女儿墙（沿建筑临空边缘筑起 0.30m 压顶墙，内角精确错开，底面跳过无共面）
          const pt = 0.32, ph = 0.30;
          let pu0 = p0, pu1 = p1;
          if (s.along === 'z') {
            const col = s.f === 'nx' ? b.c0 : b.c1;
            if (i === b.r0 && !isSolid(col, b.r0 - 1)) pu0 += pt;
            if (j === b.r1 && !isSolid(col, b.r1 + 1)) pu1 -= pt;
          }
          if (pu1 - pu0 >= 0.12) {
            if (s.along === 'x') {
              decor(pu0, b.height, s.fixed, pu1, b.height + ph, s.fixed - sign * pt, trimMat, { tint: trimTint, skipBottom: true, topNoAO: true });
            } else {
              decor(s.fixed, b.height, pu0, s.fixed - sign * pt, b.height + ph, pu1, trimMat, { tint: trimTint, skipBottom: true, topNoAO: true });
            }
          }
          i = j + 1;
        }
      }
    }

    // ---------------- 远景建筑轮廓（CS2 风格下沉屋顶 + 中空女儿墙压顶，彻底消除屋顶共面闪烁） ----------------
    const skyline = [];
    if (mapId !== 'ship' && !skipSkyline) {
      const skyBoxes = [];
      const skyCapMat = mapId === 'frost' ? 'metal' : (mapId === 'mars' || mapId === 'harbor') ? 'darkmetal' : 'trim';
      const skyRoofMat = mapId === 'mars' ? 'mars_panel' : mapId === 'harbor' ? 'asphalt' : 'concrete';
      for (let i = 0; i < 64; i++) {
        const a = i / 64 * Math.PI * 2 + Math.random() * 0.05;
        let r = 60 + Math.random() * 26;
        const w = 6 + Math.random() * 10, d = 6 + Math.random() * 10, h = 9 + Math.random() * 14;
        // 严禁侵入可玩地图 [-48, 48] 围墙范围，若与已有远景楼重叠则向外层退让形成双层天际线
        let x = 0, z = 0, x0 = 0, x1 = 0, z0 = 0, z1 = 0, placed = false;
        for (let attempt = 0; attempt < 4; attempt++) {
          x = Math.cos(a) * r; z = Math.sin(a) * r;
          x0 = x - w * 0.5; x1 = x + w * 0.5; z0 = z - d * 0.5; z1 = z + d * 0.5;
          const insidePlayable = Math.abs(x) < 49.5 + w * 0.5 && Math.abs(z) < 49.5 + d * 0.5;
          let overlaps = insidePlayable;
          if (!overlaps) {
            for (const sb of skyBoxes) {
              if (x0 - 0.5 < sb.x1 && x1 + 0.5 > sb.x0 && z0 - 0.5 < sb.z1 && z1 + 0.5 > sb.z0) { overlaps = true; break; }
            }
          }
          if (!overlaps) { placed = true; break; }
          r += 14 + Math.random() * 6;
        }
        if (!placed) continue;
        skyBoxes.push({ x0, x1, z0, z1 });

        const st = STYLES[i % STYLES.length];
        const parapetH = 0.52, parapetT = 0.45, ov = 0.14;
        const deckY = h - parapetH;
        const capTint = (mapId === 'mars' || mapId === 'harbor')
          ? [0.78, 0.80, 0.84]
          : [st.tint[0] * 0.92, st.tint[1] * 0.90, st.tint[2] * 0.88];
        const roofTint = [st.tint[0] * 0.72, st.tint[1] * 0.72, st.tint[2] * 0.70];

        // 主塔体（顶面跳过，彻底消除与压顶的共面重叠）
        decor(x0, 0, z0, x1, deckY, z1, st.mat, { tint: st.tint, ao: false, cull: false, skipTop: true, noShadow: true });
        // 下沉式平屋顶（严格位于女儿墙内圈，仅生成顶面）
        decor(x0 + parapetT, deckY - 0.1, z0 + parapetT, x1 - parapetT, deckY, z1 - parapetT, skyRoofMat, {
          tint: roofTint, faces: ['py'], ao: false, cull: false, noShadow: true,
        });
        // 四边中空女儿墙 + 微挑檐压顶（四角严格分离无内缝、无共面）
        decor(x0 - ov, deckY, z0 - ov, x1 + ov, h, z0 + parapetT, skyCapMat, { tint: capTint, ao: false, cull: false, noShadow: true });
        decor(x0 - ov, deckY, z1 - parapetT, x1 + ov, h, z1 + ov, skyCapMat, { tint: capTint, ao: false, cull: false, noShadow: true });
        decor(x0 - ov, deckY, z0 + parapetT, x0 + parapetT, h, z1 - parapetT, skyCapMat, {
          tint: capTint, faces: ['px', 'nx', 'py', 'ny'], ao: false, cull: false, noShadow: true,
        });
        decor(x1 - parapetT, deckY, z0 + parapetT, x1 + ov, h, z1 - parapetT, skyCapMat, {
          tint: capTint, faces: ['px', 'nx', 'py', 'ny'], ao: false, cull: false, noShadow: true,
        });
        // 较大楼顶增设低矮机房/空调体块（增强 CS2 天际线层次，底面跳过无共面）
        if (w > 9.5 && d > 9.5 && (i % 3 !== 0)) {
          const pw = Math.min(w * 0.34, 3.6), pd = Math.min(d * 0.34, 3.2), ph = 1.2 + (i % 3) * 0.45;
          const ox = (i % 2 === 0 ? -1 : 1) * (w * 0.14), oz = (i % 4 < 2 ? -1 : 1) * (d * 0.14);
          decor(x + ox - pw * 0.5, deckY, z + oz - pd * 0.5, x + ox + pw * 0.5, deckY + ph, z + oz + pd * 0.5, skyCapMat, {
            tint: [capTint[0] * 0.86, capTint[1] * 0.86, capTint[2] * 0.88], skipBottom: true, ao: false, cull: false, noShadow: true,
          });
        }
        skyline.push({ x, z, h });
      }
    }

    progress && progress(0.55, '烘焙环境光遮蔽');

    // ================= 几何生成 =================
    const batches = {};
    const batch = (matKey, noShadow) => {
      const bk = noShadow ? (matKey + '__ns') : matKey;
      return batches[bk] || (batches[bk] = { matKey, noShadow: !!noShadow, pos: [], nrm: [], uv: [], col: [], aoF: [], idx: [], n: 0 });
    };
    const splits = (len, step) => { const n = Math.max(1, Math.ceil(len / step - 1e-6)); const s = []; for (let i = 0; i <= n; i++) s.push(len * i / n); return s; };
    const wallSplits = (dv) => { const s = [0]; for (const h of [0.3, 0.8, 1.6, 2.6, 3.8, 5.2, 6.8, 8.5]) if (h < dv - 0.05) s.push(h); s.push(dv); return s; };

    function addFace(key, o, f, du, dv, opt) {
      const B = batch(key, opt.noShadow);
      const us = splits(du, opt.stepU || 1.0);
      const vs = f.vert ? wallSplits(dv) : splits(dv, opt.stepV || 1.0);
      const vmap = new Map();
      const tint = opt.tint || [1, 1, 1];
      const getV = (i, j) => {
        const k = i * 4096 + j; let id = vmap.get(k); if (id !== undefined) return id;
        const u = us[i], v = vs[j];
        const x = o[0] + f.u[0] * u + f.v[0] * v, y = o[1] + f.u[1] * u + f.v[1] * v, z = o[2] + f.u[2] * u + f.v[2] * v;
        id = B.n++;
        B.pos.push(x, y, z); B.nrm.push(f.n[0], f.n[1], f.n[2]);
        if (FACEUV[key]) B.uv.push(u / du, v / dv);
        else { const s = TEXS[key] || 2; B.uv.push((x * f.u[0] + y * f.u[1] + z * f.u[2]) / s, (x * f.v[0] + y * f.v[1] + z * f.v[2]) / s); }
        B.col.push(tint[0], tint[1], tint[2]);
        B.aoF.push(opt.ao === false ? 0 : 1);
        vmap.set(k, id); return id;
      };
      for (let i = 0; i < us.length - 1; i++) for (let j = 0; j < vs.length - 1; j++) {
        if (opt.cull !== false) {
          const uc = (us[i] + us[i + 1]) / 2, vc = (vs[j] + vs[j + 1]) / 2;
          const px = o[0] + f.u[0] * uc + f.v[0] * vc + f.n[0] * 0.02;
          const py = o[1] + f.u[1] * uc + f.v[1] * vc + f.n[1] * 0.02;
          const pz = o[2] + f.u[2] * uc + f.v[2] * vc + f.n[2] * 0.02;
          if (world.pointSolid(px, py, pz, true)) continue;
        }
        const a = getV(i, j), b2 = getV(i + 1, j), c = getV(i + 1, j + 1), d = getV(i, j + 1);
        B.idx.push(a, b2, c, a, c, d);
      }
    }
    function addTri(key, p0, p1, p2, tint) {
      const B = batch(key, false);
      const e1 = _v1.subVectors(p1, p0), e2 = _v2.subVectors(p2, p0);
      const n = _v3.crossVectors(e1, e2).normalize();
      const s = TEXS[key] || 2;
      const ax = Math.abs(n.x) > 0.5;
      for (const p of [p0, p1, p2]) {
        B.pos.push(p.x, p.y, p.z); B.nrm.push(n.x, n.y, n.z);
        B.uv.push((ax ? p.z : p.x) / s, p.y / s);
        B.col.push(tint[0], tint[1], tint[2]); B.aoF.push(1);
        B.idx.push(B.n++);
      }
    }

    for (const v of vis) {
      for (const fk of FACE_KEYS) {
        if (v.faces && !v.faces.includes(fk)) continue;
        if (fk === 'py' && v.skipTop) continue;
        if (fk === 'ny' && ((v.y0 < 0.05 && !v.keepBottom) || v.skipBottom)) continue;
        const f = FACES[fk];
        const key = (fk === 'py' && v.top) ? v.top : v.mat;
        const mn = [v.x0, v.y0, v.z0], mx = [v.x1, v.y1, v.z1], o = [0, 0, 0];
        for (let a = 0; a < 3; a++) {
          if (f.n[a] !== 0) o[a] = f.n[a] > 0 ? mx[a] : mn[a];
          else if (f.u[a] !== 0) o[a] = f.u[a] > 0 ? mn[a] : mx[a];
          else o[a] = f.v[a] > 0 ? mn[a] : mx[a];
        }
        const ua = f.u.findIndex((x) => x !== 0), va = f.v.findIndex((x) => x !== 0);
        const du = mx[ua] - mn[ua], dv = mx[va] - mn[va];
        if (du < 1e-3 || dv < 1e-3) continue;
        const noAO = v.ao === false || (fk === 'py' && v.topNoAO);
        const isGroundFace = fk === 'py' && v.y1 <= 0.01;
        addFace(key, o, f, du, dv, { tint: v.tint, ao: !noAO, cull: v.cull, noShadow: !!v.noShadow || isGroundFace || key === 'ship_floor', stepU: noAO ? 8 : 1.0, stepV: noAO ? 8 : 1.0 });
      }
    }
    const rampSideMat = mapId === 'dust' ? 'sandstone' : mapId === 'mars' ? 'mars_panel' : mapId === 'ship' ? 'ship_deck' : 'concrete';
    for (const r of props.ramps) {
      const tint = mapId === 'frost' ? [0.88, 0.92, 0.98] : mapId === 'mars' ? [0.92, 0.88, 0.84] : mapId === 'ship' ? [0.76, 0.80, 0.86] : [0.95, 0.92, 0.86];
      let o, u, vdir, du, dv;
      if (r.axis === 'z') {
        const zl = r.rising > 0 ? r.z0 : r.z1, zh = r.rising > 0 ? r.z1 : r.z0;
        const dz = zh - zl, dy = r.y1 - r.y0, L = Math.hypot(dz, dy);
        vdir = [0, dy / L, dz / L];
        u = [-Math.sign(dz) * -1 * 1, 0, 0];
        const cr = [u[1] * vdir[2] - u[2] * vdir[1], u[2] * vdir[0] - u[0] * vdir[2], u[0] * vdir[1] - u[1] * vdir[0]];
        if (cr[1] < 0) u = [-u[0], 0, 0];
        o = [u[0] > 0 ? r.x0 : r.x1, r.y0, zl]; du = r.x1 - r.x0; dv = L;
        const n = [u[1] * vdir[2] - u[2] * vdir[1], u[2] * vdir[0] - u[0] * vdir[2], u[0] * vdir[1] - u[1] * vdir[0]];
        addFace(r.mat, o, { n, u, v: vdir }, du, dv, { tint, cull: true });
        const yb = r.yBase != null ? r.yBase : 0;
        for (const x of [r.x0, r.x1]) {
          const a = new THREE.Vector3(x, r.y0, zl), b2 = new THREE.Vector3(x, r.y1, zh), c = new THREE.Vector3(x, yb, zh);
          if ((x === r.x0) === (dz > 0)) addTri(rampSideMat, a, c, b2, tint); else addTri(rampSideMat, a, b2, c, tint);
        }
      } else {
        const xl = r.rising > 0 ? r.x0 : r.x1, xh = r.rising > 0 ? r.x1 : r.x0;
        const dx = xh - xl, dy = r.y1 - r.y0, L = Math.hypot(dx, dy);
        vdir = [dx / L, dy / L, 0];
        u = [0, 0, 1];
        let n = [u[1] * vdir[2] - u[2] * vdir[1], u[2] * vdir[0] - u[0] * vdir[2], u[0] * vdir[1] - u[1] * vdir[0]];
        if (n[1] < 0) { u = [0, 0, -1]; n = [-n[0], -n[1], -n[2]]; }
        o = [xl, r.y0, u[2] > 0 ? r.z0 : r.z1]; du = r.z1 - r.z0; dv = L;
        addFace(r.mat, o, { n, u, v: vdir }, du, dv, { tint, cull: true });
        const yb = r.yBase != null ? r.yBase : 0;
        for (const z of [r.z0, r.z1]) {
          const a = new THREE.Vector3(xl, r.y0, z), b2 = new THREE.Vector3(xh, r.y1, z), c = new THREE.Vector3(xh, yb, z);
          if ((z === r.z0) === (dx > 0)) addTri(rampSideMat, a, b2, c, tint); else addTri(rampSideMat, a, c, b2, tint);
        }
      }
    }

    // ---------------- 顶点 AO 烘焙 ----------------
    const K = 16, R = 4.0, samples = [];
    for (let i = 0; i < K; i++) { const r = Math.sqrt((i + 0.5) / K), ph = i * 2.399963; samples.push([r * Math.cos(ph), r * Math.sin(ph), Math.sqrt(1 - r * r)]); }
    const hit = {}, cache = new Map();
    const T1 = new THREE.Vector3(), B1 = new THREE.Vector3(), Nn = new THREE.Vector3();
    function aoAt(px, py, pz, nx, ny, nz) {
      const key = Math.round(px * 40) + ',' + Math.round(py * 40) + ',' + Math.round(pz * 40) + ',' + Math.round(nx * 4) + Math.round(ny * 4) + Math.round(nz * 4);
      const c = cache.get(key); if (c !== undefined) return c;
      Nn.set(nx, ny, nz);
      if (Math.abs(ny) < 0.9) T1.crossVectors(UP, Nn).normalize(); else T1.set(1, 0, 0).cross(Nn).normalize();
      B1.crossVectors(Nn, T1);
      const ox = px + nx * 0.04, oy = py + ny * 0.04, oz = pz + nz * 0.04;
      let occ = 0;
      for (const s of samples) {
        const dx = T1.x * s[0] + B1.x * s[1] + nx * s[2], dy = T1.y * s[0] + B1.y * s[1] + ny * s[2], dz = T1.z * s[0] + B1.z * s[1] + nz * s[2];
        const h = world.raycast(ox, oy, oz, dx, dy, dz, R, hit, true);
        if (h) occ += 1 - h.t / R;
      }
      const a = clamp(1 - (occ / K) * 1.38, 0.14, 1);
      cache.set(key, a);
      return a;
    }

    const group = new THREE.Group(); group.name = 'map_' + mapId;
    let totalV = 0;
    for (const bk in batches) {
      const B = batches[bk];
      if (!B.idx.length) continue;
      const k = B.matKey;
      const ao = new Float32Array(B.n);
      for (let i = 0; i < B.n; i++) ao[i] = B.aoF[i] ? aoAt(B.pos[i * 3], B.pos[i * 3 + 1], B.pos[i * 3 + 2], B.nrm[i * 3], B.nrm[i * 3 + 1], B.nrm[i * 3 + 2]) : 1;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(B.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(B.nrm, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(B.uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(B.col, 3));
      g.setAttribute('ao', new THREE.BufferAttribute(ao, 1));
      g.setIndex(B.n > 65535 ? new THREE.Uint32BufferAttribute(B.idx, 1) : new THREE.Uint16BufferAttribute(B.idx, 1));
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, M[k] || M.concrete);
      mesh.castShadow = !B.noShadow && k !== 'sand' && k !== 'snow' && k !== 'mars_sand' && k !== 'asphalt' && k !== 'ship_floor' && k !== 'glass' && k !== 'lamp';
      mesh.receiveShadow = true;
      mesh.name = 'batch_' + bk;
      group.add(mesh);
      totalV += B.n;
    }
    group.add(extraGroup);
    scene.add(group);
    progress && progress(0.7, '布置道具');

    // ---------------- 独立道具网格（按地图需要惰性创建贴图材质，避免绕过 ensureForMap） ----------------
    const P = {
      barrel: trackMat(new THREE.MeshStandardMaterial({ map: T.metal.map, normalMap: T.metal.normalMap, roughnessMap: T.metal.roughnessMap, metalness: 0.45, roughness: 1, envMapIntensity: 0.8 })),
      rubber: trackMat(new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92 })),
      rim: trackMat(new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.4, metalness: 0.8 })),
      bark: props.palms.length ? trackMat(new THREE.MeshStandardMaterial({ map: T.beam.map, normalMap: T.beam.normalMap, color: 0xd2b896, roughness: 0.95 })) : null,
      leaf: props.palms.length ? trackMat(new THREE.MeshStandardMaterial({ map: SP.leaf, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.75, color: 0xd8e0b0 })) : null,
      wire: trackMat(new THREE.MeshStandardMaterial({ color: 0x0e0e0e, roughness: 0.6 })),
      glow: trackMat(new THREE.MeshBasicMaterial({ color: mapId === 'mars' ? new THREE.Color(2.2, 4.6, 5.4) : mapId === 'frost' ? new THREE.Color(2.6, 4.2, 5.2) : mapId === 'ship' ? new THREE.Color(4.5, 4.9, 5.4) : mapId === 'harbor' ? new THREE.Color(5, 3.2, 1.8) : new THREE.Color(5, 3.9, 2.4) })),
      rock: null,
    };
    if (mapId !== 'ship' && !skipMountains) {
      const rockTex = mapId === 'mars' ? T.mars_rock : mapId === 'frost' ? T.snow : T.rock;
      P.rock = trackMat(new THREE.MeshStandardMaterial({
        map: rockTex.map,
        normalMap: rockTex.normalMap,
        roughness: 1,
        color: mapId === 'mars' ? 0xdc8c64 : mapId === 'frost' ? 0xc0d4e8 : mapId === 'harbor' ? 0x9c8e82 : 0xd9c2a0,
      }));
    }

    if (props.barrels.length) {
      const g = new THREE.CylinderGeometry(0.29, 0.29, 0.9, 20, 1); g.translate(0, 0.45, 0);
      const im = new THREE.InstancedMesh(g, P.barrel, props.barrels.length);
      const m4 = new THREE.Matrix4(), col = new THREE.Color();
      props.barrels.forEach((b, i) => {
        m4.makeRotationY(Math.random() * 6.28); m4.setPosition(b.x, b.y, b.z); im.setMatrixAt(i, m4);
        im.setColorAt(i, col.setRGB(b.color[0] * 1.6, b.color[1] * 1.6, b.color[2] * 1.6));
      });
      im.castShadow = im.receiveShadow = true; group.add(im);
      const rg = new THREE.TorusGeometry(0.295, 0.012, 6, 24); rg.rotateX(Math.PI / 2);
      const rings = new THREE.InstancedMesh(rg, P.rim, props.barrels.length * 2);
      props.barrels.forEach((b, i) => { for (let k = 0; k < 2; k++) { m4.makeTranslation(b.x, b.y + 0.3 + k * 0.3, b.z); rings.setMatrixAt(i * 2 + k, m4); } });
      group.add(rings);
    }
    if (props.wheels.length) {
      const g = new THREE.CylinderGeometry(1, 1, 0.22, 18); g.rotateX(Math.PI / 2);
      const im = new THREE.InstancedMesh(g, P.rubber, props.wheels.length);
      const hub = new THREE.CylinderGeometry(0.55, 0.55, 0.24, 12); hub.rotateX(Math.PI / 2);
      const ih = new THREE.InstancedMesh(hub, P.rim, props.wheels.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      props.wheels.forEach((w, i) => {
        const r = w.r || 0.33;
        q.setFromAxisAngle(UP, w.rotY); s.set(r, r, 1); p.set(w.x, w.y, w.z);
        m4.compose(p, q, s); im.setMatrixAt(i, m4); ih.setMatrixAt(i, m4);
      });
      im.castShadow = true; group.add(im); group.add(ih);
    }

    const bark = [], leaves = [], wires = [], bulbs = [], shades = [], cords = [];
    const put = (list, geo, pos, quat, rotEuler) => {
      const o = new THREE.Object3D();
      if (pos) o.position.copy(pos);
      if (quat) o.quaternion.copy(quat);
      if (rotEuler) o.rotation.copy(rotEuler);
      o.updateMatrix(); list.push({ geo, matrix: o.matrix.clone() });
    };
    for (const pm of props.palms) {
      const segs = 7, lean = new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5).normalize().multiplyScalar(0.12);
      let prev = new THREE.Vector3(pm.x, 0, pm.z);
      for (let i = 0; i < segs; i++) {
        const t = (i + 1) / segs;
        const next = new THREE.Vector3(pm.x + lean.x * pm.h * t * t * 4, pm.h * t, pm.z + lean.z * pm.h * t * t * 4);
        const len = prev.distanceTo(next);
        const g = new THREE.CylinderGeometry(0.17 - 0.06 * t, 0.2 - 0.06 * t, len * 1.04, 10);
        put(bark, g, prev.clone().add(next).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(UP, _v1.subVectors(next, prev).normalize()));
        prev = next;
      }
      const top = prev.clone();
      for (let i = 0; i < 11; i++) {
        const L = 3.2 + Math.random() * 1.2;
        const g = new THREE.PlaneGeometry(1.5, L, 1, 8);
        const pos = g.attributes.position;
        for (let k = 0; k < pos.count; k++) {
          const yy = pos.getY(k) + L / 2;
          const t = yy / L;
          pos.setY(k, yy);
          pos.setZ(k, -Math.pow(t, 2) * L * 0.55 + Math.abs(pos.getX(k)) * 0.25);
          pos.setX(k, pos.getX(k) * (0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.2))));
        }
        g.computeVertexNormals();
        put(leaves, g, top, null, new THREE.Euler(-0.35 - Math.random() * 0.35, i / 11 * Math.PI * 2 + Math.random() * 0.3, 0, 'YXZ'));
      }
    }
    for (const w of props.wires) {
      const pts = [];
      for (let i = 0; i <= 16; i++) { const t = i / 16; const p = new THREE.Vector3().lerpVectors(w.a, w.b, t); p.y -= Math.sin(Math.PI * t) * w.sag; pts.push(p); }
      put(wires, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.013, 4, false));
    }
    const bulbG = new THREE.SphereGeometry(0.06, 10, 8), shadeG = new THREE.ConeGeometry(0.16, 0.12, 12, 1, true), cordG = new THREE.CylinderGeometry(0.006, 0.006, 0.3, 4);
    for (const l of props.lamps) {
      put(bulbs, bulbG, new THREE.Vector3(l.x, l.y, l.z));
      put(shades, shadeG, new THREE.Vector3(l.x, l.y + 0.08, l.z));
      put(cords, cordG, new THREE.Vector3(l.x, l.y + 0.28, l.z));
    }
    const addMerged = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(Models.mergeGeos(list), mat); m.castShadow = !!shadow; m.receiveShadow = true; group.add(m); };
    addMerged(bark, P.bark, true); addMerged(leaves, P.leaf, true); addMerged(wires, P.wire, true);
    addMerged(bulbs, P.glow, false); addMerged(shades, P.rim, false); addMerged(cords, P.wire, false);
    for (const list of [bark, leaves, wires]) for (const it of list) if (it.geo && it.geo.dispose) it.geo.dispose();
    bulbG.dispose(); shadeG.dispose(); cordG.dispose();

    for (const s of props.signs) {
      const sm = trackMat(new THREE.MeshStandardMaterial({ map: s.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, roughness: 0.9 }));
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s.s, s.s), sm);
      m.position.set(s.x, s.y, s.z); m.rotation.y = s.ry; m.receiveShadow = true; group.add(m);
    }

    // 远山与远景地面 / 运输船与货运港动态水体着色器
    const waterMats = [];
    if (mapId === 'ship') {
      const seaGeo = new THREE.CircleGeometry(980, 64);
      seaGeo.rotateX(-Math.PI / 2);
      const seaMat = trackMat(createWaterMaterial(meta, T.water));
      waterMats.push(seaMat);
      activeWaterMats.add(seaMat);
      const sea = new THREE.Mesh(seaGeo, seaMat);
      sea.name = 'ocean';
      sea.position.y = -2.2;
      group.add(sea);
    } else if (!skipMountains) {
      const segs = 96, rings = 6;
      const pos = [], uv = [], idx = [];
      for (let j = 0; j <= rings; j++) for (let i = 0; i <= segs; i++) {
        const a = i / segs * Math.PI * 2, t = j / rings;
        const r = 380 + t * 420;
        const n = Tex.fbm(i / segs, t * 0.5, 6, 4, 4242);
        const h = (j === 0 ? -5 : 0) + Math.sin(Math.PI * Math.min(1, t * 1.3)) * (40 + n * 140);
        pos.push(Math.cos(a) * r, h, Math.sin(a) * r); uv.push(i / segs * 24, t * 4);
      }
      for (let j = 0; j < rings; j++) for (let i = 0; i < segs; i++) {
        const a = j * (segs + 1) + i, b2 = a + 1, c = a + segs + 1, d = c + 1;
        idx.push(a, b2, c, b2, d, c);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const mt = new THREE.Mesh(g, P.rock); mt.name = 'mountains'; group.add(mt);

      const gg = new THREE.RingGeometry(48, 900, 64, 1); gg.rotateX(-Math.PI / 2);
      let ground;
      if (mapId === 'harbor') {
        const waterMat = trackMat(createWaterMaterial(meta, T.water));
        waterMats.push(waterMat);
        activeWaterMats.add(waterMat);
        ground = new THREE.Mesh(gg, waterMat);
        ground.name = 'harbor_water';
        ground.position.y = -0.35;
      } else {
        const guv = gg.attributes.uv, gp = gg.attributes.position;
        for (let i = 0; i < guv.count; i++) guv.setXY(i, gp.getX(i) / 4, gp.getZ(i) / 4);
        const outerTex = mapId === 'mars' ? T.mars_sand : mapId === 'frost' ? T.snow : T.sand;
        const outerMat = trackMat(new THREE.MeshStandardMaterial({
          map: outerTex.map,
          normalMap: outerTex.normalMap,
          roughness: 1,
          metalness: 0,
          color: mapId === 'mars' ? 0xd47e58 : mapId === 'frost' ? 0xdce8f4 : 0xe8dcc8,
        }));
        ground = new THREE.Mesh(gg, outerMat);
        ground.position.y = -0.02;
        ground.receiveShadow = true;
      }
      group.add(ground);
    }

    // ---------------- 雷达图（支持多层楼板、机关与包点区域框） ----------------
    const RS = 4, RC = document.createElement('canvas'); RC.width = RC.height = 96 * RS;
    {
      const g = RC.getContext('2d');
      g.fillStyle = mapId === 'ship' ? '#0d2236' : mapId === 'mars' ? '#1e1310' : mapId === 'frost' ? '#141e28' : mapId === 'harbor' ? '#16191e' : mapId === 'skyline' ? '#0b1020' : mapId === 'biolab' ? '#09181c' : mapId === 'orbital' ? '#080916' : mapId === 'citadel' ? '#141218' : '#1b1a18';
      g.fillRect(0, 0, RC.width, RC.height);
      const sorted = world.boxes.slice().sort((a, b2) => a.maxY - b2.maxY);
      for (const b of sorted) {
        if (b.breakableId) continue;
        const isHighWalk = b.minY >= 2.5 && (b.maxY - b.minY) <= 1.2;
        if (b.minY > 2.5 && !isHighWalk) continue;
        let col;
        if (isHighWalk) col = 'rgba(130,190,230,0.48)';
        else if (b.ramp) col = mapId === 'ship' ? '#7a9ab8' : mapId === 'mars' ? '#c87d56' : mapId === 'frost' ? '#8ea6bc' : mapId === 'skyline' ? '#497396' : '#9a8c74';
        else if (b.maxY <= 0.01) {
          col = b.mat === 'ship_deck' ? '#586c80'
            : b.mat === 'snow' ? '#9eb2c4'
              : b.mat === 'ice' ? '#7b99b4'
                : b.mat === 'asphalt' ? '#58606a'
                  : b.mat === 'mars_sand' ? '#9e5336'
                    : b.mat === 'mars_panel' ? '#a6aeb8'
                      : b.mat === 'mars_rock' ? '#6e3220'
                        : b.mat === 'tile' ? '#8f8270'
                          : b.mat === 'acid' ? '#157d5a'
                            : b.mat === 'obsidian' ? '#3d394a'
                              : b.mat === 'concrete' ? '#7e7a72' : '#8a7a62';
        }
        else if (b.maxY <= 1.35 && (b.maxX - b.minX) * (b.maxZ - b.minZ) > 20) col = mapId === 'ship' ? '#8ba5be' : mapId === 'mars' ? '#b8c0ca' : mapId === 'frost' ? '#aec2d6' : '#a39478';
        else if (b.maxY <= 3.5) col = mapId === 'ship' ? '#2e4e6e' : mapId === 'mars' ? '#5e3426' : mapId === 'frost' ? '#3f5060' : mapId === 'skyline' ? '#263650' : '#4e4840';
        else col = mapId === 'ship' ? '#1a3048' : mapId === 'mars' ? '#2e1812' : mapId === 'frost' ? '#1e2c3a' : mapId === 'skyline' ? '#162034' : '#262420';
        g.fillStyle = col;
        g.fillRect((b.minX - O) * RS, (b.minZ - O) * RS, (b.maxX - b.minX) * RS, (b.maxZ - b.minZ) * RS);
      }
      if (world.surfs && world.surfs.length) {
        g.fillStyle = 'rgba(40,220,255,0.45)';
        g.strokeStyle = 'rgba(110,245,255,0.85)';
        g.lineWidth = 1.5;
        for (const sf of world.surfs) {
          g.fillRect((sf.minX - O) * RS, (sf.minZ - O) * RS, (sf.maxX - sf.minX) * RS, (sf.maxZ - sf.minZ) * RS);
          g.strokeRect((sf.minX - O) * RS, (sf.minZ - O) * RS, (sf.maxX - sf.minX) * RS, (sf.maxZ - sf.minZ) * RS);
        }
      }
      if (world.breakables && world.breakables.length) {
        for (const br of world.breakables) {
          g.fillStyle = br.kind === 'glass' ? 'rgba(120,225,255,0.65)' : br.kind === 'wood' ? 'rgba(210,145,80,0.72)' : 'rgba(255,170,70,0.65)';
          g.fillRect((br.minX - O) * RS, (br.minZ - O) * RS, Math.max(3, (br.maxX - br.minX) * RS), Math.max(3, (br.maxZ - br.minZ) * RS));
        }
      }
      if (world.doors && world.doors.length) {
        g.fillStyle = 'rgba(245,195,88,0.85)';
        for (const dr of world.doors) {
          if (!dr.box) continue;
          g.fillRect((dr.box.minX - O) * RS, (dr.box.minZ - O) * RS, Math.max(3, (dr.box.maxX - dr.box.minX) * RS), Math.max(3, (dr.box.maxZ - dr.box.minZ) * RS));
        }
      }
      if (world.jumpPads && world.jumpPads.length) {
        g.fillStyle = '#36f5ff';
        for (const jp of world.jumpPads) {
          g.beginPath();
          g.arc((jp.center.x - O) * RS, (jp.center.z - O) * RS, 5, 0, Math.PI * 2);
          g.fill();
        }
      }
      if (world.ladders && world.ladders.length) {
        g.fillStyle = '#ffd046';
        for (const l of world.ladders) {
          g.fillRect((l.cx - O) * RS - 2.5, (l.cz - O) * RS - 2.5, 5, 5);
        }
      }
      if (world.movingPlatforms && world.movingPlatforms.length) {
        g.fillStyle = 'rgba(180,120,255,0.68)';
        for (const mp of world.movingPlatforms) {
          g.fillRect((mp.box.minX - O) * RS, (mp.box.minZ - O) * RS, Math.max(4, (mp.box.maxX - mp.box.minX) * RS), Math.max(4, (mp.box.maxZ - mp.box.minZ) * RS));
        }
      }
      if (world.crumbleTiles && world.crumbleTiles.length) {
        g.fillStyle = 'rgba(255,176,56,0.58)';
        for (const ct of world.crumbleTiles) {
          g.fillRect((ct.minX - O) * RS, (ct.minZ - O) * RS, Math.max(3, (ct.maxX - ct.minX) * RS), Math.max(3, (ct.maxZ - ct.minZ) * RS));
        }
      }
      if (world.hazardLasers && world.hazardLasers.length) {
        g.strokeStyle = 'rgba(255,60,90,0.85)';
        g.lineWidth = 2;
        for (const hl of world.hazardLasers) {
          g.beginPath();
          g.moveTo((hl.p0[0] - O) * RS, (hl.p0[2] - O) * RS);
          g.lineTo((hl.p1[0] - O) * RS, (hl.p1[2] - O) * RS);
          g.stroke();
        }
      }
      if (world.gravityZones && world.gravityZones.length) {
        g.fillStyle = 'rgba(139,92,246,0.22)';
        g.strokeStyle = 'rgba(168,85,247,0.72)';
        g.lineWidth = 1.5;
        for (const gz of world.gravityZones) {
          g.fillRect((gz.minX - O) * RS, (gz.minZ - O) * RS, (gz.maxX - gz.minX) * RS, (gz.maxZ - gz.minZ) * RS);
          g.strokeRect((gz.minX - O) * RS, (gz.minZ - O) * RS, (gz.maxX - gz.minX) * RS, (gz.maxZ - gz.minZ) * RS);
        }
      }
      for (const [k, fill, stroke] of [['A', 'rgba(255,95,70,0.22)', 'rgba(255,115,85,0.58)'], ['B', 'rgba(255,185,65,0.20)', 'rgba(255,200,85,0.55)'], ['C', 'rgba(56,189,248,0.20)', 'rgba(56,189,248,0.58)']]) {
        const s = sites[k];
        if (!s) continue;
        const rx = (s.min[0] - O) * RS, rz = (s.min[1] - O) * RS;
        const rw = (s.max[0] - s.min[0]) * RS, rh = (s.max[1] - s.min[1]) * RS;
        g.fillStyle = fill;
        g.fillRect(rx, rz, rw, rh);
        g.strokeStyle = stroke;
        g.lineWidth = 2;
        g.strokeRect(rx + 1, rz + 1, rw - 2, rh - 2);
      }
    }

    const freeSpawn = (arr) => (arr || []).filter((p) => !world.overlapHull(p.x, p.y + 0.02, p.z, PHYS.hullHalf + 0.1, PHYS.standH));
    spawns.T = freeSpawn(spawns.T);
    spawns.CT = freeSpawn(spawns.CT);
    spawns.DM = freeSpawn(spawns.DM);
    if (!spawns.DM.length) {
      const dmPool = [...spawns.CT.slice(0, 6), ...spawns.T.slice(0, 6)];
      for (const p of Object.values(points)) if (p && p.isVector3) dmPool.push(p.clone());
      spawns.DM = freeSpawn(dmPool);
    }
    wingmanSpawns.T = freeSpawn(wingmanSpawns.T);
    wingmanSpawns.CT = freeSpawn(wingmanSpawns.CT);
    if (!wingmanSpawns.T.length) wingmanSpawns.T = spawns.T.slice(0, 4);
    if (!wingmanSpawns.CT.length) wingmanSpawns.CT = spawns.CT.slice(0, 4);

    // 兜底生成通用生化守点、空投补给点与 MVP 舞台（确保全部 9 张图都适配 v5 新玩法）
    if (!zombieHoldSpots || !zombieHoldSpots.length) {
      zombieHoldSpots = [];
      let zIdx = 0;
      for (const grpKey of ['A', 'B', 'mid']) {
        const arr = holds[grpKey];
        if (!Array.isArray(arr)) continue;
        for (const h of arr) {
          if (!h || !h.pos) continue;
          zombieHoldSpots.push({
            id: `${meta.id}_zhold_${++zIdx}`,
            name: `${grpKey.toUpperCase()} 守点 ${zIdx}`,
            pos: h.pos.clone(),
            look: h.look ? h.look.clone() : h.pos.clone().add(V(0, 1.5, -8)),
            radius: 3.5,
            elevation: h.pos.y || 0,
          });
        }
      }
    }
    if (!supplyDropSpots || !supplyDropSpots.length) {
      supplyDropSpots = [];
      for (const k of ['mid', 'a_site', 'b_site', 'long', 'short', 'top_mid']) {
        if (points[k]) supplyDropSpots.push(points[k].clone());
      }
      if (!supplyDropSpots.length && spawns.DM.length) supplyDropSpots.push(spawns.DM[0].clone());
    }
    if (!mvpStage) {
      const anchor = (points.mid || (sites.A && sites.A.center) || V(0, 0, 0)).clone();
      mvpStage = {
        pos: anchor,
        camPos: anchor.clone().add(V(2.4, 1.85, 3.6)),
        yaw: 0.55,
      };
    }

    const resolvedFallY = fallY != null ? fallY : voidY;
    const resolvedHasLowG = hasLowGravity || (world.gravityZones && world.gravityZones.length > 0);
    const v9Meta = (typeof MapsV9 !== 'undefined' && typeof MapsV9.getMapMeta === 'function')
      ? MapsV9.getMapMeta(meta.id)
      : null;
    const resolvedRadarFloors = radarFloors || (v9Meta && v9Meta.radarFloors) || [
      { id: '1F', label: '1F 主层', minY: -2, maxY: 3.2, y: 0 },
    ];

    return {
      id: meta.id,
      name: meta.name,
      en: meta.en,
      desc: meta.desc,
      weather: meta.weather,
      lighting: meta.lighting,
      shadowBounds: meta.shadowBounds,
      modes: meta.modes || ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie'],
      accent: meta.accent || '#e09f3e',
      group,
      materials: M,
      _mats: ownedMats,
      _waterMats: waterMats,
      _animators: ownedAnimators,
      _textures: ownedTextures,
      isIwanna,
      radar: RC,
      radarScale: RS,
      radarFloors: resolvedRadarFloors,
      origin: O,
      size: 96,
      minimap: { origin: O, size: 96, minX: O, maxX: O + 96, minZ: O, maxZ: O + 96 },
      spawns,
      wingmanSite,
      wingmanSpawns,
      wingmanBuyZones: wingmanBuyZones || buyZones,
      points,
      callouts,
      sites,
      buyZones,
      holds,
      routes,
      rangeAnchor,
      rangeSpots,
      zombieHoldSpots,
      supplyDropSpots,
      parkourCheckpoints,
      mvpStage,
      voidY,
      fallY: resolvedFallY,
      hasLowGravity: resolvedHasLowG,
      preview: v9Meta ? v9Meta.preview : null,
      backdrop: v9Meta ? v9Meta.backdrop : null,
      skyline,
      verts: totalV,
      inSite(p) {
        for (const k of ['A', 'B']) {
          const s = this.sites[k];
          if (!s) continue;
          if (p.x >= s.min[0] && p.x <= s.max[0] && p.z >= s.min[1] && p.z <= s.max[1]
            && Math.abs(p.y - s.center.y) < 1.5) return k;
        }
        return null;
      },
      inBuyZone(team, p) {
        const z = this.buyZones[team];
        if (!z) return false;
        return p.x >= z.min[0] && p.x <= z.max[0] && p.z >= z.min[1] && p.z <= z.max[1];
      },
    };
  }

  function dispose(map, scene) {
    if (!map) return;
    if (Array.isArray(map._waterMats)) {
      for (const wm of map._waterMats) activeWaterMats.delete(wm);
      map._waterMats.length = 0;
    }
    if (Array.isArray(map._animators)) {
      for (const fn of map._animators) activeAnimators.delete(fn);
      map._animators.length = 0;
    }
    if (map.group && scene) scene.remove(map.group);
    const seenGeo = new Set();
    if (map.group) {
      map.group.traverse((o) => {
        if (o.isInstancedMesh && typeof o.dispose === 'function') {
          o.dispose();
        }
        if (o.geometry && o.geometry.dispose && !seenGeo.has(o.geometry)) {
          seenGeo.add(o.geometry);
          o.geometry.dispose();
        }
      });
    }
    if (Array.isArray(map._mats)) {
      for (const m of map._mats) {
        if (m && m.dispose) m.dispose();
      }
      map._mats.length = 0;
    }
    if (Array.isArray(map._textures)) {
      for (const t of map._textures) {
        if (t && t.dispose) t.dispose();
      }
      map._textures.length = 0;
    }
    if (map.radar) {
      map.radar.width = 0;
      map.radar.height = 0;
      map.radar = null;
    }
  }

  return { MAPS, MAP_BY_ID, PILOT_BREAKABLES, registerMap, build, dispose, injectAO, updateWater, update: updateWater };
})();
