'use strict';
// ======================================================================
//  maps-v9.js —— SANDSTORM Post-V8 Batch 6 全 10 地图概念（L01–L10）
//    · 9 张全新独立注册地图：
//        L01 neon_harbor       (霓虹港湾)     — 雨夜港湾变体 + 室内街区/码头/上下层
//        L02 polar_outpost     (极地前哨)     — 暴风雪科研区 + 中远距狙线与掩体近路
//        L04 abandoned_mall    (废弃商场)     — 多层中庭/扶梯/店铺/停车场 (占点/捉迷藏)
//        L05 subway_station    (地下铁)       — 双站台/隧道/可进废弃车厢/维修转点道
//        L06 island_resort     (海上孤岛)     — 度假村/别墅/沙滩(sand)/浅水(water)
//        L07 foundry_factory   (熔炉工厂)     — 钢铁炉区(<=1.34HDR)/管道/多层栈道
//        L08 ancient_courtyard (古城迷踪)     — 中式庭院/青石巷/回廊/开放越墙投掷/纯视觉屋檐
//        L09 abyssal_base      (深海基地)     — 不可碎外舱舷窗 vs 可碎内部玻璃 + 气闸连廊
//        L10 lost_station      (失落空间站)   — 深空战舰廊道 + 局部失重区(0.42g)
//    · L03 天际危机已就地升级于 maps-v5.js 的 `skyline`，绝不重复注册别名！
//    · 暴露 window.MapsV9 供大厅 3D 背景(C07)、加载页(C08)、多层雷达(Q06)与失重 HUD 调用
// ======================================================================
(() => {
  const ROOT = typeof window !== 'undefined' ? window : globalThis;

  // ---------------- 全 19 张地图的展示/预览/3D 背景/多层雷达元数据 ----------------
  const MAP_ENRICHMENT = {
    dust: {
      conceptCode: null,
      accent: '#e09f3e',
      weather: 'dust',
      gradient: 'linear-gradient(135deg, #3b2814 0%, #8c5a2b 52%, #e09f3e 100%)',
      badge: '经典爆破',
      backdrop: {
        skyTop: '#2a568a', skyBottom: '#e0c094', fogColor: '#d8c5a8', fogDensity: 0.0024,
        sunColor: 0xffe8c8, sunIntensity: 3.1, hemiSky: 0xaad0ff, hemiGround: 0xb59167,
        accentColor: '#e09f3e', floorTint: '#8a7356', isSpace: false, weather: 'dust',
      },
      radarFloors: [{ id: '1F', label: '1F 沙漠城区', minY: -2, maxY: 4, y: 0 }],
      sitesPreview: [{ id: 'A', x: 33, z: -35 }, { id: 'B', x: -30, z: -32 }],
      spawnZones: { CT: { min: [-12, -44], max: [12, -32] }, T: { min: [-18, 28], max: [16, 44] } },
      tips: ['善用中门烟雾封锁对狙视野，配合队友夹击 A 小道。', 'B 洞木门与窗框均可穿射，注意听音辨位。'],
    },
    frost: {
      conceptCode: null,
      accent: '#38bdf8',
      weather: 'snow',
      gradient: 'linear-gradient(135deg, #0d2238 0%, #1e4b72 52%, #7dd3fc 100%)',
      badge: '极地科研',
      backdrop: {
        skyTop: '#244b74', skyBottom: '#bdd9ef', fogColor: '#c4daf0', fogDensity: 0.0032,
        sunColor: 0xfff5e8, sunIntensity: 2.9, hemiSky: 0x9ac8ff, hemiGround: 0x7b92a8,
        accentColor: '#38bdf8', floorTint: '#8da8be', isSpace: false, weather: 'snow',
      },
      radarFloors: [{ id: '1F', label: '1F 极地主层', minY: -2, maxY: 4, y: 0 }],
      sitesPreview: [{ id: 'A', x: 28, z: -28 }, { id: 'B', x: -28, z: -28 }],
      spawnZones: { CT: { min: [-14, -44], max: [14, -34] }, T: { min: [-14, 32], max: [14, 44] } },
      tips: ['冰面区域摩擦力较低，急停时需更早松开方向键或反方向急停。', '利用高架连廊俯控中庭，警惕下方绕后。'],
    },
    harbor: {
      conceptCode: null,
      accent: '#fb923c',
      weather: 'embers',
      gradient: 'linear-gradient(135deg, #2b1812 0%, #7a3e28 52%, #fb923c 100%)',
      badge: '黄昏港口',
      backdrop: {
        skyTop: '#344068', skyBottom: '#e5945b', fogColor: '#cf9a7c', fogDensity: 0.0029,
        sunColor: 0xffb876, sunIntensity: 3.1, hemiSky: 0x8ea6e2, hemiGround: 0x70533f,
        accentColor: '#fb923c', floorTint: '#6a5b52', isSpace: false, weather: 'embers',
      },
      radarFloors: [{ id: '1F', label: '1F 港口货场', minY: -2, maxY: 4, y: 0 }],
      sitesPreview: [{ id: 'A', x: 28, z: -26 }, { id: 'B', x: -29, z: -30 }],
      spawnZones: { CT: { min: [-14, -42], max: [14, -32] }, T: { min: [-14, 30], max: [14, 42] } },
      tips: ['S 型中路货柜适合闪光弹反清，东侧天桥视野极佳但易受多角度集火。'],
    },
    mars: {
      conceptCode: null,
      accent: '#e11d48',
      weather: 'mars',
      gradient: 'linear-gradient(135deg, #2c100c 0%, #862c1c 52%, #e11d48 100%)',
      badge: '火星前哨',
      backdrop: {
        skyTop: '#4c2418', skyBottom: '#d97a52', fogColor: '#c47a58', fogDensity: 0.0033,
        sunColor: 0xffc69a, sunIntensity: 3.0, hemiSky: 0xe09b7e, hemiGround: 0x7d3d26,
        accentColor: '#e11d48', floorTint: '#8e4c36', isSpace: false, weather: 'mars',
      },
      radarFloors: [{ id: '1F', label: '1F 峡谷基地', minY: -2, maxY: 4, y: 0 }],
      sitesPreview: [{ id: 'A', x: 28, z: -26 }, { id: 'B', x: -28, z: -26 }],
      spawnZones: { CT: { min: [-14, -42], max: [14, -32] }, T: { min: [-14, 30], max: [14, 42] } },
      tips: ['加压穹顶中庭四通八达，控制中路后可快速转点包夹。'],
    },
    ship: {
      conceptCode: null,
      accent: '#60a5fa',
      weather: 'sea',
      gradient: 'linear-gradient(135deg, #0b2238 0%, #1d4e78 52%, #60a5fa 100%)',
      badge: '对称死斗',
      backdrop: {
        skyTop: '#1f5e9c', skyBottom: '#a6d2f2', fogColor: '#b4d6f0', fogDensity: 0.0015,
        sunColor: 0xfff3de, sunIntensity: 3.2, hemiSky: 0x96d0ff, hemiGround: 0x3d6282,
        accentColor: '#60a5fa', floorTint: '#5b7288', isSpace: false, weather: 'sea',
      },
      radarFloors: [{ id: '1F', label: '1F 货轮甲板', minY: -2, maxY: 4, y: 0 }],
      sitesPreview: [{ id: 'A', x: 10, z: 0 }, { id: 'B', x: -10, z: 0 }],
      spawnZones: { CT: { min: [-10, -40], max: [10, -31] }, T: { min: [-10, 31], max: [10, 40] } },
      tips: ['西舷暗道适合突袭绕后，中路木箱可穿点压制对方推进。'],
    },
    skyline: {
      conceptCode: 'L03',
      isUpgrade: true,
      accent: '#06b6d4',
      weather: 'rain',
      gradient: 'linear-gradient(135deg, #071326 0%, #0e3854 52%, #06b6d4 100%)',
      badge: 'L03 天际危机',
      backdrop: {
        skyTop: '#060c1a', skyBottom: '#102846', fogColor: '#0e172a', fogDensity: 0.0040,
        sunColor: 0x8cc8ff, sunIntensity: 2.1, hemiSky: 0x3b6ea5, hemiGround: 0x1a1e34,
        accentColor: '#06b6d4', floorTint: '#253146', isSpace: false, weather: 'rain',
      },
      radarFloors: [
        { id: 'B1', label: 'B1 地下维修管廊', minY: -5.0, maxY: -0.5, y: -3.0 },
        { id: '1F', label: '1F 全息中庭', minY: -0.5, maxY: 3.5, y: 0.0 },
        { id: '2F', label: '2F 玻璃天桥与翼台', minY: 3.5, maxY: 6.4, y: 4.2 },
        { id: '3F', label: '3F 楼顶停机坪', minY: 6.4, maxY: 12.0, y: 7.4 },
      ],
      sitesPreview: [{ id: 'A', x: 28, z: -20 }, { id: 'B', x: -28, z: -20 }],
      spawnZones: { CT: { min: [-16, -41], max: [16, -31] }, T: { min: [-16, 31], max: [16, 41] } },
      tips: ['3F 楼顶停机坪中央设有可碎钢化玻璃天窗，击碎后可直降奇袭 B 包点！', '2F 玻璃天桥打碎后仍可沿两侧钢梁通行，注意上下层雷达高度箭头。'],
    },
    biolab: {
      conceptCode: null,
      accent: '#22c55e',
      weather: 'bio',
      gradient: 'linear-gradient(135deg, #06181c 0%, #0f463c 52%, #22c55e 100%)',
      badge: '生化旗舰',
      backdrop: {
        skyTop: '#041216', skyBottom: '#0c2c30', fogColor: '#08181c', fogDensity: 0.0055,
        sunColor: 0x8ce8ff, sunIntensity: 1.6, hemiSky: 0x268ea8, hemiGround: 0x0e1c1a,
        accentColor: '#22c55e', floorTint: '#25383e', isSpace: false, weather: 'bio',
      },
      radarFloors: [
        { id: 'B1', label: 'B1 反应釜深坑', minY: -5, maxY: -0.6, y: -2.95 },
        { id: '1F', label: '1F 实验环廊', minY: -0.6, maxY: 3.2, y: 0 },
        { id: '2F', label: '2F 警戒断桥与观察笼', minY: 3.2, maxY: 9, y: 4.0 },
      ],
      sitesPreview: [{ id: 'A', x: 28, z: -16 }, { id: 'B', x: -28, z: -16 }],
      spawnZones: { CT: { min: [-18, -41], max: [18, -32] }, T: { min: [-18, 31], max: [18, 41] } },
      tips: ['高空断桥可凭击退武器守点，酸液深坑两侧设有应急弹跳板直返 1F。'],
    },
    orbital: {
      conceptCode: null,
      accent: '#a855f7',
      weather: 'space',
      gradient: 'linear-gradient(135deg, #060718 0%, #24124a 52%, #a855f7 100%)',
      badge: '轨道跑酷',
      backdrop: {
        skyTop: '#050712', skyBottom: '#151232', fogColor: '#080b1c', fogDensity: 0.0015,
        sunColor: 0xffd6b8, sunIntensity: 1.85, hemiSky: 0x6280c8, hemiGround: 0x24192a,
        accentColor: '#a855f7', floorTint: '#232e42', isSpace: true, weather: 'space',
      },
      radarFloors: [{ id: 'ORBIT', label: '轨道赛道', minY: -12, maxY: 40, y: 0 }],
      sitesPreview: [],
      spawnZones: { CT: { min: [-6.5, 35.5], max: [6.5, 43.5] }, T: { min: [-6.5, 35.5], max: [6.5, 43.5] } },
      tips: ['斜坡 Surf 切入时贴靠斜面并顺势转向，切勿在坡面按 W。'],
    },
    citadel: {
      conceptCode: null,
      accent: '#f43f5e',
      weather: 'embers',
      gradient: 'linear-gradient(135deg, #1b0c14 0%, #58162a 52%, #f43f5e 100%)',
      badge: '刀锋擂台',
      backdrop: {
        skyTop: '#160d18', skyBottom: '#3e1828', fogColor: '#1d121c', fogDensity: 0.0032,
        sunColor: 0xffb69e, sunIntensity: 2.3, hemiSky: 0xa06488, hemiGround: 0x2a1820,
        accentColor: '#f43f5e', floorTint: '#363042', isSpace: false, weather: 'embers',
      },
      radarFloors: [
        { id: '1F', label: '1F 角斗场底', minY: -2, maxY: 2.8, y: 0 },
        { id: '2F', label: '2F 黑曜看台', minY: 2.8, maxY: 9, y: 3.6 },
      ],
      sitesPreview: [{ id: 'A', x: 24, z: 0 }, { id: 'B', x: -24, z: 0 }],
      spawnZones: { CT: { min: [-12, -38], max: [12, -28] }, T: { min: [-12, 28], max: [12, 38] } },
      tips: ['四角气流跳台可瞬间飞跃至 2F 看台抢占制高点。'],
    },
    iwanna: {
      conceptCode: null,
      accent: '#ff3b5c',
      weather: 'space',
      gradient: 'linear-gradient(135deg, #140614 0%, #5a1232 52%, #ff3b5c 100%)',
      badge: '整蛊跑酷',
      backdrop: {
        skyTop: '#080614', skyBottom: '#2a0d26', fogColor: '#0e0818', fogDensity: 0.0018,
        sunColor: 0xffc8d8, sunIntensity: 1.8, hemiSky: 0x7258b8, hemiGround: 0x2a1426,
        accentColor: '#ff3b5c', floorTint: '#252638', isSpace: true, weather: 'space',
      },
      radarFloors: [{ id: 'TOWER', label: '异星坑爹塔', minY: -12, maxY: 40, y: 0 }],
      sitesPreview: [],
      spawnZones: { CT: { min: [-6, 35], max: [6, 43] }, T: { min: [-6, 35], max: [6, 43] } },
      tips: ['小心会躲子弹的真存档水晶和假存档陷阱，善用空中二段跳！'],
    },

    // ================= Batch 6 · 9 张全新地图元数据 =================
    neon_harbor: {
      conceptCode: 'L01',
      accent: '#38bdf8',
      weather: 'rainstorm',
      gradient: 'linear-gradient(135deg, #061322 0%, #10324f 52%, #38bdf8 100%)',
      badge: 'L01 雨夜港湾',
      backdrop: {
        skyTop: '#050e1c', skyBottom: '#132f4c', fogColor: '#0d1b2c', fogDensity: 0.0036,
        sunColor: 0x9cd8ff, sunIntensity: 2.0, hemiSky: 0x4b82b8, hemiGround: 0x1c2434,
        accentColor: '#38bdf8', floorTint: '#243040', isSpace: false, weather: 'rainstorm',
      },
      radarFloors: [
        { id: '1F', label: '1F 室内街区与码头', minY: -2.0, maxY: 2.8, y: 0.0 },
        { id: '2F', label: '2F 港口天桥与屋檐道', minY: 2.8, maxY: 9.0, y: 3.6 },
      ],
      sitesPreview: [{ id: 'A', x: 26, z: -22 }, { id: 'B', x: -24, z: -22 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['西侧室内霓虹街区与东侧雨夜码头间设有多条连通通道，可灵活转点。', '利用 2F 龙门天桥可同时观察中路货柜与 A 码头，但需提防室内阶梯绕后。'],
    },
    polar_outpost: {
      conceptCode: 'L02',
      accent: '#7dd3fc',
      weather: 'snow',
      gradient: 'linear-gradient(135deg, #0c1f33 0%, #265175 52%, #7dd3fc 100%)',
      badge: 'L02 暴雪前哨',
      backdrop: {
        skyTop: '#1c3e5e', skyBottom: '#a6cbe4', fogColor: '#a8c6de', fogDensity: 0.0046,
        sunColor: 0xeef7ff, sunIntensity: 2.6, hemiSky: 0x96c8f2, hemiGround: 0x627c96,
        accentColor: '#7dd3fc', floorTint: '#8ba4ba', isSpace: false, weather: 'snow',
      },
      radarFloors: [
        { id: '1F', label: '1F 雪原与室内绕后廊', minY: -2.0, maxY: 2.6, y: 0.0 },
        { id: '2F', label: '2F 雷达高台', minY: 2.6, maxY: 8.5, y: 3.2 },
      ],
      sitesPreview: [{ id: 'A', x: 26, z: -22 }, { id: 'B', x: -26, z: -22 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['中路提供极佳的中远距对狙线，而西侧全封闭恒温科研廊可完全避开长枪直架！', '暴风雪雾效对 CT 与 T 双方严格一致，善用近路破点。'],
    },
    abandoned_mall: {
      conceptCode: 'L04',
      accent: '#f59e0b',
      weather: 'default',
      gradient: 'linear-gradient(135deg, #271b0e 0%, #6e4a1c 52%, #f59e0b 100%)',
      badge: 'L04 废弃商场',
      backdrop: {
        skyTop: '#2c3d58', skyBottom: '#d6c3a4', fogColor: '#bfb29d', fogDensity: 0.0028,
        sunColor: 0xffe4bc, sunIntensity: 2.8, hemiSky: 0xb6ccf0, hemiGround: 0x766450,
        accentColor: '#f59e0b', floorTint: '#9b9182', isSpace: false, weather: 'default',
      },
      radarFloors: [
        { id: '1F', label: '1F 中庭店铺与停车场', minY: -2.0, maxY: 2.9, y: 0.0 },
        { id: '2F', label: '2F 环形扶梯连廊', minY: 2.9, maxY: 9.5, y: 3.8 },
      ],
      sitesPreview: [{ id: 'A', x: 27, z: -20 }, { id: 'B', x: -27, z: -20 }, { id: 'C', x: 0, z: 0 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['A/B/C 三点布局专为占点与捉迷藏调优，中庭多根立柱防止 2F 单点封死全部路线。', '四向宽体扶梯坡道连通 1F 店铺与 2F 环廊，留意雷达楼层箭头！'],
    },
    subway_station: {
      conceptCode: 'L05',
      accent: '#64748b',
      weather: 'default',
      gradient: 'linear-gradient(135deg, #101620 0%, #2c3848 52%, #64748b 100%)',
      badge: 'L05 地下铁',
      backdrop: {
        skyTop: '#0e1622', skyBottom: '#263446', fogColor: '#1a2330', fogDensity: 0.0038,
        sunColor: 0xd8e6f6, sunIntensity: 2.1, hemiSky: 0x7a92b0, hemiGround: 0x2c3440,
        accentColor: '#64748b', floorTint: '#5d6772', isSpace: false, weather: 'default',
      },
      radarFloors: [
        { id: 'TRACK', label: 'B1 铁轨隧道层', minY: -3.0, maxY: -0.4, y: -1.2 },
        { id: '1F', label: '1F 双侧站台与车厢', minY: -0.4, maxY: 2.8, y: 0.0 },
        { id: '2F', label: '2F 站厅过街天桥', minY: 2.8, maxY: 8.5, y: 3.6 },
      ],
      sitesPreview: [{ id: 'A', x: 24, z: -18 }, { id: 'B', x: -24, z: -18 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['轨道上两列废弃地铁车厢均可从侧门与端门进入穿行，注意听车厢内外脚步声差！', '东西两侧维修通道配合动态门可实现极速转点。'],
    },
    island_resort: {
      conceptCode: 'L06',
      accent: '#14b8a6',
      weather: 'sea',
      gradient: 'linear-gradient(135deg, #0b2d36 0%, #156e74 52%, #14b8a6 100%)',
      badge: 'L06 海上孤岛',
      backdrop: {
        skyTop: '#1668a8', skyBottom: '#9ae2ea', fogColor: '#a6dfe6', fogDensity: 0.0018,
        sunColor: 0xfff3d8, sunIntensity: 3.3, hemiSky: 0x8ee2ff, hemiGround: 0x9c8b68,
        accentColor: '#14b8a6', floorTint: '#c5b084', isSpace: false, weather: 'sea',
      },
      radarFloors: [
        { id: '1F', label: '1F 沙滩浅水与度假广场', minY: -1.5, maxY: 2.6, y: 0.0 },
        { id: '2F', label: '2F 海景别墅露台', minY: 2.6, maxY: 8.0, y: 3.2 },
      ],
      sitesPreview: [{ id: 'A', x: 24, z: -18 }, { id: 'B', x: -24, z: -18 }],
      spawnZones: { CT: { min: [-14, -39], max: [14, -31] }, T: { min: [-14, 31], max: [14, 39] } },
      tips: ['东侧浅水泻湖与南侧细沙滩均有独立地表水花/扬尘反馈，快节奏回防仅需数秒。', '中央度假木栈道广场连接两座包点，控制广场即可主导回防节奏。'],
    },
    foundry_factory: {
      conceptCode: 'L07',
      accent: '#f97316',
      weather: 'embers',
      gradient: 'linear-gradient(135deg, #1f0e08 0%, #6b2912 52%, #f97316 100%)',
      badge: 'L07 熔炉工厂',
      backdrop: {
        skyTop: '#1a1214', skyBottom: '#5a2b1c', fogColor: '#2c1c18', fogDensity: 0.0036,
        sunColor: 0xffb074, sunIntensity: 2.4, hemiSky: 0x8c7066, hemiGround: 0x422a20,
        accentColor: '#f97316', floorTint: '#3e4248', isSpace: false, weather: 'embers',
      },
      radarFloors: [
        { id: '1F', label: '1F 钢铁熔炉主厂房', minY: -2.0, maxY: 2.8, y: 0.0 },
        { id: '2F', label: '2F 高架钢栈道', minY: 2.8, maxY: 9.0, y: 3.6 },
      ],
      sitesPreview: [{ id: 'A', x: 26, z: -20 }, { id: 'B', x: -26, z: -20 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['四条宽体钢制坡道直连 2F 高架栈道，玩家与机器人均可顺畅上下层协同攻防。', '炉区发光严格低频抗闪烁，暗区补光保证人物轮廓始终清晰可见。'],
    },
    ancient_courtyard: {
      conceptCode: 'L08',
      accent: '#ef4444',
      weather: 'default',
      gradient: 'linear-gradient(135deg, #220e0e 0%, #6e2420 52%, #ef4444 100%)',
      badge: 'L08 古城迷踪',
      backdrop: {
        skyTop: '#325278', skyBottom: '#e0c69e', fogColor: '#d0bfa4', fogDensity: 0.0024,
        sunColor: 0xffe0b0, sunIntensity: 3.1, hemiSky: 0xacc8ea, hemiGround: 0x7a6a58,
        accentColor: '#ef4444', floorTint: '#6c7a86', isSpace: false, weather: 'default',
      },
      radarFloors: [{ id: '1F', label: '1F 青石庭院与游廊', minY: -2.0, maxY: 4.5, y: 0.0 }],
      sitesPreview: [{ id: 'A', x: 25, z: -20 }, { id: 'B', x: -25, z: -20 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['院墙上方全开放，可在青石巷直接向中庭与包点抛投高抛烟雾/闪光弹！', '中式飞檐为纯视觉装饰且留足净空，不会卡住跳跃或道具投掷。'],
    },
    abyssal_base: {
      conceptCode: 'L09',
      accent: '#0284c7',
      weather: 'bio',
      gradient: 'linear-gradient(135deg, #041320 0%, #0b3c5d 52%, #0284c7 100%)',
      badge: 'L09 深海基地',
      backdrop: {
        skyTop: '#030e18', skyBottom: '#0a2a42', fogColor: '#071c2e', fogDensity: 0.0042,
        sunColor: 0x7ed4ff, sunIntensity: 1.9, hemiSky: 0x3282b8, hemiGround: 0x102436,
        accentColor: '#0284c7', floorTint: '#294054', isSpace: false, weather: 'bio',
      },
      radarFloors: [
        { id: '1F', label: '1F 耐压观测与气闸廊', minY: -2.0, maxY: 2.8, y: 0.0 },
        { id: '2F', label: '2F 指挥观察廊桥', minY: 2.8, maxY: 9.0, y: 3.6 },
      ],
      sitesPreview: [{ id: 'A', x: 24, z: -20 }, { id: 'B', x: -24, z: -20 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['外舱深海耐压舷窗为不可破坏重装甲结构，内部实验隔断玻璃可击碎开辟新路线！', '善用气闸动态门阻滞对手转点或制造声音佯攻。'],
    },
    lost_station: {
      conceptCode: 'L10',
      hasLowGravity: true,
      accent: '#8b5cf6',
      weather: 'space',
      gradient: 'linear-gradient(135deg, #060718 0%, #2b175c 52%, #8b5cf6 100%)',
      badge: 'L10 局部失重',
      backdrop: {
        skyTop: '#040612', skyBottom: '#161234', fogColor: '#070a18', fogDensity: 0.0018,
        sunColor: 0xc8dcff, sunIntensity: 1.9, hemiSky: 0x5c7ec8, hemiGround: 0x201830,
        accentColor: '#8b5cf6', floorTint: '#273244', isSpace: true, weather: 'space',
      },
      radarFloors: [
        { id: '1F', label: '1F 舰内主甲板', minY: -2.0, maxY: 2.8, y: 0.0 },
        { id: '2F', label: '2F 失重中枢上层环廊', minY: 2.8, maxY: 9.5, y: 3.6 },
      ],
      sitesPreview: [{ id: 'A', x: 26, z: -20 }, { id: 'B', x: -26, z: -20 }],
      spawnZones: { CT: { min: [-16, -40], max: [16, -32] }, T: { min: [-16, 32], max: [16, 40] } },
      tips: ['中央核心反应舱为 0.42g 局部低重力交战区，跳跃滞空更久并可直跃 2F 环廊！', '两侧舰内装甲通道为标准 1.0g 重力，注意进出失重区时的跳跃手感切换。'],
    },
  };

  const NEW_MAP_IDS = [
    'neon_harbor',
    'polar_outpost',
    'abandoned_mall',
    'subway_station',
    'island_resort',
    'foundry_factory',
    'ancient_courtyard',
    'abyssal_base',
    'lost_station',
  ];

  const ALL_CONCEPT_MAP_IDS = [
    'neon_harbor',
    'polar_outpost',
    'skyline',
    'abandoned_mall',
    'subway_station',
    'island_resort',
    'foundry_factory',
    'ancient_courtyard',
    'abyssal_base',
    'lost_station',
  ];

  // ---------------- 公共几何构造助手（严格遵守 AGENTS.md 零重叠/零共面/留缝 >=0.02m） ----------------
  function addOuterWalls(solid, halfX, halfZ, h, wallMat, tint) {
    const t = 2.0;
    const opt = tint ? { tint } : {};
    // 北/南外墙占满 [-halfX-t, halfX+t]；东/西外墙严格退让到 [-halfZ, halfZ]，零四角重叠！
    solid(-halfX - t, 0, -halfZ - t, halfX + t, h, -halfZ, wallMat, opt);
    solid(-halfX - t, 0, halfZ, halfX + t, h, halfZ + t, wallMat, opt);
    solid(-halfX - t, 0, -halfZ, -halfX, h, halfZ, wallMat, opt);
    solid(halfX, 0, -halfZ, halfX + t, h, halfZ, wallMat, opt);
  }

  function addAirWalls(solid, halfX, halfZ, y0, y1) {
    const t = 2.0;
    const opt = { noVis: true, noDecal: true };
    solid(-halfX - t, y0, -halfZ - t, halfX + t, y1, -halfZ, 'metal', opt);
    solid(-halfX - t, y0, halfZ, halfX + t, y1, halfZ + t, 'metal', opt);
    solid(-halfX - t, y0, -halfZ, -halfX, y1, halfZ, 'metal', opt);
    solid(halfX, y0, -halfZ, halfX + t, y1, halfZ, 'metal', opt);
  }

  // 严格留缝支撑柱：顶面 y1 = slabMinY - 0.02，杜绝与顶板底面共面/互穿
  function supportCol(solid, cx, cz, halfW, yBase, slabMinY, mat, tint) {
    const yTop = Number((slabMinY - 0.02).toFixed(3));
    if (yTop <= yBase + 0.05) return;
    solid(cx - halfW, yBase, cz - halfW, cx + halfW, yTop, cz + halfW, mat, tint ? { tint } : {});
  }

  // 贴地导引条：抬离甲板 +0.026m，HDR 严格 <= 1.34
  function floorStrip(decor, x0, z0, x1, z1, floorY, mat = 'neon_cyan') {
    decor(x0, floorY + 0.026, z0, x1, floorY + 0.052, z1, mat, { ao: false, noShadow: true });
  }

  function makeStandardSpawns(V, ctZ0 = -38.5, ctZ1 = -35.0, tZ0 = 35.0, tZ1 = 38.5) {
    const spawns = { CT: [], T: [], DM: [] };
    for (let x = -12; x <= 12; x += 4) {
      spawns.CT.push(V(x, 0, ctZ0));
      spawns.CT.push(V(x, 0, ctZ1));
      spawns.T.push(V(x, 0, tZ0));
      spawns.T.push(V(x, 0, tZ1));
    }
    return spawns;
  }

  // ====================================================================
  //  注册 9 张全新独立地图到 MapGen（若 MapGen 存在）
  // ====================================================================
  if (typeof MapGen !== 'undefined' && typeof MapGen.registerMap === 'function') {
    // ------------------------------------------------------------------
    //  L01: neon_harbor —— 霓虹港湾（雨夜港湾变体：室内街区 + 湿滑码头 + 2F 龙门天桥）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'neon_harbor',
      name: '霓虹港湾',
      en: 'NEON HARBOR · RAIN',
      desc: '暴雨夜港 · 连通的室内霓虹街区、湿滑集装箱码头与 2F 高低垂直通道',
      conceptCode: 'L01',
      weather: 'rainstorm',
      accent: '#38bdf8',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'heist', 'domination', 'prophunt'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 30, az: 215,
        exposure: 0.62, env: 0.44, sun: 2.15, sunColor: 0x9cd8ff,
        hemi: 0.44, hemiSky: 0x5288be, hemiGround: 0x202838,
        turbidity: 8.0, rayleigh: 0.50, mie: 0.007,
        ground: [0.11, 0.14, 0.20],
        fogColor: [0.07, 0.11, 0.18], fogDensity: 0.0034,
        tintHi: [-0.004, 0.008, 0.016], tintLo: [0.006, 0.002, 0.014],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, container, ramp, V, hold, props, SP, breakable, interactiveDoor, surfaceZone, microProp, addCyberRain } = ctx;

      // 1F 主甲板（西室内青灰地砖 + 东雨夜湿滑码头沥青，严格拼接零重叠）
      solid(-42, -0.4, -42, -8, 0, 42, 'concrete', { keepBottom: true, noShadow: true, tint: [0.76, 0.80, 0.86] });
      solid(-8, -0.4, -42, 42, 0, 42, 'wet_asphalt', { keepBottom: true, noShadow: true });
      addOuterWalls(solid, 42, 42, 4.2, 'obsidian', [0.80, 0.86, 0.94]);
      addAirWalls(solid, 42, 42, 4.2, 10.5);

      // CT / T 出生点视觉遮挡屏（彻底杜绝出生直视，左右双宽通道流畅出点）
      solid(-15, 0, -29.8, 15, 3.4, -29.0, 'concrete', { tint: [0.72, 0.78, 0.86] });
      solid(-15, 0, 29.0, 15, 3.4, 29.8, 'concrete', { tint: [0.72, 0.78, 0.86] });
      decor(-14.8, 3.42, -29.75, 14.8, 3.52, -29.05, 'neon_cyan', { ao: false, noShadow: true });
      decor(-14.8, 3.42, 29.05, 14.8, 3.52, 29.75, 'neon_amber', { ao: false, noShadow: true });

      // 西侧室内霓虹街区（x: -36..-8, z: -18..18）：外墙留 3 条宽敞室内外通路（北口 z:-18..-13, 中口 z:-3..3, 南口 z:13..18）
      // 东隔墙（x: -8.6..-8.0）分 4 段构成 3 条宽 5~6m 室内<->室外有效通路！
      solid(-8.6, 0, -24, -8.0, 3.58, -18, 'concrete', { tint: [0.74, 0.80, 0.88] });
      solid(-8.6, 0, -13, -8.0, 3.58, -3, 'concrete', { tint: [0.74, 0.80, 0.88] });
      solid(-8.6, 0, 3, -8.0, 3.58, 13, 'concrete', { tint: [0.74, 0.80, 0.88] });
      solid(-8.6, 0, 18, -8.0, 3.58, 24, 'concrete', { tint: [0.74, 0.80, 0.88] });
      // 室内街区西侧商店墙与可碎霓虹橱窗
      solid(-36.6, 0, -18, -36.0, 3.58, 18, 'concrete', { tint: [0.70, 0.76, 0.84] });
      breakable({ id: 'nh_shop_glass_1', min: [-8.35, 0.9, -11.5], max: [-8.25, 2.5, -5.5], hp: 35, kind: 'glass' });
      breakable({ id: 'nh_shop_glass_2', min: [-8.35, 0.9, 5.5], max: [-8.25, 2.5, 11.5], hp: 35, kind: 'glass' });
      // 室内街区屋顶与 2F 屋顶露台（y: 3.60..4.00，支撑隔墙 y1=3.58 留 20mm 安全间隙！）
      solid(-36.6, 3.60, -18, -8.0, 4.00, 18, 'cyber_panel', { top: 'wet_asphalt', tint: [0.80, 0.86, 0.94] });
      decor(-8.0, 4.026, -17.8, -7.86, 4.10, 17.8, 'neon_cyan', { ao: false, noShadow: true });
      // 室内街区中段掩体 + 动态侧门
      solid(-24, 0, -4, -18, 1.5, -2.8, 'cyber_panel');
      solid(-24, 0, 2.8, -18, 1.5, 4, 'cyber_panel');
      if (interactiveDoor) {
        interactiveDoor({ id: 'nh_alley_door_n', hinge: [-8.3, 0, -17.92], closedDir: [0, 1], width: 1.75, height: 2.36, mat: 'metal' });
        interactiveDoor({ id: 'nh_alley_door_s', hinge: [-8.3, 0, 17.92], closedDir: [0, -1], width: 1.75, height: 2.36, mat: 'metal' });
      }

      // 东侧雨夜集装箱码头（A 包点区 + 中路货柜掩体）
      container(14.0, -8.0, 18.0, 0.0, 2.6, [0.18, 0.48, 0.68]);
      container(16.0, 5.0, 20.0, 13.0, 2.6, [0.68, 0.34, 0.24]);
      container(28.0, -25.0, 32.0, -18.0, 2.6, [0.22, 0.56, 0.48]);
      container(6.0, -12.0, 10.0, -5.0, 2.5, [0.32, 0.42, 0.56]);
      crate(22.0, -23.5, 1.6, 0);
      crate(12.0, 16.0, 1.6, 0);
      barrel(35.0, -16.0, 0, [0.76, 0.24, 0.20]);
      barrel(35.0, -14.8, 0, [0.22, 0.54, 0.72]);
      // B 包点（西北港务库房）掩体
      container(-32.0, -26.5, -28.0, -20.0, 2.6, [0.58, 0.42, 0.18]);
      crate(-17.5, -22.0, 1.6, 0);
      crate(-25.0, -32.0, 1.5, 0);

      // 2F 高低垂直路线：室内屋顶(x=-8) <-> 港口龙门天桥(x=-8..24, z=-3..3) <-> 东码头高位台(x=24..36)
      solid(-8.0, 3.60, -3.2, 24.0, 4.00, 3.2, 'cyber_panel', { tint: [0.78, 0.86, 0.96] });
      solid(24.0, 3.60, -8.0, 36.0, 4.00, 8.0, 'cyber_panel', { top: 'wet_asphalt', tint: [0.80, 0.88, 0.96] });
      supportCol(solid, 4.0, -2.5, 0.45, 0, 3.60, 'darkmetal');
      supportCol(solid, 4.0, 2.5, 0.45, 0, 3.60, 'darkmetal');
      supportCol(solid, 24.8, -7.2, 0.50, 0, 3.60, 'darkmetal');
      supportCol(solid, 35.2, -7.2, 0.50, 0, 3.60, 'darkmetal');
      supportCol(solid, 24.8, 7.2, 0.50, 0, 3.60, 'darkmetal');
      supportCol(solid, 35.2, 7.2, 0.50, 0, 3.60, 'darkmetal');
      // 3 条宽体平缓上行坡道（南室内入口、北室内出口、东码头南侧，确保玩家与机器人双向畅通！）
      ramp(-26.0, 18.0, -20.0, 29.0, 0, 4.0, 'z', -1, 'concrete', 0);
      ramp(-26.0, -29.0, -20.0, -18.0, 0, 4.0, 'z', 1, 'concrete', 0);
      ramp(27.0, 8.0, 33.0, 21.0, 0, 4.0, 'z', -1, 'cyber_panel', 0);
      floorStrip(decor, -7.5, -0.2, 23.5, 0.2, 4.0, 'neon_amber');

      // 雨夜积水浅池（F04 水花反馈）+ 轻型道具 + 暴雨粒子
      if (surfaceZone) {
        surfaceZone({ id: 'nh_puddle_mid', surface: 'water', min: [0.0, 0, 6.0], max: [9.0, 0.06, 13.0], waterLevel: 0.04 });
        surfaceZone({ id: 'nh_puddle_dock', surface: 'water', min: [33.0, 0, -8.0], max: [40.0, 0.06, 6.0], waterLevel: 0.04 });
      }
      if (microProp) {
        microProp({ id: 'nh_cone_1', kind: 'decor', propType: 'cone', pos: [11.0, 0, 12.0] });
        microProp({ id: 'nh_barricade_1', kind: 'cover', propType: 'barricade', pos: [-3.0, 0, -14.0] });
      }
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -22, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -22, ry: Math.PI / 2, s: 2.0 });
      addCyberRain({ count: 440, spread: 44, topY: 24, botY: -1 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(-22, 0, 0), V(2, 0, 0), V(24, 0, -22), V(-24, 0, -22),
        V(8, 4.0, 0), V(30, 4.0, 0), V(-22, 4.0, 0), V(18, 0, 22), V(-18, 0, 22),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(2, 0, 0), top_mid: V(2, 0, 20), ct_mid: V(2, 0, -20),
        a_site: V(25, 0, -22), b_site: V(-24, 0, -22),
        alley_mid: V(-22, 0, 0), alley_n: V(-14, 0, -15), alley_s: V(-14, 0, 15),
        bridge_2f: V(8, 4.0, 0), dock_2f: V(30, 4.0, 0), roof_2f: V(-22, 4.0, 0),
      };
      const sites = {
        A: { min: [18, -32], max: [38, -14], center: V(25, 0, -22) },
        B: { min: [-38, -32], max: [-16, -14], center: V(-24, 0, -22) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(25, 0, -26, 20, 0, -10), hold(30, 4.0, -4, 24, 0, -20), hold(36, 0, -18, 18, 0, -20)],
        B: [hold(-24, 0, -26, -20, 0, -10), hold(-22, 4.0, -14, -24, 0, -24), hold(-36, 0, -20, -16, 0, -20)],
        mid: [hold(2, 0, -22, 2, 0, 12), hold(8, 4.0, 0, 2, 0, 18)],
      };
      const routes = {
        A: [['top_mid', 'mid', 'a_site'], ['top_mid', 'dock_2f', 'a_site']],
        B: [['alley_s', 'alley_mid', 'alley_n', 'b_site'], ['top_mid', 'mid', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北港警务区', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 南夜泊码头', x0: -18, x1: 18, z0: 30, z1: 42 },
        { name: '室内霓虹街区', x0: -37, x1: -8, z0: -19, z1: 19 },
        { name: 'A 雨夜集装箱码头', x0: 16, x1: 42, z0: -33, z1: -12 },
        { name: 'B 港务库房', x0: -42, x1: -15, z0: -33, z1: -12 },
        { name: '2F 港口龙门天桥', x0: -9, x1: 37, z0: -8, z1: 8 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.neon_harbor.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L02: polar_outpost —— 极地前哨（暴风雪对称雪雾 + 中远距对狙线 + 掩体近路绕后）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'polar_outpost',
      name: '极地前哨',
      en: 'POLAR OUTPOST · BLIZZARD',
      desc: '暴风雪极地科研前哨 · 中远距冰脊对狙线、对称雪雾视野与西侧封闭近路绕后',
      conceptCode: 'L02',
      weather: 'snow',
      accent: '#7dd3fc',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'sniper_duel', 'domination'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 28, az: 180, // 正南/正北轴向光照确保 CT/T 视觉明暗对称
        exposure: 0.52, env: 0.50, sun: 2.95, sunColor: 0xeef7ff,
        hemi: 0.34, hemiSky: 0x9ac8ff, hemiGround: 0x6f87a0,
        turbidity: 2.2, rayleigh: 1.3, mie: 0.005,
        ground: [0.64, 0.74, 0.84],
        fogColor: [0.76, 0.85, 0.94], fogDensity: 0.0046,
        tintHi: [0.004, 0.006, 0.010], tintLo: [-0.010, 0.002, 0.016],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, ramp, V, hold, props, SP, breakable, interactiveDoor } = ctx;

      // 1F 雪原与室内科研底板（零重叠拼接）
      solid(-42, -0.4, -42, -20, 0, 42, 'concrete', { keepBottom: true, noShadow: true, tint: [0.82, 0.88, 0.94] });
      solid(-20, -0.4, -42, 20, 0, 42, 'snow', { keepBottom: true, noShadow: true });
      solid(20, -0.4, -42, 42, 0, 42, 'ice', { keepBottom: true, noShadow: true });
      addOuterWalls(solid, 42, 42, 4.4, 'concrete', [0.84, 0.90, 0.98]);
      addAirWalls(solid, 42, 42, 4.4, 10.5);

      // CT & T 对称防风出生护墙（彻底阻断 CT<->T 出生直视，左右双口流畅进中路/近路）
      solid(-15, 0, -30.0, 15, 3.6, -29.2, 'concrete', { tint: [0.84, 0.90, 0.96] });
      solid(-15, 0, 29.2, 15, 3.6, 30.0, 'concrete', { tint: [0.84, 0.90, 0.96] });

      // 中路冰脊中远距对狙通道（x: -10..10, z: -26..26）：低掩体 + 清晰长视线，出防风墙即可展开 42m 远距对狙！
      solid(-4.5, 0, -14.0, -1.5, 1.35, -13.0, 'ice');
      solid(1.5, 0, 13.0, 4.5, 1.35, 14.0, 'ice');
      solid(-11.0, 0, -18.0, -10.2, 3.6, -6.0, 'concrete', { tint: [0.82, 0.88, 0.96] });
      solid(-11.0, 0, 6.0, -10.2, 3.6, 18.0, 'concrete', { tint: [0.82, 0.88, 0.96] });
      solid(10.2, 0, -18.0, 11.0, 3.6, -6.0, 'concrete', { tint: [0.82, 0.88, 0.96] });
      solid(10.2, 0, 6.0, 11.0, 3.6, 18.0, 'concrete', { tint: [0.82, 0.88, 0.96] });

      // 西侧封闭恒温科研近路（x: -38..-22, z: -22..22）：完全遮挡中路狙击线，支持近距安全突进绕后！
      solid(-22.6, 0, -22.0, -22.0, 3.38, -6.0, 'concrete', { tint: [0.84, 0.90, 0.96] });
      solid(-22.6, 0, 6.0, -22.0, 3.38, 22.0, 'concrete', { tint: [0.84, 0.90, 0.96] });
      solid(-38.0, 0, -22.0, -37.4, 3.38, 22.0, 'concrete', { tint: [0.84, 0.90, 0.96] });
      // 廊顶（底面 y=3.40，高于隔墙 y1=3.38 严格留缝 20mm）
      solid(-38.0, 3.40, -22.0, -22.0, 3.80, 22.0, 'metal', { tint: [0.76, 0.84, 0.92] });
      // 廊内错位防爆隔板（近距交战掩体，杜绝直线穿廊狙击）
      solid(-37.2, 0, -8.5, -29.0, 2.8, -7.8, 'concrete', { tint: [0.86, 0.92, 0.98] });
      solid(-31.0, 0, 7.8, -22.8, 2.8, 8.5, 'concrete', { tint: [0.86, 0.92, 0.98] });
      if (interactiveDoor) {
        interactiveDoor({ id: 'polar_flank_door_n', hinge: [-22.3, 0, -5.92], closedDir: [0, 1], width: 1.7, height: 2.36, mat: 'metal' });
        interactiveDoor({ id: 'polar_flank_door_s', hinge: [-22.3, 0, 5.92], closedDir: [0, -1], width: 1.7, height: 2.36, mat: 'metal' });
      }
      breakable({ id: 'polar_lab_glass_1', min: [-22.35, 1.0, -16.5], max: [-22.25, 2.5, -12.5], hp: 35, kind: 'glass' });

      // 东侧冰原雷达高台（2F y=3.2，南北对称平缓坡道）
      solid(22.0, 2.85, -8.0, 36.0, 3.20, 8.0, 'metal', { top: 'concrete', tint: [0.82, 0.88, 0.96] });
      supportCol(solid, 22.8, -7.2, 0.45, 0, 2.85, 'darkmetal');
      supportCol(solid, 35.2, -7.2, 0.45, 0, 2.85, 'darkmetal');
      supportCol(solid, 22.8, 7.2, 0.45, 0, 2.85, 'darkmetal');
      supportCol(solid, 35.2, 7.2, 0.45, 0, 2.85, 'darkmetal');
      ramp(26.0, -20.0, 32.0, -8.0, 0, 3.2, 'z', 1, 'concrete', 0);
      ramp(26.0, 8.0, 32.0, 20.0, 0, 3.2, 'z', -1, 'concrete', 0);
      floorStrip(decor, 22.4, -7.6, 35.6, -7.4, 3.2, 'neon_cyan');

      // A / B 包点掩体
      crate(26.0, -23.0, 1.6, 0);
      crate(32.0, -26.0, 1.5, 0);
      crate(-28.0, -26.0, 1.6, 0);
      barrel(-22.0, -27.0, 0, [0.22, 0.56, 0.78]);
      barrel(22.0, 22.0, 0, [0.76, 0.30, 0.22]);
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -22, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -22, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(0, 0, 0), V(-30, 0, 0), V(29, 3.2, 0), V(26, 0, -22), V(-26, 0, -22),
        V(24, 0, 22), V(-26, 0, 24), V(0, 0, -22), V(0, 0, 22),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, 0, 0), top_mid: V(0, 0, 22), ct_mid: V(0, 0, -22),
        a_site: V(26, 0, -22), b_site: V(-26, 0, -25),
        flank_s: V(-30, 0, 16), flank_mid: V(-30, 0, 0), flank_n: V(-30, 0, -16),
        radar_2f: V(29, 3.2, 0),
      };
      const sites = {
        A: { min: [18, -32], max: [38, -14], center: V(26, 0, -22) },
        B: { min: [-38, -32], max: [-18, -14], center: V(-26, 0, -25) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(26, 0, -28, 26, 0, -10), hold(29, 3.2, -5, 26, 0, -22)],
        B: [hold(-26, 0, -29, -26, 0, -12), hold(-20, 0, -24, -30, 0, -14)],
        mid: [hold(0, 0, -24, 0, 0, 16), hold(-6, 0, -20, 4, 0, 18)],
      };
      const routes = {
        A: [['top_mid', 'radar_2f', 'a_site'], ['top_mid', 'mid', 'a_site']],
        B: [['flank_s', 'flank_mid', 'flank_n', 'b_site'], ['top_mid', 'mid', 'b_site']],
      };
      const callouts = [
        { name: 'CT 极地气象站', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 南破冰停泊区', x0: -18, x1: 18, z0: 30, z1: 42 },
        { name: '中路冰脊狙击线', x0: -10, x1: 10, z0: -28, z1: 28 },
        { name: '西侧恒温近路廊', x0: -38, x1: -22, z0: -22, z1: 22 },
        { name: '2F 雷达观测高台', x0: 21, x1: 37, z0: -9, z1: 9 },
        { name: 'A 补给冰坪', x0: 17, x1: 40, z0: -33, z1: -14 },
        { name: 'B 科研冷库', x0: -40, x1: -17, z0: -33, z1: -14 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.polar_outpost.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L04: abandoned_mall —— 废弃商场（中庭 + 4 向扶梯 + 外圈店铺 + 停车场；适配占点/捉迷藏）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'abandoned_mall',
      name: '废弃商场',
      en: 'ABANDONED MALL · ATRIUM',
      desc: '双层商业中庭、四向扶梯坡道、外圈商铺与南侧停车场 · 占点(A/B/C)与捉迷藏主场',
      conceptCode: 'L04',
      weather: 'default',
      accent: '#f59e0b',
      isNew: true,
      modes: ['domination', 'prophunt', 'comp', 'tdm', 'ffa', 'armsrace', 'zombie', 'heist'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 42, az: 200,
        exposure: 0.56, env: 0.46, sun: 2.95, sunColor: 0xffe4bc,
        hemi: 0.36, hemiSky: 0xb6ccf0, hemiGround: 0x766450,
        turbidity: 3.8, rayleigh: 1.5, mie: 0.004,
        ground: [0.46, 0.42, 0.36],
        fogColor: [0.76, 0.72, 0.65], fogDensity: 0.0022,
        tintHi: [0.010, 0.006, -0.004], tintLo: [-0.004, 0.002, 0.010],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, car, ramp, V, hold, props, SP, breakable, microProp } = ctx;

      // 1F 商场水磨石中庭 + 南侧混凝土停车场（严格分区零重叠）
      solid(-42, -0.4, -42, 42, 0, 22, 'mall_tile', { keepBottom: true, noShadow: true });
      solid(-42, -0.4, 22, 42, 0, 42, 'asphalt', { keepBottom: true, noShadow: true });
      addOuterWalls(solid, 42, 42, 7.6, 'concrete', [0.88, 0.85, 0.80]);
      addAirWalls(solid, 42, 42, 7.6, 12.0);

      // CT 北入口与 T 南停车场防直视隔断墙
      solid(-14, 0, -29.8, 14, 3.4, -29.0, 'plaster', { tint: [0.92, 0.88, 0.82] });
      solid(-14, 0, 28.0, 14, 3.4, 28.8, 'concrete', { tint: [0.78, 0.80, 0.82] });

      // 1F 中庭喷泉底座（C 占领点）+ 四角通高结构承重柱（彻底防止 2F 任何单点封死全部路线！）
      solid(-3.2, 0, -3.2, 3.2, 1.15, 3.2, 'trim', { tint: [0.88, 0.84, 0.78] });
      solid(-12.5, 0, -12.5, -10.5, 7.2, -10.5, 'concrete', { tint: [0.84, 0.80, 0.76] });
      solid(10.5, 0, -12.5, 12.5, 7.2, -10.5, 'concrete', { tint: [0.84, 0.80, 0.76] });
      solid(-12.5, 0, 10.5, -10.5, 7.2, 12.5, 'concrete', { tint: [0.84, 0.80, 0.76] });
      solid(10.5, 0, 10.5, 12.5, 7.2, 12.5, 'concrete', { tint: [0.84, 0.80, 0.76] });
      // 中庭 2F 视线遮挡横幅挡板（高挂立柱间，打断单点通视全图）
      solid(-10.4, 4.2, -11.9, -4.0, 6.2, -11.1, 'plaster', { tint: [0.86, 0.80, 0.72] });
      solid(4.0, 4.2, 11.1, 10.4, 6.2, 11.9, 'plaster', { tint: [0.86, 0.80, 0.72] });

      // 2F 环形商铺回廊甲板（围绕中央中庭天井 x∈[-14,14], z∈[-14,14] 四片精准拼接，零重叠！）
      solid(-34, 3.45, -24, 34, 3.80, -14, 'mall_tile', { tint: [0.92, 0.90, 0.86] });
      solid(-34, 3.45, 14, 34, 3.80, 22, 'mall_tile', { tint: [0.92, 0.90, 0.86] });
      solid(-34, 3.45, -14, -14, 3.80, 14, 'mall_tile', { tint: [0.92, 0.90, 0.86] });
      solid(14, 3.45, -14, 34, 3.80, 14, 'mall_tile', { tint: [0.92, 0.90, 0.86] });
      // 2F 外围承重柱（严格 y1=3.43 <= 3.45 - 0.02）
      for (const px of [-33, -22, 22, 33]) {
        for (const pz of [-23, -14.8, 14.8, 21.2]) {
          supportCol(solid, px, pz, 0.45, 0, 3.45, 'concrete', [0.82, 0.78, 0.74]);
        }
      }
      // 2F 商铺低栏与可碎橱窗玻璃
      breakable({ id: 'mall_rail_n', min: [-8.0, 3.82, -14.18], max: [8.0, 5.0, -14.04], hp: 35, kind: 'glass' });
      breakable({ id: 'mall_rail_s', min: [-8.0, 3.82, 14.04], max: [8.0, 5.0, 14.18], hp: 35, kind: 'glass' });
      floorStrip(decor, -13.6, -14.6, 13.6, -14.3, 3.80, 'neon_amber');
      floorStrip(decor, -13.6, 14.3, 13.6, 14.6, 3.80, 'neon_amber');

      // 4 条宽体商场自动扶梯坡道（南北东西四向连通 1F <-> 2F，完全避开出生隔墙，平缓坡度机器人畅行）
      ramp(22.0, 22.0, 28.0, 33.5, 0, 3.8, 'z', -1, 'metal', 0);
      ramp(-28.0, -35.5, -22.0, -24.0, 0, 3.8, 'z', 1, 'metal', 0);
      ramp(-40.5, -3.0, -34.0, 3.0, 0, 3.8, 'x', 1, 'metal', 0);
      ramp(34.0, -3.0, 40.5, 3.0, 0, 3.8, 'x', -1, 'metal', 0);

      // 外圈商铺隔墙（1F 东科技店 A / 西美食城 B）+ 南侧停车场车辆 + 丰富捉迷藏伪装参照物
      solid(18.0, 0, -10.0, 18.6, 3.43, -2.0, 'plaster', { tint: [0.92, 0.88, 0.84] });
      solid(-18.6, 0, -10.0, -18.0, 3.43, -2.0, 'plaster', { tint: [0.92, 0.88, 0.84] });
      crate(28.0, -18.0, 1.55, 0);
      crate(24.0, -6.0, 1.4, 0);
      crate(-28.0, -18.0, 1.55, 0);
      crate(-24.0, -6.0, 1.4, 0);
      crate(24.0, 6.0, 1.45, 3.8);
      crate(-24.0, 6.0, 1.45, 3.8);
      barrel(22.0, 10.0, 0, [0.78, 0.42, 0.16]);
      barrel(-22.0, 10.0, 0, [0.22, 0.56, 0.68]);
      car(-34.0, 33.0, true, [0.24, 0.42, 0.62]);
      car(34.0, 33.0, true, [0.72, 0.28, 0.24]);
      if (microProp) {
        microProp({ id: 'mall_cone_1', kind: 'decor', propType: 'cone', pos: [-8.0, 0, 26.0] });
        microProp({ id: 'mall_can_1', kind: 'decor', propType: 'can', pos: [6.0, 0, 4.0] });
        microProp({ id: 'mall_drum_1', kind: 'cover', propType: 'barrel', pos: [16.0, 0, 18.0] });
        microProp({ id: 'mall_barricade_1', kind: 'cover', propType: 'barricade', pos: [-16.0, 0, 18.0] });
      }
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -18, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -18, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(0, 0, 8), V(27, 0, -18), V(-27, 0, -18), V(24, 3.8, 0), V(-24, 3.8, 0),
        V(0, 3.8, -19), V(0, 3.8, 18), V(20, 0, 25), V(-20, 0, 25),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, 0, 7), top_mid: V(0, 0, 18), ct_mid: V(0, 0, -19),
        a_site: V(27, 0, -18), b_site: V(-27, 0, -18), c_site: V(0, 0, 7),
        balcony_e: V(24, 3.8, 0), balcony_w: V(-24, 3.8, 0), balcony_n: V(0, 3.8, -19), balcony_s: V(0, 3.8, 18),
        parking: V(0, 0, 31),
      };
      const sites = {
        A: { min: [20, -26], max: [38, -10], center: V(27, 0, -18) },
        B: { min: [-38, -26], max: [-20, -10], center: V(-27, 0, -18) },
        C: { min: [-10, -10], max: [10, 10], center: V(0, 0, 7) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(27, 0, -24, 24, 0, -8), hold(24, 3.8, -4, 27, 0, -18)],
        B: [hold(-27, 0, -24, -24, 0, -8), hold(-24, 3.8, -4, -27, 0, -18)],
        mid: [hold(0, 3.8, -18, 0, 0, 10), hold(8, 0, -8, -6, 0, 10)],
      };
      const routes = {
        A: [['top_mid', 'balcony_e', 'a_site'], ['top_mid', 'mid', 'a_site']],
        B: [['top_mid', 'balcony_w', 'b_site'], ['top_mid', 'mid', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北主入口', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 南停车场', x0: -42, x1: 42, z0: 22, z1: 42 },
        { name: 'C 中庭喷泉', x0: -14, x1: 14, z0: -14, z1: 14 },
        { name: 'A 东侧商铺', x0: 18, x1: 42, z0: -26, z1: 14 },
        { name: 'B 西侧美食城', x0: -42, x1: -18, z0: -26, z1: 14 },
        { name: '2F 环形扶梯廊', x0: -35, x1: 35, z0: -25, z1: 23 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.abandoned_mall.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(10, 0, 36), V(14, 0, 36), V(18, 0, 36), V(22, 0, 36)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L05: subway_station —— 地下铁（双站台 + 铁轨隧道 + 可穿行废弃列车车厢 + 维修转点道）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'subway_station',
      name: '地下铁',
      en: 'SUBWAY STATION · METRO',
      desc: '双侧瓷砖站台、下沉铁轨隧道、可进入穿行的废弃地铁车厢与快速维修转点道',
      conceptCode: 'L05',
      weather: 'default',
      accent: '#64748b',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'domination', 'heist'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 48, az: 190,
        exposure: 0.58, env: 0.44, sun: 2.35, sunColor: 0xdce8f8,
        hemi: 0.42, hemiSky: 0x829bb8, hemiGround: 0x303844,
        turbidity: 4.5, rayleigh: 0.8, mie: 0.004,
        ground: [0.22, 0.25, 0.30],
        fogColor: [0.16, 0.20, 0.26], fogDensity: 0.0034,
        tintHi: [-0.004, 0.004, 0.010], tintLo: [-0.006, 0.002, 0.010],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, ramp, V, hold, props, SP, interactiveDoor } = ctx;

      // 1F 站台与两端站厅地板（围绕中央下沉轨道井 x∈[-12,12], z∈[-26,26] 精准拼接，零重叠）
      solid(-42, -0.4, -42, 42, 0, -26, 'subway_tile', { keepBottom: true, noShadow: true });
      solid(-42, -0.4, 26, 42, 0, 42, 'subway_tile', { keepBottom: true, noShadow: true });
      solid(-42, -0.4, -26, -12, 0, 26, 'subway_tile', { keepBottom: true, noShadow: true });
      solid(12, -0.4, -26, 42, 0, 26, 'subway_tile', { keepBottom: true, noShadow: true });
      // 下沉铁轨隧道底板（y = -1.6 .. -1.2）及轨道井侧壁（顶面 y=-0.42 严格低于站厅底板 -0.40 达 20mm，零重叠）
      solid(-12.0, -1.6, -26.0, 12.0, -1.2, 26.0, 'asphalt', { keepBottom: true, noShadow: true });
      solid(-12.0, -1.2, -26.4, 12.0, -0.42, -26.0, 'concrete');
      solid(-12.0, -1.2, 26.0, 12.0, -0.42, 26.4, 'concrete');
      // 站台 -> 铁轨双向斜坡（南北两端各设宽坡道，方便快速穿轨与机器人寻路）
      ramp(-3.0, -26.0, 3.0, -20.0, -1.2, 0, 'z', -1, 'concrete', -1.2);
      ramp(-3.0, 20.0, 3.0, 26.0, -1.2, 0, 'z', 1, 'concrete', -1.2);
      // 站台盲道警示黄线（抬高 +0.026m，防共面）
      floorStrip(decor, -12.6, -25.5, -12.2, 25.5, 0, 'neon_amber');
      floorStrip(decor, 12.2, -25.5, 12.6, 25.5, 0, 'neon_amber');

      // 地铁站外墙与局部顶部拱梁（留中段高挑净空与通风采光）
      addOuterWalls(solid, 42, 42, 6.8, 'subway_tile', [0.84, 0.88, 0.92]);
      addAirWalls(solid, 42, 42, 6.8, 11.0);

      // CT / T 检票大厅视线隔墙（零出生直视）
      solid(-15, 0, -30.0, 15, 3.3, -29.2, 'subway_tile', { tint: [0.86, 0.90, 0.94] });
      solid(-15, 0, 29.2, 15, 3.3, 30.0, 'subway_tile', { tint: [0.86, 0.90, 0.94] });

      // 两列可进入穿行的废弃地铁车厢（分立内外碰撞壁、地板、车顶与多道侧门/端门！）
      const buildTrainCar = (x0, x1, z0, z1, tint) => {
        const floorY = -0.35; // 相对轨道高 0.85m，相对站台仅低 0.35m（可一步迈入！）
        const roofY0 = 2.25;
        const roofY1 = 2.55;
        const wallT = 0.24;
        // 车厢底板与车顶（零重叠）
        solid(x0, -1.2, z0, x1, floorY, z1, 'metal', { tint: [0.46, 0.50, 0.56] });
        solid(x0, roofY0, z0, x1, roofY1, z1, 'metal', { tint });
        // 左右车厢侧壁：在 z∈[-9,-5] 与 z∈[5,9] 留 4m 超宽双侧车门，支持站台<->车厢内部<->轨道穿行！
        const segs = [[z0, -9.0], [-5.0, 5.0], [9.0, z1]];
        for (const [sz0, sz1] of segs) {
          solid(x0, floorY, sz0, x0 + wallT, roofY0 - 0.02, sz1, 'metal', { tint });
          solid(x1 - wallT, floorY, sz0, x1, roofY0 - 0.02, sz1, 'metal', { tint });
        }
        // 前后端墙留 2.2m 宽贯穿端门
        const xm = (x0 + x1) * 0.5;
        solid(x0 + wallT, floorY, z0, xm - 1.1, roofY0 - 0.02, z0 + wallT, 'metal', { tint });
        solid(xm + 1.1, floorY, z0, x1 - wallT, roofY0 - 0.02, z0 + wallT, 'metal', { tint });
        solid(x0 + wallT, floorY, z1 - wallT, xm - 1.1, roofY0 - 0.02, z1, 'metal', { tint });
        solid(xm + 1.1, floorY, z1 - wallT, x1 - wallT, roofY0 - 0.02, z1, 'metal', { tint });
        // 站台进车厢微斜踏板（站台侧平滑过渡）
        const rampX0 = x0 < 0 ? x0 - 1.5 : x1;
        const rampX1 = x0 < 0 ? x0 : x1 + 1.5;
        ramp(rampX0, -8.8, rampX1, -5.2, floorY, 0, 'x', x0 < 0 ? -1 : 1, 'metal', floorY);
        ramp(rampX0, 5.2, rampX1, 8.8, floorY, 0, 'x', x0 < 0 ? -1 : 1, 'metal', floorY);
        // 车厢端门上下轨道坡道（轨道 y=-1.2 <-> 车厢地板 y=-0.35）
        ramp(xm - 1.0, z0 - 2.6, xm + 1.0, z0, -1.2, floorY, 'z', 1, 'metal', -1.2);
        ramp(xm - 1.0, z1, xm + 1.0, z1 + 2.6, -1.2, floorY, 'z', -1, 'metal', -1.2);
        // 车厢内部中央扶手柱（小尺寸装饰掩体）
        decor(xm - 0.12, floorY + 0.02, -0.12, xm + 0.12, roofY0 - 0.04, 0.12, 'darkmetal');
      };
      buildTrainCar(-10.2, -3.8, -15.0, 15.0, [0.24, 0.44, 0.62]);
      buildTrainCar(3.8, 10.2, -15.0, 15.0, [0.64, 0.34, 0.24]);

      // 东西两侧维修转点通道（x: -42..-35 与 x: 35..42，带动态门实现极速转点）
      solid(-35.4, 0, -24.0, -34.8, 3.6, -12.0, 'concrete', { tint: [0.76, 0.80, 0.84] });
      solid(-35.4, 0, -6.0, -34.8, 3.6, 6.0, 'concrete', { tint: [0.76, 0.80, 0.84] });
      solid(-35.4, 0, 12.0, -34.8, 3.6, 24.0, 'concrete', { tint: [0.76, 0.80, 0.84] });
      solid(34.8, 0, -24.0, 35.4, 3.6, -12.0, 'concrete', { tint: [0.76, 0.80, 0.84] });
      solid(34.8, 0, -6.0, 35.4, 3.6, 6.0, 'concrete', { tint: [0.76, 0.80, 0.84] });
      solid(34.8, 0, 12.0, 35.4, 3.6, 24.0, 'concrete', { tint: [0.76, 0.80, 0.84] });
      if (interactiveDoor) {
        interactiveDoor({ id: 'sub_svc_w', hinge: [-35.1, 0, -11.9], closedDir: [0, 1], width: 1.7, height: 2.36, mat: 'metal' });
        interactiveDoor({ id: 'sub_svc_e', hinge: [35.1, 0, -11.9], closedDir: [0, 1], width: 1.7, height: 2.36, mat: 'metal' });
      }

      // 2F 过街站厅天桥（x: -24..24, z: -2.6..2.6, y = 3.6）+ 东西平缓坡道
      solid(-24.0, 3.25, -2.6, 24.0, 3.60, 2.6, 'concrete', { top: 'subway_tile', tint: [0.84, 0.88, 0.92] });
      supportCol(solid, -14.0, -2.1, 0.4, 0, 3.25, 'darkmetal');
      supportCol(solid, -14.0, 2.1, 0.4, 0, 3.25, 'darkmetal');
      supportCol(solid, 14.0, -2.1, 0.4, 0, 3.25, 'darkmetal');
      supportCol(solid, 14.0, 2.1, 0.4, 0, 3.25, 'darkmetal');
      ramp(-24.0, 2.6, -18.5, 13.6, 0, 3.6, 'z', -1, 'concrete', 0);
      ramp(18.5, 2.6, 24.0, 13.6, 0, 3.6, 'z', -1, 'concrete', 0);

      // 站台掩体
      crate(24.0, -18.0, 1.55, 0);
      crate(-24.0, -18.0, 1.55, 0);
      barrel(28.0, -12.0, 0, [0.72, 0.28, 0.20]);
      barrel(-28.0, -12.0, 0, [0.24, 0.48, 0.68]);
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 34.72, y: 2.0, z: -18, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -34.72, y: 2.0, z: -18, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(-7.0, -0.35, 0), V(7.0, -0.35, 0), V(0, -1.2, 0), V(0, 3.6, 0),
        V(24, 0, -18), V(-24, 0, -18), V(38.5, 0, 0), V(-38.5, 0, 0), V(22, 0, 18),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, -1.2, 0), top_mid: V(0, 0, 28), ct_mid: V(0, 0, -28),
        a_site: V(24, 0, -18), b_site: V(-24, 0, -18),
        train_w: V(-7.0, -0.35, 0), train_e: V(7.0, -0.35, 0),
        svc_w: V(-38.5, 0, 0), svc_e: V(38.5, 0, 0),
        overpass: V(0, 3.6, 0),
      };
      const sites = {
        A: { min: [15, -26], max: [34, -10], center: V(24, 0, -18) },
        B: { min: [-34, -26], max: [-15, -10], center: V(-24, 0, -18) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(24, 0, -23, 24, 0, -6), hold(18, 0, -14, 8, -0.35, -7)],
        B: [hold(-24, 0, -23, -24, 0, -6), hold(-18, 0, -14, -8, -0.35, -7)],
        mid: [hold(0, 3.6, 0, 0, -1.2, 16), hold(-7, -0.35, -7, 7, -0.35, 7)],
      };
      const routes = {
        A: [['top_mid', 'train_e', 'a_site'], ['top_mid', 'svc_e', 'a_site']],
        B: [['top_mid', 'train_w', 'b_site'], ['top_mid', 'svc_w', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北检票厅', x0: -20, x1: 20, z0: -42, z1: -27 },
        { name: 'T 南检票厅', x0: -20, x1: 20, z0: 27, z1: 42 },
        { name: 'A 东站台', x0: 12, x1: 35, z0: -26, z1: 26 },
        { name: 'B 西站台', x0: -35, x1: -12, z0: -26, z1: 26 },
        { name: '铁轨隧道与废弃车厢', x0: -12, x1: 12, z0: -26, z1: 26 },
        { name: '东维修转点道', x0: 35, x1: 42, z0: -26, z1: 26 },
        { name: '西维修转点道', x0: -42, x1: -35, z0: -26, z1: 26 },
        { name: '2F 过街天桥', x0: -24, x1: 24, z0: -3, z1: 3 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.subway_station.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L06: island_resort —— 海上孤岛（度假广场 + 海景别墅 + 沙滩 sand + 浅水 water + 快节奏回防）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'island_resort',
      name: '海上孤岛',
      en: 'ISLAND RESORT · COVE',
      desc: '热带海岛度假村 · 椰林沙滩(sand)、浅水泻湖(water)、海景别墅与紧凑快节奏回防',
      conceptCode: 'L06',
      weather: 'sea',
      accent: '#14b8a6',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'domination', 'prophunt'],
      shadowBounds: { l: -50, r: 50, t: 50, b: -50 },
      lighting: {
        el: 48, az: 165,
        exposure: 0.50, env: 0.50, sun: 3.45, sunColor: 0xfff3de,
        hemi: 0.30, hemiSky: 0x8ee2ff, hemiGround: 0xa69470,
        turbidity: 1.9, rayleigh: 1.35, mie: 0.0028,
        ground: [0.72, 0.66, 0.50],
        fogColor: [0.68, 0.88, 0.92], fogDensity: 0.0016,
        tintHi: [0.006, 0.008, 0.004], tintLo: [-0.010, 0.006, 0.016],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, ramp, palm, V, hold, props, SP, surfaceZone, microProp } = ctx;

      // 1F 地表分区（西别墅石砖 + 中央度假木广场 + 东/南细沙滩，零重叠拼接）
      solid(-38, -0.4, -38, -14, 0, 18, 'tile', { keepBottom: true, noShadow: true, tint: [0.96, 0.92, 0.84] });
      solid(-14, -0.4, -14, 14, 0, 14, 'resort_wood', { keepBottom: true, noShadow: true });
      solid(-14, -0.4, -38, 38, 0, -14, 'sand', { keepBottom: true, noShadow: true });
      solid(14, -0.4, -14, 38, 0, 14, 'sand', { keepBottom: true, noShadow: true });
      solid(-38, -0.4, 18, -14, 0, 38, 'sand', { keepBottom: true, noShadow: true });
      solid(-14, -0.4, 14, 38, 0, 38, 'sand', { keepBottom: true, noShadow: true });
      // 外海环景防掉落低石堤 + 隐形海界墙
      addOuterWalls(solid, 38, 38, 2.2, 'sandstone', [0.92, 0.88, 0.80]);
      addAirWalls(solid, 38, 38, 2.2, 9.5);

      // F04 显式沙地与浅水地表区域（触发沙滩扬尘、沙地弹痕、浅水涟漪与水花！）
      if (surfaceZone) {
        surfaceZone({ id: 'island_sand_south', surface: 'sand', min: [-36, 0, 16], max: [26, 0.12, 36], noVis: true });
        surfaceZone({ id: 'island_sand_north', surface: 'sand', min: [-12, 0, -34], max: [26, 0.12, -16], noVis: true });
        surfaceZone({ id: 'island_water_lagoon_e', surface: 'water', min: [27.0, 0, -24.0], max: [37.5, 0.08, 24.0], waterLevel: 0.05 });
        surfaceZone({ id: 'island_water_cove_s', surface: 'water', min: [12.0, 0, 16.0], max: [27.0, 0.08, 28.0], waterLevel: 0.05 });
      }

      // CT / T 出生点度假亭遮挡屏（零直视）
      solid(-14, 0, -28.0, 14, 3.2, -27.2, 'plaster', { tint: [0.98, 0.94, 0.88] });
      solid(-14, 0, 27.2, 14, 3.2, 28.0, 'plaster', { tint: [0.98, 0.94, 0.88] });

      // 中央度假广场遮阳亭立柱与低掩体（保证 A <-> B 紧凑回防仅 5 秒！）
      solid(-4.2, 0, -1.2, 4.2, 1.4, 1.2, 'plaster', { tint: [0.96, 0.92, 0.84] });
      solid(-11.0, 0, -11.0, -9.8, 3.4, -9.8, 'resort_wood');
      solid(9.8, 0, -11.0, 11.0, 3.4, -9.8, 'resort_wood');
      solid(-11.0, 0, 9.8, -9.8, 3.4, 11.0, 'resort_wood');
      solid(9.8, 0, 9.8, 11.0, 3.4, 11.0, 'resort_wood');

      // 西侧海景别墅（B 包点附近 + 2F 露台 y=3.2）
      solid(-34, 0, -10, -22, 3.18, -9.4, 'plaster', { tint: [0.98, 0.94, 0.86] });
      solid(-34, 0, 6, -22, 3.18, 6.6, 'plaster', { tint: [0.98, 0.94, 0.86] });
      solid(-34, 3.20, -10, -22, 3.55, 6.6, 'resort_wood');
      ramp(-30.5, 6.6, -25.5, 16.0, 0, 3.55, 'z', -1, 'resort_wood', 0);

      // 东侧沙滩木屋（A 包点）+ 椰树 + 掩体箱桶
      solid(16, 0, -10, 16.6, 3.0, -2, 'resort_wood');
      solid(16, 0, 4, 16.6, 3.0, 12, 'resort_wood');
      crate(22.0, -18.0, 1.55, 0);
      crate(-22.0, -18.0, 1.55, 0);
      barrel(25.0, -12.0, 0, [0.16, 0.62, 0.58]);
      barrel(-25.0, -12.0, 0, [0.84, 0.48, 0.18]);
      palm(-16.0, 22.0, 6.4);
      palm(16.0, -28.0, 6.8);
      palm(24.0, 12.0, 6.2);
      palm(-32.0, -28.0, 6.6);
      if (microProp) {
        microProp({ id: 'island_can_1', kind: 'decor', propType: 'can', pos: [3.0, 0, 6.0], color: 0x14b8a6 });
        microProp({ id: 'island_barrel_1', kind: 'cover', propType: 'barrel', pos: [-12.0, 0, -16.0], color: 0x0ea5e9 });
      }
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 37.92, y: 1.8, z: -18, ry: -Math.PI / 2, s: 1.9 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -37.92, y: 1.8, z: -18, ry: Math.PI / 2, s: 1.9 });

      const spawns = makeStandardSpawns(V, -35.5, -32.5, 32.5, 35.5);
      spawns.DM = [
        V(0, 0, 6), V(22, 0, -18), V(-22, 0, -18), V(-28, 3.55, -2),
        V(32, 0, 0), V(0, 0, -20), V(18, 0, 20), V(-18, 0, 20),
      ];
      const points = {
        ct_spawn: V(0, 0, -34), t_spawn: V(0, 0, 34),
        mid: V(0, 0, 5), top_mid: V(0, 0, 20), ct_mid: V(0, 0, -20),
        a_site: V(22, 0, -18), b_site: V(-22, 0, -18),
        villa_2f: V(-28, 3.55, -2), lagoon_e: V(32, 0, 0), beach_s: V(0, 0, 23),
      };
      const sites = {
        A: { min: [15, -26], max: [32, -10], center: V(22, 0, -18) },
        B: { min: [-32, -26], max: [-15, -10], center: V(-22, 0, -18) },
      };
      const buyZones = { CT: { min: [-15, -37], max: [15, -29] }, T: { min: [-15, 29], max: [15, 37] } };
      const holds = {
        A: [hold(22, 0, -23, 20, 0, -6), hold(30, 0, -15, 16, 0, -18)],
        B: [hold(-22, 0, -23, -20, 0, -6), hold(-28, 3.55, -7, -22, 0, -18)],
        mid: [hold(0, 0, -22, 0, 0, 12), hold(10, 0, -6, -8, 0, 10)],
      };
      const routes = {
        A: [['top_mid', 'lagoon_e', 'a_site'], ['top_mid', 'mid', 'a_site']],
        B: [['top_mid', 'villa_2f', 'b_site'], ['top_mid', 'mid', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北悬崖入口', x0: -18, x1: 18, z0: -38, z1: -28 },
        { name: 'T 南阳光沙滩', x0: -38, x1: 38, z0: 24, z1: 38 },
        { name: '中央度假广场', x0: -14, x1: 14, z0: -14, z1: 14 },
        { name: 'A 浅水泻湖区', x0: 14, x1: 38, z0: -28, z1: 18 },
        { name: 'B 海景别墅区', x0: -38, x1: -14, z0: -28, z1: 18 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.island_resort.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(14, 0, -34), V(20, 0, -34), V(10, 0, -33), V(24, 0, -33)], T: [V(14, 0, 33), V(20, 0, 33), V(10, 0, 32), V(24, 0, 32)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L07: foundry_factory —— 熔炉工厂（钢铁厂 + 低频非闪烁熔炉光<=1.34 + 工业管道 + 机器人上下层坡道）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'foundry_factory',
      name: '熔炉工厂',
      en: 'FOUNDRY FACTORY · SMELTER',
      desc: '重型钢铁炉区、高架工业输气管与多层钢制栈道 · 防闪烁柔光与暗区高辨识度补光',
      conceptCode: 'L07',
      weather: 'embers',
      accent: '#f97316',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'domination', 'escape'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 38, az: 220,
        exposure: 0.58, env: 0.48, sun: 2.55, sunColor: 0xffc696,
        // 强化半球补光，确保厂房暗区人物轮廓依旧清晰可读！
        hemi: 0.46, hemiSky: 0x9aaec8, hemiGround: 0x523828,
        turbidity: 5.5, rayleigh: 1.2, mie: 0.005,
        ground: [0.26, 0.22, 0.20],
        fogColor: [0.22, 0.16, 0.14], fogDensity: 0.0032,
        tintHi: [0.012, 0.004, -0.006], tintLo: [0.004, 0.002, 0.008],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, container, ramp, V, hold, props, SP } = ctx;

      // 1F 重型钢铁厂房底板
      solid(-42, -0.4, -42, 42, 0, 42, 'foundry_floor', { keepBottom: true, noShadow: true });
      addOuterWalls(solid, 42, 42, 7.8, 'metal', [0.54, 0.50, 0.48]);
      addAirWalls(solid, 42, 42, 7.8, 12.0);

      // CT / T 出生点钢铁防火隔离墙（零直视）
      solid(-15, 0, -29.8, 15, 3.6, -29.0, 'metal', { tint: [0.58, 0.56, 0.54] });
      solid(-15, 0, 29.0, 15, 3.6, 29.8, 'metal', { tint: [0.58, 0.56, 0.54] });

      // 中央熔炉大厅：双座钢铁冶炼坩埚（furnace_glow 严格 emissiveIntensity: 1.24 <= 1.34，彻底无频闪！）
      solid(-8.0, 0, -3.5, -3.5, 2.4, 3.5, 'darkmetal');
      decor(-7.5, 2.42, -3.0, -4.0, 2.52, 3.0, 'furnace_glow', { ao: false, noShadow: true });
      solid(3.5, 0, -3.5, 8.0, 2.4, 3.5, 'darkmetal');
      decor(4.0, 2.42, -3.0, 7.5, 2.52, 3.0, 'furnace_glow', { ao: false, noShadow: true });
      // 高架工业管道（X 轴 y = 5.80..6.40，Z 轴 y = 6.50..7.10，净垂直间距 0.10m 零共面零重叠）
      decor(-40, 5.80, -10.5, 40, 6.40, -9.5, 'darkmetal', { tint: [0.68, 0.48, 0.34] });
      decor(-40, 5.80, 9.5, 40, 6.40, 10.5, 'darkmetal', { tint: [0.68, 0.48, 0.34] });
      decor(-14.5, 6.50, -40, -13.5, 7.10, 40, 'darkmetal', { tint: [0.58, 0.54, 0.50] });
      decor(13.5, 6.50, -40, 14.5, 7.10, 40, 'darkmetal', { tint: [0.58, 0.54, 0.50] });

      // 2F 多层金属环形栈道（y = 3.25..3.60）+ 4 条宽体平缓斜坡（确保机器人顺畅上下层导航！）
      solid(-28, 3.25, -14, -14, 3.60, 14, 'foundry_floor', { tint: [0.76, 0.78, 0.82] });
      solid(14, 3.25, -14, 28, 3.60, 14, 'foundry_floor', { tint: [0.76, 0.78, 0.82] });
      solid(-14, 3.25, -14, 14, 3.60, -9.5, 'foundry_floor', { tint: [0.76, 0.78, 0.82] });
      solid(-14, 3.25, 9.5, 14, 3.60, 14, 'foundry_floor', { tint: [0.76, 0.78, 0.82] });
      // 严守 AGENTS.md：2F 支撑钢柱顶面 3.23 <= 3.25 - 0.02
      for (const px of [-27.2, -14.8, 14.8, 27.2]) {
        for (const pz of [-13.2, 0, 13.2]) {
          supportCol(solid, px, pz, 0.42, 0, 3.25, 'darkmetal');
        }
      }
      // 4 条 1F <-> 2F 宽坡道（南北东西各两条，坡度 ~15.8°，机器人 100% 可寻路到达！）
      ramp(-23.5, 14.0, -18.5, 25.5, 0, 3.6, 'z', -1, 'foundry_floor', 0);
      ramp(18.5, 14.0, 23.5, 25.5, 0, 3.6, 'z', -1, 'foundry_floor', 0);
      ramp(-23.5, -25.5, -18.5, -14.0, 0, 3.6, 'z', 1, 'foundry_floor', 0);
      ramp(18.5, -25.5, 23.5, -14.0, 0, 3.6, 'z', 1, 'foundry_floor', 0);
      floorStrip(decor, -13.6, -9.8, 13.6, -9.6, 3.60, 'neon_amber');
      floorStrip(decor, -13.6, 9.6, 13.6, 9.8, 3.60, 'neon_amber');

      // A / B 包点钢铁加工区掩体
      container(30.0, -24.0, 34.0, -17.0, 2.5, [0.58, 0.34, 0.22]);
      container(-34.0, -24.0, -30.0, -17.0, 2.5, [0.34, 0.44, 0.54]);
      crate(27.5, -24.0, 1.55, 0);
      crate(-27.5, -24.0, 1.55, 0);
      crate(21.0, 0, 1.4, 3.6);
      crate(-21.0, 0, 1.4, 3.6);
      barrel(34.0, 6.0, 0, [0.80, 0.36, 0.14]);
      barrel(-34.0, 6.0, 0, [0.80, 0.36, 0.14]);
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -20, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -20, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(0, 0, 0), V(26, 0, -20), V(-26, 0, -20), V(21, 3.6, -6), V(-21, 3.6, -6),
        V(0, 3.6, -11.5), V(0, 3.6, 11.5), V(32, 0, 18), V(-32, 0, 18),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, 0, 0), top_mid: V(0, 0, 20), ct_mid: V(0, 0, -20),
        a_site: V(26, 0, -20), b_site: V(-26, 0, -20),
        catwalk_e: V(21, 3.6, -6), catwalk_w: V(-21, 3.6, -6),
        catwalk_n: V(0, 3.6, -11.5), catwalk_s: V(0, 3.6, 11.5),
      };
      const sites = {
        A: { min: [18, -30], max: [38, -12], center: V(26, 0, -20) },
        B: { min: [-38, -30], max: [-18, -12], center: V(-26, 0, -20) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(26, 0, -26, 26, 0, -8), hold(21, 3.6, -9, 26, 0, -20)],
        B: [hold(-26, 0, -26, -26, 0, -8), hold(-21, 3.6, -9, -26, 0, -20)],
        mid: [hold(0, 3.6, -11.5, 0, 0, 14), hold(0, 0, -18, 0, 0, 12)],
      };
      const routes = {
        A: [['top_mid', 'catwalk_e', 'a_site'], ['top_mid', 'mid', 'a_site']],
        B: [['top_mid', 'catwalk_w', 'b_site'], ['top_mid', 'mid', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北调度室', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 南原料卸货区', x0: -18, x1: 18, z0: 30, z1: 42 },
        { name: '中央熔炉大厅', x0: -14, x1: 14, z0: -14, z1: 14 },
        { name: '2F 高架钢栈道', x0: -29, x1: 29, z0: -15, z1: 15 },
        { name: 'A 东轧钢车间', x0: 16, x1: 42, z0: -32, z1: -10 },
        { name: 'B 西锻造车间', x0: -42, x1: -16, z0: -32, z1: -10 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.foundry_factory.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L08: ancient_courtyard —— 古城迷踪（中式庭院 + 青石巷 + 回廊 + 开放越墙投掷 + 纯视觉飞檐）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'ancient_courtyard',
      name: '古城迷踪',
      en: 'ANCIENT COURTYARD · ALLEY',
      desc: '中式四合庭院、青石长巷、朱红游廊与开放越墙投掷空域 · 纯视觉高净空飞檐零卡点',
      conceptCode: 'L08',
      weather: 'default',
      accent: '#ef4444',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'prophunt', 'knife_arena'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 36, az: 210,
        exposure: 0.54, env: 0.48, sun: 3.35, sunColor: 0xffe4b8,
        hemi: 0.30, hemiSky: 0xacc8ea, hemiGround: 0x7a6a58,
        turbidity: 3.2, rayleigh: 1.65, mie: 0.0035,
        ground: [0.46, 0.44, 0.42],
        fogColor: [0.84, 0.78, 0.70], fogDensity: 0.0020,
        tintHi: [0.012, 0.006, -0.006], tintLo: [-0.006, 0.002, 0.012],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, V, hold, props, SP } = ctx;

      // 1F 青石板庭院与长巷地面
      solid(-42, -0.4, -42, 42, 0, 42, 'bluestone', { keepBottom: true, noShadow: true });
      addOuterWalls(solid, 42, 42, 4.6, 'terracotta', [0.84, 0.80, 0.76]);
      addAirWalls(solid, 42, 42, 4.6, 12.0);

      // 中式影壁（CT 北大门与 T 南牌楼处，完全阻断出生直视且上方留足越墙投掷空间！）
      solid(-14.5, 0, -29.8, 14.5, 3.1, -29.0, 'terracotta', { tint: [0.86, 0.80, 0.76] });
      solid(-14.5, 0, 29.0, 14.5, 3.1, 29.8, 'terracotta', { tint: [0.86, 0.80, 0.76] });
      // 纯视觉中式飞檐瓦顶（decor = 零碰撞盒 noCollision: true，且高度 y=3.14..3.52 绝不卡人！）
      decor(-15.1, 3.14, -30.2, 15.1, 3.46, -28.6, 'terracotta', { tint: [0.44, 0.46, 0.50], noShadow: true });
      decor(-15.1, 3.14, 28.6, 15.1, 3.46, 30.2, 'terracotta', { tint: [0.44, 0.46, 0.50], noShadow: true });

      // 中央四合院院墙（高度严格 2.8m，上方完全开放供跨墙高抛烟闪雷！）
      // 西院墙（留北/中/南三门洞）
      solid(-14.6, 0, -16.0, -14.0, 2.8, -4.0, 'plaster', { tint: [0.92, 0.90, 0.86] });
      solid(-14.6, 0, 4.0, -14.0, 2.8, 16.0, 'plaster', { tint: [0.92, 0.90, 0.86] });
      // 东院墙（留对称门洞）
      solid(14.0, 0, -16.0, 14.6, 2.8, -4.0, 'plaster', { tint: [0.92, 0.90, 0.86] });
      solid(14.0, 0, 4.0, 14.6, 2.8, 16.0, 'plaster', { tint: [0.92, 0.90, 0.86] });
      // 北/南院墙（留中央 6m 宽垂花门）
      solid(-14.0, 0, -16.6, -3.5, 2.8, -16.0, 'plaster', { tint: [0.92, 0.90, 0.86] });
      solid(3.5, 0, -16.6, 14.0, 2.8, -16.0, 'plaster', { tint: [0.92, 0.90, 0.86] });
      solid(-14.0, 0, 16.0, -3.5, 2.8, 16.6, 'plaster', { tint: [0.92, 0.90, 0.86] });
      solid(3.5, 0, 16.0, 14.0, 2.8, 16.6, 'plaster', { tint: [0.92, 0.90, 0.86] });

      // 朱红回廊立柱与纯视觉飞檐挑顶（屋檐全程使用 decor() 且高悬 y=3.70..4.25，绝无意外碰撞！）
      for (const z of [-12, -6, 6, 12]) {
        solid(-10.8, 0, z - 0.28, -10.2, 3.65, z + 0.28, 'wood_timber');
        solid(10.2, 0, z - 0.28, 10.8, 3.65, z + 0.28, 'wood_timber');
      }
      decor(-14.8, 3.68, -16.8, -9.6, 4.10, -3.8, 'terracotta', { tint: [0.42, 0.44, 0.48], noShadow: true });
      decor(-14.8, 3.68, 3.8, -9.6, 4.10, 16.8, 'terracotta', { tint: [0.42, 0.44, 0.48], noShadow: true });
      decor(9.6, 3.68, -16.8, 14.8, 4.10, -3.8, 'terracotta', { tint: [0.42, 0.44, 0.48], noShadow: true });
      decor(9.6, 3.68, 3.8, 14.8, 4.10, 16.8, 'terracotta', { tint: [0.42, 0.44, 0.48], noShadow: true });
      // 中庭假山石亭基座（低掩体，保留四向开放投掷天空）
      solid(-2.6, 0, -2.6, 2.6, 1.35, 2.6, 'bluestone', { tint: [0.76, 0.80, 0.84] });

      // 东西青石长巷隔墙（高 2.8m 便于道具越墙支援包点）
      solid(-28.6, 0, -10.0, -28.0, 2.8, 10.0, 'plaster', { tint: [0.90, 0.88, 0.84] });
      solid(28.0, 0, -10.0, 28.6, 2.8, 10.0, 'plaster', { tint: [0.90, 0.88, 0.84] });
      decor(-29.0, 2.84, -10.3, -27.6, 3.16, 10.3, 'terracotta', { tint: [0.44, 0.46, 0.50], noShadow: true });
      decor(27.6, 2.84, -10.3, 29.0, 3.16, 10.3, 'terracotta', { tint: [0.44, 0.46, 0.50], noShadow: true });

      // A / B 包点木箱与酒坛掩体
      crate(24.0, -20.0, 1.55, 0);
      crate(31.0, -24.0, 1.45, 0);
      crate(-24.0, -20.0, 1.55, 0);
      crate(-31.0, -24.0, 1.45, 0);
      barrel(20.0, -15.0, 0, [0.68, 0.22, 0.18]);
      barrel(-20.0, -15.0, 0, [0.68, 0.22, 0.18]);
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -20, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -20, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(0, 0, 7), V(25, 0, -20), V(-25, 0, -20), V(21, 0, 0), V(-21, 0, 0),
        V(35, 0, 0), V(-35, 0, 0), V(0, 0, -22), V(0, 0, 22),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, 0, 7), top_mid: V(0, 0, 21), ct_mid: V(0, 0, -21),
        a_site: V(25, 0, -20), b_site: V(-25, 0, -20),
        alley_e: V(34, 0, 0), alley_w: V(-34, 0, 0),
        corridor_e: V(21, 0, 0), corridor_w: V(-21, 0, 0),
      };
      const sites = {
        A: { min: [18, -28], max: [36, -12], center: V(25, 0, -20) },
        B: { min: [-36, -28], max: [-18, -12], center: V(-25, 0, -20) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(25, 0, -25, 25, 0, -6), hold(35, 0, -18, 22, 0, -20)],
        B: [hold(-25, 0, -25, -25, 0, -6), hold(-35, 0, -18, -22, 0, -20)],
        mid: [hold(0, 0, -18, 0, 0, 12), hold(-7, 0, -8, 7, 0, 8)],
      };
      const routes = {
        A: [['top_mid', 'corridor_e', 'a_site'], ['top_mid', 'alley_e', 'a_site']],
        B: [['top_mid', 'corridor_w', 'b_site'], ['top_mid', 'alley_w', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北城门', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 南牌楼', x0: -18, x1: 18, z0: 30, z1: 42 },
        { name: '中央四合庭院', x0: -14, x1: 14, z0: -16, z1: 16 },
        { name: 'A 东书院', x0: 16, x1: 42, z0: -30, z1: -10 },
        { name: 'B 西茶楼', x0: -42, x1: -16, z0: -30, z1: -10 },
        { name: '东青石长巷', x0: 28, x1: 42, z0: -12, z1: 14 },
        { name: '西青石长巷', x0: -42, x1: -28, z0: -12, z1: 14 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.ancient_courtyard.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L09: abyssal_base —— 深海基地（不可破坏外舱舷窗 vs 可破坏内部玻璃 + 密闭气闸连廊）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'abyssal_base',
      name: '深海基地',
      en: 'ABYSSAL BASE · TRENCH',
      desc: '深海耐压观测舱与密闭气闸连廊 · 严格区分不可破坏耐压舷窗与可击碎内部实验玻璃',
      conceptCode: 'L09',
      weather: 'bio',
      accent: '#0284c7',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'escape', 'domination'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 40, az: 175,
        exposure: 0.56, env: 0.42, sun: 1.95, sunColor: 0x7ed4ff,
        hemi: 0.40, hemiSky: 0x3a8ac4, hemiGround: 0x162a3c,
        turbidity: 4.0, rayleigh: 0.4, mie: 0.004,
        ground: [0.08, 0.14, 0.20],
        fogColor: [0.05, 0.13, 0.22], fogDensity: 0.0038,
        tintHi: [-0.008, 0.008, 0.018], tintLo: [-0.006, 0.006, 0.016],
      },
    }, (ctx) => {
      const { solid, decor, crate, barrel, ramp, V, hold, props, SP, breakable, interactiveDoor } = ctx;

      // 1F 深海基地防滑实验甲板
      solid(-42, -0.4, -42, 42, 0, 42, 'lab_floor', { keepBottom: true, noShadow: true });
      addOuterWalls(solid, 42, 42, 6.8, 'abyss_hull', [0.80, 0.90, 1.0]);
      addAirWalls(solid, 42, 42, 6.8, 11.0);

      // CT / T 出生气闸防直视舱壁
      solid(-15, 0, -29.8, 15, 3.4, -29.0, 'abyss_hull', { tint: [0.84, 0.92, 1.0] });
      solid(-15, 0, 29.0, 15, 3.4, 29.8, 'abyss_hull', { tint: [0.84, 0.92, 1.0] });

      // 显式不可破坏的外舱耐压装饰舷窗（breakable: false，仅 4 扇单层低叠加成本）
      const addHullPorthole = (id, x0, y0, z0, x1, y1, z1) => {
        solid(x0, y0, z0, x1, y1, z1, 'glass', { noVis: true, breakable: false, hullViewport: true, viewportId: id });
        decor(x0, y0, z0, x1, y1, z1, 'hull_glass', { ao: false, noShadow: true });
      };
      addHullPorthole('abyss_hull_port_w1', -41.94, 1.4, -14.0, -41.80, 3.4, -6.0);
      addHullPorthole('abyss_hull_port_w2', -41.94, 1.4, 6.0, -41.80, 3.4, 14.0);
      addHullPorthole('abyss_hull_port_e1', 41.80, 1.4, -14.0, 41.94, 3.4, -6.0);
      addHullPorthole('abyss_hull_port_e2', 41.80, 1.4, 6.0, 41.94, 3.4, 14.0);

      // 密闭气闸连廊（中路双气闸 + 东西观测舱隔离壁，带按 E 动态气闸门）
      solid(-14.0, 0, -14.6, -4.5, 3.23, -14.0, 'abyss_hull');
      solid(4.5, 0, -14.6, 14.0, 3.23, -14.0, 'abyss_hull');
      solid(-14.0, 0, 14.0, -4.5, 3.23, 14.6, 'abyss_hull');
      solid(4.5, 0, 14.0, 14.0, 3.23, 14.6, 'abyss_hull');
      if (interactiveDoor) {
        interactiveDoor({ id: 'abyss_airlock_n', hinge: [-4.42, 0, -14.3], closedDir: [1, 0], width: 1.8, height: 2.36, mat: 'metal' });
        interactiveDoor({ id: 'abyss_airlock_s', hinge: [4.42, 0, 14.3], closedDir: [-1, 0], width: 1.8, height: 2.36, mat: 'metal' });
      }

      // 内部可破坏实验玻璃隔断（明确 breakable: true，位于气闸两侧观景廊与包点，严格控制透明叠加面数）
      breakable({ id: 'abyss_int_glass_w', min: [-14.2, 0.02, -8.0], max: [-14.0, 2.7, -2.0], hp: 35, kind: 'glass' });
      breakable({ id: 'abyss_int_glass_e', min: [14.0, 0.02, 2.0], max: [14.2, 2.7, 8.0], hp: 35, kind: 'glass' });
      breakable({ id: 'abyss_int_glass_a', min: [20.0, 0.02, -14.4], max: [25.0, 2.6, -14.2], hp: 35, kind: 'glass' });
      breakable({ id: 'abyss_int_glass_b', min: [-25.0, 0.02, -14.4], max: [-20.0, 2.6, -14.2], hp: 35, kind: 'glass' });

      // 2F 中央观察指挥廊桥（y = 3.25..3.60）+ 东西观测台 + 双向平缓坡道
      solid(-26.0, 3.25, -4.0, 26.0, 3.60, 4.0, 'abyss_hull', { top: 'lab_floor', tint: [0.84, 0.92, 1.0] });
      supportCol(solid, -14.0, -3.4, 0.42, 0, 3.25, 'darkmetal');
      supportCol(solid, -14.0, 3.4, 0.42, 0, 3.25, 'darkmetal');
      supportCol(solid, 14.0, -3.4, 0.42, 0, 3.25, 'darkmetal');
      supportCol(solid, 14.0, 3.4, 0.42, 0, 3.25, 'darkmetal');
      ramp(-25.0, 4.0, -20.0, 15.5, 0, 3.6, 'z', -1, 'abyss_hull', 0);
      ramp(20.0, 4.0, 25.0, 15.5, 0, 3.6, 'z', -1, 'abyss_hull', 0);
      floorStrip(decor, -25.4, -3.6, 25.4, -3.4, 3.60, 'neon_cyan');
      floorStrip(decor, -25.4, 3.4, 25.4, 3.6, 3.60, 'neon_cyan');

      // 包点与气闸掩体
      solid(-2.2, 0, -2.2, 2.2, 1.45, 2.2, 'abyss_hull');
      crate(26.0, -22.0, 1.55, 0);
      crate(-26.0, -22.0, 1.55, 0);
      barrel(32.0, -18.0, 0, [0.16, 0.56, 0.78]);
      barrel(-32.0, -18.0, 0, [0.16, 0.56, 0.78]);
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.72, y: 2.0, z: -22, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.72, y: 2.0, z: -22, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(0, 0, 6), V(24, 0, -20), V(-24, 0, -20), V(0, 3.6, 0),
        V(22, 3.6, 0), V(-22, 3.6, 0), V(32, 0, 12), V(-32, 0, 12),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, 0, 6), top_mid: V(0, 0, 20), ct_mid: V(0, 0, -20),
        a_site: V(24, 0, -20), b_site: V(-24, 0, -20),
        obs_deck_2f: V(0, 3.6, 0), obs_e: V(32, 0, 0), obs_w: V(-32, 0, 0),
      };
      const sites = {
        A: { min: [16, -29], max: [36, -15], center: V(24, 0, -20) },
        B: { min: [-36, -29], max: [-16, -15], center: V(-24, 0, -20) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(24, 0, -26, 24, 0, -10), hold(18, 3.6, -2, 24, 0, -20)],
        B: [hold(-24, 0, -26, -24, 0, -10), hold(-18, 3.6, -2, -24, 0, -20)],
        mid: [hold(0, 3.6, 0, 0, 0, 18), hold(0, 0, -18, 0, 0, 10)],
      };
      const routes = {
        A: [['top_mid', 'obs_e', 'a_site'], ['top_mid', 'mid', 'a_site']],
        B: [['top_mid', 'obs_w', 'b_site'], ['top_mid', 'mid', 'b_site']],
      };
      const callouts = [
        { name: 'CT 北潜艇对接舱', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 南深潜气闸厅', x0: -18, x1: 18, z0: 30, z1: 42 },
        { name: '2F 指挥观察廊桥', x0: -26, x1: 26, z0: -4, z1: 4 },
        { name: '中枢密闭气闸', x0: -14, x1: 14, z0: -15, z1: 15 },
        { name: 'A 东观测舱', x0: 15, x1: 42, z0: -30, z1: -10 },
        { name: 'B 西观测舱', x0: -42, x1: -15, z0: -30, z1: -10 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.abyssal_base.radarFloors,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });

    // ------------------------------------------------------------------
    //  L10: lost_station —— 失落空间站（深空战舰廊道 + 0.42g 局部失重交战区，严守深空渲染规范）
    // ------------------------------------------------------------------
    MapGen.registerMap({
      id: 'lost_station',
      name: '失落空间站',
      en: 'LOST STATION · ZERO-G',
      desc: '深空战舰装甲廊道与中枢 0.42g 局部失重交战舱 · 与跑酷赛道独立区分的立体射击战区',
      conceptCode: 'L10',
      hasLowGravity: true,
      weather: 'space',
      accent: '#8b5cf6',
      isNew: true,
      modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'domination', 'sniper_duel', 'zombie'],
      shadowBounds: { l: -54, r: 54, t: 54, b: -54 },
      lighting: {
        el: 34, az: 225,
        exposure: 0.54, env: 0.36, sun: 1.95, sunColor: 0xd4e2ff,
        hemi: 0.46, hemiSky: 0x6a8ad4, hemiGround: 0x241d34,
        turbidity: 1.4, rayleigh: 0.14, mie: 0.001,
        ground: [0.04, 0.05, 0.10],
        fogColor: [0.028, 0.036, 0.072], fogDensity: 0.0016,
        tintHi: [0.004, 0.004, 0.012], tintLo: [-0.004, 0.002, 0.014],
      },
    }, (ctx) => {
      const { solid, decor, crate, ramp, V, hold, props, SP, gravityZone, interactiveDoor, addOrbitalSky } = ctx;

      // 深空星空穹顶（weather: 'space' 自动隐藏白天 THREE.Sky；orbital_deck/orbital_wall 自带 BackSide 阴影防条纹）
      addOrbitalSky();

      // 1F 深空战舰主甲板（orbital_deck 已启用 shadowSide: THREE.BackSide！）
      solid(-42, -0.6, -42, 42, 0, 42, 'orbital_deck', { keepBottom: true, tint: [0.90, 0.94, 1.0] });
      // 外圈装甲防坠舱壁（边缘碰撞安全，确保战舰边界绝不穿模掉落；同时保留高空观测深空视野）
      addOuterWalls(solid, 42, 42, 3.6, 'orbital_wall', [0.88, 0.92, 1.0]);
      addAirWalls(solid, 42, 42, 3.6, 11.5);
      // 严守 AGENTS.md：深空细霓虹导引条全部使用 neon_* (HDR <= 1.34)，且出生点绝不放置眼高半透明柱墙！
      floorStrip(decor, -41.4, -41.4, 41.4, -41.2, 0, 'neon_cyan');
      floorStrip(decor, -41.4, 41.2, 41.4, 41.4, 0, 'neon_magenta');

      // CT / T 出生点装甲隔舱壁（完全阻断 CT<->T 出生直视）
      solid(-15, 0, -29.8, 15, 3.5, -29.0, 'orbital_wall', { tint: [0.90, 0.94, 1.0] });
      solid(-15, 0, 29.0, 15, 3.5, 29.8, 'orbital_wall', { tint: [0.90, 0.94, 1.0] });

      // 两侧标准重力(1.0g)战舰装甲廊道墙（x = ±16）
      solid(-16.6, 0, -22.0, -16.0, 3.23, -6.0, 'orbital_wall');
      solid(-16.6, 0, 6.0, -16.0, 3.23, 22.0, 'orbital_wall');
      solid(16.0, 0, -22.0, 16.6, 3.23, -6.0, 'orbital_wall');
      solid(16.0, 0, 6.0, 16.6, 3.23, 22.0, 'orbital_wall');
      if (interactiveDoor) {
        interactiveDoor({ id: 'lost_bulkhead_w', hinge: [-16.3, 0, -5.92], closedDir: [0, 1], width: 1.75, height: 2.36, mat: 'metal' });
        interactiveDoor({ id: 'lost_bulkhead_e', hinge: [16.3, 0, -5.92], closedDir: [0, 1], width: 1.75, height: 2.36, mat: 'metal' });
      }

      // 中央局部低重力交战舱（L10 核心：0.42g 失重场，离开此区域即时切回 1.0g 标准重力！）
      gravityZone({
        id: 'lost_grav_atrium',
        min: [-15.0, 0.0, -13.0],
        max: [15.0, 9.0, 13.0],
        gravityMul: 0.42,
        label: '低重力区 0.42g',
        color: 0x7c3aed,
        edgeColor: 0x38bdf8,
      });
      // 失重区贴地霓虹边界框（抬离甲板 +0.026m，清晰标识低重力边界，零共面闪烁）
      floorStrip(decor, -15.0, -13.0, 15.0, -12.82, 0, 'neon_cyan');
      floorStrip(decor, -15.0, 12.82, 15.0, 13.0, 0, 'neon_cyan');
      floorStrip(decor, -15.0, -12.78, -14.82, 12.78, 0, 'neon_magenta');
      floorStrip(decor, 14.82, -12.78, 15.0, 12.78, 0, 'neon_magenta');

      // 失重舱中央悬浮磁力战术掩体与 2F 环舱观测甲板（y = 3.25..3.60）
      solid(-2.4, 0, -2.4, 2.4, 1.5, 2.4, 'orbital_wall');
      solid(-28.0, 3.25, -12.0, -16.0, 3.60, 12.0, 'orbital_deck', { keepBottom: true, tint: [0.90, 0.94, 1.0] });
      solid(16.0, 3.25, -12.0, 28.0, 3.60, 12.0, 'orbital_deck', { keepBottom: true, tint: [0.90, 0.94, 1.0] });
      solid(-16.0, 3.25, -12.0, 16.0, 3.60, -8.5, 'orbital_deck', { keepBottom: true, tint: [0.90, 0.94, 1.0] });
      solid(-16.0, 3.25, 8.5, 16.0, 3.60, 12.0, 'orbital_deck', { keepBottom: true, tint: [0.90, 0.94, 1.0] });
      // 严守 AGENTS.md：支撑柱顶面 y1 = 3.23 <= 3.25 - 0.02
      for (const px of [-27.2, 27.2]) {
        for (const pz of [-11.2, 11.2]) {
          supportCol(solid, px, pz, 0.45, 0, 3.25, 'orbital_wall');
        }
      }
      // 南北东西平滑上行坡道（玩家在失重舱内可直接低重力跳上 2F，机器人也可顺坡道稳步上下！）
      ramp(-24.5, 12.0, -19.5, 23.5, 0, 3.6, 'z', -1, 'orbital_deck', 0);
      ramp(19.5, 12.0, 24.5, 23.5, 0, 3.6, 'z', -1, 'orbital_deck', 0);
      ramp(-24.5, -23.5, -19.5, -12.0, 0, 3.6, 'z', 1, 'orbital_deck', 0);
      ramp(19.5, -23.5, 24.5, -12.0, 0, 3.6, 'z', 1, 'orbital_deck', 0);

      // A / B 舰舱反应堆包点掩体
      crate(26.0, -22.0, 1.55, 0);
      crate(33.0, -16.0, 1.5, 0);
      crate(-26.0, -22.0, 1.55, 0);
      crate(-33.0, -16.0, 1.5, 0);
      crate(22.0, 0, 1.4, 3.6);
      crate(-22.0, 0, 1.4, 3.6);
      if (SP && SP.siteA) props.signs.push({ tex: SP.siteA, x: 41.92, y: 2.0, z: -20, ry: -Math.PI / 2, s: 2.0 });
      if (SP && SP.siteB) props.signs.push({ tex: SP.siteB, x: -41.92, y: 2.0, z: -20, ry: Math.PI / 2, s: 2.0 });

      const spawns = makeStandardSpawns(V);
      spawns.DM = [
        V(0, 0, 6), V(0, 0, -6), V(26, 0, -20), V(-26, 0, -20),
        V(0, 3.6, -10.2), V(0, 3.6, 10.2), V(22, 3.6, 0), V(-22, 3.6, 0),
      ];
      const points = {
        ct_spawn: V(0, 0, -36), t_spawn: V(0, 0, 36),
        mid: V(0, 0, 6), zero_g_core: V(0, 0, 6), top_mid: V(0, 0, 20), ct_mid: V(0, 0, -20),
        a_site: V(26, 0, -20), b_site: V(-26, 0, -20),
        deck_2f_n: V(0, 3.6, -10.2), deck_2f_s: V(0, 3.6, 10.2),
        corridor_e: V(33, 0, 0), corridor_w: V(-33, 0, 0),
      };
      const sites = {
        A: { min: [18, -30], max: [38, -12], center: V(26, 0, -20) },
        B: { min: [-38, -30], max: [-18, -12], center: V(-26, 0, -20) },
      };
      const buyZones = { CT: { min: [-16, -41], max: [16, -32] }, T: { min: [-16, 32], max: [16, 41] } };
      const holds = {
        A: [hold(26, 0, -26, 26, 0, -8), hold(22, 3.6, -8, 26, 0, -20)],
        B: [hold(-26, 0, -26, -26, 0, -8), hold(-22, 3.6, -8, -26, 0, -20)],
        mid: [hold(0, 3.6, -10.2, 0, 0, 12), hold(0, 0, -16, 0, 0, 12)],
      };
      const routes = {
        A: [['top_mid', 'corridor_e', 'a_site'], ['top_mid', 'zero_g_core', 'a_site']],
        B: [['top_mid', 'corridor_w', 'b_site'], ['top_mid', 'zero_g_core', 'b_site']],
      };
      const callouts = [
        { name: 'CT 舰桥指挥舱', x0: -18, x1: 18, z0: -42, z1: -30 },
        { name: 'T 机库突击舱', x0: -18, x1: 18, z0: 30, z1: 42 },
        { name: '失重反应中枢 (0.42g)', x0: -15, x1: 15, z0: -13, z1: 13 },
        { name: '2F 环舱观测甲板', x0: -28, x1: 28, z0: -12, z1: 12 },
        { name: 'A 东武器舱', x0: 18, x1: 42, z0: -30, z1: -12 },
        { name: 'B 西能源舱', x0: -42, x1: -18, z0: -30, z1: -12 },
      ];
      return {
        spawns, points, sites, buyZones, holds, routes, callouts,
        radarFloors: MAP_ENRICHMENT.lost_station.radarFloors,
        hasLowGravity: true,
        wingmanSite: 'A',
        wingmanSpawns: { CT: [V(16, 0, -36), V(22, 0, -36), V(12, 0, -35), V(26, 0, -35)], T: [V(18, 0, 35), V(24, 0, 35), V(14, 0, 34), V(28, 0, 34)] },
        voidY: -10, fallY: -10,
        skipAutoFloor: true, skipAutoBuildings: true, skipSkyline: true, skipMountains: true,
      };
    });
  }

  // ====================================================================
  //  MapsV9 公共接口（供 C07 大厅 3D 背景、C08 加载页、Q06 雷达与 L10 失重 HUD 调用）
  // ====================================================================
  function normalizeMapId(raw, fallback = 'dust') {
    const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (clean && typeof MapGen !== 'undefined' && MapGen.MAP_BY_ID && MapGen.MAP_BY_ID[clean]) return clean;
    if (clean && Object.prototype.hasOwnProperty.call(MAP_ENRICHMENT, clean)) return clean;
    return fallback;
  }

  function isValidMapId(raw) {
    const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!clean) return false;
    if (typeof MapGen !== 'undefined' && MapGen.MAP_BY_ID && MapGen.MAP_BY_ID[clean]) return true;
    return Object.prototype.hasOwnProperty.call(MAP_ENRICHMENT, clean);
  }

  // C08 (#35): 全 19 张地图的确定性实景战术预览图生成器（SVG Data URL，零网络 404，含专属天际线/地貌/氛围/包点轮廓，绝不展示敌方出生区）
  const SCENE_PREVIEW_CACHE = new Map();

  function escSvg(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildSceneSilhouette(mapId, accent, floorTint) {
    switch (mapId) {
      case 'dust':
        return `<path d="M0 240 L70 198 L130 212 L185 162 L245 162 L265 188 L330 176 L390 128 L420 128 L440 165 L520 170 L580 142 L640 184 L740 172 L800 205 L800 360 L0 360 Z" fill="${floorTint}" opacity="0.88"/>` +
          `<rect x="200" y="185" width="38" height="58" rx="19" fill="#1a120a" opacity="0.65"/>` +
          `<path d="M405 92 L416 128 L394 128 Z" fill="${accent}" opacity="0.72"/>`;
      case 'frost':
      case 'polar_outpost':
        return `<polygon points="0,255 110,140 210,215 335,105 455,200 580,118 710,196 800,155 800,360 0,360" fill="${floorTint}" opacity="0.88"/>` +
          `<polygon points="110,140 145,176 92,174" fill="#e6f4ff" opacity="0.62"/>` +
          `<polygon points="335,105 378,150 302,150" fill="#e6f4ff" opacity="0.7"/>` +
          `<circle cx="560" cy="192" r="24" fill="none" stroke="${accent}" stroke-width="2.2" opacity="0.85"/>` +
          `<line x1="560" y1="168" x2="578" y2="148" stroke="${accent}" stroke-width="2.2" opacity="0.85"/>`;
      case 'harbor':
      case 'neon_harbor':
        return `<rect x="0" y="248" width="800" height="112" fill="#08131f" opacity="0.88"/>` +
          `<path d="M90 248 L90 112 L215 112 L215 130 L110 130 L110 248 Z M520 248 L520 96 L675 96 L675 116 L544 116 L544 248 Z" fill="${floorTint}" opacity="0.92"/>` +
          `<rect x="165" y="198" width="110" height="50" fill="${accent}" opacity="0.52"/>` +
          `<rect x="310" y="210" width="96" height="38" fill="${floorTint}" opacity="0.95"/>` +
          `<rect x="430" y="186" width="82" height="62" fill="${accent}" opacity="0.38"/>` +
          `<line x1="0" y1="274" x2="800" y2="274" stroke="${accent}" stroke-width="1.4" stroke-dasharray="14 10" opacity="0.55"/>`;
      case 'mars':
        return `<path d="M0 242 L95 190 L215 190 L260 222 L385 168 L515 168 L568 206 L690 176 L800 218 L800 360 L0 360 Z" fill="${floorTint}" opacity="0.9"/>` +
          `<path d="M290 242 A95 62 0 0 1 480 242 Z" fill="none" stroke="${accent}" stroke-width="2.5" opacity="0.82"/>` +
          `<line x1="335" y1="189" x2="335" y2="242" stroke="${accent}" stroke-width="1.2" opacity="0.5"/>` +
          `<line x1="435" y1="189" x2="435" y2="242" stroke="${accent}" stroke-width="1.2" opacity="0.5"/>`;
      case 'ship':
        return `<rect x="0" y="255" width="800" height="105" fill="#0a243d" opacity="0.92"/>` +
          `<path d="M70 255 L110 210 L690 210 L735 255 Z" fill="${floorTint}" opacity="0.94"/>` +
          `<rect x="290" y="138" width="160" height="72" fill="#182b3e" opacity="0.92"/>` +
          `<rect x="315" y="156" width="110" height="16" fill="${accent}" opacity="0.72"/>` +
          `<line x1="370" y1="88" x2="370" y2="138" stroke="${accent}" stroke-width="2.4" opacity="0.8"/>`;
      case 'skyline':
        return `<rect x="55" y="102" width="84" height="258" fill="${floorTint}" opacity="0.9"/>` +
          `<rect x="165" y="76" width="102" height="284" fill="#132238" opacity="0.94"/>` +
          `<rect x="515" y="88" width="108" height="272" fill="#132238" opacity="0.94"/>` +
          `<rect x="650" y="128" width="90" height="232" fill="${floorTint}" opacity="0.88"/>` +
          `<rect x="267" y="152" width="248" height="18" fill="${accent}" opacity="0.74"/>` +
          `<ellipse cx="391" cy="118" rx="44" ry="10" fill="none" stroke="${accent}" stroke-width="2" opacity="0.85"/>` +
          `<text x="391" y="122" text-anchor="middle" fill="${accent}" font-size="11" font-family="monospace" font-weight="700">H</text>`;
      case 'biolab':
        return `<rect x="0" y="244" width="800" height="116" fill="#091d22" opacity="0.92"/>` +
          `<rect x="150" y="128" width="56" height="116" rx="10" fill="none" stroke="${accent}" stroke-width="2.4" opacity="0.85"/>` +
          `<rect x="372" y="110" width="56" height="134" rx="10" fill="none" stroke="${accent}" stroke-width="2.4" opacity="0.85"/>` +
          `<rect x="594" y="128" width="56" height="116" rx="10" fill="none" stroke="${accent}" stroke-width="2.4" opacity="0.85"/>` +
          `<rect x="158" y="168" width="40" height="72" rx="6" fill="${accent}" opacity="0.34"/>` +
          `<rect x="380" y="148" width="40" height="92" rx="6" fill="${accent}" opacity="0.4"/>` +
          `<rect x="602" y="172" width="40" height="68" rx="6" fill="${accent}" opacity="0.34"/>`;
      case 'orbital':
      case 'iwanna':
      case 'lost_station':
        return `<circle cx="625" cy="108" r="46" fill="${accent}" opacity="0.22"/>` +
          `<ellipse cx="625" cy="108" rx="84" ry="18" transform="rotate(-14 625 108)" fill="none" stroke="${accent}" stroke-width="2" opacity="0.65"/>` +
          `<path d="M60 240 L210 212 L340 226 L460 198 L610 218 L740 192 L740 224 L60 264 Z" fill="${floorTint}" opacity="0.92"/>` +
          `<circle cx="395" cy="176" r="34" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="8 6" opacity="0.78"/>`;
      case 'citadel':
        return `<polygon points="0,360 0,220 95,172 145,210 230,132 300,192 400,108 500,192 570,132 655,210 705,172 800,220 800,360" fill="${floorTint}" opacity="0.92"/>` +
          `<path d="M356 260 A44 44 0 0 1 444 260 L444 310 L356 310 Z" fill="${accent}" opacity="0.38"/>`;
      case 'abandoned_mall':
        return `<path d="M80 250 L80 145 Q400 72 720 145 L720 250 Z" fill="none" stroke="${accent}" stroke-width="2.2" opacity="0.75"/>` +
          `<rect x="0" y="246" width="800" height="114" fill="${floorTint}" opacity="0.88"/>` +
          `<line x1="150" y1="246" x2="295" y2="178" stroke="${accent}" stroke-width="3" opacity="0.7"/>` +
          `<line x1="650" y1="246" x2="505" y2="178" stroke="${accent}" stroke-width="3" opacity="0.7"/>` +
          `<rect x="295" y="176" width="210" height="10" fill="${accent}" opacity="0.58"/>`;
      case 'subway_station':
        return `<path d="M40 275 A360 185 0 0 1 760 275" fill="none" stroke="${accent}" stroke-width="2.2" opacity="0.65"/>` +
          `<rect x="0" y="255" width="800" height="105" fill="${floorTint}" opacity="0.9"/>` +
          `<rect x="235" y="178" width="330" height="76" rx="12" fill="#18222e" stroke="${accent}" stroke-width="2" opacity="0.9"/>` +
          `<rect x="262" y="196" width="66" height="28" rx="4" fill="${accent}" opacity="0.45"/>` +
          `<rect x="366" y="196" width="66" height="28" rx="4" fill="${accent}" opacity="0.45"/>` +
          `<rect x="470" y="196" width="66" height="28" rx="4" fill="${accent}" opacity="0.45"/>`;
      case 'island_resort':
        return `<rect x="0" y="248" width="800" height="112" fill="#0f5f68" opacity="0.85"/>` +
          `<path d="M0 248 Q210 198 415 232 Q615 190 800 242 L800 272 L0 272 Z" fill="${floorTint}" opacity="0.88"/>` +
          `<rect x="470" y="182" width="115" height="52" fill="#e2e8f0" opacity="0.72"/>` +
          `<polygon points="462,182 528,150 594,182" fill="${accent}" opacity="0.82"/>` +
          `<path d="M188 232 Q194 176 210 148 M210 148 Q174 146 154 166 M210 148 Q236 138 258 158 M210 148 Q192 126 168 134" fill="none" stroke="${accent}" stroke-width="3" opacity="0.85"/>`;
      case 'foundry_factory':
        return `<rect x="0" y="248" width="800" height="112" fill="${floorTint}" opacity="0.92"/>` +
          `<rect x="120" y="96" width="54" height="152" fill="#231c1a" opacity="0.92"/>` +
          `<rect x="215" y="118" width="62" height="130" fill="#231c1a" opacity="0.92"/>` +
          `<rect x="545" y="102" width="70" height="146" fill="#231c1a" opacity="0.92"/>` +
          `<rect x="330" y="170" width="160" height="78" fill="#1c1412" stroke="${accent}" stroke-width="2"/>` +
          `<rect x="358" y="198" width="104" height="36" rx="4" fill="${accent}" opacity="0.65"/>` +
          `<line x1="174" y1="158" x2="545" y2="158" stroke="${accent}" stroke-width="2.2" opacity="0.72"/>`;
      case 'ancient_courtyard':
        return `<rect x="0" y="248" width="800" height="112" fill="${floorTint}" opacity="0.9"/>` +
          `<path d="M190 176 Q400 112 610 176 L580 186 L220 186 Z" fill="#1e242c" stroke="${accent}" stroke-width="2"/>` +
          `<path d="M245 138 Q400 88 555 138 L530 146 L270 146 Z" fill="#1e242c" stroke="${accent}" stroke-width="1.8"/>` +
          `<rect x="255" y="186" width="290" height="62" fill="#2b2622" opacity="0.88"/>` +
          `<circle cx="400" cy="222" r="24" fill="${accent}" opacity="0.34" stroke="${accent}" stroke-width="2"/>`;
      case 'abyssal_base':
        return `<rect x="0" y="246" width="800" height="114" fill="${floorTint}" opacity="0.92"/>` +
          `<circle cx="215" cy="176" r="44" fill="#062236" stroke="${accent}" stroke-width="3"/>` +
          `<circle cx="400" cy="168" r="52" fill="#062236" stroke="${accent}" stroke-width="3.2"/>` +
          `<circle cx="585" cy="176" r="44" fill="#062236" stroke="${accent}" stroke-width="3"/>` +
          `<circle cx="385" cy="154" r="7" fill="${accent}" opacity="0.55"/>` +
          `<circle cx="416" cy="176" r="5" fill="${accent}" opacity="0.45"/>`;
      default:
        return `<polygon points="0,250 160,175 320,210 510,150 690,198 800,170 800,360 0,360" fill="${floorTint}" opacity="0.88"/>`;
    }
  }

  function renderMapScenePreview(id) {
    const mapId = normalizeMapId(id, 'dust');
    if (SCENE_PREVIEW_CACHE.has(mapId)) return SCENE_PREVIEW_CACHE.get(mapId);
    const base = (typeof MapGen !== 'undefined' && MapGen.MAP_BY_ID && MapGen.MAP_BY_ID[mapId]) || null;
    const extra = MAP_ENRICHMENT[mapId] || MAP_ENRICHMENT.dust;
    const bd = extra.backdrop || {};
    const skyTop = typeof bd.skyTop === 'string' ? bd.skyTop : '#0f172a';
    const skyBottom = typeof bd.skyBottom === 'string' ? bd.skyBottom : '#1e293b';
    const accent = (base && base.accent) || extra.accent || '#38bdf8';
    const floorTint = typeof bd.floorTint === 'string' ? bd.floorTint : '#263244';
    const isSpace = !!bd.isSpace;
    const sites = Array.isArray(extra.sitesPreview) ? extra.sitesPreview : [];
    const name = escSvg((base && base.name) || mapId);
    const en = escSvg((base && base.en) || mapId.toUpperCase());

    const starsSvg = isSpace
      ? `<g fill="#ffffff" opacity="0.72"><circle cx="72" cy="48" r="1.4"/><circle cx="154" cy="82" r="1.1"/><circle cx="242" cy="36" r="1.6"/><circle cx="348" cy="64" r="1.2"/><circle cx="468" cy="44" r="1.5"/><circle cx="536" cy="86" r="1.1"/><circle cx="718" cy="54" r="1.4"/><circle cx="760" cy="112" r="1.2"/></g>`
      : `<circle cx="660" cy="86" r="42" fill="${accent}" opacity="0.18"/>`;

    const sitePins = sites.map((s, idx) => {
      const sx = Math.round(280 + idx * 140 + (Number(s.x) || 0) * 1.4);
      const sy = Math.round(278 + (Number(s.z) || 0) * 0.45);
      const cx = Math.max(96, Math.min(704, sx));
      const cy = Math.max(256, Math.min(324, sy));
      return `<g opacity="0.9"><circle cx="${cx}" cy="${cy}" r="11" fill="rgba(8,12,20,0.75)" stroke="${accent}" stroke-width="1.8"/><text x="${cx}" y="${cy + 4}" text-anchor="middle" fill="#f8fafc" font-size="11" font-family="monospace" font-weight="700">${escSvg(s.id || 'A')}</text></g>`;
    }).join('');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 360" width="800" height="360">` +
      `<defs>` +
      `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${skyTop}"/><stop offset="100%" stop-color="${skyBottom}"/></linearGradient>` +
      `<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="rgba(6,10,18,0)"/><stop offset="100%" stop-color="rgba(6,10,18,0.72)"/></linearGradient>` +
      `</defs>` +
      `<rect width="800" height="360" fill="url(#sky)"/>` +
      starsSvg +
      `<g stroke="${accent}" stroke-opacity="0.14" stroke-width="1">` +
      `<line x1="0" y1="292" x2="800" y2="292"/><line x1="0" y1="326" x2="800" y2="326"/>` +
      `<line x1="200" y1="248" x2="120" y2="360"/><line x1="400" y1="248" x2="400" y2="360"/><line x1="600" y1="248" x2="680" y2="360"/>` +
      `</g>` +
      buildSceneSilhouette(mapId, accent, floorTint) +
      `<rect width="800" height="360" fill="url(#fade)"/>` +
      sitePins +
      `<text x="772" y="34" text-anchor="end" fill="${accent}" font-size="11" font-family="monospace" letter-spacing="2" opacity="0.82">${en} // ${name}</text>` +
      `</svg>`;
    const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    SCENE_PREVIEW_CACHE.set(mapId, dataUrl);
    return dataUrl;
  }

  function buildEnrichedMeta(id) {
    const mapId = normalizeMapId(id, 'dust');
    const base = (typeof MapGen !== 'undefined' && MapGen.MAP_BY_ID && MapGen.MAP_BY_ID[mapId]) || null;
    const extra = MAP_ENRICHMENT[mapId] || MAP_ENRICHMENT.dust;
    const name = (base && base.name) || mapId;
    const en = (base && base.en) || mapId.toUpperCase();
    const desc = (base && base.desc) || '';
    const accent = (base && base.accent) || extra.accent || '#38bdf8';
    const weather = (base && base.weather) || extra.weather || 'default';
    const modes = (base && base.modes) || ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace'];
    const tips = Array.isArray(extra.tips) ? extra.tips.slice() : ['合理利用掩体与投掷物协同推进。'];
    const radarFloors = Array.isArray(extra.radarFloors)
      ? extra.radarFloors.map((f) => Object.assign({}, f))
      : [{ id: '1F', label: '1F 主层', minY: -2, maxY: 4, y: 0 }];
    const backdrop = Object.assign({
      id: mapId,
      cssGradient: extra.gradient || 'linear-gradient(135deg, #0d1624 0%, #1c3148 100%)',
    }, extra.backdrop || {});
    const preview = {
      id: mapId,
      name,
      en,
      desc,
      accent,
      weather,
      gradient: extra.gradient || backdrop.cssGradient,
      badge: extra.badge || '',
      imageUrl: extra.imageUrl || renderMapScenePreview(mapId),
      fallbackText: `${name} · ${en}${desc ? ' — ' + desc : ''}`,
      tips,
      sites: Array.isArray(extra.sitesPreview) ? extra.sitesPreview.map((s) => Object.assign({}, s)) : [],
      radarFloors,
    };
    return {
      id: mapId,
      name,
      en,
      desc,
      accent,
      weather,
      modes: modes.slice(),
      conceptCode: extra.conceptCode || null,
      isUpgrade: !!extra.isUpgrade,
      hasLowGravity: !!(extra.hasLowGravity || (base && base.hasLowGravity)),
      radarFloors,
      tips,
      backdrop,
      preview,
      spawnZones: extra.spawnZones || null,
    };
  }

  function listMaps() {
    const ids = (typeof MapGen !== 'undefined' && Array.isArray(MapGen.MAPS) && MapGen.MAPS.length)
      ? MapGen.MAPS.map((m) => m.id)
      : Object.keys(MAP_ENRICHMENT);
    const seen = new Set();
    const out = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(buildEnrichedMeta(id));
    }
    return out;
  }

  function getMapMeta(mapId) {
    return buildEnrichedMeta(mapId);
  }

  function getLobbyBackdrop(mapId) {
    return buildEnrichedMeta(mapId).backdrop;
  }

  function getPreview(mapId) {
    return buildEnrichedMeta(mapId).preview;
  }

  // C08 观战/加载页安全概览：仅暴露观察者己方阵营允许展示的出生区，绝不暴露敌方精确出生坐标！
  function getLoadingOverview(mapId, viewerTeam = 'CT') {
    const meta = buildEnrichedMeta(mapId);
    const teamKey = String(viewerTeam || 'CT').toUpperCase() === 'T' ? 'T' : 'CT';
    const rawZone = meta.spawnZones && meta.spawnZones[teamKey];
    const ownSpawnZone = rawZone
      ? {
          team: teamKey,
          label: teamKey === 'CT' ? '己方出生区 (CT)' : '己方出生区 (T)',
          min: [rawZone.min[0], rawZone.min[1]],
          max: [rawZone.max[0], rawZone.max[1]],
        }
      : null;
    return {
      id: meta.id,
      name: meta.name,
      en: meta.en,
      desc: meta.desc,
      accent: meta.accent,
      weather: meta.weather,
      conceptCode: meta.conceptCode,
      hasLowGravity: meta.hasLowGravity,
      preview: meta.preview,
      sites: meta.preview.sites,
      ownSpawnZone,
      radarFloors: meta.radarFloors,
      tips: meta.tips,
    };
  }

  function getRadarFloors(mapId) {
    return buildEnrichedMeta(mapId).radarFloors;
  }

  function resolveFloor(mapId, y) {
    const floors = getRadarFloors(mapId);
    const py = Number.isFinite(Number(y)) ? Number(y) : 0;
    for (let i = 0; i < floors.length; i++) {
      const f = floors[i];
      if (py >= f.minY && py < f.maxY) return f;
    }
    return floors[0] || { id: '1F', label: '1F 主层', minY: -2, maxY: 4, y: 0 };
  }

  function getGravityHudInfo(world, actorOrPos) {
    if (!world || !actorOrPos) {
      return { inLowGravity: false, gravityMul: 1.0, label: '', zoneId: null };
    }
    const pos = actorOrPos.pos ? actorOrPos.pos : actorOrPos;
    const h = typeof actorOrPos.hullH === 'function' ? actorOrPos.hullH() : 1.8;
    const gz = typeof world.getGravityZone === 'function' ? world.getGravityZone(pos, h) : null;
    const mul = typeof world.getGravityMultiplier === 'function'
      ? world.getGravityMultiplier(pos, h)
      : (gz ? (gz.gravityMul != null ? gz.gravityMul : gz.gravityScale) : 1.0);
    const inLow = mul < 0.95;
    return {
      inLowGravity: inLow,
      gravityMul: mul,
      label: inLow ? ((gz && gz.label) || `低重力区 ${mul.toFixed(2)}g`) : '',
      zoneId: gz ? gz.id : null,
    };
  }

  const CONCEPTS = ALL_CONCEPT_MAP_IDS.map((id) => {
    const m = buildEnrichedMeta(id);
    return {
      code: m.conceptCode,
      mapId: m.id,
      isUpgrade: m.isUpgrade,
      name: m.name,
      en: m.en,
      desc: m.desc,
      accent: m.accent,
      weather: m.weather,
      modes: m.modes,
      hasLowGravity: m.hasLowGravity,
      radarFloors: m.radarFloors,
      preview: m.preview,
      backdrop: m.backdrop,
    };
  });

  const MapsV9 = {
    VERSION: '9.0.0',
    CONCEPTS,
    NEW_MAP_IDS: NEW_MAP_IDS.slice(),
    ALL_CONCEPT_MAP_IDS: ALL_CONCEPT_MAP_IDS.slice(),
    listMaps,
    getCatalog: listMaps,
    getMapMeta,
    isValidMapId,
    normalizeMapId,
    getLobbyBackdrop,
    getPreview,
    renderMapScenePreview,
    getLoadingOverview,
    getRadarFloors,
    resolveFloor,
    getGravityHudInfo,
  };

  ROOT.MapsV9 = MapsV9;
})();
