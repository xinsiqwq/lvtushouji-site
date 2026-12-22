'use strict';
// ======================================================================
//  contracts.js —— SANDSTORM v5.0 每日/每周战术悬赏合约、单武器熟练度阶位
//                  与荣耀涂装/挂件解锁引擎
// ======================================================================
const Contracts = (() => {
  const STORAGE_KEY = 'sandstorm_contracts_v5';

  const OPTICAL_WEAPONS = new Set([
    'aug', 'sg553', 'p90', 'vector', 'ssg08', 'awp', 'scar20', 'barrett',
  ]);
  const HEAVY_WEAPONS = new Set([
    'm249', 'negev', 'aa12', 'nova', 'xm1014', 'barrett',
  ]);
  const MELEE_WEAPONS = new Set([
    'knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk', 'zombie_claws',
  ]);

  const MASTERY_TIERS = [
    { id: 'none',   label: '新兵',   min: 0,   color: '#94a3b8' },
    { id: 'bronze', label: '铜阶',   min: 15,  color: '#cd7f32' },
    { id: 'silver', label: '银阶',   min: 50,  color: '#cbd5e1' },
    { id: 'gold',   label: '金阶',   min: 150, color: '#f59e0b' },
    { id: 'master', label: '大师阶', min: 300, color: '#f43f5e' },
  ];

  const DAILY_POOL = [
    {
      tpl: 'd_ads_hs',
      title: '光学精准猎手',
      desc: '使用任意光学开镜武器完成 6 次开镜爆头击杀',
      metric: 'ads_hs',
      target: 6,
      xp: 320,
      badge: 'ADS',
    },
    {
      tpl: 'd_he_dmg',
      title: '爆破艺术家',
      desc: '使用高爆手雷 (HE) 累计造成 350 点伤害',
      metric: 'he_dmg',
      target: 350,
      xp: 300,
      badge: 'HE',
    },
    {
      tpl: 'd_zombie_act',
      title: '生化前线防线',
      desc: '在异变生化模式中完成 4 次击杀或感染目标',
      metric: 'zombie_kills',
      target: 4,
      xp: 340,
      badge: 'BIO',
    },
    {
      tpl: 'd_parkour_clear',
      title: '星环极速试炼',
      desc: '在身法跑酷模式中完成 1 次完整赛道通关',
      metric: 'parkour_clear',
      target: 1,
      xp: 360,
      badge: 'KZ',
    },
    {
      tpl: 'd_melee_kills',
      title: '冷兵器大师',
      desc: '使用任意近战武器（含刀锋竞技场）击杀 8 名敌人',
      metric: 'melee_kills',
      target: 8,
      xp: 320,
      badge: 'BLADE',
    },
    {
      tpl: 'd_heavy_kills',
      title: '重火力压制',
      desc: '使用机枪、霰弹枪或巴雷特完成 12 次击杀',
      metric: 'heavy_kills',
      target: 12,
      xp: 310,
      badge: 'HEAVY',
    },
    {
      tpl: 'd_headshots',
      title: '精准点射',
      desc: '任意模式累计完成 10 次爆头击杀',
      metric: 'headshots',
      target: 10,
      xp: 280,
      badge: 'HS',
    },
    {
      tpl: 'd_kills',
      title: '战地清道夫',
      desc: '任意对战模式累计击杀 25 名目标',
      metric: 'kills',
      target: 25,
      xp: 260,
      badge: 'OPS',
    },
  ];

  const WEEKLY_POOL = [
    {
      tpl: 'w_ads_hs',
      title: '光学镜神枪手',
      desc: '使用光学步枪/微冲/狙击枪开镜爆头击杀 25 次',
      metric: 'ads_hs',
      target: 25,
      xp: 950,
      rewardItem: { type: 'skins', id: 'singularity', name: '星穹奇点' },
      badge: 'WEEKLY',
    },
    {
      tpl: 'w_he_dmg',
      title: '高爆毁灭专家',
      desc: '高爆手雷累计造成 1200 点有效伤害',
      metric: 'he_dmg',
      target: 1200,
      xp: 900,
      rewardItem: { type: 'skins', id: 'magma', name: '黑曜熔岩' },
      badge: 'WEEKLY',
    },
    {
      tpl: 'w_zombie_master',
      title: '异变生化清剿者',
      desc: '在异变生化模式中累计击杀/感染 15 次或赢得 2 场对局',
      metric: 'zombie_score',
      target: 15,
      xp: 1000,
      rewardItem: { type: 'skins', id: 'biovenom', name: '异变毒液' },
      badge: 'WEEKLY',
    },
    {
      tpl: 'w_parkour_runs',
      title: '星环身法传说',
      desc: '完成 3 次身法跑酷完整通关（任意赛道）',
      metric: 'parkour_clear',
      target: 3,
      xp: 920,
      rewardItem: { type: 'skins', id: 'singularity', name: '星穹奇点' },
      badge: 'WEEKLY',
    },
    {
      tpl: 'w_total_kills',
      title: '沙暴老兵',
      desc: '本周任意模式累计完成 120 次击杀',
      metric: 'kills',
      target: 120,
      xp: 850,
      badge: 'WEEKLY',
    },
    {
      tpl: 'w_wins',
      title: '常胜指挥官',
      desc: '本周赢得 5 场任意对战模式胜利',
      metric: 'wins',
      target: 5,
      xp: 880,
      rewardItem: { type: 'charms', id: 'charm_virus', name: '生化病毒瓶' },
      badge: 'WEEKLY',
    },
  ];

  const HONOR_ROADMAP = [
    {
      id: 'biovenom',
      type: 'skins',
      name: '异变毒液',
      desc: '在异变生化模式中累计 12 次击杀/感染，或完成生化周常合约',
      statKey: 'zombieTotal',
      target: 12,
    },
    {
      id: 'magma',
      type: 'skins',
      name: '黑曜熔岩',
      desc: '高爆手雷累计造成 1000 点伤害，或任意武器晋升至金阶 (150 杀)',
      statKey: 'heDamageTotal',
      target: 1000,
    },
    {
      id: 'singularity',
      type: 'skins',
      name: '星穹奇点',
      desc: '完成 1 次星环身法圣殿通关，或任意武器晋升至大师阶 (300 杀)',
      statKey: 'parkourClears',
      target: 1,
    },
    {
      id: 'charm_virus',
      type: 'charms',
      name: '生化病毒瓶挂件',
      desc: '在异变生化模式中赢得 1 局或累计 5 次击杀/感染',
      statKey: 'zombieTotal',
      target: 5,
    },
  ];

  const listeners = [];
  let state = null;

  function hashStr(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function utcDateKey(d = new Date()) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function utcWeekKey(d = new Date()) {
    const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
    return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  function pickDeterministic(pool, count, seedStr, prefix) {
    const rng = mulberry32(hashStr(seedStr));
    const copy = pool.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy.slice(0, count).map((item, idx) => ({
      id: `${prefix}:${seedStr}:${item.tpl}:${idx}`,
      tpl: item.tpl,
      period: prefix === 'D' ? 'daily' : 'weekly',
      title: item.title,
      desc: item.desc,
      metric: item.metric,
      target: item.target,
      progress: 0,
      xp: item.xp,
      badge: item.badge || (prefix === 'D' ? 'DAILY' : 'WEEKLY'),
      rewardItem: item.rewardItem ? Object.assign({}, item.rewardItem) : null,
      completed: false,
      claimed: false,
    }));
  }

  function defaultState() {
    const dKey = utcDateKey();
    const wKey = utcWeekKey();
    return {
      dailyKey: dKey,
      weeklyKey: wKey,
      daily: pickDeterministic(DAILY_POOL, 3, 'sandstorm-d-' + dKey, 'D'),
      weekly: pickDeterministic(WEEKLY_POOL, 3, 'sandstorm-w-' + wKey, 'W'),
      bonusXp: 0,
      lifetime: {
        heDamageTotal: 0,
        zombieTotal: 0,
        zombieWins: 0,
        parkourClears: 0,
        adsHeadshots: 0,
        breakablesShattered: 0,
      },
      unlockedHonors: {
        skins: [],
        charms: [],
        honors: [],
      },
    };
  }

  function mergeUnlockedIntoSettings(type, id) {
    if (typeof Settings === 'undefined' || !Settings.data) return;
    if (!Settings.data.unlockedItems || typeof Settings.data.unlockedItems !== 'object') {
      Settings.data.unlockedItems = { skins: [], charms: [], honors: [] };
    }
    const bucket = Settings.data.unlockedItems[type];
    if (Array.isArray(bucket)) {
      if (!bucket.includes(id)) {
        bucket.push(id);
        if (typeof Settings.save === 'function') Settings.save();
      }
    } else {
      Settings.data.unlockedItems[type] = [id];
      if (typeof Settings.save === 'function') Settings.save();
    }
  }

  function ensureLoaded() {
    const dKey = utcDateKey();
    const wKey = utcWeekKey();
    if (!state) {
      let parsed = null;
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) parsed = JSON.parse(raw);
      } catch (e) { /* ignore */ }
      if (!parsed && typeof Settings !== 'undefined' && Settings.data && Settings.data.contracts && typeof Settings.data.contracts === 'object') {
        parsed = Settings.data.contracts;
      }
      state = defaultState();
      if (parsed && typeof parsed === 'object') {
        if (parsed.dailyKey === dKey && Array.isArray(parsed.daily) && parsed.daily.length === 3) {
          state.daily = parsed.daily;
        }
        if (parsed.weeklyKey === wKey && Array.isArray(parsed.weekly) && parsed.weekly.length === 3) {
          state.weekly = parsed.weekly;
        }
        if (typeof parsed.bonusXp === 'number' && Number.isFinite(parsed.bonusXp)) {
          state.bonusXp = Math.max(0, Math.floor(parsed.bonusXp));
        }
        if (parsed.lifetime && typeof parsed.lifetime === 'object') {
          Object.assign(state.lifetime, parsed.lifetime);
        }
        if (parsed.unlockedHonors && typeof parsed.unlockedHonors === 'object') {
          for (const k of ['skins', 'charms', 'honors']) {
            if (Array.isArray(parsed.unlockedHonors[k])) {
              state.unlockedHonors[k] = Array.from(new Set(parsed.unlockedHonors[k].filter((x) => typeof x === 'string')));
            }
          }
        }
      }
    } else {
      let rotated = false;
      if (state.dailyKey !== dKey) {
        state.dailyKey = dKey;
        state.daily = pickDeterministic(DAILY_POOL, 3, 'sandstorm-d-' + dKey, 'D');
        rotated = true;
      }
      if (state.weeklyKey !== wKey) {
        state.weeklyKey = wKey;
        state.weekly = pickDeterministic(WEEKLY_POOL, 3, 'sandstorm-w-' + wKey, 'W');
        rotated = true;
      }
      if (rotated) saveState();
    }
    return state;
  }

  function saveState() {
    if (!state) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) { /* ignore */ }
    if (typeof Settings !== 'undefined' && Settings.data) {
      Settings.data.contracts = {
        dailyKey: state.dailyKey,
        weeklyKey: state.weeklyKey,
        daily: state.daily,
        weekly: state.weekly,
        bonusXp: state.bonusXp,
        lifetime: state.lifetime,
        unlockedHonors: state.unlockedHonors,
      };
    }
    emitChange();
  }

  function emitChange() {
    const snap = api.getSummary();
    for (const fn of listeners) {
      try { fn(snap); } catch (e) { /* ignore */ }
    }
  }

  function unlockHonor(type, id, reason) {
    const st = ensureLoaded();
    if (!st.unlockedHonors[type]) st.unlockedHonors[type] = [];
    if (st.unlockedHonors[type].includes(id)) return false;
    st.unlockedHonors[type].push(id);
    mergeUnlockedIntoSettings(type, id);
    saveState();
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.emitMedal) {
      KillcamMVP.emitMedal('honor_unlock', '荣耀外观解锁', reason || id, '#f59e0b');
    } else if (typeof HUD !== 'undefined' && HUD.center) {
      HUD.center('荣耀外观解锁', 'win-ct', 2.6, reason || id);
    }
    return true;
  }

  function checkHonorMilestones() {
    const st = ensureLoaded();
    const lt = st.lifetime;
    if (lt.zombieTotal >= 12) unlockHonor('skins', 'biovenom', '已解锁动态皮肤：异变毒液');
    if (lt.zombieTotal >= 5 || lt.zombieWins >= 1) unlockHonor('charms', 'charm_virus', '已解锁挂件：生化病毒瓶');
    if (lt.heDamageTotal >= 1000) unlockHonor('skins', 'magma', '已解锁动态皮肤：黑曜熔岩');
    if (lt.parkourClears >= 1) unlockHonor('skins', 'singularity', '已解锁动态皮肤：星穹奇点');

    // 检查单武器金阶/大师阶
    const wids = typeof WEAPONS !== 'undefined' ? Object.keys(WEAPONS) : [];
    for (let i = 0; i < wids.length; i++) {
      const m = api.getMastery(wids[i]);
      if (m.tier === 'gold' || m.tier === 'master') {
        unlockHonor('skins', 'magma', `${wids[i].toUpperCase()} 达到金阶 · 解锁黑曜熔岩`);
      }
      if (m.tier === 'master') {
        unlockHonor('honors', 'master_' + wids[i], `${m.weaponName} 大师徽标`);
        unlockHonor('skins', 'singularity', `${m.weaponName} 达成大师阶 · 解锁星穹奇点`);
      }
    }
  }

  function advanceMetric(metric, delta) {
    if (!delta || delta <= 0) return;
    const st = ensureLoaded();
    let changed = false;
    const all = st.daily.concat(st.weekly);
    for (let i = 0; i < all.length; i++) {
      const c = all[i];
      if (c.metric !== metric || c.completed) continue;
      c.progress = Math.min(c.target, Math.round((c.progress + delta) * 100) / 100);
      changed = true;
      if (c.progress >= c.target) {
        c.completed = true;
        if (c.rewardItem && c.rewardItem.type && c.rewardItem.id) {
          unlockHonor(c.rewardItem.type, c.rewardItem.id, `完成悬赏「${c.title}」解锁 ${c.rewardItem.name || c.rewardItem.id}`);
        }
        if (typeof Sound !== 'undefined' && Sound.play) {
          try { Sound.play('challenge_done', { vol: 0.55 }); } catch (e) { /* ignore */ }
        }
        if (typeof KillcamMVP !== 'undefined' && KillcamMVP.emitMedal) {
          KillcamMVP.emitMedal('contract_done', `悬赏达成 · ${c.title}`, `+${c.xp} 军衔 XP`, '#38bdf8');
        }
      }
    }
    if (changed) saveState();
  }

  function readWeaponKills(wid) {
    if (!wid) return 0;
    let best = 0;
    if (typeof StatTrak !== 'undefined' && typeof StatTrak.get === 'function') {
      best = Math.max(best, StatTrak.get(wid) || 0);
    }
    try {
      const raw = localStorage.getItem('sandstorm_career_v1');
      if (raw) {
        const c = JSON.parse(raw);
        if (c && c.weapons && typeof c.weapons[wid] === 'number') {
          best = Math.max(best, Math.floor(c.weapons[wid]));
        }
      }
    } catch (e) { /* ignore */ }
    if (typeof SandstormAccount !== 'undefined' && SandstormAccount.profile && SandstormAccount.profile.careerTotal) {
      const cw = SandstormAccount.profile.careerTotal.weapons;
      if (cw && typeof cw[wid] === 'number') {
        best = Math.max(best, Math.floor(cw[wid]));
      }
    }
    return best;
  }

  function isTrainingExcluded(evt) {
    if (!evt || typeof evt !== 'object') return false;
    if (evt.isTestFire || evt.isTraining || evt.isRetakeTraining) return true;
    const mid = String(evt.modeId || (evt.game && evt.game.mode && evt.game.mode.id) || '').toLowerCase();
    if (mid === 'range' || mid === 'training' || mid === 'practice' || mid === 'retake_training') return true;
    if (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function') {
      if (evt.game) {
        if (window.RetakeEditor.shouldExcludeFromFormalStats(evt.game)) return true;
      } else if (mid === 'retake' && window.RetakeEditor.shouldExcludeFromFormalStats('retake')) {
        return true;
      }
    }
    return false;
  }

  const api = {
    MASTERY_TIERS,
    HONOR_ROADMAP,

    init() {
      ensureLoaded();
      return this.getSummary();
    },

    onChange(fn) {
      if (typeof fn === 'function') listeners.push(fn);
    },

    onKill(evt) {
      if (!evt || typeof evt !== 'object') return;
      if (isTrainingExcluded(evt)) return;
      const st = ensureLoaded();
      const wid = evt.weaponId || '';
      const isHs = !!evt.hs;
      const isScoped = !!(evt.scoped || evt.ads);
      const isMelee = !!evt.isMelee || MELEE_WEAPONS.has(wid);

      advanceMetric('kills', 1);
      if (isHs) advanceMetric('headshots', 1);
      if (isHs && isScoped && OPTICAL_WEAPONS.has(wid)) {
        st.lifetime.adsHeadshots = (st.lifetime.adsHeadshots || 0) + 1;
        advanceMetric('ads_hs', 1);
      }
      if (isMelee) advanceMetric('melee_kills', 1);
      if (HEAVY_WEAPONS.has(wid)) advanceMetric('heavy_kills', 1);
      if (evt.modeId === 'zombie' || evt.isZombieMode) {
        st.lifetime.zombieTotal = (st.lifetime.zombieTotal || 0) + 1;
        advanceMetric('zombie_kills', 1);
        advanceMetric('zombie_score', 1);
      }
      checkHonorMilestones();
      saveState();
    },

    onDamage(evt) {
      if (!evt || typeof evt !== 'object') return;
      if (isTrainingExcluded(evt)) return;
      const dmg = Math.max(0, Number(evt.dmg) || 0);
      if (dmg <= 0) return;
      const st = ensureLoaded();
      if (evt.isHE || evt.weaponId === 'he') {
        st.lifetime.heDamageTotal = (st.lifetime.heDamageTotal || 0) + Math.round(dmg);
        advanceMetric('he_dmg', Math.round(dmg));
        checkHonorMilestones();
        saveState();
      }
    },

    onModeFinish(evt) {
      if (!evt || typeof evt !== 'object') return;
      if (isTrainingExcluded(evt)) return;
      const st = ensureLoaded();
      if (evt.won) {
        advanceMetric('wins', 1);
        if (evt.modeId === 'zombie') {
          st.lifetime.zombieWins = (st.lifetime.zombieWins || 0) + 1;
          advanceMetric('zombie_score', 5);
        }
      }
      checkHonorMilestones();
      saveState();
    },

    onParkourClear(evt) {
      if (!evt || typeof evt !== 'object') return;
      const st = ensureLoaded();
      st.lifetime.parkourClears = (st.lifetime.parkourClears || 0) + 1;
      advanceMetric('parkour_clear', 1);
      checkHonorMilestones();
      saveState();
    },

    onBreakableShatter(evt) {
      if (evt && isTrainingExcluded(evt)) return;
      const st = ensureLoaded();
      st.lifetime.breakablesShattered = (st.lifetime.breakablesShattered || 0) + 1;
      saveState();
    },

    claim(contractId) {
      const st = ensureLoaded();
      const all = st.daily.concat(st.weekly);
      const target = all.find((c) => c.id === contractId);
      if (!target || !target.completed || target.claimed) return null;
      target.claimed = true;
      st.bonusXp = (st.bonusXp || 0) + (target.xp || 0);
      if (target.rewardItem && target.rewardItem.type && target.rewardItem.id) {
        unlockHonor(target.rewardItem.type, target.rewardItem.id, target.rewardItem.name || target.rewardItem.id);
      }
      saveState();
      if (typeof Settings !== 'undefined' && typeof Settings.save === 'function') Settings.save();
      if (typeof Sound !== 'undefined' && Sound.play) {
        try { Sound.play('level_up', { vol: 0.5 }); } catch (e) { /* ignore */ }
      }
      return { id: target.id, xp: target.xp, totalBonusXp: st.bonusXp };
    },

    claimAll() {
      const st = ensureLoaded();
      let gained = 0;
      const claimed = [];
      for (const c of st.daily.concat(st.weekly)) {
        if (c.completed && !c.claimed) {
          c.claimed = true;
          gained += c.xp || 0;
          claimed.push(c.id);
          if (c.rewardItem && c.rewardItem.type && c.rewardItem.id) {
            unlockHonor(c.rewardItem.type, c.rewardItem.id, c.rewardItem.name || c.rewardItem.id);
          }
        }
      }
      if (gained > 0) {
        st.bonusXp = (st.bonusXp || 0) + gained;
        saveState();
        if (typeof Settings !== 'undefined' && typeof Settings.save === 'function') Settings.save();
        if (typeof Sound !== 'undefined' && Sound.play) {
          try { Sound.play('level_up', { vol: 0.5 }); } catch (e) { /* ignore */ }
        }
      }
      return { gainedXp: gained, claimed };
    },

    getMastery(weaponId) {
      const kills = readWeaponKills(weaponId);
      const def = typeof WEAPONS !== 'undefined' ? WEAPONS[weaponId] : null;
      let tier = MASTERY_TIERS[0];
      let next = MASTERY_TIERS[1];
      for (let i = MASTERY_TIERS.length - 1; i >= 0; i--) {
        if (kills >= MASTERY_TIERS[i].min) {
          tier = MASTERY_TIERS[i];
          next = MASTERY_TIERS[i + 1] || null;
          break;
        }
      }
      const span = next ? Math.max(1, next.min - tier.min) : 1;
      const pct = next ? Math.min(100, Math.max(0, Math.round(((kills - tier.min) / span) * 100))) : 100;
      return {
        weaponId,
        weaponName: def ? def.name : weaponId,
        kills,
        tier: tier.id,
        tierLabel: tier.label,
        tierColor: tier.color,
        nextTier: next ? next.id : null,
        nextTierLabel: next ? next.label : '满级',
        nextKills: next ? next.min : tier.min,
        progressPct: pct,
        isMaster: tier.id === 'master',
      };
    },

    getAllMasteries(weaponIds) {
      const list = Array.isArray(weaponIds)
        ? weaponIds
        : (typeof ARMORY_WEAPONS !== 'undefined'
          ? ARMORY_WEAPONS
          : (typeof WEAPONS !== 'undefined'
            ? Object.keys(WEAPONS).filter((k) => {
              const d = WEAPONS[k];
              return d && d.type !== 'grenade' && d.type !== 'c4' && k !== 'zombie_claws';
            })
            : []));
      return list.map((id) => this.getMastery(id)).sort((a, b) => b.kills - a.kills);
    },

    isHonorUnlocked(type, id) {
      const st = ensureLoaded();
      return !!(st.unlockedHonors[type] && st.unlockedHonors[type].includes(id));
    },

    unlockHonor,

    getDaily() { return ensureLoaded().daily.map((c) => Object.assign({}, c)); },
    getWeekly() { return ensureLoaded().weekly.map((c) => Object.assign({}, c)); },

    getSummary() {
      const st = ensureLoaded();
      const all = st.daily.concat(st.weekly);
      const completedCount = all.filter((c) => c.completed).length;
      const unclaimedCount = all.filter((c) => c.completed && !c.claimed).length;
      const masteries = this.getAllMasteries();
      const masteryCount = { bronze: 0, silver: 0, gold: 0, master: 0 };
      for (const m of masteries) {
        if (m.tier === 'master') { masteryCount.master++; masteryCount.gold++; masteryCount.silver++; masteryCount.bronze++; }
        else if (m.tier === 'gold') { masteryCount.gold++; masteryCount.silver++; masteryCount.bronze++; }
        else if (m.tier === 'silver') { masteryCount.silver++; masteryCount.bronze++; }
        else if (m.tier === 'bronze') { masteryCount.bronze++; }
      }
      const honorRoadmap = HONOR_ROADMAP.map((h) => {
        const cur = (st.lifetime && st.lifetime[h.statKey]) || 0;
        const unlocked = this.isHonorUnlocked(h.type, h.id) ||
          (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.isItemUnlocked === 'function' && SandstormAccount.isItemUnlocked(h.type, h.id));
        return Object.assign({}, h, {
          current: Math.min(h.target, cur),
          progressPct: unlocked ? 100 : Math.min(100, Math.round((cur / Math.max(1, h.target)) * 100)),
          unlocked: !!unlocked,
        });
      });
      return {
        dailyKey: st.dailyKey,
        weeklyKey: st.weeklyKey,
        daily: st.daily.map((c) => Object.assign({}, c)),
        weekly: st.weekly.map((c) => Object.assign({}, c)),
        bonusXp: st.bonusXp || 0,
        completedCount,
        totalCount: all.length,
        unclaimedCount,
        masteryCount,
        masteries,
        honorRoadmap,
        lifetime: Object.assign({}, st.lifetime),
        unlockedHonors: {
          skins: st.unlockedHonors.skins.slice(),
          charms: st.unlockedHonors.charms.slice(),
          honors: st.unlockedHonors.honors.slice(),
        },
      };
    },
  };

  return api;
})();
