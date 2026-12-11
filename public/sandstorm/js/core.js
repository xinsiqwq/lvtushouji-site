'use strict';
// ======================================================================
//  core.js —— 常量 / 数学工具 / 设置 / 键位映射 / 输入 (Sandstorm v4.0)
// ======================================================================
const VERSION = '4.0.0';

const U = 0.0254;                 // 英寸 → 米（沿用经典 FPS 的英制单位制）
const DEG = Math.PI / 180;
const TICK_RATE = 128;            // 128 tick 固定步长物理
const TICK = 1 / TICK_RATE;

// 经典 FPS 移动参数（换算为米）
const PHYS = {
  gravity: 800 * U,               // 20.32 m/s²
  jumpImpulse: 301.993 * U,       // 7.67 m/s → 起跳高度约 57u
  friction: 5.2,
  stopSpeed: 80 * U,
  accelerate: 5.5,
  airAccelerate: 12,
  airWishCap: 30 * U,             // 空中加速上限(空中转向/连跳的根源)
  stepHeight: 18 * U,
  hullHalf: 16 * U,               // 32u 宽
  standH: 72 * U,
  crouchH: 54 * U,
  standEye: 64 * U,
  crouchEye: 46 * U,
  slideEye: 34 * U,
  walkMul: 0.52,
  duckMul: 0.34,
  sprintMul: 1.28,
  accurateFrac: 0.34,             // 低于最大速度 34% 视为“静止精度”
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
const randi = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const easeOut = (t) => 1 - (1 - t) * (1 - t);
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
function wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
// 区间 [t0,t1] 内的局部进度
const seg = (t, t0, t1) => clamp((t - t0) / (t1 - t0), 0, 1);

// yaw=0 朝 -Z；yaw 增大为左转；pitch 正为抬头
function dirFromAngles(yaw, pitch, out) {
  const cp = Math.cos(pitch);
  return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
}
function yawOf(dx, dz) { return Math.atan2(-dx, -dz); }

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

function fmtTime(s) { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function $(id) { return document.getElementById(id); }
function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 键码友好显示
function formatKeyCode(code) {
  if (!code) return '未绑定';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) {
    if (code === 'NumpadEnter') return '小键盘回车';
    return 'Num ' + code.slice(6);
  }
  const map = {
    Space: '空格',
    ControlLeft: 'Ctrl',
    ControlRight: 'RCtrl',
    ShiftLeft: 'Shift',
    ShiftRight: 'RShift',
    AltLeft: 'Alt',
    AltRight: 'RAlt',
    Tab: 'Tab',
    CapsLock: 'Caps',
    Enter: '回车',
    Backspace: '退格',
    Delete: 'Del',
    Insert: 'Ins',
    Home: 'Home',
    End: 'End',
    PageUp: 'PgUp',
    PageDown: 'PgDn',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Mouse0: '鼠标左键',
    Mouse1: '鼠标中键',
    Mouse2: '鼠标右键',
    Mouse3: '鼠标侧键 4',
    Mouse4: '鼠标侧键 5',
  };
  return map[code] || code;
}

// ======================================================================
//  设置（localStorage 仅作便利，失败不影响运行）
// ======================================================================
const SETTINGS_KEY = 'sandstorm_fps_settings_v1';
const VALID_MODES = ['comp', 'wingman', 'tdm', 'ffa', 'armsrace', 'retake', 'range'];
const VALID_DIFFS = ['easy', 'normal', 'hard', 'cosmic'];
const VALID_COLORBLIND = ['default', 'protanopia', 'deuteranopia', 'tritanopia'];
const VALID_MUTATORS = ['pistol', 'sniper', 'scout', 'hsonly'];

const DEFAULT_BINDS = {
  fwd: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  duck: 'KeyC',
  duckAlt: 'ControlLeft',
  walk: 'ShiftLeft',
  reload: 'KeyR',
  use: 'KeyE',
  drop: 'KeyG',
  inspect: 'KeyF',
  ping: 'KeyZ',
  radio: 'KeyX',
  buy: 'KeyB',
  quickBuy: 'F1',
  rebuy: 'F2',
  lastWeapon: 'KeyQ',
  score: 'Tab',
  nadeHe: '',
  nadeFlash: '',
  nadeSmoke: '',
  nadeMoly: '',
  nadeDecoy: '',
  scopeZoom: 'ShiftLeft',
};

const DEFAULT_SETTINGS = {
  sens: 1.6, zoomSens: 1.0, rawInput: true, invertY: false,
  moveMode: 'walk', slide: true, toggleCrouch: false, kbLock: false, knife: 'butterfly',
  map: 'dust', scopeMode: 'toggle', wheelMode: 'weapon', autoReload: true,
  lowGrav: false, specFirstPerson: true,
  crossStyle: 'static', crossSize: 5, crossGap: 3, crossThick: 2, crossColor: '#3dff7f', crossDot: false, crossOutline: true, crossFollow: false,
  hitmarker: true,
  vmFov: 68, vmX: 1, vmY: 1, vmZ: -1, vmBob: true, camBob: 1.0, leftHand: false,
  // 音频分轨与无障碍
  volume: 0.7, volSfx: 1.0, volAmb: 0.75, volUi: 0.85, muted: false, tinnitusOff: false,
  // 画面与分拆特效
  quality: 'high', glbModels: true, renderScale: 1.0, fov: 92, sharpness: 0.35, showFps: true, motionFx: true,
  fxShake: true, fxGrain: true, fxVignette: true, fxWeather: true,
  // 无障碍与 HUD 偏好
  darkFlash: false, hudScale: 1.0, radarZoom: 1.0, radarNorthLock: false, autoOpenBuy: true, colorblind: 'default',
  // 自定义键位
  binds: Object.assign({}, DEFAULT_BINDS),
  // 主菜单选项持久化
  lastMode: 'comp', lastTeam: 'CT', lastDiff: 'normal', lastSize: 5, mutators: [],
  // 持久进度与藏品（Settings.reset 不清除）
  skins: {},
  stattrak: {},
  rangeBest: { kills: 0, hsRate: 0, avgMs: 0 },
};

function normRangeBest(rb) {
  const o = rb && typeof rb === 'object' ? rb : {};
  return {
    kills: Math.max(0, Math.round(Number(o.kills) || 0)),
    hsRate: Math.max(0, Math.min(100, Math.round(Number(o.hsRate) || 0))),
    avgMs: Math.max(0, Math.round(Number(o.avgMs) || 0)),
  };
}
function normStatTrak(st) {
  const out = {};
  if (!st || typeof st !== 'object') return out;
  for (const k of Object.keys(st)) {
    const n = Math.floor(Number(st[k]));
    if (Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}
function normBinds(b) {
  const out = Object.assign({}, DEFAULT_BINDS);
  if (b && typeof b === 'object') {
    for (const k of Object.keys(DEFAULT_BINDS)) {
      if (typeof b[k] === 'string') out[k] = b[k].slice(0, 24);
    }
  }
  return out;
}
function normMutators(m) {
  if (!Array.isArray(m)) return [];
  const out = [];
  let hasWeaponMut = false;
  for (const x of m) {
    if (typeof x !== 'string' || !VALID_MUTATORS.includes(x) || out.includes(x)) continue;
    if (x === 'pistol' || x === 'sniper' || x === 'scout') {
      if (hasWeaponMut) continue;
      hasWeaponMut = true;
    }
    out.push(x);
  }
  return out;
}

const Settings = {
  defaults: DEFAULT_SETTINGS,
  defaultBinds: DEFAULT_BINDS,
  data: Object.assign({}, DEFAULT_SETTINGS, {
    binds: Object.assign({}, DEFAULT_BINDS),
    mutators: [],
    skins: {},
    stattrak: {},
    rangeBest: { kills: 0, hsRate: 0, avgMs: 0 },
  }),
  listeners: [],
  load() {
    try {
      const s = localStorage.getItem(SETTINGS_KEY);
      let parsed = null;
      if (s) {
        parsed = JSON.parse(s);
        Object.assign(this.data, parsed);
        this.data.skins = Object.assign({}, (parsed && parsed.skins && typeof parsed.skins === 'object') ? parsed.skins : {});
        this.data.stattrak = normStatTrak(parsed && parsed.stattrak);
        this.data.rangeBest = normRangeBest(parsed && parsed.rangeBest);
        this.data.binds = normBinds(parsed && parsed.binds);
        this.data.mutators = normMutators(parsed && parsed.mutators);
        // 兼容旧版单一 motionFx 开关：若用户旧档关闭了 motionFx 且尚未独立配置分项，则继承关闭
        if (parsed && parsed.motionFx === false) {
          if (parsed.fxShake === undefined) this.data.fxShake = false;
          if (parsed.fxGrain === undefined) this.data.fxGrain = false;
          if (parsed.fxVignette === undefined) this.data.fxVignette = false;
          if (parsed.fxWeather === undefined) this.data.fxWeather = false;
        }
      }
      // 早期版本的取值已废弃，未知值回落到默认
      if (this.data.moveMode !== 'walk' && this.data.moveMode !== 'sprint') this.data.moveMode = DEFAULT_SETTINGS.moveMode;
      if (this.data.scopeMode !== 'toggle' && this.data.scopeMode !== 'hold') this.data.scopeMode = DEFAULT_SETTINGS.scopeMode;
      if (this.data.wheelMode !== 'weapon' && this.data.wheelMode !== 'jump') this.data.wheelMode = DEFAULT_SETTINGS.wheelMode;
      if (!VALID_COLORBLIND.includes(this.data.colorblind)) this.data.colorblind = 'default';
      if (!VALID_MODES.includes(this.data.lastMode)) this.data.lastMode = 'comp';
      if (this.data.lastTeam !== 'CT' && this.data.lastTeam !== 'T') this.data.lastTeam = 'CT';
      if (!VALID_DIFFS.includes(this.data.lastDiff)) this.data.lastDiff = 'normal';
      const ls = Math.round(Number(this.data.lastSize));
      this.data.lastSize = Number.isFinite(ls) ? clamp(ls, 1, 5) : 5;
      if (!this.data.skins || typeof this.data.skins !== 'object') this.data.skins = {};
      this.data.stattrak = normStatTrak(this.data.stattrak);
      this.data.rangeBest = normRangeBest(this.data.rangeBest);
      this.data.binds = normBinds(this.data.binds);
      this.data.mutators = normMutators(this.data.mutators);
      this.data.lowGrav = !!this.data.lowGrav;
      this.data.specFirstPerson = this.data.specFirstPerson !== false;
      if (!parsed || parsed.glbModels === undefined) {
        try {
          const legacyGlb = localStorage.getItem('sandstorm_glb_enabled_v1');
          if (legacyGlb === '0' || legacyGlb === 'false') this.data.glbModels = false;
        } catch (e2) { /* ignore */ }
      }
      this.data.glbModels = this.data.glbModels !== false;
      this.data.fxShake = this.data.fxShake !== false;
      this.data.fxGrain = this.data.fxGrain !== false;
      this.data.fxVignette = this.data.fxVignette !== false;
      this.data.fxWeather = this.data.fxWeather !== false;
      this.data.darkFlash = !!this.data.darkFlash;
      this.data.muted = !!this.data.muted;
      this.data.tinnitusOff = !!this.data.tinnitusOff;
      this.data.radarNorthLock = !!this.data.radarNorthLock;
      this.data.autoOpenBuy = this.data.autoOpenBuy !== false;
      this.data.motionFx = !!(this.data.fxShake || this.data.fxGrain || this.data.fxVignette || this.data.fxWeather);

      const numClamp = (k, mn, mx, def) => {
        const n = Number(this.data[k]);
        this.data[k] = Number.isFinite(n) ? clamp(n, mn, mx) : def;
      };
      numClamp('camBob', 0, 1.5, DEFAULT_SETTINGS.camBob);
      numClamp('volume', 0, 1, DEFAULT_SETTINGS.volume);
      numClamp('volSfx', 0, 1, DEFAULT_SETTINGS.volSfx);
      numClamp('volAmb', 0, 1, DEFAULT_SETTINGS.volAmb);
      numClamp('volUi', 0, 1, DEFAULT_SETTINGS.volUi);
      numClamp('hudScale', 0.75, 1.35, DEFAULT_SETTINGS.hudScale);
      numClamp('radarZoom', 0.65, 1.6, DEFAULT_SETTINGS.radarZoom);
      numClamp('crossGap', -2, 20, DEFAULT_SETTINGS.crossGap);
      numClamp('crossSize', 0, 20, DEFAULT_SETTINGS.crossSize);
      numClamp('crossThick', 1, 6, DEFAULT_SETTINGS.crossThick);
    } catch (e) { /* 隐私模式等 */ }
  },
  save() {
    this.data.motionFx = !!(this.data.fxShake || this.data.fxGrain || this.data.fxVignette || this.data.fxWeather);
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.data)); } catch (e) { /* ignore */ }
    for (const f of this.listeners) f(this.data);
    if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.scheduleSettingsSave === 'function') {
      SandstormAccount.scheduleSettingsSave();
    }
  },
  applyCloud(cloud) {
    if (!cloud || typeof cloud !== 'object') return;
    const prevApplying = typeof SandstormAccount !== 'undefined' ? SandstormAccount._applyingCloud : false;
    if (typeof SandstormAccount !== 'undefined') SandstormAccount._applyingCloud = true;
    try {
      const merged = Object.assign({}, DEFAULT_SETTINGS, this.data, cloud);
      merged.binds = normBinds(Object.assign({}, this.data.binds || DEFAULT_BINDS, (cloud.binds && typeof cloud.binds === 'object') ? cloud.binds : {}));
      merged.mutators = normMutators(cloud.mutators !== undefined ? cloud.mutators : this.data.mutators);
      const localSkins = (this.data.skins && typeof this.data.skins === 'object') ? this.data.skins : {};
      const cloudSkins = (cloud.skins && typeof cloud.skins === 'object') ? cloud.skins : {};
      merged.skins = Object.assign({}, localSkins, cloudSkins);
      const localSt = normStatTrak(this.data.stattrak);
      const cloudSt = normStatTrak(cloud.stattrak);
      const mergedSt = Object.assign({}, localSt);
      for (const wid of Object.keys(cloudSt)) {
        mergedSt[wid] = Math.max(mergedSt[wid] || 0, cloudSt[wid]);
      }
      merged.stattrak = mergedSt;
      const localRb = normRangeBest(this.data.rangeBest);
      const cloudRb = normRangeBest(cloud.rangeBest);
      merged.rangeBest = {
        kills: Math.max(localRb.kills, cloudRb.kills),
        hsRate: Math.max(localRb.hsRate, cloudRb.hsRate),
        avgMs: localRb.avgMs > 0 && cloudRb.avgMs > 0
          ? Math.min(localRb.avgMs, cloudRb.avgMs)
          : Math.max(localRb.avgMs, cloudRb.avgMs),
      };
      if (merged.moveMode !== 'walk' && merged.moveMode !== 'sprint') merged.moveMode = DEFAULT_SETTINGS.moveMode;
      if (merged.scopeMode !== 'toggle' && merged.scopeMode !== 'hold') merged.scopeMode = DEFAULT_SETTINGS.scopeMode;
      if (merged.wheelMode !== 'weapon' && merged.wheelMode !== 'jump') merged.wheelMode = DEFAULT_SETTINGS.wheelMode;
      if (!VALID_COLORBLIND.includes(merged.colorblind)) merged.colorblind = 'default';
      if (!VALID_MODES.includes(merged.lastMode)) merged.lastMode = 'comp';
      if (merged.lastTeam !== 'CT' && merged.lastTeam !== 'T') merged.lastTeam = 'CT';
      if (!VALID_DIFFS.includes(merged.lastDiff)) merged.lastDiff = 'normal';
      const ls = Math.round(Number(merged.lastSize));
      merged.lastSize = Number.isFinite(ls) ? clamp(ls, 1, 5) : 5;
      if (this.data.qualityChosen) merged.qualityChosen = true;
      merged.glbModels = merged.glbModels !== false;
      merged.motionFx = !!(merged.fxShake || merged.fxGrain || merged.fxVignette || merged.fxWeather);
      this.data = merged;
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.data)); } catch (e) { /* ignore */ }
      for (const f of this.listeners) f(this.data);
    } finally {
      if (typeof SandstormAccount !== 'undefined') SandstormAccount._applyingCloud = prevApplying;
    }
  },
  // 重置玩法/画质/音频/键位/HUD，但永不清空玩家已装备皮肤、刀具、StatTrak、靶场纪录与自动画质检测标记
  reset() {
    const keepSkins = Object.assign({}, (this.data && this.data.skins) || {});
    const keepKnife = (this.data && this.data.knife) ? this.data.knife : DEFAULT_SETTINGS.knife;
    const keepSt = normStatTrak(this.data && this.data.stattrak);
    const keepRb = normRangeBest(this.data && this.data.rangeBest);
    const keepQC = !!(this.data && this.data.qualityChosen);
    this.data = Object.assign({}, DEFAULT_SETTINGS, {
      binds: Object.assign({}, DEFAULT_BINDS),
      mutators: [],
      skins: keepSkins,
      knife: keepKnife,
      stattrak: keepSt,
      rangeBest: keepRb,
      qualityChosen: keepQC,
    });
    this.save();
  },
  resetBinds() {
    this.data.binds = Object.assign({}, DEFAULT_BINDS);
    this.save();
  },
  resetSkins() {
    this.data.skins = {};
    this.save();
  },
  onChange(f) { this.listeners.push(f); },
};
Settings.load();

