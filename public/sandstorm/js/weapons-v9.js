'use strict';
// ======================================================================
//  weapons-v9.js —— Batch 5 武器候选库（W01–W08）：
//    W01 mk14_dmr       可变倍率精确步枪（1.6× CQB <-> 4.2× 精确半自动 + 靶场对比）
//    W02 db_shotgun     双管霰弹枪（单管/双管齐发 + 逐发装填/中断 + 同步扣弹）
//    W03 lever_rifle    杠杆式步枪（独立射后杠杆循环，防切枪/换弹/检视跳冷却）
//    W04 mp5sd          消音冲锋枪（高机动 + 12m 声学半径，与常规微冲 32m 统一听觉规则）
//    W05 riot_shield    娱乐战术防暴盾 + 手枪（举盾/收盾、58° 正面格挡、侧后易伤、移速代价、3P/旁观姿态）
//    W06 crossbow       战术复合弓弩（68m/s 飞行速度 + 9.8m/s² 下坠 + 墙体遮挡 + boltId 单次去重结算）
//    W07 flare_gun      信号枪（限娱乐/自定义/靶场，区域标记/呼叫补给，可见范围/冷却/归属/无效落点处理）
//    W08 throwing_knife 可回收飞刀（专属击杀标记、不与地图陷阱混淆、每 knifeId 最多回收一次、重连防复制）
//  严格 IIFE 封装，无全局辅助函数泄漏。
// ======================================================================
(function () {
  const UNIT = (typeof U === 'number' && Number.isFinite(U)) ? U : 0.0254;
  const DEG2RAD = Math.PI / 180;
  const SHIELD_ARC_DEG = 58;
  const SHIELD_ARC_COS = Math.cos(SHIELD_ARC_DEG * DEG2RAD);
  const DEFAULT_GRAVITY = 9.8;

  function genPatternLocal(n, step, decay, yawAmp, yawFreq, phase) {
    const p = [[0, 0]];
    let pitch = 0;
    const ph = phase || 0;
    for (let i = 1; i < n; i++) {
      pitch += step * Math.exp(-(i - 1) * decay);
      p.push([pitch, yawAmp * Math.sin(i * yawFreq + ph) * Math.min(1, i / 4)]);
    }
    return p;
  }

  function normVec3(v) {
    const x = Number(v && v.x) || 0;
    const y = Number(v && v.y) || 0;
    const z = Number(v && v.z) || 0;
    const len = Math.hypot(x, y, z);
    if (len < 1e-8) return { x: 0, y: 0, z: -1 };
    return { x: x / len, y: y / len, z: z / len };
  }

  function copyVec3(v) {
    return { x: Number(v && v.x) || 0, y: Number(v && v.y) || 0, z: Number(v && v.z) || 0 };
  }

  function rotFromVel(v) {
    const x = Number(v && v.x) || 0;
    const y = Number(v && v.y) || 0;
    const z = Number(v && v.z) || 0;
    const h = Math.hypot(x, z);
    if (h < 1e-6 && Math.abs(y) < 1e-6) return { yaw: 0, pitch: 0 };
    return { yaw: Math.atan2(-x, -z), pitch: Math.atan2(y, h) };
  }

  function pointToSegDistSq(px, py, pz, ax, ay, az, bx, by, bz) {
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const lenSq = abx * abx + aby * aby + abz * abz;
    if (lenSq < 1e-10) {
      const dx = px - ax, dy = py - ay, dz = pz - az;
      return { distSq: dx * dx + dy * dy + dz * dz, t: 0 };
    }
    let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t;
    const dx = px - cx, dy = py - cy, dz = pz - cz;
    return { distSq: dx * dx + dy * dy + dz * dz, t };
  }

  // ====================================================================
  //  W01–W08 完整武器定义（注入全局 WEAPONS，保持 ARMORY_WEAPONS=32 / KNIVES=6 不变）
  // ====================================================================
  const CANDIDATES = {
    // W01: 可变倍率精确步枪（1.6× CQB 快瞄 <-> 4.2× 远距精确半自动，非狙击倍镜简单拉条）
    mk14_dmr: {
      id: 'mk14_dmr',
      candidateCode: 'W01',
      candidate: true,
      regularBuyDefault: false,
      name: 'Mk14 EBR 变倍精确步枪',
      short: 'MK14',
      slot: 1,
      type: 'rifle',
      subType: 'dmr',
      price: 3650,
      killReward: 300,
      damage: 58,
      hsMult: 3.6,
      armorPen: 0.88,
      rangeMod: 0.99,
      pen: 0.38,
      cycle: 0.21,
      auto: false,
      autoSniper: true,
      mag: 15,
      reserve: 60,
      reload: 2.65,
      draw: 0.95,
      speed: 224 * UNIT,
      scopedSpeed: 186 * UNIT,
      adsTime: 0.14,
      scope: true,
      zoom: [56, 22],
      zoomLevels: [1.6, 4.2],
      adsFov: 56,
      opticType: 'dmr',
      scopeOverlay: 'dmr',
      scopedInacc: 1.0,
      inaccScoped: 1.0,
      scopedRecoilMult: 0.72,
      spread: 0.32,
      inaccStand: 7.5,
      inaccCrouch: 4.5,
      inaccMove: 72,
      inaccJump: 260,
      inaccLand: 95,
      inaccFire: 18,
      recovery: 0.25,
      pattern: genPatternLocal(15, 0.92, 0.10, 0.32, 0.85, 0.0),
      recoilScale: 0.92,
      recoilRecover: 38,
      viewKick: [1.55, 0.34],
      tracer: 1,
      sound: 'mk14_dmr',
      vol: 0.98,
      soundRadiusM: 64,
      zombieKnockback: 2.1,
    },

    // W02: 双管霰弹枪（LMB 单管 1 发 / RMB 双管齐发 2 发，剩 1 发干净回退单管，逐发装填可中断）
    db_shotgun: {
      id: 'db_shotgun',
      candidateCode: 'W02',
      candidate: true,
      regularBuyDefault: false,
      name: '双管猎枪',
      short: '双管',
      slot: 1,
      type: 'shotgun',
      price: 1450,
      killReward: 900,
      damage: 24,
      pellets: 9,
      pelletSpread: 30,
      armorPen: 0.58,
      rangeMod: 0.68,
      pen: 0.09,
      cycle: 0.28,
      doubleCycle: 0.48,
      auto: false,
      doubleBarrel: true,
      mag: 2,
      reserve: 24,
      reload: 0.56,
      shellReload: true,
      draw: 0.92,
      speed: 228 * UNIT,
      spread: 6.2,
      inaccStand: 12.5,
      inaccCrouch: 9.2,
      inaccMove: 32,
      inaccJump: 145,
      inaccLand: 70,
      inaccFire: 42,
      recovery: 0.42,
      pattern: [[0, 0], [3.6, 0.55], [5.8, -0.45]],
      recoilRecover: 5.5,
      viewKick: [4.6, 1.05],
      tracer: 1,
      sound: 'db_shotgun',
      doubleSound: 'db_shotgun_double',
      vol: 1.08,
      soundRadiusM: 72,
      zombieKnockback: 4.5,
    },

    // W03: 杠杆式步枪（射后独立杠杆循环状态机，切枪/换弹/检视不可跳过剩余冷却）
    lever_rifle: {
      id: 'lever_rifle',
      candidateCode: 'W03',
      candidate: true,
      regularBuyDefault: false,
      name: '温彻斯特杠杆步枪',
      short: '杠杆',
      slot: 1,
      type: 'rifle',
      subType: 'lever',
      price: 2400,
      killReward: 450,
      damage: 78,
      hsMult: 3.2,
      armorPen: 0.84,
      rangeMod: 0.96,
      pen: 0.34,
      cycle: 0.78,
      leverAction: true,
      leverCycleDur: 0.72,
      auto: false,
      mag: 6,
      reserve: 36,
      reload: 0.52,
      shellReload: true,
      draw: 0.96,
      speed: 222 * UNIT,
      spread: 0.45,
      inaccStand: 4.2,
      inaccCrouch: 2.6,
      inaccMove: 78,
      inaccJump: 240,
      inaccLand: 85,
      inaccFire: 30,
      recovery: 0.34,
      pattern: genPatternLocal(6, 2.2, 0.08, 0.38, 1.3, 0.0),
      recoilRecover: 18,
      viewKick: [3.2, 0.58],
      tracer: 1,
      sound: 'lever_rifle',
      vol: 1.0,
      soundRadiusM: 68,
      zombieKnockback: 2.8,
    },

    // W04: 消音冲锋枪（近距高机动 + 极低枪口焰 + 12m 听觉半径 vs 常规微冲 32m）
    mp5sd: {
      id: 'mp5sd',
      candidateCode: 'W04',
      candidate: true,
      regularBuyDefault: false,
      name: 'MP5-SD 消音微冲',
      short: 'MP5-SD',
      slot: 1,
      type: 'smg',
      price: 1500,
      killReward: 600,
      damage: 27,
      armorPen: 0.62,
      rangeMod: 0.86,
      pen: 0.13,
      cycle: 0.078,
      auto: true,
      suppressed: true,
      muzzleFlashScale: 0.15,
      soundRadiusM: 12,
      mag: 30,
      reserve: 120,
      reload: 2.35,
      draw: 0.88,
      speed: 244 * UNIT,
      spread: 1.0,
      inaccStand: 8.6,
      inaccCrouch: 6.2,
      inaccMove: 18,
      inaccJump: 125,
      inaccLand: 48,
      inaccFire: 4.8,
      recovery: 0.27,
      pattern: genPatternLocal(30, 0.44, 0.085, 0.86, 0.52, 0.25),
      recoilScale: 0.92,
      recoilRecover: 54,
      viewKick: [0.40, 0.28],
      tracer: 0,
      sound: 'mp5sd',
      vol: 0.64,
      zombieKnockback: 0.95,
    },

    // W05: 娱乐模式战术防暴盾 + 副手手枪（举盾 58° 正面格挡、侧后全伤、移速乘 0.72、1P/3P 明确可辨）
    riot_shield: {
      id: 'riot_shield',
      candidateCode: 'W05',
      candidate: true,
      regularBuyDefault: false,
      entertainmentOnly: true,
      riotShield: true,
      name: '战术防暴盾',
      short: '防暴盾',
      slot: 1,
      type: 'shield',
      price: 1800,
      killReward: 300,
      damage: 34,
      armorPen: 0.58,
      rangeMod: 0.86,
      pen: 0.12,
      cycle: 0.18,
      auto: false,
      mag: 12,
      reserve: 48,
      reload: 2.3,
      draw: 0.95,
      speed: 232 * UNIT,
      shieldMoveMul: 0.72,
      shieldArcDeg: SHIELD_ARC_DEG,
      shieldArcCos: SHIELD_ARC_COS,
      spread: 1.8,
      inaccStand: 6.0,
      inaccCrouch: 4.4,
      inaccMove: 16,
      inaccJump: 200,
      inaccLand: 55,
      inaccFire: 24,
      recovery: 0.34,
      pattern: genPatternLocal(12, 1.18, 0.1, 0.35, 1.8, 0.0),
      recoilRecover: 6.8,
      viewKick: [1.4, 0.38],
      tracer: 0,
      sound: 'riot_pistol',
      vol: 0.84,
      soundRadiusM: 38,
      zombieKnockback: 1.8,
    },

    // W06: 战术复合弓弩（物理弩箭 68m/s + 重力 9.8m/s² + 墙体遮挡 + boltId 单次去重结算）
    crossbow: {
      id: 'crossbow',
      candidateCode: 'W06',
      candidate: true,
      regularBuyDefault: false,
      projectile: true,
      name: '战术复合弓弩',
      short: '弓弩',
      slot: 1,
      type: 'crossbow',
      price: 2850,
      killReward: 450,
      damage: 98,
      hsMult: 2.6,
      armorPen: 0.92,
      rangeMod: 0.99,
      pen: 0.15,
      cycle: 1.35,
      auto: false,
      boltSpeed: 68,
      boltGravity: DEFAULT_GRAVITY,
      mag: 1,
      reserve: 12,
      reload: 1.55,
      draw: 0.95,
      speed: 226 * UNIT,
      scopedSpeed: 170 * UNIT,
      scope: true,
      zoom: [52],
      zoomLevels: [1.5],
      adsFov: 52,
      opticType: 'holo',
      scopeOverlay: 'dot',
      scopedInacc: 0.6,
      inaccScoped: 0.6,
      scopedRecoilMult: 0.6,
      spread: 0.25,
      inaccStand: 2.2,
      inaccCrouch: 1.2,
      inaccMove: 48,
      inaccJump: 140,
      inaccLand: 55,
      inaccFire: 12,
      recovery: 0.25,
      pattern: [[0, 0], [0.8, 0.05]],
      recoilRecover: 12,
      viewKick: [1.35, 0.24],
      tracer: 0,
      suppressed: true,
      sound: 'crossbow',
      vol: 0.66,
      soundRadiusM: 8,
      zombieKnockback: 3.2,
    },

    // W07: 信号枪（严格限娱乐/自定义/靶场，区域标记 / 呼叫空投补给，可见范围/冷却/归属/无效落点）
    flare_gun: {
      id: 'flare_gun',
      candidateCode: 'W07',
      candidate: true,
      regularBuyDefault: false,
      entertainmentOnly: true,
      projectile: true,
      name: '战术信号枪',
      short: '信号枪',
      slot: 2,
      type: 'flare',
      price: 800,
      killReward: 300,
      damage: 25,
      armorPen: 0.35,
      rangeMod: 0.90,
      pen: 0.02,
      cycle: 1.2,
      auto: false,
      mag: 1,
      reserve: 3,
      reload: 1.85,
      draw: 0.85,
      speed: 242 * UNIT,
      flareModes: ['mark', 'supply'],
      flareSpeed: 26,
      flareGravity: DEFAULT_GRAVITY,
      visibleRadiusM: 28,
      markDurationSec: 14,
      cooldownSec: 20,
      spread: 2.0,
      inaccStand: 4.5,
      inaccCrouch: 3.0,
      inaccMove: 14,
      inaccJump: 120,
      inaccLand: 40,
      inaccFire: 20,
      recovery: 0.35,
      pattern: [[0, 0], [2.2, 0.2]],
      recoilRecover: 6,
      viewKick: [2.4, 0.45],
      tracer: 1,
      sound: 'flare_gun',
      vol: 0.96,
      soundRadiusM: 42,
      zombieKnockback: 1.0,
    },

    // W08: 可投掷和回收的飞刀（专属击杀标记，不与地图尖刺陷阱混淆，单次投掷最多回收一次）
    throwing_knife: {
      id: 'throwing_knife',
      candidateCode: 'W08',
      candidate: true,
      regularBuyDefault: false,
      throwableKnife: true,
      projectile: true,
      isMapTrap: false,
      killBadge: 'throwing_knife',
      killBadgeLabel: '飞刀绝杀',
      damageSource: 'throwing_knife',
      name: '战术飞刀',
      short: '飞刀',
      slot: 3,
      type: 'throwing_knife',
      price: 600,
      killReward: 1500,
      damage: 105,
      heavyDamage: 120,
      hsMult: 2.0,
      armorPen: 0.95,
      rangeMod: 1.0,
      pen: 0.05,
      cycle: 0.65,
      auto: false,
      mag: 1,
      reserve: 1,
      maxCarry: 2,
      throwSpeed: 34,
      throwGravity: DEFAULT_GRAVITY,
      draw: 0.55,
      speed: 250 * UNIT,
      spread: 0.3,
      inaccStand: 1.5,
      inaccCrouch: 1.0,
      inaccMove: 16,
      inaccJump: 90,
      inaccLand: 35,
      inaccFire: 10,
      recovery: 0.25,
      pattern: [[0, 0], [0.5, 0]],
      recoilRecover: 12,
      viewKick: [0.9, 0.22],
      suppressed: true,
      sound: 'throwing_knife',
      vol: 0.62,
      soundRadiusM: 6,
      zombieKnockback: 1.6,
    },
  };

  const IDS = Object.freeze([
    'mk14_dmr',
    'db_shotgun',
    'lever_rifle',
    'mp5sd',
    'riot_shield',
    'crossbow',
    'flare_gun',
    'throwing_knife',
  ]);

  // 自动合并至全局 WEAPONS（保持 ARMORY_WEAPONS 32 款与 KNIVES 6 款基线不变）
  if (typeof WEAPONS !== 'undefined' && WEAPONS && typeof WEAPONS === 'object') {
    for (let i = 0; i < IDS.length; i++) {
      const id = IDS[i];
      if (!WEAPONS[id]) WEAPONS[id] = CANDIDATES[id];
    }
  }

  // ====================================================================
  //  精简 SVG 图标与击杀徽章元数据（覆盖全部 W01–W08）
  // ====================================================================
  const ICONS = Object.freeze({
    mk14_dmr: Object.freeze({
      id: 'mk14_dmr', code: 'W01', label: 'Mk14 EBR', short: 'MK14', badgeText: '1.6×/4.2× DMR',
      accent: '#38bdf8', killBadge: 'mk14_dmr', killBadgeLabel: '精确点射',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 13h10l4-3h26l4 2h12"/><path d="M24 10V6h12v4"/><path d="M30 13l2 7h5l-2-7"/><path d="M10 13l-2 6h6l2-6"/></svg>',
    }),
    db_shotgun: Object.freeze({
      id: 'db_shotgun', code: 'W02', label: '双管猎枪', short: '双管', badgeText: '单/双管齐发',
      accent: '#f97316', killBadge: 'db_shotgun', killBadgeLabel: '双管轰击',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 15l12-3h40"/><path d="M18 9h40"/><path d="M6 15l-2 5h9l5-5"/></svg>',
    }),
    lever_rifle: Object.freeze({
      id: 'lever_rifle', code: 'W03', label: '杠杆步枪', short: '杠杆', badgeText: '杠杆循环',
      accent: '#eab308', killBadge: 'lever_rifle', killBadgeLabel: '杠杆狙杀',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 14l14-3h40"/><path d="M22 14h34"/><ellipse cx="26" cy="17" rx="6" ry="3"/><path d="M5 14l-2 5h10l6-5"/></svg>',
    }),
    mp5sd: Object.freeze({
      id: 'mp5sd', code: 'W04', label: 'MP5-SD', short: 'MP5-SD', badgeText: '消音 12m',
      accent: '#22c55e', killBadge: 'mp5sd', killBadgeLabel: '静音奇袭',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="38" y="8" width="22" height="5" rx="2"/><path d="M10 11h28v4H18l-4 5h-6l2-9z"/><path d="M28 15l4 7h4l-3-7"/></svg>',
    }),
    riot_shield: Object.freeze({
      id: 'riot_shield', code: 'W05', label: '战术防暴盾', short: '防暴盾', badgeText: '娱乐·正面格挡',
      accent: '#60a5fa', killBadge: 'riot_shield', killBadgeLabel: '盾墙压制',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="20" y="2" width="24" height="20" rx="4"/><rect x="25" y="6" width="14" height="5" rx="1"/><path d="M24 16h16"/></svg>',
    }),
    crossbow: Object.freeze({
      id: 'crossbow', code: 'W06', label: '战术弓弩', short: '弓弩', badgeText: '物理下坠',
      accent: '#a855f7', killBadge: 'crossbow', killBadgeLabel: '弩箭穿心',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 12h48"/><path d="M44 3c-8 4-8 14 0 18"/><path d="M44 3L26 12l18 9"/><path d="M52 9l6 3-6 3"/></svg>',
    }),
    flare_gun: Object.freeze({
      id: 'flare_gun', code: 'W07', label: '信号枪', short: '信号枪', badgeText: '娱乐·标记/补给',
      accent: '#ef4444', killBadge: 'flare_gun', killBadgeLabel: '信号炙烤',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8h28v6H24l-4 7h-6l4-13z"/><circle cx="52" cy="11" r="4"/><path d="M52 4v2M52 16v2M59 11h-2"/></svg>',
    }),
    throwing_knife: Object.freeze({
      id: 'throwing_knife', code: 'W08', label: '战术飞刀', short: '飞刀', badgeText: '可回收·专属徽章',
      accent: '#f43f5e', killBadge: 'throwing_knife', killBadgeLabel: '飞刀绝杀',
      svg: '<svg viewBox="0 0 64 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 12h16l4-4 24 4-24 4-4-4z"/><circle cx="14" cy="12" r="2"/></svg>',
    }),
  });

  function getWeaponIcon(id) {
    return ICONS[id] || null;
  }

  // ====================================================================
  //  常规购买解锁门控 & 娱乐模式限制（W01 靶场验证后解锁；W05/W07 限娱乐）
  // ====================================================================
  const regularBuyEnabled = {
    mk14_dmr: false,
    db_shotgun: false,
    lever_rifle: false,
    mp5sd: false,
    riot_shield: false,
    crossbow: false,
    flare_gun: false,
    throwing_knife: false,
  };
  let w01RangeValidated = false;

  const ENTERTAINMENT_MODES = new Set([
    'range', 'tdm', 'ffa', 'armsrace', 'zombie', 'knife_arena', 'parkour',
    'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'custom',
  ]);
  const RANKED_MODES = new Set(['comp', 'wingman', 'retake']);

  function isCandidate(id) {
    return Object.prototype.hasOwnProperty.call(CANDIDATES, id);
  }

  function isEntertainmentOnly(id) {
    const def = CANDIDATES[id] || (typeof WEAPONS !== 'undefined' && WEAPONS && WEAPONS[id]);
    return !!(def && def.entertainmentOnly);
  }

  function isRegularBuyEnabled(id) {
    if (!isCandidate(id)) return true;
    if (isEntertainmentOnly(id)) return false;
    return !!regularBuyEnabled[id];
  }

  function setRegularBuyEnabled(id, enabled) {
    if (!isCandidate(id)) return false;
    if (isEntertainmentOnly(id)) {
      regularBuyEnabled[id] = false;
      return false;
    }
    regularBuyEnabled[id] = !!enabled;
    return regularBuyEnabled[id];
  }

  function isWeaponAllowedInMode(id, modeId, opts) {
    const o = opts || {};
    const m = String(modeId || 'comp').toLowerCase();
    const def = CANDIDATES[id] || (typeof WEAPONS !== 'undefined' && WEAPONS && WEAPONS[id]);
    if (!def) return { ok: false, reason: 'unknown_weapon' };
    if (m === 'range') return { ok: true, reason: 'range_bench' };
    if (def.entertainmentOnly) {
      const isRanked = !!o.ranked || (RANKED_MODES.has(m) && !o.entertainment && !o.customRoom);
      if (isRanked) return { ok: false, reason: 'entertainment_only_blocked_in_ranked' };
      if (ENTERTAINMENT_MODES.has(m) || o.entertainment || o.customRoom) {
        return { ok: true, reason: 'entertainment_mode' };
      }
      return { ok: false, reason: 'entertainment_only' };
    }
    if (isCandidate(id) && RANKED_MODES.has(m) && !o.customRoom && !o.entertainment) {
      if (!isRegularBuyEnabled(id)) {
        return { ok: false, reason: 'range_validation_required' };
      }
    }
    return { ok: true, reason: 'allowed' };
  }

  function canBuyWeaponInMode(id, modeId, opts) {
    const o = opts || {};
    const m = String(modeId || 'comp').toLowerCase();
    const gate = isWeaponAllowedInMode(id, m, o);
    if (!gate.ok) return gate;
    if (!isCandidate(id)) return { ok: true, reason: 'standard' };
    if (isEntertainmentOnly(id)) return { ok: true, reason: gate.reason };
    if (m === 'range') return { ok: true, reason: 'range_bench' };
    if (isRegularBuyEnabled(id)) return { ok: true, reason: 'regular_buy_enabled' };
    if (o.customRoom || o.entertainment) return { ok: true, reason: 'custom_entertainment' };
    return { ok: false, reason: 'regular_buy_disabled' };
  }

  function getBuyMenuExtras(modeId, opts) {
    const m = String(modeId || 'comp').toLowerCase();
    const o = opts || {};
    const rifles = [];
    const pistols = [];
    const special = [];
    const seen = new Set();
    const addUnique = (arr, id) => {
      if (!seen.has(id)) {
        seen.add(id);
        arr.push(id);
      }
    };

    if (isRegularBuyEnabled('mk14_dmr') && isWeaponAllowedInMode('mk14_dmr', m, o).ok) {
      addUnique(rifles, 'mk14_dmr');
    }
    for (let i = 0; i < IDS.length; i++) {
      const id = IDS[i];
      if (id === 'mk14_dmr' || id === 'riot_shield' || id === 'flare_gun') continue;
      if (isRegularBuyEnabled(id) && isWeaponAllowedInMode(id, m, o).ok) {
        addUnique(special, id);
      }
    }
    if (isWeaponAllowedInMode('riot_shield', m, o).ok) {
      addUnique(special, 'riot_shield');
    }
    if (isWeaponAllowedInMode('flare_gun', m, o).ok) {
      addUnique(pistols, 'flare_gun');
    }

    const all = rifles.concat(pistols, special);
    const sections = [];
    if (rifles.length) sections.push({ title: '变倍精确步枪', items: rifles.slice() });
    const funItems = pistols.concat(special);
    if (funItems.length) sections.push({ title: '娱乐战术装备', items: funItems });
    return { rifles, pistols, special, all, sections };
  }

  // ====================================================================
  //  W01: 靶场量化对比基准（Mk14 EBR vs SCAR-20 vs AWP）
  // ====================================================================
  function summarizeW01Weapon(id) {
    const def = (typeof WEAPONS !== 'undefined' && WEAPONS && WEAPONS[id]) || CANDIDATES[id];
    if (!def) return null;
    const cycleSec = Number(def.cycle) || 0.25;
    const rpm = Math.round(60 / cycleSec);
    const dmg = Number(def.damage) || 50;
    const ap = Number(def.armorPen) || 0.8;
    const hsMult = Number(def.hsMult) || 4.0;
    const bodyDmgArmored = Math.round(dmg * ap);
    const headDmgArmored = Math.round(dmg * hsMult * ap);
    const shotsBody = Math.max(1, Math.ceil(100 / Math.max(1, bodyDmgArmored)));
    const shotsHead = Math.max(1, Math.ceil(100 / Math.max(1, headDmgArmored)));
    const ttkBodySec = Math.round((shotsBody - 1) * cycleSec * 1000) / 1000;
    const ttkHeadSec = Math.round((shotsHead - 1) * cycleSec * 1000) / 1000;
    const moveSpeedU = Math.round((def.speed || 215 * UNIT) / UNIT);
    const scopedMoveSpeedU = Math.round(((def.scopedSpeed || def.speed || 120 * UNIT)) / UNIT);
    const fovStages = Array.isArray(def.zoom) ? def.zoom.slice() : [40, 15];
    const zoomLevels = Array.isArray(def.zoomLevels)
      ? def.zoomLevels.slice()
      : (id === 'awp' ? [2.5, 8.0] : id === 'scar20' ? [2.5, 6.0] : [1.6, 4.2]);
    const adsTimeSec = typeof def.adsTime === 'number'
      ? def.adsTime
      : (id === 'awp' ? 0.32 : id === 'scar20' ? 0.28 : 0.14);
    return {
      id: def.id,
      name: def.name,
      type: def.type,
      fireMode: def.auto ? 'auto' : (def.autoSniper ? 'semi_auto_dmr' : 'bolt_action'),
      fovStages,
      zoomLevels,
      adsTimeSec,
      moveSpeedU,
      scopedMoveSpeedU,
      rpm,
      cycleSec,
      bodyDamage: dmg,
      bodyDmgArmored,
      headDamage: Math.round(dmg * hsMult),
      headDmgArmored,
      shotsToKillBody: shotsBody,
      shotsToKillHead: shotsHead,
      ttkBodySec,
      ttkHeadSec,
      recoilRecover: Number(def.recoilRecover) || 0,
      hipfireInacc: Number(def.inaccStand) || 0,
      scopedInacc: Number(def.inaccScoped != null ? def.inaccScoped : def.scopedInacc) || 1.0,
    };
  }

  function compareW01InRange(opts) {
    const o = opts || {};
    const mk14 = summarizeW01Weapon('mk14_dmr');
    const scar20 = summarizeW01Weapon('scar20');
    const awp = summarizeW01Weapon('awp');

    const cqbFovDeltaVsScar = mk14 && scar20 ? (mk14.fovStages[0] - scar20.fovStages[0]) : 16;
    const lowMagDeltaVsScar = mk14 && scar20 ? Math.round((scar20.zoomLevels[0] - mk14.zoomLevels[0]) * 100) / 100 : 0.9;
    const scopedSpeedAdvantagePctVsScar = mk14 && scar20
      ? Math.round(((mk14.scopedMoveSpeedU - scar20.scopedMoveSpeedU) / Math.max(1, scar20.scopedMoveSpeedU)) * 100)
      : 55;
    const scopedSpeedAdvantagePctVsAwp = mk14 && awp
      ? Math.round(((mk14.scopedMoveSpeedU - awp.scopedMoveSpeedU) / Math.max(1, awp.scopedMoveSpeedU)) * 100)
      : 86;
    const adsSpeedAdvantagePctVsScar = mk14 && scar20
      ? Math.round(((scar20.adsTimeSec - mk14.adsTimeSec) / Math.max(0.01, scar20.adsTimeSec)) * 100)
      : 50;
    const hipfireViabilityRatioVsScar = mk14 && scar20
      ? Math.round((scar20.hipfireInacc / Math.max(0.1, mk14.hipfireInacc)) * 100) / 100
      : 4.8;
    const recoilRecoverAdvantageVsScar = mk14 && scar20
      ? Math.round(((mk14.recoilRecover - scar20.recoilRecover) / Math.max(1, scar20.recoilRecover)) * 100)
      : 36;
    const fireModelDistinct = !!(
      mk14 && scar20 && awp &&
      mk14.fireMode !== scar20.fireMode &&
      mk14.fireMode !== awp.fireMode
    );
    const beyondT03Slider = !!(
      fireModelDistinct &&
      cqbFovDeltaVsScar >= 12 &&
      scopedSpeedAdvantagePctVsScar >= 30 &&
      adsSpeedAdvantagePctVsScar >= 25 &&
      hipfireViabilityRatioVsScar >= 3.0
    );

    w01RangeValidated = beyondT03Slider;
    if (o.autoUnlock && beyondT03Slider) {
      regularBuyEnabled.mk14_dmr = true;
    }

    const summaryLines = [
      'W01 Mk14 EBR (1.6×/4.2× 半自动 DMR) vs SCAR-20 (2.5×/6.0× 全自动连狙) vs AWP (2.5×/8.0× 栓动狙)',
      '一档近距视野: ' + mk14.fovStages[0] + '° vs ' + scar20.fovStages[0] + '° / ' + awp.fovStages[0] + '° (+' + cqbFovDeltaVsScar + '° 红点级快瞄)',
      '开镜移速: ' + mk14.scopedMoveSpeedU + 'u/s vs ' + scar20.scopedMoveSpeedU + 'u/s (+' + scopedSpeedAdvantagePctVsScar + '%) / ' + awp.scopedMoveSpeedU + 'u/s (+' + scopedSpeedAdvantagePctVsAwp + '%)',
      '开镜就绪: ' + Math.round(mk14.adsTimeSec * 1000) + 'ms vs ' + Math.round(scar20.adsTimeSec * 1000) + 'ms (-' + adsSpeedAdvantagePctVsScar + '%)；腰射散布收紧 ' + hipfireViabilityRatioVsScar + '×',
      '射速与回正: ' + mk14.rpm + ' RPM / 回正 ' + mk14.recoilRecover + ' vs SCAR-20 ' + scar20.rpm + ' RPM / ' + scar20.recoilRecover + '；非 T03 倍率滑条可替代',
    ];

    return {
      weapons: { mk14_dmr: mk14, scar20, awp },
      distinctions: {
        cqbFovDeltaVsScar,
        lowMagDeltaVsScar,
        scopedSpeedAdvantagePctVsScar,
        scopedSpeedAdvantagePctVsAwp,
        adsSpeedAdvantagePctVsScar,
        hipfireViabilityRatioVsScar,
        recoilRecoverAdvantageVsScar,
        fireModelDistinct,
        beyondT03Slider,
      },
      rangeValidated: w01RangeValidated,
      regularBuyEnabled: isRegularBuyEnabled('mk14_dmr'),
      verdict: beyondT03Slider ? 'DISTINCT_ARCHETYPE_KEEP_WEAPON' : 'MERGE_TO_T03',
      summaryLines,
    };
  }

  // ====================================================================
  //  W02: 双管霰弹枪单/双管结算 & 逐发装填工具（Host/Client 同步扣弹一致）
  // ====================================================================
  function resolveDoubleBarrelFire(weaponInst, wantDouble, infiniteAmmo) {
    if (!weaponInst || !weaponInst.def) {
      return { ok: false, barrels: 0, shellsConsumed: 0, pellets: 0, magAfter: 0, fallbackSingle: false, cycleSec: 0.2, cooldownSec: 0.2, soundKey: 'dry', kickMul: 1 };
    }
    const def = weaponInst.def;
    const curMag = Math.max(0, Math.floor(Number(weaponInst.mag) || 0));
    if (curMag <= 0) {
      return { ok: false, barrels: 0, shellsConsumed: 0, pellets: 0, magAfter: 0, fallbackSingle: false, cycleSec: 0.2, cooldownSec: 0.2, soundKey: 'dry', kickMul: 1 };
    }
    const basePellets = def.pellets || 9;
    const reqDouble = !!wantDouble && !!def.doubleBarrel;
    const barrels = reqDouble ? (curMag >= 2 ? 2 : 1) : 1;
    const fallbackSingle = reqDouble && curMag === 1;
    const shellsConsumed = barrels;
    const magAfter = infiniteAmmo ? curMag : Math.max(0, curMag - shellsConsumed);
    const cd = barrels === 2 ? (def.doubleCycle || 0.48) : (def.cycle || 0.28);
    return {
      ok: true,
      barrels,
      shellsConsumed,
      pellets: basePellets * barrels,
      magAfter,
      fallbackSingle,
      cycleSec: cd,
      cooldownSec: cd,
      soundKey: barrels === 2 ? (def.doubleSound || 'db_shotgun_double') : (def.sound || 'db_shotgun'),
      kickMul: barrels === 2 ? 1.55 : 1.0,
    };
  }

  function reloadOneShell(weaponInst, infiniteAmmo) {
    if (!weaponInst || !weaponInst.def) return { loaded: false, mag: 0, reserve: 0, complete: true };
    const def = weaponInst.def;
    const cap = def.mag || 0;
    if (weaponInst.mag < cap && (weaponInst.reserve > 0 || infiniteAmmo)) {
      weaponInst.mag += 1;
      if (!infiniteAmmo) weaponInst.reserve = Math.max(0, weaponInst.reserve - 1);
      const complete = weaponInst.mag >= cap || (!infiniteAmmo && weaponInst.reserve <= 0);
      return { loaded: true, mag: weaponInst.mag, reserve: weaponInst.reserve, complete };
    }
    return { loaded: false, mag: weaponInst.mag, reserve: weaponInst.reserve, complete: true };
  }

  // ====================================================================
  //  W03: 杠杆式步枪独立循环状态机（严格防切枪/换弹/检视跳冷却）
  // ====================================================================
  function beginLeverCycle(weaponInst) {
    if (!weaponInst || !weaponInst.def || !weaponInst.def.leverAction) return 0;
    const dur = Number(weaponInst.def.leverCycleDur) || 0.72;
    weaponInst.leverCycleDur = dur;
    weaponInst.leverCycleLeft = dur;
    weaponInst.leverCycleActive = true;
    return dur;
  }

  function canFireLever(weaponInst) {
    if (!weaponInst || !weaponInst.def || !weaponInst.def.leverAction) return true;
    return (Number(weaponInst.leverCycleLeft) || 0) <= 1e-6;
  }

  function tickLeverCycle(actor, dt) {
    if (!actor || !actor.alive || !actor.weapon || !actor.weapon.def || !actor.weapon.def.leverAction) {
      return { active: false, left: 0, completed: false };
    }
    const w = actor.weapon;
    const left0 = Number(w.leverCycleLeft) || 0;
    if (left0 <= 0) {
      w.leverCycleLeft = 0;
      w.leverCycleActive = false;
      return { active: false, left: 0, completed: false };
    }
    const now = actor.game ? (Number(actor.game.time) || 0) : 0;
    // 掏枪未完成、换弹中、安拆包中均暂停杠杆推进（既不清空也不允许后台偷跑跳过！）
    if (actor.reloading || actor.planting || actor.defusing || now < (actor.drawEnd || 0)) {
      w.leverCycleActive = true;
      return { active: true, left: left0, completed: false, paused: true };
    }
    const step = Math.max(0, Number(dt) || 0);
    const next = Math.max(0, left0 - step);
    w.leverCycleLeft = next;
    if (next <= 1e-6) {
      w.leverCycleLeft = 0;
      w.leverCycleActive = false;
      if (actor.events && Array.isArray(actor.events)) {
        actor.events.push({ t: 'lever_done', id: w.id });
      }
      if (typeof actor.sfx === 'function') actor.sfx('lever_cycle', 0.42, 1.0);
      return { active: false, left: 0, completed: true };
    }
    w.leverCycleActive = true;
    return { active: true, left: next, completed: false };
  }

  // ====================================================================
  //  W04: 统一声学听觉半径（覆盖消音/常规冲锋枪/全库武器，玩家与机器人一致）
  // ====================================================================
  function getSoundRadius(weaponOrId) {
    if (typeof weaponOrId === 'number' && Number.isFinite(weaponOrId)) {
      return Math.max(0, weaponOrId);
    }
    let def = null;
    if (typeof weaponOrId === 'string') {
      def = CANDIDATES[weaponOrId] || (typeof WEAPONS !== 'undefined' && WEAPONS && WEAPONS[weaponOrId]) || null;
    } else if (weaponOrId && typeof weaponOrId === 'object') {
      def = weaponOrId.def || weaponOrId;
    }
    if (!def) return 60;
    if (typeof def.soundRadiusM === 'number' && Number.isFinite(def.soundRadiusM)) {
      return Math.max(0, def.soundRadiusM);
    }
    if (def.suppressed) return def.type === 'smg' ? 12 : 14;
    if (def.type === 'smg') return 32;
    if (def.type === 'pistol') return 40;
    if (def.type === 'knife' || def.type === 'throwing_knife') return 6;
    if (def.type === 'crossbow') return 8;
    if (def.type === 'flare') return 42;
    if (def.type === 'zeus') return 48;
    if (def.type === 'rifle') return 65;
    return 75;
  }

  // ====================================================================
  //  W05: 战术防暴盾正面 58° 弧面格挡判定 & 侧后方全伤
  // ====================================================================
  function evaluateShieldBlock(defender, incoming, opts) {
    const o = opts || {};
    const threshold = Number(o.thresholdCos) || SHIELD_ARC_COS;
    if (!defender || defender.alive === false) {
      return { blocked: false, dot: -1, threshold, zone: 'none', shieldRaised: false, damageMul: 1 };
    }
    const activeDef = (defender.weapon && defender.weapon.def) || defender.def || null;
    const hasShieldEquipped = o.ignoreActiveWeapon ? true : !!(activeDef && activeDef.riotShield);
    const shieldRaised = !!(
      hasShieldEquipped &&
      (defender.shieldRaised || (defender.weapon && defender.weapon.shieldRaised))
    );
    // 计算防御者水平正前方单位向量（遵循 SANDSTORM yaw 约定: fwd = (-sin(yaw), 0, -cos(yaw))）
    let fx = 0, fz = -1;
    if (typeof defender.yaw === 'number' && Number.isFinite(defender.yaw)) {
      fx = -Math.sin(defender.yaw);
      fz = -Math.cos(defender.yaw);
    } else if (defender.forward && typeof defender.forward === 'object') {
      const fl = Math.hypot(defender.forward.x || 0, defender.forward.z || 0);
      if (fl > 1e-6) { fx = defender.forward.x / fl; fz = defender.forward.z / fl; }
    }

    // incomingFromDir: 从防御者指向攻击源的水平单位向量
    let ix = 0, iz = 0;
    const inc = incoming || {};
    if (inc.incomingFromDir) {
      ix = Number(inc.incomingFromDir.x) || 0;
      iz = Number(inc.incomingFromDir.z) || 0;
    } else if (inc.attackerPos && defender.pos) {
      ix = (Number(inc.attackerPos.x) || 0) - (Number(defender.pos.x) || 0);
      iz = (Number(inc.attackerPos.z) || 0) - (Number(defender.pos.z) || 0);
    } else if (inc.bulletDir) {
      // 子弹飞行方向是从攻击者射向防御者，反向即为从防御者指向来弹方向
      ix = -(Number(inc.bulletDir.x) || 0);
      iz = -(Number(inc.bulletDir.z) || 0);
    } else if (typeof inc.x === 'number' || typeof inc.z === 'number') {
      // 直接传向量时默认按来弹来源方向（from defender toward threat）
      ix = Number(inc.x) || 0;
      iz = Number(inc.z) || 0;
    }

    const il = Math.hypot(ix, iz);
    if (il < 1e-6) {
      return { blocked: false, dot: 0, threshold, zone: 'flank', shieldRaised, damageMul: 1 };
    }
    ix /= il;
    iz /= il;
    const dot = fx * ix + fz * iz;
    const zone = dot > threshold ? 'front' : (dot < -0.35 ? 'rear' : 'flank');
    const blocked = !!(shieldRaised && dot > threshold);
    return {
      blocked,
      dot: Math.round(dot * 10000) / 10000,
      threshold: Math.round(threshold * 10000) / 10000,
      zone,
      shieldRaised,
      damageMul: blocked ? 0 : 1,
    };
  }

  // ====================================================================
  //  W06: 弓弩物理弩箭管理器（飞行时间 + 9.8m/s² 下坠 + 遮挡 + boltId 去重）
  // ====================================================================
  function createBoltManager() {
    let seq = 0;
    const active = new Map();       // boltId -> bolt
    const settledBolts = new Set(); // 所有已结算命中的 boltId（严格防重伤/重放重复结算）

    function nextBoltId() {
      seq += 1;
      return 'bolt_' + seq;
    }

    function spawnBolt(params) {
      const p = params || {};
      const boltId = p.boltId ? String(p.boltId) : nextBoltId();
      if (active.has(boltId)) return active.get(boltId);
      const dir = normVec3(p.dir || { x: 0, y: 0, z: -1 });
      const speed = Number.isFinite(Number(p.speed)) ? Number(p.speed) : CANDIDATES.crossbow.boltSpeed;
      const gravity = Number.isFinite(Number(p.gravity)) ? Number(p.gravity) : DEFAULT_GRAVITY;
      const pos = copyVec3(p.origin || p.pos);
      const bolt = {
        boltId,
        ownerId: p.ownerId != null ? p.ownerId : null,
        team: p.team || null,
        pos,
        prevPos: copyVec3(pos),
        vel: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
        speed,
        gravity,
        damage: Number.isFinite(Number(p.damage)) ? Number(p.damage) : CANDIDATES.crossbow.damage,
        hsMult: Number.isFinite(Number(p.hsMult)) ? Number(p.hsMult) : CANDIDATES.crossbow.hsMult,
        armorPen: Number.isFinite(Number(p.armorPen)) ? Number(p.armorPen) : CANDIDATES.crossbow.armorPen,
        age: 0,
        maxLife: Number.isFinite(Number(p.maxLife)) ? Number(p.maxLife) : 4.5,
        createdAt: Number(p.createdAt) || 0,
        stuck: false,
        hitSettled: settledBolts.has(boltId),
      };
      active.set(boltId, bolt);
      return bolt;
    }

    function canSettleBoltHit(boltId) {
      const id = String(boltId || '');
      if (!id) return false;
      if (settledBolts.has(id)) return false;
      const b = active.get(id);
      if (b && b.hitSettled) return false;
      return true;
    }

    function markBoltSettled(boltId) {
      const id = String(boltId || '');
      if (!id) return false;
      if (settledBolts.has(id)) return false;
      settledBolts.add(id);
      const b = active.get(id);
      if (b) b.hitSettled = true;
      return true;
    }

    function defaultFindActorHit(aPos, bPos, maxDist, bolt, actors, ff) {
      if (!Array.isArray(actors) || !actors.length) return null;
      const dx = bPos.x - aPos.x, dy = bPos.y - aPos.y, dz = bPos.z - aPos.z;
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen < 1e-6) return null;
      let best = null;
      for (let i = 0; i < actors.length; i++) {
        const ac = actors[i];
        if (!ac || !ac.alive || ac.id === bolt.ownerId) continue;
        if (!ff && bolt.team && ac.team && ac.team === bolt.team) continue;
        const ap = ac.pos;
        if (!ap) continue;
        // 头部优先检测
        const headY = ap.y + (ac.ducked ? 1.18 : 1.62);
        const hHit = pointToSegDistSq(ap.x, headY, ap.z, aPos.x, aPos.y, aPos.z, bPos.x, bPos.y, bPos.z);
        const hDist = hHit.t * segLen;
        if (hHit.distSq <= 0.22 * 0.22 && hDist <= maxDist) {
          if (!best || hDist < best.dist) {
            best = {
              actor: ac,
              group: 'head',
              dist: hDist,
              point: { x: aPos.x + dx * hHit.t, y: aPos.y + dy * hHit.t, z: aPos.z + dz * hHit.t },
            };
          }
          continue;
        }
        // 躯干检测
        const bodyY = ap.y + (ac.ducked ? 0.65 : 0.98);
        const bHit = pointToSegDistSq(ap.x, bodyY, ap.z, aPos.x, aPos.y, aPos.z, bPos.x, bPos.y, bPos.z);
        const bDist = bHit.t * segLen;
        if (bHit.distSq <= 0.42 * 0.42 && bDist <= maxDist) {
          if (!best || bDist < best.dist) {
            best = {
              actor: ac,
              group: 'chest',
              dist: bDist,
              point: { x: aPos.x + dx * bHit.t, y: aPos.y + dy * bHit.t, z: aPos.z + dz * bHit.t },
            };
          }
        }
      }
      return best;
    }

    function step(dt, opts) {
      const o = opts || {};
      const stepDt = Math.max(0, Number(dt) || 0);
      const hits = [];
      const worldHits = [];
      const toRemove = [];

      for (const bolt of active.values()) {
        if (bolt.stuck) {
          bolt.age += stepDt;
          if (bolt.age >= bolt.maxLife) toRemove.push(bolt.boltId);
          continue;
        }
        bolt.age += stepDt;
        if (bolt.age > bolt.maxLife) {
          toRemove.push(bolt.boltId);
          continue;
        }
        bolt.prevPos = copyVec3(bolt.pos);
        // 半隐式重力积分（可见下坠）
        bolt.vel.y -= bolt.gravity * stepDt;
        const nextPos = {
          x: bolt.pos.x + bolt.vel.x * stepDt,
          y: bolt.pos.y + bolt.vel.y * stepDt,
          z: bolt.pos.z + bolt.vel.z * stepDt,
        };
        const dx = nextPos.x - bolt.pos.x;
        const dy = nextPos.y - bolt.pos.y;
        const dz = nextPos.z - bolt.pos.z;
        const segLen = Math.hypot(dx, dy, dz);
        if (segLen < 1e-7) continue;
        const segDir = { x: dx / segLen, y: dy / segLen, z: dz / segLen };

        // 1) 优先射线检测世界几何遮挡（隔墙绝不穿墙命中角色）
        let maxDist = segLen;
        let wHit = null;
        if (typeof o.worldRaycast === 'function') {
          wHit = o.worldRaycast(bolt.pos, segDir, segLen, bolt);
          if (wHit && typeof wHit.t === 'number' && wHit.t >= 0 && wHit.t <= segLen) {
            maxDist = wHit.t;
          } else if (wHit && wHit.hit && wHit.point) {
            const wd = Math.hypot(wHit.point.x - bolt.pos.x, wHit.point.y - bolt.pos.y, wHit.point.z - bolt.pos.z);
            if (wd <= segLen) maxDist = wd;
          } else {
            wHit = null;
          }
        }

        // 2) 仅在遮挡点之前检测角色命中
        let aHit = null;
        if (typeof o.hitActors === 'function') {
          aHit = o.hitActors(bolt.pos, nextPos, maxDist, bolt);
        } else if (Array.isArray(o.actors)) {
          aHit = defaultFindActorHit(bolt.pos, nextPos, maxDist, bolt, o.actors, !!o.ff);
        }

        if (aHit && aHit.actor && (!wHit || (aHit.dist != null ? aHit.dist : 0) <= maxDist)) {
          bolt.pos = copyVec3(aHit.point || nextPos);
          bolt.stuck = true;
          toRemove.push(bolt.boltId);
          endpoints.set(bolt.boltId, {
            boltId: bolt.boltId,
            point: copyVec3(bolt.pos),
            normal: { x: 0, y: 1, z: 0 },
            hitActorId: aHit.actor.id != null ? aHit.actor.id : null,
            stuck: false,
            authoritative: !o.visualOnly,
          });
          // 严格按 boltId 去重：同一支弩箭绝不重复结算
          if (markBoltSettled(bolt.boltId)) {
            const isHs = aHit.group === 'head';
            const finalDmg = Math.round(bolt.damage * (isHs ? bolt.hsMult : 1));
            const ev = {
              boltId: bolt.boltId,
              ownerId: bolt.ownerId,
              team: bolt.team,
              actor: aHit.actor,
              group: aHit.group || 'chest',
              headshot: isHs,
              damage: finalDmg,
              point: copyVec3(bolt.pos),
              dir: segDir,
              weaponId: 'crossbow',
            };
            hits.push(ev);
            if (typeof o.onHit === 'function') o.onHit(ev);
          }
          continue;
        }

        if (wHit) {
          const hitPt = wHit.point ? copyVec3(wHit.point) : {
            x: bolt.pos.x + segDir.x * maxDist,
            y: bolt.pos.y + segDir.y * maxDist,
            z: bolt.pos.z + segDir.z * maxDist,
          };
          bolt.pos = hitPt;
          bolt.vel = { x: 0, y: 0, z: 0 };
          bolt.stuck = true;
          const wev = {
            boltId: bolt.boltId,
            point: copyVec3(hitPt),
            normal: wHit.normal ? copyVec3(wHit.normal) : { x: 0, y: 1, z: 0 },
            occluded: true,
          };
          if (!o.visualOnly) {
            endpoints.set(bolt.boltId, {
              boltId: bolt.boltId,
              point: copyVec3(hitPt),
              normal: copyVec3(wev.normal),
              hitActorId: null,
              stuck: true,
              authoritative: true,
            });
          }
          worldHits.push(wev);
          if (typeof o.onWorldHit === 'function') o.onWorldHit(wev);
          continue;
        }

        bolt.pos = nextPos;
      }

      for (let i = 0; i < toRemove.length; i++) active.delete(toRemove[i]);
      return { hits, worldHits, activeCount: active.size };
    }

    function clear() {
      active.clear();
      settledBolts.clear();
      endpoints.clear();
    }

    const endpoints = new Map();

    function applyAuthoritativeHit(ev) {
      if (!ev || !ev.boltId) return null;
      const id = String(ev.boltId);
      const pt = copyVec3(ev.point || ev.pos);
      const nrm = ev.normal ? copyVec3(ev.normal) : { x: 0, y: 1, z: 0 };
      const hitActorId = ev.hitActorId != null ? ev.hitActorId : null;
      const stuck = !!ev.stuck;
      settledBolts.add(id);
      const ep = {
        boltId: id,
        point: copyVec3(pt),
        normal: copyVec3(nrm),
        hitActorId,
        stuck,
        authoritative: true,
      };
      endpoints.set(id, ep);
      const existing = active.get(id);
      if (hitActorId != null && !stuck) {
        active.delete(id);
      } else if (stuck) {
        if (existing) {
          existing.pos = copyVec3(pt);
          existing.vel = { x: 0, y: 0, z: 0 };
          existing.stuck = true;
          existing.hitSettled = true;
          existing.authoritativeSettled = true;
        } else {
          active.set(id, {
            boltId: id,
            ownerId: ev.ownerId != null ? ev.ownerId : null,
            team: ev.team || null,
            pos: copyVec3(pt),
            prevPos: copyVec3(pt),
            vel: { x: 0, y: 0, z: 0 },
            gravity: DEFAULT_GRAVITY,
            damage: CANDIDATES.crossbow.damage,
            hsMult: CANDIDATES.crossbow.hsMult,
            age: 0,
            maxLife: 4.5,
            stuck: true,
            hitSettled: true,
            authoritativeSettled: true,
          });
        }
      } else {
        active.delete(id);
      }
      return ep;
    }

    function exportSnapshot() {
      const list = [];
      for (const b of active.values()) {
        list.push({
          boltId: b.boltId,
          ownerId: b.ownerId,
          team: b.team,
          pos: copyVec3(b.pos),
          vel: copyVec3(b.vel),
          age: b.age,
          stuck: b.stuck,
          hitSettled: b.hitSettled,
        });
      }
      return {
        seq,
        active: list,
        settledBolts: Array.from(settledBolts),
        endpoints: Array.from(endpoints.values()).map((ep) => Object.assign({}, ep, {
          point: copyVec3(ep.point),
          normal: copyVec3(ep.normal),
        })),
      };
    }

    function importSnapshot(snap) {
      if (!snap || typeof snap !== 'object') return;
      if (typeof snap.seq === 'number' && snap.seq > seq) seq = snap.seq;
      if (Array.isArray(snap.settledBolts)) {
        for (let i = 0; i < snap.settledBolts.length; i++) {
          settledBolts.add(String(snap.settledBolts[i]));
        }
      }
      if (Array.isArray(snap.endpoints)) {
        for (let i = 0; i < snap.endpoints.length; i++) {
          const ep = snap.endpoints[i];
          if (ep && ep.boltId) {
            endpoints.set(String(ep.boltId), Object.assign({}, ep, {
              point: copyVec3(ep.point),
              normal: copyVec3(ep.normal),
            }));
          }
        }
      }
      active.clear();
      if (Array.isArray(snap.active)) {
        for (let i = 0; i < snap.active.length; i++) {
          const item = snap.active[i];
          if (!item || !item.boltId) continue;
          const b = spawnBolt({
            boltId: item.boltId,
            ownerId: item.ownerId,
            team: item.team,
            origin: item.pos,
            dir: item.vel,
            speed: Math.hypot(item.vel.x || 0, item.vel.y || 0, item.vel.z || 0),
          });
          b.vel = copyVec3(item.vel);
          b.age = Number(item.age) || 0;
          b.stuck = !!item.stuck;
          b.hitSettled = !!item.hitSettled || settledBolts.has(b.boltId);
        }
      }
    }

    return {
      spawnBolt,
      step,
      applyAuthoritativeHit,
      canSettleBoltHit,
      markBoltSettled,
      getEndpoint: (id) => endpoints.get(String(id || '')) || null,
      getEndpoints: () => Array.from(endpoints.values()),
      getActive: () => Array.from(active.values()).map((b) => Object.assign({}, b, {
        id: b.boltId,
        pos: copyVec3(b.pos),
        vel: copyVec3(b.vel),
        dir: normVec3(b.vel),
        rot: rotFromVel(b.vel),
        stuck: !!b.stuck,
        recovered: false,
        mode: 'bolt',
      })),
      isSettled: (id) => settledBolts.has(String(id || '')),
      clear,
      exportSnapshot,
      importSnapshot,
    };
  }

  // ====================================================================
  //  W07: 信号枪管理器（娱乐房门控 / 冷却 / 归属 / 区域标记 / 空投补给 / 无效落点）
  // ====================================================================
  function createFlareManager() {
    let seq = 0;
    const projectiles = new Map();
    const activeZones = new Map();
    const supplyCrates = new Map();
    const cooldownUntil = new Map(); // ownerKey -> readyAtSec
    const endpoints = new Map(); // flareId -> authoritative landing endpoint

    function setCooldownReadyAt(ownerId, readyAt) {
      const key = String(ownerId != null ? ownerId : 'local');
      const t = Number(readyAt);
      if (!Number.isFinite(t) || t <= 0) cooldownUntil.delete(key);
      else cooldownUntil.set(key, t);
    }

    function canUseFlare(modeId, opts) {
      return isWeaponAllowedInMode('flare_gun', modeId, opts);
    }

    function toggleFlareMode(weaponInst) {
      if (!weaponInst) return 'mark';
      const cur = weaponInst.flareMode === 'supply' ? 'supply' : 'mark';
      weaponInst.flareMode = cur === 'mark' ? 'supply' : 'mark';
      return weaponInst.flareMode;
    }

    function getCooldownRemaining(ownerId, now) {
      const key = String(ownerId != null ? ownerId : 'local');
      const readyAt = cooldownUntil.get(key) || 0;
      return Math.max(0, readyAt - (Number(now) || 0));
    }

    function canActorFire(actorOrId, now, modeId, opts) {
      const id = (actorOrId && typeof actorOrId === 'object')
        ? (actorOrId.id != null ? actorOrId.id : 'local')
        : (actorOrId != null ? actorOrId : 'local');
      if (modeId != null) {
        const gate = canUseFlare(modeId, opts);
        if (!gate.ok) return { ok: false, reason: gate.reason, cooldownLeft: 0 };
      }
      const rem = getCooldownRemaining(id, now);
      if (rem > 1e-6) {
        return { ok: false, reason: 'cooldown', cooldownLeft: Math.round(rem * 100) / 100 };
      }
      return { ok: true, reason: 'ok', cooldownLeft: 0 };
    }

    function validateFlareLanding(pos, opts) {
      const o = opts || {};
      const mode = o.mode === 'supply' ? 'supply' : 'mark';
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
        return { valid: false, reason: 'invalid_surface', cooldownRefunded: true, message: '信号弹落点无效，冷却已退还' };
      }
      if (typeof o.checkBounds === 'function' && !o.checkBounds(pos)) {
        return { valid: false, reason: 'out_of_bounds', cooldownRefunded: true, message: '信号弹超出战场边界，冷却已退还' };
      }
      if (mode === 'supply' && typeof o.checkOpenSky === 'function' && !o.checkOpenSky(pos)) {
        return { valid: false, reason: 'ceiling_blocked', cooldownRefunded: true, message: '上方存在室内顶棚遮挡，无法空投补给，冷却已退还' };
      }
      return { valid: true, reason: 'ok', cooldownRefunded: false, message: mode === 'supply' ? '已呼叫空投补给' : '战术信号区域已标记' };
    }

    function fireFlare(params) {
      const p = params || {};
      const now = Number(p.now) || 0;
      const visualOnly = !!p.visualOnly;
      const ownerKey = String(p.ownerId != null ? p.ownerId : 'local');
      if (!visualOnly) {
        const gate = canUseFlare(p.modeId || 'range', p.opts);
        if (!gate.ok) {
          return { ok: false, reason: gate.reason };
        }
        const rem = getCooldownRemaining(ownerKey, now);
        if (rem > 1e-6) {
          return { ok: false, reason: 'cooldown', cooldownLeft: Math.round(rem * 100) / 100 };
        }
      }
      seq += 1;
      const flareId = p.flareId ? String(p.flareId) : ('flare_' + seq);
      const mode = p.flareMode === 'supply' || p.mode === 'supply' ? 'supply' : 'mark';
      const dir = normVec3(p.dir || { x: 0, y: 0.35, z: -1 });
      const speed = Number.isFinite(Number(p.speed)) ? Number(p.speed) : CANDIDATES.flare_gun.flareSpeed;
      const gravity = Number.isFinite(Number(p.gravity)) ? Number(p.gravity) : DEFAULT_GRAVITY;
      const cdSec = Number.isFinite(Number(p.cooldownSec)) ? Number(p.cooldownSec) : CANDIDATES.flare_gun.cooldownSec;
      if (!visualOnly || (Number.isFinite(Number(p.cooldownSec)) && Number(p.cooldownSec) > 0)) {
        cooldownUntil.set(ownerKey, now + cdSec);
      }

      const proj = {
        flareId,
        ownerId: p.ownerId != null ? p.ownerId : 'local',
        ownerKey,
        team: p.team || 'CT',
        mode,
        pos: copyVec3(p.origin || p.pos),
        vel: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
        gravity,
        visibleRadiusM: CANDIDATES.flare_gun.visibleRadiusM,
        markDurationSec: CANDIDATES.flare_gun.markDurationSec,
        age: 0,
        maxLife: 6.0,
        createdAt: now,
        visualOnly,
      };
      projectiles.set(flareId, proj);
      return { ok: true, flareId, mode, projectile: proj, cooldownSec: cdSec };
    }

    function applyAuthoritativeLand(ev) {
      if (!ev || !ev.flareId) return null;
      const id = String(ev.flareId);
      const now = Number(ev.now) || 0;
      const mode = (ev.kind === 'supply' || ev.mode === 'supply') ? 'supply' : 'mark';
      const pos = copyVec3(ev.pos || ev.point);
      const dropPos = ev.dropPos ? copyVec3(ev.dropPos) : copyVec3(pos);
      const ownerId = ev.ownerId != null ? ev.ownerId : 'local';
      const ownerKey = String(ownerId);
      const team = ev.team || 'CT';
      projectiles.delete(id);

      if (ev.invalid) {
        activeZones.delete(id);
        if (ev.crateId) supplyCrates.delete(String(ev.crateId));
        supplyCrates.delete('crate_' + id);
        const refundAt = Number.isFinite(Number(ev.cooldownReadyAt)) ? Number(ev.cooldownReadyAt) : now;
        cooldownUntil.set(ownerKey, refundAt);
        const ep = {
          flareId: id,
          pos: copyVec3(pos),
          dropPos: null,
          crateId: null,
          kind: mode,
          invalid: true,
          reason: ev.reason || 'invalid_surface',
          authoritative: true,
        };
        endpoints.set(id, ep);
        return { zone: null, crate: null, endpoint: ep };
      }

      const zone = {
        flareId: id,
        ownerId,
        team,
        mode,
        pos: copyVec3(pos),
        visibleRadiusM: CANDIDATES.flare_gun.visibleRadiusM,
        expiresAt: now + CANDIDATES.flare_gun.markDurationSec,
        authoritative: true,
      };
      activeZones.set(id, zone);

      let crate = null;
      if (mode === 'supply' && ev.crateId) {
        const cid = String(ev.crateId);
        const existing = supplyCrates.get(cid);
        if (!existing) {
          crate = {
            crateId: cid,
            flareId: id,
            ownerId,
            team,
            pos: copyVec3(dropPos),
            state: 'landed',
            claimedBy: null,
            createdAt: now,
          };
          supplyCrates.set(cid, crate);
        } else {
          existing.pos = copyVec3(dropPos);
          crate = existing;
        }
      }
      const ep = {
        flareId: id,
        pos: copyVec3(pos),
        dropPos: copyVec3(dropPos),
        crateId: crate ? crate.crateId : null,
        kind: mode,
        invalid: false,
        authoritative: true,
      };
      endpoints.set(id, ep);
      return { zone, crate, endpoint: ep };
    }

    function step(dt, opts) {
      const o = opts || {};
      const stepDt = Math.max(0, Number(dt) || 0);
      const now = Number(o.now) || 0;
      const landed = [];
      const invalid = [];
      const cratesSpawned = [];
      const toRemove = [];

      for (const fl of projectiles.values()) {
        fl.age += stepDt;
        fl.vel.y -= fl.gravity * stepDt;
        const nextPos = {
          x: fl.pos.x + fl.vel.x * stepDt,
          y: fl.pos.y + fl.vel.y * stepDt,
          z: fl.pos.z + fl.vel.z * stepDt,
        };
        const dx = nextPos.x - fl.pos.x;
        const dy = nextPos.y - fl.pos.y;
        const dz = nextPos.z - fl.pos.z;
        const segLen = Math.hypot(dx, dy, dz);
        const segDir = segLen > 1e-6 ? { x: dx / segLen, y: dy / segLen, z: dz / segLen } : { x: 0, y: -1, z: 0 };

        let hitPt = null;
        if (typeof o.worldRaycast === 'function' && segLen > 1e-6) {
          const wh = o.worldRaycast(fl.pos, segDir, segLen, fl);
          if (wh && (wh.hit || typeof wh.t === 'number')) {
            const t = typeof wh.t === 'number' ? wh.t : segLen;
            hitPt = wh.point ? copyVec3(wh.point) : {
              x: fl.pos.x + segDir.x * t,
              y: fl.pos.y + segDir.y * t,
              z: fl.pos.z + segDir.z * t,
            };
          }
        } else if (nextPos.y <= 0) {
          hitPt = { x: nextPos.x, y: 0, z: nextPos.z };
        }

        if (hitPt || fl.age >= fl.maxLife) {
          toRemove.push(fl.flareId);
          const landPos = hitPt || nextPos;
          if (o.visualOnly || fl.visualOnly) {
            // 客户端纯视觉飞行落地：不擅自生成补给箱或修改冷却，严格等待房主 v9_flare_land 权威落点
            if (!endpoints.has(fl.flareId)) {
              activeZones.set(fl.flareId, {
                flareId: fl.flareId,
                ownerId: fl.ownerId,
                team: fl.team,
                mode: fl.mode,
                pos: copyVec3(landPos),
                visibleRadiusM: fl.visibleRadiusM,
                expiresAt: now + fl.markDurationSec,
                authoritative: false,
              });
            }
            continue;
          }
          const check = validateFlareLanding(landPos, {
            mode: fl.mode,
            checkOpenSky: o.checkOpenSky,
            checkBounds: o.checkBounds,
          });
          if (!check.valid) {
            // 无效落点：不生成卡死空投箱，退还冷却（置为立即可重试或极短 1s 防抖）
            cooldownUntil.set(fl.ownerKey, now);
            const invEv = {
              flareId: fl.flareId,
              ownerId: fl.ownerId,
              team: fl.team,
              mode: fl.mode,
              pos: copyVec3(landPos),
              reason: check.reason,
              cooldownRefunded: true,
              message: check.message,
            };
            endpoints.set(fl.flareId, {
              flareId: fl.flareId,
              pos: copyVec3(landPos),
              dropPos: null,
              crateId: null,
              kind: fl.mode,
              invalid: true,
              reason: check.reason,
              authoritative: true,
            });
            invalid.push(invEv);
            if (typeof o.onInvalidLanding === 'function') o.onInvalidLanding(invEv);
          } else {
            let crate = null;
            if (fl.mode === 'supply') {
              const crateId = 'crate_' + fl.flareId;
              crate = {
                crateId,
                flareId: fl.flareId,
                ownerId: fl.ownerId,
                team: fl.team,
                pos: copyVec3(landPos),
                state: 'landed',
                claimedBy: null,
                createdAt: now,
              };
              supplyCrates.set(crateId, crate);
              cratesSpawned.push(crate);
            }
            const zone = {
              flareId: fl.flareId,
              ownerId: fl.ownerId,
              team: fl.team,
              mode: fl.mode,
              pos: copyVec3(landPos),
              dropPos: copyVec3(landPos),
              crateId: crate ? crate.crateId : null,
              visibleRadiusM: fl.visibleRadiusM,
              expiresAt: now + fl.markDurationSec,
              authoritative: true,
            };
            activeZones.set(fl.flareId, zone);
            endpoints.set(fl.flareId, {
              flareId: fl.flareId,
              pos: copyVec3(landPos),
              dropPos: copyVec3(landPos),
              crateId: crate ? crate.crateId : null,
              kind: fl.mode,
              invalid: false,
              authoritative: true,
            });
            landed.push(zone);
            if (typeof o.onLand === 'function') o.onLand(zone, crate);
            if (crate && typeof o.onSupplySpawn === 'function') o.onSupplySpawn(crate);
          }
          continue;
        }
        fl.pos = nextPos;
      }

      for (let i = 0; i < toRemove.length; i++) projectiles.delete(toRemove[i]);
      // 清理过期区域标记
      for (const [fid, z] of activeZones.entries()) {
        if (now > 0 && now >= z.expiresAt) activeZones.delete(fid);
      }

      return { landed, invalid, cratesSpawned };
    }

    function claimSupplyCrate(crateId, actor) {
      const crate = supplyCrates.get(String(crateId || ''));
      if (!crate || crate.claimedBy != null) return { ok: false, reason: 'already_claimed' };
      if (!actor || !actor.alive) return { ok: false, reason: 'actor_dead' };
      crate.claimedBy = actor.id != null ? actor.id : 'local';
      crate.state = 'claimed';
      return { ok: true, crateId: crate.crateId, ownerId: crate.ownerId, team: crate.team, claimedBy: crate.claimedBy };
    }

    function clear() {
      projectiles.clear();
      activeZones.clear();
      supplyCrates.clear();
      cooldownUntil.clear();
      endpoints.clear();
    }

    function exportSnapshot(now) {
      const hasNow = Number.isFinite(Number(now));
      const t = hasNow ? Number(now) : 0;
      const cooldownRem = [];
      if (hasNow) {
        for (const [k, readyAt] of cooldownUntil.entries()) {
          const rem = Math.max(0, (Number(readyAt) || 0) - t);
          if (rem > 1e-6) cooldownRem.push([k, Math.round(rem * 1000) / 1000]);
        }
      }
      return {
        seq,
        ...(hasNow ? { now: t, cooldownRem } : {}),
        projectiles: Array.from(projectiles.values()).map((f) => Object.assign({}, f, {
          pos: copyVec3(f.pos),
          vel: copyVec3(f.vel),
        })),
        zones: Array.from(activeZones.values()).map((z) => Object.assign({}, z, { pos: copyVec3(z.pos) })),
        crates: Array.from(supplyCrates.values()).map((c) => Object.assign({}, c, { pos: copyVec3(c.pos) })),
        cooldowns: Array.from(cooldownUntil.entries()),
        endpoints: Array.from(endpoints.values()).map((ep) => Object.assign({}, ep, {
          pos: copyVec3(ep.pos),
          dropPos: ep.dropPos ? copyVec3(ep.dropPos) : null,
        })),
      };
    }

    function importSnapshot(snap, opts) {
      if (!snap || typeof snap !== 'object') return;
      if (typeof snap.seq === 'number' && snap.seq > seq) seq = snap.seq;
      projectiles.clear();
      activeZones.clear();
      supplyCrates.clear();
      cooldownUntil.clear();
      if (Array.isArray(snap.projectiles)) {
        for (let i = 0; i < snap.projectiles.length; i++) {
          const f = snap.projectiles[i];
          if (!f || !f.flareId) continue;
          projectiles.set(String(f.flareId), Object.assign({}, f, {
            flareId: String(f.flareId),
            pos: copyVec3(f.pos),
            vel: copyVec3(f.vel),
          }));
        }
      }
      if (Array.isArray(snap.zones)) {
        for (let i = 0; i < snap.zones.length; i++) {
          const z = snap.zones[i];
          if (z && z.flareId) activeZones.set(z.flareId, Object.assign({}, z, { pos: copyVec3(z.pos) }));
        }
      }
      if (Array.isArray(snap.crates)) {
        for (let i = 0; i < snap.crates.length; i++) {
          const c = snap.crates[i];
          if (c && c.crateId) supplyCrates.set(c.crateId, Object.assign({}, c, { pos: copyVec3(c.pos) }));
        }
      }
      if (Array.isArray(snap.endpoints)) {
        for (let i = 0; i < snap.endpoints.length; i++) {
          const ep = snap.endpoints[i];
          if (ep && ep.flareId) {
            endpoints.set(String(ep.flareId), Object.assign({}, ep, {
              pos: copyVec3(ep.pos),
              dropPos: ep.dropPos ? copyVec3(ep.dropPos) : null,
            }));
          }
        }
      }
      const hasClientNow = opts && Number.isFinite(Number(opts.now));
      if (hasClientNow && Array.isArray(snap.cooldownRem)) {
        const clientNow = Number(opts.now);
        for (let i = 0; i < snap.cooldownRem.length; i++) {
          const pair = snap.cooldownRem[i];
          if (Array.isArray(pair) && pair.length >= 2) {
            const rem = Math.max(0, Number(pair[1]) || 0);
            if (rem > 1e-6) cooldownUntil.set(String(pair[0]), clientNow + rem);
          }
        }
      } else if (Array.isArray(snap.cooldowns)) {
        for (let i = 0; i < snap.cooldowns.length; i++) {
          const pair = snap.cooldowns[i];
          if (Array.isArray(pair) && pair.length >= 2) cooldownUntil.set(String(pair[0]), Number(pair[1]) || 0);
        }
      }
    }

    return {
      canUseFlare,
      canActorFire,
      toggleFlareMode,
      getCooldownRemaining,
      setCooldownReadyAt,
      validateFlareLanding,
      fireFlare,
      applyAuthoritativeLand,
      step,
      claimSupplyCrate,
      getEndpoint: (id) => endpoints.get(String(id || '')) || null,
      getEndpoints: () => Array.from(endpoints.values()),
      getActive: () => {
        const out = [];
        for (const f of projectiles.values()) {
          out.push({
            id: f.flareId,
            flareId: f.flareId,
            kind: 'projectile',
            ownerId: f.ownerId,
            team: f.team,
            mode: f.mode,
            pos: copyVec3(f.pos),
            vel: copyVec3(f.vel),
            dir: normVec3(f.vel),
            rot: rotFromVel(f.vel),
            stuck: false,
            recovered: false,
            visibleRadiusM: f.visibleRadiusM,
            expiresAt: 0,
          });
        }
        for (const z of activeZones.values()) {
          out.push({
            id: z.flareId,
            flareId: z.flareId,
            kind: 'zone',
            ownerId: z.ownerId,
            team: z.team,
            mode: z.mode,
            pos: copyVec3(z.pos),
            vel: { x: 0, y: 0, z: 0 },
            dir: { x: 0, y: 1, z: 0 },
            rot: { yaw: 0, pitch: 0 },
            stuck: true,
            recovered: false,
            visibleRadiusM: z.visibleRadiusM,
            expiresAt: z.expiresAt || 0,
          });
        }
        return out;
      },
      getSupplyDrops: () => Array.from(supplyCrates.values()).map((c) => ({
        id: c.crateId,
        crateId: c.crateId,
        flareId: c.flareId,
        ownerId: c.ownerId,
        team: c.team,
        mode: 'supply',
        pos: copyVec3(c.pos),
        vel: { x: 0, y: 0, z: 0 },
        dir: { x: 0, y: -1, z: 0 },
        rot: { yaw: 0, pitch: 0 },
        stuck: true,
        state: c.state,
        claimedBy: c.claimedBy,
        recovered: c.claimedBy != null,
      })),
      getActiveZones: () => Array.from(activeZones.values()),
      getSupplyCrates: () => Array.from(supplyCrates.values()),
      getProjectiles: () => Array.from(projectiles.values()),
      clear,
      exportSnapshot,
      importSnapshot,
    };
  }

  // ====================================================================
  //  W08: 可投掷和回收的飞刀管理器（专属徽章 / 不与陷阱混淆 / 单次回收防复制）
  // ====================================================================
  function createThrowingKnifeManager() {
    let seq = 0;
    const inFlight = new Map();       // knifeId -> proj
    const stuckKnives = new Map();    // knifeId -> stuck item
    const recoveredKnives = new Set(); // 已回收 knifeId（终态墓碑：重连/乱序/并发严格防复制！）
    const recoveredMeta = new Map();   // knifeId -> { knifeId, byActorId, recoveredAt, recoverPos }
    const settledHits = new Set();     // 防止同一把飞刀重复结算命中伤害
    const endpoints = new Map();       // knifeId -> authoritative hit/stick/recover endpoint

    function nextKnifeId() {
      seq += 1;
      return 'tknife_' + seq;
    }

    function throwKnife(params) {
      const p = params || {};
      const knifeId = p.knifeId ? String(p.knifeId) : nextKnifeId();
      if (recoveredKnives.has(knifeId)) {
        return { ok: false, reason: 'knife_id_already_used' };
      }
      const dir = normVec3(p.dir || { x: 0, y: 0, z: -1 });
      const speed = Number.isFinite(Number(p.speed)) ? Number(p.speed) : CANDIDATES.throwing_knife.throwSpeed;
      const gravity = Number.isFinite(Number(p.gravity)) ? Number(p.gravity) : DEFAULT_GRAVITY;
      const proj = {
        knifeId,
        ownerId: p.ownerId != null ? p.ownerId : null,
        team: p.team || null,
        pos: copyVec3(p.origin || p.pos),
        vel: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
        gravity,
        damage: Number.isFinite(Number(p.damage)) ? Number(p.damage) : CANDIDATES.throwing_knife.damage,
        hsMult: Number.isFinite(Number(p.hsMult)) ? Number(p.hsMult) : CANDIDATES.throwing_knife.hsMult,
        killBadge: 'throwing_knife',
        killBadgeLabel: '飞刀绝杀',
        damageSource: 'throwing_knife',
        isMapTrap: false,
        age: 0,
        maxLife: 5.0,
        spin: 0,
        progress: 0,
        createdAt: Number(p.createdAt) || 0,
      };
      inFlight.set(knifeId, proj);
      return { ok: true, knifeId, projectile: proj };
    }

    function registerStuck(knifeId, pos, normal, ownerId, team, extra) {
      const id = String(knifeId || '');
      if (!id || recoveredKnives.has(id)) {
        if (id) {
          inFlight.delete(id);
          stuckKnives.delete(id);
        }
        return null;
      }
      const item = {
        knifeId: id,
        pos: copyVec3(pos),
        normal: normal ? copyVec3(normal) : { x: 0, y: 1, z: 0 },
        ownerId: ownerId != null ? ownerId : null,
        team: team || null,
        recovered: false,
        stuckAt: (extra && Number.isFinite(Number(extra.stuckAt))) ? Number(extra.stuckAt) : 0,
        hitActorId: (extra && extra.hitActorId != null) ? extra.hitActorId : null,
        hitPoint: (extra && extra.hitPoint) ? copyVec3(extra.hitPoint) : copyVec3(pos),
        recoverPos: (extra && extra.recoverPos) ? copyVec3(extra.recoverPos) : copyVec3(pos),
        isMapTrap: false,
      };
      stuckKnives.set(id, item);
      return item;
    }

    function grantKnifeAmmoToActor(actor) {
      if (!actor || typeof actor !== 'object') return false;
      const maxCarry = CANDIDATES.throwing_knife.maxCarry || 2;
      const wSlot = actor.inv && actor.inv.throwingKnife
        ? actor.inv.throwingKnife
        : (actor.weapon && actor.weapon.id === 'throwing_knife' ? actor.weapon : null);
      let totalCarried = 0;
      if (wSlot) totalCarried = (wSlot.mag || 0) + (wSlot.reserve || 0);
      if (totalCarried >= maxCarry) return false;
      if (wSlot) {
        if ((wSlot.mag || 0) < (CANDIDATES.throwing_knife.mag || 1)) wSlot.mag = (wSlot.mag || 0) + 1;
        else wSlot.reserve = (wSlot.reserve || 0) + 1;
        return true;
      }
      if (actor.inv && typeof WeaponInst !== 'undefined') {
        const inst = new WeaponInst('throwing_knife');
        inst.mag = 1;
        inst.reserve = 0;
        actor.inv.throwingKnife = inst;
        return true;
      }
      return false;
    }

    function markKnifeRecovered(knifeId, byActorOrId, meta) {
      const id = String(knifeId || '');
      if (!id) return { ok: false, transitioned: false, alreadyRecovered: false, reason: 'invalid_id', knifeId: '' };
      const already = recoveredKnives.has(id);
      const st = stuckKnives.get(id);
      if (st) st.recovered = true;
      inFlight.delete(id);
      stuckKnives.delete(id);
      recoveredKnives.add(id);

      const actorObj = (byActorOrId && typeof byActorOrId === 'object') ? byActorOrId : null;
      const byActorId = actorObj
        ? (actorObj.id != null ? actorObj.id : 'local')
        : (byActorOrId != null ? byActorOrId : null);
      const m = meta && typeof meta === 'object' ? meta : {};
      if (!already || !recoveredMeta.has(id)) {
        recoveredMeta.set(id, {
          knifeId: id,
          byActorId,
          recoveredAt: Number.isFinite(Number(m.recoveredAt)) ? Number(m.recoveredAt) : (Number(m.now) || 0),
          recoverPos: m.recoverPos ? copyVec3(m.recoverPos) : (st && st.recoverPos ? copyVec3(st.recoverPos) : null),
        });
      }
      const ep = endpoints.get(id);
      if (ep) {
        ep.stuck = false;
        ep.recovered = true;
        ep.recoveredBy = byActorId;
      }
      let ammoGranted = false;
      if (!already && m.grantAmmo && actorObj) {
        ammoGranted = grantKnifeAmmoToActor(actorObj);
      }
      return {
        ok: true,
        transitioned: !already,
        alreadyRecovered: already,
        ammoGranted,
        knifeId: id,
        actorId: byActorId,
      };
    }

    function applyAuthoritativeHit(ev) {
      if (!ev || !ev.knifeId) return null;
      const id = String(ev.knifeId);
      const pt = copyVec3(ev.point || ev.pos);
      const recPos = ev.recoverPos ? copyVec3(ev.recoverPos) : copyVec3(pt);
      const nrm = ev.normal ? copyVec3(ev.normal) : { x: 0, y: 1, z: 0 };
      const hitActorId = ev.hitActorId != null ? ev.hitActorId : null;
      const alreadyRecovered = recoveredKnives.has(id);
      const stuck = !alreadyRecovered && ev.stuck !== false;
      const prev = inFlight.get(id) || stuckKnives.get(id) || null;
      const ownerId = ev.ownerId != null ? ev.ownerId : (prev ? prev.ownerId : null);
      const team = ev.team || (prev ? prev.team : null);
      inFlight.delete(id);
      if (hitActorId != null) settledHits.add(id);
      const recInfo = alreadyRecovered ? recoveredMeta.get(id) : null;
      const ep = {
        knifeId: id,
        pos: copyVec3(pt),
        recoverPos: copyVec3(recPos),
        normal: copyVec3(nrm),
        hitActorId,
        stuck,
        recovered: alreadyRecovered,
        ...(recInfo ? { recoveredBy: recInfo.byActorId } : {}),
        ownerId,
        team,
        authoritative: true,
      };
      endpoints.set(id, ep);
      if (alreadyRecovered) {
        stuckKnives.delete(id);
        return ep;
      }
      if (stuck) {
        registerStuck(id, recPos, nrm, ownerId, team, {
          hitActorId,
          hitPoint: pt,
          recoverPos: recPos,
          stuckAt: Number(ev.stuckAt) || 0,
        });
      } else {
        stuckKnives.delete(id);
      }
      return ep;
    }

    function step(dt, opts) {
      const o = opts || {};
      const stepDt = Math.max(0, Number(dt) || 0);
      const hits = [];
      const stuckEvents = [];
      const toRemove = [];

      for (const kn of inFlight.values()) {
        if (o.visualOnly && (endpoints.has(kn.knifeId) || recoveredKnives.has(kn.knifeId))) {
          toRemove.push(kn.knifeId);
          continue;
        }
        kn.age += stepDt;
        kn.spin = (Number(kn.spin) || 0) + stepDt * 16;
        kn.progress = kn.maxLife > 0 ? Math.min(1, kn.age / kn.maxLife) : 0;
        if (kn.age > kn.maxLife) {
          toRemove.push(kn.knifeId);
          continue;
        }
        kn.vel.y -= kn.gravity * stepDt;
        const nextPos = {
          x: kn.pos.x + kn.vel.x * stepDt,
          y: kn.pos.y + kn.vel.y * stepDt,
          z: kn.pos.z + kn.vel.z * stepDt,
        };
        const dx = nextPos.x - kn.pos.x;
        const dy = nextPos.y - kn.pos.y;
        const dz = nextPos.z - kn.pos.z;
        const segLen = Math.hypot(dx, dy, dz);
        if (segLen < 1e-7) continue;
        const segDir = { x: dx / segLen, y: dy / segLen, z: dz / segLen };

        let maxDist = segLen;
        let wHit = null;
        if (typeof o.worldRaycast === 'function') {
          wHit = o.worldRaycast(kn.pos, segDir, segLen, kn);
          if (wHit && typeof wHit.t === 'number' && wHit.t >= 0 && wHit.t <= segLen) {
            maxDist = wHit.t;
          } else if (wHit && wHit.hit && wHit.point) {
            const wd = Math.hypot(wHit.point.x - kn.pos.x, wHit.point.y - kn.pos.y, wHit.point.z - kn.pos.z);
            if (wd <= segLen) maxDist = wd;
          } else {
            wHit = null;
          }
        }

        let aHit = null;
        if (typeof o.hitActors === 'function') {
          aHit = o.hitActors(kn.pos, nextPos, maxDist, kn);
        } else if (Array.isArray(o.actors)) {
          // 复用简单胶囊命中
          let best = null;
          for (let i = 0; i < o.actors.length; i++) {
            const ac = o.actors[i];
            if (!ac || !ac.alive || ac.id === kn.ownerId) continue;
            if (!o.ff && kn.team && ac.team && ac.team === kn.team) continue;
            const ap = ac.pos;
            if (!ap) continue;
            const hRes = pointToSegDistSq(ap.x, ap.y + (ac.ducked ? 1.18 : 1.62), ap.z, kn.pos.x, kn.pos.y, kn.pos.z, nextPos.x, nextPos.y, nextPos.z);
            const hd = hRes.t * segLen;
            if (hRes.distSq <= 0.24 * 0.24 && hd <= maxDist && (!best || hd < best.dist)) {
              best = { actor: ac, group: 'head', dist: hd, point: { x: kn.pos.x + dx * hRes.t, y: kn.pos.y + dy * hRes.t, z: kn.pos.z + dz * hRes.t } };
              continue;
            }
            const bRes = pointToSegDistSq(ap.x, ap.y + (ac.ducked ? 0.65 : 0.98), ap.z, kn.pos.x, kn.pos.y, kn.pos.z, nextPos.x, nextPos.y, nextPos.z);
            const bd = bRes.t * segLen;
            if (bRes.distSq <= 0.44 * 0.44 && bd <= maxDist && (!best || bd < best.dist)) {
              best = { actor: ac, group: 'chest', dist: bd, point: { x: kn.pos.x + dx * bRes.t, y: kn.pos.y + dy * bRes.t, z: kn.pos.z + dz * bRes.t } };
            }
          }
          aHit = best;
        }

        if (!o.visualOnly && aHit && aHit.actor && (!wHit || (aHit.dist != null ? aHit.dist : 0) <= maxDist)) {
          toRemove.push(kn.knifeId);
          const pt = copyVec3(aHit.point || nextPos);
          if (!settledHits.has(kn.knifeId)) {
            settledHits.add(kn.knifeId);
            const isHs = aHit.group === 'head';
            const dmg = Math.round(kn.damage * (isHs ? kn.hsMult : 1));
            const ev = {
              knifeId: kn.knifeId,
              ownerId: kn.ownerId,
              team: kn.team,
              actor: aHit.actor,
              group: aHit.group || 'chest',
              headshot: isHs,
              damage: dmg,
              point: pt,
              dir: segDir,
              weaponId: 'throwing_knife',
              killBadge: 'throwing_knife',
              killBadgeLabel: '飞刀绝杀',
              damageSource: 'throwing_knife',
              isMapTrap: false,
            };
            hits.push(ev);
            if (typeof o.onKillOrHit === 'function') o.onKillOrHit(ev);
          }
          // 命中后掉落在目标脚下地面，可被拾取回收（最多一次）
          const dropPos = { x: pt.x, y: aHit.actor.pos ? aHit.actor.pos.y + 0.04 : pt.y, z: pt.z };
          endpoints.set(kn.knifeId, {
            knifeId: kn.knifeId,
            pos: copyVec3(pt),
            recoverPos: copyVec3(dropPos),
            normal: { x: 0, y: 1, z: 0 },
            hitActorId: aHit.actor.id != null ? aHit.actor.id : null,
            stuck: true,
            ownerId: kn.ownerId,
            team: kn.team,
            authoritative: true,
          });
          const st = registerStuck(kn.knifeId, dropPos, { x: 0, y: 1, z: 0 }, kn.ownerId, kn.team, {
            hitActorId: aHit.actor.id != null ? aHit.actor.id : null,
            hitPoint: pt,
            recoverPos: dropPos,
            stuckAt: Number(o.now) || kn.age,
          });
          if (st) {
            stuckEvents.push(st);
            if (typeof o.onStick === 'function') o.onStick(st);
          }
          continue;
        }

        if (wHit || nextPos.y <= 0) {
          toRemove.push(kn.knifeId);
          const hitPt = wHit && wHit.point
            ? copyVec3(wHit.point)
            : (wHit ? { x: kn.pos.x + segDir.x * maxDist, y: kn.pos.y + segDir.y * maxDist, z: kn.pos.z + segDir.z * maxDist }
              : { x: nextPos.x, y: 0.02, z: nextPos.z });
          const nrm = wHit && wHit.normal ? copyVec3(wHit.normal) : { x: 0, y: 1, z: 0 };
          if (!o.visualOnly) {
            endpoints.set(kn.knifeId, {
              knifeId: kn.knifeId,
              pos: copyVec3(hitPt),
              recoverPos: copyVec3(hitPt),
              normal: copyVec3(nrm),
              hitActorId: null,
              stuck: true,
              ownerId: kn.ownerId,
              team: kn.team,
              authoritative: true,
            });
          }
          const st = registerStuck(kn.knifeId, hitPt, nrm, kn.ownerId, kn.team, {
            hitActorId: null,
            hitPoint: hitPt,
            recoverPos: hitPt,
            stuckAt: Number(o.now) || kn.age,
          });
          if (st) {
            stuckEvents.push(st);
            if (typeof o.onStick === 'function') o.onStick(st);
          }
          continue;
        }

        kn.pos = nextPos;
      }

      for (let i = 0; i < toRemove.length; i++) inFlight.delete(toRemove[i]);
      return { hits, stuckEvents };
    }

    function tryRecoverKnife(knifeId, actor, opts) {
      const id = String(knifeId || '');
      if (!id) return { ok: false, reason: 'invalid_id' };
      const o = opts && typeof opts === 'object' ? opts : {};
      // 原子防复制：一旦 recoveredKnives 包含该 knifeId，并发/二次触碰/重连绝不可重复回收！
      if (recoveredKnives.has(id)) {
        inFlight.delete(id);
        stuckKnives.delete(id);
        return { ok: false, reason: 'already_recovered', knifeId: id };
      }
      const st = stuckKnives.get(id);
      if (!st || st.recovered) {
        // W08 (#22): 权威远端回收先于命中到达时，立即写入终态墓碑并清理残留实体，禁止后续 hit 复活插地刀
        if (o.authoritative || (o.skipDistCheck && o.allowAnyPickup)) {
          const markRes = markKnifeRecovered(id, actor, {
            grantAmmo: Boolean(o.grantAmmo),
            recoveredAt: o.recoveredAt,
            now: o.now,
            recoverPos: o.recoverPos,
          });
          return {
            ok: markRes.transitioned,
            transitioned: markRes.transitioned,
            tombstone: true,
            knifeId: id,
            actorId: markRes.actorId,
          };
        }
        return { ok: false, reason: 'not_found_or_recovered', knifeId: id };
      }
      if (!actor || actor.alive === false) {
        return { ok: false, reason: 'actor_dead', knifeId: id };
      }
      if (
        st.ownerId != null &&
        actor.id != null &&
        String(actor.id) !== String(st.ownerId) &&
        !o.allowAnyPickup
      ) {
        return { ok: false, reason: 'not_owner', knifeId: id };
      }
      const maxDist = Number.isFinite(Number(o.maxDist)) ? Number(o.maxDist) : 2.2;
      if (actor.pos && st.pos && !o.skipDistCheck) {
        const d = Math.hypot(actor.pos.x - st.pos.x, actor.pos.y - st.pos.y, actor.pos.z - st.pos.z);
        if (d > maxDist) return { ok: false, reason: 'too_far', dist: d, knifeId: id };
      }
      const maxCarry = CANDIDATES.throwing_knife.maxCarry || 2;
      let totalCarried = 0;
      const wSlot = actor.inv && actor.inv.throwingKnife ? actor.inv.throwingKnife : (actor.weapon && actor.weapon.id === 'throwing_knife' ? actor.weapon : null);
      if (wSlot) totalCarried = (wSlot.mag || 0) + (wSlot.reserve || 0);
      if (totalCarried >= maxCarry) {
        return { ok: false, reason: 'carry_limit', knifeId: id };
      }

      // 原子标记已回收（通过统一终态墓碑接口）
      const markRes = markKnifeRecovered(id, actor, {
        grantAmmo: true,
        recoveredAt: o.recoveredAt,
        now: o.now,
        recoverPos: st.recoverPos || st.pos,
      });

      return { ok: markRes.transitioned, transitioned: markRes.transitioned, knifeId: id, actorId: markRes.actorId };
    }

    function clear() {
      inFlight.clear();
      stuckKnives.clear();
      recoveredKnives.clear();
      recoveredMeta.clear();
      settledHits.clear();
      endpoints.clear();
    }

    function exportSnapshot(now) {
      return {
        seq,
        ...(Number.isFinite(Number(now)) ? { now: Number(now) } : {}),
        inFlight: Array.from(inFlight.values()).map((k) => ({
          id: k.knifeId,
          knifeId: k.knifeId,
          ownerId: k.ownerId,
          team: k.team,
          pos: copyVec3(k.pos),
          vel: copyVec3(k.vel),
          gravity: k.gravity,
          damage: k.damage,
          hsMult: k.hsMult,
          age: k.age,
          maxLife: k.maxLife,
          spin: Number.isFinite(Number(k.spin)) ? Number(k.spin) : (k.age * 16),
          progress: k.maxLife > 0 ? Math.min(1, Math.max(0, k.age / k.maxLife)) : 0,
          killBadge: k.killBadge || 'throwing_knife',
          killBadgeLabel: k.killBadgeLabel || '飞刀绝杀',
          damageSource: k.damageSource || 'throwing_knife',
          isMapTrap: false,
          createdAt: k.createdAt || 0,
        })),
        stuck: Array.from(stuckKnives.values()).map((s) => Object.assign({}, s, {
          id: s.knifeId,
          pos: copyVec3(s.pos),
          normal: copyVec3(s.normal),
          hitPoint: s.hitPoint ? copyVec3(s.hitPoint) : copyVec3(s.pos),
          recoverPos: s.recoverPos ? copyVec3(s.recoverPos) : copyVec3(s.pos),
        })),
        recoveredKnives: Array.from(recoveredKnives),
        settledHits: Array.from(settledHits),
        endpoints: Array.from(endpoints.values()).map((ep) => Object.assign({}, ep, {
          pos: copyVec3(ep.pos),
          recoverPos: ep.recoverPos ? copyVec3(ep.recoverPos) : copyVec3(ep.pos),
          normal: ep.normal ? copyVec3(ep.normal) : { x: 0, y: 1, z: 0 },
        })),
      };
    }

    function importSnapshot(snap, opts) {
      if (!snap || typeof snap !== 'object') return;
      if (typeof snap.seq === 'number' && snap.seq > seq) seq = snap.seq;
      // 合并已回收集合（单调增长，确保断线重连后绝不复活已回收的旧 knifeId！）
      if (Array.isArray(snap.recoveredKnives)) {
        for (let i = 0; i < snap.recoveredKnives.length; i++) {
          recoveredKnives.add(String(snap.recoveredKnives[i]));
        }
      }
      if (Array.isArray(snap.settledHits)) {
        for (let i = 0; i < snap.settledHits.length; i++) {
          settledHits.add(String(snap.settledHits[i]));
        }
      }
      if (Array.isArray(snap.endpoints)) {
        for (let i = 0; i < snap.endpoints.length; i++) {
          const ep = snap.endpoints[i];
          if (!ep || !ep.knifeId) continue;
          const id = String(ep.knifeId);
          const isRec = recoveredKnives.has(id) || Boolean(ep.recovered);
          endpoints.set(id, Object.assign({}, ep, {
            knifeId: id,
            stuck: isRec ? false : Boolean(ep.stuck),
            recovered: isRec,
            pos: copyVec3(ep.pos),
            recoverPos: ep.recoverPos ? copyVec3(ep.recoverPos) : copyVec3(ep.pos),
            normal: ep.normal ? copyVec3(ep.normal) : { x: 0, y: 1, z: 0 },
          }));
        }
      }
      // 重建飞行中的飞刀实例与进度（#24：严禁依赖人工重发 v9_knife）
      inFlight.clear();
      const flyList = Array.isArray(snap.inFlight) ? snap.inFlight : (Array.isArray(snap.active) ? snap.active : []);
      for (let i = 0; i < flyList.length; i++) {
        const item = flyList[i];
        if (!item) continue;
        const id = String(item.knifeId || item.id || '');
        if (!id || recoveredKnives.has(id)) continue;
        const age = Math.max(0, Number(item.age) || 0);
        const maxLife = (Number.isFinite(Number(item.maxLife)) && Number(item.maxLife) > 0) ? Number(item.maxLife) : 5.0;
        if (age >= maxLife) continue;
        inFlight.set(id, {
          knifeId: id,
          ownerId: item.ownerId != null ? item.ownerId : null,
          team: item.team || null,
          pos: copyVec3(item.pos),
          vel: copyVec3(item.vel),
          gravity: Number.isFinite(Number(item.gravity)) ? Number(item.gravity) : DEFAULT_GRAVITY,
          damage: Number.isFinite(Number(item.damage)) ? Number(item.damage) : CANDIDATES.throwing_knife.damage,
          hsMult: Number.isFinite(Number(item.hsMult)) ? Number(item.hsMult) : CANDIDATES.throwing_knife.hsMult,
          killBadge: item.killBadge || 'throwing_knife',
          killBadgeLabel: item.killBadgeLabel || '飞刀绝杀',
          damageSource: item.damageSource || 'throwing_knife',
          isMapTrap: false,
          age,
          maxLife,
          spin: Number.isFinite(Number(item.spin)) ? Number(item.spin) : (age * 16),
          progress: maxLife > 0 ? Math.min(1, Math.max(0, age / maxLife)) : 0,
          createdAt: Number(item.createdAt) || 0,
        });
      }
      stuckKnives.clear();
      if (Array.isArray(snap.stuck)) {
        for (let i = 0; i < snap.stuck.length; i++) {
          const item = snap.stuck[i];
          if (!item) continue;
          const id = String(item.knifeId || item.id || '');
          // 跳过已回收的飞刀（重连防复制！）
          if (!id || recoveredKnives.has(id) || item.recovered) continue;
          stuckKnives.set(id, {
            knifeId: id,
            pos: copyVec3(item.pos),
            normal: copyVec3(item.normal || { x: 0, y: 1, z: 0 }),
            ownerId: item.ownerId != null ? item.ownerId : null,
            team: item.team || null,
            recovered: false,
            stuckAt: Number(item.stuckAt) || 0,
            hitActorId: item.hitActorId != null ? item.hitActorId : null,
            hitPoint: item.hitPoint ? copyVec3(item.hitPoint) : copyVec3(item.pos),
            recoverPos: item.recoverPos ? copyVec3(item.recoverPos) : copyVec3(item.pos),
            isMapTrap: false,
          });
        }
      }
      void opts;
    }

    return {
      throwKnife,
      step,
      applyAuthoritativeHit,
      tryRecoverKnife,
      markKnifeRecovered,
      registerStuck,
      spawnStuckKnife: registerStuck,
      isRecovered: (id) => recoveredKnives.has(String(id || '')),
      getEndpoint: (id) => endpoints.get(String(id || '')) || null,
      getEndpoints: () => Array.from(endpoints.values()),
      getActive: () => Array.from(inFlight.values()).map((k) => ({
        id: k.knifeId,
        knifeId: k.knifeId,
        ownerId: k.ownerId,
        team: k.team,
        mode: 'throwing_knife',
        pos: copyVec3(k.pos),
        vel: copyVec3(k.vel),
        dir: normVec3(k.vel),
        rot: rotFromVel(k.vel),
        stuck: false,
        recovered: false,
        age: k.age,
        maxLife: k.maxLife,
        spin: k.spin || 0,
        progress: k.progress || (k.maxLife > 0 ? Math.min(1, k.age / k.maxLife) : 0),
        killBadge: k.killBadge || 'throwing_knife',
      })),
      getStuck: () => Array.from(stuckKnives.values()).map((s) => ({
        id: s.knifeId,
        knifeId: s.knifeId,
        ownerId: s.ownerId,
        team: s.team || null,
        mode: 'throwing_knife',
        pos: copyVec3(s.pos),
        vel: { x: 0, y: 0, z: 0 },
        dir: copyVec3(s.normal || { x: 0, y: 1, z: 0 }),
        normal: copyVec3(s.normal || { x: 0, y: 1, z: 0 }),
        rot: { yaw: 0, pitch: 0 },
        stuck: true,
        recovered: !!s.recovered,
      })),
      getStuckKnives: () => Array.from(stuckKnives.values()),
      getInFlight: () => Array.from(inFlight.values()),
      clear,
      exportSnapshot,
      importSnapshot,
    };
  }

  // ====================================================================
  //  单局状态单例 + 角色状态序列化（重连 / 旁观 / 回放一致）
  // ====================================================================
  const bolts = createBoltManager();
  const flares = createFlareManager();
  const knives = createThrowingKnifeManager();

  function resetRoundState() {
    bolts.clear();
    flares.clear();
    knives.clear();
  }

  function exportSnapshot() {
    return {
      version: 1,
      bolts: bolts.exportSnapshot(),
      flares: flares.exportSnapshot(),
      knives: knives.exportSnapshot(),
      regularBuyEnabled: Object.assign({}, regularBuyEnabled),
      w01RangeValidated,
    };
  }

  function importSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (snap.bolts) bolts.importSnapshot(snap.bolts);
    if (snap.flares) flares.importSnapshot(snap.flares);
    if (snap.knives) knives.importSnapshot(snap.knives);
    if (snap.regularBuyEnabled && typeof snap.regularBuyEnabled === 'object') {
      for (let i = 0; i < IDS.length; i++) {
        const id = IDS[i];
        if (!isEntertainmentOnly(id) && typeof snap.regularBuyEnabled[id] === 'boolean') {
          regularBuyEnabled[id] = snap.regularBuyEnabled[id];
        }
      }
    }
    if (typeof snap.w01RangeValidated === 'boolean') {
      w01RangeValidated = snap.w01RangeValidated;
    }
  }

  function serializeActorState(actor) {
    if (!actor) return null;
    const w = actor.weapon;
    const leverInst = (actor.inv && actor.inv.primary && actor.inv.primary.id === 'lever_rifle')
      ? actor.inv.primary
      : (w && w.id === 'lever_rifle' ? w : null);
    const flareInst = (actor.inv && actor.inv.secondary && actor.inv.secondary.id === 'flare_gun')
      ? actor.inv.secondary
      : (w && w.id === 'flare_gun' ? w : null);
    const tkInst = (actor.inv && actor.inv.throwingKnife)
      || (w && w.id === 'throwing_knife' ? w : null);
    return {
      sh: actor.shieldRaised ? 1 : 0,
      lc: leverInst ? Math.round((Number(leverInst.leverCycleLeft) || 0) * 1000) / 1000 : 0,
      fm: flareInst ? (flareInst.flareMode || 'mark') : 'mark',
      hasTk: tkInst ? 1 : 0,
      tkActive: (w && w.id === 'throwing_knife') ? 1 : 0,
      tkMag: tkInst ? (Number(tkInst.mag) || 0) : 0,
      tkRes: tkInst ? (Number(tkInst.reserve) || 0) : 0,
    };
  }

  function applyActorState(actor, state) {
    if (!actor || !state || typeof state !== 'object') return;
    if (state.sh != null) {
      actor.shieldRaised = !!state.sh;
      if (actor.weapon && actor.weapon.def && actor.weapon.def.riotShield) {
        actor.weapon.shieldRaised = actor.shieldRaised;
      }
    }
    if (typeof state.lc === 'number' && Number.isFinite(state.lc)) {
      const leverInst = (actor.inv && actor.inv.primary && actor.inv.primary.id === 'lever_rifle')
        ? actor.inv.primary
        : (actor.weapon && actor.weapon.id === 'lever_rifle' ? actor.weapon : null);
      if (leverInst) {
        leverInst.leverCycleLeft = Math.max(0, state.lc);
        leverInst.leverCycleActive = leverInst.leverCycleLeft > 0;
      }
    }
    if (typeof state.fm === 'string') {
      const flareInst = (actor.inv && actor.inv.secondary && actor.inv.secondary.id === 'flare_gun')
        ? actor.inv.secondary
        : (actor.weapon && actor.weapon.id === 'flare_gun' ? actor.weapon : null);
      if (flareInst) flareInst.flareMode = state.fm === 'supply' ? 'supply' : 'mark';
    }
    const wantTk = !!(
      state.hasTk ||
      state.tkActive ||
      (typeof state.tkMag === 'number' && state.tkMag > 0) ||
      (typeof state.tkRes === 'number' && state.tkRes > 0)
    );
    if (wantTk || typeof state.tkMag === 'number' || typeof state.tkRes === 'number') {
      let tkInst = (actor.inv && actor.inv.throwingKnife)
        || (actor.weapon && actor.weapon.id === 'throwing_knife' ? actor.weapon : null);
      if (!tkInst && wantTk) {
        if (!actor.inv) actor.inv = {};
        if (typeof WeaponInst === 'function') {
          tkInst = new WeaponInst('throwing_knife');
        } else {
          tkInst = {
            id: 'throwing_knife',
            def: CANDIDATES.throwing_knife,
            mag: CANDIDATES.throwing_knife.mag || 1,
            reserve: CANDIDATES.throwing_knife.reserve || 1,
          };
        }
        actor.inv.throwingKnife = tkInst;
      }
      if (tkInst) {
        if (typeof state.tkMag === 'number') tkInst.mag = Math.max(0, Math.floor(state.tkMag));
        if (typeof state.tkRes === 'number') tkInst.reserve = Math.max(0, Math.floor(state.tkRes));
        if (state.tkActive && actor.weapon !== tkInst) {
          if (typeof actor.switchTo === 'function') actor.switchTo('throwingKnife', true);
          else {
            actor.slot = 'throwingKnife';
            actor.weapon = tkInst;
          }
        }
      }
    }
  }

  // 注册到 globalThis / window 供所有模块访问
  const WeaponsV9 = {
    VERSION: 1,
    IDS,
    CANDIDATES,
    ICONS,
    SHIELD_ARC_DEG,
    SHIELD_ARC_COS,
    getWeaponIcon,
    isCandidate,
    isEntertainmentOnly,
    isRegularBuyEnabled,
    setRegularBuyEnabled,
    isWeaponAllowedInMode,
    canBuyWeaponInMode,
    getBuyMenuExtras,
    compareW01InRange,
    resolveDoubleBarrelFire,
    reloadOneShell,
    beginLeverCycle,
    canFireLever,
    tickLeverCycle,
    getSoundRadius,
    evaluateShieldBlock,
    createBoltManager,
    createFlareManager,
    createThrowingKnifeManager,
    bolts,
    flares,
    knives,
    resetRoundState,
    exportSnapshot,
    importSnapshot,
    serializeActorState,
    applyActorState,
  };

  if (typeof window !== 'undefined') window.WeaponsV9 = WeaponsV9;
  if (typeof globalThis !== 'undefined') globalThis.WeaponsV9 = WeaponsV9;
})();
