'use strict';
// ======================================================================
//  core.js —— 常量 / 数学工具 / 设置 / 输入
// ======================================================================
const VERSION = '3.1.0';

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
  accurateFrac: 0.34,            // 低于最大速度 34% 视为“静止精度”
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

// ======================================================================
//  设置（localStorage 仅作便利，失败不影响运行）
// ======================================================================
const SETTINGS_KEY = 'sandstorm_fps_settings_v1';
const DEFAULT_SETTINGS = {
  sens: 1.6, zoomSens: 1.0, rawInput: true, invertY: false,
  moveMode: 'walk', slide: true, toggleCrouch: false, kbLock: false, knife: 'butterfly',
  map: 'dust', scopeMode: 'toggle', wheelMode: 'weapon', autoReload: true,
  lowGrav: false, specFirstPerson: true,
  crossStyle: 'static', crossSize: 5, crossGap: 3, crossThick: 2, crossColor: '#3dff7f', crossDot: false, crossOutline: true, crossFollow: false,
  hitmarker: true,
  vmFov: 68, vmX: 1, vmY: 1, vmZ: -1, vmBob: true, camBob: 1.0, leftHand: false,
  volume: 0.7,
  quality: 'high', renderScale: 1.0, fov: 92, sharpness: 0.35, showFps: true, motionFx: true,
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
const Settings = {
  data: Object.assign({}, DEFAULT_SETTINGS, { skins: {}, stattrak: {}, rangeBest: { kills: 0, hsRate: 0, avgMs: 0 } }),
  listeners: [],
  load() {
    try {
      const s = localStorage.getItem(SETTINGS_KEY);
      if (s) {
        const parsed = JSON.parse(s);
        Object.assign(this.data, parsed);
        this.data.skins = Object.assign({}, (parsed && parsed.skins && typeof parsed.skins === 'object') ? parsed.skins : {});
        this.data.stattrak = normStatTrak(parsed && parsed.stattrak);
        this.data.rangeBest = normRangeBest(parsed && parsed.rangeBest);
      }
      // 早期版本的取值已废弃，未知值回落到默认
      if (this.data.moveMode !== 'walk' && this.data.moveMode !== 'sprint') this.data.moveMode = DEFAULT_SETTINGS.moveMode;
      if (this.data.scopeMode !== 'toggle' && this.data.scopeMode !== 'hold') this.data.scopeMode = DEFAULT_SETTINGS.scopeMode;
      if (this.data.wheelMode !== 'weapon' && this.data.wheelMode !== 'jump') this.data.wheelMode = DEFAULT_SETTINGS.wheelMode;
      if (!this.data.skins || typeof this.data.skins !== 'object') this.data.skins = {};
      this.data.stattrak = normStatTrak(this.data.stattrak);
      this.data.rangeBest = normRangeBest(this.data.rangeBest);
      this.data.lowGrav = !!this.data.lowGrav;
      this.data.specFirstPerson = this.data.specFirstPerson !== false;
      const cb = Number(this.data.camBob);
      this.data.camBob = Number.isFinite(cb) ? clamp(cb, 0, 1.5) : DEFAULT_SETTINGS.camBob;
    } catch (e) { /* 隐私模式等 */ }
  },
  save() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.data)); } catch (e) { /* ignore */ }
    for (const f of this.listeners) f(this.data);
  },
  reset() {
    const keepSt = normStatTrak(this.data && this.data.stattrak);
    const keepRb = normRangeBest(this.data && this.data.rangeBest);
    this.data = Object.assign({}, DEFAULT_SETTINGS, { skins: {}, stattrak: keepSt, rangeBest: keepRb });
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
//  输入
// ======================================================================
const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'KeyC', 'KeyR', 'KeyF', 'KeyE', 'KeyQ', 'KeyG', 'KeyB', 'KeyZ', 'KeyV', 'KeyT', 'KeyJ', 'KeyK', 'KeyL', 'Tab', 'AltLeft', 'AltRight',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'F1', 'F2',
  'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']);

