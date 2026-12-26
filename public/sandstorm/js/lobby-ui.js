'use strict';
// ======================================================================
//  lobby-ui.js —— SANDSTORM v5.0 现代化 5 页签 3D 战术终端大厅
//    · Tab 1 作战部署（3大模式分组 / 10张可视化地图缩略卡 / 8项狂野词条）
//    · Tab 2 军械工坊 3.0（无缝联动 3D 检视台 / 磨损 / 6挂件 / 试射）
//    · Tab 3 云端战局（实时公开房间浏览器 / 全9图9模式建房 / 6位码直连）
//    · Tab 4 悬赏与军衔（每日3+每周3合约 / 32武器熟练度墙 / 荣耀涂装路线）
//    · Tab 5 战绩荣誉殿堂（SVG生涯雷达图 / 天梯·XP·跑酷三榜 / 16勋章墙 / 战报）
// ======================================================================
const LobbyUI = (() => {
  const MODE_GROUPS = [
    { id: 'tactical', label: '竞技战术', sub: 'C4 爆破 · 搭档 · 回防' },
    { id: 'arcade',   label: '激战娱乐', sub: '生化 · 死斗 · 混战 · 军备 · 刀锋' },
    { id: 'training', label: '身法与训练', sub: '星际跑酷 KZ·Surf · 靶场 3.0' },
  ];

  const MODES = [
    { id: 'comp',        onlineId: 'elimination', group: 'tactical', name: '5v5 爆破竞技', short: '5v5 爆破', desc: '经典 C4 安放与拆除 · 完整经济与回合战术博弈 · 先胜 9 局', accent: '#f97316', defaultMap: 'dust' },
    { id: 'wingman',     onlineId: 'wingman',     group: 'tactical', name: '2v2 搭档',     short: '2v2 搭档', desc: '双人单包点快节奏 · 紧凑经济攻防 · 先胜 5 局', accent: '#38bdf8', defaultMap: 'frost' },
    { id: 'retake',      onlineId: 'retake',      group: 'tactical', name: '残局回防',     short: '残局回防', desc: '40s 已下包高强度瞬时攻防 · 开局即战', accent: '#f59e0b', defaultMap: 'skyline' },
    { id: 'heist',       onlineId: 'heist',       group: 'tactical', name: '战术夺金 (M01)', short: '战术夺金', desc: '5v5 争夺保险箱与高价值物资 · 携带减速 · 阵亡掉落 · 护送撤离', accent: '#fbbf24', defaultMap: 'harbor', isNew: true },
    { id: 'sniper_duel', onlineId: 'sniper_duel', group: 'tactical', name: '狙击对决 (M02)', short: '狙击对决', desc: '1v1/2v2/5v5 狙击与近战限定 · 对称无直视出生 · 可选仅盲狙/一击决胜', accent: '#38bdf8', defaultMap: 'dust', isNew: true },
    { id: 'domination',  onlineId: 'domination',  group: 'arcade',   name: '三点占领 (M03)', short: '三点占领', desc: 'A/B/C 三据点争夺 · 争夺暂停进度 · 多点加速得分 · 安全复活', accent: '#22d3ee', defaultMap: 'dust', isNew: true },
    { id: 'escape',      onlineId: 'escape',      group: 'arcade',   name: '感染逃生 (M04)', short: '感染逃生', desc: '开启机关守电梯防线 · 分阶段撤离安全区 · 感染体绕后追击', accent: '#10b981', defaultMap: 'biolab', isNew: true },
    { id: 'prophunt',    onlineId: 'prophunt',    group: 'arcade',   name: '捉迷藏 (M05)',   short: '捉迷藏',   desc: '箱桶桌椅伪装 · 锁定朝向 · 定时提示音 · 猎手误击扣血 · 终段加速', accent: '#c084fc', defaultMap: 'dust', isNew: true },
    { id: 'zombie',      onlineId: 'zombie',      group: 'arcade',   name: '异变生化',     short: '异变生化', desc: '12s 抢占高台 · 枪械击退母体 · 空投重火箱 · 赤霄剑圣觉醒', accent: '#22c55e', defaultMap: 'biolab', isNew: true },
    { id: 'tdm',         onlineId: 'deathmatch',  group: 'arcade',   name: '团队死斗',     short: '团队死斗', desc: '全武器自由配装 · 即时复活畅爽刚枪 · 先达 50 杀', accent: '#ef4444', defaultMap: 'ship' },
    { id: 'ffa',         onlineId: 'ffa',         group: 'arcade',   name: '自由混战',     short: '自由混战', desc: '全员皆敌 · 动态安全复活 · 击杀回血补弹极速热手', accent: '#ec4899', defaultMap: 'citadel' },
    { id: 'armsrace',    onlineId: 'armsrace',    group: 'arcade',   name: '军备竞赛',     short: '军备竞赛', desc: '全武器阶梯逐级晋升 · 终极冷兵器绝杀夺冠', accent: '#eab308', defaultMap: 'harbor' },
    { id: 'knife_arena', onlineId: 'knife_arena', group: 'arcade',   name: '刀锋竞技场',   short: '刀锋竞技', desc: '纯冷兵器身法擂台 · 6 把近战 1-6 瞬切 · 移速 +8% 击杀回满血', accent: '#f43f5e', defaultMap: 'citadel', isNew: true },
    { id: 'parkour',     onlineId: 'parkour',     group: 'training', name: '星际跑酷 KZ·Surf', short: '星际跑酷', desc: '真斜面 Surf 滑翔 · 连跳浮台 · 精密身法 · 云端竞速榜', accent: '#a855f7', defaultMap: 'orbital', isNew: true },
    { id: 'range',       onlineId: null,          group: 'training', name: '靶场 3.0',     short: '靶场 3.0', desc: '弹道压枪图谱 · 3D 抛物线复投 · 30s 定位与跟枪 · W01–W08 候选验证', accent: '#14b8a6', defaultMap: 'mars' },
  ];
  const MODE_BY_ID = Object.fromEntries(MODES.map((m) => [m.id, m]));
  const ONLINE_MODE_LABELS = {
    elimination: '5v5 爆破竞技',
    comp: '5v5 爆破竞技',
    wingman: '2v2 搭档',
    retake: '残局回防',
    heist: '战术夺金',
    sniper_duel: '狙击对决',
    domination: '三点占领',
    escape: '感染逃生',
    prophunt: '捉迷藏',
    zombie: '异变生化',
    deathmatch: '团队死斗',
    tdm: '团队死斗',
    ffa: '自由混战',
    armsrace: '军备竞赛',
    knife_arena: '刀锋竞技场',
    parkour: '星际跑酷',
  };

  const MAPS = [
    { id: 'dust',    name: '炽沙小镇',     en: 'DUST TOWN',        sub: '经典沙漠双包点',       tag: '经典', accent: '#d4a359', modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'frost',   name: '极地科研站',   en: 'FROST STATION',    sub: '冰面滑行双通道',       tag: '雪地', accent: '#7aa7c7', modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'harbor',  name: '黄昏货运港',   en: 'SUNSET HARBOR',    sub: '集装箱群巷战',         tag: '港口', accent: '#c98a5b', modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'mars',    name: '赤岩前哨',     en: 'MARS OUTPOST',     sub: '火星科研穹顶',         tag: '火星', accent: '#b86b5e', modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie', 'range'] },
    { id: 'ship',    name: '运输船',       en: 'CARGO SHIP',       sub: '快节奏对称甲板',       tag: '刚枪', accent: '#6d94b8', modes: ['tdm', 'ffa', 'armsrace', 'wingman', 'sniper_duel', 'domination', 'knife_arena'] },
    { id: 'skyline', name: '霓虹天际塔',   en: 'NEON SKYLINE',     sub: '雨夜 3 层玻璃天桥',    tag: 'NEW',  accent: '#5ea3b5', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'biolab',  name: '深渊生化所',   en: 'ABYSS BIOLAB',     sub: '反应釜高台断桥',       tag: '生化', accent: '#5fa382', isNew: true, modes: ['zombie', 'escape', 'prophunt', 'comp', 'tdm', 'ffa', 'armsrace'] },
    { id: 'orbital', name: '星环身法圣殿', en: 'ORBITAL SANCTUARY', sub: '6 阶 16 点 KZ·Surf·跳跳乐', tag: '跑酷', accent: '#8e82b8', isNew: true, modes: ['parkour'] },
    { id: 'citadel', name: '黑曜角斗场',   en: 'OBSIDIAN CITADEL', sub: '双层跳台冷兵器擂台',   tag: '刀锋', accent: '#b56e7a', isNew: true, modes: ['knife_arena', 'wingman', 'sniper_duel', 'tdm', 'ffa'] },
    { id: 'iwanna',  name: '异星坑爹塔',   en: 'I WANNA 3D',       sub: '7 阶 16 点 · 无提示硬核整蛊', tag: '整蛊', accent: '#ff3b5c', isNew: true, modes: ['parkour'] },
    // Batch 6 L01–L10 新增 9 张独立战术地图（L03 天际危机原位升级 skyline，零重复别名）
    { id: 'neon_harbor',       name: '霓虹港湾',   en: 'NEON HARBOR',       sub: 'L01 雨夜码头室内外双通路',     tag: 'L01', accent: '#38bdf8', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'polar_outpost',     name: '极地前哨',   en: 'POLAR OUTPOST',     sub: 'L02 暴风雪科研区与近路绕行',   tag: 'L02', accent: '#7dd3fc', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'abandoned_mall',    name: '废弃商场',   en: 'ABANDONED MALL',    sub: 'L04 多层中庭扶梯与停车场',     tag: 'L04', accent: '#f59e0b', isNew: true, modes: ['domination', 'prophunt', 'comp', 'wingman', 'retake', 'heist', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'subway_station',    name: '地下铁',     en: 'SUBWAY STATION',    sub: 'L05 站台隧道废弃列车快速转点', tag: 'L05', accent: '#a78bfa', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'island_resort',     name: '海上孤岛',   en: 'ISLAND RESORT',     sub: 'L06 度假村别墅浅水沙滩快节奏', tag: 'L06', accent: '#34d399', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'tdm', 'ffa', 'armsrace'] },
    { id: 'foundry_factory',   name: '熔炉工厂',   en: 'FOUNDRY FACTORY',   sub: 'L07 钢铁炉区工业管道多层平台', tag: 'L07', accent: '#fb923c', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'domination', 'escape', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'ancient_courtyard', name: '古城迷踪',   en: 'ANCIENT COURTYARD', sub: 'L08 中式庭院青石巷回廊越墙点', tag: 'L08', accent: '#f87171', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'prophunt', 'tdm', 'ffa', 'armsrace'] },
    { id: 'abyssal_base',      name: '深海基地',   en: 'ABYSSAL BASE',      sub: 'L09 海底观察舱与密闭连廊',     tag: 'L09', accent: '#22d3ee', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'] },
    { id: 'lost_station',      name: '失落空间站', en: 'LOST STATION',      sub: 'L10 深空舰内走廊与局部失重区', tag: 'L10', accent: '#818cf8', isNew: true, modes: ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'tdm', 'ffa', 'armsrace'] },
  ];
  const MAP_BY_ID = Object.fromEntries(MAPS.map((m) => [m.id, m]));

  function getAllMaps() {
    if (typeof MapsV9 !== 'undefined' && typeof MapsV9.listMaps === 'function') {
      const v9List = MapsV9.listMaps();
      if (Array.isArray(v9List) && v9List.length) {
        return v9List.map((m) => {
          const base = MAP_BY_ID[m.id] || {};
          return Object.assign({
            id: m.id,
            name: m.name || base.name || m.id,
            en: m.en || base.en || String(m.id).toUpperCase(),
            sub: m.sub || m.desc || base.sub || '',
            tag: m.conceptCode || base.tag || '战术',
            accent: m.accent || base.accent || '#38bdf8',
            isNew: !!(m.conceptCode || base.isNew),
            modes: Array.isArray(base.modes) ? base.modes : ['comp', 'wingman', 'retake', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt', 'tdm', 'ffa', 'armsrace', 'zombie'],
          }, base, { name: m.name || base.name || m.id });
        });
      }
    }
    return MAPS;
  }
  function getMapMeta(id) {
    return getAllMaps().find((m) => m.id === id) || MAP_BY_ID[id] || MAPS[0];
  }

  const MUTATORS = [
    { id: '',          name: '标准武器',   group: 'weapon', desc: '默认完整武器库' },
    { id: 'pistol',    name: '纯手枪',     group: 'weapon', desc: '仅限手枪交锋' },
    { id: 'sniper',    name: '纯狙击',     group: 'weapon', desc: '全员狙击博弈' },
    { id: 'scout',     name: '飞天鸟狙',   group: 'weapon', desc: '低重力 + SSG 08' },
    { id: 'hsonly',    name: '仅限爆头',   group: 'wild',   cls: 'mut-hs',  desc: '仅爆头有效' },
    { id: 'nadefest',  name: '无限高爆雷', group: 'wild',   cls: 'mut-new', desc: 'HE 1.8s 自动补满', isNew: true },
    { id: 'vampire',   name: '击杀吸血',   group: 'wild',   cls: 'mut-new', desc: '伤害 35% 吸血 / 爆头满血', isNew: true },
    { id: 'bighead',   name: '大头英雄',   group: 'wild',   cls: 'mut-new', desc: '2× 大头命中区', isNew: true },
    { id: 'randomgun', name: '军火盲盒',   group: 'wild',   cls: 'mut-new', desc: '重生/击杀随机换枪', isNew: true },
  ];

  const CHARMS = [
    { id: 'none',           name: '无挂件',     unlockType: 'free',  color: '#64748b', hint: '不挂载战术挂件' },
    { id: 'charm_karambit', name: '微型金爪刀', unlockType: 'free',  color: '#f59e0b', hint: '免费开放 3D 挂件' },
    { id: 'charm_mars',     name: '火星探测舱', unlockType: 'free',  color: '#e11d48', hint: '免费开放 3D 挂件' },
    { id: 'charm_he',       name: '黄金高爆雷', unlockType: 'free',  color: '#fb923c', hint: '免费开放 3D 挂件' },
    { id: 'charm_dice',     name: '全息骰子',   unlockType: 'free',  color: '#38bdf8', hint: '免费开放 3D 挂件' },
    { id: 'charm_virus',    name: '生化病毒瓶', unlockType: 'honor', color: '#22c55e', hint: '累计 100 杀 / 生化挑战 / 管理员授予' },
    { id: 'charm_crown',    name: '统帅皇冠',   unlockType: 'admin', color: '#fbbf24', hint: '火星元帅 (35,000 XP) 或管理员授予' },
  ];

  const MEDALS_16 = [
    { id: 'first-blood',     name: '首战留名',   tier: 'bronze', desc: '完成至少 1 场对局' },
    { id: 'sharpshooter',    name: '鹰眼射手',   tier: 'bronze', desc: '累计爆头击杀 25 次' },
    { id: 'headshot-master', name: '百步穿杨',   tier: 'gold',   desc: '累计爆头击杀 150 次' },
    { id: 'veteran-10',      name: '沙场老兵',   tier: 'bronze', desc: '累计完成 10 场对局' },
    { id: 'veteran-50',      name: '百战不殆',   tier: 'gold',   desc: '累计完成 50 场对局' },
    { id: 'winner-streak',   name: '常胜将军',   tier: 'silver', desc: '累计获得 20 场胜利' },
    { id: 'centurion',       name: '百人斩',     tier: 'silver', desc: '生涯累计 100 击杀' },
    { id: 'reaper-500',      name: '赤沙收割者', tier: 'mythic', desc: '生涯累计 500 击杀' },
    { id: 'online-debut',    name: '联机先锋',   tier: 'bronze', desc: '完成 1 场云端联机对局' },
    { id: 'online-champion', name: '联机菁英',   tier: 'gold',   desc: '云端联机累计 10 胜' },
    { id: 'mvp-star',        name: '核心 MVP',   tier: 'silver', desc: '累计获得 3 次 MVP' },
    { id: 'range-ace',       name: '靶场神枪手', tier: 'silver', desc: '靶场 30s 挑战 ≥ 25 杀' },
    // v5.0 新增 4 枚荣耀战术勋章（合计 16 枚）
    { id: 'zombie_slayer',   name: '异变终结者', tier: 'gold',   desc: '异变生化累计 12 杀或获胜', honor: true },
    { id: 'parkour_phantom', name: '星环幻影',   tier: 'gold',   desc: '完成星环身法圣殿完整通关', honor: true },
    { id: 'arsenal_master',  name: '军械宗师',   tier: 'mythic', desc: '任意武器达成大师阶 (300 杀)', honor: true },
    { id: 'blade_emperor',   name: '刀锋霸主',   tier: 'mythic', desc: '达成火星元帅或管理员荣耀授予', honor: true },
  ];

  const HONOR_COSMETICS = [
    { id: 'biovenom',     kind: 'skin',  name: '异变毒液 (动态 Shader)', req: '生化累计 12 杀/感染，或生涯 150 杀', color: '#22c55e' },
    { id: 'magma',        kind: 'skin',  name: '黑曜熔岩 (动态 Shader)', req: '高爆雷累计 1000 伤，或任意武器金阶/500 杀', color: '#ff4d00' },
    { id: 'singularity',  kind: 'skin',  name: '星穹奇点 (动态 Shader)', req: '星环跑酷通关 1 次，或晋升上校 / 武器大师阶', color: '#8b5cf6' },
    { id: 'charm_virus',  kind: 'charm', name: '生化病毒瓶 (3D 挂件)',   req: '累计 100 杀，或生化赢得 1 局 / 5 杀', color: '#22c55e' },
    { id: 'royal_aurora', kind: 'skin',  name: '极光统帅 (统帅违禁)',    req: '火星元帅 (35,000 XP) 或管理员专属授予', color: '#fbbf24' },
    { id: 'charm_crown',  kind: 'charm', name: '统帅皇冠 (3D 挂件)',     req: '火星元帅 (35,000 XP) 或管理员专属授予', color: '#fbbf24' },
  ];

  const WEATHER_PRESET_FALLBACK = [
    { id: 'default',     name: '默认',     desc: '地图原厂预设光照与氛围' },
    { id: 'noon',        name: '正午',     desc: '烈日高照 · 高对比清晰视野' },
    { id: 'sunset',      name: '金色黄昏', desc: '低角度暖金余晖与长影' },
    { id: 'rainstorm',   name: '暴雨',     desc: '雷雨闪电 · 湿地反射与雨声' },
    { id: 'night',       name: '夜间',     desc: '月夜冷光 · 战术环境灯照明' },
    { id: 'morning_fog', name: '晨雾',     desc: '薄雾氤氲 · 统一中远距雾效' },
    { id: 'sandstorm',   name: '沙尘',     desc: '风沙呼啸 · 沙暴氛围与风声' },
  ];
  const WEATHER_RANKED_LOCK_TIP = '标准排位竞技模式固定为默认天气以确保双方绝对公平；勾选自定义词条、同装对决、好友协作或切换非竞技模式后可自由选择 6 套天气预设';

  function getWeatherPresetList() {
    if (typeof WeatherPresets !== 'undefined' && typeof WeatherPresets.getPresetList === 'function') {
      const list = WeatherPresets.getPresetList();
      if (Array.isArray(list) && list.length) return list;
    }
    return WEATHER_PRESET_FALLBACK;
  }

  function isWeatherLockedFor(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (typeof WeatherPresets !== 'undefined' && typeof WeatherPresets.isRankedLocked === 'function') {
      return !!WeatherPresets.isRankedLocked(o);
    }
    const mapId = typeof o.map === 'string' ? o.map.trim().toLowerCase() : (typeof o.mapId === 'string' ? o.mapId.trim().toLowerCase() : '');
    const mode = typeof o.mode === 'string' ? o.mode.trim().toLowerCase() : '';
    if (mapId === 'orbital' || mapId === 'iwanna' || mapId === 'lost_station' || mode === 'parkour') return true;
    const isCompMode = mode === 'comp' || mode === 'wingman' || mode === 'elimination';
    if (o.isRankedStandard === true || o.ranked === true) return isCompMode || !mode;
    if (o.isRankedStandard === false) return false;
    if ((o.online || o.isRoom) && isCompMode) {
      const muts = Array.isArray(o.mutators) ? o.mutators : [];
      return !o.sameLoadout && !o.extendedKits && !o.infiniteNades && !o.presetId && !o.coopMode && !o.lowGrav && muts.length === 0;
    }
    return false;
  }

  let activeTab = 'deploy';
  let activeGroup = 'tactical';
  let cloudPollTimer = null;
  let cloudRooms = [];
  let cloudLoading = false;
  let cloudDraft = {
    mode: 'comp',
    map: 'dust',
    weatherPreset: 'default',
    diff: 'normal',
    size: 5,
    region: 'apac',
    isPublic: true,
    coopMode: false,
    presetId: '',
    mutators: [],
    sameLoadout: false,
    extendedKits: false,
    infiniteNades: false,
    sniperDuel: { teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' },
  };
  let cloudPresets = [];
  let hallBoard = 'online'; // 'online' | 'xp' | 'parkour' | 'weekly'
  let hallParkourMap = 'orbital'; // 'orbital' | 'iwanna'
  let hallParkourTrack = 'hardcore';
  let hallEntries = [];
  let hallWeekly = null;
  let hallHistory = [];
  let hallLoading = false;
  let initialized = false;
  const friendToasts = [];
  const dismissedToastKeys = new Set();

  // C07 好友上线与邀请侧边提示（可关闭、去重）
  function renderFriendToasts() {
    const stack = $('friendToastStack');
    if (!stack) return;
    if (!friendToasts.length) {
      stack.innerHTML = '';
      return;
    }
    stack.innerHTML = friendToasts.slice(0, 4).map((t) => {
      const cls = t.kind === 'invite' ? 'friend-toast invite' : 'friend-toast online';
      const actions = t.roomCode
        ? `<div class="ft-actions">` +
          `<button type="button" class="mini primary" data-ft-join="${esc(t.roomCode)}" data-ft-id="${esc(t.id)}">加入房间</button>` +
          `<button type="button" class="mini" data-ft-spec="${esc(t.roomCode)}" data-ft-id="${esc(t.id)}">观战</button>` +
          `</div>`
        : '';
      return `<div class="${cls}" data-toast-id="${esc(t.id)}">` +
        `<div class="ft-head"><span class="ft-title">${esc(t.title)}</span><button type="button" class="mini ft-close" data-ft-dismiss="${esc(t.id)}" aria-label="关闭提示">×</button></div>` +
        `<div class="ft-body">${esc(t.body)}</div>` +
        `${actions}` +
        `</div>`;
    }).join('');
  }

  function pushFriendToast(toast) {
    if (!toast || typeof toast !== 'object') return false;
    const key = String(toast.key || toast.id || `${toast.kind || 'online'}:${toast.userId || toast.from || ''}:${toast.roomCode || ''}`).trim();
    if (!key) return false;
    if (dismissedToastKeys.has(key)) return false;
    if (friendToasts.some((x) => x.key === key)) return false;
    const entry = {
      id: key,
      key,
      kind: toast.kind === 'invite' ? 'invite' : 'online',
      title: String(toast.title || (toast.kind === 'invite' ? '好友战局邀请' : '好友上线')),
      body: String(toast.body || ''),
      roomCode: toast.roomCode ? String(toast.roomCode).toUpperCase().slice(0, 6) : '',
      createdAt: Date.now(),
    };
    friendToasts.unshift(entry);
    if (friendToasts.length > 6) friendToasts.pop();
    renderFriendToasts();
    return true;
  }

  function dismissFriendToast(id) {
    const k = String(id || '');
    if (!k) return false;
    dismissedToastKeys.add(k);
    const idx = friendToasts.findIndex((x) => x.id === k || x.key === k);
    if (idx >= 0) {
      friendToasts.splice(idx, 1);
      renderFriendToasts();
      return true;
    }
    return false;
  }

  function clearFriendToasts(resetDismissed) {
    friendToasts.length = 0;
    if (resetDismissed) dismissedToastKeys.clear();
    renderFriendToasts();
  }

  function receiveRoomInvite(inv) {
    if (!inv || typeof inv !== 'object') return false;
    const fromName = String(inv.fromName || inv.displayName || inv.username || '好友');
    const code = String(inv.roomCode || inv.code || '').toUpperCase().slice(0, 6);
    const mp = getMapMeta(inv.mapId || 'dust');
    return pushFriendToast({
      key: `invite:${code}:${inv.fromUserId || fromName}`,
      kind: 'invite',
      title: `${fromName} 邀请你加入战局`,
      body: `房间 ${code || '------'} · ${mp.name}`,
      roomCode: code,
    });
  }

  function renderLobbyDashboardSummary() {
    const el = $('lobbyDashboardSummary');
    if (!el || typeof Engine === 'undefined') return;
    const team = Engine.opts.team === 'T' ? 'T' : 'CT';
    const ld = (Settings && Settings.data && Settings.data.loadout && Settings.data.loadout[team]) || {};
    const primId = ld.rifle || (team === 'T' ? 'ak47' : 'm4a4');
    const secId = ld.pistol || (team === 'T' ? 'glock' : 'usp');
    const primName = (typeof WEAPONS !== 'undefined' && WEAPONS[primId] && WEAPONS[primId].name) || primId.toUpperCase();
    const secName = (typeof WEAPONS !== 'undefined' && WEAPONS[secId] && WEAPONS[secId].name) || secId.toUpperCase();
    const nt = (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.getWeaponNameTag) ? CosmeticsV9.getWeaponNameTag(primId) : '';
    const gl = (typeof CosmeticsV9 !== 'undefined' && CosmeticsV9.getEquippedGlove)
      ? CosmeticsV9.getEquippedGlove(team, CosmeticsV9.modeToGroup ? CosmeticsV9.modeToGroup(Engine.opts.mode) : 'default')
      : null;
    const glMeta = (gl && typeof CosmeticsV9 !== 'undefined' && Array.isArray(CosmeticsV9.GLOVE_CATALOG))
      ? CosmeticsV9.GLOVE_CATALOG.find((x) => x.id === gl.id)
      : null;
    const rankProg = (typeof SandstormAccount !== 'undefined' && SandstormAccount.getMyRankProgress)
      ? SandstormAccount.getMyRankProgress()
      : { rank: { name: '列兵', color: '#94a3b8' }, currentXp: 0 };
    const lastMatch = Array.isArray(hallHistory) && hallHistory.length ? hallHistory[0] : null;
    const recentTxt = lastMatch
      ? `${lastMatch.won ? '胜' : '负'} ${lastMatch.scoreBlue ?? 0}:${lastMatch.scoreRed ?? 0} (${lastMatch.kills}/${lastMatch.deaths})`
      : '暂无近期战报';
    el.innerHTML =
      `<div class="lds-cell"><span class="lds-lbl">当前 ${team} 装备</span><span class="lds-val">${esc(primName)}${nt ? ` 「${esc(nt)}」` : ''}</span><span class="lds-sub">副武 ${esc(secName)} · ${esc((glMeta && glMeta.name) || '战术手套')}</span></div>` +
      `<div class="lds-cell"><span class="lds-lbl">军衔与等级</span><span class="lds-val" style="color:${esc(rankProg.rank.color || '#cbd5e1')}">${esc(rankProg.rank.name)}</span><span class="lds-sub">${Number(rankProg.currentXp) || 0} XP</span></div>` +
      `<div class="lds-cell"><span class="lds-lbl">近期战绩</span><span class="lds-val">${esc(recentTxt)}</span><span class="lds-sub">${esc(getMapMeta(Engine.opts.map).name)}</span></div>`;
  }

  function esc(s) {
    return typeof escHtml === 'function'
      ? escHtml(s)
      : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function wearGrade(w) {
    if (typeof Skins !== 'undefined' && typeof Skins.wearLabel === 'function') {
      return Skins.wearLabel(w);
    }
    const v = clamp(Number(w) || 0, 0, 0.75);
    if (v <= 0.07) return '崭新出厂';
    if (v <= 0.18) return '略有磨损';
    if (v <= 0.38) return '久经沙场';
    if (v <= 0.55) return '破损不堪';
    return '战痕累累';
  }

  function fmtMs(ms) {
    if (!(ms > 0) || !Number.isFinite(ms)) return '--:--.---';
    const total = Math.round(ms);
    const mins = Math.floor(total / 60000);
    const secs = Math.floor((total % 60000) / 1000);
    const rem = total % 1000;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(rem).padStart(3, '0')}`;
  }

  function syncFullscreenButtons(active) {
    const isFs = active !== undefined ? !!active : (typeof Input !== 'undefined' && Input.isFullscreen ? Input.isFullscreen() : false);
    const btns = [$('btnLobbyFullscreen'), $('btnPauseFullscreen')];
    for (const b of btns) {
      if (!b) continue;
      b.classList.toggle('is-fs', isFs);
      b.setAttribute('aria-pressed', isFs ? 'true' : 'false');
      const lbl = b.querySelector('.fs-lbl');
      if (lbl) lbl.textContent = isFs ? '退出全屏' : '全屏沉浸';
      else b.textContent = isFs ? '退出全屏' : '全屏沉浸';
    }
  }

  function stopCloudPoll() {
    if (cloudPollTimer) {
      clearInterval(cloudPollTimer);
      cloudPollTimer = null;
    }
  }

  function startCloudPoll() {
    stopCloudPoll();
    if (activeTab !== 'cloud' || document.hidden) return;
    cloudPollTimer = setInterval(() => {
      if (activeTab === 'cloud' && !document.hidden && !(typeof Engine !== 'undefined' && Engine.game)) {
        void refreshCloudRooms();
      }
    }, 10000);
  }

  async function refreshCloudRooms() {
    if (cloudLoading) return;
    cloudLoading = true;
    renderCloudRoomList();
    try {
      const res = await fetch('/api/arena/rooms', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        cloudRooms = Array.isArray(data && data.rooms) ? data.rooms : [];
      } else {
        cloudRooms = [];
      }
    } catch (e) {
      cloudRooms = [];
    } finally {
      cloudLoading = false;
      renderCloudRoomList();
      updateTopBadges();
    }
  }

  function updateTopBadges() {
    const cloudBadge = $('tabBadgeCloud');
    if (cloudBadge) {
      cloudBadge.textContent = cloudRooms.length > 0 ? String(cloudRooms.length) : '';
      cloudBadge.classList.toggle('hidden', cloudRooms.length === 0);
    }
    const contractBadge = $('tabBadgeContracts');
    if (contractBadge && typeof Contracts !== 'undefined' && Contracts.getSummary) {
      const s = Contracts.getSummary();
      const cnt = s.unclaimedCount || 0;
      contractBadge.textContent = cnt > 0 ? String(cnt) : '';
      contractBadge.classList.toggle('hidden', cnt === 0);
    }
  }

  // ---------------- Tab 1: 作战部署 ----------------
  // G11 同装对决（Same-Loadout Duel）规则与互斥工具（客户端绝不抽签，只配置房间规则并由权威端发装）
  const V8_SL_MODES = new Set(['comp', 'wingman', 'retake']);
  const V8_SL_EXCL_MUTS = new Set(['randomgun', 'pistol', 'sniper', 'scout']);
  function ensureDeploySameLoadoutRow() {
    const mutRow = $('optMutRow');
    if (!mutRow || !mutRow.parentNode || $('optSameLoadoutRow')) return;
    const row = document.createElement('div');
    row.id = 'optSameLoadoutRow';
    row.className = 'v8-same-loadout-row';
    const lbl = document.createElement('label');
    lbl.className = 'lbchk';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.id = 'optSameLoadoutChk';
    const txt = document.createElement('span');
    txt.textContent = '同装对决（每回合双方统一发装，禁止购买）';
    lbl.appendChild(chk); lbl.appendChild(txt);
    const note = document.createElement('span');
    note.id = 'optSameLoadoutNote';
    note.className = 'v8-sl-note';
    row.appendChild(lbl); row.appendChild(note);
    mutRow.parentNode.insertBefore(row, mutRow.nextSibling);
    chk.addEventListener('change', () => {
      if (typeof Engine === 'undefined') return;
      if (!V8_SL_MODES.has(Engine.opts.mode)) { chk.checked = false; return; }
      Engine.opts.sameLoadout = !!chk.checked;
      if (Engine.opts.sameLoadout) {
        const cur = new Set(Engine.opts.mutators || []);
        for (const ex of V8_SL_EXCL_MUTS) cur.delete(ex);
        Engine.opts.mutators = normMutators(Array.from(cur));
        Settings.data.mutators = Engine.opts.mutators.slice();
      }
      Settings.data.sameLoadout = !!Engine.opts.sameLoadout;
      Settings.save();
      renderDeployTab();
      if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
    });
  }
  function ensureCloudSameLoadoutRow() {
    const mutBox = $('cloudCreateMuts');
    if (!mutBox || !mutBox.parentNode || $('cloudSameLoadoutRow')) return;
    const row = document.createElement('div');
    row.id = 'cloudSameLoadoutRow';
    row.className = 'v8-same-loadout-row';
    const lbl = document.createElement('label');
    lbl.className = 'lbchk';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.id = 'cloudSameLoadoutChk';
    const txt = document.createElement('span');
    txt.textContent = '同装对决（回合制自定义）';
    lbl.appendChild(chk); lbl.appendChild(txt);
    const note = document.createElement('span');
    note.id = 'cloudSameLoadoutNote';
    note.className = 'v8-sl-note';
    row.appendChild(lbl); row.appendChild(note);
    mutBox.parentNode.appendChild(row);
    chk.addEventListener('change', () => {
      if (!V8_SL_MODES.has(cloudDraft.mode)) { chk.checked = false; return; }
      cloudDraft.sameLoadout = !!chk.checked;
      if (cloudDraft.sameLoadout) {
        cloudDraft.mutators = normMutators((cloudDraft.mutators || []).filter((x) => !V8_SL_EXCL_MUTS.has(x)));
      }
      renderCloudTab();
      if (typeof Sound !== 'undefined') Sound.play('ui_click');
    });
  }

  function ensureDeployM2M6Rows() {
    const slRow = $('optSameLoadoutRow');
    if (slRow && slRow.parentNode && !$('optM6SubRow')) {
      const m6 = document.createElement('div');
      m6.id = 'optM6SubRow';
      m6.className = 'm6-subcontrols';
      m6.innerHTML =
        `<label class="lbchk" for="optExtendedKitsChk"><input type="checkbox" id="optExtendedKitsChk"><span>M06 扩展娱乐套装（双持加烟 / 近战电击 / 投掷狂欢 · v2）</span></label>` +
        `<label class="lbchk" for="optInfiniteNadesChk"><input type="checkbox" id="optInfiniteNadesChk"><span>无限投掷(娱乐 · 同屏上限12)</span></label>`;
      slRow.parentNode.insertBefore(m6, slRow.nextSibling);
      const ek = $('optExtendedKitsChk');
      const inf = $('optInfiniteNadesChk');
      if (ek) {
        ek.addEventListener('change', () => {
          if (typeof Engine === 'undefined') return;
          Engine.opts.extendedKits = !!ek.checked;
          if (Engine.opts.extendedKits) Engine.opts.kitVersion = 2;
          else Engine.opts.kitVersion = Engine.opts.infiniteNades ? 2 : 1;
          renderDeployTab();
          if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click');
        });
      }
      if (inf) {
        inf.addEventListener('change', () => {
          if (typeof Engine === 'undefined') return;
          Engine.opts.infiniteNades = !!inf.checked;
          Engine.opts.maxActiveNades = 12;
          if (Engine.opts.sameLoadout) Engine.opts.kitVersion = (Engine.opts.extendedKits || Engine.opts.infiniteNades) ? 2 : 1;
          renderDeployTab();
          if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click');
        });
      }
    }
    const modeCards = $('modeCards');
    if (modeCards && modeCards.parentNode && !$('optSniperDuelRow')) {
      const m2 = document.createElement('div');
      m2.id = 'optSniperDuelRow';
      m2.className = 'm2-subcontrols hidden';
      m2.innerHTML =
        `<span>M02 狙击对决规则：</span>` +
        `<div class="seg" id="optSdSize"><button type="button" data-sd-size="1" class="on">1v1</button><button type="button" data-sd-size="2">2v2</button><button type="button" data-sd-size="5">5v5</button></div>` +
        `<label class="lbchk" for="optSdNoscope"><input type="checkbox" id="optSdNoscope"><span>仅盲狙</span></label>` +
        `<label class="lbchk" for="optSdOneShot"><input type="checkbox" id="optSdOneShot"><span>一击决胜</span></label>` +
        `<div class="m2-rule-tags" id="optSdRuleTags"></div>`;
      modeCards.parentNode.appendChild(m2);
      m2.addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-sd-size]');
        if (!b || typeof Engine === 'undefined') return;
        const sz = Number(b.dataset.sdSize) === 2 ? 2 : (Number(b.dataset.sdSize) === 5 ? 5 : 1);
        Engine.opts.sniperDuel = Object.assign({ teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' }, Engine.opts.sniperDuel || null, { teamSize: sz });
        Engine.opts.size = sz;
        renderDeployTab();
        if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click');
      });
      const ns = $('optSdNoscope');
      const os = $('optSdOneShot');
      if (ns) ns.addEventListener('change', () => {
        if (typeof Engine === 'undefined') return;
        Engine.opts.sniperDuel = Object.assign({ teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' }, Engine.opts.sniperDuel || null, { noscopeOnly: !!ns.checked });
        renderDeployTab();
      });
      if (os) os.addEventListener('change', () => {
        if (typeof Engine === 'undefined') return;
        Engine.opts.sniperDuel = Object.assign({ teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' }, Engine.opts.sniperDuel || null, { oneShotKill: !!os.checked });
        renderDeployTab();
      });
    }
  }
  function ensureCloudM2M6Rows() {
    const slRow = $('cloudSameLoadoutRow');
    if (slRow && slRow.parentNode && !$('cloudM6SubRow')) {
      const m6 = document.createElement('div');
      m6.id = 'cloudM6SubRow';
      m6.className = 'm6-subcontrols';
      m6.innerHTML =
        `<label class="lbchk" for="cloudExtendedKitsChk"><input type="checkbox" id="cloudExtendedKitsChk"><span>M06 扩展套装(v2)</span></label>` +
        `<label class="lbchk" for="cloudInfiniteNadesChk"><input type="checkbox" id="cloudInfiniteNadesChk"><span>无限投掷(娱乐 · ≤12)</span></label>`;
      slRow.parentNode.appendChild(m6);
      const ek = $('cloudExtendedKitsChk');
      const inf = $('cloudInfiniteNadesChk');
      if (ek) ek.addEventListener('change', () => { cloudDraft.extendedKits = !!ek.checked; renderCloudTab(); });
      if (inf) inf.addEventListener('change', () => { cloudDraft.infiniteNades = !!inf.checked; renderCloudTab(); });
    }
    const modeBox = $('cloudCreateModes');
    if (modeBox && modeBox.parentNode && !$('cloudSniperDuelRow')) {
      const m2 = document.createElement('div');
      m2.id = 'cloudSniperDuelRow';
      m2.className = 'm2-subcontrols hidden';
      m2.innerHTML =
        `<span>M02 狙击对决：</span>` +
        `<div class="seg" id="cloudSdSize"><button type="button" data-csd-size="1" class="on">1v1</button><button type="button" data-csd-size="2">2v2</button><button type="button" data-csd-size="5">5v5</button></div>` +
        `<label class="lbchk" for="cloudSdNoscope"><input type="checkbox" id="cloudSdNoscope"><span>仅盲狙</span></label>` +
        `<label class="lbchk" for="cloudSdOneShot"><input type="checkbox" id="cloudSdOneShot"><span>一击决胜</span></label>`;
      modeBox.parentNode.appendChild(m2);
      m2.addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-csd-size]');
        if (!b) return;
        const sz = Number(b.dataset.csdSize) === 2 ? 2 : (Number(b.dataset.csdSize) === 5 ? 5 : 1);
        cloudDraft.sniperDuel = Object.assign({ teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' }, cloudDraft.sniperDuel || null, { teamSize: sz });
        renderCloudTab();
      });
      const ns = $('cloudSdNoscope');
      const os = $('cloudSdOneShot');
      if (ns) ns.addEventListener('change', () => { cloudDraft.sniperDuel.noscopeOnly = !!ns.checked; renderCloudTab(); });
      if (os) os.addEventListener('change', () => { cloudDraft.sniperDuel.oneShotKill = !!os.checked; renderCloudTab(); });
    }
  }
  function formatSdRuleTags(sd) {
    if (typeof ModesV9 !== 'undefined' && typeof ModesV9.formatSniperDuelRuleTags === 'function') {
      return ModesV9.formatSniperDuelRuleTags(sd);
    }
    const r = sd || {};
    const sz = r.teamSize === 2 ? '2v2' : (r.teamSize === 5 ? '5v5' : '1v1');
    const out = [sz, '仅狙击+近战'];
    if (r.noscopeOnly) out.push('仅盲狙');
    if (r.oneShotKill) out.push('一击决胜');
    return out;
  }

  function renderDeployTab() {
    if (typeof Engine === 'undefined') return;
    const O = Engine.opts;
    const curModeMeta = MODE_BY_ID[O.mode] || MODES[0];
    if (curModeMeta && curModeMeta.group) activeGroup = curModeMeta.group;

    // 1. Mode groups
    const grpEl = $('modeGroupTabs');
    if (grpEl) {
      grpEl.innerHTML = MODE_GROUPS.map((g) => {
        const on = g.id === activeGroup;
        return `<button type="button" class="mg-btn${on ? ' on' : ''}" data-mgrp="${g.id}" aria-pressed="${on ? 'true' : 'false'}"><span>${esc(g.label)}</span><small>${esc(g.sub)}</small></button>`;
      }).join('');
    }

    // 2. Mode cards in active group
    const cardsEl = $('modeCards');
    if (cardsEl) {
      const groupModes = MODES.filter((m) => m.group === activeGroup);
      cardsEl.innerHTML = groupModes.map((m) => {
        const on = O.mode === m.id;
        const newTag = m.isNew ? '<span class="pill-new">NEW</span>' : '';
        return `<button type="button" class="card${on ? ' active' : ''}" data-mode="${m.id}" aria-pressed="${on ? 'true' : 'false'}" style="--mode-acc:${m.accent}">` +
          `<div class="ct">${esc(m.name)}${newTag}</div>` +
          `<div class="cd">${esc(m.desc)}</div>` +
          `</button>`;
      }).join('');
    }

    // 3. 19 Visual Map Cards（含 Batch 6 L01–L10 全图）
    const mapGrid = $('optMap');
    const allMaps = getAllMaps();
    if (mapGrid) {
      mapGrid.innerHTML = allMaps.map((mp) => {
        const on = O.map === mp.id;
        const suited = mp.modes.includes(O.mode) || O.mode === 'range';
        const badge = mp.isNew ? `<span class="mc-tag new">${esc(mp.tag)}</span>` : `<span class="mc-tag">${esc(mp.tag)}</span>`;
        return `<button type="button" class="map-card${on ? ' on' : ''}${suited ? '' : ' unsuited'}" data-v="${mp.id}" aria-pressed="${on ? 'true' : 'false'}" style="--mp-acc:${mp.accent}">` +
          `<div class="mc-head">${badge}<span class="mc-en">${esc(mp.en)}</span></div>` +
          `<div class="mc-meta"><strong>${esc(mp.name)}</strong><span>${esc(mp.sub)}</span></div>` +
          `</button>`;
      }).join('');
    }

    // 4. 8 Mixable Mutator Pills
    const mutEl = $('optMutators');
    if (mutEl) {
      const cur = Array.isArray(O.mutators) ? O.mutators : [];
      const wepMut = cur.find((x) => x === 'pistol' || x === 'sniper' || x === 'scout') || '';
      mutEl.innerHTML = MUTATORS.map((m) => {
        const on = m.group === 'weapon' ? (m.id === wepMut) : cur.includes(m.id);
        const cls = ['mut-pill', m.cls || '', on ? 'on' : ''].filter(Boolean).join(' ');
        const tag = m.isNew ? '<i>5.0</i>' : '';
        return `<button type="button" class="${cls}" data-mut="${m.id}" title="${esc(m.desc)}" aria-pressed="${on ? 'true' : 'false'}">${esc(m.name)}${tag}</button>`;
      }).join('');
    }

    // 5. Conditional Rows (Parkour / Range / Wingman)
    const isRange = O.mode === 'range';
    const isParkour = O.mode === 'parkour';
    const isWingman = O.mode === 'wingman';
    const isZombie = O.mode === 'zombie';
    const isRetake = O.mode === 'retake';
    if ($('optDiffRow')) $('optDiffRow').classList.toggle('hidden', isRange || isParkour);
    if ($('optSizeRow')) $('optSizeRow').classList.toggle('hidden', isRange || isParkour || isWingman);
    if ($('optTeamRow')) $('optTeamRow').classList.toggle('hidden', isParkour || isZombie);
    if ($('optMutRow')) $('optMutRow').classList.toggle('hidden', isRange || isParkour);
    // T01 回防训练编辑器入口条（选中残局回防模式时显示）
    let rtRow = $('optRetakeEditorRow');
    const mutRowRef = $('optMutRow');
    if (!rtRow && mutRowRef && mutRowRef.parentNode) {
      rtRow = document.createElement('div');
      rtRow.id = 'optRetakeEditorRow';
      rtRow.className = 'v8-same-loadout-row retake-ed-row';
      rtRow.innerHTML =
        `<span class="rte-row-lbl" id="optRetakeSummary">回防训练编辑器 (T01)：可自定义 A/B 点、1v2/1v3、剩余时间、拆弹器与复现种子</span>` +
        `<button type="button" class="mini primary" id="btnDeployRetakeEditor">打开回防编辑器</button>`;
      mutRowRef.parentNode.insertBefore(rtRow, mutRowRef.nextSibling);
      const btn = $('btnDeployRetakeEditor');
      if (btn) {
        btn.addEventListener('click', () => {
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          if (typeof Engine !== 'undefined' && typeof Engine.openRetakeEditor === 'function') {
            Engine.openRetakeEditor();
          }
        });
      }
    }
    if (rtRow) {
      rtRow.classList.toggle('hidden', !isRetake);
      const sumEl = $('optRetakeSummary');
      if (sumEl && typeof RetakeEditor !== 'undefined' && RetakeEditor.getConfig) {
        const rc = RetakeEditor.getConfig();
        const activeTag = (RetakeEditor.isActive && RetakeEditor.isActive()) ? '已启用' : '未启用';
        sumEl.textContent = `回防训练 (T01 · ${activeTag})：${rc.site || 'A'}点 · ${rc.playerSide || 'CT'} ${rc.scenario || '1v2'} · ${rc.timeLeftSec || 28}s · 种子 #${rc.seed || 202601}`;
      }
    }
    ensureDeploySameLoadoutRow();
    ensureDeployM2M6Rows();
    const isSniperDuel = O.mode === 'sniper_duel';
    const sdRow = $('optSniperDuelRow');
    if (sdRow) {
      sdRow.classList.toggle('hidden', !isSniperDuel);
      const sd = O.sniperDuel || (O.sniperDuel = { teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' });
      const szBox = $('optSdSize');
      if (szBox) szBox.querySelectorAll('[data-sd-size]').forEach((b) => b.classList.toggle('on', Number(b.dataset.sdSize) === (sd.teamSize || 1)));
      if ($('optSdNoscope')) $('optSdNoscope').checked = !!sd.noscopeOnly;
      if ($('optSdOneShot')) $('optSdOneShot').checked = !!sd.oneShotKill;
      if ($('optSdRuleTags')) $('optSdRuleTags').innerHTML = formatSdRuleTags(sd).map((t) => `<span class="m2-rtag">${esc(t)}</span>`).join('');
    }
    const m6Row = $('optM6SubRow');
    if (m6Row) {
      m6Row.classList.toggle('hidden', isRange || isParkour);
      if ($('optExtendedKitsChk')) {
        $('optExtendedKitsChk').disabled = !(V8_SL_MODES.has(O.mode) && O.sameLoadout);
        $('optExtendedKitsChk').checked = !!(V8_SL_MODES.has(O.mode) && O.sameLoadout && O.extendedKits);
      }
      if ($('optInfiniteNadesChk')) {
        $('optInfiniteNadesChk').checked = !!O.infiniteNades;
      }
    }
    // F08 6 套天气预设选择器（标准竞技模式锁定默认天气并提示原因）
    const weatherRow = $('optWeatherRow');
    const weatherEl = $('optWeatherPresets');
    const weatherHint = $('optWeatherHint');
    if (weatherRow && weatherEl) {
      const isSpaceMap = O.map === 'orbital' || O.map === 'iwanna' || O.map === 'lost_station';
      weatherRow.classList.toggle('hidden', isSpaceMap);
      const locked = isWeatherLockedFor({
        mode: O.mode,
        map: O.map,
        mutators: O.mutators,
        sameLoadout: O.sameLoadout,
        extendedKits: O.extendedKits,
        infiniteNades: O.infiniteNades,
        lowGrav: O.lowGrav,
        online: false,
        isRoom: false,
      });
      if (locked && O.weatherPreset && O.weatherPreset !== 'default') {
        O.weatherPreset = 'default';
      }
      const curW = locked ? 'default' : (O.weatherPreset || 'default');
      if (weatherHint) {
        weatherHint.textContent = locked ? '标准竞技已锁定默认天气' : '支持 6 套天气与环境光影';
        weatherHint.classList.toggle('locked', locked);
        weatherHint.title = locked ? WEATHER_RANKED_LOCK_TIP : '自定义对局可实时切换 6 套天气预设';
      }
      const list = getWeatherPresetList();
      weatherEl.innerHTML = list.map((w) => {
        const on = curW === w.id;
        const dis = locked && w.id !== 'default';
        const tip = dis ? WEATHER_RANKED_LOCK_TIP : (w.desc || w.name);
        return `<button type="button" class="weather-pill${on ? ' on' : ''}${dis ? ' locked' : ''}" data-weather="${esc(w.id)}" title="${esc(tip)}" aria-pressed="${on ? 'true' : 'false'}"${dis ? ' disabled aria-disabled="true"' : ''}>${esc(w.name)}</button>`;
      }).join('');
    }
    const slRow = $('optSameLoadoutRow');
    const slChk = $('optSameLoadoutChk');
    const slNote = $('optSameLoadoutNote');
    if (slRow && slChk && slNote) {
      const allowed = V8_SL_MODES.has(O.mode);
      if (!allowed && O.sameLoadout) O.sameLoadout = false;
      slRow.classList.toggle('hidden', isRange || isParkour);
      slChk.disabled = !allowed;
      slChk.checked = !!(allowed && O.sameLoadout);
      const hasExcl = (O.mutators || []).some((x) => V8_SL_EXCL_MUTS.has(x));
      slNote.textContent = !allowed
        ? '仅回合制模式（竞技/搭档/回防）支持同装对决'
        : slChk.checked
          ? '已启用：自动禁用随机枪/手枪/狙击/鸟狙修改器，本回合禁购'
          : hasExcl
            ? '提示：开启后将自动取消互斥的武器修改器'
            : '可选：每回合双方统一发装（6 套标准配装）';
    }

    const syncSeg = (id, val) => {
      const el = $(id);
      if (!el) return;
      el.querySelectorAll('[data-v]').forEach((b) => {
        const on = b.dataset.v === String(val);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };
    syncSeg('optTeam', O.team);
    syncSeg('optDiff', O.diff);
    syncSeg('optSize', O.size);
    syncSeg('optGrav', O.lowGrav ? '1' : '0');

    // Deploy CTA summary + C07 Integrated Dashboard Summary
    const sum = $('deploySummary');
    if (sum) {
      const mMeta = MODE_BY_ID[O.mode] || MODES[0];
      const mpMeta = getMapMeta(O.map);
      const mutCount = (O.mutators || []).length;
      const trackTxt = '';
      sum.textContent = `${mMeta.short} · ${mpMeta.name}${trackTxt}${O.lowGrav ? ' · 0.48g' : ''}${mutCount ? ` · ${mutCount} 项词条` : ''}`;
    }
    renderLobbyDashboardSummary();
  }

  // ---------------- Tab 3: 云端战局 ----------------
  function renderCloudRoomList() {
    const box = $('cloudRoomList');
    if (!box) return;
    const isConnected = typeof Lobby !== 'undefined' && !!Lobby.conn;
    const activeBanner = $('cloudActiveRoomBanner');
    if (activeBanner) {
      activeBanner.classList.toggle('hidden', !isConnected);
      if (isConnected) {
        activeBanner.innerHTML =
          `<div><strong>已在云端房间 ${esc(Lobby.roomCode || '')}</strong><span>${Lobby.role === 'host' ? '房主' : Lobby.role === 'spec' ? '观战席' : '队员'} · 当前 ${Lobby.players.length} 人在线</span></div>` +
          `<button type="button" class="primary mini" data-cloud-open-room="1">进入房间候场大厅</button>`;
      }
    }
    if (cloudLoading && !cloudRooms.length) {
      box.innerHTML = '<div class="cloud-empty">正在扫描云端活跃战局…</div>';
      return;
    }
    if (!cloudRooms.length) {
      box.innerHTML = '<div class="cloud-empty">当前暂无公开活跃战局 · 可在右侧一键创建云端房间或输入 6 位房间码直连</div>';
      return;
    }
    box.innerHTML = cloudRooms.map((r) => {
      const modeName = ONLINE_MODE_LABELS[r.mode] || '5v5 爆破竞技';
      const mp = MAP_BY_ID[r.mapId] || MAPS[0];
      const isLive = r.phase === 'live' || r.phase === 'freeze' || r.phase === 'round_over';
      const scoreHtml = isLive ? `<span class="cr-score">CT ${Number(r.scoreBlue) || 0} : ${Number(r.scoreRed) || 0} T</span>` : '';
      const full = Number(r.humanCount) >= Number(r.maxHumans);
      const roomBadges = (r.hasPassword ? '<span class="lbpub-state pass">🔒 密码</span>' : '') +
        (r.locked ? '<span class="lbpub-state lock">已锁</span>' : '') +
        (r.coopMode ? '<span class="lbpub-state">好友协作</span>' : '') +
        (r.isRankedStandard === false && !r.coopMode ? '<span class="lbpub-state">自定义</span>' : '') +
        (Array.isArray(r.activeRuleTags) ? r.activeRuleTags.slice(0, 4).map((tg) => `<span class="m2-rtag">${esc(tg)}</span>`).join('') : '');
      const actions = full
        ? `<button type="button" class="mini primary" data-cloud-spec="${esc(r.code)}">观战</button>`
        : (isLive
          ? `<button type="button" class="mini" data-cloud-spec="${esc(r.code)}">观战</button><button type="button" class="mini primary" data-cloud-join="${esc(r.code)}">中途加入</button>`
          : `<button type="button" class="mini primary" data-cloud-join="${esc(r.code)}">一键参战</button>`);
      return `<div class="cloud-room-card">` +
        `<div class="cr-left">` +
        `<div class="cr-top"><span class="lbpub-code">${esc(r.code)}</span><strong>${esc(r.hostName || r.name || '沙暴战局')}</strong><span class="lbpub-state${isLive ? ' live' : ''}">${isLive ? '激战中' : '候场中'}</span>${roomBadges}</div>` +
        `<div class="cr-sub"><span>${esc(mp.name)}</span><span>·</span><span>${esc(modeName)}</span><span>·</span><span>${Number(r.humanCount) || 0}/${Number(r.maxHumans) || 10} 真人</span>${scoreHtml}</div>` +
        `</div>` +
        `<div class="cr-actions">${actions}</div>` +
        `</div>`;
    }).join('');
  }

  function renderCloudTab() {
    const modeBox = $('cloudCreateModes');
    if (modeBox) {
      const onlineModes = MODES.filter((m) => m.onlineId);
      modeBox.innerHTML = onlineModes.map((m) => {
        const on = cloudDraft.mode === m.id;
        return `<button type="button" class="cc-pill${on ? ' on' : ''}" data-cmode="${m.id}" aria-pressed="${on ? 'true' : 'false'}">${esc(m.short)}</button>`;
      }).join('');
    }
    const mapBox = $('cloudCreateMaps');
    if (mapBox) {
      mapBox.innerHTML = getAllMaps().map((mp) => {
        const on = cloudDraft.map === mp.id;
        return `<button type="button" class="cc-pill${on ? ' on' : ''}" data-cmap="${mp.id}" aria-pressed="${on ? 'true' : 'false'}">${esc(mp.name)}</button>`;
      }).join('');
    }
    const mutBox = $('cloudCreateMuts');
    if (mutBox) {
      const wepMut = cloudDraft.mutators.find((x) => x === 'pistol' || x === 'sniper' || x === 'scout') || '';
      mutBox.innerHTML = MUTATORS.map((m) => {
        const on = m.group === 'weapon' ? m.id === wepMut : cloudDraft.mutators.includes(m.id);
        return `<button type="button" class="cc-pill${on ? ' on' : ''}" data-cmut="${m.id}" aria-pressed="${on ? 'true' : 'false'}">${esc(m.name)}</button>`;
      }).join('');
    }
    const cWeatherBox = $('cloudCreateWeather');
    const cWeatherHint = $('cloudWeatherHint');
    if (cWeatherBox) {
      const isCloudSpaceOrParkour = cloudDraft.map === 'orbital' || cloudDraft.map === 'iwanna' || cloudDraft.map === 'lost_station' || cloudDraft.mode === 'parkour';
      const locked = isWeatherLockedFor({
        mode: cloudDraft.mode,
        map: cloudDraft.map,
        mutators: cloudDraft.mutators,
        sameLoadout: cloudDraft.sameLoadout,
        extendedKits: cloudDraft.extendedKits,
        infiniteNades: cloudDraft.infiniteNades,
        coopMode: cloudDraft.coopMode,
        presetId: cloudDraft.presetId || '',
        online: true,
        isRoom: true,
      });
      if (locked && cloudDraft.weatherPreset !== 'default') {
        cloudDraft.weatherPreset = 'default';
      }
      const curW = locked ? 'default' : (cloudDraft.weatherPreset || 'default');
      if (cWeatherHint) {
        cWeatherHint.textContent = locked ? (isCloudSpaceOrParkour ? '深空/跑酷锁定默认' : '标准竞技锁定默认') : '房主同步至全员';
        cWeatherHint.classList.toggle('locked', locked);
        cWeatherHint.title = locked ? WEATHER_RANKED_LOCK_TIP : '所有加入房间的玩家将同步应用此天气预设';
      }
      const list = getWeatherPresetList();
      cWeatherBox.innerHTML = list.map((w) => {
        const on = curW === w.id;
        const dis = locked && w.id !== 'default';
        const tip = dis ? WEATHER_RANKED_LOCK_TIP : (w.desc || w.name);
        return `<button type="button" class="cc-pill weather-pill${on ? ' on' : ''}${dis ? ' locked' : ''}" data-cweather="${esc(w.id)}" title="${esc(tip)}" aria-pressed="${on ? 'true' : 'false'}"${dis ? ' disabled aria-disabled="true"' : ''}>${esc(w.name)}</button>`;
      }).join('');
    }
    const regBox = $('cloudCreateRegion');
    if (regBox) {
      regBox.querySelectorAll('[data-creg]').forEach((b) => {
        const on = b.dataset.creg === cloudDraft.region;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    const pubChk = $('cloudPublicChk');
    if (pubChk) pubChk.checked = !!cloudDraft.isPublic;
    const coopChk = $('cloudCoopChk');
    if (coopChk) coopChk.checked = !!cloudDraft.coopMode;
    ensureCloudSameLoadoutRow();
    ensureCloudM2M6Rows();
    const cSdRow = $('cloudSniperDuelRow');
    if (cSdRow) {
      cSdRow.classList.toggle('hidden', cloudDraft.mode !== 'sniper_duel');
      const csd = cloudDraft.sniperDuel || (cloudDraft.sniperDuel = { teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' });
      const cSzBox = $('cloudSdSize');
      if (cSzBox) cSzBox.querySelectorAll('[data-csd-size]').forEach((b) => b.classList.toggle('on', Number(b.dataset.csdSize) === (csd.teamSize || 1)));
      if ($('cloudSdNoscope')) $('cloudSdNoscope').checked = !!csd.noscopeOnly;
      if ($('cloudSdOneShot')) $('cloudSdOneShot').checked = !!csd.oneShotKill;
    }
    if ($('cloudExtendedKitsChk')) {
      $('cloudExtendedKitsChk').disabled = !(V8_SL_MODES.has(cloudDraft.mode) && cloudDraft.sameLoadout);
      $('cloudExtendedKitsChk').checked = !!(V8_SL_MODES.has(cloudDraft.mode) && cloudDraft.sameLoadout && cloudDraft.extendedKits);
    }
    if ($('cloudInfiniteNadesChk')) $('cloudInfiniteNadesChk').checked = !!cloudDraft.infiniteNades;
    const cSlChk = $('cloudSameLoadoutChk');
    const cSlNote = $('cloudSameLoadoutNote');
    if (cSlChk && cSlNote) {
      const allowed = V8_SL_MODES.has(cloudDraft.mode);
      if (!allowed && cloudDraft.sameLoadout) cloudDraft.sameLoadout = false;
      cSlChk.disabled = !allowed;
      cSlChk.checked = !!(allowed && cloudDraft.sameLoadout);
      cSlNote.textContent = !allowed
        ? '仅回合制（竞技/搭档/回防）可用'
        : cSlChk.checked
          ? '已互斥清理武器修改器，由房主/权威端每回合发装'
          : '每回合双方同装对决，禁购';
    }
    renderCloudPresets();
    renderCloudRoomList();
  }

  function renderCloudFriendsActive(list) {
    const box = $('cloudFriendsActive');
    if (!box) return;
    const rows = Array.isArray(list) ? list : [];
    if (!rows.length) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = `<span class="fa-lbl">好友正在玩</span>` + rows.slice(0, 6).map((f) => {
      const code = esc(f.roomCode || f.code || '');
      const name = esc(f.displayName || f.username || f.name || '好友');
      const mp = MAP_BY_ID[f.mapId] || MAPS[0];
      const full = Number(f.humanCount) >= Number(f.maxHumans) || !!f.locked;
      const lockBadge = f.hasPassword ? ' 🔒' : '';
      const btn = full
        ? `<button type="button" class="mini" data-friend-spec="${code}">观战</button>`
        : `<button type="button" class="mini primary" data-friend-join="${code}">加入</button><button type="button" class="mini" data-friend-spec="${code}">观战</button>`;
      return `<div class="fa-chip"><strong class="fa-name">${name}${lockBadge}</strong><span class="fa-meta">${esc(mp.name)} · ${Number(f.humanCount) || 0}/${Number(f.maxHumans) || 10}${f.locked ? ' · 已锁' : ''}</span>${btn}</div>`;
    }).join('');
    // C07: 好友上线侧边提示（按 userId + roomCode 去重，可关闭）
    for (const f of rows.slice(0, 3)) {
      const uid = f.userId || f.username || f.displayName || '';
      const code = f.roomCode || f.code || '';
      const mp = getMapMeta(f.mapId || 'dust');
      pushFriendToast({
        key: `online:${uid}:${code}`,
        kind: 'online',
        title: `${f.displayName || f.username || '好友'} 正在线`,
        body: code ? `正在「${mp.name}」战局中 (${code})` : `当前在线 · ${mp.name}`,
        roomCode: code,
      });
    }
  }

  async function refreshCloudFriendsAndPing() {
    if (typeof Lobby !== 'undefined' && typeof Lobby.refreshFriendsActive === 'function') {
      try {
        const res = await Lobby.refreshFriendsActive();
        renderCloudFriendsActive(Array.isArray(res) ? res : (res && res.friends));
      } catch (_) { /* ignore */ }
    } else if (typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated()) {
      try {
        const r = await fetch('/api/arena/friends-active', { cache: 'no-store' });
        if (r.ok) {
          const d = await r.json().catch(() => null);
          renderCloudFriendsActive(d && d.friends);
        }
      } catch (_) { /* ignore */ }
    }
    if (typeof Lobby !== 'undefined' && typeof Lobby.probeRegionLatency === 'function') {
      try { await Lobby.probeRegionLatency(); } catch (_) { /* ignore */ }
    }
  }

  async function refreshCloudPresets() {
    if (typeof SandstormAccount === 'undefined' || !SandstormAccount.isAuthenticated() || typeof SandstormAccount.fetchRoomPresets !== 'function') {
      cloudPresets = [];
      renderCloudPresets();
      return;
    }
    const res = await SandstormAccount.fetchRoomPresets();
    cloudPresets = Array.isArray(res && res.presets) ? res.presets : [];
    renderCloudPresets();
  }

  function renderCloudPresets() {
    const box = $('cloudPresetList');
    if (!box) return;
    if (!cloudPresets.length) {
      box.innerHTML = '<div class="cloud-empty">暂无已保存房间预设（登录可保存最多 12 套好友房配置）</div>';
      return;
    }
    box.innerHTML = cloudPresets.map((p) => {
      const active = cloudDraft.presetId === p.id;
      const cfg = p.config || {};
      const mLabel = ONLINE_MODE_LABELS[cfg.mode] || cfg.mode || '爆破';
      const mp = MAP_BY_ID[cfg.mapId] || MAPS[0];
      return `<div class="cr-preset-item${active ? ' on' : ''}">` +
        `<button type="button" class="cc-pill${active ? ' on' : ''}" data-cpreset-apply="${esc(p.id)}">${esc(p.name)} · ${esc(mp.name)} · ${esc(mLabel)}${cfg.coopMode ? ' · 协作' : ''}</button>` +
        `<button type="button" class="mini" data-cpreset-del="${esc(p.id)}" title="删除预设">×</button>` +
        `</div>`;
    }).join('');
  }

  // ---------------- Tab 4: 悬赏与军衔 ----------------
  function renderContractsTab() {
    const host = $('tabContractsBody');
    if (!host) return;
    const summary = (typeof Contracts !== 'undefined' && Contracts.getSummary)
      ? Contracts.getSummary()
      : { daily: [], weekly: [], bonusXp: 0, unclaimedCount: 0, masteries: [], honorRoadmap: [] };
    const isAdmin = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAdmin && SandstormAccount.isAdmin();

    const renderContractCard = (c) => {
      const pct = Math.min(100, Math.round(((c.progress || 0) / Math.max(1, c.target || 1)) * 100));
      const rewardChip = c.rewardItem ? `<span class="ct-reward-item">解锁：${esc(c.rewardItem.name || c.rewardItem.id)}</span>` : '';
      let btnHtml = `<span class="ct-status">${c.progress || 0} / ${c.target}</span>`;
      if (c.claimed) {
        btnHtml = '<span class="ct-status done">已领取 ✓</span>';
      } else if (c.completed) {
        btnHtml = `<button type="button" class="mini primary" data-claim-contract="${esc(c.id)}">领取 +${c.xp} XP</button>`;
      }
      return `<div class="ct-card${c.completed ? ' done' : ''}${c.claimed ? ' claimed' : ''}">` +
        `<div class="ct-head"><span class="ct-badge">${esc(c.badge || (c.period === 'weekly' ? 'WEEKLY' : 'DAILY'))}</span><strong>${esc(c.title)}</strong><span class="ct-xp">+${c.xp} XP</span></div>` +
        `<div class="ct-desc">${esc(c.desc)}</div>` +
        `<div class="ct-bar"><i style="width:${pct}%"></i></div>` +
        `<div class="ct-foot"><div>${rewardChip}</div>${btnHtml}</div>` +
        `</div>`;
    };

    const claimAllBtn = summary.unclaimedCount > 0
      ? `<button type="button" class="mini primary" id="btnClaimAllContracts">一键领取全部 (${summary.unclaimedCount})</button>`
      : '';

    const honorHtml = HONOR_COSMETICS.map((h) => {
      const unlocked = typeof SandstormAccount !== 'undefined' && SandstormAccount.isItemUnlocked
        ? SandstormAccount.isItemUnlocked(h.kind, h.id)
        : false;
      const road = (summary.honorRoadmap || []).find((r) => r.id === h.id);
      const pct = unlocked ? 100 : (road ? road.progressPct : 0);
      return `<div class="honor-card${unlocked ? ' unlocked' : ''}" style="--h-col:${h.color}">` +
        `<div class="hc-top"><strong>${esc(h.name)}</strong><span class="hc-state">${unlocked ? (isAdmin ? '管理员已全解锁' : '已解锁 ✓') : '未解锁'}</span></div>` +
        `<div class="hc-req">${esc(h.req)}</div>` +
        `<div class="ct-bar"><i style="width:${pct}%;background:${h.color}"></i></div>` +
        `</div>`;
    }).join('');

    const masteries = (summary.masteries || []).slice(0, 32);
    const masteryHtml = masteries.map((m) =>
      `<button type="button" class="mast-card" data-jump-armory="${esc(m.weaponId)}" style="--m-col:${m.tierColor}">` +
      `<div class="mast-top"><span class="mast-wep">${esc(m.weaponName)}</span><span class="mast-tier" style="color:${m.tierColor}">${esc(m.tierLabel)}</span></div>` +
      `<div class="mast-bar"><i style="width:${m.progressPct}%;background:${m.tierColor}"></i></div>` +
      `<div class="mast-sub"><span>★ ${m.kills} 杀</span><span>下阶 ${m.nextKills}</span></div>` +
      `</button>`,
    ).join('');

    host.innerHTML =
      `<div class="ct-section-head"><div><h3>每日战术悬赏 <small>${esc(summary.dailyKey || '')}</small></h3><p>UTC 每日自动轮换 · 累计奖励经验 ${summary.bonusXp || 0} XP</p></div>${claimAllBtn}</div>` +
      `<div class="ct-grid">${(summary.daily || []).map(renderContractCard).join('')}</div>` +
      `<div class="ct-section-head"><div><h3>每周精英悬赏 <small>${esc(summary.weeklyKey || '')}</small></h3><p>完成周常即可免费解锁动态 Shader 传说涂装与 3D 挂件</p></div></div>` +
      `<div class="ct-grid">${(summary.weekly || []).map(renderContractCard).join('')}</div>` +
      `<div class="ct-section-head"><div><h3>荣耀涂装与挂件解锁路线</h3><p>全免费可肝解锁，或通过管理员后台定向授予</p></div></div>` +
      `<div class="honor-grid">${honorHtml}</div>` +
      `<div class="ct-section-head"><div><h3>全武器熟练度墙 (32 款)</h3><p>铜阶 15 杀 · 银阶 50 杀 · 金阶 150 杀 · 大师阶 300 杀（点击跳转军械工坊）</p></div></div>` +
      `<div class="mast-grid">${masteryHtml}</div>`;
  }

  // ---------------- Tab 5: 战绩荣誉殿堂 ----------------
  function buildRadarSvg(axes) {
    const cx = 110, cy = 105, R = 74;
    const n = axes.length;
    const pt = (i, r) => {
      const a = (-90 + (360 / n) * i) * (Math.PI / 180);
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    };
    const rings = [0.25, 0.5, 0.75, 1].map((f) => {
      const pts = axes.map((_, i) => pt(i, R * f).map((v) => v.toFixed(1)).join(',')).join(' ');
      return `<polygon points="${pts}" class="radar-grid"/>`;
    }).join('');
    const spokes = axes.map((_, i) => {
      const [x, y] = pt(i, R);
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="radar-spoke"/>`;
    }).join('');
    const dataPts = axes.map((a, i) => pt(i, R * clamp(a.val, 0.08, 1)).map((v) => v.toFixed(1)).join(',')).join(' ');
    const dots = axes.map((a, i) => {
      const [x, y] = pt(i, R * clamp(a.val, 0.08, 1));
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" class="radar-dot"/>`;
    }).join('');
    const labels = axes.map((a, i) => {
      const [x, y] = pt(i, R + 18);
      return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" class="radar-lbl">${esc(a.label)}</text>`;
    }).join('');
    return `<svg class="career-radar-svg" viewBox="0 0 220 210" aria-label="个人生涯五维能力雷达图">${rings}${spokes}<polygon points="${dataPts}" class="radar-poly"/>${dots}${labels}</svg>`;
  }

  async function refreshHallData() {
    if (hallLoading) return;
    hallLoading = true;
    renderHallTab();
    try {
      if (typeof SandstormAccount !== 'undefined') {
        if (hallBoard === 'weekly' && typeof SandstormAccount.fetchWeeklyCurrent === 'function') {
          hallWeekly = await SandstormAccount.fetchWeeklyCurrent();
          hallEntries = (hallWeekly && Array.isArray(hallWeekly.leaderboard)) ? hallWeekly.leaderboard : [];
        } else if (hallBoard === 'parkour') {
          const r = await SandstormAccount.fetchParkourLeaderboard(hallParkourMap, hallParkourTrack, 20);
          hallEntries = r.entries || [];
        } else if (hallBoard === 'online') {
          const r = await SandstormAccount.fetchLeaderboard('online', 'rating', 20);
          hallEntries = r.entries || [];
        } else {
          const r = await SandstormAccount.fetchLeaderboard('total', 'xp', 20);
          hallEntries = r.entries || [];
        }
        if (SandstormAccount.isAuthenticated()) {
          const mh = await SandstormAccount.fetchMatchHistory('', 10);
          hallHistory = mh.matches || [];
        } else {
          hallHistory = [];
        }
      }
    } catch (e) {
      hallEntries = [];
    } finally {
      hallLoading = false;
      renderHallTab();
    }
  }

  function renderHallTab() {
    const host = $('tabHallBody');
    if (!host) return;
    const isAuth = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated();
    const prof = isAuth ? SandstormAccount.profile : null;
    const career = (prof && prof.careerTotal) || (typeof SandstormAccount !== 'undefined' && SandstormAccount.readCareerCache()) || {};
    const matches = Number(career.matches) || 0;
    const wins = Number(career.wins) || 0;
    const kills = Number(career.kills) || 0;
    const deaths = Number(career.deaths) || 0;
    const headshots = Number(career.headshots) || 0;
    const damage = Number(career.damage) || 0;
    const mvps = Number(career.mvps) || 0;
    const kdNum = deaths > 0 ? kills / deaths : kills;
    const winPct = matches > 0 ? (wins / matches) : 0;
    const hsPct = kills > 0 ? (headshots / kills) : 0;
    const dpm = matches > 0 ? damage / matches : 0;
    const mvpRate = matches > 0 ? mvps / matches : 0;

    const radarSvg = buildRadarSvg([
      { label: `K/D ${kdNum.toFixed(2)}`, val: clamp(kdNum / 2.2, 0.1, 1) },
      { label: `爆头 ${Math.round(hsPct * 100)}%`, val: clamp(hsPct / 0.65, 0.1, 1) },
      { label: `胜率 ${Math.round(winPct * 100)}%`, val: clamp(winPct, 0.1, 1) },
      { label: `输出 ${Math.round(dpm)}`, val: clamp(dpm / 2200, 0.1, 1) },
      { label: `MVP ${mvps}`, val: clamp(mvpRate * 1.4, 0.1, 1) },
    ]);

    const rankProg = typeof SandstormAccount !== 'undefined' ? SandstormAccount.getMyRankProgress() : { rank: { name: '列兵', color: '#94a3b8' }, currentXp: 0, progressPct: 0, nextRank: null };
    const localPb = (typeof Parkour !== 'undefined' && Parkour.getBestMs) ? Parkour.getBestMs('orbital', 'hardcore') : 0;
    const bestParkour = Math.min(
      (prof && prof.parkourBestMs > 0) ? prof.parkourBestMs : Infinity,
      localPb > 0 ? localPb : Infinity,
      (Settings.data && Settings.data.parkourBestMs > 0) ? Settings.data.parkourBestMs : Infinity,
    );
    const pbTxt = Number.isFinite(bestParkour) ? fmtMs(bestParkour) : '未通关';

    // 16 Medals Wall
    const earnedSet = new Set(Array.isArray(prof && prof.medals) ? prof.medals : []);
    if (matches >= 1) earnedSet.add('first-blood');
    if (headshots >= 25) earnedSet.add('sharpshooter');
    if (headshots >= 150) earnedSet.add('headshot-master');
    if (matches >= 10) earnedSet.add('veteran-10');
    if (matches >= 50) earnedSet.add('veteran-50');
    if (wins >= 20) earnedSet.add('winner-streak');
    if (kills >= 100) earnedSet.add('centurion');
    if (kills >= 500) earnedSet.add('reaper-500');
    if (mvps >= 3) earnedSet.add('mvp-star');
    if (Settings.data && Settings.data.rangeBest && Settings.data.rangeBest.kills >= 25) earnedSet.add('range-ace');
    for (const hid of ['zombie_slayer', 'parkour_phantom', 'arsenal_master', 'blade_emperor']) {
      if (typeof SandstormAccount !== 'undefined' && SandstormAccount.isItemUnlocked && SandstormAccount.isItemUnlocked('honor', hid)) {
        earnedSet.add(hid);
      }
    }

    const medalsHtml = MEDALS_16.map((m) => {
      const has = earnedSet.has(m.id);
      return `<div class="medal-tile ${m.tier}${has ? ' earned' : ''}" title="${esc(m.desc)}">` +
        `<div class="mt-dot"></div>` +
        `<div class="mt-info"><strong>${esc(m.name)}</strong><span>${esc(m.desc)}</span></div>` +
        `</div>`;
    }).join('');

    // R05 持久军牌与 V9 特殊成就收藏（区分「单局五杀 (5K)」与「全员灭队 (敌方全歼)」，游客与登录均可查看）
    const v9Col = (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.getCareerCollection === 'function')
      ? AchievementsV9.getCareerCollection()
      : null;
    const v9Catalog = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.CATALOG)
      ? (Array.isArray(AchievementsV9.CATALOG) ? AchievementsV9.CATALOG : Object.values(AchievementsV9.CATALOG))
      : [
          { id: 'one_vs_three', name: '一夫当关', desc: '1v3 及以上残局获胜' },
          { id: 'clutch_win', name: '绝境翻盘', desc: '作为最后生还者赢下回合' },
          { id: 'deadeye_triple', name: '弹无虚发', desc: '单回合三杀且满足命中门槛' },
          { id: 'lightning_first_blood', name: '闪电突袭', desc: '开局限时内拿下首杀' },
          { id: 'afterlife_util', name: '同归于尽', desc: '阵亡后以投掷物完成击杀' },
          { id: 'art_of_death', name: '死亡艺术', desc: '单局达成三次爆头击杀' },
          { id: 'last_bullet', name: '最后一发', desc: '弹匣最后一发子弹完成击杀' },
          { id: 'clutch_defuse', name: '极限拆除', desc: '引爆前不足 1 秒完成拆弹' },
          { id: 'pentakill_5k', name: '单局五杀 (5K)', desc: '单回合内个人击杀 5 名敌方目标' },
          { id: 'team_wipe', name: '全员灭队 (敌方全歼)', desc: '单回合内独力全歼敌方全部存活成员' },
        ];
    const achMap = {};
    if (v9Col && Array.isArray(v9Col.achievements)) {
      for (const rec of v9Col.achievements) {
        if (rec && rec.id) achMap[rec.id] = rec;
      }
    } else if (v9Col && v9Col.achievements && typeof v9Col.achievements === 'object') {
      Object.assign(achMap, v9Col.achievements);
    }
    const countsMap = (v9Col && v9Col.counts && typeof v9Col.counts === 'object') ? v9Col.counts : {};
    let v9UnlockedCount = 0;
    const v9AchHtml = v9Catalog.map((a) => {
      const rec = achMap[a.id] || null;
      const cnt = Number((rec && rec.count) != null ? rec.count : (countsMap[a.id] || 0));
      const unlocked = !!(rec ? (rec.unlocked || cnt > 0) : cnt > 0);
      if (unlocked) v9UnlockedCount++;
      const statusTxt = unlocked ? `已解锁 ×${Math.max(1, cnt)}` : '未解锁';
      return `<div class="v9-ach-tile${unlocked ? ' earned' : ''}" title="${esc(a.desc || '')}">` +
        `<div class="v9-ach-top"><strong>${esc(a.name || a.id)}</strong><span class="v9-ach-cnt">${esc(statusTxt)}</span></div>` +
        `<div class="v9-ach-desc">${esc(a.desc || '')}</div>` +
        `</div>`;
    }).join('');

    // C04 军牌样式选择器
    const dtStyles = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.DOGTAG_STYLES)
      ? (Array.isArray(AchievementsV9.DOGTAG_STYLES) ? AchievementsV9.DOGTAG_STYLES : Object.values(AchievementsV9.DOGTAG_STYLES))
      : [
          { id: 'tactical_steel', name: '战术精钢', desc: '默认拉丝军牌外观', accent: '#94a3b8' },
          { id: 'obsidian_gold', name: '黑曜鎏金', desc: '暗金边框与浮雕铭文', accent: '#f59e0b' },
          { id: 'crimson_carbon', name: '绯红碳纤', desc: '碳纤维纹路与赤红高光', accent: '#ef4444' },
          { id: 'arctic_titanium', name: '极地钛银', desc: '冷冽冰蓝与钛合金光泽', accent: '#38bdf8' },
          { id: 'neon_pulse', name: '霓虹脉冲', desc: '赛博紫青渐变流光', accent: '#a855f7' },
        ];
    const eqDtStyle = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.getEquippedDogtagStyle)
      ? AchievementsV9.getEquippedDogtagStyle()
      : ((Settings.data && Settings.data.dogtagStyle) || 'tactical_steel');
    const dtStylesHtml = dtStyles.map((st) => {
      const on = eqDtStyle === st.id;
      const unlocked = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.isCosmeticUnlocked)
        ? AchievementsV9.isCosmeticUnlocked('dogtag', st.id)
        : true;
      return `<button type="button" class="c04-pill${on ? ' on' : ''}${unlocked ? '' : ' locked'}" data-equip-dt="${esc(st.id)}" style="--c04-acc:${esc(st.accent || '#f59e0b')}" ${unlocked ? '' : 'disabled'} title="${esc(st.desc || '')}">` +
        `<b>${esc(st.name || st.id)}</b><span>${on ? '已装备' : (unlocked ? '点击装备' : '未解锁')}</span>` +
        `</button>`;
    }).join('');

    // C04 原创 MVP 音乐盒选择器 + 试听 + 个人静音开关
    const mvpKits = (typeof Sound !== 'undefined' && Array.isArray(Sound.MVP_MUSIC_KITS))
      ? Sound.MVP_MUSIC_KITS
      : ((typeof AchievementsV9 !== 'undefined' && AchievementsV9.MVP_MUSIC_KITS)
        ? (Array.isArray(AchievementsV9.MVP_MUSIC_KITS) ? AchievementsV9.MVP_MUSIC_KITS : Object.values(AchievementsV9.MVP_MUSIC_KITS))
        : []);
    const eqKit = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.getEquippedMvpMusicKit)
      ? AchievementsV9.getEquippedMvpMusicKit()
      : ((Settings.data && Settings.data.mvpMusicKit) || 'default_sandstorm');
    const mvpMuted = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.isMvpMusicMuted)
      ? AchievementsV9.isMvpMusicMuted()
      : !!(Settings.data && Settings.data.mvpMusicMute);
    const kitsHtml = mvpKits.map((k) => {
      const on = eqKit === k.id;
      const unlocked = (typeof AchievementsV9 !== 'undefined' && AchievementsV9.isCosmeticUnlocked)
        ? AchievementsV9.isCosmeticUnlocked('music', k.id)
        : true;
      const canPreview = k.id !== 'silent_kit';
      return `<div class="c04-kit-row${on ? ' on' : ''}${unlocked ? '' : ' locked'}" style="--c04-acc:${esc(k.accent || '#f59e0b')}">` +
        `<div class="c04-kit-info"><strong>${esc(k.name || k.id)}</strong><span>${esc(k.desc || '')}</span></div>` +
        `<div class="c04-kit-acts">` +
        (canPreview ? `<button type="button" class="mini" data-preview-kit="${esc(k.id)}">试听</button>` : '') +
        `<button type="button" class="mini${on ? ' primary' : ''}" data-equip-kit="${esc(k.id)}" ${unlocked ? '' : 'disabled'}>${on ? '已装备' : (unlocked ? '装备' : '未解锁')}</button>` +
        `</div></div>`;
    }).join('');

    // Leaderboard rows
    let lbRowsHtml = '';
    if (hallLoading && !hallEntries.length) {
      lbRowsHtml = '<div class="cloud-empty">正在读取云端榜单…</div>';
    } else if (!hallEntries.length) {
      lbRowsHtml = '<div class="cloud-empty">暂无上榜记录 · 成为首位登顶的特勤干员！</div>';
    } else if (hallBoard === 'parkour' || hallBoard === 'weekly') {
      lbRowsHtml = hallEntries.map((e, idx) =>
        `<div class="lb-row"><span class="lb-rank">#${e.rank || (idx + 1)}</span><span class="lb-user">${esc(e.username || e.displayName || '特勤')}</span><span class="lb-stat">${fmtMs(e.timeMs || e.time_ms)}</span><span class="lb-sub">${Math.round(e.peakSpeed || e.peak_speed || 0)} u/s · 存点 ${e.checkpointsUsed ?? e.checkpoints_used ?? 0}</span></div>`,
      ).join('');
    } else {
      lbRowsHtml = hallEntries.map((e, idx) => {
        const val = hallBoard === 'online' ? `天梯 ${e.onlineRating || 1000}` : `XP ${e.totalXp || 0}`;
        const k = hallBoard === 'online' ? (e.onlineKills || 0) : (e.totalKills || 0);
        const d = hallBoard === 'online' ? (e.onlineDeaths || 0) : (e.totalDeaths || 0);
        const kd = d > 0 ? (k / d).toFixed(2) : k.toFixed(1);
        return `<div class="lb-row"><span class="lb-rank">#${idx + 1}</span><span class="lb-user">${esc(e.displayName || e.username || '特勤')}</span><span class="lb-stat">${esc(val)}</span><span class="lb-sub">${k} 杀 · K/D ${kd}</span></div>`;
      }).join('');
    }

    const histHtml = !isAuth
      ? '<div class="cloud-empty">登录账号即可记录并复盘近期云端战报</div>'
      : (!hallHistory.length
        ? '<div class="cloud-empty">暂无近期战报记录</div>'
        : hallHistory.map((m) => {
          const mp = MAP_BY_ID[m.mapId] || MAPS[0];
          const modeTxt = ONLINE_MODE_LABELS[m.mode] || m.mode || '爆破';
          return `<div class="hist-row ${m.won ? 'win' : 'loss'}">` +
            `<span class="hr-res">${m.won ? '胜' : '负'}</span>` +
            `<div class="hr-main"><strong>${esc(mp.name)} · ${esc(modeTxt)}</strong><span>${m.kills}/${m.deaths} · 爆头 ${m.headshots || 0}${m.isMvp ? ' · ★ MVP' : ''}</span></div>` +
            `<span class="hr-score">${m.scoreBlue ?? 0}:${m.scoreRed ?? 0}</span>` +
            `</div>`;
        }).join(''));

    const parkourTrackPills = hallBoard === 'parkour'
      ? `<div class="hall-subpills">` +
        `<button type="button" class="hall-subpill${hallParkourMap === 'orbital' ? ' on' : ''}" data-pk-map="orbital">星环身法圣殿</button>` +
        `<button type="button" class="hall-subpill${hallParkourMap === 'iwanna' ? ' on' : ''}" data-pk-map="iwanna">异星坑爹塔</button>` +
        `</div>`
      : (hallBoard === 'weekly' && hallWeekly && hallWeekly.event
        ? `<div class="hall-subpills">` +
          `<span>${esc(hallWeekly.event.weekId)} · ${esc(hallWeekly.event.title)}${hallWeekly.event.rules && hallWeekly.event.rules.rewardLabel ? ' · 徽章：' + esc(hallWeekly.event.rules.rewardLabel) : ''}${hallWeekly.rewardUnlocked ? ' (已解锁 ✓)' : ''}</span>` +
          `<button type="button" class="mini primary" data-launch-weekly="1">立即挑战本周赛道</button>` +
          `</div>`
        : '');

    host.innerHTML =
      `<div class="hall-grid">` +
      `<section class="hall-card hall-career">` +
      `<div class="hc-head"><h3>个人生涯五维图谱</h3><span class="acc-rank" style="color:${esc(rankProg.rank.color)}">${esc(rankProg.rank.name)} · ${rankProg.currentXp} XP</span></div>` +
      `<div class="hall-career-body">${radarSvg}` +
      `<div class="hall-kpis">` +
      `<div><span>总场次</span><b>${matches}</b></div>` +
      `<div><span>胜率</span><b>${matches > 0 ? Math.round(winPct * 100) + '%' : '--'}</b></div>` +
      `<div><span>总击杀</span><b>${kills}</b></div>` +
      `<div><span>爆头率</span><b>${kills > 0 ? Math.round(hsPct * 100) + '%' : '--'}</b></div>` +
      `<div><span>天梯分</span><b>${prof ? (prof.onlineRating || 1000) : 1000}</b></div>` +
      `<div><span>星环最佳</span><b>${esc(pbTxt)}</b></div>` +
      `</div></div></section>` +
      `<section class="hall-card hall-lb">` +
      `<div class="hc-head"><h3>云端英雄榜</h3><div class="hall-lb-tabs">` +
      `<button type="button" class="hall-lb-tab${hallBoard === 'online' ? ' on' : ''}" data-hboard="online">天梯排位</button>` +
      `<button type="button" class="hall-lb-tab${hallBoard === 'xp' ? ' on' : ''}" data-hboard="xp">军衔经验</button>` +
      `<button type="button" class="hall-lb-tab${hallBoard === 'parkour' ? ' on' : ''}" data-hboard="parkour">星际跑酷</button>` +
      `<button type="button" class="hall-lb-tab${hallBoard === 'weekly' ? ' on' : ''}" data-hboard="weekly">每周挑战</button>` +
      `</div></div>${parkourTrackPills}<div class="lb-table">${lbRowsHtml}</div></section>` +
      `</div>` +
      `<section class="hall-card hall-medals"><div class="hc-head"><h3>战术荣誉勋章墙</h3><span>已点亮 ${earnedSet.size} / ${MEDALS_16.length}</span></div><div class="medal-grid">${medalsHtml}</div></section>` +
      `<section class="hall-card hall-v9-ach"><div class="hc-head"><h3>生涯军牌与特殊成就收藏 (R05)</h3><span>${isAuth ? '云端同步' : '游客本地持久'} · 已解锁 ${v9UnlockedCount} / ${v9Catalog.length}</span></div><div class="v9-ach-grid">${v9AchHtml}</div></section>` +
      `<section class="hall-card hall-c04"><div class="hc-head"><h3>军牌样式与 MVP 音乐盒 (C04)</h3><label class="lbchk" for="chkHallMvpMute"><input type="checkbox" id="chkHallMvpMute" ${mvpMuted ? 'checked' : ''}><span>屏蔽 MVP 音乐</span></label></div>` +
      `<div class="c04-sec-lbl">军牌样式收藏</div><div class="c04-dt-grid">${dtStylesHtml}</div>` +
      `<div class="c04-sec-lbl">原创程序化 MVP 音乐盒（100% WebAudio 合成）<button type="button" class="mini" data-stop-kit="1" style="margin-left:8px">停止试听</button></div><div class="c04-kit-list">${kitsHtml}</div></section>` +
      `<section class="hall-card hall-history"><div class="hc-head"><h3>近期战报复盘</h3></div><div class="hist-list">${histHtml}</div></section>`;
  }

  function setTab(tabId, opts) {
    const valid = ['deploy', 'armory', 'cloud', 'contracts', 'hall'];
    const next = valid.includes(tabId) ? tabId : 'deploy';
    const prev = activeTab;
    activeTab = next;

    document.querySelectorAll('#lobbyTabs [data-ltab]').forEach((b) => {
      const on = b.dataset.ltab === next;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    const panes = {
      deploy: $('tabDeploy'),
      cloud: $('tabCloud'),
      contracts: $('tabContracts'),
      hall: $('tabHall'),
    };
    for (const k of Object.keys(panes)) {
      if (panes[k]) panes[k].classList.toggle('hidden', k !== next);
    }

    const showcaseCtrl = $('showcaseControls');
    if (showcaseCtrl) showcaseCtrl.classList.toggle('hidden', next !== 'deploy');

    if (next === 'armory') {
      stopCloudPoll();
      if (!(opts && opts.skipOpenArmory) && typeof Engine !== 'undefined' && Engine.openArmory) {
        Engine.openArmory(false, { dockedInLobby: true });
      }
    } else {
      if (prev === 'armory' && typeof Engine !== 'undefined' && Engine.armory && Engine.armory.open && (Engine.armory.docked || Engine.armory.dockedInLobby)) {
        Engine.closeArmory({ keepMenu: true });
      }
      if (next === 'deploy') {
        stopCloudPoll();
        renderDeployTab();
      } else if (next === 'cloud') {
        renderCloudTab();
        void refreshCloudRooms();
        void refreshCloudPresets();
        void refreshCloudFriendsAndPing();
        startCloudPoll();
      } else if (next === 'contracts') {
        stopCloudPoll();
        renderContractsTab();
      } else if (next === 'hall') {
        stopCloudPoll();
        renderHallTab();
        void refreshHallData();
      }
    }
    updateTopBadges();
  }

  function bindEvents() {
    // 5 Primary Tabs
    const tabList = $('lobbyTabs');
    if (tabList) {
      tabList.addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-ltab]');
        if (!b) return;
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
        // 鼠标点击切页时移除旧按钮焦点框，保留键盘导航的 :focus-visible
        if (e.detail > 0 && typeof b.blur === 'function') b.blur();
        setTab(b.dataset.ltab);
      });
    }

    // Independent Fullscreen toggle buttons (Topbar + Pause)
    const wireFsBtn = (id) => {
      const btn = $(id);
      if (!btn) return;
      btn.addEventListener('click', () => {
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
        if (typeof Input !== 'undefined' && Input.toggleFullscreen) {
          const next = Input.toggleFullscreen();
          syncFullscreenButtons(next);
        }
      });
    };
    wireFsBtn('btnLobbyFullscreen');
    wireFsBtn('btnPauseFullscreen');

    // Tab 1: Mode groups, modes, maps, mutators, parkour track
    const grpEl = $('modeGroupTabs');
    if (grpEl) {
      grpEl.addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-mgrp]');
        if (!b) return;
        activeGroup = b.dataset.mgrp;
        const firstInGroup = MODES.find((m) => m.group === activeGroup);
        if (firstInGroup && typeof Engine !== 'undefined' && Engine.opts.mode !== firstInGroup.id) {
          selectDeployMode(firstInGroup.id);
        } else {
          renderDeployTab();
        }
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
      });
    }

    const modeEl = $('modeCards');
    if (modeEl) {
      modeEl.addEventListener('click', (e) => {
        const c = e.target && e.target.closest && e.target.closest('[data-mode]');
        if (!c) return;
        selectDeployMode(c.dataset.mode);
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
      });
    }

    const mapEl = $('optMap');
    if (mapEl) {
      mapEl.addEventListener('click', async (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-v]');
        if (!b || typeof Engine === 'undefined') return;
        const mapId = b.dataset.v;
        const mpMeta = getMapMeta(mapId);
        Engine.opts.map = mapId;
        Settings.data.map = mapId;
        // 跑酷专属地图（星环身法圣殿 / 异星坑爹塔）自动切换至星际跑酷模式
        if (mpMeta && mpMeta.modes.length === 1 && mpMeta.modes[0] === 'parkour' && Engine.opts.mode !== 'parkour') {
          Engine.opts.mode = 'parkour';
          activeGroup = 'training';
          Settings.data.lastMode = 'parkour';
        }
        Settings.save();
        renderDeployTab();
        if (typeof Engine.setLobbyMapBackdrop === 'function') Engine.setLobbyMapBackdrop(mapId);
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
        if (!Engine.game) await Engine.ensureMap(mapId, false);
      });
    }

    const mutEl = $('optMutators');
    if (mutEl) {
      mutEl.addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-mut]');
        if (!b || typeof Engine === 'undefined') return;
        const v = b.dataset.mut;
        const cur = new Set(Engine.opts.mutators || []);
        if (v === '' || v === 'pistol' || v === 'sniper' || v === 'scout') {
          cur.delete('pistol'); cur.delete('sniper'); cur.delete('scout');
          if (v) cur.add(v);
        } else {
          if (cur.has(v)) cur.delete(v); else cur.add(v);
        }
        if (V8_SL_EXCL_MUTS.has(v) && cur.has(v) && Engine.opts.sameLoadout) {
          Engine.opts.sameLoadout = false;
          Settings.data.sameLoadout = false;
        }
        Engine.opts.mutators = normMutators(Array.from(cur));
        Settings.data.mutators = Engine.opts.mutators.slice();
        if (Engine.opts.mutators.includes('scout')) {
          Engine.opts.lowGrav = true;
          Settings.data.lowGrav = true;
        }
        Settings.save();
        renderDeployTab();
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
      });
    }

    const weatherEl = $('optWeatherPresets');
    if (weatherEl) {
      weatherEl.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('[data-weather]') : null;
        if (!b || b.disabled || typeof Engine === 'undefined') return;
        const locked = isWeatherLockedFor({
          mode: Engine.opts.mode,
          map: Engine.opts.map,
          mutators: Engine.opts.mutators,
          sameLoadout: Engine.opts.sameLoadout,
          extendedKits: Engine.opts.extendedKits,
          infiniteNades: Engine.opts.infiniteNades,
          lowGrav: Engine.opts.lowGrav,
          online: false,
          isRoom: false,
        });
        const nextW = locked ? 'default' : (b.dataset.weather || 'default');
        Engine.opts.weatherPreset = nextW;
        Settings.data.weatherPreset = nextW;
        Settings.save();
        if (typeof Engine.applyWeatherPreset === 'function') {
          Engine.applyWeatherPreset(nextW, Engine.opts);
        }
        renderDeployTab();
        if (typeof Sound !== 'undefined' && Sound.play) { Sound.init(); Sound.play('ui_click'); }
      });
    }

    // Tab 3: Cloud Battles events
    const tabCloud = $('tabCloud');
    if (tabCloud) {
      tabCloud.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        const openRm = t.closest('[data-cloud-open-room]');
        if (openRm && typeof Lobby !== 'undefined') { Lobby.open(); return; }
        const joinBtn = t.closest('[data-cloud-join]');
        if (joinBtn && typeof Lobby !== 'undefined') {
          if ($('lbJoinPass') && $('cloudJoinPass')) $('lbJoinPass').value = $('cloudJoinPass').value;
          Lobby.openWithRoom(joinBtn.dataset.cloudJoin, 'guest');
          return;
        }
        const specBtn = t.closest('[data-cloud-spec]');
        if (specBtn && typeof Lobby !== 'undefined') {
          if ($('lbJoinPass') && $('cloudJoinPass')) $('lbJoinPass').value = $('cloudJoinPass').value;
          Lobby.openWithRoom(specBtn.dataset.cloudSpec, 'spec');
          return;
        }
        const fJoin = t.closest('[data-friend-join]');
        if (fJoin && typeof Lobby !== 'undefined') {
          if ($('lbJoinPass') && $('cloudJoinPass')) $('lbJoinPass').value = $('cloudJoinPass').value;
          Lobby.openWithRoom(fJoin.dataset.friendJoin, 'guest');
          return;
        }
        const fSpec = t.closest('[data-friend-spec]');
        if (fSpec && typeof Lobby !== 'undefined') {
          if ($('lbJoinPass') && $('cloudJoinPass')) $('lbJoinPass').value = $('cloudJoinPass').value;
          Lobby.openWithRoom(fSpec.dataset.friendSpec, 'spec');
          return;
        }
        const cmode = t.closest('[data-cmode]');
        if (cmode) {
          cloudDraft.mode = cmode.dataset.cmode;
          const m = MODE_BY_ID[cloudDraft.mode];
          if (m && m.defaultMap) cloudDraft.map = m.defaultMap;
          renderCloudTab();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          return;
        }
        const cmap = t.closest('[data-cmap]');
        if (cmap) {
          cloudDraft.map = cmap.dataset.cmap;
          const mpMeta = MAP_BY_ID[cloudDraft.map];
          if (mpMeta && mpMeta.modes.length === 1 && mpMeta.modes[0] === 'parkour') {
            cloudDraft.mode = 'parkour';
          }
          renderCloudTab();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          return;
        }
        const cmut = t.closest('[data-cmut]');
        if (cmut) {
          const v = cmut.dataset.cmut;
          const cur = new Set(cloudDraft.mutators);
          if (v === '' || v === 'pistol' || v === 'sniper' || v === 'scout') {
            cur.delete('pistol'); cur.delete('sniper'); cur.delete('scout');
            if (v) cur.add(v);
          } else {
            if (cur.has(v)) cur.delete(v); else cur.add(v);
          }
          if (V8_SL_EXCL_MUTS.has(v) && cur.has(v) && cloudDraft.sameLoadout) {
            cloudDraft.sameLoadout = false;
          }
          cloudDraft.mutators = normMutators(Array.from(cur));
          renderCloudTab();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          return;
        }
        const cw = t.closest('[data-cweather]');
        if (cw && !cw.disabled) {
          const locked = isWeatherLockedFor({
            mode: cloudDraft.mode,
            map: cloudDraft.map,
            mutators: cloudDraft.mutators,
            sameLoadout: cloudDraft.sameLoadout,
            extendedKits: cloudDraft.extendedKits,
            infiniteNades: cloudDraft.infiniteNades,
            coopMode: cloudDraft.coopMode,
            presetId: cloudDraft.presetId || '',
            online: true,
            isRoom: true,
          });
          cloudDraft.weatherPreset = locked ? 'default' : (cw.dataset.cweather || 'default');
          renderCloudTab();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          return;
        }
        const creg = t.closest('[data-creg]');
        if (creg) {
          cloudDraft.region = creg.dataset.creg;
          renderCloudTab();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          return;
        }
        const applyPresetBtn = t.closest('[data-cpreset-apply]');
        if (applyPresetBtn) {
          const pid = applyPresetBtn.dataset.cpresetApply;
          const preset = cloudPresets.find((p) => p.id === pid);
          if (preset && preset.config) {
            const onlineToClient = {
              elimination: 'comp', wingman: 'wingman', deathmatch: 'tdm', ffa: 'ffa',
              armsrace: 'armsrace', retake: 'retake', zombie: 'zombie', parkour: 'parkour', knife_arena: 'knife_arena',
            };
            cloudDraft.presetId = preset.id;
            cloudDraft.mode = onlineToClient[preset.config.mode] || 'comp';
            cloudDraft.map = preset.config.mapId || 'dust';
            cloudDraft.coopMode = !!preset.config.coopMode;
            cloudDraft.mutators = Array.isArray(preset.config.mutators) ? preset.config.mutators.slice() : [];
            renderCloudTab();
            if (typeof Sound !== 'undefined') Sound.play('ui_click');
          }
          return;
        }
        const delPresetBtn = t.closest('[data-cpreset-del]');
        if (delPresetBtn && typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.deleteRoomPreset === 'function') {
          const pid = delPresetBtn.dataset.cpresetDel;
          void SandstormAccount.deleteRoomPreset(pid).then(() => {
            if (cloudDraft.presetId === pid) cloudDraft.presetId = '';
            void refreshCloudPresets();
          });
        }
      });
    }

    if ($('btnCloudQuickPlay')) {
      $('btnCloudQuickPlay').addEventListener('click', () => {
        if (typeof Sound !== 'undefined') Sound.play('ui_click');
        if (typeof Lobby !== 'undefined' && typeof Lobby.quickPlay === 'function') {
          void Lobby.quickPlay();
        } else if (typeof Lobby !== 'undefined' && cloudRooms.length) {
          const open = cloudRooms.find((r) => !r.hasPassword && !r.locked && Number(r.humanCount) < Number(r.maxHumans));
          if (open) Lobby.openWithRoom(open.code, 'guest');
        }
      });
    }
    if ($('btnCloudRefresh')) $('btnCloudRefresh').addEventListener('click', () => { if (typeof Sound !== 'undefined') Sound.play('ui_click'); void refreshCloudRooms(); void refreshCloudFriendsAndPing(); });
    if ($('cloudPublicChk')) $('cloudPublicChk').addEventListener('change', (e) => { cloudDraft.isPublic = !!e.target.checked; });
    if ($('cloudCoopChk')) $('cloudCoopChk').addEventListener('change', (e) => { cloudDraft.coopMode = !!e.target.checked; });
    if ($('btnCloudSavePreset')) {
      $('btnCloudSavePreset').addEventListener('click', () => {
        if (typeof SandstormAccount === 'undefined' || !SandstormAccount.isAuthenticated()) {
          if (typeof SandstormAccount !== 'undefined') SandstormAccount.requireAuth('保存自定义房间预设需先登录账号');
          return;
        }
        const nameInput = $('cloudPresetName');
        const rawName = (nameInput && nameInput.value ? nameInput.value.trim() : '') || `${(MODE_BY_ID[cloudDraft.mode] || MODES[0]).short} · ${(MAP_BY_ID[cloudDraft.map] || MAPS[0]).name}`;
        const modeObj = MODE_BY_ID[cloudDraft.mode] || MODES[0];
        const cfg = {
          mode: modeObj.onlineId || 'elimination',
          mapId: cloudDraft.map || 'dust',
          maxHumans: cloudDraft.mode === 'wingman' ? 4 : Math.max(2, Math.min(10, (Engine.opts.size || 5) * 2)),
          botCount: 4,
          botDifficulty: 'veteran',
          roundsToWin: 5,
          targetKills: 25,
          coopMode: !!cloudDraft.coopMode,
          mutators: cloudDraft.mutators.slice(),
        };
        void SandstormAccount.saveRoomPreset(rawName.slice(0, 40), cfg).then((res) => {
          if (res && res.preset) {
            cloudDraft.presetId = res.preset.id;
            if (nameInput) nameInput.value = '';
            void refreshCloudPresets();
          }
        });
      });
    }
    if ($('btnCloudCreate')) {
      $('btnCloudCreate').addEventListener('click', () => {
        if (typeof Lobby === 'undefined') return;
        const doCreate = () => {
          Lobby.region = cloudDraft.region || 'apac';
          if ($('lbPublic')) $('lbPublic').checked = !!cloudDraft.isPublic;
          if ($('lbRoomPass') && $('cloudRoomPass')) $('lbRoomPass').value = $('cloudRoomPass').value;
          if (typeof Lobby._openAfterAuth === 'function') Lobby._openAfterAuth();
          else void Lobby.open();
          Lobby.opts = Object.assign({}, Lobby.opts, {
            mode: cloudDraft.mode,
            map: cloudDraft.map,
            weatherPreset: isWeatherLockedFor({
              mode: cloudDraft.mode,
              map: cloudDraft.map,
              mutators: cloudDraft.mutators,
              sameLoadout: cloudDraft.sameLoadout,
              extendedKits: cloudDraft.extendedKits,
              infiniteNades: cloudDraft.infiniteNades,
              coopMode: cloudDraft.coopMode,
              presetId: cloudDraft.presetId || '',
              online: true,
              isRoom: true,
            }) ? 'default' : (cloudDraft.weatherPreset || 'default'),
            mutators: cloudDraft.mutators.slice(),
            sameLoadout: !!(V8_SL_MODES.has(cloudDraft.mode) && cloudDraft.sameLoadout),
            extendedKits: !!(V8_SL_MODES.has(cloudDraft.mode) && cloudDraft.sameLoadout && cloudDraft.extendedKits),
            infiniteNades: !!cloudDraft.infiniteNades,
            maxActiveNades: cloudDraft.infiniteNades ? 12 : undefined,
            kitVersion: (V8_SL_MODES.has(cloudDraft.mode) && cloudDraft.sameLoadout) ? ((cloudDraft.extendedKits || cloudDraft.infiniteNades) ? 2 : 1) : undefined,
            ...(cloudDraft.mode === 'sniper_duel' ? { sniperDuel: Object.assign({ teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' }, cloudDraft.sniperDuel || null) } : {}),
            coopMode: !!cloudDraft.coopMode,
            presetId: cloudDraft.presetId || '',
            size: cloudDraft.mode === 'wingman' ? 2 : (cloudDraft.mode === 'sniper_duel' ? ((cloudDraft.sniperDuel && cloudDraft.sniperDuel.teamSize) || 1) : (Engine.opts.size || 5)),
            diff: Engine.opts.diff || 'normal',
            lowGrav: Engine.opts.lowGrav || cloudDraft.mutators.includes('scout'),
          });
          void Lobby.createRoom();
        };
        void (async () => {
          if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.ready && typeof SandstormAccount.whenReady === 'function') {
            await SandstormAccount.whenReady(2500);
          }
          if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
            SandstormAccount.requireAuth('创建云端联机房间需先登录账号', doCreate);
          } else {
            doCreate();
          }
        })();
      });
    }
    const codeIn = $('cloudDirectCode');
    if (codeIn) {
      codeIn.addEventListener('input', () => {
        const clean = String(codeIn.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        if (codeIn.value !== clean) codeIn.value = clean;
      });
      codeIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && typeof Lobby !== 'undefined') {
          e.preventDefault();
          Lobby.openWithRoom(codeIn.value, 'guest');
        }
      });
    }
    if ($('btnCloudDirectJoin')) {
      $('btnCloudDirectJoin').addEventListener('click', () => {
        if (typeof Lobby !== 'undefined' && codeIn) {
          if ($('lbJoinPass') && $('cloudJoinPass')) $('lbJoinPass').value = $('cloudJoinPass').value;
          Lobby.openWithRoom(codeIn.value, 'guest');
        }
      });
    }
    if ($('btnCloudDirectSpec')) {
      $('btnCloudDirectSpec').addEventListener('click', () => {
        if (typeof Lobby !== 'undefined' && codeIn) {
          if ($('lbJoinPass') && $('cloudJoinPass')) $('lbJoinPass').value = $('cloudJoinPass').value;
          Lobby.openWithRoom(codeIn.value, 'spec');
        }
      });
    }

    // Tab 4: Contracts & Mastery events
    const ctBody = $('tabContractsBody');
    if (ctBody) {
      ctBody.addEventListener('click', (e) => {
        const claimOne = e.target && e.target.closest && e.target.closest('[data-claim-contract]');
        if (claimOne && typeof Contracts !== 'undefined' && Contracts.claim) {
          Contracts.claim(claimOne.dataset.claimContract);
          renderContractsTab();
          updateTopBadges();
          return;
        }
        const claimAll = e.target && e.target.closest && e.target.closest('#btnClaimAllContracts');
        if (claimAll && typeof Contracts !== 'undefined' && Contracts.claimAll) {
          Contracts.claimAll();
          renderContractsTab();
          updateTopBadges();
          return;
        }
        const jumpW = e.target && e.target.closest && e.target.closest('[data-jump-armory]');
        if (jumpW && typeof Engine !== 'undefined' && Engine.armory) {
          Engine.armory.wid = jumpW.dataset.jumpArmory;
          Engine.armory.skinId = typeof Skins !== 'undefined' ? Skins.forWeapon(Engine.armory.wid) : 'default';
          setTab('armory');
          Engine.renderArmoryUI();
          Engine.rebuildArmoryModel();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
        }
      });
    }

    // Tab 5: Hall of Fame events
    const hallBody = $('tabHallBody');
    if (hallBody) {
      hallBody.addEventListener('change', (e) => {
        if (e.target && e.target.id === 'chkHallMvpMute') {
          const muted = !!e.target.checked;
          if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.setMvpMusicMuted === 'function') {
            AchievementsV9.setMvpMusicMuted(muted);
          } else if (typeof Settings !== 'undefined' && Settings.data) {
            Settings.data.mvpMusicMute = muted;
            Settings.save();
          }
          if (muted && typeof Sound !== 'undefined' && typeof Sound.skipMvpMusic === 'function') Sound.skipMvpMusic();
        }
      });
      hallBody.addEventListener('click', (e) => {
        const dtBtn = e.target && e.target.closest && e.target.closest('[data-equip-dt]');
        if (dtBtn) {
          const sid = dtBtn.dataset.equipDt;
          if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.setEquippedDogtagStyle === 'function') {
            AchievementsV9.setEquippedDogtagStyle(sid);
          } else if (typeof Settings !== 'undefined' && Settings.data) {
            Settings.data.dogtagStyle = sid;
            Settings.save();
          }
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          renderHallTab();
          return;
        }
        const pvKit = e.target && e.target.closest && e.target.closest('[data-preview-kit]');
        if (pvKit) {
          const kid = pvKit.dataset.previewKit;
          if (typeof Sound !== 'undefined' && typeof Sound.playMvpMusic === 'function') {
            Sound.init();
            Sound.resume();
            Sound.playMvpMusic(kid, { preview: true });
          }
          return;
        }
        const stopKit = e.target && e.target.closest && e.target.closest('[data-stop-kit]');
        if (stopKit) {
          if (typeof Sound !== 'undefined' && typeof Sound.skipMvpMusic === 'function') Sound.skipMvpMusic();
          return;
        }
        const eqKitBtn = e.target && e.target.closest && e.target.closest('[data-equip-kit]');
        if (eqKitBtn) {
          const kid = eqKitBtn.dataset.equipKit;
          if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.setEquippedMvpMusicKit === 'function') {
            AchievementsV9.setEquippedMvpMusicKit(kid);
          } else if (typeof Settings !== 'undefined' && Settings.data) {
            Settings.data.mvpMusicKit = kid;
            Settings.save();
          }
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          renderHallTab();
          return;
        }
        const hb = e.target && e.target.closest && e.target.closest('[data-hboard]');
        if (hb) {
          hallBoard = hb.dataset.hboard;
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          void refreshHallData();
          return;
        }
        const pm = e.target && e.target.closest && e.target.closest('[data-pk-map]');
        if (pm) {
          hallParkourMap = pm.dataset.pkMap === 'iwanna' ? 'iwanna' : 'orbital';
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          void refreshHallData();
          return;
        }
        const launchWk = e.target && e.target.closest && e.target.closest('[data-launch-weekly]');
        if (launchWk && hallWeekly && hallWeekly.event && typeof Engine !== 'undefined') {
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
          if (typeof Parkour !== 'undefined' && typeof Parkour.setPendingWeeklyEvent === 'function') {
            Parkour.setPendingWeeklyEvent(hallWeekly.event);
          }
          const targetMap = (hallWeekly.event.mapId === 'orbital' || hallWeekly.event.mapId === 'iwanna')
            ? hallWeekly.event.mapId
            : 'orbital';
          const weeklyOverride = {
            mode: 'parkour',
            map: targetMap,
            weeklyMode: true,
            weeklyEvent: hallWeekly.event,
          };
          if (typeof Engine.startGameFromUserGesture === 'function') {
            void Engine.startGameFromUserGesture(null, { overrideOpts: weeklyOverride });
          } else if (typeof Engine.startGame === 'function') {
            void Engine.startGame(null, { overrideOpts: weeklyOverride });
          }
        }
      });
    }

    // 3D Showcase micro-controls
    if ($('btnShowcaseCycleWep')) {
      $('btnShowcaseCycleWep').addEventListener('click', () => {
        if (typeof Engine !== 'undefined' && Engine.cycleShowcaseWeapon) Engine.cycleShowcaseWeapon();
        if (typeof Sound !== 'undefined') Sound.play('ui_click');
      });
    }
    if ($('btnShowcaseToggleTeam')) {
      $('btnShowcaseToggleTeam').addEventListener('click', () => {
        if (typeof Engine !== 'undefined') {
          Engine.opts.team = Engine.opts.team === 'CT' ? 'T' : 'CT';
          Settings.data.lastTeam = Engine.opts.team;
          Settings.save();
          renderDeployTab();
          if (Engine.rebuildLobbyShowcase) Engine.rebuildLobbyShowcase();
          if (typeof Sound !== 'undefined') Sound.play('ui_click');
        }
      });
    }
    if ($('btnShowcaseInspect')) {
      $('btnShowcaseInspect').addEventListener('click', () => {
        if (typeof Engine !== 'undefined' && Engine.inspectLobbyShowcase) Engine.inspectLobbyShowcase();
      });
    }
    if ($('showcaseSquadStrip')) {
      $('showcaseSquadStrip').addEventListener('click', (e) => {
        const b = e.target && e.target.closest && e.target.closest('[data-sq-idx]');
        if (!b || typeof Engine === 'undefined' || !Engine.inspectLobbyShowcase) return;
        Engine.inspectLobbyShowcase(Number(b.dataset.sqIdx) || 0);
      });
    }
    if ($('friendToastStack')) {
      $('friendToastStack').addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        const dis = t.closest('[data-ft-dismiss]');
        if (dis) { dismissFriendToast(dis.dataset.ftDismiss); return; }
        const jn = t.closest('[data-ft-join]');
        if (jn && typeof Lobby !== 'undefined') {
          dismissFriendToast(jn.dataset.ftId);
          Lobby.openWithRoom(jn.dataset.ftJoin, 'guest');
          return;
        }
        const sp = t.closest('[data-ft-spec]');
        if (sp && typeof Lobby !== 'undefined') {
          dismissFriendToast(sp.dataset.ftId);
          Lobby.openWithRoom(sp.dataset.ftSpec, 'spec');
        }
      });
    }
    if ($('btnShowcaseSpin')) {
      $('btnShowcaseSpin').addEventListener('click', () => {
        if (typeof Engine !== 'undefined' && Engine.spinLobbyShowcase) Engine.spinLobbyShowcase();
        if (typeof Sound !== 'undefined') Sound.play('deploy', { vol: 0.4 });
      });
    }
  }

  function selectDeployMode(modeId) {
    if (typeof Engine === 'undefined') return;
    const m = MODE_BY_ID[modeId];
    if (!m) return;
    Engine.opts.mode = m.id;
    activeGroup = m.group;
    Settings.data.lastMode = m.id;
    // 若当前地图不适合所选新模式（如跑酷推荐星环、生化推荐生化所、刀锋推荐角斗场），智能切换到最佳默认地图
    const curMapMeta = MAP_BY_ID[Engine.opts.map];
    const mapFits = curMapMeta && (curMapMeta.modes.includes(m.id) || m.id === 'range');
    if (!mapFits && m.defaultMap) {
      Engine.opts.map = m.defaultMap;
      Settings.data.map = m.defaultMap;
      if (!Engine.game) void Engine.ensureMap(m.defaultMap, false);
    }
    Settings.save();
    renderDeployTab();
  }

  return {
    MODE_GROUPS,
    MODES,
    MODE_BY_ID,
    MAPS,
    MAP_BY_ID,
    MUTATORS,
    CHARMS,
    MEDALS_16,
    HONOR_COSMETICS,
    wearGrade,
    fmtMs,

    init() {
      if (initialized) return;
      initialized = true;
      if (typeof Contracts !== 'undefined' && Contracts.init) Contracts.init();
      bindEvents();
      if (typeof Contracts !== 'undefined' && Contracts.onChange) {
        Contracts.onChange(() => {
          if (activeTab === 'contracts') renderContractsTab();
          updateTopBadges();
        });
      }
      if (typeof SandstormAccount !== 'undefined' && SandstormAccount.onChange) {
        SandstormAccount.onChange(() => {
          if (activeTab === 'contracts') renderContractsTab();
          else if (activeTab === 'hall') renderHallTab();
          updateTopBadges();
        });
      }
      if (typeof Input !== 'undefined') {
        Input.onFullscreenChange = (active) => syncFullscreenButtons(active);
      }
      syncFullscreenButtons();
      setTab('deploy');
      // 预拉一次在线房间数徽标
      void refreshCloudRooms();
    },

    get activeTab() { return activeTab; },
    setTab,
    switchTab(tabId, opts) { setTab(tabId, opts); },
    openTab(tabId, wid) {
      setTab(tabId);
      if (tabId === 'armory' && wid && typeof Engine !== 'undefined' && Engine.openArmory) {
        Engine.openArmory(false, { dockedInLobby: true, wid });
      }
    },
    refreshActiveTab() {
      if (activeTab === 'deploy') renderDeployTab();
      else if (activeTab === 'cloud') { renderCloudTab(); void refreshCloudRooms(); }
      else if (activeTab === 'contracts') renderContractsTab();
      else if (activeTab === 'hall') { renderHallTab(); void refreshHallData(); }
      updateTopBadges();
    },
    renderDeployTab,
    renderCloudTab,
    renderContractsTab,
    renderHallTab,
    refreshCloudRooms,
    syncFullscreenButtons,
    updateTopBadges,
    isWeatherLockedFor,
    getWeatherPresetList,
    getAllMaps,
    getMapMeta,
    pushFriendToast,
    dismissFriendToast,
    clearFriendToasts,
    receiveRoomInvite,
    getFriendToasts() { return friendToasts.slice(); },
    renderLobbyDashboardSummary,

    onMenuShown() {
      syncFullscreenButtons();
      if (activeTab === 'armory') {
        setTab('deploy');
      } else if (activeTab === 'deploy') {
        renderDeployTab();
      } else if (activeTab === 'cloud') {
        renderCloudTab();
        void refreshCloudRooms();
        startCloudPoll();
      } else if (activeTab === 'contracts') {
        renderContractsTab();
      } else if (activeTab === 'hall') {
        renderHallTab();
        void refreshHallData();
      }
      updateTopBadges();
    },

    onMenuHidden() {
      stopCloudPoll();
    },
  };
})();