const StatTrak = {
  get(wid) {
    if (!wid || !Settings.data.stattrak || typeof Settings.data.stattrak !== 'object') return 0;
    const v = Math.floor(Number(Settings.data.stattrak[wid]));
    return Number.isFinite(v) && v > 0 ? v : 0;
  },
  recordKill(wid) {
    if (!wid) return 0;
    if (!Settings.data.stattrak || typeof Settings.data.stattrak !== 'object') Settings.data.stattrak = {};
    const next = this.get(wid) + 1;
    Settings.data.stattrak[wid] = next;
    Settings.save();
    return next;
  },
  all() {
    if (!Settings.data.stattrak || typeof Settings.data.stattrak !== 'object') Settings.data.stattrak = {};
    return Settings.data.stattrak;
  },
};

// ======================================================================
//  输入（支持自定义键位、Mouse4/Mouse5 侧键、防误射拖拽转头与买菜滚轮）
// ======================================================================
const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'KeyC', 'KeyR', 'KeyF', 'KeyE', 'KeyQ', 'KeyG', 'KeyB', 'KeyZ', 'KeyX', 'KeyV', 'KeyT', 'KeyJ', 'KeyK', 'KeyL', 'KeyH', 'KeyN', 'KeyM',
  'Tab', 'AltLeft', 'AltRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'F1', 'F2',
  'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']);

