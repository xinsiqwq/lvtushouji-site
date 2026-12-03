'use strict';
// ======================================================================
//  weapons.js —— 武器数据（拟真弹道参数）与后坐图案（压枪）
//  散布单位：毫弧度(mrad)；后坐图案单位：度（俯仰上为正，偏航右为正）
// ======================================================================

// AK-47：先垂直上跳 ~9 发，再向左甩，再向右，再回左（经典“7”字）
const AK_PATTERN = [
  [0, 0], [0.45, 0.05], [1.2, 0.05], [2.15, -0.05], [3.2, 0.1], [4.25, 0.3], [5.2, 0.2], [6.0, -0.15], [6.6, -0.7], [7.05, -1.45],
  [7.35, -2.2], [7.55, -2.75], [7.75, -2.9], [7.85, -2.6], [7.95, -1.7], [8.05, -0.6], [8.15, 0.5], [8.25, 1.5], [8.3, 2.3], [8.4, 2.85],
  [8.5, 3.1], [8.55, 2.7], [8.65, 1.9], [8.7, 0.9], [8.8, -0.1], [8.85, -1.0], [8.95, -1.6], [9.0, -1.9], [9.05, -2.0], [9.1, -1.8],
];
// M4A4：上跳 → 右 → 左 → 右，幅度更小
const M4_PATTERN = [
  [0, 0], [0.35, 0], [0.95, 0.05], [1.7, 0.15], [2.5, 0.1], [3.3, -0.05], [4.0, 0.05], [4.55, 0.25], [5.0, 0.55], [5.3, 0.95],
  [5.5, 1.45], [5.65, 1.85], [5.8, 2.0], [5.9, 1.7], [6.0, 1.1], [6.05, 0.4], [6.1, -0.35], [6.15, -1.05], [6.2, -1.55], [6.25, -1.8],
  [6.3, -1.7], [6.35, -1.3], [6.4, -0.7], [6.4, 0.0], [6.45, 0.6], [6.5, 1.0], [6.55, 1.2], [6.55, 1.1], [6.6, 0.8], [6.6, 0.5],
];
// M4A1-S：20 发消音紧凑弹道，更低横向抖动
const M4A1S_PATTERN = [
  [0, 0], [0.28, 0], [0.75, 0.04], [1.35, 0.08], [2.0, 0.05], [2.65, -0.04], [3.25, 0.08], [3.75, 0.25], [4.1, 0.5], [4.35, 0.8],
  [4.5, 1.05], [4.6, 0.95], [4.7, 0.6], [4.75, 0.1], [4.8, -0.45], [4.85, -0.85], [4.9, -1.05], [4.95, -0.95], [5.0, -0.55], [5.02, -0.15],
];
// Galil AR：35 发渐进扫射弹道
const GALIL_PATTERN = [
  [0, 0], [0.38, -0.05], [1.05, -0.1], [1.85, 0.0], [2.7, 0.15], [3.55, 0.25], [4.35, 0.1], [5.05, -0.2], [5.6, -0.75], [6.0, -1.35],
  [6.3, -1.85], [6.5, -2.0], [6.65, -1.7], [6.75, -1.0], [6.85, -0.15], [6.95, 0.75], [7.0, 1.55], [7.05, 2.05], [7.1, 2.1], [7.15, 1.65],
  [7.2, 0.9], [7.25, 0.1], [7.3, -0.7], [7.35, -1.25], [7.4, -1.45], [7.42, -1.2], [7.45, -0.6], [7.48, 0.15], [7.5, 0.8], [7.52, 1.1],
  [7.55, 0.95], [7.55, 0.5], [7.58, 0.05], [7.6, -0.35], [7.6, -0.6],
];
// FAMAS：25 发紧凑上跳 → 小幅右偏 → 左拉回中
const FAMAS_PATTERN = [
  [0, 0], [0.32, 0.02], [0.85, 0.06], [1.55, 0.12], [2.3, 0.08], [3.05, -0.05],
  [3.75, 0.15], [4.3, 0.45], [4.75, 0.85], [5.05, 1.25], [5.25, 1.45], [5.4, 1.25], [5.5, 0.75],
  [5.6, 0.1], [5.68, -0.55], [5.75, -1.1], [5.8, -1.45], [5.85, -1.55], [5.9, -1.3], [5.95, -0.8],
  [6.0, -0.2], [6.05, 0.35], [6.1, 0.75], [6.12, 0.9], [6.15, 0.7],
];
// AUG：30 发紧致无托弹道（前 6 发稳直上抬 → 轻右偏 → 平滑左拉 → 轻微回中）
const AUG_PATTERN = [
  [0, 0], [0.28, 0.02], [0.74, 0.04], [1.32, 0.06], [1.96, 0.08], [2.62, 0.14],
  [3.24, 0.28], [3.80, 0.48], [4.26, 0.70], [4.62, 0.88], [4.90, 0.96], [5.10, 0.82],
  [5.26, 0.48], [5.38, 0.04], [5.48, -0.46], [5.56, -0.92], [5.64, -1.26], [5.70, -1.42],
  [5.75, -1.36], [5.80, -1.08], [5.84, -0.68], [5.88, -0.22], [5.92, 0.24], [5.95, 0.56],
  [5.98, 0.72], [6.00, 0.68], [6.02, 0.48], [6.04, 0.22], [6.06, -0.02], [6.08, -0.18],
];
// SG 553：30 发经典右上斜拉 → 横向大幅左扫 → 尾部回稳
const SG553_PATTERN = [
  [0, 0], [0.38, 0.12], [0.96, 0.34], [1.66, 0.62], [2.42, 0.94], [3.20, 1.28],
  [3.96, 1.62], [4.68, 1.94], [5.32, 2.24], [5.90, 2.48], [6.40, 2.66], [6.82, 2.74],
  [7.14, 2.52], [7.38, 1.96], [7.56, 1.18], [7.70, 0.32], [7.82, -0.54], [7.92, -1.32],
  [8.00, -1.96], [8.08, -2.38], [8.14, -2.56], [8.20, -2.44], [8.25, -2.06], [8.30, -1.52],
  [8.34, -0.94], [8.38, -0.44], [8.41, -0.12], [8.44, -0.04], [8.47, -0.22], [8.50, -0.48],
];
function genPattern(n, step, decay, yawAmp, yawFreq, phase = 0) {
  const p = [[0, 0]];
  let pitch = 0;
  for (let i = 1; i < n; i++) {
    pitch += step * Math.exp(-(i - 1) * decay);
    p.push([pitch, yawAmp * Math.sin(i * yawFreq + phase) * Math.min(1, i / 4)]);
  }
  return p;
}
const P90_PATTERN = genPattern(50, 0.42, 0.075, 1.25, 0.42, 0.2);

