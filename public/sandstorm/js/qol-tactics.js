'use strict';
// ======================================================================
//  qol-tactics.js —— Post-V8 Batch 2 实战操作与战术反馈核心模块 (Q01-Q05)
//    · Q01: 路过捡枪偏好（always_equip / primary_only / keep_current）
//    · Q02: 与 ModeComp 共享精确结算公式的下回合经济预估器
//    · Q03: 队友地面枪械标点校验、格式化与生命周期管理
//    · Q04: 机器人无线电指令生命周期回报与多人去重限流
//    · Q05: 拾取成功确认事件归一化与幂等去重
// ======================================================================
const QolTactics = (() => {
  // ---------------- Q01：路过拾取偏好 ----------------
  const PICKUP_MODES = ['always_equip', 'primary_only', 'keep_current'];
  const PRIMARY_WEAPON_TYPES = new Set(['rifle', 'smg', 'sniper', 'shotgun', 'lmg']);

  function normPickupMode(mode) {
    if (mode === 'primary_only' || mode === 'keep_current' || mode === 'always_equip') return mode;
    return 'always_equip';
  }

  function getLocalPickupMode() {
    if (typeof Settings !== 'undefined' && Settings && Settings.data) {
      return normPickupMode(Settings.data.pickupEquipMode);
    }
    return 'always_equip';
  }

  function isPrimaryWeaponDef(def) {
    if (!def || typeof def !== 'object') return false;
    if (def.slot === 1) return true;
    return typeof def.type === 'string' && PRIMARY_WEAPON_TYPES.has(def.type);
  }

  function shouldAutoEquip(opts) {
    if (!opts || typeof opts !== 'object') return true;
    // 主动按 E 键拾取/换枪一律立即装备，不受路过偏好影响
    if (opts.manual) return true;
    const mode = normPickupMode(opts.mode);
    if (mode === 'always_equip') return true;
    if (mode === 'keep_current') return false;
    // primary_only：仅当捡起主武器放入原本为空的主武器槽时自动切出
    const slot = opts.slot || (isPrimaryWeaponDef(opts.def) ? 'primary' : 'secondary');
    if (slot !== 'primary') return false;
    if (opts.hadPrimary) return false;
    if (opts.def && !isPrimaryWeaponDef(opts.def)) return false;
    return true;
  }

  // ---------------- Q02：下回合经济预估器（与 ModeComp 严格共享公式） ----------------
  const MONEY_CAP = 16000;
  const WIN_ELIM_BONUS = 3250;
  const WIN_OBJ_BONUS = 3500;
  const LOSS_BASE = 1400;
  const LOSS_STEP = 500;
  const LOSS_MAX = 3400;
  const LOSS_STREAK_MAX = 4;
  const PLANT_LOSS_BONUS = 800;

  function clampMoney(v, cap = MONEY_CAP) {
    const hi = Number.isFinite(Number(cap)) && Number(cap) > 0 ? Math.round(Number(cap)) : MONEY_CAP;
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(hi, Math.round(n)));
  }

  function calcLossPay(lossStreak) {
    const s = Math.max(0, Math.min(LOSS_STREAK_MAX, Math.floor(Number(lossStreak) || 0)));
    return Math.min(LOSS_MAX, LOSS_BASE + LOSS_STEP * s);
  }

  function calcWinBonus(reason) {
    return (reason === 'bomb' || reason === 'defuse') ? WIN_OBJ_BONUS : WIN_ELIM_BONUS;
  }

  // 与 ModeComp.endRound 共享的权威单回合结算算法
  function settleRoundEconomy(params) {
    const p = params && typeof params === 'object' ? params : {};
    const winner = p.winner === 'T' ? 'T' : 'CT';
    const loser = winner === 'CT' ? 'T' : 'CT';
    const reason = p.reason || 'elim';
    const bombPlanted = !!p.bombPlanted;
    const cap = Number.isFinite(Number(p.moneyCap)) && Number(p.moneyCap) > 0 ? Math.round(Number(p.moneyCap)) : MONEY_CAP;
    const lsIn = p.lossStreak && typeof p.lossStreak === 'object' ? p.lossStreak : { CT: 0, T: 0 };
    const prevWinnerStreak = Math.max(0, Math.min(LOSS_STREAK_MAX, Math.floor(Number(lsIn[winner]) || 0)));
    const prevLoserStreak = Math.max(0, Math.min(LOSS_STREAK_MAX, Math.floor(Number(lsIn[loser]) || 0)));
    const winBonus = calcWinBonus(reason);
    const lossPay = calcLossPay(prevLoserStreak);
    const nextLossStreak = {
      CT: winner === 'CT' ? Math.max(0, prevWinnerStreak - 1) : Math.min(LOSS_STREAK_MAX, prevLoserStreak + 1),
      T: winner === 'T' ? Math.max(0, prevWinnerStreak - 1) : Math.min(LOSS_STREAK_MAX, prevLoserStreak + 1),
    };

    const deltaFor = (actorTeam, alive) => {
      if (actorTeam === winner) return winBonus;
      // 超时（time）且输方（T）存活：本局保枪无战败补贴（$0）
      if (reason === 'time' && alive) return 0;
      const plantExtra = (actorTeam === 'T' && bombPlanted) ? PLANT_LOSS_BONUS : 0;
      return lossPay + plantExtra;
    };

    const nextMoneyFor = (curMoney, actorTeam, alive) => clampMoney((Number(curMoney) || 0) + deltaFor(actorTeam, alive), cap);

    return {
      winner,
      loser,
      reason,
      winBonus,
      lossPay,
      plantBonus: bombPlanted ? PLANT_LOSS_BONUS : 0,
      nextLossStreak,
      deltaFor,
      nextMoneyFor,
    };
  }

  function extractEconomyState(source) {
    if (!source || typeof source !== 'object') {
      return {
        money: 800,
        team: 'CT',
        lossStreak: 0,
        round: 1,
        half: 8,
        halftimeSwap: true,
        halftimeDone: false,
        startMoney: 800,
        bombPlanted: false,
        infiniteMoney: false,
        sameLoadout: false,
        roundPurchases: [],
        moneyCap: MONEY_CAP,
        canRefund: false,
      };
    }
    // 支持直接传入 Game 实例（具备 mode 与 player）
    if (source.mode && source.player) {
      const g = source;
      const md = g.mode;
      const P = g.player;
      const team = P.team === 'T' ? 'T' : 'CT';
      const lsMap = md.lossStreak || { CT: 0, T: 0 };
      const rawLS = Array.isArray(lsMap)
        ? (team === 'CT' ? lsMap[0] : lsMap[1])
        : (lsMap[team] != null ? lsMap[team] : 0);
      const startMoney = typeof g.getStartMoney === 'function'
        ? g.getStartMoney()
        : clampMoney(g.opts && g.opts.startMoney != null ? g.opts.startMoney : 800);
      const wantHalfSwap = (g.opts && g.opts.halftimeSwap !== undefined) ? !!g.opts.halftimeSwap : true;
      const rtwRaw = md.toWin != null ? Number(md.toWin) : (g.opts && g.opts.roundsToWin != null ? Number(g.opts.roundsToWin) : 9);
      const toWin = Number.isFinite(rtwRaw) && rtwRaw >= 1 ? Math.round(rtwRaw) : 9;
      const half = Number.isFinite(Number(md.half)) && Number(md.half) >= 1 ? Math.round(Number(md.half)) : Math.max(1, toWin - 1);
      const purchases = Array.isArray(P.roundPurchases) ? P.roundPurchases : [];
      const canBuyNow = !!(md.canBuy && md.canBuy(P));
      return {
        money: clampMoney(P.money),
        team,
        lossStreak: Math.max(0, Math.min(LOSS_STREAK_MAX, Math.floor(Number(rawLS) || 0))),
        round: Math.max(0, Math.floor(Number(md.round) || 0)),
        half,
        halftimeSwap: wantHalfSwap,
        halftimeDone: !!md._halftimeDone,
        startMoney,
        bombPlanted: !!(md.bomb && md.bomb.planted),
        infiniteMoney: !!md.infiniteMoney,
        sameLoadout: !!(md.sameLoadout || (g.opts && g.opts.sameLoadout)),
        roundPurchases: purchases,
        moneyCap: MONEY_CAP,
        canRefund: canBuyNow && purchases.length > 0,
      };
    }
    const team = source.team === 'T' ? 'T' : 'CT';
    let ls = 0;
    if (typeof source.lossStreak === 'number') ls = source.lossStreak;
    else if (source.lossStreak && typeof source.lossStreak === 'object') {
      ls = source.lossStreak[team] != null ? source.lossStreak[team] : 0;
    }
    const purchases = Array.isArray(source.roundPurchases) ? source.roundPurchases : [];
    const cap = Number.isFinite(Number(source.moneyCap)) && Number(source.moneyCap) > 0 ? Math.round(Number(source.moneyCap)) : MONEY_CAP;
    return {
      money: clampMoney(source.money != null ? source.money : 800, cap),
      team,
      lossStreak: Math.max(0, Math.min(LOSS_STREAK_MAX, Math.floor(Number(ls) || 0))),
      round: Math.max(0, Math.floor(Number(source.round) || 1)),
      half: Math.max(1, Math.floor(Number(source.half) || 8)),
      halftimeSwap: source.halftimeSwap !== undefined ? !!source.halftimeSwap : true,
      halftimeDone: !!source.halftimeDone,
      startMoney: clampMoney(source.startMoney != null ? source.startMoney : 800, cap),
      bombPlanted: !!source.bombPlanted,
      infiniteMoney: !!source.infiniteMoney,
      sameLoadout: !!source.sameLoadout,
      roundPurchases: purchases,
      moneyCap: cap,
      canRefund: source.canRefund !== undefined ? !!source.canRefund : purchases.length > 0,
    };
  }

  function predictBuyEconomy(stateOrGame, itemCostOrOpts = 0) {
    const st = extractEconomyState(stateOrGame);
    const opts = (itemCostOrOpts && typeof itemCostOrOpts === 'object')
      ? itemCostOrOpts
      : { cost: Number(itemCostOrOpts) || 0 };
    const cap = st.moneyCap;
    const rawCost = Math.max(0, Math.round(Number(opts.cost) || 0));
    const effectiveCost = st.infiniteMoney ? 0 : rawCost;
    const sameLoadoutDisabled = !!st.sameLoadout;
    const currentMoney = clampMoney(st.money, cap);
    const affordable = !sameLoadoutDisabled && (st.infiniteMoney || currentMoney >= effectiveCost);
    const postBuyMoney = st.infiniteMoney
      ? currentMoney
      : Math.max(0, currentMoney - (affordable ? effectiveCost : 0));
    const projectedBalance = st.infiniteMoney
      ? currentMoney
      : Math.max(0, currentMoney - effectiveCost);

    // 退款预览：支持指定 refundAmount 或自动读取本回合购买栈末项
    const lastPurchase = st.roundPurchases.length ? st.roundPurchases[st.roundPurchases.length - 1] : null;
    const refundAmount = opts.refundAmount != null
      ? Math.max(0, Math.round(Number(opts.refundAmount) || 0))
      : (lastPurchase ? Math.max(0, Math.round(Number(lastPurchase.price) || 0)) : 0);
    const canRefund = !sameLoadoutDisabled && !st.infiniteMoney && st.canRefund && refundAmount > 0;
    const afterRefundMoney = clampMoney(currentMoney + (canRefund ? refundAmount : 0), cap);

    // 下回合是否触发半场换边经济重置（ModeComp.startRound: round === half 且未换边）
    const isHalftimeNext = !!(st.halftimeSwap && !st.halftimeDone && st.round === st.half);
    const halftimeResetMoney = clampMoney(st.startMoney, cap);

    const lsMap = { CT: st.team === 'CT' ? st.lossStreak : 0, T: st.team === 'T' ? st.lossStreak : 0 };
    const otherTeam = st.team === 'T' ? 'CT' : 'T';
    const winElim = settleRoundEconomy({ winner: st.team, reason: 'elim', lossStreak: lsMap, moneyCap: cap });
    const winObj = settleRoundEconomy({ winner: st.team, reason: st.team === 'T' ? 'bomb' : 'defuse', lossStreak: lsMap, moneyCap: cap });
    const loseNoPlant = settleRoundEconomy({ winner: otherTeam, reason: 'elim', bombPlanted: false, lossStreak: lsMap, moneyCap: cap });
    const loseWithPlant = settleRoundEconomy({ winner: otherTeam, reason: 'defuse', bombPlanted: true, lossStreak: lsMap, moneyCap: cap });
    const loseTimeoutAlive = settleRoundEconomy({ winner: 'CT', reason: 'time', bombPlanted: false, lossStreak: lsMap, moneyCap: cap });

    const baseForNext = projectedBalance;
    const lossBasePay = loseNoPlant.lossPay;
    const plantBonus = st.team === 'T' ? PLANT_LOSS_BONUS : 0;

    let winElimBudget, winObjBudget, lossBudget, lossWithPlantBudget, timeoutSurvivalBudget;
    if (st.infiniteMoney) {
      winElimBudget = winObjBudget = lossBudget = lossWithPlantBudget = timeoutSurvivalBudget = cap;
    } else if (isHalftimeNext) {
      winElimBudget = winObjBudget = lossBudget = lossWithPlantBudget = timeoutSurvivalBudget = halftimeResetMoney;
    } else {
      winElimBudget = winElim.nextMoneyFor(baseForNext, st.team, true);
      winObjBudget = winObj.nextMoneyFor(baseForNext, st.team, true);
      lossBudget = loseNoPlant.nextMoneyFor(baseForNext, st.team, false);
      lossWithPlantBudget = st.team === 'T'
        ? loseWithPlant.nextMoneyFor(baseForNext, 'T', false)
        : lossBudget;
      // 仅 T 方在时间耗尽且存活时触发 $0 战败补贴例外；CT 超时则是获胜方
      timeoutSurvivalBudget = st.team === 'T'
        ? loseTimeoutAlive.nextMoneyFor(baseForNext, 'T', true)
        : winElimBudget;
    }

    return {
      team: st.team,
      currentMoney,
      itemCost: effectiveCost,
      postBuyMoney,
      projectedBalance,
      affordable,
      moneyCap: cap,
      cappedOnWin: !st.infiniteMoney && !isHalftimeNext && (baseForNext + WIN_ELIM_BONUS > cap),
      cappedOnLoss: !st.infiniteMoney && !isHalftimeNext && (baseForNext + lossBasePay > cap),
      isHalftimeNext,
      halftimeResetMoney,
      sameLoadoutDisabled,
      infiniteMoney: st.infiniteMoney,
      lossStreak: st.lossStreak,
      nextLossStreak: isHalftimeNext ? 0 : loseNoPlant.nextLossStreak[st.team],
      winElimBonus: WIN_ELIM_BONUS,
      winObjBonus: WIN_OBJ_BONUS,
      winElimBudget,
      winObjBudget,
      lossBasePay,
      lossBudget,
      plantBonus,
      lossWithPlantBudget,
      timeoutSurvivalBudget,
      timeoutSurvivalApplies: st.team === 'T' && !isHalftimeNext && !st.infiniteMoney,
      refundPreview: {
        canRefund,
        refundAmount: canRefund ? refundAmount : 0,
        afterRefundMoney,
        lastItemId: lastPurchase ? lastPurchase.id : null,
      },
    };
  }

  // ---------------- Q03：队友地面枪械标点 ----------------
  const WEAPON_PING_TTL = 10.0;

  function resolveWeaponName(wid) {
    if (typeof wid === 'string' && typeof WEAPONS !== 'undefined' && WEAPONS && Object.prototype.hasOwnProperty.call(WEAPONS, wid) && WEAPONS[wid]) {
      return WEAPONS[wid].name || wid;
    }
    return wid || '未知武器';
  }

  function formatAmmoText(ammoKnown, mag, reserve) {
    if (ammoKnown === true && Number.isSafeInteger(mag) && mag >= 0 && Number.isSafeInteger(reserve) && reserve >= 0) {
      return `${mag}/${reserve}`;
    }
    return '未知';
  }

  function buildWeaponPingData(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const wid = typeof o.wid === 'string' ? o.wid : '';
    const weaponName = o.weaponName || resolveWeaponName(wid);
    const ammoKnown = o.ammoKnown === true && Number.isSafeInteger(o.mag) && o.mag >= 0 && Number.isSafeInteger(o.reserve) && o.reserve >= 0;
    const mag = ammoKnown ? o.mag : null;
    const reserve = ammoKnown ? o.reserve : null;
    const ammoText = formatAmmoText(ammoKnown, mag, reserve);
    const distanceM = Number.isFinite(Number(o.distanceM)) ? Math.max(0, Math.round(Number(o.distanceM))) : null;
    const by = typeof o.by === 'string' && o.by ? o.by : '队友';
    const parts = [weaponName, `弹药:${ammoText}`];
    if (distanceM != null) parts.push(`${distanceM}m`);
    const label = o.label || parts.join(' · ');
    return {
      id: o.id || `wping_${o.dropId != null ? o.dropId : Date.now()}_${Math.floor(Math.random() * 10000)}`,
      kind: 'weapon',
      dropId: Number.isSafeInteger(o.dropId) ? o.dropId : null,
      wid,
      weaponName,
      ammoKnown,
      mag,
      reserve,
      ammoText,
      distanceM,
      pos: o.pos && typeof o.pos.clone === 'function' ? o.pos.clone() : o.pos,
      team: o.team === 'T' ? 'T' : 'CT',
      label,
      danger: false,
      by,
      byPid: Number.isFinite(Number(o.byPid)) ? Number(o.byPid) : 0,
      t: Number.isFinite(Number(o.t)) ? Math.max(0, Number(o.t)) : 0,
      ttl: Number.isFinite(Number(o.ttl)) && Number(o.ttl) > 0 ? Number(o.ttl) : WEAPON_PING_TTL,
    };
  }

  function formatWeaponPing(ping, viewerPos) {
    if (!ping || ping.kind !== 'weapon') return null;
    let dist = ping.distanceM;
    if (viewerPos && ping.pos && Number.isFinite(viewerPos.x) && Number.isFinite(ping.pos.x)) {
      const dx = ping.pos.x - viewerPos.x;
      const dy = (ping.pos.y || 0) - (viewerPos.y || 0);
      const dz = ping.pos.z - viewerPos.z;
      dist = Math.max(0, Math.round(Math.hypot(dx, dy, dz)));
    }
    const ammoText = formatAmmoText(ping.ammoKnown, ping.mag, ping.reserve);
    const weaponName = ping.weaponName || resolveWeaponName(ping.wid);
    const distPart = dist != null ? ` · ${dist}m` : '';
    return {
      isWeapon: true,
      dropId: ping.dropId,
      wid: ping.wid,
      weaponName,
      distanceM: dist,
      ammoKnown: !!ping.ammoKnown,
      mag: ping.ammoKnown ? ping.mag : null,
      reserve: ping.ammoKnown ? ping.reserve : null,
      ammoText,
      requester: ping.by || '队友',
      label: `${weaponName} [${ammoText}]${distPart}`,
    };
  }

  function canViewerSeeWeaponPing(ping, viewerTeam, isSpectator, specTeam) {
    if (!ping || ping.kind !== 'weapon') return true;
    const pingTeam = ping.team;
    if (!pingTeam) return false;
    if (isSpectator) {
      // 观战视角仅在观察同阵营目标时可见，对敌方观战严格不可见
      return !!specTeam && specTeam === pingTeam;
    }
    return !!viewerTeam && viewerTeam === pingTeam;
  }

  function removeWeaponPingsByDropId(pings, dropId) {
    if (!Array.isArray(pings) || dropId == null) return 0;
    let removed = 0;
    for (let i = pings.length - 1; i >= 0; i--) {
      if (pings[i] && pings[i].kind === 'weapon' && pings[i].dropId === dropId) {
        pings.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  function clearWeaponPings(pings) {
    if (!Array.isArray(pings)) return 0;
    let removed = 0;
    for (let i = pings.length - 1; i >= 0; i--) {
      if (pings[i] && pings[i].kind === 'weapon') {
        pings.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  // ---------------- Q04：机器人无线电指令生命周期反馈与去重 ----------------
  const CMD_ALIASES = {
    drop: 'drop_gun',
    drop_gun: 'drop_gun',
    hold: 'hold',
    retake: 'retake',
    follow: 'follow',
    goA: 'goA',
    goB: 'goB',
    backup: 'backup',
  };

  const CMD_LABELS = {
    hold: '守点',
    retake: '回防',
    follow: '跟随',
    drop_gun: '发枪',
    goA: '进攻 A 点',
    goB: '进攻 B 点',
    backup: '支援',
  };

  const STATUS_LABELS = {
    ack: '已接令',
    executing: '执行中',
    done: '已完成',
    failed: '失败',
  };

  const FAIL_REASONS = {
    insufficient_funds: '资金不足',
    unreachable_path: '路径不通',
    bot_killed: '已阵亡',
    overwritten: '指令已被覆盖',
    no_weapon: '无可发武器',
    busy: '任务繁忙',
    cannot_buy: '当前无法购买',
    no_target: '无有效目标',
  };

  function normRadioCmd(cmd) {
    return CMD_ALIASES[cmd] || null;
  }

  function createBotRadioTracker(opts = {}) {
    const dedupWindowSec = Number.isFinite(Number(opts.dedupWindowSec)) ? Number(opts.dedupWindowSec) : 1.5;
    const botCooldownSec = Number.isFinite(Number(opts.botCooldownSec)) ? Number(opts.botCooldownSec) : 0.35;
    const recentCmds = new Map();       // `${team}:${normCmd}` -> { t, senderId, seq }
    const lastReportKey = new Map();    // `${botId}:${cmd}:${status}:${reason}` -> t
    const history = [];
    let seq = 0;

    function reset() {
      recentCmds.clear();
      lastReportKey.clear();
      history.length = 0;
    }

    // 多人同时下达同队同类型指令去重：dedupWindowSec 内合并为一次派发，避免机器人集体刷屏
    function shouldDispatchTeamCommand(team, rawCmd, nowSec, senderId) {
      const cmd = normRadioCmd(rawCmd);
      if (!cmd) return { allowed: false, cmd: null, deduplicated: false };
      const key = `${team || 'CT'}:${cmd}`;
      const prev = recentCmds.get(key);
      const t = Number.isFinite(Number(nowSec)) ? Number(nowSec) : 0;
      if (prev && (t - prev.t) >= 0 && (t - prev.t) < dedupWindowSec) {
        return { allowed: false, cmd, deduplicated: true, prevSenderId: prev.senderId };
      }
      recentCmds.set(key, { t, senderId: senderId != null ? senderId : 0, seq: ++seq });
      return { allowed: true, cmd, deduplicated: false };
    }

    function recordStatus(ev) {
      if (!ev || typeof ev !== 'object') return null;
      const cmd = normRadioCmd(ev.cmd) || String(ev.cmd || '');
      const status = STATUS_LABELS[ev.status] ? ev.status : 'ack';
      const reason = status === 'failed' ? (ev.reason || 'busy') : '';
      const botId = ev.botId != null ? ev.botId : 0;
      const now = Number.isFinite(Number(ev.t)) ? Number(ev.t) : 0;
      const repKey = `${botId}:${cmd}:${status}:${reason}`;
      const lastT = lastReportKey.get(repKey);
      // 同一机器人相同状态在冷却期内不重复刷屏
      if (lastT != null && (now - lastT) >= 0 && (now - lastT) < botCooldownSec) {
        return null;
      }
      lastReportKey.set(repKey, now);

      const cmdLabel = CMD_LABELS[cmd] || cmd;
      const statusLabel = STATUS_LABELS[status] || status;
      const reasonLabel = reason ? (FAIL_REASONS[reason] || String(reason)) : '';
      const detail = ev.detail ? `（${ev.detail}）` : '';
      const text = status === 'failed'
        ? `[${cmdLabel}] ${statusLabel}：${reasonLabel}${detail}`
        : `[${cmdLabel}] ${statusLabel}${detail}`;

      const entry = {
        id: ++seq,
        cmd,
        cmdLabel,
        status,
        statusLabel,
        reason,
        reasonLabel,
        botId,
        botName: ev.botName || 'BOT',
        team: ev.team === 'T' ? 'T' : 'CT',
        requesterName: ev.requesterName || '',
        detail: ev.detail || '',
        text,
        t: now,
      };
      history.push(entry);
      if (history.length > 64) history.shift();
      return entry;
    }

    function getHistory() {
      return history.slice();
    }

    return {
      reset,
      shouldDispatchTeamCommand,
      recordStatus,
      getHistory,
    };
  }

  const BotRadio = {
    CMD_ALIASES,
    CMD_LABELS,
    STATUS_LABELS,
    FAIL_REASONS,
    normCmd: normRadioCmd,
    createTracker: createBotRadioTracker,
  };

  // ---------------- Q05：拾取成功确认事件与皮肤回退 ----------------
  function resolveSkinInfo(rawSkinId) {
    const idStr = typeof rawSkinId === 'string' && rawSkinId.trim() ? rawSkinId.trim() : 'default';
    if (typeof Skins !== 'undefined' && Skins) {
      const normalized = typeof Skins.normalize === 'function' ? Skins.normalize(idStr) : idStr;
      const meta = (Skins.BY_ID && Skins.BY_ID[normalized]) || null;
      if (meta && meta.name) {
        return { skinId: meta.id || normalized, skinName: meta.name, known: idStr === normalized };
      }
      const defMeta = (Skins.BY_ID && Skins.BY_ID.default) || null;
      return { skinId: 'default', skinName: (defMeta && defMeta.name) || '原厂战术', known: false };
    }
    return {
      skinId: idStr === 'default' ? 'default' : 'default',
      skinName: '原厂战术',
      known: idStr === 'default',
    };
  }

  function buildPickupConfirm(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const wid = typeof o.wid === 'string' ? o.wid : '';
    const name = o.name || resolveWeaponName(wid);
    const sk = resolveSkinInfo(o.skinId);
    const swappedFrom = typeof o.swappedFrom === 'string' && o.swappedFrom ? o.swappedFrom : null;
    const swappedFromName = swappedFrom ? (o.swappedFromName || resolveWeaponName(swappedFrom)) : null;
    const ammoKnown = o.ammoKnown !== false && Number.isSafeInteger(o.mag) && o.mag >= 0 && Number.isSafeInteger(o.reserve) && o.reserve >= 0;
    return {
      eventId: Number.isSafeInteger(o.eventId) && o.eventId > 0 ? o.eventId : 0,
      dropId: Number.isSafeInteger(o.dropId) ? o.dropId : null,
      wid,
      name,
      skinId: sk.skinId,
      skinName: o.skinName && sk.known ? o.skinName : sk.skinName,
      slot: o.slot === 'secondary' ? 'secondary' : 'primary',
      swappedFrom,
      swappedFromName,
      ammoKnown,
      mag: ammoKnown ? o.mag : null,
      reserve: ammoKnown ? o.reserve : null,
      equipped: o.equipped !== false,
      t: Number.isFinite(Number(o.t)) ? Number(o.t) : 0,
    };
  }

  function createPickupDeduper(maxEntries = 128) {
    const seen = new Set();
    const order = [];
    return {
      accept(eventId) {
        if (!Number.isSafeInteger(eventId) || eventId <= 0) return true;
        if (seen.has(eventId)) return false;
        seen.add(eventId);
        order.push(eventId);
        while (order.length > maxEntries) {
          const old = order.shift();
          seen.delete(old);
        }
        return true;
      },
      has(eventId) {
        return seen.has(eventId);
      },
      reset() {
        seen.clear();
        order.length = 0;
      },
    };
  }

  const PickupToast = {
    resolveSkinInfo,
    build: buildPickupConfirm,
    createDeduper: createPickupDeduper,
  };

  const api = {
    PICKUP_MODES,
    normPickupMode,
    getLocalPickupMode,
    isPrimaryWeaponDef,
    shouldAutoEquip,
    Economy: {
      MONEY_CAP,
      WIN_ELIM_BONUS,
      WIN_OBJ_BONUS,
      LOSS_BASE,
      LOSS_STEP,
      LOSS_MAX,
      LOSS_STREAK_MAX,
      PLANT_LOSS_BONUS,
      clampMoney,
      calcLossPay,
      calcWinBonus,
      settleRoundEconomy,
      predictBuyEconomy,
    },
    settleRoundEconomy,
    predictBuyEconomy,
    WEAPON_PING_TTL,
    resolveWeaponName,
    formatAmmoText,
    buildWeaponPingData,
    formatWeaponPing,
    canViewerSeeWeaponPing,
    removeWeaponPingsByDropId,
    clearWeaponPings,
    BotRadio,
    PickupToast,
  };

  if (typeof window !== 'undefined') window.QolTactics = api;
  return api;
})();