const Input = {
  down: new Set(),
  pressed: new Set(),      // 本 tick 尚未消费的按下沿
  mouse: [false, false, false, false, false],
  mPressed: [false, false, false, false, false],
  mReleased: [false, false, false, false, false],
  dx: 0, dy: 0, wheel: 0, wheelAcc: 0,
  locked: false,
  softActive: false,       // 未触发 Pointer Lock 时的平滑拖拽/键盘兜底模式
  dragging: false,
  dragBtn: -1,
  dragX: 0, dragY: 0,
  dragStartX: 0, dragStartY: 0,
  softFireArmed: false,
  _softFireTimer: null,
  canvas: null,
  skipMoves: 0,
  uiKeyHandler: null,      // 菜单层可拦截按键
  keyCapture: null,        // 设置页键位绑定捕获回调：(code, event) => boolean
  onUnlock: null,
  onLock: null,
  onSoftPause: null,
  onLockCooldown: null,
  onLockFail: null,
  cursorX: 0, cursorY: 0,  // 虚拟光标(购买菜单)
  lastBuyEscT: -1e9,
  _lastUnlockT: -1e9,

  isTyping() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  },
  isInteractive() {
    return this.locked || (this.softActive && !this.isTyping());
  },
  isGameActive() {
    return typeof Engine !== 'undefined' && !!Engine.game && !Engine.game.over;
  },
  isBoundKey(code) {
    if (!code) return false;
    if (GAME_KEYS.has(code)) return true;
    const b = Settings.data && Settings.data.binds;
    if (!b) return false;
    for (const k in b) if (b[k] === code) return true;
    return false;
  },
  focusCanvas() {
    try { window.focus(); } catch (e) { /* ignore */ }
    try { if (this.canvas && this.canvas.focus) this.canvas.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  },
  _clearSoftFire() {
    this.softFireArmed = false;
    if (this._softFireTimer) { clearTimeout(this._softFireTimer); this._softFireTimer = null; }
  },

  init(canvas) {
    this.canvas = canvas;
    if (canvas && canvas.tabIndex < 0) canvas.tabIndex = 0;
    this.cursorX = innerWidth / 2; this.cursorY = innerHeight / 2;

    window.addEventListener('keydown', (e) => {
      const composing = e.isComposing || e.keyCode === 229;
      if (this.keyCapture) {
        if (composing || !e.code || e.code === 'Unidentified') return;
        if (this.keyCapture(e.code, e)) { e.preventDefault(); e.stopPropagation(); return; }
      }
      if (!composing && this.uiKeyHandler && this.uiKeyHandler(e, true)) { e.preventDefault(); return; }
      if (e.ctrlKey || e.code === 'ControlLeft' || e.code === 'ControlRight') this.lastCtrlT = performance.now();
      if (!this.isInteractive()) {
        if (this.isGameActive() && !this.isTyping() && (e.code === 'AltLeft' || e.code === 'AltRight' || e.code === 'F1' || e.code === 'F2')) {
          e.preventDefault();
        }
        return;
      }
      if (!e.code || e.code === 'Unidentified') return;
      if (e.code === 'Escape') {
        e.preventDefault();
        if (e.repeat) return;
        if (typeof HUD !== 'undefined' && HUD.radioOpen) {
          HUD.closeRadio(false);
          return;
        }
        if (typeof HUD !== 'undefined' && HUD.buyOpen) {
          this.lastBuyEscT = performance.now();
          HUD.closeBuy();
          return;
        }
        if (this.locked) this.unlock();
        else if (this.onSoftPause) this.onSoftPause();
        return;
      }
      // 保留浏览器开发者工具热键
      if (e.code === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === 'KeyI' || e.code === 'KeyJ'))) {
        return;
      }
      if (this.isBoundKey(e.code) || (this.isInteractive() && (e.ctrlKey || e.altKey || e.metaKey))) e.preventDefault();
      if (!e.repeat) { this.down.add(e.code); this.pressed.add(e.code); }
    }, true);

    window.addEventListener('keyup', (e) => {
      if (e.code) this.down.delete(e.code);
      if (this.keyCapture) return;
      if (!e.isComposing && e.keyCode !== 229 && this.uiKeyHandler && this.uiKeyHandler(e, false)) { e.preventDefault(); }
      const isAltKey = e.code === 'AltLeft' || e.code === 'AltRight' || e.altKey;
      if ((this.isInteractive() || this.isGameActive()) && !this.isTyping() && (this.isBoundKey(e.code) || isAltKey)) e.preventDefault();
    }, true);

    document.addEventListener('mousemove', (e) => {
      const maxX = Math.max(0, innerWidth - 1);
      const maxY = Math.max(0, innerHeight - 1);
      if (this.locked) {
        if (this.skipMoves > 0) { this.skipMoves--; return; }
        const mx = e.movementX || 0, my = e.movementY || 0;
        // Chromium 偶发的指针锁定尖峰过滤
        if (Math.abs(mx) > 1600 || Math.abs(my) > 1600) return;
        if (typeof HUD !== 'undefined' && HUD.radioOpen) {
          HUD.radioMove(mx, my);
          return;
        }
        if (typeof HUD !== 'undefined' && HUD.buyOpen) {
          const cScale = clamp(0.72 + (Settings.data.sens || 1.6) * 0.14, 0.75, 1.45);
          this.cursorX = clamp(this.cursorX + mx * cScale, 0, maxX);
          this.cursorY = clamp(this.cursorY + my * cScale, 0, maxY);
          return;
        }
        this.dx += mx; this.dy += my;
        this.cursorX = clamp(this.cursorX + mx, 0, maxX);
        this.cursorY = clamp(this.cursorY + my, 0, maxY);
        return;
      }
      if (!this.softActive) return;
      this.cursorX = clamp(e.clientX, 0, maxX);
      this.cursorY = clamp(e.clientY, 0, maxY);
      if (typeof HUD !== 'undefined' && HUD.radioOpen) {
        HUD.radioPoint(e.clientX, e.clientY);
        return;
      }
      // 非锁定模式仅使用左键拖拽转头，避免右键拖拽触发 Edge 原生鼠标手势退出网页
      if (this.dragBtn === 0) {
        if (!this.dragging) {
          const dist = Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY);
          if (dist > 6) {
            // 超过 6px 拖拽阈值：进入转头模式，禁止同时开火
            this.dragging = true;
            this._clearSoftFire();
            this.mouse[0] = false; this.mPressed[0] = false;
            this.dragX = e.clientX; this.dragY = e.clientY;
          }
        }
        if (this.dragging) {
          const mx = e.clientX - this.dragX;
          const my = e.clientY - this.dragY;
          this.dragX = e.clientX; this.dragY = e.clientY;
          if (Math.abs(mx) <= 800 && Math.abs(my) <= 800) {
            this.dx += mx * 1.45; this.dy += my * 1.45;
          }
        }
      }
    });

    const isSideBackForwardBlocked = (e) =>
      (e.button === 3 || e.button === 4) &&
      (this.locked || this.softActive || !!this.keyCapture || this.isGameActive());

    document.addEventListener('mousedown', (e) => {
      if (this.keyCapture) {
        if (e.button >= 1 && e.button < 5) {
          if (this.keyCapture('Mouse' + e.button, e)) { e.preventDefault(); e.stopPropagation(); return; }
        }
        return;
      }
      // 阻止浏览器侧键（Mouse4 / Mouse5）在对局期间触发前进/后退
      if (isSideBackForwardBlocked(e)) {
        e.preventDefault();
      }
      if (this.locked) {
        this.focusCanvas();
        e.preventDefault();
        if (e.button >= 0 && e.button < 5) { this.mouse[e.button] = true; this.mPressed[e.button] = true; }
        return;
      }
      if (!this.softActive || e.target !== this.canvas) return;
      this.focusCanvas();
      e.preventDefault();
      if (e.button === 0) {
        this.dragBtn = 0;
        this.dragging = false;
        this.dragStartX = this.dragX = e.clientX;
        this.dragStartY = this.dragY = e.clientY;
        this._clearSoftFire();
        this.softFireArmed = true;
        // 静止按住 >130ms 时才进入连发，确保快速左键拖拽转头不会误射一发
        this._softFireTimer = setTimeout(() => {
          this._softFireTimer = null;
          if (this.softFireArmed && !this.dragging && this.dragBtn === 0) {
            this.softFireArmed = false;
            this.mouse[0] = true;
            this.mPressed[0] = true;
          }
        }, 130);
        return;
      }
      if (e.button >= 0 && e.button < 5) { this.mouse[e.button] = true; this.mPressed[e.button] = true; }
    });

    document.addEventListener('mouseup', (e) => {
      if (isSideBackForwardBlocked(e)) {
        e.preventDefault();
      }
      if (this.softActive && !this.locked && e.button === 0 && this.dragBtn === 0) {
        const wasDrag = this.dragging;
        const wasArmed = this.softFireArmed;
        this._clearSoftFire();
        this.dragging = false;
        this.dragBtn = -1;
        if (!wasDrag && wasArmed) {
          // 短促点击（<=6px 且 <130ms）：触发干净单发
          this.mPressed[0] = true;
          this.mReleased[0] = true;
          this.mouse[0] = false;
          return;
        }
      }
      if (this.dragging && e.button === this.dragBtn) { this.dragging = false; this.dragBtn = -1; }
      if (e.button >= 0 && e.button < 5) {
        if (this.mouse[e.button]) this.mReleased[e.button] = true;
        this.mouse[e.button] = false;
      }
    });

    document.addEventListener('auxclick', (e) => {
      if (isSideBackForwardBlocked(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    document.addEventListener('wheel', (e) => {
      const lineScale = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? innerHeight * 0.8 : 1;
      if (typeof HUD !== 'undefined' && HUD.buyOpen && this.locked) {
        const bm = document.querySelector('#buymenu .bm');
        if (bm) bm.scrollTop += e.deltaY * lineScale;
        e.preventDefault();
        return;
      }
      if (this.locked || (this.softActive && e.target === this.canvas)) {
        const dyPx = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 120 : 1);
        if (Math.abs(dyPx) >= 24 || e.deltaMode !== 0) {
          this.wheel += Math.sign(dyPx);
          this.wheelAcc = 0;
        } else if (dyPx !== 0) {
          // 触控板 / 精密滚轮平滑累积阈值，防止单次轻滑连续狂切武器
          if (this.wheelAcc !== 0 && Math.sign(this.wheelAcc) !== Math.sign(dyPx)) this.wheelAcc = 0;
          this.wheelAcc += dyPx;
          if (Math.abs(this.wheelAcc) >= 28) {
            this.wheel += Math.sign(this.wheelAcc);
            this.wheelAcc = 0;
          }
        }
        e.preventDefault();
      }
    }, { passive: false });

    // 仅在游戏画布、指针锁定态或战内购买/轮盘面板拦截右键菜单，允许大厅输入框与报错框正常右键粘贴/复制
    document.addEventListener('contextmenu', (e) => {
      const t = e.target;
      const inEditable = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || (t.closest && t.closest('#fatal')));
      if (inEditable && !this.locked) return;
      if (this.locked || t === this.canvas || (t && t.closest && t.closest('#buymenu, #radioWheel'))) {
        e.preventDefault();
      }
    });

    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (this.locked) {
        this.skipMoves = 1;
        this._clearSoftFire();
        this.dragging = false; this.dragBtn = -1; this.wheelAcc = 0;
        if (this.onLock) this.onLock();
      } else {
        this._lastUnlockT = performance.now();
        this._clearSoftFire();
        this.down.clear(); this.mouse.fill(false); this.dragging = false; this.dragBtn = -1; this.wheelAcc = 0;
        if (was && this.onUnlock) this.onUnlock();
      }
    });

    document.addEventListener('pointerlockerror', () => {
      if (performance.now() - this._lastUnlockT < 1450) {
        if (this.onLockCooldown) this.onLockCooldown();
      } else if (this.onLockFail) {
        this.onLockFail();
      }
    });

    document.addEventListener('fullscreenchange', () => {
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      const on = !!fsEl && !!Settings.data.kbLock;
      this.syncKeyboardLock(on);
    });
    window.addEventListener('blur', () => {
      this._clearSoftFire();
      this.down.clear(); this.mouse.fill(false); this.dragging = false; this.dragBtn = -1; this.wheelAcc = 0;
    });
  },

  lastCtrlT: -1e9,
  syncKeyboardLock(enable) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'sandstorm:kblock', enabled: !!enable }, location.origin);
        return;
      }
    } catch (e) { /* ignore */ }
    try {
      if (!navigator.keyboard) return;
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (enable && fsEl) {
        if (navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {});
      } else if (!enable && navigator.keyboard.unlock) {
        navigator.keyboard.unlock();
      }
    } catch (e) { /* 不支持 */ }
  },
  // 全屏 + Keyboard Lock：浏览器在全屏下才允许网页接管 Esc / Ctrl+W / Ctrl+D 等系统快捷键，
  // 先同步通知顶层记录 kblock 意图以消除 fullscreenchange 竞态，再发起全屏请求
  fullscreen() {
    if (!Settings.data.kbLock) { this.syncKeyboardLock(false); return; }
    const el = document.documentElement;
    const kb = () => { this.syncKeyboardLock(true); };
    kb();
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    try {
      if (el.requestFullscreen) {
        const p = el.requestFullscreen({ navigationUI: 'hide' });
        if (p && p.then) p.then(kb).catch(() => {});
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch (e) { /* 不支持全屏 */ }
  },
  exitFullscreen() {
    this.syncKeyboardLock(false);
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (e) { /* ignore */ }
  },
  lock() {
    const c = this.canvas;
    const handleLockErr = (err) => {
      // Chromium 退出指针锁定后有 ~1.25s 冷却期会抛 SecurityError；桌面端若仅因用户手势过期抛 NotAllowedError，
      // 同样交由 onLockCooldown 提示点击画面重新锁定，避免静默落入拖拽兜底模式
      const isFinePointer = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: fine)').matches
        : true;
      if (err && (err.name === 'SecurityError' || (err.name === 'NotAllowedError' && isFinePointer && c && typeof c.requestPointerLock === 'function'))) {
        if (this.onLockCooldown) this.onLockCooldown(err);
        return;
      }
      if (this.onLockFail) this.onLockFail(err);
    };
    if (!c || typeof c.requestPointerLock !== 'function') {
      handleLockErr(new Error('PointerLock unsupported'));
      return;
    }
    // 必须先申请 Pointer Lock 再进入全屏：Chromium 中 requestFullscreen() 会立即消耗用户激活态，
    // 若倒置顺序会导致紧随其后的 requestPointerLock() 抛出 NotAllowedError
    try {
      const p = Settings.data.rawInput ? c.requestPointerLock({ unadjustedMovement: true }) : c.requestPointerLock();
      if (p && p.catch) {
        p.catch((err) => {
          if (err && (err.name === 'SecurityError' || err.name === 'NotAllowedError')) { handleLockErr(err); return; }
          // 不支持原始输入时回退标准指针锁定
          try {
            const p2 = c.requestPointerLock();
            if (p2 && p2.catch) p2.catch(handleLockErr);
          } catch (e) { handleLockErr(e); }
        });
      }
    } catch (e) {
      try {
        const p2 = c.requestPointerLock();
        if (p2 && p2.catch) p2.catch(handleLockErr);
      } catch (e2) { handleLockErr(e2); }
    }
    this.fullscreen();
  },
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); },

  codeFor(action) {
    const b = Settings.data && Settings.data.binds;
    if (b && typeof b[action] === 'string') return b[action];
    return DEFAULT_BINDS[action] || '';
  },
  _codeState(code, isEdge) {
    if (!code) return false;
    if (code.startsWith('Mouse')) {
      const idx = parseInt(code.slice(5), 10);
      if (idx >= 0 && idx < 5) return isEdge ? this.mPressed[idx] : this.mouse[idx];
      return false;
    }
    const set = isEdge ? this.pressed : this.down;
    if (set.has(code)) return true;
    // 左右修饰键双向兼容
    if (code === 'ControlLeft' && set.has('ControlRight')) return true;
    if (code === 'ControlRight' && set.has('ControlLeft')) return true;
    if (code === 'ShiftLeft' && set.has('ShiftRight')) return true;
    if (code === 'ShiftRight' && set.has('ShiftLeft')) return true;
    if (code === 'AltLeft' && set.has('AltRight')) return true;
    if (code === 'AltRight' && set.has('AltLeft')) return true;
    return false;
  },
  bindDown(action) {
    const code = this.codeFor(action);
    if (this._codeState(code, false)) return true;
    if (action === 'duck') {
      const alt = this.codeFor('duckAlt');
      if (alt && this._codeState(alt, false)) return true;
    }
    return false;
  },
  bindPressed(action) {
    const code = this.codeFor(action);
    if (this._codeState(code, true)) return true;
    if (action === 'duck') {
      const alt = this.codeFor('duckAlt');
      if (alt && this._codeState(alt, true)) return true;
    }
    return false;
  },
  isDown(code) { return this.down.has(code); },
  wasPressed(code) { return this.pressed.has(code); },
  takeMouse() { const r = [this.dx, this.dy]; this.dx = 0; this.dy = 0; return r; },
  endTick() { this.pressed.clear(); this.mPressed.fill(false); this.mReleased.fill(false); this.wheel = 0; },
};
