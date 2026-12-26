'use strict';
// ======================================================================
//  training-retake.js —— T01 回防训练编辑器与确定性场景控制器 (SANDSTORM Post-V8)
//  - 支持配置：地图、A/B 包点、CT/T 攻守、1v2/1v3、剩余时间(10~40s)、
//    拆弹器、装备预设/自定义武器、出生点预设、32位确定性种子(mulberry32)
//  - 同局重试(retrySame) 100% 复现初始位置、配置、装备与炸弹倒计时
//  - 重新随机(rerandomize) 生成新种子并切换站位/装备组合
//  - 结算精确输出提前/超时秒数（单源未提前四舍五入浮点运算）
//  - isTrainingMode() 严格隔离正式战绩、段位与成就系统
// ======================================================================
const RetakeEditor = (() => {
  const STORAGE_KEY = 'sandstorm_retake_editor_v1';
  const SITES = Object.freeze(['A', 'B']);
  const SIDES = Object.freeze(['CT', 'T']);
  const SCENARIOS = Object.freeze(['1v2', '1v3']);
  const LOADOUTS = Object.freeze(['rifle', 'awp', 'eco', 'force', 'custom']);
  const SPAWN_PRESETS = Object.freeze(['auto', 'entry_1', 'entry_2', 'flank']);
  const TIME_MIN = 10;
  const TIME_MAX = 40;
  const DEFAULT_TIME = 28;
  const DEFUSE_SEC_KIT = 5.0;
  const DEFUSE_SEC_NO_KIT = 10.0;

  const DEFAULT_CONFIG = Object.freeze({
    enabled: false,
    mapId: 'dust',
    site: 'A',
    playerSide: 'CT',
    scenario: '1v2',
    timeLeftSec: DEFAULT_TIME,
    hasDefuseKit: true,
    loadout: 'rifle',
    weaponId: '',
    spawnPreset: 'auto',
    seed: 20260301,
  });

  // 各图回防基准点位兜底（当未传入实时 map 对象时提供确定性真实几何坐标）
  const FALLBACK_LAYOUTS = {
    dust: {
      A: {
        site: { center: [15.2, 0, -14.5], min: [6, -22], max: [19, -9] },
        holds: [[16.5, 0, -15.5], [14.2, 0, -19.8], [7.8, 0, -16.5], [17.6, 0, -11.5]],
        entries: {
          entry_1: [9.5, 0, -32.5],
          entry_2: [6.2, 0, -1.5],
          flank: [17.8, 0, 1.5],
        },
        ctFallback: [[0, 0, -35.5], [5.5, 0, -34.0], [-4.5, 0, -34.0]],
      },
      B: {
        site: { center: [-6.5, 0, -16.5], min: [-15, -22], max: [-4, -10] },
        holds: [[-13.8, 0, -16.5], [-6.8, 0, -18.5], [-5.2, 0, -12.8], [-10.8, 0, -11.5]],
        entries: {
          entry_1: [-11.5, 0, -32.5],
          entry_2: [-17.8, 0, -2.0],
          flank: [-6.2, 0, 1.0],
        },
        ctFallback: [[0, 0, -35.5], [-6.0, 0, -33.5], [4.0, 0, -33.5]],
      },
    },
    frost: {
      A: {
        site: { center: [16.0, 0, -14.0], min: [10, -20], max: [22, -8] },
        holds: [[18.5, 0, -15.0], [14.0, 0, -18.5], [12.0, 0, -11.0], [20.0, 0, -10.5]],
        entries: {
          entry_1: [8.0, 0, -30.0],
          entry_2: [6.0, 0, -4.0],
          flank: [20.0, 0, 4.0],
        },
        ctFallback: [[0, 0, -34.0], [6.0, 0, -32.0], [-6.0, 0, -32.0]],
      },
      B: {
        site: { center: [-14.0, 0, -14.0], min: [-20, -20], max: [-8, -8] },
        holds: [[-17.5, 0, -15.5], [-12.0, 0, -18.5], [-10.5, 0, -11.0], [-18.0, 0, -10.5]],
        entries: {
          entry_1: [-8.0, 0, -30.0],
          entry_2: [-6.0, 0, -4.0],
          flank: [-20.0, 0, 4.0],
        },
        ctFallback: [[0, 0, -34.0], [-6.0, 0, -32.0], [6.0, 0, -32.0]],
      },
    },
  };

  function toNum(v, fb) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  }

  function clampNum(v, mn, mx) {
    return v < mn ? mn : v > mx ? mx : v;
  }

  function round3(v) {
    return Math.round(toNum(v, 0) * 1000) / 1000;
  }

  function cloneVec3(p) {
    if (!p) return { x: 0, y: 0, z: 0 };
    if (Array.isArray(p)) return { x: round3(p[0]), y: round3(p[1]), z: round3(p[2]) };
    return { x: round3(p.x), y: round3(p.y), z: round3(p.z) };
  }

  function distXZ(a, b) {
    const dx = a.x - b.x;
    const dz = a.z - b.z;
    return Math.hypot(dx, dz);
  }

  function yawBetween(from, to) {
    return Math.atan2(-(to.x - from.x), -(to.z - from.z));
  }

  function fnv1a32(str) {
    let h = 0x811c9dc5;
    const s = String(str == null ? '' : str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function normalizeSeed(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return (Math.floor(raw) >>> 0);
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return DEFAULT_CONFIG.seed;
      if (/^-?\d+$/.test(trimmed)) return (parseInt(trimmed, 10) >>> 0);
      return fnv1a32(trimmed);
    }
    return DEFAULT_CONFIG.seed;
  }

  // Mulberry32 确定性伪随机数生成器（纯函数，完全独立于 Math.random）
  function createRng(seed) {
    let a = normalizeSeed(seed);
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rngRange(rng, a, b) {
    return a + rng() * (b - a);
  }

  function rngPick(rng, arr) {
    if (!arr || !arr.length) return null;
    const idx = Math.floor(rng() * arr.length) % arr.length;
    return arr[idx];
  }

  function rngShuffle(rng, arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  let _seedNonce = 0;
  function generateSeed(prevSeed) {
    _seedNonce = (_seedNonce + 1) >>> 0;
    const prev = prevSeed == null ? null : normalizeSeed(prevSeed);
    const now = typeof Date !== 'undefined' ? Date.now() : 1700000000000;
    let candidate = (fnv1a32(`${now}:${_seedNonce}:${prev ?? 0}`) ^ ((Math.random() * 0xffffffff) >>> 0)) >>> 0;
    if (candidate === 0) candidate = 0x517cc1b7;
    if (prev !== null && candidate === prev) {
      candidate = ((candidate + 0x9e3779b9) >>> 0) || 1;
    }
    return candidate;
  }

  function normalizeConfig(input, base) {
    const src = Object.assign({}, DEFAULT_CONFIG, base || {}, input && typeof input === 'object' ? input : {});
    const site = SITES.includes(String(src.site || '').toUpperCase()) ? String(src.site).toUpperCase() : 'A';
    const playerSide = SIDES.includes(String(src.playerSide || '').toUpperCase()) ? String(src.playerSide).toUpperCase() : 'CT';
    const scenario = SCENARIOS.includes(String(src.scenario || '').toLowerCase()) ? String(src.scenario).toLowerCase() : '1v2';
    const loadoutRaw = String(src.loadout || 'rifle').toLowerCase();
    const loadout = LOADOUTS.includes(loadoutRaw) ? loadoutRaw : 'rifle';
    const spawnRaw = String(src.spawnPreset || 'auto').toLowerCase();
    const spawnPreset = SPAWN_PRESETS.includes(spawnRaw) ? spawnRaw : 'auto';
    const timeLeftSec = Math.round(clampNum(toNum(src.timeLeftSec, DEFAULT_TIME), TIME_MIN, TIME_MAX) * 100) / 100;
    const mapId = String(src.mapId || 'dust').trim() || 'dust';
    const weaponId = String(src.weaponId || '').trim();
    return {
      enabled: !!src.enabled,
      mapId,
      site,
      playerSide,
      scenario,
      timeLeftSec,
      hasDefuseKit: src.hasDefuseKit !== undefined ? !!src.hasDefuseKit : true,
      loadout,
      weaponId,
      spawnPreset,
      seed: normalizeSeed(src.seed),
    };
  }

  function readStorage() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return null;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function writeStorage(cfg) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return false;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
      return true;
    } catch (_) {
      return false;
    }
  }

  const state = {
    config: normalizeConfig(readStorage(), DEFAULT_CONFIG),
    active: false,
    attemptCount: 0,
    currentInstance: null,
    lastOutcome: null,
  };
  // T01 (#10): 从 localStorage 读取已保存的回防配置绝不自动开启训练态，
  // 避免保存配置并刷新后污染普通正式竞技局的游客迁移与战绩统计。
  state.active = false;

  function extractMapCtx(mapOrCtx) {
    if (!mapOrCtx || typeof mapOrCtx !== 'object') return { map: null, world: null, game: null };
    if (mapOrCtx.mode || mapOrCtx.actors || typeof mapOrCtx.spawnGrenade === 'function') {
      return { map: mapOrCtx.map || null, world: mapOrCtx.world || null, game: mapOrCtx };
    }
    if (mapOrCtx.map || mapOrCtx.world) {
      return { map: mapOrCtx.map || null, world: mapOrCtx.world || null, game: mapOrCtx.game || null };
    }
    return { map: mapOrCtx, world: null, game: null };
  }

  function resolveLayout(mapId, site, mapObj) {
    if (mapObj && mapObj.sites && mapObj.sites[site]) {
      const s = mapObj.sites[site];
      const pts = mapObj.points || {};
      const holdsRaw = (mapObj.holds && mapObj.holds[site]) || [];
      const holds = holdsRaw.map((h) => cloneVec3(h && h.pos ? h.pos : h));
      const c = cloneVec3(s.center);
      const minB = Array.isArray(s.min) ? s.min : [c.x - 5, c.z - 5];
      const maxB = Array.isArray(s.max) ? s.max : [c.x + 5, c.z + 5];
      if (!holds.length) {
        holds.push(
          { x: clampNum(c.x + 2.6, minB[0] + 1, maxB[0] - 1), y: c.y, z: clampNum(c.z - 1.5, minB[1] + 1, maxB[1] - 1) },
          { x: clampNum(c.x - 2.6, minB[0] + 1, maxB[0] - 1), y: c.y, z: clampNum(c.z - 2.0, minB[1] + 1, maxB[1] - 1) },
          { x: clampNum(c.x + 1.8, minB[0] + 1, maxB[0] - 1), y: c.y, z: clampNum(c.z + 2.4, minB[1] + 1, maxB[1] - 1) },
          { x: clampNum(c.x - 2.0, minB[0] + 1, maxB[0] - 1), y: c.y, z: clampNum(c.z + 2.2, minB[1] + 1, maxB[1] - 1) },
        );
      }
      const keyGroups = site === 'A'
        ? {
            entry_1: ['ct_to_a', 'ct_mid', 'ct_spawn'],
            entry_2: ['a_short', 'short', 'mid_doors', 'ct_mid'],
            flank: ['long_corner', 'long', 'a_ramp', 'mid'],
          }
        : {
            entry_1: ['b_doors', 'ct_mid', 'ct_spawn'],
            entry_2: ['b_window', 'b_exit', 'mid_doors'],
            flank: ['lower_tunnel', 'b_tunnel', 'mid'],
          };
      const ctFallback = (mapObj.spawns && Array.isArray(mapObj.spawns.CT) && mapObj.spawns.CT.length)
        ? mapObj.spawns.CT.map((p) => cloneVec3(p))
        : [{ x: c.x - 8, y: c.y, z: c.z - 16 }, { x: c.x + 6, y: c.y, z: c.z - 16 }, { x: c.x, y: c.y, z: c.z - 18 }];
      const pickPt = (keys, fbIdx) => {
        for (let i = 0; i < keys.length; i++) {
          if (pts[keys[i]]) return cloneVec3(pts[keys[i]]);
        }
        return cloneVec3(ctFallback[fbIdx % ctFallback.length]);
      };
      return {
        site: { center: c, min: [toNum(minB[0], c.x - 5), toNum(minB[1], c.z - 5)], max: [toNum(maxB[0], c.x + 5), toNum(maxB[1], c.z + 5)] },
        holds,
        entries: {
          entry_1: pickPt(keyGroups.entry_1, 0),
          entry_2: pickPt(keyGroups.entry_2, 1),
          flank: pickPt(keyGroups.flank, 2),
        },
        ctFallback,
      };
    }
    const mapFb = FALLBACK_LAYOUTS[mapId] || FALLBACK_LAYOUTS.dust;
    const siteFb = mapFb[site] || mapFb.A;
    return {
      site: {
        center: cloneVec3(siteFb.site.center),
        min: siteFb.site.min.slice(),
        max: siteFb.site.max.slice(),
      },
      holds: siteFb.holds.map(cloneVec3),
      entries: {
        entry_1: cloneVec3(siteFb.entries.entry_1),
        entry_2: cloneVec3(siteFb.entries.entry_2),
        flank: cloneVec3(siteFb.entries.flank),
      },
      ctFallback: siteFb.ctFallback.map(cloneVec3),
    };
  }

  function snapWorld(pos, world) {
    const out = cloneVec3(pos);
    if (!world || typeof world.surfaceTop !== 'function') return out;
    const top = world.surfaceTop(out.x, out.z, out.y + 1.5);
    if (Number.isFinite(top)) out.y = round3(top);
    return out;
  }

  function resolveSafeSpot(base, used, world, minSep = 1.4) {
    const check = (p) => {
      for (let i = 0; i < used.length; i++) {
        if (distXZ(p, used[i]) < minSep) return false;
      }
      if (world && typeof world.overlapHull === 'function') {
        const half = (typeof PHYS !== 'undefined' && PHYS.hullHalf) ? PHYS.hullHalf : 0.4064;
        const standH = (typeof PHYS !== 'undefined' && PHYS.standH) ? PHYS.standH : 1.8288;
        if (world.overlapHull(p.x, p.y, p.z, half, standH)) return false;
      }
      return true;
    };
    const p0 = snapWorld(base, world);
    if (check(p0)) {
      used.push(p0);
      return p0;
    }
    const offsets = [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5], [1.9, 1.9], [-1.9, 1.9], [1.9, -1.9], [-1.9, -1.9], [2.8, 0], [-2.8, 0]];
    for (let i = 0; i < offsets.length; i++) {
      const cand = snapWorld({ x: base.x + offsets[i][0], y: base.y, z: base.z + offsets[i][1] }, world);
      if (check(cand)) {
        used.push(cand);
        return cand;
      }
    }
    used.push(p0);
    return p0;
  }

  function isSecondaryWeapon(wid) {
    if (!wid) return false;
    if (typeof WEAPONS !== 'undefined' && WEAPONS && WEAPONS[wid]) {
      return WEAPONS[wid].slot === 2 || WEAPONS[wid].type === 'pistol';
    }
    return ['usp', 'glock', 'p250', 'deagle', 'elite', 'fiveseven', 'tec9', 'revolver'].includes(wid);
  }

  function buildLoadout(rng, team, loadoutKind, weaponId, hasDefuseKit) {
    const nadePool = ['smoke', 'flash', 'he', 'molotov'];
    const nades = { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 };
    let primary = null;
    let secondary = team === 'T' ? 'glock' : 'usp';
    let armor = 100;
    let helmet = true;

    if (loadoutKind === 'awp') {
      primary = 'awp';
      secondary = rng() < 0.55 ? 'deagle' : 'p250';
      const picks = rngShuffle(rng, nadePool).slice(0, 2);
      for (let i = 0; i < picks.length; i++) nades[picks[i]] = 1;
    } else if (loadoutKind === 'eco') {
      primary = null;
      secondary = rngPick(rng, team === 'T' ? ['p250', 'deagle', 'glock'] : ['p250', 'deagle', 'usp']);
      helmet = false;
      nades[rngPick(rng, ['flash', 'smoke', 'he'])] = 1;
    } else if (loadoutKind === 'force') {
      primary = rngPick(rng, team === 'T' ? ['galil', 'mp9', 'p90'] : ['famas', 'mp9', 'p90']);
      secondary = rng() < 0.35 ? 'p250' : secondary;
      const picks = rngShuffle(rng, nadePool).slice(0, 2);
      for (let i = 0; i < picks.length; i++) nades[picks[i]] = 1;
    } else if (loadoutKind === 'custom' && weaponId) {
      if (isSecondaryWeapon(weaponId)) {
        primary = null;
        secondary = weaponId;
      } else {
        primary = weaponId;
        secondary = team === 'T' ? 'glock' : 'usp';
      }
      const picks = rngShuffle(rng, nadePool).slice(0, 2);
      for (let i = 0; i < picks.length; i++) nades[picks[i]] = 1;
    } else {
      // 'rifle' 默认全装步枪回防
      primary = rngPick(rng, team === 'T' ? ['ak47', 'ak47', 'sg553'] : ['m4a4', 'm4a1s', 'aug']);
      secondary = rng() < 0.25 ? 'deagle' : (rng() < 0.4 ? 'p250' : secondary);
      const picks = rngShuffle(rng, nadePool).slice(0, 2);
      for (let i = 0; i < picks.length; i++) nades[picks[i]] = 1;
    }

    return {
      primary,
      secondary,
      armor,
      helmet,
      defuser: team === 'CT' ? !!hasDefuseKit : false,
      nades,
    };
  }

  function buildScenarioInstance(configInput, mapOrCtx) {
    const cfg = normalizeConfig(configInput, state.config);
    const ctx = extractMapCtx(mapOrCtx);
    const rng = createRng(cfg.seed);
    const layout = resolveLayout(cfg.mapId, cfg.site, ctx.map);
    const enemySide = cfg.playerSide === 'CT' ? 'T' : 'CT';
    const enemyCount = cfg.scenario === '1v3' ? 3 : 2;
    const used = [];

    // 1) 确定性 C4 安放点
    const bombJitterX = rngRange(rng, -1.2, 1.2);
    const bombJitterZ = rngRange(rng, -1.2, 1.2);
    const rawBomb = {
      x: round3(clampNum(layout.site.center.x + bombJitterX, layout.site.min[0] + 0.9, layout.site.max[0] - 0.9)),
      y: layout.site.center.y,
      z: round3(clampNum(layout.site.center.z + bombJitterZ, layout.site.min[1] + 0.9, layout.site.max[1] - 0.9)),
    };
    const bombPos = resolveSafeSpot(rawBomb, used, ctx.world, 0.6);

    // 2) 确定性生成 CT 进点池 & T 守包点池
    const ctEntries = [
      { key: 'entry_1', pos: layout.entries.entry_1 },
      { key: 'entry_2', pos: layout.entries.entry_2 },
      { key: 'flank', pos: layout.entries.flank },
    ];
    const tHolds = rngShuffle(rng, layout.holds);
    const ctPool = rngShuffle(rng, ctEntries);

    // 3) 玩家出生位与预设
    let playerAnchor;
    let resolvedSpawnPreset = cfg.spawnPreset;
    if (cfg.playerSide === 'CT') {
      if (cfg.spawnPreset === 'auto') {
        const chosen = ctPool[0];
        playerAnchor = chosen.pos;
        resolvedSpawnPreset = chosen.key;
      } else {
        playerAnchor = layout.entries[cfg.spawnPreset] || layout.entries.entry_1;
      }
    } else {
      if (cfg.spawnPreset === 'entry_1') playerAnchor = layout.holds[0] || layout.site.center;
      else if (cfg.spawnPreset === 'entry_2') playerAnchor = layout.holds[1] || layout.holds[0] || layout.site.center;
      else if (cfg.spawnPreset === 'flank') playerAnchor = layout.holds[layout.holds.length - 1] || layout.site.center;
      else playerAnchor = tHolds[0] || layout.site.center;
    }

    const playerRaw = {
      x: round3(playerAnchor.x + rngRange(rng, -0.75, 0.75)),
      y: playerAnchor.y,
      z: round3(playerAnchor.z + rngRange(rng, -0.75, 0.75)),
    };
    const playerPos = resolveSafeSpot(playerRaw, used, ctx.world, 1.5);
    const playerLook = cfg.playerSide === 'CT' ? bombPos : layout.entries.entry_1;
    const playerYaw = round3(yawBetween(playerPos, playerLook));
    const playerLoadout = buildLoadout(rng, cfg.playerSide, cfg.loadout, cfg.weaponId, cfg.hasDefuseKit);

    // 4) 敌方机器人（1v2 -> 2名, 1v3 -> 3名）确定性位置与装备
    const bots = [];
    const botLoadoutPool = cfg.loadout === 'eco' ? ['force', 'rifle', 'force'] : ['rifle', 'rifle', 'awp'];
    for (let i = 0; i < enemyCount; i++) {
      let anchor;
      let role;
      if (enemySide === 'T') {
        anchor = tHolds[i % tHolds.length] || layout.site.center;
        role = i === 0 ? 'site_anchor' : (i === 1 ? 'crossfire' : 'lurk_hold');
      } else {
        const cEntry = ctPool[i % ctPool.length];
        anchor = cEntry ? cEntry.pos : layout.ctFallback[i % layout.ctFallback.length];
        role = i === 0 ? 'defuser_entry' : (i === 1 ? 'support_flash' : 'flank_retake');
      }
      const botRaw = {
        x: round3(anchor.x + rngRange(rng, -0.85, 0.85)),
        y: anchor.y,
        z: round3(anchor.z + rngRange(rng, -0.85, 0.85)),
      };
      const botPos = resolveSafeSpot(botRaw, used, ctx.world, 1.8);
      const botLook = enemySide === 'T' ? layout.entries.entry_1 : bombPos;
      const botYaw = round3(yawBetween(botPos, botLook));
      const botKind = botLoadoutPool[i % botLoadoutPool.length];
      const botKit = enemySide === 'CT' && (i === 0 || cfg.hasDefuseKit);
      bots.push({
        id: `retake_bot_${i + 1}`,
        name: `${enemySide === 'T' ? '守包' : '回防'} AI #${i + 1}`,
        team: enemySide,
        pos: botPos,
        yaw: botYaw,
        role,
        loadout: buildLoadout(rng, enemySide, botKind, '', botKit),
      });
    }

    const instance = {
      seed: cfg.seed,
      config: Object.assign({}, cfg),
      mapId: cfg.mapId,
      site: cfg.site,
      playerSide: cfg.playerSide,
      enemySide,
      scenario: cfg.scenario,
      allyCount: 0,
      enemyCount,
      timeLeftSec: cfg.timeLeftSec,
      hasDefuseKit: cfg.hasDefuseKit,
      spawnPreset: resolvedSpawnPreset,
      bomb: {
        site: cfg.site,
        pos: bombPos,
        timerSec: cfg.timeLeftSec,
        planted: true,
      },
      player: {
        team: cfg.playerSide,
        pos: playerPos,
        yaw: playerYaw,
        spawnPreset: resolvedSpawnPreset,
        loadout: playerLoadout,
      },
      bots,
      attemptCount: state.attemptCount,
    };

    instance.fingerprint = fnv1a32(JSON.stringify({
      seed: instance.seed,
      mapId: instance.mapId,
      site: instance.site,
      playerSide: instance.playerSide,
      scenario: instance.scenario,
      timeLeftSec: instance.timeLeftSec,
      hasDefuseKit: instance.hasDefuseKit,
      bomb: instance.bomb,
      player: instance.player,
      bots: instance.bots,
    })).toString(16).padStart(8, '0');

    state.currentInstance = instance;
    return JSON.parse(JSON.stringify(instance));
  }

  function evaluateRoundOutcome(params) {
    const p = params && typeof params === 'object' ? params : {};
    const won = !!p.won;
    const reason = String(p.reason || (won ? 'defuse' : 'explode')).toLowerCase();
    const hasKit = p.hasDefuseKit !== undefined ? !!p.hasDefuseKit : !!state.config.hasDefuseKit;
    const defuseRequiredSec = Number.isFinite(Number(p.defuseRequiredSec))
      ? Number(p.defuseRequiredSec)
      : (hasKit ? DEFUSE_SEC_KIT : DEFUSE_SEC_NO_KIT);
    const defuseProgressSec = Math.max(0, toNum(p.defuseProgressSec, 0));
    const remainingDefuseSec = Math.max(0, defuseRequiredSec - defuseProgressSec);
    const hasBombTime = p.bombTimeLeftSec !== undefined && p.bombTimeLeftSec !== null && Number.isFinite(Number(p.bombTimeLeftSec));
    const bombTimeLeftSec = hasBombTime ? Number(p.bombTimeLeftSec) : 0;

    let marginSec = 0;
    let earlySec = 0;
    let overtimeSec = 0;
    let status = 'eliminated_loss';
    let label = '';
    let detail = '';

    if (reason === 'defuse' || reason === 'defused' || reason === 'bomb_defused') {
      // 拆弹成功：剩余引信秒数即精确提前余量（单源不提前舍入）
      marginSec = bombTimeLeftSec;
      earlySec = Math.max(0, marginSec);
      overtimeSec = Math.max(0, -marginSec);
      status = 'early_defuse';
      label = `提前 ${earlySec.toFixed(2)}s 拆除`;
      detail = `C4 余量 ${earlySec.toFixed(2)}s · 拆弹耗时 ${defuseRequiredSec.toFixed(1)}s`;
    } else if (
      reason === 'bomb' ||
      reason === 'explode' ||
      reason === 'exploded' ||
      reason === 'detonate' ||
      reason === 'detonated' ||
      reason === 'bomb_exploded' ||
      reason === 'c4_explode' ||
      reason === 'timeout'
    ) {
      // 未拆完/爆炸：若传入负数 bombTimeLeftSec 直接作为超时差值，否则以 remainingDefuseSec - bombTimeLeftSec 精确计算
      if (hasBombTime && bombTimeLeftSec < 0) {
        overtimeSec = -bombTimeLeftSec;
      } else if (hasBombTime) {
        overtimeSec = Math.max(0, remainingDefuseSec - bombTimeLeftSec);
      } else {
        overtimeSec = remainingDefuseSec;
      }
      marginSec = -overtimeSec;
      earlySec = 0;
      status = 'overtime_explode';
      label = `超时 ${overtimeSec.toFixed(2)}s 未拆完`;
      detail = `${won ? '守包引爆' : '拆弹超时'} · 差 ${overtimeSec.toFixed(2)}s（需 ${defuseRequiredSec.toFixed(1)}s）`;
    } else {
      marginSec = bombTimeLeftSec;
      earlySec = Math.max(0, marginSec);
      overtimeSec = Math.max(0, -marginSec);
      status = won ? 'eliminated_win' : 'eliminated_loss';
      label = won ? `歼灭胜 · 提前 ${earlySec.toFixed(2)}s` : `回合失利 · C4 余 ${earlySec.toFixed(2)}s`;
      detail = `C4 剩余 ${earlySec.toFixed(2)}s`;
    }

    const activeSite = p.site
      ? (String(p.site).toUpperCase() === 'B' ? 'B' : 'A')
      : ((state.currentInstance && state.currentInstance.site) || state.config.site);
    const activeScenario = p.scenario
      ? (String(p.scenario) === '1v3' ? '1v3' : '1v2')
      : ((state.currentInstance && state.currentInstance.scenario) || state.config.scenario);

    const result = {
      won,
      reason,
      status,
      marginSec,
      earlySec,
      overtimeSec,
      bombTimeLeftSec,
      defuseRequiredSec,
      defuseProgressSec,
      seed: state.config.seed,
      scenario: activeScenario,
      site: activeSite,
      label,
      detail,
      evaluatedAt: Date.now(),
    };
    state.lastOutcome = result;
    return Object.assign({}, result);
  }

  function isTrainingMode(gameOrMode) {
    if (gameOrMode == null) {
      // 若当前存在运行中的正式对局，严格以实时对局模式为准，绝不因历史配置误判为训练局
      const liveGame = (typeof window !== 'undefined' && window.Engine && window.Engine.game)
        ? window.Engine.game
        : null;
      if (liveGame) return isTrainingMode(liveGame);
      return !!state.active;
    }
    if (typeof gameOrMode === 'string') {
      const id = gameOrMode.toLowerCase();
      if (id === 'range' || id === 'parkour' || id === 'training' || id === 'practice' || id === 'retake_training') return true;
      if (id === 'retake') return !!state.active;
      return false;
    }
    if (typeof gameOrMode === 'object') {
      if (gameOrMode.isRetakeTraining || gameOrMode.retakeTraining || gameOrMode.retakeEditorActive || gameOrMode.isTestFire || gameOrMode.isTraining) {
        return true;
      }
      if (gameOrMode.isTraining === false || gameOrMode.excludeFromFormalStats === false) {
        return false;
      }
      const opts = gameOrMode.opts || gameOrMode.options || null;
      if (opts && (opts.retakeTraining || opts.retakeEditor || opts.training || opts.isRetakeTraining)) {
        return true;
      }
      const modeObj = gameOrMode.mode || gameOrMode;
      if (modeObj && (modeObj.isRetakeTraining || modeObj.retakeEditorActive)) return true;
      const modeId = String((modeObj && (modeObj.id || modeObj.modeId || modeObj.mode)) || '').toLowerCase();
      if (modeId === 'range' || modeId === 'parkour' || modeId === 'training' || modeId === 'practice' || modeId === 'retake_training') {
        return true;
      }
      if (modeId === 'retake') {
        return !!state.active;
      }
      if (modeId) return false;
      // 传入无 modeId 的非对局对象（例如 guestDelta 统计包）绝不因历史配置误判为训练态
      return false;
    }
    return false;
  }

  function triggerGameRestart(ctx) {
    if (ctx && ctx.game && ctx.game.mode && typeof ctx.game.mode.startRound === 'function') {
      ctx.game.mode.startRound();
      return true;
    }
    return false;
  }

  const api = {
    STORAGE_KEY,
    SITES,
    SIDES,
    SCENARIOS,
    LOADOUTS,
    SPAWN_PRESETS,
    TIME_MIN,
    TIME_MAX,
    DEFAULT_TIME,
    DEFUSE_SEC_KIT,
    DEFUSE_SEC_NO_KIT,
    DEFAULT_CONFIG,

    createRng,
    normalizeSeed,
    generateSeed,
    normalizeConfig,

    getPresets() {
      return {
        sites: SITES.slice(),
        sides: SIDES.slice(),
        scenarios: SCENARIOS.slice(),
        loadouts: LOADOUTS.slice(),
        spawnPresets: SPAWN_PRESETS.slice(),
        timeRange: { min: TIME_MIN, max: TIME_MAX, default: DEFAULT_TIME },
      };
    },

    getConfig() {
      return Object.assign({}, state.config);
    },

    setConfig(partial) {
      const patch = Object.assign({}, partial && typeof partial === 'object' ? partial : {});
      state.config = normalizeConfig(patch, state.config);
      // V3 #10: 仅保存配置绝不自动启用训练态；仅显式关闭时同步停用
      if (Object.prototype.hasOwnProperty.call(patch, 'enabled') && !state.config.enabled) {
        state.active = false;
      } else if (!state.active) {
        state.config.enabled = false;
      }
      writeStorage(state.config);
      return Object.assign({}, state.config);
    },

    // V3 #10: 专供“仅保存配置”按钮调用，只持久化编辑器参数，绝不激活训练态
    saveConfig(partial) {
      const patch = Object.assign({}, partial && typeof partial === 'object' ? partial : {});
      delete patch.enabled;
      state.config = normalizeConfig(patch, state.config);
      if (!state.active) state.config.enabled = false;
      writeStorage(state.config);
      return Object.assign({}, state.config);
    },

    setActive(enabled, partialConfig) {
      const nextActive = !!enabled;
      state.active = nextActive;
      state.config = normalizeConfig(
        Object.assign({}, partialConfig && typeof partialConfig === 'object' ? partialConfig : {}, { enabled: nextActive }),
        state.config,
      );
      if (nextActive && state.attemptCount === 0) state.attemptCount = 1;
      writeStorage(state.config);
      return state.active;
    },

    isActive() {
      return !!state.active;
    },

    buildScenarioInstance,

    getCurrentInstance() {
      return state.currentInstance ? JSON.parse(JSON.stringify(state.currentInstance)) : null;
    },

    getLastOutcome() {
      return state.lastOutcome ? Object.assign({}, state.lastOutcome) : null;
    },

    clearOutcome() {
      state.lastOutcome = null;
    },

    // 同局重试：严格保持当前 seed、初始位置、装备与倒计时不变
    retrySame(mapOrGame) {
      const ctx = extractMapCtx(mapOrGame);
      state.attemptCount = Math.max(1, state.attemptCount + 1);
      const inst = buildScenarioInstance(state.config, ctx);
      triggerGameRestart(ctx);
      return inst;
    },

    // 重新随机：生成全新 32 位种子并重建站位与装备变体
    rerandomize(mapOrGame) {
      const ctx = extractMapCtx(mapOrGame);
      const nextSeed = generateSeed(state.config.seed);
      state.config = normalizeConfig({ seed: nextSeed }, state.config);
      state.attemptCount = 1;
      writeStorage(state.config);
      const inst = buildScenarioInstance(state.config, ctx);
      triggerGameRestart(ctx);
      return inst;
    },

    evaluateRoundOutcome,
    isTrainingMode,
    shouldExcludeFromFormalStats: isTrainingMode,

    resetForTests() {
      state.config = normalizeConfig(DEFAULT_CONFIG);
      state.active = false;
      state.attemptCount = 0;
      state.currentInstance = null;
      state.lastOutcome = null;
      try {
        if (typeof localStorage !== 'undefined' && localStorage) localStorage.removeItem(STORAGE_KEY);
      } catch (_) { /* noop */ }
    },
  };

  return api;
})();

if (typeof window !== 'undefined') window.RetakeEditor = RetakeEditor;