const WEAPONS = {
  knife: {
    id: 'knife', name: '匕首', short: '刀', slot: 3, type: 'knife', speed: 250 * U, draw: 0.6, price: 0, killReward: 1500, armorPen: 0.85, rangeMod: 1,
  },
  butterfly: {
    id: 'butterfly', name: '蝴蝶刀', short: '刀', slot: 3, type: 'knife', speed: 250 * U, draw: 0.6, price: 0, killReward: 1500, armorPen: 0.85, rangeMod: 1,
  },
  karambit: {
    id: 'karambit', name: '爪子刀', short: '刀', slot: 3, type: 'knife', speed: 250 * U, draw: 0.62, price: 0, killReward: 1500, armorPen: 0.85, rangeMod: 1,
  },
  glock: {
    id: 'glock', name: 'Glock-18', slot: 2, type: 'pistol', team: 'T', price: 200, killReward: 300,
    damage: 30, armorPen: 0.47, rangeMod: 0.85, pen: 0.1, cycle: 0.15, auto: false, burstMode: true, mag: 20, reserve: 120,
    reload: 2.27, draw: 1.0, speed: 240 * U,
    spread: 2.0, inaccStand: 7.0, inaccCrouch: 5.5, inaccMove: 16, inaccJump: 220, inaccLand: 60, inaccFire: 28, recovery: 0.35,
    pattern: genPattern(20, 1.12, 0.11, 0.42, 1.7), recoilRecover: 7.2, viewKick: [1.35, 0.4], tracer: 0, sound: 'glock', vol: 0.85,
  },
  usp: {
    id: 'usp', name: 'USP-S', slot: 2, type: 'pistol', team: 'CT', price: 200, killReward: 300,
    damage: 35, armorPen: 0.505, rangeMod: 0.91, pen: 0.12, cycle: 0.17, auto: false, mag: 12, reserve: 24,
    reload: 2.2, draw: 1.0, speed: 240 * U,
    spread: 1.5, inaccStand: 5.0, inaccCrouch: 4.0, inaccMove: 18, inaccJump: 220, inaccLand: 60, inaccFire: 25, recovery: 0.33,
    pattern: genPattern(12, 1.22, 0.1, 0.36, 2.1), recoilRecover: 6.4, viewKick: [1.45, 0.4], tracer: 0, sound: 'usp', vol: 0.7, suppressed: true,
  },
  p250: {
    id: 'p250', name: 'P250', slot: 2, type: 'pistol', price: 300, killReward: 300,
    damage: 38, armorPen: 0.64, rangeMod: 0.86, pen: 0.14, cycle: 0.15, auto: false, mag: 13, reserve: 26,
    reload: 2.2, draw: 1.0, speed: 240 * U,
    spread: 1.7, inaccStand: 6.2, inaccCrouch: 4.8, inaccMove: 22, inaccJump: 240, inaccLand: 65, inaccFire: 30, recovery: 0.34,
    pattern: genPattern(13, 1.35, 0.095, 0.48, 1.9), recoilRecover: 5.8, viewKick: [1.65, 0.48], tracer: 0, sound: 'p250', vol: 0.88,
  },
  deagle: {
    id: 'deagle', name: '沙漠之鹰', slot: 2, type: 'pistol', price: 700, killReward: 300,
    damage: 63, armorPen: 0.932, rangeMod: 0.81, pen: 0.24, cycle: 0.225, auto: false, mag: 7, reserve: 35,
    reload: 2.2, draw: 1.0, speed: 230 * U,
    spread: 2.0, inaccStand: 6.0, inaccCrouch: 4.0, inaccMove: 45, inaccJump: 300, inaccLand: 90, inaccFire: 55, recovery: 0.65,
    pattern: genPattern(7, 2.95, 0.045, 0.85, 2.4), recoilRecover: 3.1, viewKick: [3.8, 0.85], tracer: 0, sound: 'deagle', vol: 1.0,
  },
  mp9: {
    id: 'mp9', name: 'MP9', slot: 1, type: 'smg', price: 1250, killReward: 600,
    damage: 26, armorPen: 0.6, rangeMod: 0.87, pen: 0.12, cycle: 0.07, auto: true, mag: 30, reserve: 120,
    reload: 2.13, draw: 1.0, speed: 240 * U,
    spread: 1.2, inaccStand: 12, inaccCrouch: 9, inaccMove: 32, inaccJump: 150, inaccLand: 60, inaccFire: 6.5, recovery: 0.3,
    pattern: genPattern(30, 0.66, 0.085, 1.32, 0.55, 0.4), recoilScale: 1.12, recoilRecover: 48, viewKick: [0.54, 0.42], tracer: 1, sound: 'mp9', vol: 0.85,
  },
  p90: {
    id: 'p90', name: 'P90', slot: 1, type: 'smg', price: 2350, killReward: 300,
    damage: 26, armorPen: 0.69, rangeMod: 0.86, pen: 0.16, cycle: 0.07, auto: true, mag: 50, reserve: 100,
    reload: 3.3, draw: 1.0, speed: 230 * U,
    spread: 1.1, inaccStand: 10, inaccCrouch: 7.5, inaccMove: 24, inaccJump: 145, inaccLand: 55, inaccFire: 5.5, recovery: 0.32,
    pattern: P90_PATTERN, recoilScale: 1.14, recoilRecover: 46, viewKick: [0.48, 0.38], tracer: 1, sound: 'p90', vol: 0.86,
  },
  nova: {
    id: 'nova', name: 'Nova 霰弹枪', slot: 1, type: 'shotgun', price: 1050, killReward: 900,
    damage: 26, armorPen: 0.5, rangeMod: 0.70, pen: 0.08, cycle: 0.88, auto: false, mag: 8, reserve: 32,
    reload: 0.46, shellReload: true, pellets: 8, pelletSpread: 26, draw: 1.0, speed: 220 * U,
    spread: 6.5, inaccStand: 14, inaccCrouch: 10, inaccMove: 38, inaccJump: 160, inaccLand: 80, inaccFire: 40, recovery: 0.45,
    pattern: genPattern(8, 3.4, 0.14, 0.8, 1.8), recoilRecover: 5.2, viewKick: [4.4, 1.0], tracer: 1, sound: 'nova', vol: 1.05,
  },
  xm1014: {
    id: 'xm1014', name: 'XM1014', slot: 1, type: 'shotgun', price: 2000, killReward: 900,
    damage: 20, pellets: 6, pelletSpread: 32, armorPen: 0.80, rangeMod: 0.72, pen: 0.10, cycle: 0.35, auto: true, mag: 7, reserve: 32,
    reload: 0.48, shellReload: true, draw: 1.0, speed: 215 * U,
    spread: 34, inaccStand: 28, inaccCrouch: 22, inaccMove: 40, inaccJump: 130, inaccLand: 40, inaccFire: 35, recovery: 0.42,
    pattern: genPattern(7, 2.2, 0.14, 0.7, 1.3), recoilRecover: 5.5, viewKick: [2.9, 0.65], tracer: 0, sound: 'xm1014', vol: 1.0,
  },
  galil: {
    id: 'galil', name: 'Galil AR', slot: 1, type: 'rifle', team: 'T', price: 1800, killReward: 300,
    damage: 30, armorPen: 0.775, rangeMod: 0.98, pen: 0.28, cycle: 0.09, auto: true, mag: 35, reserve: 90,
    reload: 2.8, draw: 1.0, speed: 215 * U,
    spread: 0.75, inaccStand: 7.4, inaccCrouch: 5.4, inaccMove: 135, inaccJump: 400, inaccLand: 145, inaccFire: 7.2, recovery: 0.36,
    pattern: GALIL_PATTERN, recoilScale: 1.12, recoilRecover: 50, viewKick: [0.78, 0.38], tracer: 1, sound: 'galil', vol: 0.95,
  },
  famas: {
    id: 'famas', name: 'FAMAS', slot: 1, type: 'rifle', team: 'CT', price: 2050, killReward: 300,
    damage: 30, armorPen: 0.70, rangeMod: 0.96, pen: 0.26, cycle: 0.09, auto: true, burstMode: true, mag: 25, reserve: 90,
    reload: 3.1, draw: 1.0, speed: 220 * U,
    spread: 0.65, inaccStand: 6.2, inaccCrouch: 4.5, inaccMove: 122, inaccJump: 380, inaccLand: 138, inaccFire: 6.6, recovery: 0.34,
    pattern: FAMAS_PATTERN, recoilScale: 1.06, recoilRecover: 54, viewKick: [0.68, 0.32], tracer: 1, sound: 'famas', vol: 0.92,
  },
  ak47: {
    id: 'ak47', name: 'AK-47', slot: 1, type: 'rifle', team: 'T', price: 2700, killReward: 300,
    damage: 36, armorPen: 0.775, rangeMod: 0.98, pen: 0.3, cycle: 0.1, auto: true, mag: 30, reserve: 90,
    reload: 2.43, draw: 1.0, speed: 215 * U,
    spread: 0.6, inaccStand: 6.4, inaccCrouch: 4.8, inaccMove: 140, inaccJump: 400, inaccLand: 150, inaccFire: 7.8, recovery: 0.38,
    pattern: AK_PATTERN, recoilScale: 1.18, recoilRecover: 48, viewKick: [0.92, 0.42], tracer: 1, sound: 'ak', vol: 1.0,
  },
  m4a1s: {
    id: 'm4a1s', name: 'M4A1-S', slot: 1, type: 'rifle', team: 'CT', price: 2900, killReward: 300,
    damage: 38, hsMult: 3.45, armorPen: 0.7, rangeMod: 0.94, pen: 0.28, cycle: 0.1, auto: true, mag: 20, reserve: 80,
    reload: 3.07, draw: 1.0, speed: 225 * U,
    spread: 0.4, inaccStand: 4.2, inaccCrouch: 3.1, inaccMove: 112, inaccJump: 380, inaccLand: 135, inaccFire: 5.8, recovery: 0.32,
    pattern: M4A1S_PATTERN, recoilScale: 0.96, recoilRecover: 56, viewKick: [0.58, 0.25], tracer: 0, sound: 'm4a1s', vol: 0.72, suppressed: true,
  },
  m4a4: {
    id: 'm4a4', name: 'M4A4', slot: 1, type: 'rifle', team: 'CT', price: 3100, killReward: 300,
    damage: 33, armorPen: 0.7, rangeMod: 0.97, pen: 0.28, cycle: 0.09, auto: true, mag: 30, reserve: 90,
    reload: 3.07, draw: 1.0, speed: 225 * U,
    spread: 0.5, inaccStand: 5.0, inaccCrouch: 3.7, inaccMove: 120, inaccJump: 400, inaccLand: 140, inaccFire: 7.0, recovery: 0.34,
    pattern: M4_PATTERN, recoilScale: 1.12, recoilRecover: 52, viewKick: [0.74, 0.34], tracer: 1, sound: 'm4', vol: 0.95,
  },
  aug: {
    id: 'aug', name: 'AUG', slot: 1, type: 'rifle', team: 'CT', price: 3300, killReward: 300,
    damage: 28, armorPen: 0.90, rangeMod: 0.98, pen: 0.28, cycle: 0.09, auto: true, mag: 30, reserve: 90,
    reload: 3.77, draw: 1.0, speed: 220 * U, scopedSpeed: 150 * U,
    scope: true, zoom: [45], scopedInacc: 2.2, inaccScoped: 2.2, scopedRecoilMult: 0.75, scopeOverlay: 'dot',
    spread: 0.5, inaccStand: 4.2, inaccCrouch: 3.0, inaccMove: 108, inaccJump: 165, inaccLand: 45, inaccFire: 9.5, recovery: 0.38,
    pattern: AUG_PATTERN, recoilRecover: 6.8, viewKick: [1.3, 0.36], tracer: 1, sound: 'aug', vol: 0.95,
  },
  sg553: {
    id: 'sg553', name: 'SG 553', slot: 1, type: 'rifle', team: 'T', price: 3000, killReward: 300,
    damage: 30, armorPen: 1.00, rangeMod: 0.98, pen: 0.30, cycle: 0.11, auto: true, mag: 30, reserve: 90,
    reload: 2.80, draw: 1.0, speed: 210 * U, scopedSpeed: 150 * U,
    scope: true, zoom: [45], scopedInacc: 2.0, inaccScoped: 2.0, scopedRecoilMult: 0.75, scopeOverlay: 'dot',
    spread: 0.45, inaccStand: 3.8, inaccCrouch: 2.6, inaccMove: 112, inaccJump: 170, inaccLand: 48, inaccFire: 10.5, recovery: 0.40,
    pattern: SG553_PATTERN, recoilRecover: 6.6, viewKick: [1.45, 0.42], tracer: 1, sound: 'sg553', vol: 0.96,
  },
  ssg08: {
    id: 'ssg08', name: 'SSG 08 鸟狙', slot: 1, type: 'sniper', price: 1700, killReward: 300,
    damage: 88, armorPen: 0.85, rangeMod: 0.98, pen: 0.42, cycle: 1.25, auto: false, mag: 10, reserve: 90,
    reload: 3.7, draw: 1.0, speed: 230 * U, scopedSpeed: 230 * U,
    spread: 0.35, inaccStand: 42, inaccScoped: 1.4, inaccCrouch: 1.0, inaccMove: 95, inaccJump: 22, inaccLand: 90, inaccFire: 80, recovery: 0.25,
    pattern: [[0, 0], [0, 0]], recoilRecover: 3, viewKick: [3.1, 0.6], tracer: 1, sound: 'ssg08', vol: 1.0,
    scope: true, zoom: [40, 15],
  },
  awp: {
    id: 'awp', name: 'AWP', slot: 1, type: 'sniper', price: 4750, killReward: 100,
    damage: 115, armorPen: 0.975, rangeMod: 0.99, pen: 0.48, cycle: 1.46, auto: false, mag: 5, reserve: 30,
    reload: 3.67, draw: 1.25, speed: 200 * U, scopedSpeed: 100 * U,
    spread: 0.2, inaccStand: 80, inaccScoped: 1.6, inaccCrouch: 1.2, inaccMove: 190, inaccJump: 520, inaccLand: 200, inaccFire: 110, recovery: 0.25,
    pattern: [[0, 0], [0, 0]], recoilRecover: 2, viewKick: [4.8, 0.9], tracer: 1, sound: 'awp', vol: 1.1,
    scope: true, zoom: [40, 12],
  },
  zeus: {
    id: 'zeus', name: 'Zeus x27', short: '电击', slot: 3, type: 'zeus', price: 200, killReward: 100,
    damage: 500, armorPen: 1.0, rangeMod: 1.0, maxRange: 5.6, cycle: 1.0, auto: false, mag: 1, reserve: 0,
    draw: 0.65, speed: 220 * U, spread: 0, inaccStand: 0, sound: 'zeus', vol: 1.0,
  },
  he: { id: 'he', name: '高爆手雷', short: 'HE', slot: 4, type: 'grenade', price: 300, speed: 245 * U, draw: 0.6, max: 1 },
  flash: { id: 'flash', name: '闪光弹', short: '闪光', slot: 4, type: 'grenade', price: 200, speed: 245 * U, draw: 0.6, max: 2 },
  smoke: { id: 'smoke', name: '烟雾弹', short: '烟雾', slot: 4, type: 'grenade', price: 300, speed: 245 * U, draw: 0.6, max: 1 },
  molotov: { id: 'molotov', name: '燃烧弹', short: '火', slot: 4, type: 'grenade', price: 400, speed: 245 * U, draw: 0.65, max: 1 },
  decoy: { id: 'decoy', name: '诱饵弹', short: '诱饵', slot: 4, type: 'grenade', price: 50, speed: 245 * U, draw: 0.6, max: 1 },
  c4: { id: 'c4', name: 'C4 炸弹', short: 'C4', slot: 5, type: 'c4', speed: 250 * U, draw: 0.8, price: 0 },
};
const GRENADE_ORDER = ['he', 'flash', 'smoke', 'molotov', 'decoy'];
const ARMORY_WEAPONS = [
  'ak47', 'm4a4', 'm4a1s', 'aug', 'sg553', 'galil', 'famas',
  'awp', 'ssg08', 'p90', 'mp9', 'nova', 'xm1014',
  'deagle', 'usp', 'p250', 'glock', 'zeus',
  'butterfly', 'karambit', 'knife',
];
const ARMS_RACE_LADDER = ['mp9', 'p90', 'nova', 'galil', 'famas', 'm4a1s', 'm4a4', 'ak47', 'ssg08', 'awp', 'deagle', 'karambit'];

