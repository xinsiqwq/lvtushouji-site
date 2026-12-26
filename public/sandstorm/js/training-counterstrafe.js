'use strict';
// ======================================================================
//  training-counterstrafe.js —— T02 急停首发十枪训练模块 (SANDSTORM Post-V8)
//  - 仅在靶场 / 训练模式（range / training）生效，永不写入正式战绩
//  - 记录移动键松开与反向急停输入时间戳、开火时速度/散布/命中与状态归类
//  - 严格依据当前枪械真实移动精度阈值判断过早开火，区分空中/蹲姿/急停/过早/站射
// ======================================================================
const CounterStrafeDrill = (() => {
  const MAX_SHOTS = 10;
  const COUNTER_WINDOW_MS = 650;
  const RELEASE_WINDOW_MS = 850;
  const ALLOWED_MODES = new Set(['range', 'training']);
  const OPPOSITE_KEY = {
    fwd: 'back',
    back: 'fwd',
    left: 'right',
    right: 'left',
  };
  const STATE_LABELS = {
    airborne: '空中',
    crouch: '蹲姿',
    counter_strafe: '急停',
    moving: '移动过早开火',
    standing: '普通站射',
  };

  function nowMsDefault() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function toNum(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function clampNum(v, mn, mx) {
    return v < mn ? mn : v > mx ? mx : v;
  }

  function resolveWeaponDef(weapon) {
    if (!weapon) return null;
    if (typeof weapon === 'string') {
      return (typeof WEAPONS !== 'undefined' && WEAPONS[weapon]) ? WEAPONS[weapon] : { id: weapon };
    }
    if (typeof weapon === 'object') {
      if (weapon.def && typeof weapon.def === 'object') return weapon.def;
      if (weapon.id && typeof WEAPONS !== 'undefined' && WEAPONS[weapon.id]) {
        return Object.assign({}, WEAPONS[weapon.id], weapon);
      }
      return weapon;
    }
    return null;
  }

  // 与 game.js 真实弹道判定对齐：静止精度速度阈值 = weapon.speed * accurateFrac (默认 0.34)
  // 若武器配置提供显式 moveSpread / moveInaccThreshold / accurateSpeed，则按实值折算
  function getAccurateSpeedThreshold(weapon) {
    const def = resolveWeaponDef(weapon);
    const accurateFrac = (typeof PHYS !== 'undefined' && Number.isFinite(PHYS.accurateFrac)) ? PHYS.accurateFrac : 0.34;
    if (!def) return 220 * 0.0254 * accurateFrac;
    if (Number.isFinite(Number(def.accurateSpeed)) && Number(def.accurateSpeed) > 0) {
      return Number(def.accurateSpeed);
    }
    const baseSpeed = Number.isFinite(Number(def.speed)) && Number(def.speed) > 0
      ? Number(def.speed)
      : (220 * 0.0254);
    let threshold = baseSpeed * accurateFrac;
    // 结合真实武器移动散布惩罚（inaccMove / moveSpread）：移动惩罚越高的枪械要求更严格停稳，低惩罚冲锋枪略宽容但仍受上限约束
    const movePen = Number.isFinite(Number(def.moveSpread))
      ? Number(def.moveSpread)
      : (Number.isFinite(Number(def.inaccMove)) ? Number(def.inaccMove) : null);
    if (movePen != null && movePen > 0) {
      // 步枪标准 ~120-140 mrad -> 系数 ~1.0；狙击/机枪 >165 -> 略严格；冲锋枪/手枪 <45 -> 仍以 0.34 基线为主
      const scale = clampNum(1.0 + (120 - movePen) * 0.0008, 0.88, 1.10);
      threshold *= scale;
    }
    return Math.round(threshold * 1000) / 1000;
  }

  function isAllowedMode(modeId) {
    if (!modeId) return false;
    return ALLOWED_MODES.has(String(modeId).toLowerCase());
  }

  function createSessionState() {
    return {
      active: false,
      completed: false,
      modeId: 'range',
      weaponId: '',
      startedAtMs: 0,
      completedAtMs: 0,
      maxShots: MAX_SHOTS,
      // 移动键追踪
      heldKeys: new Set(),
      lastMoveAction: null,
      lastMoveHeldAtMs: -1e9,
      lastReleaseAtMs: -1e9,
      lastReleaseAction: null,
      lastCounterAtMs: -1e9,
      lastCounterAction: null,
      lastCounterFrom: null,
      lastInputEventType: 'none', // 'counter' | 'release' | 'none'
      lastInputEventAtMs: -1e9,
      // 10 枪记录
      shots: [],
    };
  }

  const state = createSessionState();

  function clearMoveTracking() {
    state.heldKeys.clear();
    state.lastMoveAction = null;
    state.lastMoveHeldAtMs = -1e9;
    state.lastReleaseAtMs = -1e9;
    state.lastReleaseAction = null;
    state.lastCounterAtMs = -1e9;
    state.lastCounterAction = null;
    state.lastCounterFrom = null;
    state.lastInputEventType = 'none';
    state.lastInputEventAtMs = -1e9;
  }

  function normalizeMoveAction(keyOrAction, binds) {
    if (!keyOrAction) return null;
    const raw = String(keyOrAction);
    if (raw === 'fwd' || raw === 'back' || raw === 'left' || raw === 'right') return raw;
    const lower = raw.toLowerCase();
    if (lower === 'w' || raw === 'KeyW') return 'fwd';
    if (lower === 's' || raw === 'KeyS') return 'back';
    if (lower === 'a' || raw === 'KeyA') return 'left';
    if (lower === 'd' || raw === 'KeyD') return 'right';
    const b = binds || (typeof Settings !== 'undefined' && Settings.data && Settings.data.binds) || null;
    if (b) {
      if (b.fwd === raw) return 'fwd';
      if (b.back === raw) return 'back';
      if (b.left === raw) return 'left';
      if (b.right === raw) return 'right';
    }
    return null;
  }

  function onMoveInput(evt) {
    if (!evt || typeof evt !== 'object') return false;
    const ts = Number.isFinite(Number(evt.timestampMs)) ? Number(evt.timestampMs) : nowMsDefault();
    const action = normalizeMoveAction(evt.action || evt.key || evt.code, evt.binds);
    if (!action) return false;
    const pressed = evt.pressed !== undefined ? !!evt.pressed : (evt.type !== 'up' && evt.type !== 'release');
    const opp = OPPOSITE_KEY[action];

    if (pressed) {
      const hadOpposite = state.heldKeys.has(opp)
        || (state.lastReleaseAction === opp && (ts - state.lastReleaseAtMs) <= COUNTER_WINDOW_MS);
      state.heldKeys.add(action);
      state.lastMoveAction = action;
      state.lastMoveHeldAtMs = ts;
      if (hadOpposite) {
        state.lastCounterAtMs = ts;
        state.lastCounterAction = action;
        state.lastCounterFrom = opp;
        state.lastInputEventType = 'counter';
        state.lastInputEventAtMs = ts;
      }
    } else {
      state.heldKeys.delete(action);
      state.lastReleaseAtMs = ts;
      state.lastReleaseAction = action;
      // 仅在刚没有更近的反向急停输入时更新基准事件，或者松开急停键本身
      if (ts >= state.lastInputEventAtMs) {
        if (state.lastCounterAction === action && (ts - state.lastCounterAtMs) <= 220) {
          // 刚松开反向键，保留反向急停触发点（仍以反向输入时刻为急停起始）
        } else {
          state.lastInputEventType = 'release';
          state.lastInputEventAtMs = ts;
        }
      }
    }
    return true;
  }

  function onKeyEvent(code, pressed, timestampMs, binds) {
    return onMoveInput({ code, pressed: !!pressed, timestampMs, binds });
  }

  function classifyShot(params) {
    const p = params && typeof params === 'object' ? params : {};
    const def = resolveWeaponDef(p.weapon);
    const speed = Math.max(0, toNum(p.speed, 0));
    const grounded = p.grounded !== false;
    const crouching = !!p.crouching;
    const threshold = getAccurateSpeedThreshold(def);
    const ts = Number.isFinite(Number(p.timestampMs)) ? Number(p.timestampMs) : nowMsDefault();

    const counterDelta = Number.isFinite(Number(p.counterIntervalMs))
      ? Number(p.counterIntervalMs)
      : (state.lastCounterAtMs > -1e8 ? ts - state.lastCounterAtMs : Infinity);
    const releaseDelta = Number.isFinite(Number(p.releaseIntervalMs))
      ? Number(p.releaseIntervalMs)
      : (state.lastReleaseAtMs > -1e8 ? ts - state.lastReleaseAtMs : Infinity);

    const hasRecentCounter = counterDelta >= 0 && counterDelta <= COUNTER_WINDOW_MS;
    const hasRecentRelease = releaseDelta >= 0 && releaseDelta <= RELEASE_WINDOW_MS;
    const hasRecentStopInput = hasRecentCounter || hasRecentRelease;

    let intervalMs = null;
    let triggerType = 'none';
    if (hasRecentCounter && (!hasRecentRelease || counterDelta <= releaseDelta + 160)) {
      intervalMs = Math.round(counterDelta);
      triggerType = 'counter';
    } else if (hasRecentRelease) {
      intervalMs = Math.round(releaseDelta);
      triggerType = 'release';
    }

    const overSpeed = speed > threshold;
    let shotState = 'standing';
    let isPremature = false;

    if (!grounded) {
      shotState = 'airborne';
      isPremature = true;
    } else if (crouching) {
      shotState = 'crouch';
      isPremature = overSpeed;
    } else if (overSpeed) {
      shotState = 'moving';
      isPremature = true;
    } else if (hasRecentStopInput) {
      shotState = 'counter_strafe';
      isPremature = false;
    } else {
      shotState = 'standing';
      isPremature = false;
    }

    return {
      state: shotState,
      stateLabel: STATE_LABELS[shotState] || shotState,
      isPremature,
      threshold,
      speed: Math.round(speed * 1000) / 1000,
      intervalMs,
      triggerType,
      weaponId: (def && def.id) || (typeof p.weapon === 'string' ? p.weapon : ''),
    };
  }

  function buildSummary() {
    const shots = state.shots.slice();
    const count = shots.length;
    let prematureCount = 0;
    let hitCount = 0;
    let headshotCount = 0;
    let counterStrafeCount = 0;
    let intervalSum = 0;
    let intervalCount = 0;
    let speedSum = 0;
    let spreadSum = 0;
    const breakdown = {
      airborne: 0,
      crouch: 0,
      counter_strafe: 0,
      moving: 0,
      standing: 0,
    };

    for (let i = 0; i < count; i++) {
      const s = shots[i];
      if (s.isPremature) prematureCount++;
      if (s.hit) hitCount++;
      if (s.headshot) headshotCount++;
      if (s.state === 'counter_strafe') counterStrafeCount++;
      if (breakdown[s.state] !== undefined) breakdown[s.state]++;
      if (typeof s.intervalMs === 'number' && Number.isFinite(s.intervalMs)) {
        intervalSum += s.intervalMs;
        intervalCount++;
      }
      speedSum += s.speed;
      spreadSum += s.spread;
    }

    return {
      active: state.active,
      completed: state.completed,
      modeId: state.modeId,
      weaponId: state.weaponId,
      maxShots: state.maxShots,
      shots: count,
      prematureCount,
      hitCount,
      headshotCount,
      counterStrafeCount,
      hitRate: count > 0 ? Math.round((hitCount / count) * 1000) / 10 : 0,
      avgIntervalMs: intervalCount > 0 ? Math.round(intervalSum / intervalCount) : null,
      avgSpeed: count > 0 ? Math.round((speedSum / count) * 100) / 100 : 0,
      avgSpread: count > 0 ? Math.round((spreadSum / count) * 100) / 100 : 0,
      breakdown,
      records: shots,
      competitiveTracked: false,
    };
  }

  function start(opts = {}) {
    const modeId = opts.modeId != null ? String(opts.modeId) : 'range';
    if (!isAllowedMode(modeId)) {
      state.active = false;
      state.completed = false;
      return { ok: false, reason: 'mode_not_allowed', summary: buildSummary() };
    }
    const def = resolveWeaponDef(opts.weapon);
    const ts = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : nowMsDefault();
    state.active = true;
    state.completed = false;
    state.modeId = modeId;
    state.weaponId = (def && def.id) || (typeof opts.weapon === 'string' ? opts.weapon : '');
    state.startedAtMs = ts;
    state.completedAtMs = 0;
    state.maxShots = MAX_SHOTS;
    state.shots = [];
    clearMoveTracking();
    return { ok: true, summary: buildSummary() };
  }

  function reset(opts = {}) {
    if (opts && opts.modeId != null) {
      return start(opts);
    }
    return start({
      modeId: state.modeId || 'range',
      weapon: opts && opts.weapon !== undefined ? opts.weapon : state.weaponId,
      nowMs: opts && opts.nowMs,
    });
  }

  function stop() {
    state.active = false;
    clearMoveTracking();
    return buildSummary();
  }

  function onShot(payload) {
    if (!state.active || state.completed) return null;
    const p = payload && typeof payload === 'object' ? payload : {};
    const modeId = p.modeId != null ? String(p.modeId) : state.modeId;
    if (!isAllowedMode(modeId)) return null;

    const ts = Number.isFinite(Number(p.timestampMs)) ? Number(p.timestampMs) : nowMsDefault();
    const cls = classifyShot(Object.assign({}, p, { timestampMs: ts }));
    const spread = Math.max(0, Math.round(toNum(p.spread, 0) * 1000) / 1000);
    const hit = !!p.hit;
    const headshot = !!(p.headshot && hit);

    if (!state.weaponId && cls.weaponId) state.weaponId = cls.weaponId;

    const record = {
      index: state.shots.length + 1,
      weaponId: cls.weaponId || state.weaponId,
      state: cls.state,
      stateLabel: cls.stateLabel,
      isPremature: cls.isPremature,
      intervalMs: cls.intervalMs,
      triggerType: cls.triggerType,
      speed: cls.speed,
      speedThreshold: cls.threshold,
      spread,
      hit,
      headshot,
      grounded: p.grounded !== false,
      crouching: !!p.crouching,
      timestampMs: ts,
    };
    state.shots.push(record);
    // 消费本轮急停时间戳，避免下一枪在未移动时重复沿用旧间隔
    state.lastCounterAtMs = -1e9;
    state.lastReleaseAtMs = -1e9;
    state.lastInputEventAtMs = -1e9;
    state.lastInputEventType = 'none';

    let completed = false;
    if (state.shots.length >= state.maxShots) {
      state.completed = true;
      state.active = false;
      state.completedAtMs = ts;
      completed = true;
    }

    return {
      shot: record,
      summary: buildSummary(),
      completed,
    };
  }

  const api = {
    MAX_SHOTS,
    STATE_LABELS: Object.freeze(Object.assign({}, STATE_LABELS)),
    isAllowedMode,
    isActive: () => state.active,
    isCompleted: () => state.completed,
    getAccurateSpeedThreshold,
    start,
    reset,
    stop,
    onMoveInput,
    onKeyEvent,
    classifyShot,
    onShot,
    getSummary: buildSummary,
    getState: () => ({
      active: state.active,
      completed: state.completed,
      modeId: state.modeId,
      weaponId: state.weaponId,
      shotsCount: state.shots.length,
      maxShots: state.maxShots,
      heldKeys: Array.from(state.heldKeys),
    }),
  };

  if (typeof window !== 'undefined') window.CounterStrafeDrill = api;
  if (typeof globalThis !== 'undefined') globalThis.CounterStrafeDrill = api;
  return api;
})();
