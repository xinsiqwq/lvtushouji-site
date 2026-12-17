'use strict';
// ======================================================================
//  gltf-models.js —— Sandstorm v4.0 统一 3D 资产运行时
//  · FlowTextureLib : Google Flow 512px WebP 共享 PBR 贴图池（严格同源 CSP）
//  · GLTFWeapons    : 全量 27 款武器按需懒加载 + 五区材质槽换肤 + 全动态节点绑定
//  · GLTFCharacters : CT/T 12 骨平滑蒙皮人物 + 1P 立体战术手臂手套热替换
// ======================================================================

const FlowTextureLib = (() => {
  const BASE_IDS = [
    'steel_stamped',
    'steel_machined',
    'wood_birch',
    'polymer_mil',
    'grip_checkered',
    'camo_ct',
    'camo_t',
    'glove_tactical',
  ];

  const SKIN_EMISSIVE_IDS = new Set(['cyber', 'mars_forge', 'orbital_white']);

  const linearCol = (hex) => new THREE.Color(hex).convertSRGBToLinear();

  // 全部规范材质槽配方（武器 5 区 + 人物/手臂 Char_*）
  // 注意：所有颜色值均为 sRGB Hex，运行时通过 convertSRGBToLinear() 转入 Three.js r147 线性空间，消除双倍 Gamma 泛白
  const SLOT_RECIPES = {
    // ---- Primary_* ----
    Primary_steel_stamped:  { baseId: 'steel_stamped',  useAlbedo: true,  useMetalMap: true,  fallbackColor: 0x484e57, albedoTint: 0xffffff, metal: 0.82, rough: 0.46, mrRough: 1.0, mrMetal: 1.0, normalScale: 0.48, env: 1.15 },
    Primary_steel_machined: { baseId: 'steel_machined', useAlbedo: true,  useMetalMap: true,  fallbackColor: 0x5c636e, albedoTint: 0xffffff, metal: 0.90, rough: 0.32, mrRough: 1.0, mrMetal: 1.0, normalScale: 0.36, env: 1.30 },
    Primary_wood_birch:     { baseId: 'wood_birch',     useAlbedo: true,  useMetalMap: false, fallbackColor: 0xa86032, albedoTint: 0xffffff, metal: 0.04, rough: 0.42, mrRough: 0.86, normalScale: 0.32, env: 0.92 },
    Primary_polymer_mil:    { baseId: 'polymer_mil',    useAlbedo: true,  useMetalMap: false, fallbackColor: 0x3b4048, albedoTint: 0xebeff5, metal: 0.06, rough: 0.64, mrRough: 0.95, normalScale: 0.54, env: 0.82 },
    Primary_olive:          { baseId: 'polymer_mil',    useAlbedo: false, useMetalMap: false, fallbackColor: 0x627850, albedoTint: 0x627850, metal: 0.06, rough: 0.66, mrRough: 0.92, normalScale: 0.50, env: 0.84 },
    Primary_clay:           { baseId: 'polymer_mil',    useAlbedo: false, useMetalMap: false, fallbackColor: 0xaa9c76, albedoTint: 0xaa9c76, metal: 0.02, rough: 0.84, mrRough: 0.96, normalScale: 0.42, env: 0.52 },
    Primary_he_green:       { baseId: 'steel_stamped',  useAlbedo: false, useMetalMap: false, fallbackColor: 0x546840, albedoTint: 0x546840, metal: 0.28, rough: 0.50, mrRough: 0.86, normalScale: 0.38, env: 0.86 },
    Primary_smoke_grey:     { baseId: 'steel_stamped',  useAlbedo: false, useMetalMap: false, fallbackColor: 0x6e7e76, albedoTint: 0x6e7e76, metal: 0.38, rough: 0.46, mrRough: 0.84, normalScale: 0.36, env: 0.92 },
    Primary_flash_grey:     { baseId: 'steel_machined', useAlbedo: false, useMetalMap: false, fallbackColor: 0x8c929a, albedoTint: 0x8c929a, metal: 0.64, rough: 0.36, mrRough: 0.80, normalScale: 0.32, env: 1.12 },
    Primary_zeus_yellow:    { baseId: 'polymer_mil',    useAlbedo: false, useMetalMap: false, fallbackColor: 0xeab818, albedoTint: 0xeab818, metal: 0.08, rough: 0.52, mrRough: 0.82, normalScale: 0.44, env: 0.94 },

    // ---- Accent_* ----
    Accent_steel_stamped:   { baseId: 'steel_stamped',  useAlbedo: true,  useMetalMap: true,  fallbackColor: 0x50555e, albedoTint: 0xe2e6ee, metal: 0.80, rough: 0.48, mrRough: 1.0, mrMetal: 1.0, normalScale: 0.46, env: 1.10 },
    Accent_steel_machined:  { baseId: 'steel_machined', useAlbedo: true,  useMetalMap: true,  fallbackColor: 0x6a727e, albedoTint: 0xf4f7fb, metal: 0.92, rough: 0.28, mrRough: 0.94, mrMetal: 1.0, normalScale: 0.34, env: 1.36 },
    Accent_polymer_mil:     { baseId: 'polymer_mil',    useAlbedo: true,  useMetalMap: false, fallbackColor: 0x32363e, albedoTint: 0xd0d6de, metal: 0.06, rough: 0.68, mrRough: 0.96, normalScale: 0.56, env: 0.78 },
    Accent_brass:           { baseId: 'steel_machined', useAlbedo: false, useMetalMap: false, fallbackColor: 0xe4b856, albedoTint: 0xe4b856, metal: 0.96, rough: 0.24, mrRough: 0.64, normalScale: 0.20, env: 1.48 },
    Accent_red_shell:       { baseId: 'polymer_mil',    useAlbedo: false, useMetalMap: false, fallbackColor: 0xb82222, albedoTint: 0xb82222, metal: 0.10, rough: 0.42, mrRough: 0.78, normalScale: 0.26, env: 0.85 },

    // ---- Blade_* ----
    Blade_steel_chrome:     { baseId: 'steel_machined', useAlbedo: false, useMetalMap: false, fallbackColor: 0xdce2e8, albedoTint: 0xdce2e8, metal: 0.98, rough: 0.20, mrRough: 0.56, normalScale: 0.16, env: 1.68 },

    // ---- Grip_* ----
    Grip_grip_checkered:    { baseId: 'grip_checkered', useAlbedo: true,  useMetalMap: false, fallbackColor: 0x4a2e28, albedoTint: 0xf0e8e4, metal: 0.08, rough: 0.70, mrRough: 0.96, normalScale: 0.72, env: 0.76 },
    Grip_polymer_mil:       { baseId: 'polymer_mil',    useAlbedo: true,  useMetalMap: false, fallbackColor: 0x2f333a, albedoTint: 0xc2c8d0, metal: 0.05, rough: 0.74, mrRough: 0.98, normalScale: 0.60, env: 0.72 },
    Grip_wood_birch:        { baseId: 'wood_birch',     useAlbedo: true,  useMetalMap: false, fallbackColor: 0x8e4c24, albedoTint: 0xe8d8c8, metal: 0.04, rough: 0.50, mrRough: 0.90, normalScale: 0.36, env: 0.86 },

    // ---- Keep_* (永远不参与换肤) ----
    Keep_bolt_chrome:       { baseId: 'steel_machined', useAlbedo: false, useMetalMap: false, fallbackColor: 0xd8dee4, albedoTint: 0xd8dee4, metal: 0.96, rough: 0.24, mrRough: 0.62, normalScale: 0.18, env: 1.56 },
    Keep_tritium_green:     { baseId: null, fallbackColor: 0x6ef588, metal: 0.05, rough: 0.20, emissive: 0x24ff5e, emissiveIntensity: 2.6, env: 1.2 },
    Keep_tritium_red:       { baseId: null, fallbackColor: 0xff483a, metal: 0.05, rough: 0.15, emissive: 0xff2218, emissiveIntensity: 3.4, side: 'double', env: 1.2 },
    Keep_optic_lens:        { baseId: null, fallbackColor: 0x0e2432, metal: 0.35, rough: 0.06, emissive: 0x05141e, emissiveIntensity: 0.14, env: 1.35 },
    Keep_reflex_lens:       { baseId: null, fallbackColor: 0x52c8e8, metal: 0.18, rough: 0.03, transparent: true, opacity: 0.32, depthWrite: false, side: 'double', emissive: 0x0d2b38, emissiveIntensity: 0.24, env: 2.0 },
    Keep_zeus_glow:         { baseId: null, fallbackColor: 0x5ceeff, metal: 0.10, rough: 0.16, emissive: 0x00e5ff, emissiveIntensity: 2.8, env: 1.4 },
    Keep_moly_glass:        { baseId: null, fallbackColor: 0x6ca876, metal: 0.10, rough: 0.08, transparent: true, opacity: 0.54, env: 1.6 },
    Keep_moly_liquid:       { baseId: null, fallbackColor: 0xb84e0c, metal: 0.05, rough: 0.16, emissive: 0x521c04, emissiveIntensity: 0.45, env: 1.1 },
    Keep_moly_cloth:        { baseId: 'camo_t', useAlbedo: false, useMetalMap: false, fallbackColor: 0x4c423a, albedoTint: 0x4c423a, metal: 0.0, rough: 0.95, mrRough: 1.0, normalScale: 0.65, env: 0.35 },
    Keep_moly_flame:        { baseId: null, fallbackColor: 0xffc858, metal: 0.0, rough: 0.40, emissive: 0xff5e0e, emissiveIntensity: 3.8, transparent: true, opacity: 0.92, side: 'double', env: 1.0 },
    Keep_c4_screen:         { baseId: null, fallbackColor: 0x163818, metal: 0.10, rough: 0.24, emissive: 0x38ff5e, emissiveIntensity: 1.45, env: 1.0 },
    Keep_wire_red:          { baseId: null, fallbackColor: 0xc82424, metal: 0.08, rough: 0.42, env: 0.72 },
    Keep_wire_blue:         { baseId: null, fallbackColor: 0x2858d0, metal: 0.08, rough: 0.42, env: 0.72 },

    // ---- Char_* (CT/T 3P 人物 & 1P 手臂手套) ----
    Char_Cloth_CT:          { baseId: 'camo_ct',        useAlbedo: true,  useMetalMap: false, fallbackColor: 0x5c6d84, albedoTint: 0xf2f6fc, metal: 0.02, rough: 0.92, mrRough: 1.0, normalScale: 0.76, env: 0.60 },
    Char_Cloth_T:           { baseId: 'camo_t',         useAlbedo: true,  useMetalMap: false, fallbackColor: 0x9c8a70, albedoTint: 0xf6f0e4, metal: 0.02, rough: 0.94, mrRough: 1.0, normalScale: 0.76, env: 0.58 },
    Char_Gear_CT:           { baseId: 'polymer_mil',    useAlbedo: false, useMetalMap: false, fallbackColor: 0x5a687a, albedoTint: 0x5a687a, metal: 0.22, rough: 0.38, mrRough: 0.76, normalScale: 0.42, env: 1.24 },
    Char_Gear_T:            { baseId: 'polymer_mil',    useAlbedo: false, useMetalMap: false, fallbackColor: 0x7c5e3e, albedoTint: 0x7c5e3e, metal: 0.16, rough: 0.44, mrRough: 0.80, normalScale: 0.44, env: 1.12 },
    Char_Plain_CT:          { baseId: 'camo_ct',        useAlbedo: false, useMetalMap: false, fallbackColor: 0x3e4652, albedoTint: 0x3e4652, metal: 0.04, rough: 0.78, mrRough: 0.94, normalScale: 0.55, env: 0.68 },
    Char_Plain_T:           { baseId: 'camo_t',         useAlbedo: false, useMetalMap: false, fallbackColor: 0x826c4e, albedoTint: 0x826c4e, metal: 0.03, rough: 0.82, mrRough: 0.96, normalScale: 0.55, env: 0.65 },
    Char_Glove:             { baseId: 'glove_tactical', useAlbedo: true,  useMetalMap: false, fallbackColor: 0x3e434c, albedoTint: 0xebeff5, metal: 0.08, rough: 0.70, mrRough: 0.94, normalScale: 0.70, env: 0.76 },
    Char_Skin:              { baseId: null,             fallbackColor: 0xb4846a, metal: 0.0, rough: 0.86, env: 0.30 },
    Char_Lens_CT:           { baseId: null,             fallbackColor: 0x22547c, metal: 0.45, rough: 0.08, emissive: 0x103048, emissiveIntensity: 0.24, env: 1.65 },
    Char_Lens_T:            { baseId: null,             fallbackColor: 0x683c16, metal: 0.40, rough: 0.10, emissive: 0x2e1404, emissiveIntensity: 0.20, env: 1.55 },
    Char_Accent_Band_CT:    { baseId: null,             fallbackColor: 0x3888ff, metal: 0.05, rough: 0.55, emissive: 0x1244a0, emissiveIntensity: 0.28, env: 0.80 },
    Char_Accent_Band_T:     { baseId: null,             fallbackColor: 0xff7a1c, metal: 0.05, rough: 0.55, emissive: 0x8c3008, emissiveIntensity: 0.28, env: 0.80 },
    Char_Wrap_T:            { baseId: 'camo_t',         useAlbedo: false, useMetalMap: false, fallbackColor: 0x9c3226, albedoTint: 0x9c3226, metal: 0.0, rough: 0.88, mrRough: 0.96, normalScale: 0.64, env: 0.55 },
  };

  const texCache = Object.create(null);      // url -> THREE.Texture | null
  const texLoading = Object.create(null);    // url -> Promise<THREE.Texture | null>
  const baseSetCache = Object.create(null);  // matId -> { albedo, normal, mr }
  const baseSetLoading = Object.create(null);// matId -> Promise
  const skinSetCache = Object.create(null);  // skinId -> { albedo, normal, mr, emissive }
  const skinSetLoading = Object.create(null);// skinId -> Promise
  const slotMatCache = Object.create(null);  // cacheKey -> THREE.MeshStandardMaterial
  const boundByBase = Object.create(null);   // baseId -> Array<{ mat, recipe, vertexColors }>
  const failedUrls = new Set();
  const listeners = new Set();
  let sharedLoader = null;

  function canLoadWebTextures() {
    return (
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof document.createElementNS === 'function' &&
      typeof Image !== 'undefined' &&
      typeof THREE !== 'undefined' &&
      typeof THREE.TextureLoader === 'function'
    );
  }

  function getAniso() {
    if (typeof Tex !== 'undefined' && typeof Tex.aniso === 'number' && Tex.aniso > 0) return Math.min(4, Tex.aniso);
    return 4;
  }

  function getLoader() {
    if (!canLoadWebTextures()) return null;
    if (!sharedLoader) sharedLoader = new THREE.TextureLoader();
    return sharedLoader;
  }

  function notify(kind, id) {
    listeners.forEach((fn) => {
      try { fn(kind, id); } catch (e) { /* noop */ }
    });
  }

  function configureTexture(tex, srgb) {
    if (!tex) return null;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = getAniso();
    tex.encoding = srgb ? THREE.sRGBEncoding : THREE.LinearEncoding;
    tex.needsUpdate = true;
    return tex;
  }

  function loadWebP(url, srgb) {
    if (!url) return Promise.resolve(null);
    if (url in texCache) return Promise.resolve(texCache[url]);
    if (texLoading[url]) return texLoading[url];
    const loader = getLoader();
    if (!loader) return Promise.resolve(null);

    texLoading[url] = new Promise((resolve) => {
      loader.load(
        url,
        (tex) => {
          configureTexture(tex, srgb);
          texCache[url] = tex;
          delete texLoading[url];
          resolve(tex);
        },
        undefined,
        () => {
          failedUrls.add(url);
          texCache[url] = null;
          delete texLoading[url];
          resolve(null);
        },
      );
    });
    return texLoading[url];
  }

  function applyBaseTexturesToMaterial(entry, set) {
    if (!entry || !entry.mat || !set) return;
    const { mat, recipe, vertexColors } = entry;
    let changed = false;
    if (recipe.useAlbedo && set.albedo) {
      mat.map = set.albedo;
      if (vertexColors) mat.color.setHex(0xffffff);
      else mat.color.copy(linearCol(recipe.albedoTint != null ? recipe.albedoTint : 0xffffff));
      changed = true;
    }
    if (set.normal) {
      mat.normalMap = set.normal;
      const ns = recipe.normalScale != null ? recipe.normalScale : 0.45;
      mat.normalScale.set(ns, ns);
      changed = true;
    }
    if (set.mr) {
      mat.roughnessMap = set.mr;
      mat.roughness = recipe.mrRough != null ? recipe.mrRough : 1.0;
      if (recipe.useMetalMap) {
        mat.metalnessMap = set.mr;
        mat.metalness = recipe.mrMetal != null ? recipe.mrMetal : 1.0;
      }
      changed = true;
    }
    if (changed) mat.needsUpdate = true;
  }

  function loadBaseSet(matId) {
    if (!matId || !BASE_IDS.includes(matId)) return Promise.resolve(null);
    if (baseSetCache[matId]) return Promise.resolve(baseSetCache[matId]);
    if (baseSetLoading[matId]) return baseSetLoading[matId];
    if (!canLoadWebTextures()) return Promise.resolve(null);

    const base = `assets/textures/base/${matId}`;
    baseSetLoading[matId] = Promise.all([
      loadWebP(`${base}_albedo.webp`, true),
      loadWebP(`${base}_normal.webp`, false),
      loadWebP(`${base}_mr.webp`, false),
    ]).then(([albedo, normal, mr]) => {
      const set = { albedo, normal, mr };
      baseSetCache[matId] = set;
      delete baseSetLoading[matId];
      const list = boundByBase[matId];
      if (list) {
        for (let i = 0; i < list.length; i++) applyBaseTexturesToMaterial(list[i], set);
      }
      if (albedo || normal || mr) notify('base', matId);
      return set;
    });
    return baseSetLoading[matId];
  }

  function loadSkinSet(skinId) {
    if (!skinId || skinId === 'default') return Promise.resolve(null);
    if (skinSetCache[skinId]) return Promise.resolve(skinSetCache[skinId]);
    if (skinSetLoading[skinId]) return skinSetLoading[skinId];
    if (!canLoadWebTextures()) return Promise.resolve(null);

    const base = `assets/textures/skins/${skinId}`;
    const hasEmissive = SKIN_EMISSIVE_IDS.has(skinId);
    skinSetLoading[skinId] = Promise.all([
      loadWebP(`${base}_albedo.webp`, true),
      loadWebP(`${base}_normal.webp`, false),
      loadWebP(`${base}_mr.webp`, false),
      hasEmissive ? loadWebP(`${base}_emissive.webp`, true) : Promise.resolve(null),
    ]).then(([albedo, normal, mr, emissive]) => {
      const set = { albedo, normal, mr, emissive };
      skinSetCache[skinId] = set;
      delete skinSetLoading[skinId];
      if (albedo || normal || mr || emissive) notify('skin', skinId);
      return set;
    });
    return skinSetLoading[skinId];
  }

  function resolveProceduralFallback(baseId) {
    if (typeof Tex === 'undefined' || !baseId) return null;
    if (baseId === 'steel_stamped' || baseId === 'steel_machined') return Tex.gun && Tex.gun.metal;
    if (baseId === 'polymer_mil' || baseId === 'grip_checkered') return Tex.gun && Tex.gun.poly;
    if (baseId === 'wood_birch') return (Tex.gun && Tex.gun.wood) || (Tex.sets && Tex.sets.beam) || null;
    if (baseId === 'camo_ct') return Tex.camo && Tex.camo.ct;
    if (baseId === 'camo_t') return Tex.camo && Tex.camo.t;
    if (baseId === 'glove_tactical') return Tex.camo && Tex.camo.dark;
    return null;
  }

  function inferRecipe(slotName, sourceMat) {
    if (SLOT_RECIPES[slotName]) return SLOT_RECIPES[slotName];
    const low = (slotName || '').toLowerCase();
    for (let i = 0; i < BASE_IDS.length; i++) {
      const bid = BASE_IDS[i];
      if (low.includes(bid)) {
        const refKey = low.startsWith('char_')
          ? (bid === 'camo_ct' ? 'Char_Cloth_CT' : bid === 'camo_t' ? 'Char_Cloth_T' : 'Char_Glove')
          : low.startsWith('accent_')
            ? (`Accent_${bid}`)
            : low.startsWith('grip_')
              ? (`Grip_${bid}`)
              : (`Primary_${bid}`);
        if (SLOT_RECIPES[refKey]) return SLOT_RECIPES[refKey];
        return {
          baseId: bid,
          useAlbedo: true,
          useMetalMap: bid.startsWith('steel'),
          fallbackColor: sourceMat && sourceMat.color ? sourceMat.color.getHex() : 0x606570,
          albedoTint: 0xffffff,
          metal: sourceMat && typeof sourceMat.metalness === 'number' ? sourceMat.metalness : 0.25,
          rough: sourceMat && typeof sourceMat.roughness === 'number' ? sourceMat.roughness : 0.6,
          mrRough: 1.0,
          mrMetal: 1.0,
          normalScale: 0.45,
          env: 1.0,
        };
      }
    }
    if (/^(primary|accent|blade|grip|keep|char)_/i.test(slotName || '')) {
      const col = sourceMat && sourceMat.color ? sourceMat.color.getHex() : 0x484d56;
      const isBlade = /^blade_/i.test(slotName);
      const isGrip = /^grip_/i.test(slotName);
      const isKeep = /^keep_/i.test(slotName);
      return {
        baseId: isKeep ? null : isBlade ? 'steel_machined' : isGrip ? 'grip_checkered' : 'polymer_mil',
        useAlbedo: false,
        useMetalMap: false,
        fallbackColor: col,
        albedoTint: col,
        metal: sourceMat && typeof sourceMat.metalness === 'number' ? sourceMat.metalness : (isBlade ? 0.95 : 0.2),
        rough: sourceMat && typeof sourceMat.roughness === 'number' ? sourceMat.roughness : (isBlade ? 0.22 : 0.58),
        mrRough: 0.92,
        normalScale: isBlade ? 0.16 : 0.42,
        emissive: sourceMat && sourceMat.emissive ? sourceMat.emissive.getHex() : 0x000000,
        emissiveIntensity: sourceMat && typeof sourceMat.emissiveIntensity === 'number' ? sourceMat.emissiveIntensity : 0,
        transparent: !!(sourceMat && sourceMat.transparent),
        opacity: sourceMat && typeof sourceMat.opacity === 'number' ? sourceMat.opacity : 1,
        env: isBlade ? 1.55 : 1.05,
      };
    }
    return null;
  }

  function getSlotMaterial(slotName, opts = null) {
    if (!slotName || typeof THREE === 'undefined') return null;
    const vertexColors = !!(opts && opts.vertexColors);
    const sourceMat = (opts && opts.sourceMat) || null;
    const key = slotName + (vertexColors ? ':vc' : '');
    if (slotMatCache[key]) return slotMatCache[key];

    const recipe = inferRecipe(slotName, sourceMat);
    if (!recipe) return null;

    const fb = resolveProceduralFallback(recipe.baseId);
    // 严格在 Three.js r147 线性空间设置反照率与自发光颜色，防止 sRGB 原始 Hex 经二次 Gamma 编码导致发白
    const matOpts = {
      color: vertexColors ? 0xffffff : linearCol(recipe.fallbackColor != null ? recipe.fallbackColor : 0xffffff),
      metalness: recipe.metal != null ? recipe.metal : 0.1,
      roughness: recipe.rough != null ? recipe.rough : 0.6,
      envMapIntensity: recipe.env != null ? recipe.env : 1.0,
      vertexColors,
    };
    if (recipe.emissive) {
      matOpts.emissive = linearCol(recipe.emissive);
      matOpts.emissiveIntensity = recipe.emissiveIntensity != null ? recipe.emissiveIntensity : 1.0;
    }
    if (recipe.transparent) {
      matOpts.transparent = true;
      matOpts.opacity = recipe.opacity != null ? recipe.opacity : 0.5;
    }
    if (recipe.depthWrite === false) matOpts.depthWrite = false;
    if (recipe.side === 'double') matOpts.side = THREE.DoubleSide;

    // 瞬时回退到程序化法线/粗糙度/迷彩贴图，零黑帧等待
    if (fb) {
      if (recipe.useAlbedo && fb.map && (recipe.baseId === 'wood_birch' || recipe.baseId === 'camo_ct' || recipe.baseId === 'camo_t' || recipe.baseId === 'glove_tactical')) {
        matOpts.map = fb.map;
        if (!vertexColors) matOpts.color = linearCol(recipe.albedoTint != null ? recipe.albedoTint : 0xffffff);
      }
      if (fb.normalMap) {
        matOpts.normalMap = fb.normalMap;
        const ns = recipe.normalScale != null ? recipe.normalScale : 0.42;
        matOpts.normalScale = new THREE.Vector2(ns, ns);
      }
      if (fb.roughnessMap) {
        matOpts.roughnessMap = fb.roughnessMap;
      }
    }

    const mat = new THREE.MeshStandardMaterial(matOpts);
    mat.name = slotName;
    slotMatCache[key] = mat;

    if (recipe.baseId) {
      if (!boundByBase[recipe.baseId]) boundByBase[recipe.baseId] = [];
      const rec = { mat, recipe, vertexColors };
      boundByBase[recipe.baseId].push(rec);
      if (baseSetCache[recipe.baseId]) {
        applyBaseTexturesToMaterial(rec, baseSetCache[recipe.baseId]);
      } else {
        loadBaseSet(recipe.baseId);
      }
    }
    return mat;
  }

  /**
   * 为加载后的 glTF 场景绑定规范 Flow PBR 共享材质：
   * · 若外部拖入的 Tripo/Meshy .glb 材质已内嵌 material.map，严格保留其自带贴图！
   * · 若为轻量几何 .glb（无内嵌贴图 + 规范槽名），自动映射到共享 Flow PBR 材质池。
   */
  function bindSceneMaterials(root) {
    if (!root) return;
    const aniso = getAniso();
    root.traverse((o) => {
      if (!o.isMesh) return;
      const hasVC = !!(o.geometry && o.geometry.attributes && o.geometry.attributes.color);
      const bindOne = (m) => {
        if (!m) return m;
        // 外部 AI 导出模型自带贴图 -> 完整保留并仅优化过滤参数
        if (m.map) {
          m.envMapIntensity = m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b > 0.2) ? 1.4 : 1.15;
          for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
            if (m[k]) {
              m[k].anisotropy = aniso;
              m[k].needsUpdate = true;
            }
          }
          m.needsUpdate = true;
          return m;
        }
        const slot = getSlotMaterial(m.name || '', { vertexColors: hasVC, sourceMat: m });
        if (slot) return slot;
        m.envMapIntensity = 1.12;
        m.needsUpdate = true;
        return m;
      };
      if (Array.isArray(o.material)) {
        o.material = o.material.map(bindOne);
      } else {
        o.material = bindOne(o.material);
      }
    });
  }

  function preloadCoreBase() {
    if (!canLoadWebTextures()) return Promise.resolve([]);
    return Promise.all(BASE_IDS.map((id) => loadBaseSet(id)));
  }

  return {
    BASE_IDS,
    SKIN_EMISSIVE_IDS,
    SLOT_RECIPES,
    canLoadWebTextures,
    loadWebP,
    loadBaseSet,
    loadSkinSet,
    getSlotMaterial,
    bindSceneMaterials,
    preloadCoreBase,
    onLoad(fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getStatus() {
      return {
        loadedBase: Object.keys(baseSetCache).filter((k) => {
          const s = baseSetCache[k];
          return s && (s.albedo || s.normal || s.mr);
        }),
        loadedSkins: Object.keys(skinSetCache).filter((k) => {
          const s = skinSetCache[k];
          return s && (s.albedo || s.normal || s.mr || s.emissive);
        }),
        failedCount: failedUrls.size,
      };
    },
  };
})();