const EQUIP = {
  kevlar: { id: 'kevlar', name: '防弹衣', price: 650 },
  helmet: { id: 'helmet', name: '防弹衣+头盔', price: 1000 },
  defuser: { id: 'defuser', name: '拆弹器', price: 400, team: 'CT' },
};

const BUY_MENU = [
  { title: '手枪', items: ['glock', 'usp', 'p250', 'deagle'] },
  { title: '微冲 / 霰弹', items: ['mp9', 'p90', 'nova', 'xm1014'] },
  { title: '步枪', items: ['galil', 'famas', 'ak47', 'm4a1s', 'm4a4', 'aug', 'sg553'] },
  { title: '狙击枪', items: ['ssg08', 'awp'] },
  { title: '装备 / 投掷物', items: ['kevlar', 'helmet', 'defuser', 'zeus', 'he', 'flash', 'smoke', 'molotov', 'decoy'] },
];

// 军械库 2.0 紧凑数值摘要（dmg/rpm/penPct/mag/price/team + 扩展字段）
function weaponStats(id) {
  const d = WEAPONS[id];
  if (!d) return null;
  const isKnife = d.type === 'knife';
  const isNade = d.type === 'grenade' || d.type === 'c4';
  const pellets = d.pellets || 1;
  const dmg = isKnife ? 55 : isNade ? 0 : Math.round((d.damage || 0) * (pellets > 1 ? pellets : 1));
  const rpm = isKnife ? 150 : (d.cycle > 0 ? Math.round(60 / d.cycle) : 0);
  const penPct = Math.round((d.armorPen || 0) * 100);
  const mag = d.mag || 0;
  const reserve = d.reserve || 0;
  const price = d.price || 0;
  const team = d.team || 'ALL';
  const mobility = d.speed ? Math.round(d.speed / U) : 250;
  const baseInacc = d.inaccScoped != null ? d.inaccScoped : (d.scopedInacc != null ? d.scopedInacc : d.inaccStand);
  const accuracy = baseInacc != null
    ? Math.round(clamp(100 - (baseInacc * 2.2 + (d.spread || 0) * 1.6), 15, 99))
    : (d.type === 'zeus' ? 95 : 100);
  return {
    id: d.id,
    name: d.name,
    type: d.type,
    dmg,
    pelletDmg: pellets > 1 ? (d.damage || 0) : dmg,
    pellets,
    rpm,
    penPct,
    mag,
    reserve,
    price,
    team,
    mobility,
    accuracy,
    scoped: !!(d.scope || d.zoom),
    suppressed: !!d.suppressed,
  };
}

function patternAt(def, idx) {
  const p = def.pattern;
  if (!p) return [0, 0];
  const sc = def.recoilScale || 1;
  const i0 = Math.floor(idx), f = idx - i0;
  if (i0 >= p.length - 1) { const l = p[p.length - 1]; return [l[0] * sc, l[1] * sc]; }
  const a = p[i0], b = p[i0 + 1];
  return [(a[0] + (b[0] - a[0]) * f) * sc, (a[1] + (b[1] - a[1]) * f) * sc];
}

class WeaponInst {
  constructor(id) {
    this.def = WEAPONS[id];
    this.id = id;
    this.mag = this.def.mag || 0;
    this.reserve = this.def.reserve || 0;
    this.burst = false;
  }
}
