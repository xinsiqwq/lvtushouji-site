'use strict';
// ======================================================================
//  weather-presets.js —— F08 6 套气候与时段预设系统
//    · 严格 IIFE 封装，仅暴露 window.WeatherPresets（零全局泄漏）
//    · 6 套完整预设：noon(正午) / sunset(金色黄昏) / rainstorm(暴雨) /
//      night(夜间) / morning_fog(晨雾) / sandstorm(沙尘) + default(地图默认)
//    · 匹配太阳高度/色温、半球环境光、雾效遮挡、湿地反射/粗糙度调制、风雷音效与粒子
//    · 严格遵守 AGENTS.md：深空地图(weather === 'space')绝不打开白天 THREE.Sky；
//      标准竞技排位房严格锁定 default；本地画质/自适应降级绝不削弱雾效遮挡！
// ======================================================================
(function (globalScope) {
  const PRESET_IDS = Object.freeze([
    'default',
    'noon',
    'sunset',
    'rainstorm',
    'night',
    'morning_fog',
    'sandstorm',
  ]);
  const VALID_SET = new Set(PRESET_IDS);

  const PRESETS = Object.freeze({
    noon: Object.freeze({
      id: 'noon',
      name: '正午',
      en: 'Noon',
      desc: '高阳晴空，高对比锐利阴影与干爽微风',
      el: 64,
      az: 28,
      sunColor: 0xfff5e4,
      sun: 3.15,
      hemiSky: 0xaad4ff,
      hemiGround: 0xaa9070,
      hemi: 1.05,
      fogColor: Object.freeze([0.85, 0.89, 0.94]),
      fogDensity: 0.0022,
      turbidity: 2.2,
      rayleigh: 0.9,
      mie: 0.0025,
      env: 1.25,
      ground: Object.freeze([0.46, 0.38, 0.27]),
      tintHi: Object.freeze([0.016, 0.010, -0.006]),
      tintLo: Object.freeze([-0.006, 0.0, 0.010]),
      weatherParticle: 'noon',
      audioPreset: 'noon',
      wetRoughnessScale: 1.0,
      wetEnvBoost: 1.0,
      thunderEnabled: false,
      ambientLampBoost: 0.9,
    }),
    sunset: Object.freeze({
      id: 'sunset',
      name: '金色黄昏',
      en: 'Golden Sunset',
      desc: '低斜金阳与长影，暖橙天际线与晚风余晖',
      el: 14,
      az: 74,
      sunColor: 0xffa652,
      sun: 2.65,
      hemiSky: 0xffb88c,
      hemiGround: 0x5c3e32,
      hemi: 0.82,
      fogColor: Object.freeze([0.86, 0.60, 0.44]),
      fogDensity: 0.0046,
      turbidity: 6.2,
      rayleigh: 2.4,
      mie: 0.012,
      env: 0.95,
      ground: Object.freeze([0.42, 0.28, 0.19]),
      tintHi: Object.freeze([0.032, 0.010, -0.018]),
      tintLo: Object.freeze([-0.012, -0.005, 0.018]),
      weatherParticle: 'sunset',
      audioPreset: 'sunset',
      wetRoughnessScale: 1.0,
      wetEnvBoost: 1.02,
      thunderEnabled: false,
      ambientLampBoost: 1.15,
    }),
    rainstorm: Object.freeze({
      id: 'rainstorm',
      name: '暴雨',
      en: 'Rainstorm',
      desc: '倾盆大雨、远雷滚鸣与湿滑路面高光反射',
      el: 26,
      az: -42,
      sunColor: 0x9ab4d4,
      sun: 1.35,
      hemiSky: 0x627894,
      hemiGround: 0x2e3640,
      hemi: 0.78,
      fogColor: Object.freeze([0.32, 0.38, 0.46]),
      fogDensity: 0.0078,
      turbidity: 9.5,
      rayleigh: 0.7,
      mie: 0.015,
      env: 0.72,
      ground: Object.freeze([0.22, 0.25, 0.30]),
      tintHi: Object.freeze([-0.012, 0.002, 0.018]),
      tintLo: Object.freeze([-0.014, -0.004, 0.022]),
      weatherParticle: 'rainstorm',
      audioPreset: 'rainstorm',
      wetRoughnessScale: 0.52,
      wetEnvBoost: 1.65,
      thunderEnabled: true,
      ambientLampBoost: 1.32,
    }),
    night: Object.freeze({
      id: 'night',
      name: '夜间',
      en: 'Night',
      desc: '冷蓝月光与夜色轮廓，保持清晰战术辨识度',
      el: 34,
      az: -115,
      sunColor: 0x7ba4e0,
      sun: 1.15,
      hemiSky: 0x354d7a,
      hemiGround: 0x1c2434,
      hemi: 0.68,
      fogColor: Object.freeze([0.10, 0.14, 0.22]),
      fogDensity: 0.0062,
      turbidity: 1.8,
      rayleigh: 0.28,
      mie: 0.003,
      env: 0.56,
      ground: Object.freeze([0.14, 0.18, 0.26]),
      tintHi: Object.freeze([-0.016, 0.0, 0.024]),
      tintLo: Object.freeze([-0.012, -0.002, 0.026]),
      weatherParticle: 'night',
      audioPreset: 'night',
      wetRoughnessScale: 0.92,
      wetEnvBoost: 1.08,
      thunderEnabled: false,
      ambientLampBoost: 1.48,
    }),
    morning_fog: Object.freeze({
      id: 'morning_fog',
      name: '晨雾',
      en: 'Morning Fog',
      desc: '清晨柔和漫射与浓密薄雾，全端一致视距遮挡',
      el: 22,
      az: 46,
      sunColor: 0xffead0,
      sun: 1.85,
      hemiSky: 0xc8d8e6,
      hemiGround: 0x7a807c,
      hemi: 0.96,
      fogColor: Object.freeze([0.76, 0.81, 0.85]),
      fogDensity: 0.0128,
      turbidity: 7.5,
      rayleigh: 1.3,
      mie: 0.018,
      env: 0.88,
      ground: Object.freeze([0.38, 0.40, 0.42]),
      tintHi: Object.freeze([0.008, 0.010, 0.012]),
      tintLo: Object.freeze([-0.004, 0.006, 0.014]),
      weatherParticle: 'morning_fog',
      audioPreset: 'morning_fog',
      wetRoughnessScale: 0.82,
      wetEnvBoost: 1.15,
      thunderEnabled: false,
      ambientLampBoost: 1.12,
    }),
    sandstorm: Object.freeze({
      id: 'sandstorm',
      name: '沙尘',
      en: 'Sandstorm',
      desc: '狂风卷沙、赭黄风霾与持续风沙呼啸',
      el: 38,
      az: 52,
      sunColor: 0xffc682,
      sun: 2.15,
      hemiSky: 0xd9b07e,
      hemiGround: 0x875e3c,
      hemi: 0.88,
      fogColor: Object.freeze([0.78, 0.63, 0.44]),
      fogDensity: 0.0112,
      turbidity: 11.5,
      rayleigh: 1.8,
      mie: 0.022,
      env: 0.84,
      ground: Object.freeze([0.46, 0.34, 0.22]),
      tintHi: Object.freeze([0.026, 0.012, -0.016]),
      tintLo: Object.freeze([0.014, 0.004, -0.014]),
      weatherParticle: 'sandstorm',
      audioPreset: 'sandstorm',
      wetRoughnessScale: 1.05,
      wetEnvBoost: 0.92,
      thunderEnabled: false,
      ambientLampBoost: 1.08,
    }),
  });

  const DEFAULT_META = Object.freeze({
    id: 'default',
    name: '默认',
    en: 'Map Default',
    desc: '沿用地图原设气候与光照',
  });

  let activeState = {
    requestedPreset: 'default',
    effectivePreset: 'default',
    mapId: 'dust',
    locked: false,
    weather: 'dust',
    fogDensity: 0.004,
    wetActive: false,
    skyVisible: true,
    occlusionLocked: true,
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function normalize(raw) {
    if (typeof raw !== 'string') return 'default';
    const k = raw.trim().toLowerCase();
    return VALID_SET.has(k) ? k : 'default';
  }

  function getPresetList() {
    return [
      { id: DEFAULT_META.id, name: DEFAULT_META.name, en: DEFAULT_META.en, desc: DEFAULT_META.desc },
      ...Object.keys(PRESETS).map((k) => ({
        id: PRESETS[k].id,
        name: PRESETS[k].name,
        en: PRESETS[k].en,
        desc: PRESETS[k].desc,
      })),
    ];
  }

  const DEEP_SPACE_MAPS = new Set(['orbital', 'iwanna', 'lost_station']);
  const COMP_WEATHER_MODES = new Set(['comp', 'wingman', 'elimination']);

  function isDeepSpaceMap(mapId) {
    const m = typeof mapId === 'string' ? mapId.trim().toLowerCase() : '';
    return DEEP_SPACE_MAPS.has(m);
  }

  // 与后端 isSandstormWeatherLocked 对齐：
  // 1) 深空地图（orbital / iwanna / lost_station）与跑酷模式（parkour）始终锁定默认气候；
  // 2) 标准竞技排位房（comp / wingman / elimination 且 isRankedStandard）锁定默认气候；
  // 3) 非竞技模式（tdm / deathmatch / ffa / domination / heist 等）即使 isRankedStandard=true 也不锁定。
  function isRankedLocked(opts) {
    if (!opts || typeof opts !== 'object') return false;
    const mapId = typeof opts.map === 'string' ? opts.map : (typeof opts.mapId === 'string' ? opts.mapId : '');
    const mode = typeof opts.mode === 'string' ? opts.mode.trim().toLowerCase() : '';
    if (isDeepSpaceMap(mapId) || mode === 'parkour') return true;
    const isCompMode = COMP_WEATHER_MODES.has(mode);
    if (opts.isRankedStandard === true || opts.ranked === true) {
      return isCompMode || !mode;
    }
    if (opts.isRankedStandard === false) return false;
    if ((opts.online || opts.isRoom) && isCompMode) {
      const hasCustomRule = Boolean(
        opts.sameLoadout ||
        opts.extendedKits ||
        opts.infiniteNades ||
        opts.presetId ||
        opts.coopMode ||
        opts.lowGrav ||
        (Array.isArray(opts.mutators) && opts.mutators.length > 0)
      );
      return !hasCustomRule;
    }
    return false;
  }

  function getEffectiveFogDensity(baseDensity) {
    // 反作弊铁律：本地画质设置或 AdaptiveGfx 绝不可削减气候雾效遮挡密度
    const d = Number(baseDensity);
    return Number.isFinite(d) && d >= 0 ? d : 0;
  }

  function resolveForMap(mapMeta, requestedPreset, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const map = mapMeta && typeof mapMeta === 'object' ? mapMeta : {};
    const mapId = typeof map.id === 'string' ? map.id : (typeof mapMeta === 'string' ? mapMeta : (typeof o.map === 'string' ? o.map : (typeof o.mapId === 'string' ? o.mapId : 'dust')));
    const baseWeather = typeof map.weather === 'string' && map.weather ? map.weather : 'dust';
    const isSpaceMap = baseWeather === 'space' || isDeepSpaceMap(mapId);
    const locked = isSpaceMap || isRankedLocked(Object.assign({ map: mapId }, o));
    const normReq = normalize(requestedPreset);
    const effective = locked ? 'default' : normReq;
    const baseLighting = (map.lighting && typeof map.lighting === 'object') ? map.lighting : {
      el: 44, az: 38, sunColor: 0xffe4c0, sun: 2.8,
      hemiSky: 0xb9cfff, hemiGround: 0x9b7e5c, hemi: 0.9,
      fogColor: [0.85, 0.78, 0.69], fogDensity: 0.004,
      turbidity: 4.0, rayleigh: 1.2, mie: 0.005, env: 1.0,
      ground: [0.4, 0.31, 0.2], tintHi: [0.014, 0.006, -0.012], tintLo: [-0.01, 0, 0.014],
    };

    if (effective === 'default' || !PRESETS[effective]) {
      const fogD = getEffectiveFogDensity(baseLighting.fogDensity);
      return {
        mapId,
        requestedPreset: normReq,
        effectivePreset: 'default',
        locked,
        isSpaceMap,
        skyVisible: !isSpaceMap,
        weather: baseWeather,
        audioPreset: baseWeather,
        wetRoughnessScale: 1.0,
        wetEnvBoost: 1.0,
        wetActive: false,
        thunderEnabled: false,
        ambientLampBoost: 1.0,
        occlusionLocked: true,
        lighting: Object.assign({}, baseLighting, {
          fogColor: Array.isArray(baseLighting.fogColor) ? baseLighting.fogColor.slice(0, 3) : [0.85, 0.78, 0.69],
          fogDensity: fogD,
        }),
      };
    }

    const p = PRESETS[effective];
    // AGENTS.md 强约束：深空地图严禁开启白天 THREE.Sky，且保持 weather === 'space' 粒子与暗景规范
    if (isSpaceMap) {
      const safeFogD = getEffectiveFogDensity(Math.min(p.fogDensity, Math.max(baseLighting.fogDensity || 0.002, 0.0045)));
      return {
        mapId,
        requestedPreset: normReq,
        effectivePreset: effective,
        locked,
        isSpaceMap: true,
        skyVisible: false,
        weather: 'space',
        audioPreset: 'space',
        wetRoughnessScale: 1.0,
        wetEnvBoost: 1.0,
        wetActive: false,
        thunderEnabled: false,
        ambientLampBoost: 1.0,
        occlusionLocked: true,
        lighting: Object.assign({}, baseLighting, {
          sunColor: p.sunColor,
          sun: clamp((baseLighting.sun || 1.6) * (p.sun / 2.4), 0.75, 2.2),
          hemiSky: p.hemiSky,
          hemiGround: p.hemiGround,
          fogColor: Array.isArray(baseLighting.fogColor) ? baseLighting.fogColor.slice(0, 3) : [0.02, 0.03, 0.06],
          fogDensity: safeFogD,
          tintHi: p.tintHi.slice(0, 3),
          tintLo: p.tintLo.slice(0, 3),
        }),
      };
    }

    // 常规地图：按预设完整覆盖太阳高度/色温、半球光、雾效（不可削弱）、湿度反射与气候音效
    const lighting = Object.assign({}, baseLighting, {
      el: p.el,
      az: p.az,
      sunColor: p.sunColor,
      sun: p.sun,
      hemiSky: p.hemiSky,
      hemiGround: p.hemiGround,
      hemi: p.hemi,
      fogColor: p.fogColor.slice(0, 3),
      fogDensity: getEffectiveFogDensity(p.fogDensity),
      turbidity: p.turbidity,
      rayleigh: p.rayleigh,
      mie: p.mie,
      env: p.env,
      ground: p.ground.slice(0, 3),
      tintHi: p.tintHi.slice(0, 3),
      tintLo: p.tintLo.slice(0, 3),
    });

    return {
      mapId,
      requestedPreset: normReq,
      effectivePreset: effective,
      locked,
      isSpaceMap: false,
      skyVisible: true,
      weather: p.weatherParticle,
      audioPreset: p.audioPreset,
      wetRoughnessScale: p.wetRoughnessScale,
      wetEnvBoost: p.wetEnvBoost,
      wetActive: p.wetRoughnessScale < 0.9,
      thunderEnabled: !!p.thunderEnabled,
      ambientLampBoost: p.ambientLampBoost,
      occlusionLocked: true,
      lighting,
    };
  }

  function modulateWetMaterials(rootObj, roughScale, envBoost) {
    if (!rootObj || typeof rootObj.traverse !== 'function') return 0;
    const isWet = roughScale < 0.99 || envBoost > 1.01;
    let touched = 0;
    const visitMat = (m) => {
      if (!m || typeof m !== 'object') return;
      if (typeof m.roughness !== 'number') return;
      if (m.transparent && m.opacity < 0.85) return;
      if (m.depthWrite === false) return;
      if (!m.userData) m.userData = {};
      if (m.userData.__wpOrigRoughness === undefined) {
        m.userData.__wpOrigRoughness = m.roughness;
        m.userData.__wpOrigEnv = typeof m.envMapIntensity === 'number' ? m.envMapIntensity : 1.0;
      }
      const origR = m.userData.__wpOrigRoughness;
      const origE = m.userData.__wpOrigEnv;
      const nextR = isWet ? clamp(origR * roughScale, 0.14, 0.96) : origR;
      const nextE = isWet ? clamp(origE * envBoost, 0.2, 2.2) : origE;
      if (Math.abs(m.roughness - nextR) > 0.002 || (typeof m.envMapIntensity === 'number' && Math.abs(m.envMapIntensity - nextE) > 0.002)) {
        m.roughness = nextR;
        if (typeof m.envMapIntensity === 'number') m.envMapIntensity = nextE;
        m.needsUpdate = true;
        touched++;
      }
    };
    rootObj.traverse((obj) => {
      if (!obj || !obj.isMesh || !obj.material) return;
      if (Array.isArray(obj.material)) {
        for (let i = 0; i < obj.material.length; i++) visitMat(obj.material[i]);
      } else {
        visitMat(obj.material);
      }
    });
    return touched;
  }

  function apply(engine, requestedPreset, opts) {
    const mapMeta = (engine && engine.map) || (opts && opts.mapMeta) || null;
    const resolved = resolveForMap(mapMeta, requestedPreset, opts);

    if (engine) {
      if (typeof engine.applyMapLighting === 'function') {
        engine.applyMapLighting(resolved.lighting, resolved.weather);
      } else {
        if (engine.sky) engine.sky.visible = resolved.skyVisible;
        if (engine.sun) {
          engine.sun.intensity = resolved.lighting.sun;
          if (engine.sun.color && engine.sun.color.setHex) engine.sun.color.setHex(resolved.lighting.sunColor);
        }
        if (engine.hemi) {
          engine.hemi.intensity = resolved.lighting.hemi;
          if (engine.hemi.color && engine.hemi.color.setHex) engine.hemi.color.setHex(resolved.lighting.hemiSky);
          if (engine.hemi.groundColor && engine.hemi.groundColor.setHex) engine.hemi.groundColor.setHex(resolved.lighting.hemiGround);
        }
        if (engine.scene && engine.scene.fog) {
          if (engine.scene.fog.color && engine.scene.fog.color.setRGB) {
            engine.scene.fog.color.setRGB(resolved.lighting.fogColor[0], resolved.lighting.fogColor[1], resolved.lighting.fogColor[2]);
          }
          engine.scene.fog.density = resolved.lighting.fogDensity;
        }
      }
      // 补同步 sun / hemi intensity（applyMapLighting 旧实现只改颜色不改 intensity）
      if (engine.sun && Number.isFinite(resolved.lighting.sun)) {
        engine.sun.intensity = resolved.lighting.sun;
      }
      if (engine.hemi && Number.isFinite(resolved.lighting.hemi)) {
        engine.hemi.intensity = resolved.lighting.hemi;
      }
      if (engine.sky) {
        engine.sky.visible = resolved.skyVisible;
      }
      if (engine.scene && engine.scene.fog) {
        engine.scene.fog.density = resolved.lighting.fogDensity;
      }
      const rootForWet = (engine.map && engine.map.group) || engine.scene || null;
      modulateWetMaterials(rootForWet, resolved.wetRoughnessScale, resolved.wetEnvBoost);
    }

    if (typeof Effects !== 'undefined' && Effects) {
      if (typeof Effects.setWeather === 'function') Effects.setWeather(resolved.weather);
      if (engine && engine.scene && engine.scene.fog && typeof Effects.setFog === 'function') {
        Effects.setFog(engine.scene.fog.color, resolved.lighting.fogDensity);
      }
    }

    if (typeof Sound !== 'undefined' && Sound) {
      if (typeof Sound.setWeatherAudio === 'function') {
        Sound.setWeatherAudio(resolved.effectivePreset === 'default' ? resolved.audioPreset : resolved.effectivePreset);
      } else if (typeof Sound.setAmbience === 'function') {
        Sound.setAmbience(resolved.audioPreset);
      }
    }

    activeState = {
      requestedPreset: resolved.requestedPreset,
      effectivePreset: resolved.effectivePreset,
      mapId: resolved.mapId,
      locked: resolved.locked,
      weather: resolved.weather,
      fogDensity: resolved.lighting.fogDensity,
      wetActive: resolved.wetActive,
      skyVisible: resolved.skyVisible,
      occlusionLocked: true,
    };

    return resolved;
  }

  function stopAudio() {
    if (typeof Sound !== 'undefined' && Sound && typeof Sound.setWeatherAudio === 'function') {
      Sound.setWeatherAudio(null);
    }
  }

  function getActive() {
    return Object.assign({}, activeState);
  }

  const api = {
    PRESET_IDS,
    PRESETS,
    normalize,
    getPresetList,
    isRankedLocked,
    getEffectiveFogDensity,
    resolveForMap,
    modulateWetMaterials,
    apply,
    stopAudio,
    getActive,
  };

  if (globalScope) globalScope.WeatherPresets = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