const Input = {
  down: new Set(),
  pressed: new Set(),      // 本 tick 尚未消费的按下沿
  mouse: [false, false, false],
  mPressed: [false, false, false],
  mReleased: [false, false, false],
  dx: 0, dy: 0, wheel: 0,
  locked: false,
  softActive: false,       // 未触发 Pointer Lock 时的平滑拖拽/键盘兜底模式
  dragging: false,
  dragBtn: -1,
  dragX: 0, dragY: 0,
  canvas: null,
  skipMoves: 0,
  uiKeyHandler: null,      // 菜单层可拦截按键
  onUnlock: null,
  onLock: null,
  onSoftPause: null,
  onLockCooldown: null,
  cursorX: 0, cursorY: 0,  // 虚拟光标(购买菜单)
  lastBuyEscT: -1e9,

  isTyping() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  },
  isInteractive() {
    return this.locked || (this.softActive && !this.isTyping());
  },
  focusCanvas() {
    try { window.focus(); } catch (e) { /* ignore */ }
    try { if (this.canvas && this.canvas.focus) this.canvas.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  },

  init(canvas) {
    this.canvas = canvas;
    if (canvas && canvas.tabIndex < 0) canvas.tabIndex = 0;
    this.cursorX = innerWidth / 2; this.cursorY = innerHeight / 2;
    window.addEventListener('keydown', (e) => {
      if (this.uiKeyHandler && this.uiKeyHandler(e, true)) { e.preventDefault(); return; }
      if (e.ctrlKey || e.code === 'ControlLeft' || e.code === 'ControlRight') this.lastCtrlT = performance.now();
      if (!this.isInteractive()) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        if (e.repeat) return;
        if (typeof HUD !== 'undefined' && HUD.buyOpen) {
          this.lastBuyEscT = performance.now();
          HUD.closeBuy();
          return;
        }
        if (this.locked) this.unlock();
        else if (this.onSoftPause) this.onSoftPause();
        return;
      }
      if (GAME_KEYS.has(e.code) || (this.locked && (e.ctrlKey || e.altKey || e.metaKey))) e.preventDefault();
      if (!e.repeat) { this.down.add(e.code); this.pressed.add(e.code); }
    }, true);
    window.addEventListener('keyup', (e) => {
      if (this.uiKeyHandler && this.uiKeyHandler(e, false)) { e.preventDefault(); }
      if (this.isInteractive() && (GAME_KEYS.has(e.code) || (this.locked && e.altKey))) e.preventDefault();
      this.down.delete(e.code);
    }, true);
    document.addEventListener('mousemove', (e) => {
      if (this.locked) {
        if (this.skipMoves > 0) { this.skipMoves--; return; }
        const mx = e.movementX || 0, my = e.movementY || 0;
        // Chromium 偶发的指针锁定尖峰过滤
        if (Math.abs(mx) > 1600 || Math.abs(my) > 1600) return;
        this.dx += mx; this.dy += my;
        this.cursorX = clamp(this.cursorX + mx, 0, innerWidth);
        this.cursorY = clamp(this.cursorY + my, 0, innerHeight);
        return;
      }
      if (!this.softActive) return;
      this.cursorX = clamp(e.clientX, 0, innerWidth);
      this.cursorY = clamp(e.clientY, 0, innerHeight);
      if (this.dragging) {
        const mx = e.clientX - this.dragX;
        const my = e.clientY - this.dragY;
        this.dragX = e.clientX; this.dragY = e.clientY;
        if (Math.abs(mx) <= 800 && Math.abs(my) <= 800) {
          this.dx += mx * 1.45; this.dy += my * 1.45;
        }
      }
    });
    document.addEventListener('mousedown', (e) => {
      if (this.locked) {
        this.focusCanvas();
        e.preventDefault();
        if (e.button < 3) { this.mouse[e.button] = true; this.mPressed[e.button] = true; }
        return;
      }
      if (!this.softActive || e.target !== this.canvas) return;
      this.focusCanvas();
      e.preventDefault();
      if (e.button === 0 || e.button === 2) {
        this.dragging = true; this.dragBtn = e.button;
        this.dragX = e.clientX; this.dragY = e.clientY;
      }
      if (e.button < 3) { this.mouse[e.button] = true; this.mPressed[e.button] = true; }
    });
    document.addEventListener('mouseup', (e) => {
      if (this.dragging && e.button === this.dragBtn) { this.dragging = false; this.dragBtn = -1; }
      if (e.button < 3) { if (this.mouse[e.button]) this.mReleased[e.button] = true; this.mouse[e.button] = false; }
    });
    document.addEventListener('wheel', (e) => {
      if (this.locked || (this.softActive && e.target === this.canvas)) {
        this.wheel += Math.sign(e.deltaY);
        e.preventDefault();
      }
    }, { passive: false });
    document.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (this.locked) {
        this.skipMoves = 1;
        this.dragging = false; this.dragBtn = -1;
        if (this.onLock) this.onLock();
      } else {
        this.down.clear(); this.mouse.fill(false); this.dragging = false; this.dragBtn = -1;
        if (was && this.onUnlock) this.onUnlock();
      }
    });
    document.addEventListener('fullscreenchange', () => {
      const on = !!document.fullscreenElement && !!Settings.data.kbLock;
      this.syncKeyboardLock(on);
    });
    window.addEventListener('blur', () => { this.down.clear(); this.mouse.fill(false); this.dragging = false; this.dragBtn = -1; });
  },

  lastCtrlT: -1e9,
  syncKeyboardLock(enable) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'sandstorm:kblock', enabled: !!enable }, location.origin);
      }
    } catch (e) { /* ignore */ }
    try {
      if (!navigator.keyboard) return;
      if (enable && document.fullscreenElement) {
        if (navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {});
      } else if (!enable && navigator.keyboard.unlock) {
        navigator.keyboard.unlock();
      }
    } catch (e) { /* 不支持 */ }
  },
  // 全屏 + Keyboard Lock：浏览器在全屏下才允许网页接管 Esc / Ctrl+W / Ctrl+D 等系统快捷键，
  // 嵌入同源 iframe 时同时通知顶层页面执行 keyboard.lock()，避免短按 Esc 直接退出全屏
  fullscreen() {
    if (!Settings.data.kbLock) { this.syncKeyboardLock(false); return; }
    const el = document.documentElement;
    const kb = () => { this.syncKeyboardLock(true); };
    if (document.fullscreenElement) { kb(); return; }
    try {
      const p = el.requestFullscreen && el.requestFullscreen({ navigationUI: 'hide' });
      if (p && p.then) p.then(kb).catch(() => {});
    } catch (e) { /* 不支持全屏 */ }
  },
  exitFullscreen() {
    this.syncKeyboardLock(false);
    try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (e) { /* ignore */ }
  },
  lock() {
    const c = this.canvas;
    const handleLockErr = (err) => {
      // Chromium 退出指针锁定后有 ~1.25s 冷却期会抛 SecurityError，不应降级为拖拽模式
      if (err && err.name === 'SecurityError') {
        if (this.onLockCooldown) this.onLockCooldown();
        return;
      }
      if (this.onLockFail) this.onLockFail();
    };
    try {
      const p = Settings.data.rawInput ? c.requestPointerLock({ unadjustedMovement: true }) : c.requestPointerLock();
      if (p && p.catch) {
        p.catch((err) => {
          if (err && err.name === 'SecurityError') { handleLockErr(err); return; }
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

  isDown(code) { return this.down.has(code); },
  wasPressed(code) { return this.pressed.has(code); },
  takeMouse() { const r = [this.dx, this.dy]; this.dx = 0; this.dy = 0; return r; },
  endTick() { this.pressed.clear(); this.mPressed.fill(false); this.mReleased.fill(false); this.wheel = 0; },
};