const GLTFWeapons = (() => {
  const STORAGE_KEY = 'sandstorm_glb_enabled_v1';

  // 全量 27 款武器注册表（与 weapons.js / models.js 坐标与握姿对齐）
  const REGISTRY = {
    // ---- 突击步枪 (7) ----
    ak47:      { url: 'assets/models/weapons/ak47.glb',      label: 'AK-47',       cat: 'rifle',   conceptUrl: 'assets/concepts/ak47-turnaround.jpg', grip: [0, -0.045, 0],     guard: [0, 0.0, -0.37],      magWell: [0, -0.004, -0.17],  muzzle: [0, 0.035, -0.79],  eject: [0.03, 0.065, -0.12],  charmAnchor: [-0.026, 0.030, -0.28], statTrakAnchor: [-0.026, 0.040, -0.10] },
    m4a4:      { url: 'assets/models/weapons/m4a4.glb',      label: 'M4A4',        cat: 'rifle',   grip: [0, -0.045, 0],     guard: [0, 0.005, -0.33],    magWell: [0, -0.045, -0.155], muzzle: [0, 0.04, -0.68],   eject: [0.03, 0.05, -0.08],   charmAnchor: [-0.027, 0.032, -0.29], statTrakAnchor: [-0.027, 0.042, -0.10] },
    m4a1s:     { url: 'assets/models/weapons/m4a1s.glb',     label: 'M4A1-S',      cat: 'rifle',   grip: [0, -0.045, 0],     guard: [0, 0.005, -0.34],    magWell: [0, -0.045, -0.155], muzzle: [0, 0.04, -0.86],   eject: [0.03, 0.05, -0.08],   charmAnchor: [-0.027, 0.032, -0.30], statTrakAnchor: [-0.027, 0.042, -0.10] },
    aug:       { url: 'assets/models/weapons/aug.glb',       label: 'AUG',         cat: 'rifle',   scope: true, opticType: 'aug', opticEyeDist: 0.098, adsAnchor: [0, 0.123, -0.006], grip: [0, -0.048, 0], guard: [0, -0.055, -0.29], magWell: [0, -0.026, 0.125], muzzle: [0, 0.054, -0.61], eject: [0.028, 0.052, 0.11], charmAnchor: [-0.027, 0.030, -0.24], statTrakAnchor: [-0.028, 0.042, -0.05] },
    sg553:     { url: 'assets/models/weapons/sg553.glb',     label: 'SG 553',      cat: 'rifle',   scope: true, opticType: 'sg553', opticEyeDist: 0.104, adsAnchor: [0, 0.118, -0.02], grip: [0, -0.046, 0], guard: [0, 0.004, -0.35],  magWell: [0, -0.032, -0.165], muzzle: [0, 0.042, -0.71], eject: [0.03, 0.052, -0.10], charmAnchor: [-0.028, 0.036, -0.31], statTrakAnchor: [-0.027, 0.042, -0.12] },
    galil:     { url: 'assets/models/weapons/galil.glb',     label: 'Galil AR',    cat: 'rifle',   grip: [0, -0.045, 0],     guard: [0, 0.002, -0.37],    magWell: [0, -0.006, -0.17],  muzzle: [0, 0.036, -0.77],  eject: [0.03, 0.06, -0.11],   charmAnchor: [-0.026, 0.030, -0.28], statTrakAnchor: [-0.026, 0.040, -0.10] },
    famas:     { url: 'assets/models/weapons/famas.glb',     label: 'FAMAS',       cat: 'rifle',   grip: [0, -0.048, 0],     guard: [0, 0.002, -0.25],    magWell: [0, -0.018, 0.118],  muzzle: [0, 0.042, -0.60],  eject: [0.028, 0.055, 0.10],  charmAnchor: [-0.027, 0.032, -0.24], statTrakAnchor: [-0.027, 0.044, -0.05] },

    // ---- 狙击步枪 (2) ----
    awp:       { url: 'assets/models/weapons/awp.glb',       label: 'AWP',         cat: 'sniper',  scope: true, opticType: 'sniper', opticEyeDist: 0.095, adsAnchor: [0, 0.120, 0.06], grip: [0, -0.05, 0.02],  guard: [0, -0.012, -0.3], magWell: [0, -0.02, -0.08],  muzzle: [0, 0.05, -1.0],   eject: [0.03, 0.06, -0.04], charmAnchor: [-0.033, 0.022, -0.34], statTrakAnchor: [-0.028, 0.052, -0.08] },
    ssg08:     { url: 'assets/models/weapons/ssg08.glb',     label: 'SSG 08 鸟狙',  cat: 'sniper',  scope: true, opticType: 'sniper', opticEyeDist: 0.095, adsAnchor: [0, 0.112, 0.04], grip: [0, -0.05, 0.015], guard: [0, -0.01, -0.3],  magWell: [0, -0.022, -0.1],  muzzle: [0, 0.05, -0.9],   eject: [0.03, 0.06, -0.04], charmAnchor: [-0.028, 0.024, -0.28], statTrakAnchor: [-0.026, 0.050, -0.08] },

    // ---- 微冲 / 霰弹枪 (4) ----
    p90:       { url: 'assets/models/weapons/p90.glb',       label: 'P90',         cat: 'smg',     scope: true, opticType: 'holo', opticEyeDist: 0.088, adsAnchor: [0, 0.103, -0.256], grip: [0, -0.045, 0],     guard: [0, -0.032, -0.2],    magWell: [0, 0.072, -0.08],   muzzle: [0, 0.032, -0.43],  eject: [0.01, -0.035, 0.04], charmAnchor: [-0.026, 0.030, -0.22], statTrakAnchor: [-0.026, 0.036, -0.08] },
    mp9:       { url: 'assets/models/weapons/mp9.glb',       label: 'MP9',         cat: 'smg',     grip: [0, -0.045, 0],     guard: [0, -0.055, -0.168],  magWell: [0, -0.105, 0.01],   muzzle: [0, 0.035, -0.29],  eject: [0.025, 0.05, -0.06],  charmAnchor: [-0.025, 0.028, -0.18], statTrakAnchor: [-0.024, 0.040, -0.06] },
    nova:      { url: 'assets/models/weapons/nova.glb',      label: 'Nova 霰弹枪',  cat: 'shotgun', grip: [0, -0.045, 0],     guard: [0, 0.002, -0.36],    magWell: [0, -0.01, -0.14],   muzzle: [0, 0.048, -0.75],  eject: [0.03, 0.045, -0.11],  charmAnchor: [-0.027, 0.030, -0.22], statTrakAnchor: [-0.027, 0.038, -0.10] },
    xm1014:    { url: 'assets/models/weapons/xm1014.glb',    label: 'XM1014',      cat: 'shotgun', grip: [0, -0.045, 0],     guard: [0, 0.002, -0.36],    magWell: [0, -0.012, -0.13],  muzzle: [0, 0.05, -0.74],   eject: [0.032, 0.048, -0.10], charmAnchor: [-0.028, 0.024, -0.32], statTrakAnchor: [-0.029, 0.050, -0.04] },

    // ---- 手枪 (4) ----
    deagle:    { url: 'assets/models/weapons/deagle.glb',    label: '沙漠之鹰',     cat: 'pistol',  pistol: true, grip: [0, -0.05, 0.03], guard: [-0.012, -0.065, 0.03], magWell: [0, -0.1, 0.035], muzzle: [0, 0.055, -0.235], eject: [0.02, 0.065, -0.05], charmAnchor: [-0.018, 0.022, -0.12], statTrakAnchor: [-0.020, 0.040, -0.06] },
    usp:       { url: 'assets/models/weapons/usp.glb',       label: 'USP-S',       cat: 'pistol',  pistol: true, grip: [0, -0.05, 0.03], guard: [-0.012, -0.065, 0.03], magWell: [0, -0.1, 0.035], muzzle: [0, 0.05, -0.34],   eject: [0.02, 0.065, -0.05], charmAnchor: [-0.018, 0.022, -0.12], statTrakAnchor: [-0.019, 0.038, -0.06] },
    p250:      { url: 'assets/models/weapons/p250.glb',      label: 'P250',        cat: 'pistol',  pistol: true, grip: [0, -0.05, 0.03], guard: [-0.012, -0.065, 0.03], magWell: [0, -0.1, 0.035], muzzle: [0, 0.052, -0.19],  eject: [0.02, 0.065, -0.05], charmAnchor: [-0.017, 0.020, -0.10], statTrakAnchor: [-0.018, 0.036, -0.05] },
    glock:     { url: 'assets/models/weapons/glock.glb',     label: 'Glock-18',    cat: 'pistol',  pistol: true, grip: [0, -0.05, 0.03], guard: [-0.012, -0.065, 0.03], magWell: [0, -0.1, 0.035], muzzle: [0, 0.05, -0.17],   eject: [0.02, 0.065, -0.05], charmAnchor: [-0.017, 0.020, -0.10], statTrakAnchor: [-0.018, 0.036, -0.05] },

    // ---- 近战 / 特战 (4) ----
    butterfly: { url: 'assets/models/weapons/butterfly.glb', label: '蝴蝶刀',       cat: 'melee',   grip: [0, -0.002, 0.012], guard: [0, 0, -0.12],        muzzle: [0, 0, -0.19],      eject: [0, 0, 0], charmAnchor: [-0.014, 0.0, 0.06] },
    karambit:  { url: 'assets/models/weapons/karambit.glb',  label: '爪子刀',       cat: 'melee',   grip: [0, -0.002, -0.005],guard: [0, 0, -0.12],        muzzle: [0, -0.03, -0.25],  eject: [0, 0, 0], charmAnchor: [-0.014, -0.01, 0.04] },
    knife:     { url: 'assets/models/weapons/knife.glb',     label: '战术匕首',     cat: 'melee',   grip: [0, -0.002, 0],     guard: [0, 0, -0.12],        muzzle: [0, 0, -0.27],      eject: [0, 0, 0], charmAnchor: [-0.014, 0.0, 0.05] },
    zeus:      { url: 'assets/models/weapons/zeus.glb',      label: 'Zeus x27',    cat: 'melee',   pistol: true, grip: [0, -0.048, 0.02], guard: [-0.012, -0.062, 0.02], muzzle: [0, 0.048, -0.235], eject: [0, 0.048, -0.18], charmAnchor: [-0.020, 0.020, -0.10] },

    // ---- 投掷物 / C4 (6) ----
    he:        { url: 'assets/models/weapons/he.glb',        label: '高爆手雷 HE',  cat: 'utility', grip: [0, 0, 0],          guard: [0, 0, 0],            muzzle: [0, 0.08, 0],       eject: [0, 0, 0] },
    flash:     { url: 'assets/models/weapons/flash.glb',     label: '闪光弹',       cat: 'utility', grip: [0, 0, 0],          guard: [0, 0, 0],            muzzle: [0, 0.08, 0],       eject: [0, 0, 0] },
    smoke:     { url: 'assets/models/weapons/smoke.glb',     label: '烟雾弹',       cat: 'utility', grip: [0, 0, 0],          guard: [0, 0, 0],            muzzle: [0, 0.08, 0],       eject: [0, 0, 0] },
    molotov:   { url: 'assets/models/weapons/molotov.glb',   label: '燃烧弹',       cat: 'utility', grip: [0, -0.01, 0],      guard: [0, 0, 0],            muzzle: [0, 0.19, 0],       eject: [0, 0, 0] },
    decoy:     { url: 'assets/models/weapons/decoy.glb',     label: '诱饵弹',       cat: 'utility', grip: [0, 0, 0],          guard: [0, 0, 0],            muzzle: [0, 0.08, 0],       eject: [0, 0, 0] },
    c4:        { url: 'assets/models/weapons/c4.glb',        label: 'C4 炸弹',      cat: 'utility', grip: [0, -0.03, 0.04],   guard: [-0.08, 0, 0.03],     muzzle: [0, 0.09, 0],       eject: [0, 0, 0] },
  };

  const CORE_PRELOAD_IDS = ['ak47', 'm4a4', 'usp', 'glock', 'butterfly', 'awp', 'deagle', 'c4'];

  let enabled = true;
  if (typeof Settings !== 'undefined' && Settings.data && typeof Settings.data.glbModels === 'boolean') {
    enabled = Settings.data.glbModels;
  } else {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === '0' || saved === 'false') enabled = false;
    } catch (e) { /* noop */ }
  }

  const cache = Object.create(null);    // id -> { scene, stats, cfg, fileBytes }
  const loading = Object.create(null);  // id -> Promise
  const failed = new Set();
  const listeners = new Set();

  function notify(id) {
    listeners.forEach((fn) => {
      try { fn(id); } catch (e) { /* noop */ }
    });
  }

  function createLoader() {
    if (typeof THREE === 'undefined' || typeof THREE.GLTFLoader !== 'function') return null;
    const loader = new THREE.GLTFLoader();
    // 使用 TextureLoader（<img> 解码走 img-src blob:），避免 ImageBitmapLoader 触发严格 connect-src 'self' CSP
    loader.register((parser) => {
      parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
      if (parser.options && parser.options.crossOrigin) {
        parser.textureLoader.setCrossOrigin(parser.options.crossOrigin);
      }
      return { name: 'SANDSTORM_CSP_SAFE_TEX' };
    });
    return loader;
  }

  function findNodeByHints(root, patterns, preferNonMesh = false) {
    let foundMesh = null;
    let foundEmpty = null;
    root.traverse((o) => {
      if (!o.name) return;
      const nm = o.name.toLowerCase();
      for (let i = 0; i < patterns.length; i++) {
        if (patterns[i].test(nm)) {
          if (!o.isMesh) {
            if (!foundEmpty) foundEmpty = o;
          } else if (!foundMesh) {
            foundMesh = o;
          }
          return;
        }
      }
    });
    if (preferNonMesh) return foundEmpty || foundMesh;
    return foundEmpty || foundMesh;
  }

  function collectStats(root, fileBytes = 0) {
    let vertices = 0;
    let triangles = 0;
    let drawCalls = 0;
    let embeddedTexCount = 0;
    const matSet = new Set();
    const texSet = new Set();
    const nodeNames = [];
    const slotNames = new Set();
    root.traverse((o) => {
      if (o.name) nodeNames.push(o.name);
      if (o.isMesh && o.geometry) {
        drawCalls++;
        const pos = o.geometry.attributes && o.geometry.attributes.position;
        if (pos) vertices += pos.count;
        if (o.geometry.index) triangles += Math.round(o.geometry.index.count / 3);
        else if (pos) triangles += Math.round(pos.count / 3);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          matSet.add(m);
          if (m.name) slotNames.add(m.name);
          for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
            if (m[k]) {
              texSet.add(m[k]);
              if (k === 'map' && !FlowTextureLib.SLOT_RECIPES[m.name]) embeddedTexCount++;
            }
          }
        }
      }
    });
    const bflyPiv = findNodeByHints(root, [/^bflypiv$/, /^bfly_piv$/]);
    const bflyBlade = findNodeByHints(root, [/^bflyblade$/, /^bfly_blade$/]);
    const bflyBite = findNodeByHints(root, [/^bflybite$/, /^bfly_bite$/]);
    return {
      vertices,
      triangles,
      drawCalls,
      materials: matSet.size,
      textures: texSet.size,
      embeddedTextures: embeddedTexCount,
      fileBytes,
      nodeNames,
      slotNames: Array.from(slotNames),
      rigBound: {
        mag: !!findNodeByHints(root, [/^mag$/, /magazine/, /^ak.*mag/]),
        bolt: !!findNodeByHints(root, [/^bolt$/, /charging/, /carrier/]),
        slide: !!findNodeByHints(root, [/^slide$/]),
        pump: !!findNodeByHints(root, [/^pump$/, /forend/]),
        muzzle: !!findNodeByHints(root, [/^muzzle/, /barrel_tip/]),
        eject: !!findNodeByHints(root, [/^eject/, /shell_port/]),
        bfly: !!(bflyBlade && bflyBite) || !!bflyPiv,
        karambit: !!findNodeByHints(root, [/^karambit$/, /^karambit_piv$/]),
        pin: !!findNodeByHints(root, [/^pin$/, /^grenade_pin$/]),
        flame: !!findNodeByHints(root, [/^flame$/, /^moly_flame$/]),
        charge: !!findNodeByHints(root, [/^charge$/, /^zeus_charge$/]),
        spark: !!findNodeByHints(root, [/^spark$/, /^zeus_spark$/]),
      },
    };
  }

  function tuneLoadedScene(scene) {
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = false;
      if (o.geometry) {
        if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
        o.geometry.userData = Object.assign({}, o.geometry.userData, { shared: true });
      }
    });
    FlowTextureLib.bindSceneMaterials(scene);
  }

  // 五区材质槽精准换肤：Primary_* / Accent_* / Blade_* / Grip_* / Keep_*（兼容 v5.0 磨损度与流光 Shader 皮肤）
  function applySkinToGLB(root, skinId, wear = 0) {
    if (!skinId || skinId === 'default' || typeof Skins === 'undefined' || typeof Skins.mats !== 'function') return;
    const sm = Skins.mats(skinId, wear);
    if (!sm) return;
    const gripMat = sm.grip || FlowTextureLib.getSlotMaterial('Grip_grip_checkered') || sm.accent;

    const mapMat = (mat, meshName) => {
      if (!mat) return mat;
      const mName = mat.name || '';
      const lowM = mName.toLowerCase();
      const lowAll = (mName + ' ' + (meshName || '')).toLowerCase();

      // 1. Keep_* 或光学/夜光/火焰/屏幕/引线/抛光机框 -> 永远保持原样
      if (lowM.startsWith('keep_') || /tritium|glow|sight|lens|glass|moly_flame|moly_liquid|moly_cloth|c4_screen|wire_|bolt_chrome/.test(lowAll)) {
        return mat;
      }
      // 2. Blade_* -> 刀刃高镜面皮肤材质
      if (lowM.startsWith('blade_') || /\bblade\b/.test(lowAll)) {
        return sm.blade;
      }
      // 3. Grip_* -> 深色防滑战术握把（保持整枪层次感）
      if (lowM.startsWith('grip_') || /grip_checkered|bakelite|rubber|buttpad/.test(lowAll)) {
        return gripMat;
      }
      // 4. Accent_* -> 辅色金属配件（弹匣/导轨/枪管/消音器）
      if (lowM.startsWith('accent_') || (!lowM.startsWith('primary_') && /mag|machined|rail|suppressor|muzzle|barrel|dark/.test(lowAll))) {
        return sm.accent;
      }
      // 5. Primary_* 或外部未命名主体 -> 皮肤主涂装
      return sm.primary;
    };

    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      if (Array.isArray(o.material)) {
        o.material = o.material.map((m) => mapMat(m, o.name));
      } else {
        o.material = mapMat(o.material, o.name);
      }
    });
  }

  function buildWeaponHandle(entry, id, skinId, wear = 0) {
    const cfg = entry.cfg || {};
    const root = new THREE.Group();
    const cloned = entry.scene.clone(true);
    if (cfg.scale && cfg.scale !== 1) cloned.scale.setScalar(cfg.scale);
    if (cfg.rotation) cloned.rotation.set(cfg.rotation[0] || 0, cfg.rotation[1] || 0, cfg.rotation[2] || 0);
    if (cfg.offset) cloned.position.set(cfg.offset[0] || 0, cfg.offset[1] || 0, cfg.offset[2] || 0);
    root.add(cloned);

    applySkinToGLB(cloned, skinId, wear);
    root.updateMatrixWorld(true);

    const getLocalPos = (obj, fallback) => {
      if (!obj) return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
      const v = new THREE.Vector3();
      obj.getWorldPosition(v);
      root.worldToLocal(v);
      return v;
    };

    const magNode = findNodeByHints(cloned, [/^mag$/, /magazine/, /_mag$/]);
    const boltNode = findNodeByHints(cloned, [/^bolt$/, /charging/, /carrier/]);
    const slideNode = findNodeByHints(cloned, [/^slide$/]);
    const pumpNode = findNodeByHints(cloned, [/^pump$/, /forend/]);
    const muzzleNodeFound = findNodeByHints(cloned, [/^muzzle/, /barrel_tip/], true);
    const ejectNodeFound = findNodeByHints(cloned, [/^eject/, /shell_port/], true);
    const gripNodeFound = findNodeByHints(cloned, [/^grip$/, /^grip_ik$/], true);
    const guardNodeFound = findNodeByHints(cloned, [/^guard$/, /handguard_ik/], true);

    const bflyPiv = findNodeByHints(cloned, [/^bflypiv$/, /^bfly_piv$/]);
    const bflyBlade = findNodeByHints(cloned, [/^bflyblade$/, /^bfly_blade$/]);
    const bflyBite = findNodeByHints(cloned, [/^bflybite$/, /^bfly_bite$/]);
    const bfly = (bflyBlade && bflyBite)
      ? { piv: bflyPiv || bflyBlade.parent || cloned, blade: bflyBlade, bite: bflyBite }
      : null;

    const karambitNode = findNodeByHints(cloned, [/^karambit$/, /^karambit_piv$/]);
    const pinNode = findNodeByHints(cloned, [/^pin$/, /^grenade_pin$/]);
    const flameNode = findNodeByHints(cloned, [/^flame$/, /^moly_flame$/]);
    const chargeNode = findNodeByHints(cloned, [/^charge$/, /^zeus_charge$/]);
    const sparkNode = findNodeByHints(cloned, [/^spark$/, /^zeus_spark$/]);

    const muzzlePos = getLocalPos(muzzleNodeFound, cfg.muzzle || [0, 0.036, -0.79]);
    const ejectPos = getLocalPos(ejectNodeFound, cfg.eject || [0.03, 0.064, -0.125]);
    const gripPos = getLocalPos(gripNodeFound, cfg.grip || [0, -0.045, 0]);
    const guardPos = getLocalPos(guardNodeFound, cfg.guard || [0, 0, -0.375]);
    const magWellPos = magNode
      ? getLocalPos(magNode, cfg.magWell || [0, -0.004, -0.17])
      : new THREE.Vector3(...(cfg.magWell || [0, -0.004, -0.17]));

    const muzzle = new THREE.Object3D();
    muzzle.position.copy(muzzlePos);
    root.add(muzzle);

    const eject = new THREE.Object3D();
    eject.position.copy(ejectPos);
    root.add(eject);

    let adsAnchor = null;
    if (cfg.adsAnchor) {
      adsAnchor = new THREE.Object3D();
      adsAnchor.name = 'adsAnchor';
      adsAnchor.position.set(cfg.adsAnchor[0], cfg.adsAnchor[1], cfg.adsAnchor[2]);
      root.add(adsAnchor);
    }

    let charmAnchor = null;
    if (cfg.charmAnchor) {
      charmAnchor = new THREE.Object3D();
      charmAnchor.name = 'charmAnchor';
      charmAnchor.position.set(cfg.charmAnchor[0], cfg.charmAnchor[1], cfg.charmAnchor[2]);
      root.add(charmAnchor);
    }

    let statTrakAnchor = null;
    if (cfg.statTrakAnchor) {
      statTrakAnchor = new THREE.Object3D();
      statTrakAnchor.name = 'statTrakAnchor';
      statTrakAnchor.position.set(cfg.statTrakAnchor[0], cfg.statTrakAnchor[1], cfg.statTrakAnchor[2]);
      root.add(statTrakAnchor);
    }

    return {
      group: root,
      muzzle,
      eject,
      mag: magNode || null,
      slide: slideNode || null,
      bolt: boltNode || null,
      pump: pumpNode || null,
      bfly,
      karambit: karambitNode || null,
      pin: pinNode || null,
      flame: flameNode || null,
      charge: chargeNode || null,
      spark: sparkNode || null,
      opticRoot: null,
      adsAnchor,
      opticType: cfg.opticType || null,
      opticEyeDist: cfg.opticEyeDist || 0.125,
      reticleMat: null,
      charmAnchor,
      charmPivot: null,
      statTrakAnchor,
      statTrak: null,
      grip: gripPos,
      guard: guardPos,
      magWell: magWellPos,
      id,
      skinId: skinId || 'default',
      wear: Number(wear) || 0,
      wearApplied: true,
      pistol: !!cfg.pistol,
      scope: !!cfg.scope,
      isGLB: true,
      glbStats: entry.stats,
    };
  }

  function load(id) {
    const cfg = REGISTRY[id];
    if (!cfg) return Promise.resolve(null);
    if (cache[id]) return Promise.resolve(cache[id]);
    if (loading[id]) return loading[id];
    const loader = createLoader();
    if (!loader || typeof fetch !== 'function') return Promise.resolve(null);

    failed.delete(id);
    loading[id] = fetch(cfg.url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => new Promise((resolve, reject) => {
        loader.parse(buf, '', (gltf) => {
          tuneLoadedScene(gltf.scene);
          const stats = collectStats(gltf.scene, buf.byteLength);
          cache[id] = { scene: gltf.scene, stats, cfg, fileBytes: buf.byteLength };
          delete loading[id];
          notify(id);
          resolve(cache[id]);
        }, reject);
      }))
      .catch((err) => {
        failed.add(id);
        delete loading[id];
        console.warn(`[GLTFWeapons] 加载 ${id} (${cfg.url}) 失败，保持程序化回退：`, err);
        return null;
      });
    return loading[id];
  }

  function ensureLoaded(id) {
    if (!enabled || !REGISTRY[id] || cache[id] || loading[id] || failed.has(id)) return null;
    return load(id);
  }

  function loadWithConcurrency(ids, limit = 4) {
    const queue = ids.filter((id) => REGISTRY[id] && !cache[id] && !loading[id]);
    if (!queue.length) return Promise.resolve([]);
    const results = [];
    let cursor = 0;
    const worker = () => {
      if (cursor >= queue.length) return Promise.resolve();
      const id = queue[cursor++];
      return load(id).then((res) => {
        results.push(res);
        return worker();
      });
    };
    const workers = [];
    const n = Math.min(limit, queue.length);
    for (let i = 0; i < n; i++) workers.push(worker());
    return Promise.all(workers).then(() => results);
  }

  function preloadCore(extraIds = []) {
    if (!enabled) return Promise.resolve([]);
    const list = [];
    for (const id of [...extraIds, ...CORE_PRELOAD_IDS]) {
      if (REGISTRY[id] && !list.includes(id)) list.push(id);
    }
    return loadWithConcurrency(list, 3);
  }

  function preloadAll() {
    if (!enabled) return Promise.resolve([]);
    return loadWithConcurrency(Object.keys(REGISTRY), 4);
  }

  /**
   * 供预览工作台解析用户拖拽的本地 Tripo / Meshy / Hunyuan3D / Blender .glb 文件
   */
  function parseBuffer(arrayBuffer, opts = {}) {
    const loader = createLoader();
    if (!loader) return Promise.reject(new Error('THREE.GLTFLoader 未加载'));
    return new Promise((resolve, reject) => {
      loader.parse(arrayBuffer, '', (gltf) => {
        tuneLoadedScene(gltf.scene);
        const rawBox = new THREE.Box3().setFromObject(gltf.scene);
        const rawSize = rawBox.getSize(new THREE.Vector3());
        const rawCenter = rawBox.getCenter(new THREE.Vector3());
        const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 1e-4);
        const suggestedScale = (maxDim > 2.2 || maxDim < 0.25) ? +(1.05 / maxDim).toFixed(4) : 1;
        const stats = collectStats(gltf.scene, arrayBuffer.byteLength);
        stats.rawSize = [rawSize.x, rawSize.y, rawSize.z];
        stats.rawCenter = [rawCenter.x, rawCenter.y, rawCenter.z];
        stats.suggestedScale = suggestedScale;
        const baseCfg = (opts.id && REGISTRY[opts.id]) ? REGISTRY[opts.id] : {};
        const entry = {
          scene: gltf.scene,
          stats,
          cfg: Object.assign({
            scale: opts.autoNormalize ? suggestedScale : (opts.scale || 1),
            rotation: opts.rotation || [0, 0, 0],
            offset: opts.offset || [0, 0, 0],
            grip: baseCfg.grip || [0, -0.045, 0],
            guard: baseCfg.guard || [0, 0, -0.375],
            magWell: baseCfg.magWell || [0, -0.004, -0.17],
            muzzle: baseCfg.muzzle || [0, 0.036, -0.79],
            eject: baseCfg.eject || [0.03, 0.064, -0.125],
            pistol: !!baseCfg.pistol,
          }, opts),
          fileBytes: arrayBuffer.byteLength,
        };
        resolve({
          entry,
          stats,
          instantiate: (skinId = 'default') => buildWeaponHandle(entry, opts.id || 'custom', skinId),
        });
      }, reject);
    });
  }

  return {
    REGISTRY,
    CORE_PRELOAD_IDS,
    isEnabled() { return enabled; },
    setEnabled(flag) {
      const next = !!flag;
      if (enabled === next) return;
      enabled = next;
      try { localStorage.setItem(STORAGE_KEY, next ? '1' : '0'); } catch (e) { /* noop */ }
      if (next) {
        failed.clear();
        preloadCore();
      }
      notify(null);
    },
    hasRegistered(id) { return !!REGISTRY[id]; },
    isReady(id) { return !!cache[id]; },
    isLoading(id) { return !!loading[id]; },
    getStats(id) { return cache[id] ? cache[id].stats : null; },
    load,
    ensureLoaded,
    preloadCore,
    preloadAll,
    parseBuffer,
    instantiate(id, skinId = 'default', forceGLB = false, wear = 0) {
      if (!forceGLB && !enabled) return null;
      const entry = cache[id];
      if (!entry) return null;
      return buildWeaponHandle(entry, id, skinId, wear);
    },
    onReady(fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();

const GLTFCharacters = (() => {
  const BONE_NAMES = ['hips', 'spine', 'neck', 'head', 'shL', 'elL', 'shR', 'elR', 'hipL', 'knL', 'hipR', 'knR'];
  const BONE_INDEX_BY_LOW = Object.fromEntries(BONE_NAMES.map((n, i) => [n.toLowerCase(), i]));

  const CHAR_URLS = {
    CT: 'assets/models/characters/ct.glb',
    T: 'assets/models/characters/t.glb',
  };
  const ARMS_URLS = {
    CT: 'assets/models/arms/arms_ct.glb',
    T: 'assets/models/arms/arms_t.glb',
  };

  const IDENTITY_MAT4 = typeof THREE !== 'undefined' ? new THREE.Matrix4() : null;

  let enabled = typeof GLTFWeapons !== 'undefined' ? GLTFWeapons.isEnabled() : true;

  const charCache = Object.create(null);    // team -> { parts, stats, fileBytes }
  const charLoading = Object.create(null);  // team -> Promise
  const charFailed = new Set();
  const armsCache = Object.create(null);    // team -> { scene, nodes, stats, fileBytes }
  const armsLoading = Object.create(null);  // team -> Promise
  const armsFailed = new Set();
  const listeners = new Set();

  function normTeam(team) {
    return String(team || 'CT').toUpperCase() === 'T' ? 'T' : 'CT';
  }

  function notify(key) {
    listeners.forEach((fn) => {
      try { fn(key); } catch (e) { /* noop */ }
    });
  }

  function createLoader() {
    if (typeof THREE === 'undefined' || typeof THREE.GLTFLoader !== 'function') return null;
    const loader = new THREE.GLTFLoader();
    loader.register((parser) => {
      parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
      if (parser.options && parser.options.crossOrigin) {
        parser.textureLoader.setCrossOrigin(parser.options.crossOrigin);
      }
      return { name: 'SANDSTORM_CSP_SAFE_TEX' };
    });
    return loader;
  }

  function isIdentityMat4(m) {
    if (!m || !m.elements) return true;
    const e = m.elements;
    return (
      Math.abs(e[0] - 1) < 1e-5 && Math.abs(e[5] - 1) < 1e-5 &&
      Math.abs(e[10] - 1) < 1e-5 && Math.abs(e[15] - 1) < 1e-5 &&
      Math.abs(e[1]) < 1e-5 && Math.abs(e[2]) < 1e-5 && Math.abs(e[3]) < 1e-5 &&
      Math.abs(e[4]) < 1e-5 && Math.abs(e[6]) < 1e-5 && Math.abs(e[7]) < 1e-5 &&
      Math.abs(e[8]) < 1e-5 && Math.abs(e[9]) < 1e-5 && Math.abs(e[11]) < 1e-5 &&
      Math.abs(e[12]) < 1e-5 && Math.abs(e[13]) < 1e-5 && Math.abs(e[14]) < 1e-5
    );
  }

  /**
   * 将 glTF SkinnedMesh 集合的骨骼索引按 12 骨名称精确重映射到 Humanoid.skeleton 顺序 (0..11)
   * 返回可被多个 Humanoid 实例安全共享的几何与材质列表
   */
  function extractCharacterEntry(scene, fileBytes = 0) {
    scene.updateMatrixWorld(true);
    FlowTextureLib.bindSceneMaterials(scene);

    const parts = [];
    const seenBones = new Set();
    const matSet = new Set();
    const texSet = new Set();
    let vertices = 0;
    let triangles = 0;

    scene.traverse((o) => {
      if (!o.isSkinnedMesh || !o.geometry) return;
      const srcGeo = o.geometry;
      const geo = srcGeo.clone();
      if (!geo.attributes.normal) geo.computeVertexNormals();

      // 若原 glTF SkinnedMesh 带有非单位 bindMatrix，先烘焙至绑定姿态坐标空间
      if (o.bindMatrix && !isIdentityMat4(o.bindMatrix)) {
        geo.applyMatrix4(o.bindMatrix);
      }

      const skelBones = (o.skeleton && Array.isArray(o.skeleton.bones)) ? o.skeleton.bones : [];
      const remap = new Uint16Array(Math.max(1, skelBones.length));
      for (let i = 0; i < skelBones.length; i++) {
        const bName = (skelBones[i] && skelBones[i].name) || '';
        const low = bName.toLowerCase();
        const mapped = (low in BONE_INDEX_BY_LOW) ? BONE_INDEX_BY_LOW[low] : Math.min(i, BONE_NAMES.length - 1);
        remap[i] = mapped;
        if (low in BONE_INDEX_BY_LOW) seenBones.add(BONE_NAMES[mapped]);
      }

      const siAttr = geo.attributes.skinIndex;
      const swAttr = geo.attributes.skinWeight;
      if (siAttr && swAttr) {
        const count = siAttr.count;
        const nextIdx = new Uint16Array(count * 4);
        const nextW = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) {
          let w0 = swAttr.getX(i), w1 = swAttr.getY(i), w2 = swAttr.getZ(i), w3 = swAttr.getW(i);
          const i0 = skelBones.length ? remap[Math.min(skelBones.length - 1, Math.max(0, Math.round(siAttr.getX(i))))] : Math.round(siAttr.getX(i));
          const i1 = skelBones.length ? remap[Math.min(skelBones.length - 1, Math.max(0, Math.round(siAttr.getY(i))))] : Math.round(siAttr.getY(i));
          const i2 = skelBones.length ? remap[Math.min(skelBones.length - 1, Math.max(0, Math.round(siAttr.getZ(i))))] : Math.round(siAttr.getZ(i));
          const i3 = skelBones.length ? remap[Math.min(skelBones.length - 1, Math.max(0, Math.round(siAttr.getW(i))))] : Math.round(siAttr.getW(i));
          const sum = w0 + w1 + w2 + w3;
          if (sum > 1e-6) {
            const inv = 1 / sum;
            w0 *= inv; w1 *= inv; w2 *= inv; w3 *= inv;
          } else {
            w0 = 1; w1 = 0; w2 = 0; w3 = 0;
          }
          const k = i * 4;
          nextIdx[k] = i0; nextIdx[k + 1] = i1; nextIdx[k + 2] = i2; nextIdx[k + 3] = i3;
          nextW[k] = w0; nextW[k + 1] = w1; nextW[k + 2] = w2; nextW[k + 3] = w3;
        }
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(nextIdx, 4));
        geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(nextW, 4));
      }

      // 宽松固定角色包围球（中心 0.95m，半径 1.75m）覆盖蹲跑/伸臂动作，支持安全视锥剔除避免视野外全量蒙皮计算
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.75);
      geo.userData = Object.assign({}, geo.userData, { shared: true });

      const pos = geo.attributes.position;
      if (pos) vertices += pos.count;
      if (geo.index) triangles += Math.round(geo.index.count / 3);
      else if (pos) triangles += Math.round(pos.count / 3);

      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        matSet.add(m);
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
          if (m[k]) texSet.add(m[k]);
        }
      }

      parts.push({
        name: o.name || `char_part_${parts.length}`,
        geometry: geo,
        material: o.material,
      });
    });

    const stats = {
      vertices,
      triangles,
      drawCalls: parts.length,
      materials: matSet.size,
      textures: texSet.size,
      fileBytes,
      skinnedMeshCount: parts.length,
      boneCount: seenBones.size,
      boneNames: Array.from(seenBones),
    };
    return { parts, stats, fileBytes };
  }

  function findExactNode(root, targetName) {
    const low = targetName.toLowerCase();
    let hit = null;
    root.traverse((o) => {
      if (hit || !o.name) return;
      if (o.name.toLowerCase() === low) hit = o;
    });
    return hit;
  }

  function extractArmsEntry(scene, fileBytes = 0) {
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
      if (o.geometry) {
        if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
        o.geometry.userData = Object.assign({}, o.geometry.userData, { shared: true });
      }
    });
    FlowTextureLib.bindSceneMaterials(scene);

    const nodes = {
      sleeve: findExactNode(scene, 'Sleeve'),
      fistR: findExactNode(scene, 'FistR'),
      fistL: findExactNode(scene, 'FistL'),
      supportR: findExactNode(scene, 'SupportR'),
      supportL: findExactNode(scene, 'SupportL'),
    };

    let vertices = 0, triangles = 0, drawCalls = 0;
    const matSet = new Set();
    const texSet = new Set();
    scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      drawCalls++;
      const pos = o.geometry.attributes && o.geometry.attributes.position;
      if (pos) vertices += pos.count;
      if (o.geometry.index) triangles += Math.round(o.geometry.index.count / 3);
      else if (pos) triangles += Math.round(pos.count / 3);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        matSet.add(m);
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
          if (m[k]) texSet.add(m[k]);
        }
      }
    });

    const stats = {
      vertices,
      triangles,
      drawCalls,
      materials: matSet.size,
      textures: texSet.size,
      fileBytes,
      partsBound: {
        Sleeve: !!nodes.sleeve,
        FistR: !!nodes.fistR,
        FistL: !!nodes.fistL,
        SupportR: !!nodes.supportR,
        SupportL: !!nodes.supportL,
      },
    };
    return { scene, nodes, stats, fileBytes };
  }

  function loadCharacter(team) {
    const t = normTeam(team);
    if (charCache[t]) return Promise.resolve(charCache[t]);
    if (charLoading[t]) return charLoading[t];
    const loader = createLoader();
    if (!loader || typeof fetch !== 'function') return Promise.resolve(null);

    charFailed.delete(t);
    const url = CHAR_URLS[t];
    charLoading[t] = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => new Promise((resolve, reject) => {
        loader.parse(buf, '', (gltf) => {
          const entry = extractCharacterEntry(gltf.scene, buf.byteLength);
          if (!entry.parts.length) throw new Error('未在角色 .glb 中检测到有效 SkinnedMesh');
          charCache[t] = entry;
          delete charLoading[t];
          notify(t);
          resolve(entry);
        }, reject);
      }))
      .catch((err) => {
        charFailed.add(t);
        delete charLoading[t];
        console.warn(`[GLTFCharacters] 加载角色 ${t} (${url}) 失败，保持程序化回退：`, err);
        return null;
      });
    return charLoading[t];
  }

  function loadArms(team) {
    const t = normTeam(team);
    if (armsCache[t]) return Promise.resolve(armsCache[t]);
    if (armsLoading[t]) return armsLoading[t];
    const loader = createLoader();
    if (!loader || typeof fetch !== 'function') return Promise.resolve(null);

    armsFailed.delete(t);
    const url = ARMS_URLS[t];
    armsLoading[t] = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => new Promise((resolve, reject) => {
        loader.parse(buf, '', (gltf) => {
          const entry = extractArmsEntry(gltf.scene, buf.byteLength);
          if (!entry.nodes.sleeve || !entry.nodes.fistR || !entry.nodes.fistL || !entry.nodes.supportR || !entry.nodes.supportL) {
            throw new Error('1P 手臂 .glb 缺少必需节点 (Sleeve/FistR/FistL/SupportR/SupportL)');
          }
          armsCache[t] = entry;
          delete armsLoading[t];
          notify(`arms_${t}`);
          resolve(entry);
        }, reject);
      }))
      .catch((err) => {
        armsFailed.add(t);
        delete armsLoading[t];
        console.warn(`[GLTFCharacters] 加载 1P 手臂 ${t} (${url}) 失败，保持程序化回退：`, err);
        return null;
      });
    return armsLoading[t];
  }

  function ensureLoaded(team) {
    const t = normTeam(team);
    if (!enabled || charCache[t] || charLoading[t] || charFailed.has(t)) return null;
    return loadCharacter(t);
  }

  function ensureArmsLoaded(team) {
    const t = normTeam(team);
    if (!enabled || armsCache[t] || armsLoading[t] || armsFailed.has(t)) return null;
    return loadArms(t);
  }

  function preloadAll() {
    if (!enabled) return Promise.resolve([]);
    return Promise.all([
      loadCharacter('CT'),
      loadCharacter('T'),
      loadArms('CT'),
      loadArms('T'),
    ]);
  }

  /**
   * 将缓存的 12 骨平滑蒙皮网格绑定至 Humanoid 实例的实时 THREE.Skeleton
   * 关键：显式传入单位 bindMatrix，永不覆盖 Humanoid 构造时计算好的 bind-pose boneInverses！
   */
  function attachCharacter(humanoid, team, forceGLB = false) {
    if (!humanoid || !humanoid.root || !humanoid.skeleton) return null;
    if (!forceGLB && !enabled) return null;
    const t = normTeam(team || humanoid.team);
    const entry = charCache[t];
    if (!entry || !entry.parts || !entry.parts.length) return null;

    const shadowMat = humanoid._shadowOnly && typeof Models !== 'undefined' && Models.SHADOW_ONLY
      ? Models.SHADOW_ONLY
      : null;

    const isSmallTrimPart = (part) => {
      const nm = ((part && part.material && part.material.name) || (part && part.name) || '').toLowerCase();
      return nm.includes('lens') || nm.includes('accent_band') || nm.includes('glove') || nm.includes('skin') || nm.includes('wrap');
    };

    const attached = [];
    for (let i = 0; i < entry.parts.length; i++) {
      const p = entry.parts[i];
      const castSh = !isSmallTrimPart(p);
      // 仅主体大轮廓（布料/战术装具/下装）投射阴影，跳过镜片/袖标/手套/露肤/头巾等小件，削减 60%+ 蒙皮阴影 DrawCall
      if (shadowMat && !castSh) continue;
      const mesh = new THREE.SkinnedMesh(p.geometry, shadowMat || p.material);
      mesh.name = p.name;
      mesh.castShadow = castSh;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      if (humanoid.layer != null) mesh.layers.set(humanoid.layer);
      humanoid.root.add(mesh);
      // 必须传入单位 Matrix4，避免热替换时 SkinnedMesh.bind() 重算 boneInverses 破坏活跃姿态
      mesh.bind(humanoid.skeleton, IDENTITY_MAT4 || new THREE.Matrix4());
      attached.push(mesh);
    }
    return attached;
  }

  function cloneArmNode(src) {
    const c = src.clone(true);
    c.position.set(0, 0, 0);
    c.rotation.set(0, 0, 0);
    c.scale.set(1, 1, 1);
    c.visible = true;
    c.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false;
      }
    });
    return c;
  }

  function getArms(team, forceGLB = false) {
    if (!forceGLB && !enabled) return null;
    const t = normTeam(team);
    const entry = armsCache[t];
    if (!entry || !entry.nodes) return null;
    const n = entry.nodes;
    if (!n.sleeve || !n.fistR || !n.fistL || !n.supportR || !n.supportL) return null;
    return {
      sleeve: cloneArmNode(n.sleeve),
      fistR: cloneArmNode(n.fistR),
      fistL: cloneArmNode(n.fistL),
      supportR: cloneArmNode(n.supportR),
      supportL: cloneArmNode(n.supportL),
      stats: entry.stats,
    };
  }

  return {
    BONE_NAMES,
    CHAR_URLS,
    ARMS_URLS,
    isEnabled() { return enabled; },
    setEnabled(flag) {
      const next = !!flag;
      if (enabled === next) return;
      enabled = next;
      if (next) {
        charFailed.clear();
        armsFailed.clear();
        preloadAll();
      }
      notify(null);
    },
    isReady(team) { return !!charCache[normTeam(team)]; },
    isReadyArms(team) { return !!armsCache[normTeam(team)]; },
    getCharStats(team) { const e = charCache[normTeam(team)]; return e ? e.stats : null; },
    getArmsStats(team) { const e = armsCache[normTeam(team)]; return e ? e.stats : null; },
    loadCharacter,
    loadArms,
    ensureLoaded,
    ensureArmsLoaded,
    preloadAll,
    attachCharacter,
    getArms,
    // 供单元测试或运行时注入已解析的 glTF 场景
    registerCharacterFromScene(team, scene, fileBytes = 0) {
      const t = normTeam(team);
      const entry = extractCharacterEntry(scene, fileBytes);
      charCache[t] = entry;
      notify(t);
      return entry;
    },
    clearCache(team) {
      if (team) {
        const t = normTeam(team);
        delete charCache[t];
        delete armsCache[t];
      } else {
        for (const k of Object.keys(charCache)) delete charCache[k];
        for (const k of Object.keys(armsCache)) delete armsCache[k];
      }
    },
    onReady(fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
