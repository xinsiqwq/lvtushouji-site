'use strict';
// ======================================================================
//  achievements-v9.js —— Batch 3 R03 击杀徽章与军牌图形统一、R04 新增 6 项成就规则引擎、
//                        R05 生涯收藏/游客迁移/云端同步 & C04 军牌样式与 MVP 音乐盒目录
//  严格 IIFE 封装，无全局辅助函数泄漏。
// ======================================================================
(function () {
  const STORAGE_KEY = 'sandstorm_achievements_v9_v1';
  const LEGACY_CAREER_KEY = 'sandstorm_career_v1';
  const LEGACY_GUEST_DELTA_KEY = 'sandstorm_guest_delta_v1';

  // ====================================================================
  //  R04 显式导出规则表（所有速度、命中、时间窗与可用模式门槛集中定义）
  // ====================================================================
  const RULES = Object.freeze({
    allowedModes: Object.freeze(['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'knife_arena']),
    disallowedModes: Object.freeze(['range', 'parkour', 'training', 'retake_training']),
    roundBasedModes: Object.freeze(['comp', 'wingman', 'retake']),
    one_vs_three: Object.freeze({
      minEnemiesAtClutchStart: 3,
      maxFriendlyAliveAtClutchStart: 1,
      mustSurvive: true,
      mustWinRound: true,
      roundBasedOnly: true,
      combinableWith: Object.freeze(['clutch_win']),
    }),
    clutch_win: Object.freeze({
      minEnemiesAtClutchStart: 1,
      maxFriendlyAliveAtClutchStart: 1,
      mustSurvive: true,
      mustWinRound: true,
      roundBasedOnly: true,
      combinableWith: Object.freeze(['one_vs_three']),
    }),
    deadeye_triple: Object.freeze({
      minRoundKills: 3,
      minRoundShots: 3,
      minAccuracy: 0.75,
    }),
    lightning_first_blood: Object.freeze({
      maxElapsedAfterFreezeSec: 12.0,
      requireFirstKillOfRound: true,
    }),
    afterlife_util: Object.freeze({
      requireKillerDead: true,
      allowedWeapons: Object.freeze(['he', 'molotov', 'molly', 'incendiary']),
      excludeSuicide: true,
    }),
    art_of_death: Object.freeze({
      minRoundHeadshots: 3,
    }),
    last_bullet: Object.freeze({
      requireLastMagBullet: true,
      excludeMelee: true,
    }),
    clutch_defuse: Object.freeze({
      maxRemainingBombSec: 1.0,
    }),
    pentakill_5k: Object.freeze({
      minRoundKills: 5,
      label: '单局五杀 (5K)',
    }),
    team_wipe: Object.freeze({
      minEnemyTeamSize: 2,
      requireAllEnemiesEliminatedByActor: true,
      label: '全员灭队 (敌方全歼)',
    }),
  });

  // ====================================================================
  //  R03 统一击杀徽章与军牌 SVG 图形目录
  //  严格区分「普通穿烟 (throughSmoke)」与「致盲反杀 (flashedKill)」
  // ====================================================================
  const KILL_BADGES = Object.freeze({
    headshot: Object.freeze({
      key: 'headshot',
      label: '爆头击杀',
      short: 'HS',
      color: '#f43f5e',
      iconKey: 'headshot',
      priority: 100,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/></svg>',
    }),
    noscope: Object.freeze({
      key: 'noscope',
      label: '盲狙击杀',
      short: 'NS',
      color: '#fbbf24',
      iconKey: 'noscope',
      priority: 95,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 2"/><path d="M5 5l14 14" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/></svg>',
    }),
    wallbang: Object.freeze({
      key: 'wallbang',
      label: '穿墙击杀',
      short: 'WB',
      color: '#f97316',
      iconKey: 'wallbang',
      priority: 90,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="10" y="3" width="4" height="18" rx="1" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 12h16M15 8l5 4-5 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    }),
    jumpShot: Object.freeze({
      key: 'jumpShot',
      label: '跳射击杀',
      short: 'AIR',
      color: '#38bdf8',
      iconKey: 'jumpShot',
      priority: 88,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18c4-9 10-9 16-12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M15 5l5 1-2 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6.5" cy="17.5" r="2" fill="currentColor"/></svg>',
    }),
    throughSmoke: Object.freeze({
      key: 'throughSmoke',
      label: '普通穿烟',
      short: 'SMK',
      color: '#94a3b8',
      iconKey: 'throughSmoke',
      priority: 85,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 16.5a4 4 0 0 1 .4-7.9A5.2 5.2 0 0 1 17 9.5a3.5 3.5 0 0 1 .5 7H6.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M3 12h18" stroke="currentColor" stroke-width="1.8" stroke-dasharray="2.5 2"/></svg>',
    }),
    flashedKill: Object.freeze({
      key: 'flashedKill',
      label: '致盲反杀',
      short: 'BLD',
      color: '#fef08a',
      iconKey: 'flashedKill',
      priority: 92,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.2 6.2L20.5 6l-4.2 5.2L22 14l-6.6 1 1.6 6.5-5-4.3-5 4.3 1.6-6.5L2 14l5.7-2.8L3.5 6l6.3 2.2Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    }),
    knifeKill: Object.freeze({
      key: 'knifeKill',
      label: '刀杀',
      short: 'KNF',
      color: '#ec4899',
      iconKey: 'knifeKill',
      priority: 96,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4L9.5 14.5l-2-2L17 3h3v1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M7.5 12.5l-3.5 3.5 4 4 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    }),
    grenadeKill: Object.freeze({
      key: 'grenadeKill',
      label: '手雷击杀',
      short: 'HE',
      color: '#fb923c',
      iconKey: 'grenadeKill',
      priority: 94,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="14" rx="5.5" ry="6.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M9.5 7.5V5h5v2.5M14.5 5h3l1.5 2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M7.5 14h9" stroke="currentColor" stroke-width="1.5"/></svg>',
    }),
    last_bullet: Object.freeze({
      key: 'last_bullet',
      label: '最后一发',
      short: 'LAST',
      color: '#eab308',
      iconKey: 'last_bullet',
      priority: 86,
      svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 20V9c0-2.5 1.5-5 3-6 1.5 1 3 3.5 3 6v11H9z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M9 15h6" stroke="currentColor" stroke-width="1.8"/></svg>',
    }),
  });

  // ====================================================================
  //  R04 & R05 完整生涯成就与特殊军牌目录
  //  清晰区分「单局五杀 (5K)」与「全员灭队 (敌方全歼)」
  // ====================================================================
  const CATALOG = Object.freeze([
    Object.freeze({
      id: 'one_vs_three',
      name: '一夫当关',
      en: 'ONE VS THREE+',
      category: 'clutch',
      tier: 3,
      color: '#f59e0b',
      desc: '1v3 及以上残局存活并赢得回合',
      ruleText: '回合制正式模式 · 队内仅剩自己且敌方 ≥3 人时逆转存活获胜',
    }),
    Object.freeze({
      id: 'clutch_win',
      name: '绝境翻盘',
      en: 'CLUTCH WIN',
      category: 'clutch',
      tier: 2,
      color: '#38bdf8',
      desc: '作为队内最后生还者存活并赢得回合（可与一夫当关合并显示）',
      ruleText: '回合制正式模式 · 最后 1 名存活队员赢下回合',
    }),
    Object.freeze({
      id: 'deadeye_triple',
      name: '弹无虚发',
      en: 'DEADEYE TRIPLE',
      category: 'precision',
      tier: 2,
      color: '#22d3ee',
      desc: '单回合击杀 ≥3 且射击命中率 ≥75%（至少 3 发）',
      ruleText: '正式模式 · 单回合 ≥3 击杀、≥3 发射击且命中率 ≥75%',
    }),
    Object.freeze({
      id: 'lightning_first_blood',
      name: '闪电突袭',
      en: 'LIGHTNING FIRST BLOOD',
      category: 'tempo',
      tier: 2,
      color: '#facc15',
      desc: '冻结结束后 12 秒内拿下本回合首杀',
      ruleText: '正式模式 · 回合首杀且开局冻结结束后 ≤12.0s（超时首杀不计）',
    }),
    Object.freeze({
      id: 'afterlife_util',
      name: '同归于尽',
      en: 'AFTERLIFE UTILITY',
      category: 'utility',
      tier: 2,
      color: '#fb923c',
      desc: '阵亡后依靠手雷或燃烧弹击杀敌方（不含自杀）',
      ruleText: '正式模式 · 投掷者已阵亡，手雷/燃烧弹击杀敌方',
    }),
    Object.freeze({
      id: 'art_of_death',
      name: '死亡艺术',
      en: 'ART OF DEATH',
      category: 'precision',
      tier: 3,
      color: '#f43f5e',
      desc: '单回合内完成 3 次及以上爆头击杀',
      ruleText: '正式模式 · 单回合爆头击杀 ≥3',
    }),
    Object.freeze({
      id: 'last_bullet',
      name: '最后一发',
      en: 'LAST BULLET',
      category: 'legacy',
      tier: 2,
      color: '#eab308',
      desc: '使用弹匣内最后一发子弹击杀敌人',
      ruleText: '正式模式 · 枪械弹匣最后 1 发完成击杀（不含近战）',
    }),
    Object.freeze({
      id: 'clutch_defuse',
      name: '极限拆除',
      en: 'CLUTCH DEFUSE',
      category: 'legacy',
      tier: 3,
      color: '#10b981',
      desc: '在 C4 爆炸倒计时剩余不足 1 秒时成功拆除',
      ruleText: '正式爆破模式 · 拆除瞬间 C4 剩余 <1.0s',
    }),
    Object.freeze({
      id: 'pentakill_5k',
      name: '单局五杀 (5K)',
      en: 'PENTAKILL 5K',
      category: 'legacy',
      tier: 3,
      color: '#a855f7',
      desc: '单回合内个人累计击杀达到 5 人（按击杀数计，不限敌方总人数）',
      ruleText: '正式模式 · 单回合击杀 ≥5（区别于「全员灭队」）',
    }),
    Object.freeze({
      id: 'team_wipe',
      name: '全员灭队 (敌方全歼)',
      en: 'SOLO TEAM WIPE',
      category: 'legacy',
      tier: 3,
      color: '#e11d48',
      desc: '单回合内独自终结敌方全部成员（敌方 ≥2 人且全部由你击杀）',
      ruleText: '回合制正式模式 · 敌方全员（≥2 人）均由同一人击杀（区别于 5K）',
    }),
  ]);

  const CATALOG_MAP = Object.freeze(
    CATALOG.reduce((acc, item) => {
      acc[item.id] = item;
      return acc;
    }, {}),
  );

  // ====================================================================
  //  C04 军牌样式与原创程序化 MVP 音乐盒目录
  // ====================================================================
  const DOGTAG_STYLES = Object.freeze([
    Object.freeze({
      id: 'tactical_steel',
      name: '战术精钢',
      desc: '火星陆战队制式拉丝钛钢军牌（默认解锁）',
      accent: '#94a3b8',
      bg: 'linear-gradient(135deg,#1e293b 0%,#0f172a 100%)',
      border: '#64748b',
      free: true,
      unlockText: '默认拥有',
    }),
    Object.freeze({
      id: 'obsidian_gold',
      name: '黑曜流金',
      desc: '黑曜磨砂底纹配鎏金蚀刻边框',
      accent: '#f59e0b',
      bg: 'linear-gradient(135deg,#1c1917 0%,#292524 60%,#451a03 100%)',
      border: '#f59e0b',
      free: false,
      unlockText: '累计解锁 3 项成就或生涯 100 击杀',
    }),
    Object.freeze({
      id: 'crimson_carbon',
      name: '绯红碳纤',
      desc: '碳纤维编织纹理配绯红激光标线',
      accent: '#f43f5e',
      bg: 'linear-gradient(135deg,#1f1016 0%,#3b0f1e 100%)',
      border: '#f43f5e',
      free: false,
      unlockText: '达成「死亡艺术」或解锁 5 项成就',
    }),
    Object.freeze({
      id: 'arctic_titanium',
      name: '极地钛银',
      desc: '冷锻钛银涂层配冰蓝战术微光',
      accent: '#38bdf8',
      bg: 'linear-gradient(135deg,#0f172a 0%,#0c4a6e 100%)',
      border: '#38bdf8',
      free: false,
      unlockText: '达成「绝境翻盘」或「极限拆除」',
    }),
    Object.freeze({
      id: 'neon_pulse',
      name: '霓虹脉冲',
      desc: '霓虹赛博双色全息渐变军牌',
      accent: '#a855f7',
      bg: 'linear-gradient(135deg,#1e1b4b 0%,#4c1d95 55%,#831843 100%)',
      border: '#c084fc',
      free: false,
      unlockText: '达成「单局五杀 (5K)」/「全员灭队」或解锁 7 项成就',
    }),
  ]);

  const DOGTAG_STYLE_MAP = Object.freeze(
    DOGTAG_STYLES.reduce((acc, s) => { acc[s.id] = s; return acc; }, {}),
  );

  const MVP_MUSIC_KITS = Object.freeze([
    Object.freeze({
      id: 'default_sandstorm',
      name: '沙暴行动 · 默认',
      desc: '经典战术铜管脉冲与沙尘节拍（默认）',
      bpm: 124,
      accent: '#f59e0b',
      free: true,
      unlockText: '默认拥有',
    }),
    Object.freeze({
      id: 'synth_overdrive',
      name: '合成超频 · Synthwave',
      desc: '80s 霓虹模拟合成器主奏与高速贝斯线',
      bpm: 132,
      accent: '#ec4899',
      free: true,
      unlockText: '默认拥有',
    }),
    Object.freeze({
      id: 'desert_brass',
      name: '赤沙铜管 · Tactical Brass',
      desc: '沉稳低音铜管号角配军鼓滚奏',
      bpm: 112,
      accent: '#fb923c',
      free: false,
      unlockText: '获得 1 次 MVP 或累计解锁 2 项成就',
    }),
    Object.freeze({
      id: 'cyber_pulse',
      name: '赛博脉冲 · Cyber Pulse',
      desc: '高能电子琶音与清脆脉冲打击乐',
      bpm: 138,
      accent: '#38bdf8',
      free: false,
      unlockText: '累计解锁 3 项成就或生涯 100 击杀',
    }),
    Object.freeze({
      id: 'orchestral_valor',
      name: '星际荣光 · Orchestral',
      desc: '史诗管弦和声与荣耀定音鼓终章',
      bpm: 108,
      accent: '#a855f7',
      free: false,
      unlockText: '获得 5 次 MVP 或累计解锁 5 项成就',
    }),
    Object.freeze({
      id: 'silent_kit',
      name: '静音盒 · 无 MVP 音乐',
      desc: '不播放任何结算音乐（保持战场安静）',
      bpm: 0,
      accent: '#64748b',
      free: true,
      unlockText: '默认拥有',
    }),
  ]);

  const MVP_MUSIC_KIT_MAP = Object.freeze(
    MVP_MUSIC_KITS.reduce((acc, k) => { acc[k.id] = k; return acc; }, {}),
  );

  // ====================================================================
  //  内部存储工具与生涯持久化（R05 + C04）
  // ====================================================================
  function safeStorageGet(key) {
    try {
      if (typeof localStorage === 'undefined') return null;
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      if (typeof localStorage === 'undefined') return false;
      localStorage.setItem(key, val);
      return true;
    } catch (e) {
      return false;
    }
  }

  function safeParseObj(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const o = JSON.parse(raw);
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch (e) {
      return null;
    }
  }

  function defaultStore() {
    return {
      v: 1,
      ownerUserId: '',
      migratedLegacy: false,
      counts: {}, // achievementId -> count
      unlockedAt: {}, // achievementId -> ISO string
      dogtagCounts: {}, // badgeKey -> count
      dogtagStyle: 'tactical_steel',
      mvpMusicKit: 'default_sandstorm',
      mvpMusicMute: false,
      updatedAt: '',
    };
  }

  let careerStore = defaultStore();
  let newlyUnlockedThisMatch = [];
  // V3 #16 (C06): 非破坏性临时装备预设覆写（军牌样式 & MVP 音乐盒），绝不写入 careerStore / Settings.data / localStorage
  let _loadoutOverride = null;

  function resolveEffectiveDogtagId() {
    if (_loadoutOverride && typeof _loadoutOverride.dogtagStyle === 'string' && _loadoutOverride.dogtagStyle) {
      const ovId = _loadoutOverride.dogtagStyle;
      if (DOGTAG_STYLE_MAP[ovId] && isCosmeticUnlocked('dogtag', ovId)) {
        return ovId;
      }
      return 'tactical_steel';
    }
    return DOGTAG_STYLE_MAP[careerStore.dogtagStyle] ? careerStore.dogtagStyle : 'tactical_steel';
  }

  function resolveEffectiveMvpMusicKitId() {
    if (_loadoutOverride && typeof _loadoutOverride.mvpMusicKit === 'string' && _loadoutOverride.mvpMusicKit) {
      const ovId = _loadoutOverride.mvpMusicKit;
      if (MVP_MUSIC_KIT_MAP[ovId] && isCosmeticUnlocked('music', ovId)) {
        return ovId;
      }
      return 'default_sandstorm';
    }
    return MVP_MUSIC_KIT_MAP[careerStore.mvpMusicKit] ? careerStore.mvpMusicKit : 'default_sandstorm';
  }

  function sanitizeStore(raw) {
    const out = defaultStore();
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.ownerUserId === 'string') out.ownerUserId = raw.ownerUserId.slice(0, 64);
    out.migratedLegacy = Boolean(raw.migratedLegacy);

    if (raw.counts && typeof raw.counts === 'object') {
      for (const id of Object.keys(CATALOG_MAP)) {
        const n = Math.floor(Number(raw.counts[id]) || 0);
        if (n > 0) out.counts[id] = Math.min(999999, n);
      }
    }
    if (raw.unlockedAt && typeof raw.unlockedAt === 'object') {
      for (const id of Object.keys(CATALOG_MAP)) {
        const ts = raw.unlockedAt[id];
        if (typeof ts === 'string' && ts.length >= 8 && ts.length <= 40) {
          out.unlockedAt[id] = ts;
        }
      }
    }
    if (raw.dogtagCounts && typeof raw.dogtagCounts === 'object') {
      for (const key of Object.keys(KILL_BADGES)) {
        const n = Math.floor(Number(raw.dogtagCounts[key]) || 0);
        if (n > 0) out.dogtagCounts[key] = Math.min(999999, n);
      }
    }
    if (typeof raw.dogtagStyle === 'string' && DOGTAG_STYLE_MAP[raw.dogtagStyle]) {
      out.dogtagStyle = raw.dogtagStyle;
    }
    if (typeof raw.mvpMusicKit === 'string' && MVP_MUSIC_KIT_MAP[raw.mvpMusicKit]) {
      out.mvpMusicKit = raw.mvpMusicKit;
    }
    out.mvpMusicMute = Boolean(raw.mvpMusicMute);
    if (typeof raw.updatedAt === 'string') out.updatedAt = raw.updatedAt.slice(0, 40);
    return out;
  }

  function persistStore() {
    careerStore.updatedAt = new Date().toISOString();
    safeStorageSet(STORAGE_KEY, JSON.stringify(careerStore));
    if (typeof Settings !== 'undefined' && Settings.data) {
      Settings.data.dogtagStyle = careerStore.dogtagStyle;
      Settings.data.mvpMusicKit = careerStore.mvpMusicKit;
      Settings.data.mvpMusicMute = careerStore.mvpMusicMute;
      Settings.data.achievementsV9 = exportCompactSync();
    }
  }

  function exportCompactSync() {
    return {
      v: 1,
      counts: Object.assign({}, careerStore.counts),
      unlockedAt: Object.assign({}, careerStore.unlockedAt),
      dogtagCounts: Object.assign({}, careerStore.dogtagCounts),
      dogtagStyle: careerStore.dogtagStyle,
      mvpMusicKit: careerStore.mvpMusicKit,
      mvpMusicMute: careerStore.mvpMusicMute,
      updatedAt: careerStore.updatedAt || new Date().toISOString(),
    };
  }

  function migrateLegacyData() {
    if (careerStore.migratedLegacy) return false;
    let changed = false;

    const legacyCareer = safeParseObj(safeStorageGet(LEGACY_CAREER_KEY));
    const legacyDelta = safeParseObj(safeStorageGet(LEGACY_GUEST_DELTA_KEY));
    const hsTotal = Math.max(
      Number(legacyCareer && legacyCareer.headshots) || 0,
      Number(legacyDelta && legacyDelta.headshots) || 0,
    );
    if (hsTotal > (careerStore.dogtagCounts.headshot || 0)) {
      careerStore.dogtagCounts.headshot = Math.floor(hsTotal);
      changed = true;
    }
    const weaponSrc = (legacyCareer && legacyCareer.weapons) || (legacyDelta && legacyDelta.weapons) || {};
    const knifeIds = ['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk'];
    let legacyKnife = 0;
    for (let i = 0; i < knifeIds.length; i++) {
      legacyKnife += Math.max(0, Math.floor(Number(weaponSrc[knifeIds[i]]) || 0));
    }
    if (legacyKnife > (careerStore.dogtagCounts.knifeKill || 0)) {
      careerStore.dogtagCounts.knifeKill = legacyKnife;
      changed = true;
    }
    const legacyNade = Math.max(0, Math.floor(Number(weaponSrc.he) || 0)) + Math.max(0, Math.floor(Number(weaponSrc.molotov) || 0));
    if (legacyNade > (careerStore.dogtagCounts.grenadeKill || 0)) {
      careerStore.dogtagCounts.grenadeKill = legacyNade;
      changed = true;
    }

    if (typeof Settings !== 'undefined' && Settings.data) {
      if (typeof Settings.data.dogtagStyle === 'string' && DOGTAG_STYLE_MAP[Settings.data.dogtagStyle]) {
        careerStore.dogtagStyle = Settings.data.dogtagStyle;
        changed = true;
      }
      if (typeof Settings.data.mvpMusicKit === 'string' && MVP_MUSIC_KIT_MAP[Settings.data.mvpMusicKit]) {
        careerStore.mvpMusicKit = Settings.data.mvpMusicKit;
        changed = true;
      }
      if (typeof Settings.data.mvpMusicMute === 'boolean') {
        careerStore.mvpMusicMute = Settings.data.mvpMusicMute;
        changed = true;
      }
      if (Settings.data.achievementsV9 && typeof Settings.data.achievementsV9 === 'object') {
        mergeStoreMonotonic(Settings.data.achievementsV9, false);
        changed = true;
      }
    }

    careerStore.migratedLegacy = true;
    persistStore();
    return changed;
  }

  function mergeStoreMonotonic(incomingRaw, preferIncomingCosmetics) {
    const incoming = sanitizeStore(incomingRaw);
    for (const id of Object.keys(CATALOG_MAP)) {
      const incCount = incoming.counts[id] || 0;
      const curCount = careerStore.counts[id] || 0;
      if (incCount > curCount) careerStore.counts[id] = incCount;

      const incTs = incoming.unlockedAt[id];
      const curTs = careerStore.unlockedAt[id];
      if (incTs && (!curTs || incTs < curTs)) {
        careerStore.unlockedAt[id] = incTs;
      } else if ((careerStore.counts[id] || 0) > 0 && !careerStore.unlockedAt[id]) {
        careerStore.unlockedAt[id] = new Date().toISOString();
      }
    }
    for (const key of Object.keys(KILL_BADGES)) {
      const incCount = incoming.dogtagCounts[key] || 0;
      const curCount = careerStore.dogtagCounts[key] || 0;
      if (incCount > curCount) careerStore.dogtagCounts[key] = incCount;
    }
    if (preferIncomingCosmetics) {
      if (DOGTAG_STYLE_MAP[incoming.dogtagStyle]) careerStore.dogtagStyle = incoming.dogtagStyle;
      if (MVP_MUSIC_KIT_MAP[incoming.mvpMusicKit]) careerStore.mvpMusicKit = incoming.mvpMusicKit;
      careerStore.mvpMusicMute = Boolean(incoming.mvpMusicMute);
    }
    persistStore();
  }

  function loadStore() {
    const raw = safeParseObj(safeStorageGet(STORAGE_KEY));
    careerStore = raw ? sanitizeStore(raw) : defaultStore();
    migrateLegacyData();
    return careerStore;
  }

  function countUnlockedAchievements() {
    let n = 0;
    for (const id of Object.keys(CATALOG_MAP)) {
      if ((careerStore.counts[id] || 0) > 0) n += 1;
    }
    return n;
  }

  function isCosmeticUnlocked(kind, id, ctx) {
    const kLow = String(kind || '').trim().toLowerCase();
    const normKind = (kLow === 'music' || kLow === 'mvpmusickit' || kLow === 'mvp_music' || kLow === 'mvp_music_kit' || kLow === 'mvp')
      ? 'music'
      : 'dogtag';
    const isAdmin = Boolean(
      (ctx && ctx.isAdmin) ||
      (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.isAdmin === 'function' && SandstormAccount.isAdmin()),
    );
    const unlockedCount = ctx && typeof ctx.unlockedCount === 'number' ? ctx.unlockedCount : countUnlockedAchievements();
    const prof = (ctx && ctx.profile) || (typeof SandstormAccount !== 'undefined' ? SandstormAccount.profile : null);
    const legacyCareer = safeParseObj(safeStorageGet(LEGACY_CAREER_KEY));
    const totalKills = Math.max(
      Number(ctx && ctx.totalKills) || 0,
      Number(prof && prof.totalKills) || 0,
      Number(legacyCareer && legacyCareer.kills) || 0,
    );
    const totalMvps = Math.max(
      Number(ctx && ctx.totalMvps) || 0,
      Number(prof && prof.totalMvps) || 0,
      Number(legacyCareer && legacyCareer.mvps) || 0,
    );
    const counts = (ctx && ctx.counts) || careerStore.counts;

    if (normKind === 'dogtag') {
      const style = DOGTAG_STYLE_MAP[id];
      if (!style) return false;
      if (style.free || isAdmin) return true;
      if (id === 'obsidian_gold') return unlockedCount >= 3 || totalKills >= 100;
      if (id === 'crimson_carbon') return (counts.art_of_death || 0) > 0 || unlockedCount >= 5;
      if (id === 'arctic_titanium') return (counts.clutch_win || 0) > 0 || (counts.clutch_defuse || 0) > 0;
      if (id === 'neon_pulse') return (counts.pentakill_5k || 0) > 0 || (counts.team_wipe || 0) > 0 || unlockedCount >= 7;
      return false;
    }

    const kit = MVP_MUSIC_KIT_MAP[id];
    if (!kit) return false;
    if (kit.free || isAdmin) return true;
    if (id === 'desert_brass') return totalMvps >= 1 || unlockedCount >= 2;
    if (id === 'cyber_pulse') return unlockedCount >= 3 || totalKills >= 100;
    if (id === 'orchestral_valor') return totalMvps >= 5 || unlockedCount >= 5;
    return false;
  }

  function recordCareerAchievement(id, persistNow) {
    if (!CATALOG_MAP[id]) return { isFirstUnlock: false, count: 0 };
    const prev = careerStore.counts[id] || 0;
    careerStore.counts[id] = prev + 1;
    const isFirstUnlock = prev === 0;
    if (!careerStore.unlockedAt[id]) {
      careerStore.unlockedAt[id] = new Date().toISOString();
    }
    if (isFirstUnlock && !newlyUnlockedThisMatch.some((u) => u.kind === 'achievement' && u.id === id)) {
      const meta = CATALOG_MAP[id];
      newlyUnlockedThisMatch.push({
        kind: 'achievement',
        id: meta.id,
        name: meta.name,
        desc: meta.desc,
      });
    }
    if (persistNow !== false) {
      persistStore();
      if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.scheduleSettingsSave === 'function' && SandstormAccount.isAuthenticated && SandstormAccount.isAuthenticated()) {
        SandstormAccount.scheduleSettingsSave();
      }
    }
    return { isFirstUnlock, count: careerStore.counts[id] };
  }

  function recordCareerDogtagBadges(badgeKeys, persistNow) {
    if (!Array.isArray(badgeKeys) || !badgeKeys.length) return;
    let changed = false;
    for (let i = 0; i < badgeKeys.length; i++) {
      const k = badgeKeys[i];
      if (!KILL_BADGES[k]) continue;
      careerStore.dogtagCounts[k] = (careerStore.dogtagCounts[k] || 0) + 1;
      changed = true;
    }
    if (changed && persistNow !== false) {
      persistStore();
    }
  }

  // ====================================================================
  //  R03 徽章解析 & R04 回合内状态追踪器
  // ====================================================================
  const matchSeenEventIds = new Set();

  const roundState = {
    matchId: '',
    round: 0,
    half: 1,
    modeId: 'comp',
    isTraining: false,
    liveStartT: null,
    firstKillClaimed: false,
    seenEventIds: new Set(),
    teamInitialIds: { CT: new Set(), T: new Set() },
    aliveByTeam: { CT: new Set(), T: new Set() },
    clutchStartEnemies: new Map(), // actorId -> max enemies faced while alone
    actorStats: new Map(), // actorId -> { kills, headshots, shots, hits, victims: Set, earned: Set }
  };

  function normId(id) {
    return id == null ? '' : String(id);
  }

  function getActorRound(actorId) {
    const key = normId(actorId);
    if (!key) return null;
    let st = roundState.actorStats.get(key);
    if (!st) {
      st = { kills: 0, headshots: 0, shots: 0, hits: 0, victims: new Set(), earned: new Set() };
      roundState.actorStats.set(key, st);
    }
    return st;
  }

  function checkClutchTriggers(actorsList) {
    if (!RULES.roundBasedModes.includes(roundState.modeId)) return;
    const aliveCT = [];
    const aliveT = [];
    if (Array.isArray(actorsList) && actorsList.length > 0) {
      for (let i = 0; i < actorsList.length; i++) {
        const a = actorsList[i];
        if (!a || !a.alive || a.disconnected) continue;
        if (a.team === 'CT') aliveCT.push(normId(a.id));
        else if (a.team === 'T') aliveT.push(normId(a.id));
      }
    } else {
      for (const id of roundState.aliveByTeam.CT) aliveCT.push(id);
      for (const id of roundState.aliveByTeam.T) aliveT.push(id);
    }

    if (aliveCT.length === 1 && aliveT.length >= 1) {
      const id = aliveCT[0];
      const prev = roundState.clutchStartEnemies.get(id) || 0;
      if (aliveT.length > prev) roundState.clutchStartEnemies.set(id, aliveT.length);
    }
    if (aliveT.length === 1 && aliveCT.length >= 1) {
      const id = aliveT[0];
      const prev = roundState.clutchStartEnemies.get(id) || 0;
      if (aliveCT.length > prev) roundState.clutchStartEnemies.set(id, aliveCT.length);
    }
  }

  function canAwardInContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    if (ctx.isSpectator || ctx.spectatorOnly || ctx.isReplay || ctx.isKillcam || ctx.isTestFire) {
      return false;
    }
    if (ctx.isTraining || ctx.isRetakeTraining) return false;
    const modeId = String(ctx.modeId || (ctx.game && ctx.game.mode && ctx.game.mode.id) || roundState.modeId || '').toLowerCase();
    if (!modeId || RULES.disallowedModes.includes(modeId)) return false;
    if (!RULES.allowedModes.includes(modeId)) return false;
    if (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function') {
      if (window.RetakeEditor.shouldExcludeFromFormalStats(ctx.game || modeId)) return false;
    }
    return true;
  }

  function isKnifeWeapon(ev) {
    if (ev.knifeKill || ev.isMelee || ev.melee) return true;
    const wt = String(ev.weaponType || '').toLowerCase();
    if (wt === 'knife') return true;
    const wid = String(ev.weaponId || ev.wid || '').toLowerCase();
    return wid === 'knife' || wid === 'butterfly' || wid === 'karambit' || wid === 'm9' || wid === 'katana' || wid === 'tomahawk';
  }

  function isGrenadeWeapon(ev) {
    if (ev.grenadeKill || ev.isHE) return true;
    const wt = String(ev.weaponType || '').toLowerCase();
    if (wt === 'grenade') return true;
    const wid = String(ev.weaponId || ev.wid || '').toLowerCase();
    return wid === 'he' || wid === 'molotov' || wid === 'molly' || wid === 'incendiary' || wid === 'decoy';
  }

  function buildKillBadges(ev) {
    const e = ev && typeof ev === 'object' ? ev : {};
    const badges = [];
    const pushIf = (cond, key) => {
      if (cond && KILL_BADGES[key]) badges.push(KILL_BADGES[key]);
    };

    pushIf(Boolean(e.hs || e.headshot), 'headshot');
    pushIf(Boolean(e.noscope), 'noscope');
    pushIf(Boolean(e.wall || e.wallbang), 'wallbang');
    pushIf(Boolean(e.jumpShot || e.air), 'jumpShot');
    // R03 严格区分普通穿烟 (throughSmoke) 与致盲反杀 (flashedKill)
    pushIf(Boolean(e.throughSmoke || e.smoke), 'throughSmoke');
    pushIf(Boolean(e.flashedKill || e.blind), 'flashedKill');
    pushIf(isKnifeWeapon(e), 'knifeKill');
    pushIf(isGrenadeWeapon(e), 'grenadeKill');
    pushIf(Boolean(e.lastRound || e.last_bullet), 'last_bullet');

    badges.sort((a, b) => b.priority - a.priority);
    const primary = badges.length ? badges[0] : null;
    const badgeKeys = badges.map((b) => b.key);
    const mergedLabel = badges.map((b) => b.label).join(' · ');
    const styleId = (e.dogtagStyle && DOGTAG_STYLE_MAP[e.dogtagStyle])
      ? e.dogtagStyle
      : resolveEffectiveDogtagId();

    return {
      primary,
      badges,
      badgeKeys,
      mergedLabel,
      dogtagStyle: DOGTAG_STYLE_MAP[styleId] || DOGTAG_STYLES[0],
    };
  }

  // 初始化读取与迁移
  loadStore();

  const AchievementsV9 = {
    STORAGE_KEY,
    RULES,
    KILL_BADGES,
    CATALOG,
    CATALOG_MAP,
    DOGTAG_STYLES,
    DOGTAG_STYLE_MAP,
    MVP_MUSIC_KITS,
    MVP_MUSIC_KIT_MAP,

    canAwardInContext,
    buildKillBadges,

    resetMatchUnlocks(nextMatchId) {
      newlyUnlockedThisMatch = [];
      matchSeenEventIds.clear();
      // R04 (#29): 连续 TDM / FFA / 军备竞赛重赛必须彻底重置去重键与局内统计，绝不残留上一局状态
      roundState.matchId = nextMatchId != null ? String(nextMatchId) : '';
      roundState.round = 0;
      roundState.half = 1;
      roundState.liveStartT = null;
      roundState.firstKillClaimed = false;
      roundState.seenEventIds.clear();
      roundState.teamInitialIds.CT.clear();
      roundState.teamInitialIds.T.clear();
      roundState.aliveByTeam.CT.clear();
      roundState.aliveByTeam.T.clear();
      roundState.clutchStartEnemies.clear();
      roundState.actorStats.clear();
    },

    beginMatch(ctx) {
      const c = ctx || {};
      this.resetMatchUnlocks(c.matchId || ('m_' + (c.matchGen || 1)));
      if (c.modeId) roundState.modeId = String(c.modeId).toLowerCase();
      roundState.isTraining = Boolean(c.isTraining || c.isRetakeTraining);
      if (c.liveStartT != null) roundState.liveStartT = Number(c.liveStartT);
      return { matchId: roundState.matchId, modeId: roundState.modeId };
    },

    getNewlyUnlockedThisMatch() {
      return newlyUnlockedThisMatch.map((u) => Object.assign({}, u));
    },

    beginRound(ctx) {
      const c = ctx || {};
      roundState.matchId = String(c.matchId || '');
      roundState.round = Math.max(0, Math.floor(Number(c.round) || 0));
      roundState.half = Number(c.half) === 2 ? 2 : 1;
      roundState.modeId = String(c.modeId || 'comp').toLowerCase();
      roundState.isTraining = Boolean(c.isTraining || c.isRetakeTraining);
      roundState.liveStartT = c.liveStartT != null ? Number(c.liveStartT) : null;
      roundState.firstKillClaimed = false;
      roundState.seenEventIds.clear();
      roundState.teamInitialIds.CT.clear();
      roundState.teamInitialIds.T.clear();
      roundState.aliveByTeam.CT.clear();
      roundState.aliveByTeam.T.clear();
      roundState.clutchStartEnemies.clear();
      roundState.actorStats.clear();

      if (Array.isArray(c.actors)) {
        for (let i = 0; i < c.actors.length; i++) {
          const a = c.actors[i];
          if (!a || a.disconnected) continue;
          const id = normId(a.id);
          if (!id) continue;
          if (a.team === 'CT') {
            roundState.teamInitialIds.CT.add(id);
            if (a.alive !== false) roundState.aliveByTeam.CT.add(id);
          } else if (a.team === 'T') {
            roundState.teamInitialIds.T.add(id);
            if (a.alive !== false) roundState.aliveByTeam.T.add(id);
          }
        }
      }
      checkClutchTriggers(c.actors);
    },

    onFreezeEnd(timeSec) {
      const t = Number(timeSec);
      roundState.liveStartT = Number.isFinite(t) ? t : 0;
    },

    onShot(actorId, opts) {
      const st = getActorRound(actorId);
      if (!st) return;
      const o = opts || {};
      const mId = String(o.matchId || roundState.matchId);
      const rd = o.round != null ? o.round : roundState.round;
      if (o.eventId != null && o.eventId !== '') {
        const key = 'shot:' + mId + ':' + String(rd) + ':' + String(o.eventId);
        if (roundState.seenEventIds.has(key)) return;
        roundState.seenEventIds.add(key);
      }
      st.shots += 1;
      if (o.hit) {
        if (o.eventId != null && o.eventId !== '') {
          const hitKey = 'shothit:' + mId + ':' + String(rd) + ':' + String(o.eventId);
          if (!roundState.seenEventIds.has(hitKey)) {
            roundState.seenEventIds.add(hitKey);
            st.hits += 1;
          }
        } else {
          st.hits += 1;
        }
      }
    },

    // R04 (#29): 在 applyDamage / kill 之前登记命中，确保 3 枪 3 中 3 杀在第三击判定时即为 3/3 (100%)
    recordShotHit(actorId, opts) {
      const st = getActorRound(actorId);
      if (!st) return false;
      const o = opts || {};
      const mId = String(o.matchId || roundState.matchId);
      const rd = o.round != null ? o.round : roundState.round;
      if (o.eventId != null && o.eventId !== '') {
        const hitKey = 'shothit:' + mId + ':' + String(rd) + ':' + String(o.eventId);
        if (roundState.seenEventIds.has(hitKey)) return false;
        roundState.seenEventIds.add(hitKey);
      }
      st.hits += 1;
      if (st.shots < st.hits) st.shots = st.hits;
      return true;
    },

    // R03-R05 (#13): 客户端接收房主权威单播的个人新成就与军牌收藏（严格去重，严禁观战/回放/训练入库）
    applyRemoteAward(payload) {
      const p = payload && typeof payload === 'object' ? payload : null;
      const out = {
        applied: false,
        achievements: [],
        newlyUnlocked: [],
        dogtagBadges: [],
        combinedDisplay: '',
      };
      if (!p) return out;
      if (!canAwardInContext(p)) return out;

      const mId = String(p.matchId || roundState.matchId || '');
      const rd = p.round != null ? String(p.round) : String(roundState.round || 0);
      const eid = p.eid != null && p.eid !== '' ? String(p.eid) : (p.eventId != null ? String(p.eventId) : '');
      if (eid) {
        const dedupKey = 'remote_ach:' + mId + ':' + rd + ':' + eid;
        if (matchSeenEventIds.has(dedupKey)) return out;
        matchSeenEventIds.add(dedupKey);
      }

      const rawAwards = Array.isArray(p.awards) ? p.awards : [];
      const rawBadges = Array.isArray(p.dogtagBadges) ? p.dogtagBadges : [];
      let changed = false;

      for (let i = 0; i < rawAwards.length; i++) {
        const rawItem = rawAwards[i];
        const achId = typeof rawItem === 'string' ? rawItem : (rawItem && rawItem.id ? String(rawItem.id) : '');
        if (!achId || !CATALOG_MAP[achId]) continue;
        const meta = CATALOG_MAP[achId];
        out.achievements.push(meta);
        const rec = recordCareerAchievement(achId, false);
        if (rec.isFirstUnlock) out.newlyUnlocked.push(meta);
        changed = true;
      }

      const validBadges = [];
      for (let i = 0; i < rawBadges.length; i++) {
        const k = String(rawBadges[i] || '');
        if (KILL_BADGES[k] && !validBadges.includes(k)) validBadges.push(k);
      }
      if (validBadges.length) {
        recordCareerDogtagBadges(validBadges, false);
        out.dogtagBadges = validBadges;
        changed = true;
      }

      if (p.combinedDisplay) out.combinedDisplay = String(p.combinedDisplay);
      if (changed) {
        persistStore();
        if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.scheduleSettingsSave === 'function' && SandstormAccount.isAuthenticated && SandstormAccount.isAuthenticated()) {
          SandstormAccount.scheduleSettingsSave();
        }
      }
      out.applied = true;
      return out;
    },

    onKill(ctx) {
      const c = ctx || {};
      const badgesInfo = buildKillBadges(c);
      const result = {
        allowed: false,
        badges: badgesInfo,
        achievements: [],
        newlyUnlocked: [],
      };

      const killerId = normId(c.killerId != null ? c.killerId : (c.killer && c.killer.id));
      const victimId = normId(c.victimId != null ? c.victimId : (c.victim && c.victim.id));
      const victimTeam = c.victimTeam || (c.victim && c.victim.team) || '';
      const killerTeam = c.killerTeam || (c.killer && c.killer.team) || '';

      // 更新存活池以精确判定 1vN 残局触发时机
      if (victimId && (victimTeam === 'CT' || victimTeam === 'T')) {
        roundState.aliveByTeam[victimTeam].delete(victimId);
      }
      checkClutchTriggers(c.actors);

      if (!canAwardInContext(c)) return result;

      // 严格排除自杀与友军误杀
      if (!killerId || !victimId || killerId === victimId) return result;
      const isEnemy = c.isEnemy !== undefined
        ? Boolean(c.isEnemy)
        : (roundState.modeId === 'ffa' ? true : (killerTeam && victimTeam ? killerTeam !== victimTeam : true));
      if (!isEnemy) return result;

      // 严格按 (matchId, round, eventId) 去重
      if (c.eventId != null && c.eventId !== '') {
        const dedupKey = 'kill:' + String(c.matchId || roundState.matchId) + ':' + String(c.round != null ? c.round : roundState.round) + ':' + String(c.eventId);
        if (roundState.seenEventIds.has(dedupKey)) return result;
        roundState.seenEventIds.add(dedupKey);
      }

      result.allowed = true;
      const st = getActorRound(killerId);
      st.kills += 1;
      if (c.hs || c.headshot) st.headshots += 1;
      st.victims.add(victimId);

      // 若调用方未通过 onShot 上报，使用击杀携带的 roundShots / roundHits 兜底
      if (typeof c.roundShots === 'number' && c.roundShots > st.shots) st.shots = c.roundShots;
      if (typeof c.roundHits === 'number' && c.roundHits > st.hits) st.hits = c.roundHits;

      const isLocalPlayer = Boolean(
        c.isLocalPlayer !== undefined
          ? c.isLocalPlayer
          : (c.killer && c.killer.isPlayer),
      );
      const earnedNow = [];

      const award = (achId) => {
        if (!CATALOG_MAP[achId] || st.earned.has(achId)) return;
        st.earned.add(achId);
        earnedNow.push(CATALOG_MAP[achId]);
        if (isLocalPlayer) {
          const rec = recordCareerAchievement(achId, true);
          if (rec.isFirstUnlock) result.newlyUnlocked.push(CATALOG_MAP[achId]);
        }
      };

      // 1) 闪电突袭 (lightning_first_blood): 首杀且距离冻结结束 <= 12.0s
      if (!roundState.firstKillClaimed) {
        roundState.firstKillClaimed = true;
        const elapsed = c.elapsedAfterFreezeSec != null
          ? Number(c.elapsedAfterFreezeSec)
          : (roundState.liveStartT != null && c.timeSec != null ? Number(c.timeSec) - roundState.liveStartT : Infinity);
        if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= RULES.lightning_first_blood.maxElapsedAfterFreezeSec) {
          award('lightning_first_blood');
        }
      }

      // 2) 同归于尽 (afterlife_util): 投掷者已阵亡且通过 HE / 燃烧弹击杀敌方（已排除自杀）
      const killerAlive = c.killerAlive !== undefined ? Boolean(c.killerAlive) : (c.killer ? Boolean(c.killer.alive) : true);
      const wid = String(c.weaponId || c.wid || '').toLowerCase();
      if (!killerAlive && RULES.afterlife_util.allowedWeapons.includes(wid)) {
        award('afterlife_util');
      }

      // 3) 死亡艺术 (art_of_death): 单回合 >= 3 次爆头
      if (st.headshots >= RULES.art_of_death.minRoundHeadshots) {
        award('art_of_death');
      }

      // 4) 弹无虚发 (deadeye_triple): 单回合 >= 3 击杀 & >= 3 射击 & 命中率 >= 75%
      const effectiveShots = Math.max(st.shots, st.hits);
      const accuracy = effectiveShots > 0 ? st.hits / effectiveShots : 0;
      if (
        st.kills >= RULES.deadeye_triple.minRoundKills &&
        effectiveShots >= RULES.deadeye_triple.minRoundShots &&
        accuracy >= RULES.deadeye_triple.minAccuracy
      ) {
        award('deadeye_triple');
      }

      // 5) 保留 V8 最后一发 (last_bullet)
      if ((c.lastRound || c.last_bullet) && !isKnifeWeapon(c)) {
        award('last_bullet');
      }

      // 6) R05 明确区分「单局五杀 (5K)」与「全员灭队 (敌方全歼)」
      if (st.kills >= RULES.pentakill_5k.minRoundKills) {
        award('pentakill_5k');
      }
      if (RULES.roundBasedModes.includes(roundState.modeId) && (victimTeam === 'CT' || victimTeam === 'T')) {
        const enemyPool = roundState.teamInitialIds[victimTeam];
        if (enemyPool && enemyPool.size >= RULES.team_wipe.minEnemyTeamSize) {
          let wipedAll = true;
          for (const eid of enemyPool) {
            if (!st.victims.has(eid)) {
              wipedAll = false;
              break;
            }
          }
          if (wipedAll) award('team_wipe');
        }
      }

      if (isLocalPlayer && badgesInfo.badgeKeys.length) {
        recordCareerDogtagBadges(badgesInfo.badgeKeys, true);
      }

      result.achievements = earnedNow;
      return result;
    },

    onDefuse(ctx) {
      const c = ctx || {};
      const result = { allowed: false, achievements: [], newlyUnlocked: [] };
      if (!canAwardInContext(c)) return result;
      const actorId = normId(c.actorId != null ? c.actorId : (c.actor && c.actor.id));
      if (!actorId) return result;
      const rem = Number(c.remainingSec);
      if (!Number.isFinite(rem) || rem < 0 || rem >= RULES.clutch_defuse.maxRemainingBombSec) {
        return result;
      }
      if (c.eventId != null && c.eventId !== '') {
        const dedupKey = 'defuse:' + String(c.matchId || roundState.matchId) + ':' + String(c.round != null ? c.round : roundState.round) + ':' + String(c.eventId);
        if (roundState.seenEventIds.has(dedupKey)) return result;
        roundState.seenEventIds.add(dedupKey);
      }

      result.allowed = true;
      const st = getActorRound(actorId);
      if (!st.earned.has('clutch_defuse')) {
        st.earned.add('clutch_defuse');
        const meta = CATALOG_MAP.clutch_defuse;
        result.achievements.push(meta);
        const isLocal = Boolean(c.isLocalPlayer !== undefined ? c.isLocalPlayer : (c.actor && c.actor.isPlayer));
        if (isLocal) {
          const rec = recordCareerAchievement('clutch_defuse', true);
          if (rec.isFirstUnlock) result.newlyUnlocked.push(meta);
        }
      }
      return result;
    },

    onRoundEnd(ctx) {
      const c = ctx || {};
      const result = {
        allowed: false,
        byActor: {},
        localEarned: [],
        newlyUnlocked: [],
        combinedDisplay: '',
      };
      if (!canAwardInContext(c)) return result;
      if (!RULES.roundBasedModes.includes(String(c.modeId || roundState.modeId || '').toLowerCase())) {
        return result;
      }
      const winner = c.winner === 'CT' || c.winner === 'T' ? c.winner : '';
      if (!winner) return result;

      if (c.round != null) {
        const dedupKey = 'roundend:' + String(c.matchId || roundState.matchId) + ':' + String(c.round);
        if (roundState.seenEventIds.has(dedupKey)) return result;
        roundState.seenEventIds.add(dedupKey);
      }

      result.allowed = true;
      const actors = Array.isArray(c.actors) ? c.actors : [];
      const winnersAlive = actors.filter((a) => a && a.alive && !a.disconnected && a.team === winner);
      const localId = normId(c.localPlayerId);

      for (let i = 0; i < winnersAlive.length; i++) {
        const a = winnersAlive[i];
        const id = normId(a.id);
        const clutchEnemies = roundState.clutchStartEnemies.get(id) || 0;
        if (clutchEnemies < RULES.clutch_win.minEnemiesAtClutchStart) continue;

        const st = getActorRound(id);
        const earned = [];
        const isLocal = Boolean(a.isPlayer || (localId && id === localId));

        // 绝境翻盘与一夫当关可同时颁发并合并展示
        if (clutchEnemies >= RULES.one_vs_three.minEnemiesAtClutchStart && !st.earned.has('one_vs_three')) {
          st.earned.add('one_vs_three');
          earned.push(CATALOG_MAP.one_vs_three);
          if (isLocal) {
            const rec = recordCareerAchievement('one_vs_three', false);
            if (rec.isFirstUnlock) result.newlyUnlocked.push(CATALOG_MAP.one_vs_three);
          }
        }
        if (!st.earned.has('clutch_win')) {
          st.earned.add('clutch_win');
          earned.push(CATALOG_MAP.clutch_win);
          if (isLocal) {
            const rec = recordCareerAchievement('clutch_win', false);
            if (rec.isFirstUnlock) result.newlyUnlocked.push(CATALOG_MAP.clutch_win);
          }
        }

        if (earned.length) {
          result.byActor[id] = {
            actorId: id,
            clutchEnemies,
            achievements: earned,
            combinedLabel: earned.map((m) => m.name).join(' · ') + ' (1v' + clutchEnemies + ')',
          };
          if (isLocal) {
            result.localEarned = earned;
            result.combinedDisplay = result.byActor[id].combinedLabel;
          }
        }
      }

      if (result.localEarned.length) {
        persistStore();
        if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.scheduleSettingsSave === 'function' && SandstormAccount.isAuthenticated && SandstormAccount.isAuthenticated()) {
          SandstormAccount.scheduleSettingsSave();
        }
      }
      return result;
    },

    // ==================================================================
    //  R05 & C04 生涯集合与外观/音乐盒 API
    // ==================================================================
    getCareerCollection() {
      const achievements = CATALOG.map((item) => ({
        id: item.id,
        name: item.name,
        en: item.en,
        category: item.category,
        tier: item.tier,
        color: item.color,
        desc: item.desc,
        ruleText: item.ruleText,
        count: careerStore.counts[item.id] || 0,
        unlocked: (careerStore.counts[item.id] || 0) > 0,
        unlockedAt: careerStore.unlockedAt[item.id] || null,
      }));
      const dogtags = Object.keys(KILL_BADGES).map((key) => {
        const b = KILL_BADGES[key];
        return {
          key: b.key,
          label: b.label,
          short: b.short,
          color: b.color,
          iconKey: b.iconKey,
          svg: b.svg,
          count: careerStore.dogtagCounts[key] || 0,
        };
      });
      return {
        v: 1,
        ownerUserId: careerStore.ownerUserId,
        counts: Object.assign({}, careerStore.counts),
        unlockedAt: Object.assign({}, careerStore.unlockedAt),
        dogtagCounts: Object.assign({}, careerStore.dogtagCounts),
        achievements,
        dogtags,
        unlockedCount: countUnlockedAchievements(),
        totalCount: CATALOG.length,
        dogtagStyle: careerStore.dogtagStyle,
        mvpMusicKit: careerStore.mvpMusicKit,
        mvpMusicMute: careerStore.mvpMusicMute,
        newlyUnlockedThisMatch: this.getNewlyUnlockedThisMatch(),
      };
    },

    exportSyncState() {
      return exportCompactSync();
    },

    mergeCloudState(cloudObj, opts) {
      if (!cloudObj || typeof cloudObj !== 'object') return this.getCareerCollection();
      const o = opts || {};
      if (typeof o.ownerUserId === 'string') {
        if (careerStore.ownerUserId && o.ownerUserId && careerStore.ownerUserId !== o.ownerUserId) {
          // 切换账号时清理上一账号本地缓存，避免串号
          careerStore = defaultStore();
          careerStore.migratedLegacy = true;
        }
        careerStore.ownerUserId = o.ownerUserId;
      }
      mergeStoreMonotonic(cloudObj, Boolean(o.preferCloudCosmetics));
      return this.getCareerCollection();
    },

    resetForLogout() {
      _loadoutOverride = null;
      if (careerStore.ownerUserId) {
        careerStore = defaultStore();
        careerStore.migratedLegacy = true;
        persistStore();
      }
    },

    reloadFromStorage() {
      loadStore();
      return this.getCareerCollection();
    },

    // V3 #16 (C06): 非破坏性临时装备预设覆写（仅影响有效读取，绝不篡改全局默认配置或触发 Settings.save）
    setLoadoutOverride(overrideOrNull) {
      if (!overrideOrNull || typeof overrideOrNull !== 'object') {
        _loadoutOverride = null;
        return null;
      }
      const next = {};
      if (typeof overrideOrNull.dogtagStyle === 'string' && overrideOrNull.dogtagStyle.trim()) {
        const dtId = overrideOrNull.dogtagStyle.trim().toLowerCase();
        next.dogtagStyle = (DOGTAG_STYLE_MAP[dtId] && isCosmeticUnlocked('dogtag', dtId)) ? dtId : 'tactical_steel';
      }
      if (typeof overrideOrNull.mvpMusicKit === 'string' && overrideOrNull.mvpMusicKit.trim()) {
        const mkId = overrideOrNull.mvpMusicKit.trim().toLowerCase();
        next.mvpMusicKit = (MVP_MUSIC_KIT_MAP[mkId] && isCosmeticUnlocked('music', mkId)) ? mkId : 'default_sandstorm';
      }
      if (!next.dogtagStyle && !next.mvpMusicKit) {
        _loadoutOverride = null;
        return null;
      }
      _loadoutOverride = next;
      return Object.assign({}, _loadoutOverride);
    },

    getLoadoutOverride() {
      return _loadoutOverride ? Object.assign({}, _loadoutOverride) : null;
    },

    clearLoadoutOverride() {
      return this.setLoadoutOverride(null);
    },

    getPersistentDogtagStyle() {
      return DOGTAG_STYLE_MAP[careerStore.dogtagStyle] ? careerStore.dogtagStyle : 'tactical_steel';
    },

    getPersistentMvpMusicKit() {
      return MVP_MUSIC_KIT_MAP[careerStore.mvpMusicKit] ? careerStore.mvpMusicKit : 'default_sandstorm';
    },

    getDogtagStyles() {
      return DOGTAG_STYLES.map((s) => Object.assign({}, s, {
        unlocked: isCosmeticUnlocked('dogtag', s.id),
        equipped: careerStore.dogtagStyle === s.id,
      }));
    },

    getDogtagStyle(id) {
      if (id !== undefined && id !== null && id !== '') {
        return DOGTAG_STYLE_MAP[id] || DOGTAG_STYLES[0];
      }
      return DOGTAG_STYLE_MAP[resolveEffectiveDogtagId()] || DOGTAG_STYLES[0];
    },

    getMvpMusicKits() {
      return MVP_MUSIC_KITS.map((k) => Object.assign({}, k, {
        unlocked: isCosmeticUnlocked('music', k.id),
        equipped: careerStore.mvpMusicKit === k.id,
      }));
    },

    getMvpMusicKit(id) {
      if (id !== undefined && id !== null && id !== '') {
        return MVP_MUSIC_KIT_MAP[id] || MVP_MUSIC_KITS[0];
      }
      return MVP_MUSIC_KIT_MAP[resolveEffectiveMvpMusicKitId()] || MVP_MUSIC_KITS[0];
    },

    isCosmeticUnlocked,

    getEquippedDogtagStyle() {
      return resolveEffectiveDogtagId();
    },

    setEquippedDogtagStyle(id, opts) {
      if (!DOGTAG_STYLE_MAP[id]) return false;
      if (!(opts && opts.force) && !isCosmeticUnlocked('dogtag', id, opts)) return false;
      careerStore.dogtagStyle = id;
      persistStore();
      if (typeof Settings !== 'undefined' && typeof Settings.save === 'function') Settings.save();
      return true;
    },

    getEquippedMvpMusicKit() {
      return resolveEffectiveMvpMusicKitId();
    },

    setEquippedMvpMusicKit(id, opts) {
      if (!MVP_MUSIC_KIT_MAP[id]) return false;
      if (!(opts && opts.force) && !isCosmeticUnlocked('music', id, opts)) return false;
      careerStore.mvpMusicKit = id;
      persistStore();
      if (typeof Settings !== 'undefined' && typeof Settings.save === 'function') Settings.save();
      return true;
    },

    isMvpMusicMuted() {
      if (typeof Settings !== 'undefined' && Settings.data && typeof Settings.data.mvpMusicMute === 'boolean') {
        return Settings.data.mvpMusicMute;
      }
      return Boolean(careerStore.mvpMusicMute);
    },

    setMvpMusicMuted(muted) {
      careerStore.mvpMusicMute = Boolean(muted);
      persistStore();
      if (typeof Settings !== 'undefined' && typeof Settings.save === 'function') Settings.save();
      return careerStore.mvpMusicMute;
    },
  };

  if (typeof window !== 'undefined') window.AchievementsV9 = AchievementsV9;
  if (typeof globalThis !== 'undefined') globalThis.AchievementsV9 = AchievementsV9;
})();
