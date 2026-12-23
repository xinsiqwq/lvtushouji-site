'use strict';
// ======================================================================
//  maps-v5.js —— SANDSTORM v5.0 四张全新立体旗舰地图
//   1. skyline (霓虹天际塔)    — 雨夜赛博摩天楼顶 · 三层立体 + 可碎玻璃天桥
//   2. biolab  (深渊生化研究所) — 幽蓝反应釜 + 高空断桥 + 观察笼 + 应急跳板
//   3. orbital (星环身法圣殿)  — 火星轨道空间站 · 8 段 KZ / Surf 跑酷赛道
//   4. citadel (黑曜角斗场)    — 对称双层黑曜擂台 + 中央窄桥 + 四角气流跳台
// ======================================================================
(() => {
  if (typeof MapGen === 'undefined' || typeof MapGen.registerMap !== 'function') return;

  // 精确抛物线初速度反解：确保每个 JumpPad 精准落到目标平台中心
  function padImpulse(from, to, flightT = 1.15) {
    const g = (typeof PHYS !== 'undefined' && PHYS.gravity) ? PHYS.gravity : 20.32;
    const T = Math.max(0.45, flightT);
    const vx = (to[0] - from[0]) / T;
    const vz = (to[2] - from[2]) / T;
    const vy = (to[1] - from[1] + 0.5 * g * T * T) / T;
    return [Number(vx.toFixed(2)), Number(vy.toFixed(2)), Number(vz.toFixed(2))];
  }

  // ====================================================================
  //  MAP 1: skyline —— 霓虹天际塔 · 天际危机（L03 原图就地升级，无重复别名）
  //  四层立体：B1 地下维修管廊 (-3.0m) / 1F 全息中庭 (0m) / 2F 玻璃天桥 (4.2m) / 3F 楼顶停机坪与垂直绕行 (7.4m)
  // ====================================================================
  MapGen.registerMap({
    id: 'skyline',
    name: '霓虹天际塔',
    en: 'NEON SKYLINE · CRISIS',
    desc: '雨夜赛博摩天楼顶 · 地下管廊、全息中庭、可碎玻璃天桥与 3F 楼顶停机坪垂直绕行',
    conceptCode: 'L03',
    weather: 'rain',
    accent: '#06b6d4',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'domination', 'prophunt', 'heist', 'sniper_duel'],
    shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
    lighting: {
      el: 34, az: 205,
      exposure: 0.62, env: 0.42, sun: 2.25, sunColor: 0x8cc8ff,
      hemi: 0.36, hemiSky: 0x3b6ea5, hemiGround: 0x1a1e34,
      turbidity: 8.5, rayleigh: 0.55, mie: 0.008,
      ground: [0.10, 0.13, 0.22],
      fogColor: [0.06, 0.09, 0.16], fogDensity: 0.0042,
      tintHi: [-0.006, 0.010, 0.018], tintLo: [0.010, -0.004, 0.018],
    },
  }, (ctx) => {
    const { solid, decor, crate, barrel, container, ramp, stairs, lamp, wire, V, hold, props, SP, jumpPad, ladder, breakable, chandelier, interactiveDoor, surfaceZone, microProp, addCyberRain } = ctx;

    // ---- 1F 湿滑反光屋顶地板（为南楼梯井与东西电梯通风井精准留出开口） ----
    // 南半区 (z: 26..42)
    solid(-42, -0.4, 26, 42, 0, 42, 'wet_asphalt', { keepBottom: true, noShadow: true });
    // 南楼梯井两侧 (z: 16..26, 开口 x ∈ [-3, 3])
    solid(-42, -0.4, 16, -3, 0, 26, 'wet_asphalt', { keepBottom: true, noShadow: true });
    solid(3, -0.4, 16, 42, 0, 26, 'wet_asphalt', { keepBottom: true, noShadow: true });
    // 中庭主甲板 (z: -16..16)
    solid(-42, -0.4, -16, 42, 0, 16, 'wet_asphalt', { keepBottom: true, noShadow: true });
    // 电梯通风井所在带 (z: -20..-16, 开口 x ∈ [-26,-22] 与 x ∈ [22,26])
    solid(-42, -0.4, -20, -26, 0, -16, 'wet_asphalt', { keepBottom: true, noShadow: true });
    solid(-22, -0.4, -20, 22, 0, -16, 'wet_asphalt', { keepBottom: true, noShadow: true });
    solid(26, -0.4, -20, 42, 0, -16, 'wet_asphalt', { keepBottom: true, noShadow: true });
    // 北半区 (z: -42..-20)
    solid(-42, -0.4, -42, 42, 0, -20, 'wet_asphalt', { keepBottom: true, noShadow: true });

    // ---- 屋顶外围护墙、防坠隐形围栏与霓虹灯带 ----
    solid(-44, -0.4, -44, 44, 2.7, -42, 'obsidian', { tint: [0.85, 0.9, 1.0] });
    solid(-44, -0.4, 42, 44, 2.7, 44, 'obsidian', { tint: [0.85, 0.9, 1.0] });
    solid(-44, -0.4, -42, -42, 2.7, 42, 'obsidian', { tint: [0.85, 0.9, 1.0] });
    solid(42, -0.4, -42, 44, 2.7, 42, 'obsidian', { tint: [0.85, 0.9, 1.0] });
    // 上部防翻出空气墙
    solid(-44, 2.7, -44, 44, 9.5, -42, 'metal', { noVis: true, noDecal: true });
    solid(-44, 2.7, 42, 44, 9.5, 44, 'metal', { noVis: true, noDecal: true });
    solid(-44, 2.7, -42, -42, 9.5, 42, 'metal', { noVis: true, noDecal: true });
    solid(42, 2.7, -42, 44, 9.5, 42, 'metal', { noVis: true, noDecal: true });
    // 霓虹屋顶顶沿光带
    decor(-42, 2.72, -42.15, 42, 2.86, -41.95, 'neon_cyan', { ao: false, noShadow: true });
    decor(-42, 2.72, 41.95, 42, 2.86, 42.15, 'neon_magenta', { ao: false, noShadow: true });
    decor(-42.15, 2.72, -42, -41.95, 2.86, 42, 'neon_cyan', { ao: false, noShadow: true });
    decor(41.95, 2.72, -42, 42.15, 2.86, 42, 'neon_magenta', { ao: false, noShadow: true });

    // ---- 第 0 层：地下维修通风管网 (y = -3.0 .. -0.4, 净高 2.6m) ----
    // 纵向主通道 (x: -3..3, z: -20..26)
    solid(-3.4, -3.4, -20.4, 3.4, -3.0, 26.4, 'cyber_panel', { noShadow: true });
    solid(-3.4, -3.0, -16, -3.0, -0.4, 26.4, 'concrete', { tint: [0.55, 0.62, 0.72] });
    solid(3.0, -3.0, -16, 3.4, -0.4, 26.4, 'concrete', { tint: [0.55, 0.62, 0.72] });
    solid(-3.4, -3.0, 26.0, 3.4, -0.4, 26.4, 'concrete', { tint: [0.55, 0.62, 0.72] });
    // 横向东西穿行管廊 (x: -26..26, z: -20..-16)
    solid(-26.4, -3.4, -20.4, 26.4, -3.0, -15.6, 'cyber_panel', { noShadow: true });
    solid(-26.4, -3.0, -20.4, 26.4, -0.4, -20.0, 'concrete', { tint: [0.55, 0.62, 0.72] });
    solid(-26.4, -3.0, -16.0, -3.0, -0.4, -15.6, 'concrete', { tint: [0.55, 0.62, 0.72] });
    solid(3.0, -3.0, -16.0, 26.4, -0.4, -15.6, 'concrete', { tint: [0.55, 0.62, 0.72] });
    solid(-26.4, -3.0, -20.0, -26.0, -0.4, -16.0, 'concrete', { tint: [0.55, 0.62, 0.72] });
    solid(26.0, -3.0, -20.0, 26.4, -0.4, -16.0, 'concrete', { tint: [0.55, 0.62, 0.72] });
    // 南入口下沉楼梯 (z: 16..26, y: -3.0 -> 0)
    stairs(-2.8, 16.5, 2.8, 25.5, -3.0, 0, 'z', 1, 10, 'cyber_panel', -3.0);
    // 地下通道发光导引灯条与照明
    decor(-2.95, -0.65, -19.5, -2.85, -0.55, 16, 'neon_cyan', { ao: false, noShadow: true });
    decor(-25.5, -0.65, -19.95, 25.5, -0.55, -19.85, 'neon_amber', { ao: false, noShadow: true });
    for (const lz of [-12, 0, 12]) lamp(0, -0.75, lz);
    for (const lx of [-18, -9, 9, 18]) lamp(lx, -0.75, -18);
    // 地下通风口三道可击碎百叶栅栏
    breakable({ id: 'skyline_vent_t', min: [-2.9, -3.0, 12.85], max: [2.9, -0.5, 13.15], hp: 45, kind: 'vent' });
    breakable({ id: 'skyline_vent_b', min: [-16.15, -3.0, -19.9], max: [-15.85, -0.5, -16.1], hp: 45, kind: 'vent' });
    breakable({ id: 'skyline_vent_a', min: [15.85, -3.0, -19.9], max: [16.15, -0.5, -16.1], hp: 45, kind: 'vent' });
    // 地下东西竖井攀爬梯（直达 1F B 点 / A 点侧翼）
    ladder({ id: 'skyline_lad_b_base', min: [-25.9, -3.0, -18.7], max: [-25.1, 0.2, -17.3], normal: [1, 0] });
    ladder({ id: 'skyline_lad_a_base', min: [25.1, -3.0, -18.7], max: [25.9, 0.2, -17.3], normal: [-1, 0] });

    // ---- 第 1 层：1F 全息中庭、A 数据甲板与 B 货舱区 (y = 0) ----
    // T 出生点前沿视线隔断幕墙（彻底消除 CT<->T 出生直视，左右保留超宽通行出口）
    solid(-13.5, 0, 30.2, 13.5, 3.6, 31.0, 'obsidian', { tint: [0.84, 0.9, 0.98] });
    decor(-13.5, 3.62, 30.22, 13.5, 3.70, 30.98, 'neon_magenta', { ao: false, noShadow: true });
    // 全息中庭中央支柱群与掩体
    solid(-2.2, 0, -2.2, 2.2, 3.85, 2.2, 'obsidian', { tint: [0.9, 0.94, 1.0] });
    decor(-2.28, 0.2, -2.28, 2.28, 0.36, 2.28, 'neon_cyan', { ao: false, noShadow: true });
    decor(-2.28, 3.55, -2.28, 2.28, 3.72, 2.28, 'neon_cyan', { ao: false, noShadow: true });
    // 中庭北/南低矮战术掩体
    solid(-8.5, 0, -11.5, -5.5, 1.4, -10.3, 'cyber_panel', { tint: [0.8, 0.88, 0.98] });
    solid(5.5, 0, -11.5, 8.5, 1.4, -10.3, 'cyber_panel', { tint: [0.8, 0.88, 0.98] });
    solid(-9.0, 0, 10.5, -5.2, 1.5, 11.7, 'cyber_panel', { tint: [0.8, 0.88, 0.98] });
    solid(5.2, 0, 10.5, 9.0, 1.5, 11.7, 'cyber_panel', { tint: [0.8, 0.88, 0.98] });
    // 中路门隔墙（留下 5m 宽中心视野 + 左右侧通道）
    solid(-18, 0, -24.5, -5.5, 3.6, -23.5, 'obsidian', { tint: [0.84, 0.9, 0.98] });
    solid(5.5, 0, -24.5, 18, 3.6, -23.5, 'obsidian', { tint: [0.84, 0.9, 0.98] });
    decor(-18, 3.5, -24.55, -5.5, 3.66, -23.45, 'neon_cyan', { ao: false, noShadow: true });
    decor(5.5, 3.5, -24.55, 18, 3.66, -23.45, 'neon_cyan', { ao: false, noShadow: true });
    // F03 霓虹天际塔中路动态旋转门（左右门框严格距墙 >=0.04m，零共面 Z-fighting）
    if (interactiveDoor) {
      interactiveDoor({ id: 'skyline_door_mid_w', hinge: [-5.42, 0, -24.0], closedDir: [1, 0], width: 1.65, height: 2.36, mat: 'metal' });
      interactiveDoor({ id: 'skyline_door_mid_e', hinge: [5.42, 0, -24.0], closedDir: [-1, 0], width: 1.65, height: 2.36, mat: 'metal' });
    }
    // F02 霓虹天际塔二层悬板下方可击灭灯具与阻尼摆动吊灯（顶部严格低于 y=3.85 底面 >=0.04m）
    breakable({ id: 'skyline_lamp_2f_w1', min: [-29.22, 3.30, -2.22], max: [-28.78, 3.64, -1.78], hp: 15, kind: 'glass', visualKind: 'lamp' });
    breakable({ id: 'skyline_lamp_2f_w2', min: [-29.22, 3.30, 8.78], max: [-28.78, 3.64, 9.22], hp: 15, kind: 'glass', visualKind: 'lamp' });
    breakable({ id: 'skyline_lamp_2f_e1', min: [28.78, 3.30, -2.22], max: [29.22, 3.64, -1.78], hp: 15, kind: 'glass', visualKind: 'lamp' });
    breakable({ id: 'skyline_lamp_2f_e2', min: [28.78, 3.30, 8.78], max: [29.22, 3.64, 9.22], hp: 15, kind: 'glass', visualKind: 'lamp' });
    if (chandelier) {
      chandelier({ id: 'skyline_ch_atrium_w', x: -29.0, pivotY: 3.81, z: 3.0, armLen: 0.72, hp: 25 });
      chandelier({ id: 'skyline_ch_atrium_e', x: 29.0, pivotY: 3.81, z: 3.0, armLen: 0.72, hp: 25 });
    }
    // F04 雨夜屋顶积水浅池 + F05 轻型物理道具（易拉罐/锥桶/路障/油桶）
    if (surfaceZone) {
      surfaceZone({ id: 'skyline_rain_puddle', surface: 'water', min: [-12.0, 0, 16.5], max: [-5.5, 0.06, 22.0], waterLevel: 0.04 });
    }
    if (microProp) {
      microProp({ id: 'skyline_can_1', kind: 'decor', propType: 'can', pos: [4.5, 0, 14.5], color: 0x06b6d4 });
      microProp({ id: 'skyline_cone_1', kind: 'decor', propType: 'cone', pos: [-11.0, 0, 8.0] });
      microProp({ id: 'skyline_barricade_1', kind: 'cover', propType: 'barricade', pos: [11.5, 0, 7.5] });
      microProp({ id: 'skyline_drum_1', kind: 'cover', propType: 'barrel', pos: [-11.5, 0, -14.0], color: 0x0ea5e9 });
    }

    // A 包点（东侧全息数据甲板 x: 18..38, z: -32..-12）
    solid(28, 0, -28, 31.2, 2.7, -25.2, 'cyber_panel', { tint: [0.65, 0.82, 0.98] });
    decor(27.95, 2.4, -28.05, 31.25, 2.55, -25.15, 'neon_cyan', { ao: false, noShadow: true });
    crate(34.5, -22.5, 1.65, 0);
    crate(34.5, -22.5, 1.15, 1.65);
    crate(23.2, -28.8, 1.55, 0);
    // A 点可碎钢化玻璃控制室隔断
    breakable({ id: 'skyline_glass_a1', min: [20.5, 0, -24.1], max: [25.5, 2.8, -23.9], hp: 35, kind: 'glass' });
    breakable({ id: 'skyline_glass_a2', min: [32.9, 0, -31.5], max: [33.1, 2.8, -27.0], hp: 35, kind: 'glass' });
    if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 1.85, z: -22, ry: -Math.PI / 2, s: 2.0 });

    // B 包点（西侧停机坪货舱 x: -38..-18, z: -32..-12）
    container(-35.5, -28.5, -31.5, -22.0, 2.65, [0.16, 0.44, 0.68]);
    crate(-23.5, -29.0, 1.6, 0);
    crate(-27.8, -13.5, 1.5, 0);
    barrel(-36.5, -16.5, 0, [0.76, 0.24, 0.2]);
    barrel(-36.5, -15.5, 0, [0.18, 0.56, 0.72]);
    breakable({ id: 'skyline_glass_b1', min: [-25.5, 0, -24.1], max: [-20.5, 2.8, -23.9], hp: 35, kind: 'glass' });
    if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 1.85, z: -22, ry: Math.PI / 2, s: 2.0 });

    // ---- 第 2 层：2F 悬空可碎玻璃天桥 + 西翼停机坪 + 东翼服务器夹层 (y = 4.2) ----
    // 西翼 2F 直升机停机坪 (x: -38..-20, z: -8..14)
    solid(-38, 3.85, -8, -20, 4.2, 14, 'cyber_panel', { top: 'wet_asphalt', tint: [0.85, 0.9, 0.96] });
    // 停机坪发光 'H' 标识
    decor(-32.2, 4.21, -2.5, -31.5, 4.24, 8.5, 'neon_amber', { ao: false, noShadow: true });
    decor(-26.5, 4.21, -2.5, -25.8, 4.24, 8.5, 'neon_amber', { ao: false, noShadow: true });
    decor(-31.5, 4.21, 2.6, -26.5, 4.24, 3.4, 'neon_amber', { ao: false, noShadow: true });
    // 西翼支撑柱（顶面 y=3.82 严格低于 2F 底板 y=3.85 达 30mm，遵守 AGENTS.md §2）& 南侧平滑上行坡道 (z: 14..25, y: 0 -> 4.2)
    solid(-37.8, 0, -7.8, -36.4, 3.82, -6.4, 'obsidian');
    solid(-21.6, 0, -7.8, -20.2, 3.82, -6.4, 'obsidian');
    solid(-37.8, 0, 12.4, -36.4, 3.82, 13.8, 'obsidian');
    solid(-21.6, 0, 12.4, -20.2, 3.82, 13.8, 'obsidian');
    ramp(-35.5, 14.0, -30.0, 26.0, 0, 4.2, 'z', -1, 'cyber_panel', 0);

    // 东翼 2F 服务器夹层 (x: 20..38, z: -8..14)
    solid(20, 3.85, -8, 38, 4.2, 14, 'cyber_panel', { top: 'cyber_panel', tint: [0.85, 0.92, 0.98] });
    solid(20.2, 0, -7.8, 21.6, 3.82, -6.4, 'obsidian');
    solid(36.4, 0, -7.8, 37.8, 3.82, -6.4, 'obsidian');
    solid(20.2, 0, 12.4, 21.6, 3.82, 13.8, 'obsidian');
    solid(36.4, 0, 12.4, 37.8, 3.82, 13.8, 'obsidian');
    ramp(30.0, 14.0, 35.5, 26.0, 0, 4.2, 'z', -1, 'cyber_panel', 0);
    crate(29.0, 3.0, 1.5, 4.2);
    crate(-29.0, -4.5, 1.5, 4.2);

    // 2F 东西电梯井攀爬梯（1F -> 2F 垂直快速上楼）
    solid(-20.4, 0, -9.2, -19.8, 4.2, -7.2, 'darkmetal');
    ladder({ id: 'skyline_lad_2f_w', min: [-19.8, 0, -8.9], max: [-19.0, 4.25, -7.5], normal: [1, 0] });
    solid(19.8, 0, -9.2, 20.4, 4.2, -7.2, 'darkmetal');
    ladder({ id: 'skyline_lad_2f_e', min: [19.0, 0, -8.9], max: [19.8, 4.25, -7.5], normal: [-1, 0] });

    // 2F 悬空钢化玻璃天桥 (x: -20..20, z: -3.6..3.6, y = 4.2)
    // 两侧永久钢结构边梁（保证玻璃打碎后仍可沿边梁极限通行与寻路）
    solid(-20, 3.9, -3.6, 20, 4.2, -1.8, 'cyber_panel', { tint: [0.76, 0.86, 0.98] });
    solid(-20, 3.9, 1.8, 20, 4.2, 3.6, 'cyber_panel', { tint: [0.76, 0.86, 0.98] });
    decor(-20, 4.2, -3.65, 20, 4.3, -3.55, 'neon_cyan', { ao: false, noShadow: true });
    decor(-20, 4.2, 3.55, 20, 4.3, 3.65, 'neon_magenta', { ao: false, noShadow: true });
    // 天桥中央 3 块可击碎钢化玻璃地板 + 2 块可碎玻璃栏板
    breakable({ id: 'skyline_bridge_g1', min: [-18.5, 4.02, -1.78], max: [-6.5, 4.2, 1.78], hp: 40, kind: 'glass' });
    breakable({ id: 'skyline_bridge_g2', min: [-6.0, 4.02, -1.78], max: [6.0, 4.2, 1.78], hp: 40, kind: 'glass' });
    breakable({ id: 'skyline_bridge_g3', min: [6.5, 4.02, -1.78], max: [18.5, 4.2, 1.78], hp: 40, kind: 'glass' });
    breakable({ id: 'skyline_bridge_w1', min: [-12, 4.2, -3.58], max: [-3, 5.7, -3.44], hp: 30, kind: 'glass' });
    breakable({ id: 'skyline_bridge_w2', min: [3, 4.2, 3.44], max: [12, 5.7, 3.58], hp: 30, kind: 'glass' });

    // ---- 第 3 层（L03 天际危机）：3F 楼顶停机坪 + 可碎玻璃天窗 + 东西垂直绕行坡道 (y = 7.4) ----
    // 3F 西翼楼顶停机坪甲板（围绕中央可碎玻璃天窗 x∈[-31,-25], z∈[-20,-14] 精准拼接，零重叠）
    solid(-36, 7.05, -24, -20, 7.40, -20, 'cyber_panel', { top: 'wet_asphalt', tint: [0.84, 0.90, 0.98] });
    solid(-36, 7.05, -14, -20, 7.40, -10, 'cyber_panel', { top: 'wet_asphalt', tint: [0.84, 0.90, 0.98] });
    solid(-36, 7.05, -20, -31, 7.40, -14, 'cyber_panel', { top: 'wet_asphalt', tint: [0.84, 0.90, 0.98] });
    solid(-25, 7.05, -20, -20, 7.40, -14, 'cyber_panel', { top: 'wet_asphalt', tint: [0.84, 0.90, 0.98] });
    // 3F 支撑立柱（顶面 y=7.03 严格低于顶板底面 y=7.05 达 20mm，杜绝 Z-fighting）
    solid(-35.8, 0, -23.8, -34.8, 7.03, -22.8, 'obsidian');
    solid(-21.2, 0, -23.8, -20.2, 7.03, -22.8, 'obsidian');
    solid(-35.8, 0, -11.2, -34.8, 7.03, -10.2, 'obsidian');
    solid(-21.2, 0, -11.2, -20.2, 7.03, -10.2, 'obsidian');
    // 3F 停机坪发光边界标线（抬离甲板 +0.026m，HDR <= 1.34 防泛光闪烁）
    decor(-35.6, 7.426, -23.6, -20.4, 7.456, -23.42, 'neon_amber', { ao: false, noShadow: true });
    decor(-35.6, 7.426, -10.58, -20.4, 7.456, -10.4, 'neon_amber', { ao: false, noShadow: true });
    decor(-35.6, 7.426, -23.38, -35.42, 7.456, -10.62, 'neon_amber', { ao: false, noShadow: true });
    decor(-20.58, 7.426, -23.38, -20.4, 7.456, -10.62, 'neon_amber', { ao: false, noShadow: true });
    // 3F 停机坪中央 2 块可击碎钢化玻璃天窗 + 东侧防风玻璃护栏
    breakable({ id: 'skyline_heli_skylight_1', min: [-30.95, 7.22, -19.95], max: [-28.05, 7.40, -14.05], hp: 40, kind: 'glass' });
    breakable({ id: 'skyline_heli_skylight_2', min: [-27.95, 7.22, -19.95], max: [-25.05, 7.40, -14.05], hp: 40, kind: 'glass' });
    breakable({ id: 'skyline_heli_glass_e', min: [-20.14, 7.42, -21.5], max: [-20.0, 9.0, -14.5], hp: 35, kind: 'glass' });
    // 2F -> 3F 西侧外挂垂直绕行坡道（平滑 12.8° 坡度，玩家与机器人均可顺畅上下楼）
    solid(-41.4, 3.85, 4.0, -38.0, 4.20, 8.0, 'cyber_panel', { tint: [0.80, 0.88, 0.96] });
    ramp(-41.4, -10.0, -38.2, 4.0, 4.20, 7.40, 'z', -1, 'cyber_panel', 4.20);
    solid(-41.4, 7.05, -14.0, -36.0, 7.40, -10.0, 'cyber_panel', { tint: [0.80, 0.88, 0.96] });
    // 2F -> 3F 东侧垂直绕行坡道与 3F 东翼制高观测台（对称战术纵深）
    solid(38.0, 3.85, 4.0, 41.4, 4.20, 8.0, 'cyber_panel', { tint: [0.80, 0.88, 0.96] });
    ramp(38.2, -10.0, 41.4, 4.0, 4.20, 7.40, 'z', -1, 'cyber_panel', 4.20);
    solid(32.0, 7.05, -20.0, 41.4, 7.40, -10.0, 'cyber_panel', { tint: [0.82, 0.90, 0.98] });
    solid(32.2, 0, -19.8, 33.2, 7.03, -18.8, 'obsidian');
    solid(40.2, 0, -19.8, 41.2, 7.03, -18.8, 'obsidian');
    breakable({ id: 'skyline_east_3f_glass', min: [32.0, 7.42, -20.14], max: [38.0, 9.0, -20.0], hp: 35, kind: 'glass' });

    // 外翼 2 座屋顶气流弹跳板（直接飞跃上 2F 停机坪/服务器夹层）
    jumpPad({
      id: 'skyline_pad_w',
      min: [-38.5, 0, -14.0], max: [-36.0, 0.45, -11.5],
      impulse: padImpulse([-37.25, 0.2, -12.75], [-33.0, 4.2, -4.5], 0.95),
      target: [-33.0, 4.2, -4.5],
      cooldown: 0.5,
      color: 0x26eeff,
    });
    jumpPad({
      id: 'skyline_pad_e',
      min: [36.0, 0, -14.0], max: [38.5, 0.45, -11.5],
      impulse: padImpulse([37.25, 0.2, -12.75], [33.0, 4.2, -4.5], 0.95),
      target: [33.0, 4.2, -4.5],
      cooldown: 0.5,
      color: 0xff3ee8,
    });

    // 赛博摩天楼群天际线与夜雨
    for (let i = 0; i < 28; i++) {
      const ang = (i / 28) * Math.PI * 2 + 0.12;
      const dist = 62 + (i % 3) * 18;
      const bx = Math.cos(ang) * dist, bz = Math.sin(ang) * dist;
      const bw = 9 + (i % 4) * 3.5, bd = 9 + ((i + 1) % 4) * 3.5;
      const bh = 28 + (i % 5) * 12;
      decor(bx - bw * 0.5, -24, bz - bd * 0.5, bx + bw * 0.5, bh, bz + bd * 0.5, 'obsidian', { ao: false, cull: false, noShadow: true });
      const stripMat = (i % 3 === 0) ? 'neon_cyan' : (i % 3 === 1) ? 'neon_magenta' : 'neon_amber';
      decor(bx - bw * 0.52, bh - 1.2, bz - bd * 0.52, bx + bw * 0.52, bh - 0.5, bz + bd * 0.52, stripMat, { ao: false, cull: false, noShadow: true });
    }
    wire(V(-32, 6.2, 10), V(32, 6.2, 10), 0.9);
    wire(V(-32, 6.2, -10), V(32, 6.2, -10), 0.9);
    addCyberRain({ count: 480, spread: 44, topY: 26, botY: -1 });

    // 出生点与战术元数据
    const spawns = { CT: [], T: [], DM: [] };
    for (let x = -12; x <= 12; x += 4) for (let z = -39; z <= -34; z += 2.5) spawns.CT.push(V(x, 0, z));
    for (let x = -12; x <= 12; x += 4) for (let z = 34; z <= 39; z += 2.5) spawns.T.push(V(x, 0, z));
    spawns.DM = [
      V(-32, 4.2, 4), V(32, 4.2, 4), V(0, 4.2, -2.5), V(0, 0, -10), V(0, 0, 12),
      V(28, 0, -20), V(-28, 0, -20), V(26, 0, 22), V(-26, 0, 22), V(0, -3.0, -18),
    ];

    const points = {
      ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
      mid: V(0, 0, 8), top_mid: V(0, 0, 20), ct_mid: V(0, 0, -28),
      a_site: V(28, 0, -20), b_site: V(-28, 0, -20),
      a_long: V(34, 0, 22), b_long: V(-34, 0, 22),
      skybridge: V(0, 4.2, -2.6), helipad_2f: V(-29, 4.2, 4), server_2f: V(29, 4.2, 4),
      helipad_3f: V(-28, 7.4, -12), flank_3f_w: V(-39.6, 7.4, -12), overlook_3f_e: V(36, 7.4, -15),
      vent_mid: V(0, -3.0, -18), vent_a: V(20, -3.0, -18), vent_b: V(-20, -3.0, -18),
    };
    const sites = {
      A: { min: [18, -32], max: [39, -12], center: V(28, 0, -20) },
      B: { min: [-39, -32], max: [-18, -12], center: V(-28, 0, -20) },
    };
    const buyZones = { CT: { min: [-16, -41], max: [16, -31] }, T: { min: [-16, 31], max: [16, 41] } };
    const holds = {
      A: [hold(33, 0, -29, 26, 0, -14), hold(22, 0, -28, 28, 0, -12), hold(29, 4.2, -5, 28, 0, -20), hold(36, 0, -16, 20, 0, -22)],
      B: [hold(-33, 0, -29, -26, 0, -14), hold(-22, 0, -28, -28, 0, -12), hold(-29, 4.2, -5, -28, 0, -20), hold(-36, 0, -16, -20, 0, -22)],
      mid: [hold(0, 0, -29, 0, 0, 10), hold(-8, 4.2, -2.6, 0, 0, 16)],
    };
    const routes = {
      A: [['a_long', 'server_2f', 'overlook_3f_e', 'a_site'], ['top_mid', 'mid', 'a_site'], ['vent_mid', 'vent_a', 'a_site']],
      B: [['b_long', 'helipad_2f', 'flank_3f_w', 'helipad_3f', 'b_site'], ['top_mid', 'mid', 'b_site'], ['vent_mid', 'vent_b', 'b_site']],
    };
    const callouts = [
      { name: 'CT 北指挥坪', x0: -18, x1: 18, z0: -42, z1: -30 },
      { name: 'T 南天轨站', x0: -18, x1: 18, z0: 30, z1: 42 },
      { name: 'A 数据甲板', x0: 18, x1: 42, z0: -34, z1: -10 },
      { name: 'B 货舱停机坪', x0: -42, x1: -18, z0: -34, z1: -10 },
      { name: '3F 楼顶停机坪', x0: -42, x1: -20, z0: -25, z1: -10 },
      { name: '3F 东观测台', x0: 32, x1: 42, z0: -21, z1: -10 },
      { name: '2F 玻璃天桥', x0: -20, x1: 20, z0: -4, z1: 4 },
      { name: '2F 西翼停机坪', x0: -40, x1: -20, z0: -10, z1: 16 },
      { name: '2F 东翼夹层', x0: 20, x1: 40, z0: -10, z1: 16 },
      { name: '1F 全息中庭', x0: -18, x1: 18, z0: -24, z1: 24 },
      { name: '地下维修管廊', x0: -26, x1: 26, z0: -20, z1: 26 },
    ];
    const radarFloors = [
      { id: 'B1', label: 'B1 地下维修管廊', minY: -5.0, maxY: -0.5, y: -3.0 },
      { id: '1F', label: '1F 全息中庭', minY: -0.5, maxY: 3.5, y: 0.0 },
      { id: '2F', label: '2F 玻璃天桥与翼台', minY: 3.5, maxY: 6.4, y: 4.2 },
      { id: '3F', label: '3F 楼顶停机坪', minY: 6.4, maxY: 12.0, y: 7.4 },
    ];
    const zombieHoldSpots = [
      { id: 'sky_zh_heli', name: '2F 西翼停机坪', pos: V(-29, 4.2, 4), look: V(-32, 5.4, 18), radius: 5.5, elevation: 4.2 },
      { id: 'sky_zh_srv', name: '2F 东翼服务器夹层', pos: V(29, 4.2, 4), look: V(32, 5.4, 18), radius: 5.5, elevation: 4.2 },
      { id: 'sky_zh_bridge', name: '2F 悬空玻璃天桥', pos: V(0, 4.2, -2.6), look: V(0, 5.4, 14), radius: 3.2, elevation: 4.2 },
      { id: 'sky_zh_a', name: 'A 数据高箱区', pos: V(34, 0, -28), look: V(24, 1.5, -16), radius: 4.0, elevation: 0 },
    ];
    const supplyDropSpots = [
      V(0, 0, 10), V(0, 4.2, 2.6), V(26, 0, -18), V(-26, 0, -18), V(29, 4.2, 6), V(-29, 4.2, 6),
    ];

    return {
      spawns, points, sites, buyZones, holds, routes, callouts, radarFloors,
      voidY: -9.5,
      fallY: -9.5,
      wingmanSite: 'A',
      wingmanSpawns: {
        CT: [V(14, 0, -35), V(18, 0, -36), V(24, 0, -36), V(10, 0, -35)],
        T: [V(28, 0, 34), V(32, 0, 34), V(18, 0, 34), V(24, 0, 30)],
      },
      wingmanBuyZones: { CT: { min: [4, -41], max: [32, -30] }, T: { min: [8, 28], max: [38, 41] } },
      zombieHoldSpots,
      supplyDropSpots,
      mvpStage: { pos: V(0, 4.2, -2.6), camPos: V(3.2, 5.8, 2.2), yaw: 0.6 },
      rangeAnchor: { pos: [0, 0, 26], yaw: 0 },
      rangeSpots: [[-4, 0, 8], [4, 0, 4], [-5, 0, -8], [5, 0, -12], [0, 4.2, -2.6], [8, 0, 12]],
      skipAutoFloor: true,
      skipAutoBuildings: true,
      skipSkyline: true,
      skipMountains: true,
    };
  });

  // ====================================================================
  //  MAP 2: biolab —— 深渊生化研究所（ABYSS BIOLAB）
  //  幽蓝冷却反应釜中枢 + 高空窄桥(人类击退守点神点) + 2F 玻璃观察笼 + 酸液深坑跳板
  // ====================================================================
  MapGen.registerMap({
    id: 'biolab',
    name: '深渊生化研究所',
    en: 'ABYSS BIOLAB · REACTOR',
    desc: '巨型幽蓝冷却反应釜、高空警戒断桥与二层可碎玻璃观察笼 · 生化守点与多层攻防旗舰图',
    weather: 'bio',
    accent: '#22c55e',
    isNew: true,
    modes: ['zombie', 'comp', 'tdm', 'ffa', 'armsrace'],
    shadowBounds: { l: -52, r: 52, t: 52, b: -52 },
    lighting: {
      el: 40, az: 165,
      exposure: 0.48, env: 0.34, sun: 1.45, sunColor: 0x8ce8ff,
      hemi: 0.32, hemiSky: 0x268ea8, hemiGround: 0x0e1c1a,
      turbidity: 4.5, rayleigh: 0.35, mie: 0.004,
      ground: [0.05, 0.11, 0.12],
      fogColor: [0.03, 0.08, 0.10], fogDensity: 0.0062,
      tintHi: [-0.010, 0.012, 0.016], tintLo: [-0.008, 0.010, 0.016],
    },
  }, (ctx) => {
    const { solid, decor, crate, barrel, container, ramp, lamp, V, hold, props, SP, jumpPad, ladder, breakable, addReactorCore } = ctx;

    // ---- 1F 外围实验环廊地板 (围绕中央反应釜酸液坑 x∈[-16,16], z∈[-16,16] 精准拼接) ----
    solid(-42, -0.4, -42, 42, 0, -16, 'lab_floor', { keepBottom: true, noShadow: true });
    solid(-42, -0.4, 16, 42, 0, 42, 'lab_floor', { keepBottom: true, noShadow: true });
    solid(-42, -0.4, -16, -16, 0, 16, 'lab_floor', { keepBottom: true, noShadow: true });
    solid(16, -0.4, -16, 42, 0, 16, 'lab_floor', { keepBottom: true, noShadow: true });

    // 外墙与封闭式高安全收容研究所顶棚桁架（营造深幽实验室压迫感与中央反应釜冷光焦距）
    solid(-44, -3.6, -44, 44, 10.8, -42, 'lab_wall', { tint: [0.78, 0.88, 0.94] });
    solid(-44, -3.6, 42, 44, 10.8, 44, 'lab_wall', { tint: [0.78, 0.88, 0.94] });
    solid(-44, -3.6, -42, -42, 10.8, 42, 'lab_wall', { tint: [0.78, 0.88, 0.94] });
    solid(42, -3.6, -42, 44, 10.8, 42, 'lab_wall', { tint: [0.78, 0.88, 0.94] });
    // 外墙结构立柱与幽蓝生物收容警示光带
    decor(-42, 3.85, -41.92, 42, 4.02, -41.82, 'neon_cyan', { ao: false, noShadow: true });
    decor(-42, 3.85, 41.82, 42, 4.02, 41.92, 'neon_cyan', { ao: false, noShadow: true });
    decor(-41.92, 3.85, -42, -41.82, 4.02, 42, 'neon_lime', { ao: false, noShadow: true });
    decor(41.82, 3.85, -42, 41.92, 4.02, 42, 'neon_lime', { ao: false, noShadow: true });
    for (const p of [-30, -18, 18, 30]) {
      decor(p - 0.65, 0, -42.0, p + 0.65, 10.4, -41.25, 'darkmetal', { ao: false });
      decor(p - 0.65, 0, 41.25, p + 0.65, 10.4, 42.0, 'darkmetal', { ao: false });
      decor(-42.0, 0, p - 0.65, -41.25, 10.4, p + 0.65, 'darkmetal', { ao: false });
      decor(41.25, 0, p - 0.65, 42.0, 10.4, p + 0.65, 'darkmetal', { ao: false });
    }
    // 封闭式外圈收容屋顶板（保留中央反应堆天窗井口 x∈[-16,16], z∈[-16,16]，形成戏剧性明暗反差）
    decor(-42, 10.2, -42, 42, 10.85, -16, 'darkmetal', { keepBottom: true, tint: [0.68, 0.78, 0.84] });
    decor(-42, 10.2, 16, 42, 10.85, 42, 'darkmetal', { keepBottom: true, tint: [0.68, 0.78, 0.84] });
    decor(-42, 10.2, -16, -16, 10.85, 16, 'darkmetal', { keepBottom: true, tint: [0.68, 0.78, 0.84] });
    decor(16, 10.2, -16, 42, 10.85, 16, 'darkmetal', { keepBottom: true, tint: [0.68, 0.78, 0.84] });
    // 中央反应堆天窗重型钢梁十字格栅 + 冷光条
    for (const gz of [-30, -16, -8, 0, 8, 16, 30]) {
      decor(-42, 9.35, gz - 0.45, 42, 10.2, gz + 0.45, 'darkmetal', { ao: false });
      if (Math.abs(gz) <= 16) decor(-16, 9.28, gz - 0.12, 16, 9.36, gz + 0.12, 'neon_cyan', { ao: false, noShadow: true });
      lamp(-24, 9.0, gz); lamp(0, 9.0, gz); lamp(24, 9.0, gz);
    }
    for (const gx of [-16, -8, 8, 16]) {
      decor(gx - 0.45, 9.35, -16, gx + 0.45, 10.2, 16, 'darkmetal', { ao: false });
    }

    // ---- 中央下沉反应釜酸液警示深坑 (y = -3.2) ----
    solid(-16.4, -3.6, -16.4, 16.4, -3.2, 16.4, 'acid', { noShadow: true });
    // 坑壁（-3.2 .. 0）
    solid(-16.4, -3.2, -16.4, 16.4, 0, -16.0, 'cyber_panel');
    solid(-16.4, -3.2, 16.0, 16.4, 0, 16.4, 'cyber_panel');
    solid(-16.4, -3.2, -16.0, -16.0, 0, 16.0, 'cyber_panel');
    solid(16.0, -3.2, -16.0, 16.4, 0, 16.0, 'cyber_panel');
    // 坑底安全维修十字栈道与中央反应堆基座 (y = -2.95)
    solid(-15.5, -3.2, -2.0, 15.5, -2.95, 2.0, 'cyber_panel');
    solid(-2.0, -3.2, -15.5, 2.0, -2.95, 15.5, 'cyber_panel');
    solid(-2.4, -3.2, -2.4, 2.4, 10.2, 2.4, 'darkmetal', { noVis: true }); // 反应釜实心碰撞核
    addReactorCore(0, -3.2, 10.2, 0, 2.65);

    // 酸液坑应急弹跳板（左右直飞回 1F 实验环廊）+ 南北逃生梯
    jumpPad({
      id: 'biolab_pit_pad_w',
      min: [-14.2, -2.95, -1.3], max: [-11.6, -2.5, 1.3],
      impulse: padImpulse([-12.9, -2.8, 0], [-19.5, 0.2, 0], 0.85),
      target: [-19.5, 0, 0],
      cooldown: 0.45,
      color: 0x24ff9e,
    });
    jumpPad({
      id: 'biolab_pit_pad_e',
      min: [11.6, -2.95, -1.3], max: [14.2, -2.5, 1.3],
      impulse: padImpulse([12.9, -2.8, 0], [19.5, 0.2, 0], 0.85),
      target: [19.5, 0, 0],
      cooldown: 0.45,
      color: 0x24ff9e,
    });
    ladder({ id: 'biolab_pit_lad_s', min: [-0.7, -2.95, 15.1], max: [0.7, 0.2, 15.95], normal: [0, -1] });
    ladder({ id: 'biolab_pit_lad_n', min: [-0.7, -2.95, -15.95], max: [0.7, 0.2, -15.1], normal: [0, 1] });

    // ---- 2F 高空警戒断桥（核心人类守点！窄梁环绕反应釜，击退母体直坠深坑） ----
    // 东西 2F 桥头平台 (y = 4.0)
    solid(-26, 3.65, -6.5, -16, 4.0, 6.5, 'cyber_panel', { tint: [0.84, 0.94, 0.98] });
    solid(16, 3.65, -6.5, 26, 4.0, 6.5, 'cyber_panel', { tint: [0.84, 0.94, 0.98] });
    // 南北双翼高空窄断桥 (宽度 2.3m，中段绕行核心，极佳火力守桥通道！)
    solid(-16, 3.7, -5.5, 16, 4.0, -3.2, 'cyber_panel', { tint: [0.76, 0.92, 1.0] });
    solid(-16, 3.7, 3.2, 16, 4.0, 5.5, 'cyber_panel', { tint: [0.76, 0.92, 1.0] });
    decor(-16, 4.0, -5.55, 16, 4.08, -5.45, 'neon_cyan', { ao: false, noShadow: true });
    decor(-16, 4.0, 5.45, 16, 4.08, 5.55, 'neon_cyan', { ao: false, noShadow: true });
    // 东西桥头上行长坡道 (z: 6.5..18.5, y: 0 -> 4.0)
    ramp(-24.5, 6.5, -19.5, 18.5, 0, 4.0, 'z', -1, 'cyber_panel', 0);
    ramp(19.5, 6.5, 24.5, 18.5, 0, 4.0, 'z', -1, 'cyber_panel', 0);
    // 桥头下方支撑立柱
    for (const px of [-25, -16.8, 16.8, 25]) for (const pz of [-6, 6]) solid(px - 0.45, 0, pz - 0.45, px + 0.45, 3.65, pz + 0.45, 'darkmetal');

    // ---- 2F 观察笼屋 (x: -12..12, z: -31..-20, y = 4.0) —— 4 块可击碎钢化玻璃观景窗 ----
    solid(-12, 3.65, -31, 12, 4.0, -20, 'cyber_panel', { tint: [0.84, 0.92, 0.98] });
    solid(-12, 7.1, -31, 12, 7.5, -20, 'darkmetal', { tint: [0.65, 0.74, 0.82] });
    // 观察笼左右墙与后墙入口（留中门 3.6m）
    solid(-12, 4.0, -31, -11.5, 7.1, -20, 'cyber_panel');
    solid(11.5, 4.0, -31, 12, 7.1, -20, 'cyber_panel');
    solid(-11.5, 4.0, -31, -1.8, 7.1, -30.5, 'cyber_panel');
    solid(1.8, 4.0, -31, 11.5, 7.1, -30.5, 'cyber_panel');
    // 面向反应堆大厅的 4 扇大型可击碎防爆玻璃窗（生化母体可抓破突入！）
    breakable({ id: 'biolab_obs_g1', min: [-11.2, 4.05, -20.2], max: [-5.8, 6.95, -20.0], hp: 65, kind: 'glass' });
    breakable({ id: 'biolab_obs_g2', min: [-5.4, 4.05, -20.2], max: [-0.2, 6.95, -20.0], hp: 65, kind: 'glass' });
    breakable({ id: 'biolab_obs_g3', min: [0.2, 4.05, -20.2], max: [5.4, 6.95, -20.0], hp: 65, kind: 'glass' });
    breakable({ id: 'biolab_obs_g4', min: [5.8, 4.05, -20.2], max: [11.2, 6.95, -20.0], hp: 65, kind: 'glass' });
    // 观察笼北侧上行坡道 (z: -40..-31, y: 0 -> 4.0) + 东西立柱攀爬梯
    ramp(-2.4, -40.0, 2.4, -31.0, 0, 4.0, 'z', 1, 'cyber_panel', 0);
    solid(-11.8, 0, -29.8, -10.8, 3.65, -28.8, 'darkmetal');
    solid(10.8, 0, -29.8, 11.8, 3.65, -28.8, 'darkmetal');
    solid(-11.8, 0, -21.2, -10.8, 3.65, -20.2, 'darkmetal');
    solid(10.8, 0, -21.2, 11.8, 3.65, -20.2, 'darkmetal');
    ladder({ id: 'biolab_obs_lad_w', min: [-12.85, 0, -26.2], max: [-12.0, 4.1, -24.8], normal: [-1, 0] });
    ladder({ id: 'biolab_obs_lad_e', min: [12.0, 0, -26.2], max: [12.85, 4.1, -24.8], normal: [1, 0] });

    // ---- 侧翼应急弹跳板（1F -> 2F 断桥翼台） ----
    jumpPad({
      id: 'biolab_pad_2f_w',
      min: [-28.5, 0, -14.5], max: [-26.0, 0.45, -12.0],
      impulse: padImpulse([-27.25, 0.2, -13.25], [-21.0, 4.0, -3.0], 0.95),
      target: [-21.0, 4.0, -3.0],
      cooldown: 0.45,
      color: 0x22e8ff,
    });
    jumpPad({
      id: 'biolab_pad_2f_e',
      min: [26.0, 0, -14.5], max: [28.5, 0.45, -12.0],
      impulse: padImpulse([27.25, 0.2, -13.25], [21.0, 4.0, -3.0], 0.95),
      target: [21.0, 4.0, -3.0],
      cooldown: 0.45,
      color: 0x22e8ff,
    });

    // ---- 东西侧翼通风暗道 + 4 道可破坏通风口百叶栅栏 ----
    // 西侧暗道 (x: -42..-37.5, z: -14..18)
    solid(-37.8, 0, -14, -37.2, 3.2, 18, 'cyber_panel');
    solid(-42, 3.2, -14, -37.2, 3.6, 18, 'darkmetal');
    breakable({ id: 'biolab_vent_w1', min: [-41.9, 0, -14.15], max: [-37.8, 2.5, -13.85], hp: 50, kind: 'vent' });
    breakable({ id: 'biolab_vent_w2', min: [-41.9, 0, 17.85], max: [-37.8, 2.5, 18.15], hp: 50, kind: 'vent' });
    // 东侧暗道 (x: 37.5..42, z: -14..18)
    solid(37.2, 0, -14, 37.8, 3.2, 18, 'cyber_panel');
    solid(37.2, 3.2, -14, 42, 3.6, 18, 'darkmetal');
    breakable({ id: 'biolab_vent_e1', min: [37.8, 0, -14.15], max: [41.9, 2.5, -13.85], hp: 50, kind: 'vent' });
    breakable({ id: 'biolab_vent_e2', min: [37.8, 0, 17.85], max: [41.9, 2.5, 18.15], hp: 50, kind: 'vent' });

    // ---- A 冷冻舱与 B 生化库掩体布置 ----
    container(29.5, -24.5, 33.5, -18.0, 2.7, [0.16, 0.56, 0.64]);
    crate(34.5, -11.5, 1.6, 0);
    crate(24.0, -24.0, 1.5, 0);
    barrel(27.0, -12.0, 0, [0.18, 0.65, 0.45]);
    if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -18, ry: -Math.PI / 2, s: 2.0 });

    container(-33.5, -24.5, -29.5, -18.0, 2.7, [0.68, 0.48, 0.14]);
    crate(-34.5, -11.5, 1.6, 0);
    crate(-24.0, -24.0, 1.5, 0);
    barrel(-27.0, -12.0, 0, [0.78, 0.34, 0.16]);
    if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -18, ry: Math.PI / 2, s: 2.0 });

    // 南半区实验掩体
    crate(-10.5, 24.0, 1.6, 0);
    crate(10.5, 24.0, 1.6, 0);
    solid(-3.5, 0, 25.0, 3.5, 1.5, 26.2, 'cyber_panel');

    const spawns = { CT: [], T: [], DM: [] };
    for (let x = -14; x <= -4; x += 3.2) for (let z = -40; z <= -35; z += 2.5) spawns.CT.push(V(x, 0, z));
    for (let x = 4; x <= 14; x += 3.2) for (let z = -40; z <= -35; z += 2.5) spawns.CT.push(V(x, 0, z));
    for (let x = -12; x <= 12; x += 4) for (let z = 34; z <= 39; z += 2.5) spawns.T.push(V(x, 0, z));
    spawns.DM = [
      V(-20, 4.0, 0), V(20, 4.0, 0), V(0, 4.0, -25), V(0, 4.0, -4.3), V(0, 4.0, 4.3),
      V(28, 0, -16), V(-28, 0, -16), V(28, 0, 22), V(-28, 0, 22), V(0, 0, 22),
    ];

    const points = {
      ct_spawn: V(8, 0, -37), t_spawn: V(0, 0, 36),
      mid: V(0, 4.0, -4.3), top_mid: V(0, 0, 21), ct_mid: V(0, 4.0, -25),
      a_site: V(28, 0, -16), b_site: V(-28, 0, -16),
      bridge_w: V(-20, 4.0, 0), bridge_e: V(20, 4.0, 0),
      obs_cage: V(0, 4.0, -25), pit_center: V(0, -2.95, 10),
      vent_w: V(-39.8, 0, 2), vent_e: V(39.8, 0, 2),
    };
    const sites = {
      A: { min: [21, -27], max: [39, -7], center: V(28, 0, -16) },
      B: { min: [-39, -27], max: [-21, -7], center: V(-28, 0, -16) },
    };
    const buyZones = { CT: { min: [-18, -41], max: [18, -32] }, T: { min: [-18, 31], max: [18, 41] } };
    const holds = {
      A: [hold(25, 0, -24, 30, 0, -6), hold(35, 0, -22, 24, 0, -10), hold(21, 4.0, -3, 28, 0, -16), hold(33, 0, -10, 26, 0, -22)],
      B: [hold(-25, 0, -24, -30, 0, -6), hold(-35, 0, -22, -24, 0, -10), hold(-21, 4.0, -3, -28, 0, -16), hold(-33, 0, -10, -26, 0, -22)],
      mid: [hold(0, 4.0, -24, 0, 4.0, 4), hold(-18, 4.0, -4.3, 18, 4.0, -4.3)],
    };
    const routes = {
      A: [['top_mid', 'bridge_e', 'a_site'], ['vent_e', 'a_site']],
      B: [['top_mid', 'bridge_w', 'b_site'], ['vent_w', 'b_site']],
    };
    const callouts = [
      { name: 'CT 隔离气闸', x0: -20, x1: 20, z0: -42, z1: -32 },
      { name: 'T 突破扇区', x0: -20, x1: 20, z0: 30, z1: 42 },
      { name: 'A 冷冻舱', x0: 20, x1: 42, z0: -28, z1: -6 },
      { name: 'B 生化储藏库', x0: -42, x1: -20, z0: -28, z1: -6 },
      { name: '2F 观察笼屋', x0: -13, x1: 13, z0: -32, z1: -19 },
      { name: '高空警戒断桥', x0: -18, x1: 18, z0: -6, z1: 6 },
      { name: '中央反应釜酸液坑', x0: -16, x1: 16, z0: -16, z1: 16 },
      { name: '西通风暗道', x0: -42, x1: -37, z0: -15, z1: 19 },
      { name: '东通风暗道', x0: 37, x1: 42, z0: -15, z1: 19 },
    ];
    const zombieHoldSpots = [
      { id: 'bio_zh_bridge_n', name: '反应堆北高空断桥', pos: V(0, 4.0, -4.3), look: V(18, 5.2, -4.3), radius: 2.2, elevation: 4.0 },
      { id: 'bio_zh_bridge_s', name: '反应堆南高空断桥', pos: V(0, 4.0, 4.3), look: V(-18, 5.2, 4.3), radius: 2.2, elevation: 4.0 },
      { id: 'bio_zh_obs', name: '2F 玻璃观察笼屋', pos: V(0, 4.0, -25.5), look: V(0, 4.8, -10), radius: 5.0, elevation: 4.0 },
      { id: 'bio_zh_deck_w', name: '2F 西桥头高台', pos: V(-21, 4.0, 0), look: V(-21, 5.0, 14), radius: 4.2, elevation: 4.0 },
      { id: 'bio_zh_deck_e', name: '2F 东桥头高台', pos: V(21, 4.0, 0), look: V(21, 5.0, 14), radius: 4.2, elevation: 4.0 },
    ];
    const supplyDropSpots = [
      V(-20, 4.0, 0), V(20, 4.0, 0), V(0, 4.0, -24), V(28, 0, -14), V(-28, 0, -14), V(0, 0, 22),
    ];

    return {
      spawns, points, sites, buyZones, holds, routes, callouts,
      wingmanSite: 'A',
      wingmanSpawns: {
        CT: [V(10, 0, -37), V(14, 0, -37), V(18, 0, -35), V(22, 0, -35)],
        T: [V(22, 0, 34), V(26, 0, 34), V(14, 0, 34), V(18, 0, 28)],
      },
      wingmanBuyZones: { CT: { min: [4, -41], max: [32, -31] }, T: { min: [6, 26], max: [36, 41] } },
      zombieHoldSpots,
      supplyDropSpots,
      mvpStage: { pos: V(0, 4.0, -4.3), camPos: V(3.4, 5.7, 0.8), yaw: 0.72 },
      rangeAnchor: { pos: [0, 0, 30], yaw: 0 },
      rangeSpots: [[-6, 0, 20], [6, 0, 18], [0, 4.0, 4.3], [-16, 4.0, 0], [16, 4.0, 0], [0, 4.0, -22]],
      skipAutoFloor: true,
      skipAutoBuildings: true,
      skipSkyline: true,
      skipMountains: true,
    };
  });

  // ====================================================================
  //  MAP 3: orbital —— 星环身法圣殿 2.0（ORBITAL SANCTUARY · 6 阶段 16 检查点）
  //  CS2 KZ/Surf + CF 跳跳乐旗舰赛道：
  //    Stage 1 (CP 0–2) 精密连跳廊：渐进 Bhop + 4.0m LongJump + 蹲跳光束门
  //    Stage 2 (CP 3–5) 螺旋登天塔：绕柱跳 + 梯子登塔与空中转梯 + 可碎玻璃冲刺桥
  //    Stage 3 (CP 6–9) 星环极速滑坡谷：3 段 S 型 48° 霓虹连环 Surf（全高位侧坡切入，零封端阻挡！）
  //    Stage 4 (CP 10–12) 量子陷阱矩阵：横/纵/升降移动平台 + 限时碎裂玻璃链 + 巡回红激光走廊
  //    Stage 5 (CP 13–14) 气流弹射空域：多段定向 JumpPad 绕塔空中加速飞跃
  //    Stage 6 (CP 15 / Finish) 火星穹顶王座：黄金胜利圣门俯瞰红色火星与双星环
  // ====================================================================
  MapGen.registerMap({
    id: 'orbital',
    name: '星环身法圣殿',
    en: 'ORBITAL SANCTUARY · KZ/SURF',
    desc: '火星轨道空间站 6 阶段 16 检查点全能赛道 · Bhop 蹲跳、绕柱转梯、3 连高速 Surf、移动平台/碎裂玻璃/红激光与火星终极圣坛',
    weather: 'space',
    accent: '#a855f7',
    isNew: true,
    modes: ['parkour'],
    shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
    lighting: {
      el: 32, az: 225,
      exposure: 0.50, env: 0.32, sun: 1.85, sunColor: 0xffd6b8,
      hemi: 0.44, hemiSky: 0x6280c8, hemiGround: 0x24192a,
      turbidity: 1.4, rayleigh: 0.14, mie: 0.001,
      ground: [0.04, 0.05, 0.10],
      fogColor: [0.025, 0.035, 0.075], fogDensity: 0.0015,
      tintHi: [0.006, 0.004, 0.012], tintLo: [-0.004, 0.002, 0.014],
    },
  }, (ctx) => {
    const {
      solid, decor, V, hold, surfPrism, jumpPad, ladder, breakable,
      movingPlatform, crumbleTile, hazardLaser, stageGate, speedRing, floorChevron,
      addOrbitalSky,
    } = ctx;

    addOrbitalSky();

    // 哑光深空钛石浮台原语（零刺眼反光 + 底部结构托架 + 清晰霓虹导引边线；skipTrim 避免相邻拼接台护边互穿）
    const plat = (x0, yTop, z0, x1, z1, trimMat = 'neon_cyan', thick = 0.72, skipTrim = null) => {
      solid(x0, yTop - thick, z0, x1, yTop, z1, 'orbital_deck', { keepBottom: true, tint: [0.88, 0.94, 1.0] });
      // 下沉暗钢底裙提升空间站体量感（顶面严格低于底板 20mm，杜绝共面闪烁）
      if (x1 - x0 >= 3.2 && z1 - z0 >= 3.2) {
        decor(x0 + 0.35, yTop - thick - 0.38, z0 + 0.35, x1 - 0.35, yTop - thick - 0.02, z1 - 0.35, 'orbital_wall', { keepBottom: true, ao: false, noShadow: true });
      }
      const st = skipTrim || {};
      // 四边独立外挂护边：零四角重叠、零与台面/立面/邻块共面（彻底根除 Z-fighting 贴图闪烁）
      if (!st.n) decor(x0 - 0.06, yTop - 0.09, z0 - 0.065, x1 + 0.06, yTop - 0.008, z0 - 0.012, trimMat, { ao: false, noShadow: true });
      if (!st.s) decor(x0 - 0.06, yTop - 0.09, z1 + 0.012, x1 + 0.06, yTop - 0.008, z1 + 0.065, trimMat, { ao: false, noShadow: true });
      if (!st.w) decor(x0 - 0.065, yTop - 0.09, z0 - 0.010, x0 - 0.012, yTop - 0.008, z1 + 0.010, trimMat, { ao: false, noShadow: true });
      if (!st.e) decor(x1 + 0.012, yTop - 0.09, z0 - 0.010, x1 + 0.065, yTop - 0.008, z1 + 0.010, trimMat, { ao: false, noShadow: true });
    };

    // 空间站垂直能量塔柱（装饰地标，增强纵深参照与空中转向视觉定位）
    const pylon = (x, y0, y1, z, trimMat = 'neon_cyan', r = 0.95) => {
      decor(x - r, y0, z - r, x + r, y1, z + r, 'orbital_wall', { ao: false, noShadow: true });
      for (let yy = y0 + 2.5; yy < y1 - 1.0; yy += 4.5) {
        decor(x - r - 0.06, yy, z - r - 0.06, x + r + 0.06, yy + 0.16, z + r + 0.06, trimMat, { ao: false, noShadow: true });
      }
    };

    // 环绕空间站主体框架地标塔（绝不阻挡任何赛道或飞行轨迹）
    pylon(-11.5, -14, 16, 39.5, 'neon_cyan', 1.1);
    pylon(11.5, -14, 16, 39.5, 'neon_cyan', 1.1);
    pylon(40.0, -8, 22, 13.0, 'neon_magenta', 1.2);
    pylon(-46.0, -8, 18, 2.0, 'neon_cyan', 1.2);
    pylon(14.5, 4, 28, -42.5, 'neon_amber', 1.15);
    pylon(-8.5, 8, 29, -42.5, 'neon_amber', 1.15);
    pylon(-28.0, 10, 34, -5.5, 'neon_gold', 1.2);

    // ==================================================================
    //  STAGE 1 (CP 0–2) · 精密连跳廊（渐进 Bhop + 4.0m LongJump + 蹲跳门）
    // ==================================================================
    // CP 1 起跑圣台 (x: -6.5..6.5, z: 35.5..43.5, y = 0.0)
    plat(-6.5, 0, 35.5, 6.5, 43.5, 'neon_cyan', 0.85);
    // 起跑台两侧护翼桁架与起始阶段拱门（底面抬离甲板 20mm、外缘缩进 20mm、顶灯条分离 20mm，零共面 Z-fighting）
    solid(-6.48, 0.02, 36.2, -5.90, 1.35, 43.0, 'orbital_wall');
    solid(5.90, 0.02, 36.2, 6.48, 1.35, 43.0, 'orbital_wall');
    decor(-6.52, 1.37, 36.2, -5.86, 1.45, 43.0, 'neon_cyan', { ao: false, noShadow: true });
    decor(5.86, 1.37, 36.2, 6.52, 1.45, 43.0, 'neon_cyan', { ao: false, noShadow: true });
    stageGate({ pos: [0, 0, 35.9], yaw: 0, width: 6.4, height: 4.2, color: 0x22e8ff, stageNum: 1 });
    floorChevron({ x: 0, y: 0, z: 37.5, yaw: 0, width: 2.2, length: 3.6, color: 0x22e8ff });

    // 3 块渐进错位 Bhop 浮台（间距 2.8m -> 3.2m -> 3.6m，微升 +0.25m）
    plat(-2.4, 0.25, 29.7, 2.4, 32.7, 'neon_cyan', 0.65);
    plat(-0.6, 0.50, 23.5, 4.0, 26.5, 'neon_lime', 0.65);
    plat(-4.0, 0.75, 16.9, 0.6, 19.9, 'neon_lime', 0.65);

    // CP 2 加速长跳台 (z: 10.0..14.0, y = 1.0) —— 前方 4.0m LongJump 沟壑触发 LJ 测距！
    plat(-4.5, 1.0, 10.0, 4.5, 14.0, 'neon_lime', 0.72);
    floorChevron({ x: 0, y: 1.0, z: 11.4, yaw: 0, width: 2.0, length: 2.6, color: 0x45ff8a });

    // LongJump 着陆 + 蹲跳光束门长廊 (z: -6.5..6.0, x: -4.2..4.2, y = 1.0)
    plat(-4.2, 1.0, -6.5, 4.2, 6.0, 'neon_amber', 0.72);
    // 门 1：CS2 经典蹲跳门 (门槛 +0.62m，顶梁底 +2.20m -> 净空 1.58m；各构件严格保持 >=20mm 间隙杜绝共面闪烁)
    solid(-3.73, 1.02, 1.9, 3.73, 1.62, 2.7, 'orbital_wall');
    decor(-3.72, 1.64, 1.92, 3.72, 1.70, 2.68, 'neon_amber', { ao: false, noShadow: true });
    solid(-4.18, 3.20, 1.7, 4.18, 3.85, 2.9, 'orbital_wall');
    decor(-3.72, 3.12, 1.74, 3.72, 3.18, 2.86, 'neon_crimson', { ao: false, noShadow: true });
    solid(-4.18, 1.02, 1.7, -3.75, 3.18, 2.9, 'orbital_wall');
    solid(3.75, 1.02, 1.7, 4.18, 3.18, 2.9, 'orbital_wall');
    // 门 2：低梁蹲滑门 (梁底 +1.58m -> 站立 1.83m 阻挡，蹲/滑铲 1.37m 顺畅钻过)
    solid(-4.18, 2.58, -2.7, 4.18, 3.35, -1.7, 'orbital_wall');
    decor(-3.72, 2.50, -2.66, 3.72, 2.56, -1.74, 'neon_amber', { ao: false, noShadow: true });
    solid(-4.18, 1.02, -2.7, -3.75, 2.56, -1.7, 'orbital_wall');
    solid(3.75, 1.02, -2.7, 4.18, 2.56, -1.7, 'orbital_wall');

    // CP 3 蹲跳出口与 Stage 2 转向台 (x: -4.5..4.5, z: -12.0..-6.5, y = 1.4)
    plat(-4.5, 1.4, -12.0, 4.5, -6.5, 'neon_cyan', 0.75);
    stageGate({ pos: [4.2, 1.4, -9.25], yaw: -Math.PI / 2, width: 4.8, height: 3.8, color: 0x38e8ff, stageNum: 2 });
    floorChevron({ x: 2.2, y: 1.4, z: -9.25, yaw: -Math.PI / 2, width: 1.8, length: 3.0, color: 0x38e8ff });

    // ==================================================================
    //  STAGE 2 (CP 3–5) · 螺旋登天塔（KZ 绕柱跳 + 垂直攀梯转跳 + 可碎玻璃桥）
    // ==================================================================
    // 绕柱起跳板 (gap 2.8m from x=4.5 -> x=7.3)
    plat(7.3, 1.8, -11.9, 10.7, -6.6, 'neon_cyan', 0.65);
    // 绕柱跳阻挡柱（位于两板中心 z∈[-10.8,-7.8]，从南北任意一侧优雅绕柱空中转向落地！）
    solid(11.6, 1.0, -10.8, 13.6, 7.2, -7.8, 'orbital_wall', { tint: [0.85, 0.9, 1.0] });
    decor(11.55, 2.2, -10.85, 13.65, 2.34, -7.75, 'neon_amber', { ao: false, noShadow: true });
    decor(11.55, 5.2, -10.85, 13.65, 5.34, -7.75, 'neon_cyan', { ao: false, noShadow: true });

    // CP 4 绕柱着陆与起攀台 (x: 14.6..22.5, z: -12.2..-6.2, y = 2.2)
    plat(14.6, 2.2, -12.2, 22.5, -6.2, 'neon_cyan', 0.72);
    floorChevron({ x: 19.6, y: 2.2, z: -9.2, yaw: -Math.PI / 2, width: 1.6, length: 2.8, color: 0xffb830 });

    // 攀爬塔 1：实心立墙 (顶面 y=6.50 严格低于 7.20 顶板底面 6.52，彻底杜绝顶面地板共面闪烁！) + 西面攀爬梯 1
    solid(22.5, 2.2, -11.2, 25.5, 6.50, -7.2, 'orbital_wall');
    plat(22.5, 7.2, -12.0, 29.0, -6.4, 'neon_cyan', 0.68);
    ladder({ id: 'orbital_lad_1', min: [21.75, 2.2, -9.9], max: [22.55, 7.35, -8.5], normal: [-1, 0] });
    floorChevron({ x: 25.5, y: 7.2, z: -7.8, yaw: Math.PI, width: 1.6, length: 2.4, color: 0xffb830 });

    // 攀爬塔 2A + 2B：KZ 经典梯子转跳（塔柱顶面均严格低于顶板底面 20mm，彻底消除地板 Z-fighting）
    solid(23.8, 6.2, -3.2, 27.2, 10.13, -0.2, 'orbital_wall');
    plat(23.6, 10.6, -3.2, 27.4, 0.0, 'neon_amber', 0.45);
    ladder({ id: 'orbital_lad_2a', min: [24.8, 7.2, -4.0], max: [26.2, 10.75, -3.15], normal: [0, -1] });

    solid(28.4, 8.2, -3.4, 31.6, 11.46, 0.2, 'orbital_wall');
    ladder({ id: 'orbital_lad_2b', min: [27.6, 8.6, -2.4], max: [28.45, 12.35, -1.0], normal: [-1, 0] });

    // CP 5 云端玻璃桥入口 (x: 28.4..36.4, z: -4.4..3.6, y = 12.2；跳过南边内接护边)
    plat(28.4, 12.2, -4.4, 36.4, 3.58, 'neon_magenta', 0.72, { s: true });
    floorChevron({ x: 32.4, y: 12.2, z: 1.6, yaw: Math.PI, width: 1.8, length: 3.0, color: 0xff4ce8 });

    // 可击碎钢化玻璃冲刺长桥 (x: 30.2..34.6, z: 3.60..21.98, y = 12.2；跳过南北内接护边)
    plat(30.2, 12.2, 3.60, 34.6, 21.98, 'neon_magenta', 0.58, { n: true, s: true });
    breakable({ id: 'orbital_glass_1', min: [30.3, 12.22, 9.2], max: [34.5, 15.0, 9.4], hp: 20, kind: 'glass' });
    breakable({ id: 'orbital_glass_2', min: [30.3, 12.22, 16.4], max: [34.5, 15.0, 16.6], hp: 20, kind: 'glass' });

    // CP 6 玻璃桥终点台 (x: 28.4..36.4, z: 22.0..29.5, y = 12.2；跳过北边内接护边)
    plat(28.4, 12.2, 22.00, 36.4, 29.5, 'neon_cyan', 0.72, { n: true });
    floorChevron({ x: 30.2, y: 12.2, z: 25.7, yaw: Math.PI / 2, width: 1.8, length: 2.8, color: 0x22e8ff });

    // ==================================================================
    //  STAGE 3 (CP 6–9) · 星环极速滑坡谷（3 连高速 48° Surf，全高位侧坡切入！）
    //  严格保证：每座跃入平台 deckY >= peakY + 1.0m 且光箭对准斜坡侧翼，彻底杜绝端面撞墙！
    // ==================================================================
    // CP 7 · 1号滑坡高位跃入台 (x: 17.5..25.8, z: 22.2..29.2, y = 12.2)
    plat(17.5, 12.2, 22.2, 25.8, 29.2, 'neon_cyan', 0.75);
    stageGate({ pos: [17.9, 12.2, 25.7], yaw: Math.PI / 2, width: 5.8, height: 4.0, color: 0x22e8ff, stageNum: 3 });
    // 光箭对准 +Z 斜翼 (z = 26.8 > 脊线 25.0)
    floorChevron({ x: 19.6, y: 12.2, z: 26.8, yaw: Math.PI / 2, width: 1.8, length: 3.2, color: 0x22e8ff });

    // Surf 1：沿 -X 滑翔 21.8m (peakY = 11.2 <= deckY 12.2 - 1.0m，坡角 48.2°，ny = 0.667)
    surfPrism({
      id: 'orbital_surf_1',
      min: [-5.0, 7.4, 21.6],
      max: [16.8, 11.2, 28.4],
      slopeAxis: 'z',
      wedge: 'double',
      color: 0x10243a,
      emissive: 0x1cf0ff,
    });
    speedRing({ pos: [9.0, 10.7, 27.3], yaw: Math.PI / 2, radius: 2.0, color: 0x22e8ff });
    speedRing({ pos: [-1.0, 10.3, 27.3], yaw: Math.PI / 2, radius: 2.0, color: 0x22e8ff });

    // CP 8 · 2号滑坡换边跃入台 (x: -15.5..-7.2, z: 21.0..29.6, y = 10.4)
    plat(-15.5, 10.4, 21.0, -7.2, 29.6, 'neon_magenta', 0.75);
    // 光箭微偏北对准 Surf 2 的 +Z 斜翼 (z = 21.8 > 脊线 20.0)
    floorChevron({ x: -13.4, y: 10.4, z: 22.0, yaw: Math.PI / 2, width: 1.8, length: 3.2, color: 0xff4ce8 });

    // Surf 2：S 型微错位沿 -X 滑翔 20.0m (peakY = 9.4 <= deckY 10.4 - 1.0m，坡角 48.2°，ny = 0.667)
    surfPrism({
      id: 'orbital_surf_2',
      min: [-36.5, 5.6, 16.6],
      max: [-16.5, 9.4, 23.4],
      slopeAxis: 'z',
      wedge: 'double',
      color: 0x26123a,
      emissive: 0xff3be6,
    });
    speedRing({ pos: [-22.5, 8.9, 22.3], yaw: Math.PI / 2, radius: 2.0, color: 0xff4ce8 });
    speedRing({ pos: [-32.5, 8.5, 22.3], yaw: Math.PI / 2, radius: 2.0, color: 0xff4ce8 });

    // CP 9 · 3号主翼回转跃入台 (x: -43.5..-37.2, z: 15.0..24.0, y = 8.8)
    plat(-43.5, 8.8, 15.0, -37.2, 24.0, 'neon_amber', 0.75);
    // 光箭对准 Surf 3 的 +X 东翼斜坡 (x = -38.1 > 脊线 -39.9)，直面火星北向狂飙！
    floorChevron({ x: -38.1, y: 8.8, z: 17.0, yaw: 0, width: 1.8, length: 3.2, color: 0xffb830 });

    // Surf 3：27m 北向火星观景主滑坡 (peakY = 7.8 <= deckY 8.8 - 1.0m，坡角 48.8°，ny = 0.658)
    surfPrism({
      id: 'orbital_surf_3',
      min: [-43.4, 3.8, -13.0],
      max: [-36.4, 7.8, 14.0],
      slopeAxis: 'x',
      wedge: 'double',
      color: 0x16243e,
      emissive: 0xffb830,
    });
    speedRing({ pos: [-37.3, 7.2, 6.5], yaw: 0, radius: 2.1, color: 0xffb830 });
    speedRing({ pos: [-37.3, 6.9, -2.5], yaw: 0, radius: 2.1, color: 0x22e8ff });
    speedRing({ pos: [-37.3, 6.6, -10.5], yaw: 0, radius: 2.1, color: 0x22e8ff });

    // CP 10 · 滑翔着陆台与 Stage 4 入口 (x: -43.5..-34.5, z: -22.5..-14.5, y = 7.2)
    plat(-43.5, 7.2, -22.5, -34.5, -14.5, 'neon_cyan', 0.78);
    stageGate({ pos: [-34.9, 7.2, -18.5], yaw: -Math.PI / 2, width: 5.4, height: 4.0, color: 0xa855f7, stageNum: 4 });
    floorChevron({ x: -36.8, y: 7.2, z: -18.5, yaw: -Math.PI / 2, width: 1.8, length: 3.0, color: 0xa855f7 });

    // ==================================================================
    //  STAGE 4 (CP 10–12) · 量子陷阱矩阵（CF 跳跳乐：移动平台 + 碎裂玻璃 + 红激光）
    // ==================================================================
    // 3 座移动悬浮平台（横移 + 纵移 + 垂直升降电梯）
    movingPlatform({
      id: 'orbital_mp_1',
      size: [4.2, 0.5, 4.2],
      startPos: [-30.0, 7.0, -21.5],
      endPos: [-30.0, 7.0, -15.5],
      speed: 1.15,
      phase: 0,
      color: 0x22e8ff,
    });
    movingPlatform({
      id: 'orbital_mp_2',
      size: [4.2, 0.5, 4.2],
      startPos: [-24.5, 7.3, -18.5],
      endPos: [-19.5, 7.3, -18.5],
      speed: 1.05,
      phase: 1.2,
      color: 0xa855f7,
    });
    movingPlatform({
      id: 'orbital_mp_3',
      size: [4.2, 0.5, 4.2],
      startPos: [-14.0, 7.3, -18.5],
      endPos: [-14.0, 10.35, -18.5],
      speed: 1.0,
      phase: 0.4,
      color: 0xf59e0b,
    });

    // CP 11 · 限时碎裂玻璃阵入口 (x: -10.0..-3.5, z: -22.0..-15.0, y = 10.6)
    plat(-10.0, 10.6, -22.0, -3.5, -15.0, 'neon_amber', 0.72);
    floorChevron({ x: -5.2, y: 10.6, z: -18.5, yaw: -Math.PI / 2, width: 1.8, length: 2.6, color: 0xffa830 });

    // 4 块定时碎裂玻璃浮砖 (踩踏 0.85s 后碎裂，2.8s 自动重生)
    crumbleTile({ id: 'orbital_crumble_1', min: [-1.4, 10.32, -20.1], max: [1.6, 10.60, -16.9], delay: 0.85, respawn: 2.8 });
    crumbleTile({ id: 'orbital_crumble_2', min: [2.6, 10.32, -19.1], max: [5.6, 10.60, -15.9], delay: 0.85, respawn: 2.8 });
    crumbleTile({ id: 'orbital_crumble_3', min: [6.6, 10.32, -21.1], max: [9.6, 10.60, -17.9], delay: 0.85, respawn: 2.8 });
    crumbleTile({ id: 'orbital_crumble_4', min: [10.6, 10.32, -20.1], max: [13.6, 10.60, -16.9], delay: 0.85, respawn: 2.8 });

    // CP 12 · 激光走廊入口 (x: 15.4..21.48, z: -22.0..-15.0, y = 10.6；跳过东侧内接护边)
    plat(15.4, 10.6, -22.0, 21.48, -15.0, 'neon_crimson', 0.72, { e: true });
    floorChevron({ x: 19.6, y: 10.6, z: -18.5, yaw: -Math.PI / 2, width: 1.8, length: 2.6, color: 0xff3858 });

    // 巡回危险红激光长廊 (x: 21.50..38.48, z: -21.0..-16.0, y = 10.6；跳过东西内接护边)
    plat(21.50, 10.6, -21.0, 38.48, -16.0, 'neon_crimson', 0.72, { w: true, e: true });
    // 两侧激光骨架肋框（柱顶 13.98 严格低于顶梁底 14.00，零共面重叠）
    for (const lx of [22.5, 27.5, 32.5, 37.5]) {
      decor(lx - 0.18, 10.62, -21.25, lx + 0.18, 13.98, -20.92, 'orbital_wall', { ao: false });
      decor(lx - 0.18, 10.62, -16.08, lx + 0.18, 13.98, -15.75, 'orbital_wall', { ao: false });
      decor(lx - 0.18, 14.00, -21.25, lx + 0.18, 14.30, -15.75, 'orbital_wall', { ao: false });
    }
    // 激光 1：上下巡回（跳跃 / 钻行节奏）
    hazardLaser({
      id: 'orbital_laser_1',
      p0: [25.0, 11.75, -21.0], p1: [25.0, 11.75, -16.0],
      moveAxis: [0, 1, 0], moveRange: 0.72, speed: 1.75, phase: 0, radius: 0.14,
    });
    // 激光 2：中段高位蹲行激光 (+1.62m，站立必中、按 C 蹲过无伤！)
    hazardLaser({
      id: 'orbital_laser_2',
      p0: [30.0, 12.22, -21.0], p1: [30.0, 12.22, -16.0],
      moveAxis: [0, 0, 0], moveRange: 0, speed: 0, phase: 0, radius: 0.12,
    });
    // 激光 3：低位水平扫掠（精准跳越）
    hazardLaser({
      id: 'orbital_laser_3',
      p0: [34.5, 11.02, -21.0], p1: [34.5, 11.02, -16.0],
      moveAxis: [1, 0, 0], moveRange: 1.8, speed: 2.0, phase: 1.0, radius: 0.14,
    });

    // CP 13 · 矩阵出口与 Stage 5 弹射起跳台 (x: 38.50..44.5, z: -22.5..-14.5, y = 10.6；跳过西侧内接护边)
    plat(38.50, 10.6, -22.5, 44.5, -14.5, 'neon_cyan', 0.75, { w: true });
    stageGate({ pos: [41.5, 10.6, -22.1], yaw: 0, width: 4.8, height: 4.0, color: 0x22e8ff, stageNum: 5 });

    // ==================================================================
    //  STAGE 5 (CP 13–14) · 气流弹射空域（多段高空 JumpPad 穿环飞跃）
    // ==================================================================
    jumpPad({
      id: 'orbital_pad_1',
      min: [40.1, 10.6, -22.3], max: [42.9, 11.05, -19.7],
      impulse: padImpulse([41.5, 10.75, -21.0], [25.5, 15.2, -35.2], 1.35),
      target: [25.5, 15.2, -35.2],
      cooldown: 0.4,
      color: 0x22f2ff,
    });
    speedRing({ pos: [33.5, 15.6, -28.1], yaw: Math.PI * 0.25, radius: 2.4, color: 0x22e8ff });

    // 高空中继浮岛 A (x: 21.5..29.5, z: -39.0..-31.5, y = 15.2)
    plat(21.5, 15.2, -39.0, 29.5, -31.5, 'neon_cyan', 0.72);
    jumpPad({
      id: 'orbital_pad_2',
      min: [21.7, 15.2, -36.5], max: [24.3, 15.65, -33.9],
      impulse: padImpulse([23.0, 15.35, -35.2], [6.0, 18.8, -35.8], 1.40),
      target: [6.0, 18.8, -35.8],
      cooldown: 0.4,
      color: 0x38e8ff,
    });
    speedRing({ pos: [14.5, 19.8, -35.5], yaw: Math.PI / 2, radius: 2.4, color: 0x38e8ff });

    // CP 14 · 反应塔跃迁台 (x: 1.5..10.5, z: -40.0..-31.5, y = 18.8)
    plat(1.5, 18.8, -40.0, 10.5, -31.5, 'neon_amber', 0.75);
    jumpPad({
      id: 'orbital_pad_3',
      min: [1.8, 18.8, -37.1], max: [4.4, 19.25, -34.5],
      impulse: padImpulse([3.1, 18.95, -35.8], [-17.0, 21.8, -35.5], 1.42),
      target: [-17.0, 21.8, -35.5],
      cooldown: 0.4,
      color: 0xffb830,
    });
    speedRing({ pos: [-7.0, 23.0, -35.6], yaw: Math.PI / 2, radius: 2.4, color: 0xffb830 });

    // CP 15 · 终极天门跳台 (x: -21.0..-13.0, z: -39.0..-32.0, y = 21.8)
    plat(-21.0, 21.8, -39.0, -13.0, -32.0, 'neon_gold', 0.78);
    floorChevron({ x: -17.0, y: 21.8, z: -34.2, yaw: Math.PI, width: 1.8, length: 2.4, color: 0xffd238 });
    jumpPad({
      id: 'orbital_pad_finale',
      min: [-18.4, 21.8, -34.5], max: [-15.6, 22.25, -32.1],
      impulse: padImpulse([-17.0, 21.95, -33.3], [-17.0, 24.8, -6.5], 1.52),
      target: [-17.0, 24.8, -6.5],
      cooldown: 0.45,
      color: 0xffd238,
    });
    speedRing({ pos: [-17.0, 27.6, -24.0], yaw: 0, radius: 2.8, color: 0xffd238 });
    speedRing({ pos: [-17.0, 27.4, -14.5], yaw: 0, radius: 2.6, color: 0xffd238 });

    // ==================================================================
    //  STAGE 6 (CP 15 / Finish) · 火星穹顶王座（俯瞰火星与双星环）
    // ==================================================================
    plat(-23.5, 24.8, -11.5, -10.5, 0.5, 'neon_gold', 0.95);
    stageGate({ pos: [-17.0, 24.8, -5.5], yaw: 0, width: 7.6, height: 5.4, color: 0xffd238, stageNum: 6 });
    for (const sx of [-22.6, -11.4]) {
      solid(sx - 0.45, 24.82, -10.6, sx + 0.45, 30.20, -9.7, 'obsidian');
      decor(sx - 0.52, 30.22, -10.68, sx + 0.52, 30.55, -9.62, 'neon_gold', { ao: false, noShadow: true });
    }

    // ---- 16 个有序跑酷检查点（parkour.js 为唯一检查点光环持有者，消除双光环重叠！） ----
    const parkourCheckpoints = [
      { id: 'cp_1',  index: 0,  stage: 1, stageTotal: 6, stageName: '精密连跳廊',   name: '轨道起跑台',     pos: V(0, 0, 40.0),      yaw: 0,            box: { min: [-6.5, -0.5, 35.5], max: [6.5, 4.0, 43.5] } },
      { id: 'cp_2',  index: 1,  stage: 1, stageTotal: 6, stageName: '精密连跳廊',   name: '加速长跳台',     pos: V(0, 1.0, 12.0),    yaw: 0,            box: { min: [-4.5, 0.5, 10.0], max: [4.5, 5.0, 14.0] } },
      { id: 'cp_3',  index: 2,  stage: 1, stageTotal: 6, stageName: '精密连跳廊',   name: '蹲跳出口台',     pos: V(0, 1.4, -9.25),   yaw: -Math.PI / 2, box: { min: [-4.5, 0.9, -12.0], max: [4.5, 5.4, -6.5] } },
      { id: 'cp_4',  index: 3,  stage: 2, stageTotal: 6, stageName: '螺旋登天塔',   name: '绕柱起攀台',     pos: V(18.5, 2.2, -9.2), yaw: -Math.PI / 2, box: { min: [14.6, 1.7, -12.2], max: [22.5, 6.2, -6.2] } },
      { id: 'cp_5',  index: 4,  stage: 2, stageTotal: 6, stageName: '螺旋登天塔',   name: '云端玻桥入口',   pos: V(32.4, 12.2, -0.4), yaw: Math.PI,     box: { min: [28.4, 11.7, -4.4], max: [36.4, 16.2, 3.6] } },
      { id: 'cp_6',  index: 5,  stage: 2, stageTotal: 6, stageName: '螺旋登天塔',   name: '玻桥终点台',     pos: V(32.4, 12.2, 25.8), yaw: Math.PI / 2, box: { min: [28.4, 11.7, 22.0], max: [36.4, 16.2, 29.5] } },
      { id: 'cp_7',  index: 6,  stage: 3, stageTotal: 6, stageName: '星环极速滑坡谷', name: '1号滑坡跃入台', pos: V(22.0, 12.2, 26.8), yaw: Math.PI / 2, box: { min: [17.5, 11.7, 22.2], max: [25.8, 16.2, 29.2] } },
      { id: 'cp_8',  index: 7,  stage: 3, stageTotal: 6, stageName: '星环极速滑坡谷', name: '2号滑坡换边台', pos: V(-11.0, 10.4, 25.3), yaw: Math.PI / 2, box: { min: [-15.5, 9.9, 21.0], max: [-7.2, 14.4, 29.6] } },
      { id: 'cp_9',  index: 8,  stage: 3, stageTotal: 6, stageName: '星环极速滑坡谷', name: '3号主翼跃入台', pos: V(-38.1, 8.8, 18.8), yaw: 0,           box: { min: [-43.5, 8.3, 15.0], max: [-37.2, 12.8, 24.0] } },
      { id: 'cp_10', index: 9,  stage: 3, stageTotal: 6, stageName: '星环极速滑坡谷', name: '滑翔着陆台',   pos: V(-39.0, 7.2, -18.5), yaw: -Math.PI / 2, box: { min: [-43.5, 6.7, -22.5], max: [-34.5, 11.2, -14.5] } },
      { id: 'cp_11', index: 10, stage: 4, stageTotal: 6, stageName: '量子陷阱矩阵', name: '碎冰玻璃阵入口', pos: V(-6.8, 10.6, -18.5), yaw: -Math.PI / 2, box: { min: [-10.0, 10.1, -22.0], max: [-3.5, 14.6, -15.0] } },
      { id: 'cp_12', index: 11, stage: 4, stageTotal: 6, stageName: '量子陷阱矩阵', name: '激光走廊入口',   pos: V(18.4, 10.6, -18.5), yaw: -Math.PI / 2, box: { min: [15.4, 10.1, -22.0], max: [21.5, 14.6, -15.0] } },
      { id: 'cp_13', index: 12, stage: 4, stageTotal: 6, stageName: '量子陷阱矩阵', name: '矩阵出口弹射台', pos: V(41.5, 10.6, -18.5), yaw: 0,           box: { min: [38.5, 10.1, -22.5], max: [44.5, 14.6, -14.5] } },
      { id: 'cp_14', index: 13, stage: 5, stageTotal: 6, stageName: '气流弹射空域', name: '反应塔跃迁台',   pos: V(6.0, 18.8, -35.8), yaw: Math.PI / 2, box: { min: [1.5, 18.3, -40.0], max: [10.5, 22.8, -31.5] } },
      { id: 'cp_15', index: 14, stage: 5, stageTotal: 6, stageName: '气流弹射空域', name: '终极天门跳台',   pos: V(-17.0, 21.8, -35.5), yaw: Math.PI,   box: { min: [-21.0, 21.3, -39.0], max: [-13.0, 25.8, -32.0] } },
      { id: 'cp_16', index: 15, stage: 6, stageTotal: 6, stageName: '火星穹顶王座', name: '极速终点圣坛',   pos: V(-17.0, 24.8, -5.5), yaw: Math.PI / 4, box: { min: [-23.5, 24.3, -11.5], max: [-10.5, 30.5, 0.5] }, isFinish: true },
    ];

    const spawns = {
      CT: [V(0, 0, 40.0), V(-2.5, 0, 40.5), V(2.5, 0, 40.5), V(0, 0, 41.5)],
      T: [V(-39.0, 7.2, -18.5), V(-6.8, 10.6, -18.5), V(18.4, 10.6, -18.5), V(-17.0, 24.8, -5.5)],
      DM: parkourCheckpoints.map((cp) => cp.pos.clone()),
    };
    const points = {
      ct_spawn: V(0, 0, 40.0), t_spawn: V(-39.0, 7.2, -18.5),
      mid: V(0, 1.0, 12.0),
      finish: V(-17.0, 24.8, -5.5),
    };
    // 跑酷专属图：移除伪 A/B 炸弹包点标记，避免雷达出现误导性包点图标
    const sites = {};
    const buyZones = { CT: { min: [-6.5, 35.5], max: [6.5, 43.5] }, T: { min: [-43.5, -22.5], max: [-34.5, -14.5] } };
    const holds = {
      A: [hold(0, 0, 40.0, 0, 1, 12), hold(-3, 0, 39, 0, 1, 20)],
      B: [hold(-39, 7.2, -18.5, -10, 10.6, -18.5), hold(18.4, 10.6, -18.5, 41.5, 10.6, -18.5)],
      mid: [hold(0, 1.0, 12.0, 0, 0, 40)],
    };
    const routes = { A: [['t_spawn', 'mid', 'ct_spawn']], B: [['ct_spawn', 'mid', 't_spawn']] };
    const callouts = parkourCheckpoints.map((cp) => ({
      name: `${cp.stageName} · ${cp.name}`,
      x0: cp.box.min[0], x1: cp.box.max[0], z0: cp.box.min[2], z1: cp.box.max[2],
    }));

    return {
      spawns, points, sites, buyZones, holds, routes, callouts,
      parkourCheckpoints,
      wingmanSite: 'A',
      wingmanSpawns: { CT: spawns.CT.slice(0, 4), T: spawns.T.slice(0, 4) },
      zombieHoldSpots: [
        { id: 'orb_zh_fin', name: '火星穹顶王座', pos: V(-17.0, 24.8, -5.5), look: V(-17.0, 22, -35.5), radius: 5.0, elevation: 24.8 },
        { id: 'orb_zh_cp5', name: '螺旋登天塔顶', pos: V(32.4, 12.2, -0.4), look: V(32.4, 12.2, 22), radius: 4.0, elevation: 12.2 },
      ],
      supplyDropSpots: [V(0, 1.0, 12.0), V(-39.0, 7.2, -18.5), V(18.4, 10.6, -18.5)],
      mvpStage: { pos: V(-17.0, 24.8, -5.5), camPos: V(-13.2, 26.6, -1.8), yaw: 0.78 },
      rangeAnchor: { pos: [0, 0, 41.0], yaw: 0 },
      rangeSpots: [[-2, 0.25, 31.2], [2, 0.5, 25.0], [-2, 0.75, 18.4], [-2, 1.0, 12.0], [2, 1.0, 12.0], [0, 0, 36.5]],
      voidY: -12,
      skipAutoFloor: true,
      skipAutoBuildings: true,
      skipSkyline: true,
      skipMountains: true,
    };
  });

  // ====================================================================
  //  MAP 4: citadel —— 黑曜角斗场（OBSIDIAN CITADEL）
  //  对称双层黑曜石阶擂台 + 中央高耸窄桥 + 四角气流跳台 + 可碎屏障
  // ====================================================================
  MapGen.registerMap({
    id: 'citadel',
    name: '黑曜角斗场',
    en: 'OBSIDIAN CITADEL · ARENA',
    desc: '对称双层黑曜金纹角斗场 · 中央独木桥、四角气流跳台与可碎战术屏障，刀锋竞技与快节奏刚枪圣地',
    weather: 'embers',
    accent: '#f43f5e',
    isNew: true,
    modes: ['knife_arena', 'wingman', 'tdm', 'ffa', 'armsrace', 'comp', 'retake'],
    shadowBounds: { l: -46, r: 46, t: 46, b: -46 },
    lighting: {
      el: 26, az: 245,
      exposure: 0.58, env: 0.45, sun: 2.95, sunColor: 0xffc680,
      hemi: 0.30, hemiSky: 0x6274a8, hemiGround: 0x3b241c,
      turbidity: 5.5, rayleigh: 1.6, mie: 0.006,
      ground: [0.16, 0.12, 0.14],
      fogColor: [0.14, 0.10, 0.14], fogDensity: 0.0032,
      tintHi: [0.018, 0.008, -0.006], tintLo: [0.008, -0.004, 0.014],
    },
  }, (ctx) => {
    const { solid, decor, crate, barrel, ramp, lamp, V, hold, props, SP, jumpPad, ladder, breakable } = ctx;

    // ---- 主黑曜石角斗场地板 (x: -34..34, z: -34..34) ----
    solid(-34, -0.5, -34, 34, 0, 34, 'obsidian', { keepBottom: true, noShadow: true });
    // 中央金色角斗纹路
    decor(-14, 0.01, -0.15, 14, 0.03, 0.15, 'neon_gold', { ao: false, noShadow: true });
    decor(-0.15, 0.01, -14, 0.15, 0.03, 14, 'neon_gold', { ao: false, noShadow: true });

    // 外围双阶黑曜角斗场巨墙 + 鎏金压顶
    solid(-36, -0.5, -36, 36, 7.5, -34, 'obsidian', { tint: [0.85, 0.82, 0.9] });
    solid(-36, -0.5, 34, 36, 7.5, 36, 'obsidian', { tint: [0.85, 0.82, 0.9] });
    solid(-36, -0.5, -34, -34, 7.5, 34, 'obsidian', { tint: [0.85, 0.82, 0.9] });
    solid(34, -0.5, -34, 36, 7.5, 34, 'obsidian', { tint: [0.85, 0.82, 0.9] });
    decor(-34, 7.35, -34.15, 34, 7.55, -33.9, 'neon_gold', { ao: false, noShadow: true });
    decor(-34, 7.35, 33.9, 34, 7.55, 34.15, 'neon_gold', { ao: false, noShadow: true });
    decor(-34.15, 7.35, -34, -33.9, 7.55, 34, 'neon_crimson', { ao: false, noShadow: true });
    decor(33.9, 7.35, -34, 34.15, 7.55, 34, 'neon_crimson', { ao: false, noShadow: true });

    // 4 根中央角斗场对称石柱（带暖金光带）
    for (const px of [-9.5, 9.5]) for (const pz of [-11.5, 11.5]) {
      solid(px - 1.3, 0, pz - 1.3, px + 1.3, 4.8, pz + 1.3, 'obsidian', { tint: [0.95, 0.9, 0.88] });
      decor(px - 1.36, 3.6, pz - 1.36, px + 1.36, 3.76, pz + 1.36, 'neon_gold', { ao: false, noShadow: true });
      lamp(px, 5.2, pz);
    }

    // 4 块可击碎中路视野玻璃屏障（打碎立刻拉开对枪与飞刀通道）
    breakable({ id: 'citadel_glass_nw', min: [-16.0, 0, -11.65], max: [-10.9, 2.7, -11.35], hp: 35, kind: 'glass' });
    breakable({ id: 'citadel_glass_ne', min: [10.9, 0, -11.65], max: [16.0, 2.7, -11.35], hp: 35, kind: 'glass' });
    breakable({ id: 'citadel_glass_sw', min: [-16.0, 0, 11.35], max: [-10.9, 2.7, 11.65], hp: 35, kind: 'glass' });
    breakable({ id: 'citadel_glass_se', min: [10.9, 0, 11.35], max: [16.0, 2.7, 11.65], hp: 35, kind: 'glass' });

    // CT/T 出生双翼对称护柱（中路敞开 10m 黄金视野通道，出生直望中央决斗桥，消除面壁遮挡！）
    for (const sz of [-23.0, 23.0]) {
      for (const sx of [-8.2, 8.2]) {
        solid(sx - 2.6, 0, sz - 0.55, sx + 2.6, 2.25, sz + 0.55, 'obsidian', { tint: [0.92, 0.88, 0.96] });
        decor(sx - 2.65, 2.2, sz - 0.6, sx + 2.65, 2.34, sz + 0.6, 'neon_gold', { ao: false, noShadow: true });
      }
      // 中央入口双侧鎏金装饰柱头
      for (const px of [-5.2, 5.2]) {
        solid(px - 0.45, 0, sz - 0.65, px + 0.45, 3.4, sz + 0.65, 'obsidian');
        decor(px - 0.5, 3.32, sz - 0.7, px + 0.5, 3.48, sz + 0.7, 'neon_gold', { ao: false, noShadow: true });
      }
    }

    // ---- 2F 东西对称黑曜看台走廊 (y = 3.6) + 4 条对称斜坡 + 2 条中路快攀梯 ----
    solid(-34, 3.25, -16, -18, 3.6, 16, 'obsidian', { tint: [0.9, 0.88, 0.96] });
    solid(18, 3.25, -16, 34, 3.6, 16, 'obsidian', { tint: [0.9, 0.88, 0.96] });
    // 2F 下方支撑拱柱
    for (const sx of [-18.7, 18.7]) for (const sz of [-15, -6, 6, 15]) {
      solid(sx - 0.55, 0, sz - 0.55, sx + 0.55, 3.25, sz + 0.55, 'darkmetal');
    }
    // 4 条对称斜坡连接 1F <-> 2F 看台
    ramp(-32.5, -25.5, -27.5, -16.0, 0, 3.6, 'z', 1, 'obsidian', 0);
    ramp(-32.5, 16.0, -27.5, 25.5, 0, 3.6, 'z', -1, 'obsidian', 0);
    ramp(27.5, -25.5, 32.5, -16.0, 0, 3.6, 'z', 1, 'obsidian', 0);
    ramp(27.5, 16.0, 32.5, 25.5, 0, 3.6, 'z', -1, 'obsidian', 0);
    // 2 条中路快攀梯（直上东西 2F 桥头）
    ladder({ id: 'citadel_lad_w', min: [-18.0, 0, -4.8], max: [-17.15, 3.7, -3.4], normal: [1, 0] });
    ladder({ id: 'citadel_lad_e', min: [17.15, 0, 3.4], max: [18.0, 3.7, 4.8], normal: [-1, 0] });

    // ---- 中央高耸独木决斗桥 (x: -18..18, z: -2.2..2.2, y = 3.6) ----
    solid(-18, 3.25, -2.2, 18, 3.6, 2.2, 'obsidian', { tint: [1.0, 0.95, 0.92] });
    decor(-18, 3.58, -2.25, 18, 3.68, -2.15, 'neon_gold', { ao: false, noShadow: true });
    decor(-18, 3.58, 2.15, 18, 3.68, 2.25, 'neon_gold', { ao: false, noShadow: true });

    // ---- 四角对称高能气流跳台（瞬间飞跃上 2F 看台！） ----
    const cornerPads = [
      { id: 'citadel_pad_nw', from: [-23.0, 0, -28.0], to: [-23.0, 3.6, -13.0], col: 0xffb838 },
      { id: 'citadel_pad_ne', from: [23.0, 0, -28.0], to: [23.0, 3.6, -13.0], col: 0xffb838 },
      { id: 'citadel_pad_sw', from: [-23.0, 0, 28.0], to: [-23.0, 3.6, 13.0], col: 0xff3b68 },
      { id: 'citadel_pad_se', from: [23.0, 0, 28.0], to: [23.0, 3.6, 13.0], col: 0xff3b68 },
    ];
    for (const cp of cornerPads) {
      jumpPad({
        id: cp.id,
        min: [cp.from[0] - 1.35, 0, cp.from[2] - 1.35],
        max: [cp.from[0] + 1.35, 0.45, cp.from[2] + 1.35],
        impulse: padImpulse([cp.from[0], 0.2, cp.from[2]], cp.to, 0.95),
        target: cp.to,
        cooldown: 0.45,
        color: cp.col,
      });
    }

    // 战术掩体与包点标识
    crate(25.5, 0, 1.5, 0);
    crate(-25.5, 0, 1.5, 0);
    crate(25.5, -7.0, 1.4, 3.6);
    crate(-25.5, 7.0, 1.4, 3.6);
    barrel(0, -14.5, 0, [0.76, 0.22, 0.18]);
    barrel(0, 14.5, 0, [0.76, 0.22, 0.18]);
    if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 33.92, y: 1.8, z: 0, ry: -Math.PI / 2, s: 1.9 });
    if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -33.92, y: 1.8, z: 0, ry: Math.PI / 2, s: 1.9 });

    // 外围远景黑曜巨碑（增强史诗角斗场剪影）
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + 0.18;
      const dist = 54 + (i % 2) * 14;
      const bx = Math.cos(a) * dist, bz = Math.sin(a) * dist;
      decor(bx - 3.2, -10, bz - 3.2, bx + 3.2, 18 + (i % 3) * 8, bz + 3.2, 'obsidian', { ao: false, cull: false, noShadow: true });
      decor(bx - 3.3, 17 + (i % 3) * 8, bz - 3.3, bx + 3.3, 17.6 + (i % 3) * 8, bz + 3.3, 'neon_gold', { ao: false, cull: false, noShadow: true });
    }

    const spawns = { CT: [], T: [], DM: [] };
    for (let x = -12; x <= 12; x += 4) for (let z = -31.5; z <= -26.5; z += 2.5) spawns.CT.push(V(x, 0, z));
    for (let x = -12; x <= 12; x += 4) for (let z = 26.5; z <= 31.5; z += 2.5) spawns.T.push(V(x, 0, z));
    spawns.DM = [
      V(0, 0, 0), V(0, 3.6, 0), V(-24, 3.6, 0), V(24, 3.6, 0),
      V(26, 0, 0), V(-26, 0, 0), V(0, 0, -18), V(0, 0, 18),
      V(-15, 0, -20), V(15, 0, 20),
    ];

    const points = {
      ct_spawn: V(0, 0, -29), t_spawn: V(0, 0, 29),
      mid: V(0, 0, 0), bridge: V(0, 3.6, 0),
      a_site: V(26, 0, 0), b_site: V(-26, 0, 0),
      gallery_e: V(25, 3.6, 0), gallery_w: V(-25, 3.6, 0),
    };
    const sites = {
      A: { min: [20, -10], max: [33, 10], center: V(26, 0, 0) },
      B: { min: [-33, -10], max: [-20, 10], center: V(-26, 0, 0) },
    };
    const buyZones = { CT: { min: [-16, -33], max: [16, -24] }, T: { min: [-16, 24], max: [16, 33] } };
    const holds = {
      A: [hold(28, 0, -7, 24, 0, 8), hold(22, 0, 6, 26, 0, -8), hold(24, 3.6, -4, 0, 3.6, 0), hold(30, 0, 4, 16, 0, 0)],
      B: [hold(-28, 0, -7, -24, 0, 8), hold(-22, 0, 6, -26, 0, -8), hold(-24, 3.6, 4, 0, 3.6, 0), hold(-30, 0, 4, -16, 0, 0)],
      mid: [hold(0, 3.6, 0, 0, 0, 18), hold(0, 0, -16, 0, 0, 16)],
    };
    const routes = {
      A: [['t_spawn', 'gallery_e', 'a_site'], ['t_spawn', 'mid', 'a_site']],
      B: [['t_spawn', 'gallery_w', 'b_site'], ['t_spawn', 'mid', 'b_site']],
    };
    const callouts = [
      { name: 'CT 北角斗门', x0: -18, x1: 18, z0: -34, z1: -23 },
      { name: 'T 南角斗门', x0: -18, x1: 18, z0: 23, z1: 34 },
      { name: '中央独木决斗桥', x0: -18, x1: 18, z0: -3, z1: 3 },
      { name: '中央角斗坑', x0: -18, x1: 18, z0: -22, z1: 22 },
      { name: 'A 东看台与拱廊', x0: 18, x1: 34, z0: -16, z1: 16 },
      { name: 'B 西看台与拱廊', x0: -34, x1: -18, z0: -16, z1: 16 },
    ];
    const zombieHoldSpots = [
      { id: 'cit_zh_bridge', name: '中央高空独木桥', pos: V(0, 3.6, 0), look: V(18, 4.8, 0), radius: 2.2, elevation: 3.6 },
      { id: 'cit_zh_e', name: '2F 东黑曜看台', pos: V(25, 3.6, 0), look: V(0, 4.6, 0), radius: 5.0, elevation: 3.6 },
      { id: 'cit_zh_w', name: '2F 西黑曜看台', pos: V(-25, 3.6, 0), look: V(0, 4.6, 0), radius: 5.0, elevation: 3.6 },
    ];
    const supplyDropSpots = [V(0, 3.6, 0), V(0, 0, 0), V(25, 3.6, 0), V(-25, 3.6, 0), V(26, 0, 0), V(-26, 0, 0)];

    return {
      spawns, points, sites, buyZones, holds, routes, callouts,
      wingmanSite: 'A',
      wingmanSpawns: {
        CT: [V(8, 0, -29), V(12, 0, -29), V(16, 0, -28), V(4, 0, -29)],
        T: [V(8, 0, 29), V(12, 0, 29), V(16, 0, 28), V(4, 0, 29)],
      },
      wingmanBuyZones: { CT: { min: [0, -33], max: [26, -24] }, T: { min: [0, 24], max: [26, 33] } },
      zombieHoldSpots,
      supplyDropSpots,
      mvpStage: { pos: V(0, 3.6, 0), camPos: V(3.0, 5.2, 4.2), yaw: 0.55 },
      rangeAnchor: { pos: [0, 0, 20], yaw: 0 },
      rangeSpots: [[-5, 0, 6], [5, 0, 2], [0, 3.6, 0], [-6, 0, -8], [6, 0, -12], [0, 0, -18]],
      skipAutoFloor: true,
      skipAutoBuildings: true,
      skipSkyline: true,
      skipMountains: true,
    };
  });

  // ====================================================================
  //  MAP 5 (10th Map): iwanna —— 异星坑爹塔（I WANNA 3D · 7 阶 16 检查点 · 零文字提示）
  //  二段跳 + 近距顺序存档手枪 + 隐藏三轴暗刺 + 飞天/坠落/侧袭苹果 + 假平台/隐形砖
  //  + 真假/会躲避 SAVE 水晶 + 天降压块 + 巨型摆锤锯 + 传送带 + 突发弹簧板 + 节奏闪烁台 + 低重力力场
  // ====================================================================
  MapGen.registerMap({
    id: 'iwanna',
    name: '异星坑爹塔',
    en: 'I WANNA 3D',
    desc: '7 阶段 16 检查点硬核无提示 3D I Wanna 整蛊塔',
    weather: 'space',
    accent: '#ff3b5c',
    isNew: true,
    isIwanna: true,
    modes: ['parkour'],
    shadowBounds: { l: -58, r: 58, t: 58, b: -58 },
    lighting: {
      el: 30, az: 220,
      exposure: 0.52, env: 0.34, sun: 1.9, sunColor: 0xffd0c0,
      hemi: 0.44, hemiSky: 0x7084d8, hemiGround: 0x2c1424,
      turbidity: 1.4, rayleigh: 0.14, mie: 0.001,
      ground: [0.05, 0.04, 0.10],
      fogColor: [0.03, 0.03, 0.08], fogDensity: 0.0015,
      tintHi: [0.012, 0.002, 0.012], tintLo: [-0.002, 0.002, 0.016],
    },
  }, (ctx) => {
    const {
      solid, decor, V, hold, surfPrism, jumpPad, ladder,
      movingPlatform, crumbleTile, hazardLaser, stageGate, speedRing,
      spikeTrap, trollProjectile, fakeBlock, saveCrystal,
      crusher, pendulumSaw, conveyor, springTrap, vanishBlock, gravityZone,
      addOrbitalSky,
    } = ctx;

    addOrbitalSky();

    // 严格防 Z-fighting 外挂护边浮台（零四角重叠、零与台面/侧墙共面闪烁）
    const plat = (x0, yTop, z0, x1, z1, trimMat = 'neon_cyan', thick = 0.68) => {
      solid(x0, yTop - thick, z0, x1, yTop, z1, 'orbital_deck', { keepBottom: true, tint: [0.88, 0.92, 1.0] });
      decor(x0 - 0.06, yTop - 0.09, z0 - 0.065, x1 + 0.06, yTop - 0.008, z0 - 0.012, trimMat, { ao: false, noShadow: true });
      decor(x0 - 0.06, yTop - 0.09, z1 + 0.012, x1 + 0.06, yTop - 0.008, z1 + 0.065, trimMat, { ao: false, noShadow: true });
      decor(x0 - 0.065, yTop - 0.09, z0 - 0.010, x0 - 0.012, yTop - 0.008, z1 + 0.010, trimMat, { ao: false, noShadow: true });
      decor(x1 + 0.012, yTop - 0.09, z0 - 0.010, x1 + 0.065, yTop - 0.008, z1 + 0.010, trimMat, { ao: false, noShadow: true });
    };

    // ==================================================================
    //  STAGE 1 (CP 0–2) · 幽灵桥 + 飞天苹果 + 隐形顶头砖 + 边缘暗刺 + 天降压块
    // ==================================================================
    plat(-6.0, 0, 34.0, 6.0, 42.0, 'neon_lime', 0.8);
    stageGate({ pos: [0, 0, 34.4], yaw: 0, width: 5.6, height: 3.8, color: 0x22ff88, stageNum: 1 });
    saveCrystal({ id: 'iw_save_0', pos: [4.2, 1.3, 36.2], cpIndex: 0, fake: false });

    // 中央幽灵假桥 + 左右真窄桥
    fakeBlock({ id: 'iw_phantom_1', kind: 'phantom', min: [-2.6, -0.68, 25.5], max: [2.6, 0.0, 31.5] });
    plat(-5.4, 0.2, 26.5, -3.2, 31.2, 'neon_cyan', 0.6);
    plat(3.2, 0.2, 26.5, 5.4, 31.2, 'neon_cyan', 0.6);

    // 双侧窄桥起跳路径上的飞天苹果 + 落点隐形顶头砖（严防中路无效摆设）
    trollProjectile({
      id: 'iw_apple_1', kind: 'apple',
      startPos: [-4.3, -2.0, 24.4], vel: [0, 16.5, 0], radius: 0.60, maxDist: 22,
      triggerMin: [-5.8, -0.5, 23.2], triggerMax: [-2.8, 4.5, 26.2],
    });
    trollProjectile({
      id: 'iw_apple_1r', kind: 'apple',
      startPos: [4.3, -2.0, 24.4], vel: [0, 16.5, 0], radius: 0.60, maxDist: 22,
      triggerMin: [2.8, -0.5, 23.2], triggerMax: [5.8, 4.5, 26.2],
    });
    fakeBlock({ id: 'iw_invis_bonk1', kind: 'invisible', min: [-5.2, 2.35, 21.4], max: [-3.0, 3.05, 22.4] });
    fakeBlock({ id: 'iw_invis_bonk1r', kind: 'invisible', min: [3.0, 2.35, 21.4], max: [5.2, 3.05, 22.4] });

    // CP 1 (z: 15.5..21.5, y = 0.6)
    plat(-5.0, 0.6, 15.5, 5.0, 21.5, 'neon_cyan', 0.7);
    saveCrystal({ id: 'iw_save_1', pos: [-3.6, 1.95, 18.2], cpIndex: 1, fake: false });

    // 暗刺 + 横扫全桥苹果 + 满宽突发天降压块
    plat(-3.2, 1.0, 4.5, 3.2, 12.5, 'neon_amber', 0.68);
    crusher({
      id: 'iw_crusher_1',
      min: [-3.1, 5.0, 9.8], max: [3.1, 6.2, 11.8],
      dropDist: 3.68, slamSpeed: 23, retractSpeed: 4.5, holdTime: 0.4,
      triggerMin: [-3.2, 0.8, 9.4], triggerMax: [3.2, 4.5, 12.2],
    });
    spikeTrap({
      id: 'iw_spike_1',
      min: [-2.9, 1.0, 4.7], max: [2.9, 1.04, 6.1],
      triggerMin: [-3.2, 0.8, 4.5], triggerMax: [3.2, 3.2, 7.2],
      dir: [0, 1, 0], rise: 0.95,
    });
    trollProjectile({
      id: 'iw_apple_2', kind: 'apple',
      startPos: [-5.6, 2.0, 7.8], vel: [16.5, 0, 0], radius: 0.62, maxDist: 16,
      triggerMin: [-3.2, 0.8, 7.2], triggerMax: [3.2, 3.8, 9.2],
    });

    // CP 2 (z: -5.5..1.0, y = 1.4)
    plat(-5.0, 1.4, -5.5, 5.0, 1.0, 'neon_cyan', 0.72);
    saveCrystal({ id: 'iw_save_2', pos: [0, 2.75, -4.4], cpIndex: 2, fake: false });
    stageGate({ pos: [4.6, 1.4, -2.2], yaw: -Math.PI / 2, width: 4.8, height: 3.6, color: 0xff3b5c, stageNum: 2 });

    // ==================================================================
    //  STAGE 2 (CP 3–5) · 碎裂玻璃 + 假存档/闪避真存档 + 传送带冲刺暗刺 + 侧墙暗刺
    // ==================================================================
    crumbleTile({ id: 'iw_crumble_1', min: [7.2, 1.32, -3.8], max: [10.2, 1.60, -0.6], delay: 0.85, respawn: 2.6 });
    crumbleTile({ id: 'iw_crumble_2', min: [11.4, 1.62, -3.8], max: [14.4, 1.90, -0.6], delay: 0.85, respawn: 2.6 });
    crumbleTile({ id: 'iw_crumble_3', min: [15.6, 1.92, -3.8], max: [18.6, 2.20, -0.6], delay: 0.85, respawn: 2.6 });
    trollProjectile({
      id: 'iw_apple_3', kind: 'apple',
      startPos: [13.4, 2.75, -8.4], vel: [0, 0, 16.0], radius: 0.60, maxDist: 16,
      triggerMin: [10.6, 1.2, -4.2], triggerMax: [14.4, 4.5, -0.2],
    });

    // CP 3 假存档大厅 (x: 20.6..28.3, z: -6.5..2.0, y = 2.6；走入不存档！) + 侧翼真存档高台 (z: 3.8..7.2, y = 3.8)
    plat(20.6, 2.6, -6.5, 28.3, 2.0, 'neon_magenta', 0.72);
    saveCrystal({ id: 'iw_fakesave_1', pos: [25.6, 3.9, -2.2], cpIndex: 3, fake: true });
    plat(22.0, 3.8, 3.8, 26.8, 7.2, 'neon_lime', 0.6);
    // 经典整蛊：第一次近距射真 SAVE 水晶，它会横向躲开 1.8m！第二枪才激活 CP 3
    saveCrystal({ id: 'iw_realsave_3', pos: [23.6, 5.15, 5.4], dodgeOffset: [1.8, 0.15, 0], cpIndex: 3, fake: false });

    // 高速正向传送带 + 双连暗刺 + 贯穿桥宽的侧墙水平暗刺（传送带严格分段避开地刺底板，零共面交叉闪烁）
    plat(28.7, 2.8, -4.2, 38.0, -0.2, 'neon_crimson', 0.68);
    conveyor({ id: 'iw_conv_1a', min: [28.9, 2.75, -3.8], max: [30.45, 2.8, -0.6], vel: [5.2, 0, 0] });
    conveyor({ id: 'iw_conv_1b', min: [32.05, 2.75, -3.8], max: [34.85, 2.8, -0.6], vel: [5.2, 0, 0] });
    conveyor({ id: 'iw_conv_1c', min: [36.45, 2.75, -3.8], max: [37.8, 2.8, -0.6], vel: [5.2, 0, 0] });
    // 北侧立墙 + 水平向南弹出 2.55m 贯穿中线的侧墙暗刺
    solid(32.0, 2.82, -4.75, 34.4, 5.4, -4.25, 'orbital_wall');
    spikeTrap({
      id: 'iw_wallspike_1',
      min: [32.3, 3.0, -4.22], max: [34.1, 4.5, -4.16],
      triggerMin: [31.6, 2.6, -4.2], triggerMax: [34.4, 5.0, -0.2],
      dir: [0, 0, 1], rise: 2.55, delay: 0.02,
    });
    spikeTrap({
      id: 'iw_spike_2',
      min: [30.6, 2.8, -4.0], max: [31.9, 2.84, -0.4],
      triggerMin: [30.0, 2.5, -4.2], triggerMax: [32.4, 5.0, -0.2],
      dir: [0, 1, 0], rise: 0.9, delay: 0.06,
    });
    spikeTrap({
      id: 'iw_spike_3',
      min: [35.0, 2.8, -4.0], max: [36.3, 2.84, -0.4],
      triggerMin: [34.4, 2.5, -4.2], triggerMax: [36.8, 5.0, -0.2],
      dir: [0, 1, 0], rise: 0.9, delay: 0.06,
    });

    // CP 4 (x: 38.4..44.4, z: -5.5..1.5, y = 3.6)
    plat(38.4, 3.6, -5.5, 44.4, 1.5, 'neon_cyan', 0.72);
    saveCrystal({ id: 'iw_save_4', pos: [42.8, 4.95, -2.0], cpIndex: 4, fake: false });
    stageGate({ pos: [41.4, 3.6, 1.2], yaw: Math.PI, width: 4.8, height: 3.6, color: 0x38e8ff, stageNum: 3 });

    // ==================================================================
    //  STAGE 3 (CP 5–7) · 节奏闪烁平台 + 巨型摆锤锯齿 + 突发弹簧板陷阱
    // ==================================================================
    // 交替节奏闪烁平台（周期 3.0s，A/B 错相 0.5，双边切换留 0.30s 安全重叠窗口）
    vanishBlock({ id: 'iw_van_1', min: [39.6, 3.5, 3.4], max: [43.2, 3.9, 6.4], period: 3.0, duty: 0.60, phase: 0.0, color: 0x38e8ff });
    vanishBlock({ id: 'iw_van_2', min: [39.6, 4.0, 7.6], max: [43.2, 4.4, 10.6], period: 3.0, duty: 0.60, phase: 0.5, color: 0xf59e0b });
    vanishBlock({ id: 'iw_van_3', min: [39.6, 4.5, 11.8], max: [43.2, 4.9, 14.8], period: 3.0, duty: 0.60, phase: 0.0, color: 0x38e8ff });

    // CP 5 (x: 38.0..44.6, z: 16.4..22.4, y = 5.2)
    plat(38.0, 5.2, 16.4, 44.6, 22.4, 'neon_amber', 0.72);
    saveCrystal({ id: 'iw_save_5', pos: [39.4, 6.55, 19.4], cpIndex: 5, fake: false });

    // 巨型双摆锤锯齿窄桥 + 整蛊弹簧板（一个朝天顶暗刺弹飞，一个侧方高抛）
    plat(39.4, 5.4, 23.6, 43.2, 37.8, 'neon_crimson', 0.68);
    pendulumSaw({ id: 'iw_psaw_1', pivot: [41.3, 10.6, 27.4], armLen: 4.1, plane: 'x', maxAngle: 0.92, speed: 2.05, phase: 0.0, radius: 0.85 });
    pendulumSaw({ id: 'iw_psaw_2', pivot: [41.3, 10.6, 33.4], armLen: 4.1, plane: 'x', maxAngle: 0.92, speed: 2.05, phase: 2.4, radius: 0.85 });
    // 桥尾整蛊弹簧板 + 悬空顶刺（中路一脚弹进顶刺，两侧走过去或跳起躲过！）
    springTrap({ id: 'iw_spring_troll', min: [40.4, 5.4, 35.6], max: [42.2, 5.55, 37.2], impulse: [0, 12.2, 0], cooldown: 0.35 });
    solid(39.8, 9.0, 35.2, 42.8, 9.5, 37.6, 'orbital_wall');
    spikeTrap({
      id: 'iw_ceilspike_1',
      min: [40.0, 8.94, 35.4], max: [42.6, 8.99, 37.4],
      triggerMin: [39.6, 5.2, 35.0], triggerMax: [43.0, 9.0, 37.8],
      dir: [0, -1, 0], rise: 0.9, delay: 0.02,
    });

    // CP 6 (x: 37.6..44.8, z: 39.2..45.2, y = 5.6)
    plat(37.6, 5.6, 39.2, 44.8, 45.2, 'neon_amber', 0.72);
    saveCrystal({ id: 'iw_save_6', pos: [43.4, 6.95, 42.2], cpIndex: 6, fake: false });
    stageGate({ pos: [38.0, 5.6, 42.2], yaw: Math.PI / 2, width: 4.6, height: 3.6, color: 0xffb830, stageNum: 4 });

    // ==================================================================
    //  STAGE 4 (CP 7–9) · 齐平暗刺梯 + 移动平台 + 扫射红激光 + 天降压块 + 拦截导弹
    // ==================================================================
    // 垂直梯塔（立墙顶面 y=10.50 严格低于 11.20 顶板底面 10.52，彻底零重叠闪烁，且梯顶西沿 x=37.6 齐平绝不顶头！）
    solid(33.2, 5.6, 40.0, 37.6, 10.50, 44.4, 'orbital_wall');
    plat(30.4, 11.2, 38.6, 37.6, 45.8, 'neon_amber', 0.68);
    ladder({ id: 'iw_lad_1', min: [37.55, 5.6, 41.4], max: [38.35, 11.35, 43.0], normal: [1, 0] });
    trollProjectile({
      id: 'iw_apple_4', kind: 'apple',
      startPos: [38.1, 9.2, 36.2], vel: [0, 0, 15.0], radius: 0.58, maxDist: 15,
      triggerMin: [37.2, 9.2, 40.8], triggerMax: [39.2, 11.2, 43.6],
    });

    // CP 7 塔顶台 (x: 30.4..37.6, z: 38.6..45.8, y = 11.2)
    saveCrystal({ id: 'iw_save_7', pos: [32.0, 12.55, 44.2], cpIndex: 7, fake: false });

    movingPlatform({
      id: 'iw_mp_1', size: [4.2, 0.5, 4.2],
      startPos: [25.6, 11.1, 39.6], endPos: [25.6, 11.1, 44.8],
      speed: 1.25, phase: 0, color: 0x38e8ff,
    });
    // 激光 + 中段偷袭暗刺 + 逆向传送带平台（传送带避开西侧暗刺底板，零共面交叉）
    plat(15.2, 11.6, 39.8, 21.8, 44.6, 'neon_crimson', 0.68);
    conveyor({ id: 'iw_conv_2', min: [17.75, 11.55, 40.1], max: [21.6, 11.6, 44.3], vel: [3.2, 0, 0] });
    hazardLaser({
      id: 'iw_laser_1',
      p0: [19.6, 12.6, 39.8], p1: [19.6, 12.6, 44.6],
      moveAxis: [0, 1, 0], moveRange: 0.72, speed: 1.9, phase: 0, radius: 0.14,
    });
    spikeTrap({
      id: 'iw_spike_4',
      min: [16.2, 11.6, 40.0], max: [17.6, 11.64, 44.4],
      triggerMin: [16.0, 11.4, 39.8], triggerMax: [18.2, 13.8, 44.6],
      dir: [0, 1, 0], rise: 0.9,
    });
    movingPlatform({
      id: 'iw_mp_2', size: [4.2, 0.5, 4.2],
      startPos: [10.8, 11.4, 42.2], endPos: [10.8, 13.2, 42.2],
      speed: 1.05, phase: 0.5, color: 0xf59e0b,
    });

    // CP 8 (x: 1.8..7.8, z: 38.8..45.6, y = 13.4)
    plat(1.8, 13.4, 38.8, 7.8, 45.6, 'neon_cyan', 0.72);
    saveCrystal({ id: 'iw_save_8', pos: [4.8, 14.75, 44.2], cpIndex: 8, fake: false });
    trollProjectile({
      id: 'iw_missile_1', kind: 'missile',
      startPos: [4.8, 14.6, 32.0], vel: [0, 0, 15.5], radius: 0.52, maxDist: 22,
      triggerMin: [2.0, 13.0, 34.5], triggerMax: [7.6, 16.5, 39.2],
    });
    stageGate({ pos: [4.8, 13.4, 39.2], yaw: 0, width: 4.8, height: 3.6, color: 0xa855f7, stageNum: 5 });

    // ==================================================================
    //  STAGE 5 (CP 9–11) · 低重力异象舱（0.38g 浮空躲飞锯 + 苹果阵 + 周期压块）
    // ==================================================================
    gravityZone({ id: 'iw_grav_1', min: [-1.5, 11.5, 22.0], max: [11.0, 23.0, 38.4], gravityScale: 0.38 });
    plat(2.6, 14.2, 31.8, 7.0, 35.4, 'neon_magenta', 0.62);
    pendulumSaw({ id: 'iw_psaw_3', pivot: [4.8, 20.4, 29.8], armLen: 4.6, plane: 'x', maxAngle: 0.95, speed: 1.85, phase: 0.8, radius: 0.92 });
    trollProjectile({
      id: 'iw_apple_grav1', kind: 'apple',
      startPos: [-1.2, 16.5, 27.6], vel: [12.5, 0, 0], radius: 0.62, maxDist: 16,
      triggerMin: [1.5, 13.5, 26.5], triggerMax: [8.0, 19.0, 31.2],
    });
    crusher({
      id: 'iw_crusher_2',
      min: [2.4, 19.6, 25.0], max: [7.2, 20.8, 27.8],
      dropDist: 4.28, slamSpeed: 20, retractSpeed: 4.0, holdTime: 0.45, cycle: 3.6, phase: 0.4,
    });
    plat(2.2, 15.0, 24.4, 7.4, 28.4, 'neon_magenta', 0.62);

    // CP 9 低重力出口台 (x: 1.0..8.6, z: 16.0..22.2, y = 13.8)
    plat(1.0, 13.8, 16.0, 8.6, 22.2, 'neon_magenta', 0.75);
    saveCrystal({ id: 'iw_save_9', pos: [6.8, 15.15, 19.0], cpIndex: 9, fake: false });
    // 高抛弹簧辅助台直达 Stage 6 滑坡跃入台（实测重力 20.32 下精准落于 CP 10 中央 x ≈ -6.1）
    springTrap({ id: 'iw_spring_boost1', min: [1.4, 13.8, 18.2], max: [3.2, 13.95, 20.0], impulse: [-8.8, 9.8, 0], cooldown: 0.35 });

    // ==================================================================
    //  STAGE 6 (CP 10–12) · 高位 48° 恶魔滑坡 + 飞锯 + 无提示 5 连隐形桥
    // ==================================================================
    // CP 10 滑坡跃入台 (x: -9.5..-3.2, z: 15.8..22.8, y = 14.0 >= peakY 12.6 + 1.4m!)
    plat(-9.5, 14.0, 15.8, -3.2, 22.8, 'neon_magenta', 0.75);
    stageGate({ pos: [-9.0, 14.0, 19.3], yaw: Math.PI / 2, width: 5.2, height: 3.8, color: 0xff4ce8, stageNum: 6 });
    saveCrystal({ id: 'iw_save_10', pos: [-4.6, 15.35, 17.4], cpIndex: 10, fake: false });

    surfPrism({
      id: 'iw_surf_1',
      min: [-31.0, 8.8, 15.6],
      max: [-10.2, 12.6, 22.4],
      slopeAxis: 'z',
      wedge: 'double',
      color: 0x261036,
      emissive: 0xff3b8c,
    });
    speedRing({ pos: [-15.2, 12.0, 21.3], yaw: Math.PI / 2, radius: 2.0, color: 0xff4ce8 });
    speedRing({ pos: [-26.5, 11.6, 21.3], yaw: Math.PI / 2, radius: 2.0, color: 0x22e8ff });
    trollProjectile({
      id: 'iw_saw_1', kind: 'saw',
      startPos: [-20.5, 11.4, 21.2], vel: [0, 0, 0], radius: 0.68,
      patrolAxis: [0, 1, 0], patrolRange: 1.4, patrolSpeed: 1.75, patrolPhase: 0,
    });

    // CP 11 隐形桥入口台 (x: -41.0..-33.2, z: 15.0..23.0, y = 11.4)
    plat(-41.0, 11.4, 15.0, -33.2, 23.0, 'neon_amber', 0.75);
    saveCrystal({ id: 'iw_save_11', pos: [-39.4, 12.75, 19.0], cpIndex: 11, fake: false });

    // 5 块无提示隐形实体玻璃砖 + 1 块幽灵假诱饵
    fakeBlock({ id: 'iw_invis_b1', kind: 'invisible', min: [-38.6, 11.05, 10.6], max: [-35.4, 11.40, 13.8] });
    fakeBlock({ id: 'iw_invis_b2', kind: 'invisible', min: [-36.4, 11.05, 6.2],  max: [-33.2, 11.40, 9.4] });
    fakeBlock({ id: 'iw_invis_b3', kind: 'invisible', min: [-39.6, 11.05, 1.8],  max: [-36.4, 11.40, 5.0] });
    fakeBlock({ id: 'iw_invis_b4', kind: 'invisible', min: [-37.2, 11.05, -2.6], max: [-34.0, 11.40, 0.6] });
    fakeBlock({ id: 'iw_invis_b5', kind: 'invisible', min: [-38.8, 11.05, -7.0], max: [-35.6, 11.40, -3.8] });
    fakeBlock({ id: 'iw_phantom_decoy', kind: 'phantom', min: [-41.6, 10.9, 5.5], max: [-39.2, 11.4, 9.5] });

    // CP 12 (x: -41.0..-32.8, z: -15.5..-8.4, y = 11.4)
    plat(-41.0, 11.4, -15.5, -32.8, -8.4, 'neon_gold', 0.75);
    saveCrystal({ id: 'iw_save_12', pos: [-34.2, 12.75, -12.0], cpIndex: 12, fake: false });

    // ==================================================================
    //  STAGE 7 (CP 13–15) · 最终摆锤+节奏桥 -> 黄金假终点骗局 -> 真·黄金王座
    // ==================================================================
    vanishBlock({ id: 'iw_van_fin1', min: [-38.8, 11.1, -20.2], max: [-35.2, 11.45, -17.0], period: 2.6, duty: 0.56, phase: 0.0, color: 0xffd238 });
    pendulumSaw({ id: 'iw_psaw_fin', pivot: [-37.0, 16.5, -21.8], armLen: 4.3, plane: 'x', maxAngle: 0.88, speed: 2.3, phase: 1.1, radius: 0.85 });

    // CP 13 假终点前哨台 (x: -41.5..-32.5, z: -34.5..-23.2, y = 11.4)
    plat(-41.5, 11.4, -34.5, -32.5, -23.2, 'neon_gold', 0.8);
    saveCrystal({ id: 'iw_save_13', pos: [-33.8, 12.75, -24.8], cpIndex: 13, fake: false });
    stageGate({ pos: [-37.0, 11.4, -29.2], yaw: 0, width: 5.4, height: 4.4, color: 0xffd238, stageNum: 7 });

    // 假终点拱门三重死局：地刺 + 天降压块 + 门后绕行横袭苹果（零穿模、零文字剧透）
    spikeTrap({
      id: 'iw_spike_fakefin',
      min: [-39.4, 11.4, -30.2], max: [-34.6, 11.44, -28.2],
      triggerMin: [-39.6, 11.2, -30.6], triggerMax: [-34.4, 14.2, -27.6],
      dir: [0, 1, 0], rise: 1.1,
    });
    crusher({
      id: 'iw_crusher_fin',
      min: [-39.0, 15.8, -30.0], max: [-35.0, 16.9, -28.4],
      dropDist: 4.08, slamSpeed: 26, retractSpeed: 5.0, holdTime: 0.5,
      triggerMin: [-39.2, 11.4, -30.2], triggerMax: [-34.8, 15.0, -28.0],
    });
    trollProjectile({
      id: 'iw_apple_fin', kind: 'apple',
      startPos: [-44.5, 12.6, -31.8], vel: [16.5, 0, 0], radius: 0.60, maxDist: 16,
      triggerMin: [-41.2, 11.2, -33.2], triggerMax: [-32.8, 14.5, -30.4],
    });

    // 隐藏在假终点拱门背面的真跳板 -> 精准降落黄金王座前缘 CP 14（绝不飞越前缘卡住终点判定）
    jumpPad({
      id: 'iw_pad_truefin',
      min: [-38.4, 11.4, -33.8], max: [-35.6, 11.85, -31.0],
      impulse: padImpulse([-37.0, 11.55, -32.4], [-37.0, 18.6, -43.2], 1.40),
      target: [-37.0, 18.6, -43.2],
      cooldown: 0.45,
      color: 0xffd238,
    });
    speedRing({ pos: [-37.0, 20.6, -37.8], yaw: 0, radius: 2.5, color: 0xffd238 });

    // CP 14/15 · 真·黄金终极王座 (x: -42.5..-31.5, z: -52.0..-41.5, y = 18.6, isFinish: true!)
    plat(-42.5, 18.6, -52.0, -31.5, -41.5, 'neon_gold', 0.95);
    stageGate({ pos: [-37.0, 18.6, -46.5], yaw: 0, width: 7.2, height: 5.2, color: 0xffd238, stageNum: 7 });
    saveCrystal({ id: 'iw_save_14', pos: [-33.0, 19.95, -43.0], cpIndex: 14, fake: false });
    for (const sx of [-41.6, -32.4]) {
      solid(sx - 0.4, 18.62, -51.2, sx + 0.4, 23.6, -50.4, 'obsidian');
      decor(sx - 0.46, 23.62, -51.26, sx + 0.46, 23.96, -50.34, 'neon_gold', { ao: false, noShadow: true });
    }

    // ---- 16 个严格顺序检查点（7 阶段完整结构，无剧透命名） ----
    const parkourCheckpoints = [
      { id: 'cp_1',  index: 0,  stage: 1, stageTotal: 7, stageName: 'I',   name: '01', pos: V(0, 0, 39.0),         yaw: 0,            box: { min: [-6.0, -0.5, 34.0],  max: [6.0, 4.0, 42.0] } },
      { id: 'cp_2',  index: 1,  stage: 1, stageTotal: 7, stageName: 'I',   name: '02', pos: V(0, 0.6, 18.2),       yaw: 0,            box: { min: [-5.0, 0.1, 15.5],   max: [5.0, 4.6, 21.5] } },
      { id: 'cp_3',  index: 2,  stage: 1, stageTotal: 7, stageName: 'I',   name: '03', pos: V(0, 1.4, -2.2),       yaw: -Math.PI / 2, box: { min: [-5.0, 0.9, -5.5],   max: [5.0, 5.4, 1.0] } },
      { id: 'cp_4',  index: 3,  stage: 2, stageTotal: 7, stageName: 'II',  name: '04', pos: V(24.4, 3.8, 5.5),     yaw: 0,            box: { min: [22.0, 3.3, 3.8],    max: [26.8, 7.6, 7.2] }, progressBox: { min: [20.6, 2.1, -6.5], max: [28.3, 6.6, 2.0] } },
      { id: 'cp_5',  index: 4,  stage: 2, stageTotal: 7, stageName: 'II',  name: '05', pos: V(41.4, 3.6, -2.0),    yaw: Math.PI,      box: { min: [38.4, 3.1, -5.5],   max: [44.4, 7.6, 1.5] } },
      { id: 'cp_6',  index: 5,  stage: 3, stageTotal: 7, stageName: 'III', name: '06', pos: V(41.3, 5.2, 19.4),    yaw: Math.PI,      box: { min: [38.0, 4.7, 16.4],   max: [44.6, 9.2, 22.4] } },
      { id: 'cp_7',  index: 6,  stage: 3, stageTotal: 7, stageName: 'III', name: '07', pos: V(41.2, 5.6, 42.2),    yaw: Math.PI / 2,  box: { min: [37.6, 5.1, 39.2],   max: [44.8, 9.6, 45.2] } },
      { id: 'cp_8',  index: 7,  stage: 4, stageTotal: 7, stageName: 'IV',  name: '08', pos: V(34.0, 11.2, 42.2),   yaw: Math.PI / 2,  box: { min: [30.4, 10.7, 38.6],  max: [37.6, 15.2, 45.8] } },
      { id: 'cp_9',  index: 8,  stage: 4, stageTotal: 7, stageName: 'IV',  name: '09', pos: V(4.8, 13.4, 42.2),    yaw: 0,            box: { min: [1.8, 12.9, 38.8],   max: [7.8, 17.4, 45.6] } },
      { id: 'cp_10', index: 9,  stage: 5, stageTotal: 7, stageName: 'V',   name: '10', pos: V(4.8, 13.8, 19.0),    yaw: Math.PI / 2,  box: { min: [1.0, 13.3, 16.0],   max: [8.6, 17.8, 22.2] } },
      { id: 'cp_11', index: 10, stage: 6, stageTotal: 7, stageName: 'VI',  name: '11', pos: V(-6.4, 14.0, 19.3),   yaw: Math.PI / 2,  box: { min: [-9.5, 13.5, 15.8],  max: [-3.2, 18.0, 22.8] } },
      { id: 'cp_12', index: 11, stage: 6, stageTotal: 7, stageName: 'VI',  name: '12', pos: V(-37.0, 11.4, 19.0),  yaw: 0,            box: { min: [-41.0, 10.9, 15.0], max: [-33.2, 15.4, 23.0] } },
      { id: 'cp_13', index: 12, stage: 6, stageTotal: 7, stageName: 'VI',  name: '13', pos: V(-37.0, 11.4, -12.0), yaw: 0,            box: { min: [-41.0, 10.9, -15.5], max: [-32.8, 15.4, -8.4] } },
      { id: 'cp_14', index: 13, stage: 7, stageTotal: 7, stageName: 'VII', name: '14', pos: V(-37.0, 11.4, -25.0), yaw: 0,            box: { min: [-41.5, 10.9, -27.2], max: [-32.5, 15.4, -23.2] } },
      { id: 'cp_15', index: 14, stage: 7, stageTotal: 7, stageName: 'VII', name: '15', pos: V(-37.0, 18.6, -43.0), yaw: 0,            box: { min: [-42.5, 18.1, -45.0], max: [-31.5, 24.5, -41.5] } },
      { id: 'cp_16', index: 15, stage: 7, stageTotal: 7, stageName: 'VII', name: 'FIN', pos: V(-37.0, 18.6, -48.5), yaw: 0,           box: { min: [-42.5, 18.1, -52.0], max: [-31.5, 24.5, -46.2] }, isFinish: true },
    ];

    const spawns = {
      CT: [V(0, 0, 39.0), V(-2.2, 0, 39.5), V(2.2, 0, 39.5), V(0, 0, 40.5)],
      T: [V(22.4, 2.6, -2.2), V(34.0, 11.2, 42.2), V(-37.0, 11.4, 19.0), V(-37.0, 18.6, -48.5)],
      DM: parkourCheckpoints.map((cp) => cp.pos.clone()),
    };
    const points = {
      ct_spawn: V(0, 0, 39.0), t_spawn: V(22.4, 2.6, -2.2),
      mid: V(41.3, 5.2, 19.4), finish: V(-37.0, 18.6, -48.5),
    };
    const sites = {};
    const buyZones = { CT: { min: [-6.0, 34.0], max: [6.0, 42.0] }, T: { min: [20.6, -6.5], max: [28.3, 2.0] } };
    const holds = {
      A: [hold(0, 0, 39.0, 0, 1, 18.2)],
      B: [hold(-37.0, 11.4, 19.0, -37.0, 11.4, -12.0)],
      mid: [hold(41.3, 5.2, 19.4, 41.2, 5.6, 42.2)],
    };
    const routes = { A: [['t_spawn', 'mid', 'ct_spawn']], B: [['ct_spawn', 'mid', 't_spawn']] };
    const callouts = parkourCheckpoints.map((cp) => ({
      name: `STAGE ${cp.stageName}`,
      x0: cp.box.min[0], x1: cp.box.max[0], z0: cp.box.min[2], z1: cp.box.max[2],
    }));

    return {
      spawns, points, sites, buyZones, holds, routes, callouts,
      parkourCheckpoints,
      isIwanna: true,
      wingmanSite: 'A',
      wingmanSpawns: { CT: spawns.CT.slice(0, 4), T: spawns.T.slice(0, 4) },
      zombieHoldSpots: [
        { id: 'iw_zh_fin', name: 'STAGE VII', pos: V(-37.0, 18.6, -48.5), look: V(-37.0, 14, -28), radius: 5.0, elevation: 18.6 },
      ],
      supplyDropSpots: [V(0, 0.6, 18.2), V(34.0, 11.2, 42.2), V(-37.0, 11.4, 19.0)],
      mvpStage: { pos: V(-37.0, 18.6, -48.5), camPos: V(-33.2, 20.4, -44.8), yaw: 0.75 },
      rangeAnchor: { pos: [0, 0, 40.0], yaw: 0 },
      rangeSpots: [[-4, 0.2, 29], [4, 0.2, 29], [0, 0.6, 18.2], [0, 1.0, 8], [0, 1.4, -2], [0, 0, 36]],
      voidY: -12,
      skipAutoFloor: true,
      skipAutoBuildings: true,
      skipSkyline: true,
      skipMountains: true,
    };
  });
})();
