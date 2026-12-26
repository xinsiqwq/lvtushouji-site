'use strict';
// ======================================================================
//  core.js —— 常量 / 数学工具 / 设置 / 键位映射 / 零打断全屏输入 (Sandstorm v5.0)
// ======================================================================
const VERSION = '5.0.0';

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

// 房主负责裁决。HUD 和联机插值只读取当前回合的有效引信。
const C4Clock = Object.freeze({
  duration: 40,
  active(mode) {
    const b = mode && mode.bomb;
    return !!(b && mode.phase === 'live' && b.planted && !b.exploded && !b.defused);
  },
  format(seconds) {
    if (!Number.isFinite(seconds)) return '--:--';
    // 向上取整，避免引信还有余量就显示 0。
    const tenths = Math.ceil(Math.max(0, seconds) * 10);
    return tenths > 100 ? fmtTime(tenths / 10) : (tenths / 10).toFixed(1) + 's';
  },
});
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
const VALID_MODES = ['comp', 'wingman', 'tdm', 'ffa', 'armsrace', 'retake', 'range', 'zombie', 'parkour', 'knife_arena'];
const VALID_MAPS = ['dust', 'frost', 'harbor', 'mars', 'ship', 'skyline', 'biolab', 'orbital', 'citadel', 'iwanna'];
const VALID_KNIVES = ['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk'];
const VALID_CHARMS = ['none', 'charm_karambit', 'charm_mars', 'charm_he', 'charm_dice', 'charm_virus', 'charm_crown'];
const VALID_PARKOUR_TRACKS = ['hardcore'];
const VALID_DIFFS = ['easy', 'normal', 'hard', 'cosmic'];
const VALID_COLORBLIND = ['default', 'protanopia', 'deuteranopia', 'tritanopia'];
const VALID_PICKUP_EQUIP_MODES = ['always_equip', 'primary_only', 'keep_current'];
const VALID_WEATHER_PRESETS = ['default', 'noon', 'sunset', 'rainstorm', 'night', 'morning_fog', 'sandstorm'];
const OPTIC_SLOT_KEYS = ['reddot', 'holo', 'sniper1', 'sniper2'];
const DEFAULT_OPTIC_PROFILES = Object.freeze({
  reddot: Object.freeze({ color: '#4cff8a', centerDot: true, lineWidth: 1.0, sens: 1.0 }),
  holo: Object.freeze({ color: '#ff3428', centerDot: true, lineWidth: 1.0, sens: 1.0 }),
  sniper1: Object.freeze({ color: '#d8f4ff', centerDot: true, lineWidth: 1.0, sens: 1.0 }),
  sniper2: Object.freeze({ color: '#ff4838', centerDot: true, lineWidth: 1.0, sens: 1.0 }),
});
// Classic script mirror of sandstorm-catalog.ts (covered by the A04 parity test).
const SameLoadout = (() => {
  const kits = {
    pistol01: { primary: null, secondary: 'deagle', secondaryReserve: 35, helmet: false, nades: ['flash'] },
    rifle01: { primary: 'ak47', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: ['smoke', 'flash'] },
    smg01: { primary: 'p90', secondary: 'usp', secondaryReserve: 24, helmet: true, nades: ['flash', 'flash'] },
    shotgun01: { primary: 'xm1014', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: ['smoke', 'he'] },
    sniper01: { primary: 'awp', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: ['flash'] },
    light01: { primary: 'famas', secondary: 'glock', secondaryReserve: 40, helmet: false, nades: ['flash', 'smoke'] },
  };
  const ids = Object.keys(kits);
  for (const kit of Object.values(kits)) { Object.freeze(kit.nades); Object.freeze(kit); }
  return Object.freeze({
    version: 1, maxVersion: 2, supportedVersions: Object.freeze([1, 2]), kits: Object.freeze(kits),
    allowed(mode, muts) {
      return ['comp', 'wingman', 'retake'].includes(mode) &&
        !['randomgun', 'pistol', 'sniper', 'scout'].some(k => Array.isArray(muts) ? muts.includes(k) : muts && muts[k]);
    },
    draw(md) {
      const old = md.sameLoadout;
      if (old && old.round === md.round) return old;
      const pool = ids.filter(id => !old || id !== old.kitId);
      return this.state(md.round, pick(pool));
    },
    state(round, kitId) {
      return { enabled: true, rule: 'sameLoadout', round, kitId, kitVersion: this.version, buyLocked: true };
    },
    equip(a, state) {
      const k = kits[state.kitId];
      a.inv.primary = k.primary ? new WeaponInst(k.primary) : null;
      a.inv.secondary = new WeaponInst(k.secondary);
      a.inv.secondary.reserve = k.secondaryReserve;
      a.inv.zeus = null;
      a.inv.nades = emptyNades();
      for (const name of k.nades) a.inv.nades[name]++;
      a.armor = 100;
      a.helmet = k.helmet;
      a.lastPurchases = [];
    },
  });
})();

const VALID_MUTATORS = ['pistol', 'sniper', 'scout', 'hsonly', 'nadefest', 'vampire', 'bighead', 'randomgun'];
const KB_LOCK_KEYS = [
  'Escape', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyT', 'KeyF', 'KeyG', 'KeyC', 'KeyE', 'KeyB',
  'Space', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'Tab',
];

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
  voicePtt: 'KeyV',
};

const DEFAULT_SETTINGS = {
  sens: 1.6, zoomSens: 1.0, rawInput: true, invertY: false,
  moveMode: 'walk', slide: true, toggleCrouch: false, kbLock: true, autoFullscreen: true, knife: 'butterfly',
  map: 'dust', scopeMode: 'toggle', wheelMode: 'weapon', autoReload: true,
  lowGrav: false, specFirstPerson: true,
  crossStyle: 'static', crossSize: 5, crossGap: 3, crossThick: 2, crossColor: '#3dff7f', crossDot: false, crossOutline: true, crossFollow: false,
  hitmarker: true,
  vmFov: 68, vmX: 1, vmY: 1, vmZ: -1, vmBob: true, camBob: 1.0, leftHand: false,
  // 音频分轨与无障碍
  volume: 0.7, volSfx: 1.0, volAmb: 0.75, volUi: 0.85, muted: false, tinnitus: true, tinnitusOff: false,
  // 画面与分拆特效
  quality: 'high', glbModels: true, renderScale: 1.0, fov: 92, sharpness: 0.35, showFps: true, motionFx: true,
  adaptiveQuality: true, adaptiveDownMs: 22, adaptiveUpMs: 13.5, adaptiveRecoverySec: 6,
  weatherPreset: 'default',
  fxShake: true, fxGrain: true, fxVignette: true, fxWeather: true,
  reducedMotion: false, v8ReducedMotion: false,
  // 无障碍与 HUD 偏好
  darkFlash: false, hudScale: 1.0, radarZoom: 1.0, radarNorthLock: false, autoOpenBuy: true, colorblind: 'default',
  pickupEquipMode: 'always_equip',
  bombRingHud: true,
  opticProfiles: {
    reddot: { color: '#4cff8a', centerDot: true, lineWidth: 1.0, sens: 1.0 },
    holo: { color: '#ff3428', centerDot: true, lineWidth: 1.0, sens: 1.0 },
    sniper1: { color: '#d8f4ff', centerDot: true, lineWidth: 1.0, sens: 1.0 },
    sniper2: { color: '#ff4838', centerDot: true, lineWidth: 1.0, sens: 1.0 },
  },
  // 自定义键位
  binds: Object.assign({}, DEFAULT_BINDS),
  // 主菜单选项持久化
  lastMode: 'comp', lastTeam: 'CT', lastDiff: 'normal', lastSize: 5, mutators: [], sameLoadout: false,
  // v5.0 皮肤工坊 / 挂件 / 磨损 / 跑酷 / 悬赏与解锁
  wear: 0.08,
  charm: 'none',
  weaponCharms: {},
  weaponWear: {},
  loadout: { CT: { rifle: 'm4a4', pistol: 'usp' }, T: { rifle: 'ak47', pistol: 'glock' } },
  unlockedItems: { skins: [], charms: [], honors: [] },
  contracts: {},
  parkourTrack: 'hardcore',
  parkourBestMs: 0,
  killcamEnabled: true,
  // 持久进度与藏品（Settings.reset 不清除）
  skins: {},
  stattrak: {},
  rangeBest: { kills: 0, hsRate: 0, avgMs: 0 },
};

function normUnlockedItems(u) {
  const src = u && typeof u === 'object' ? u : {};
  const cleanArr = (arr) => Array.isArray(arr) ? Array.from(new Set(arr.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))) : [];
  const out = {
    skins: cleanArr(src.skins),
    charms: cleanArr(src.charms),
    honors: cleanArr(src.honors),
  };
  if (src.adminGranted && typeof src.adminGranted === 'object') {
    out.adminGranted = {
      skins: cleanArr(src.adminGranted.skins),
      charms: cleanArr(src.adminGranted.charms),
      honors: cleanArr(src.adminGranted.honors),
    };
  }
  return out;
}
function normWeaponWear(ww) {
  const out = {};
  if (!ww || typeof ww !== 'object') return out;
  for (const k of Object.keys(ww)) {
    const n = Number(ww[k]);
    if (Number.isFinite(n)) out[k] = Math.round(clamp(n, 0, 0.75) * 1000) / 1000;
  }
  return out;
}
function normWeaponCharms(wc) {
  const out = {};
  if (!wc || typeof wc !== 'object') return out;
  for (const k of Object.keys(wc)) {
    const v = typeof wc[k] === 'string' ? wc[k] : 'none';
    if (VALID_CHARMS.includes(v) && v !== 'none') out[k] = v;
  }
  return out;
}
function normLoadout(lo) {
  const src = lo && typeof lo === 'object' ? lo : {};
  const ct = src.CT && typeof src.CT === 'object' ? src.CT : {};
  const t = src.T && typeof src.T === 'object' ? src.T : {};
  return {
    CT: {
      rifle: typeof ct.rifle === 'string' && ct.rifle ? ct.rifle : 'm4a4',
      pistol: typeof ct.pistol === 'string' && ct.pistol ? ct.pistol : 'usp',
    },
    T: {
      rifle: typeof t.rifle === 'string' && t.rifle ? t.rifle : 'ak47',
      pistol: typeof t.pistol === 'string' && t.pistol ? t.pistol : 'glock',
    },
  };
}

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

function normHexColor(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const s = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
  }
  return fallback;
}
function normOpticSlot(slot, raw, fallbackSens) {
  const def = DEFAULT_OPTIC_PROFILES[slot] || DEFAULT_OPTIC_PROFILES.reddot;
  const src = raw && typeof raw === 'object' ? raw : {};
  const lwRaw = Number(src.lineWidth);
  const sensBase = Number.isFinite(Number(fallbackSens)) ? clamp(Number(fallbackSens), 0.2, 2.5) : def.sens;
  const sensRaw = src.sens !== undefined ? Number(src.sens) : sensBase;
  return {
    color: normHexColor(src.color, def.color),
    centerDot: src.centerDot !== undefined ? !!src.centerDot : def.centerDot,
    lineWidth: Math.round(clamp(Number.isFinite(lwRaw) ? lwRaw : def.lineWidth, 0.5, 3.0) * 100) / 100,
    sens: Math.round(clamp(Number.isFinite(sensRaw) ? sensRaw : sensBase, 0.2, 2.5) * 100) / 100,
  };
}
function normOpticProfiles(raw, fallbackSens) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (let i = 0; i < OPTIC_SLOT_KEYS.length; i++) {
    const slot = OPTIC_SLOT_KEYS[i];
    out[slot] = normOpticSlot(slot, src[slot], fallbackSens);
  }
  return out;
}
function normPickupEquipMode(val) {
  return VALID_PICKUP_EQUIP_MODES.includes(val) ? val : DEFAULT_SETTINGS.pickupEquipMode;
}

const Settings = {
  defaults: DEFAULT_SETTINGS,
  defaultBinds: DEFAULT_BINDS,
  defaultOpticProfiles: DEFAULT_OPTIC_PROFILES,
  _prevTinnitus: DEFAULT_SETTINGS.tinnitus,
  _prevTinnitusOff: DEFAULT_SETTINGS.tinnitusOff,
  _prevReducedMotion: DEFAULT_SETTINGS.reducedMotion,
  _prevV8ReducedMotion: DEFAULT_SETTINGS.v8ReducedMotion,
  data: Object.assign({}, DEFAULT_SETTINGS, {
    binds: Object.assign({}, DEFAULT_BINDS),
    opticProfiles: normOpticProfiles(DEFAULT_OPTIC_PROFILES),
    mutators: [],
    skins: {},
    stattrak: {},
    weaponCharms: {},
    weaponWear: {},
    loadout: normLoadout(DEFAULT_SETTINGS.loadout),
    unlockedItems: { skins: [], charms: [], honors: [] },
    contracts: {},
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
        this.data.sameLoadout = !!parsed && parsed.sameLoadout === true;
        this.data.mutators = normMutators(parsed && parsed.mutators);
        this.data.weaponCharms = normWeaponCharms(parsed && parsed.weaponCharms);
        this.data.weaponWear = normWeaponWear(parsed && parsed.weaponWear);
        this.data.loadout = normLoadout(parsed && parsed.loadout);
        this.data.unlockedItems = normUnlockedItems(parsed && parsed.unlockedItems);
        this.data.contracts = (parsed && parsed.contracts && typeof parsed.contracts === 'object') ? Object.assign({}, parsed.contracts) : {};
        // 兼容旧版单一 motionFx 开关：若用户旧档关闭了 motionFx 且尚未独立配置分项，则继承关闭
        if (parsed && parsed.motionFx === false) {
          if (parsed.fxShake === undefined) this.data.fxShake = false;
          if (parsed.fxGrain === undefined) this.data.fxGrain = false;
          if (parsed.fxVignette === undefined) this.data.fxVignette = false;
          if (parsed.fxWeather === undefined) this.data.fxWeather = false;
        }
        // v5.0 迁移：未显式配置 autoFullscreen 时默认开启全屏与键盘锁防误触
        if (parsed && parsed.autoFullscreen === undefined) this.data.autoFullscreen = true;
      }
      // 早期版本的取值已废弃，未知值回落到默认
      if (this.data.moveMode !== 'walk' && this.data.moveMode !== 'sprint') this.data.moveMode = DEFAULT_SETTINGS.moveMode;
      if (this.data.scopeMode !== 'toggle' && this.data.scopeMode !== 'hold') this.data.scopeMode = DEFAULT_SETTINGS.scopeMode;
      if (this.data.wheelMode !== 'weapon' && this.data.wheelMode !== 'jump') this.data.wheelMode = DEFAULT_SETTINGS.wheelMode;
      if (!VALID_COLORBLIND.includes(this.data.colorblind)) this.data.colorblind = 'default';
      if (!VALID_MODES.includes(this.data.lastMode)) this.data.lastMode = 'comp';
      if (!VALID_MAPS.includes(this.data.map)) this.data.map = 'dust';
      if (!VALID_KNIVES.includes(this.data.knife)) this.data.knife = 'butterfly';
      if (!VALID_CHARMS.includes(this.data.charm)) this.data.charm = 'none';
      this.data.parkourTrack = 'hardcore';
      if (this.data.lastTeam !== 'CT' && this.data.lastTeam !== 'T') this.data.lastTeam = 'CT';
      if (!VALID_DIFFS.includes(this.data.lastDiff)) this.data.lastDiff = 'normal';
      const ls = Math.round(Number(this.data.lastSize));
      this.data.lastSize = Number.isFinite(ls) ? clamp(ls, 1, 5) : 5;
      if (!this.data.skins || typeof this.data.skins !== 'object') this.data.skins = {};
      this.data.stattrak = normStatTrak(this.data.stattrak);
      this.data.rangeBest = normRangeBest(this.data.rangeBest);
      this.data.binds = normBinds(this.data.binds);
      this.data.mutators = normMutators(this.data.mutators);
      this.data.weaponCharms = normWeaponCharms(this.data.weaponCharms);
      this.data.weaponWear = normWeaponWear(this.data.weaponWear);
      this.data.loadout = normLoadout(this.data.loadout);
      this.data.unlockedItems = normUnlockedItems(this.data.unlockedItems);
      if (!this.data.contracts || typeof this.data.contracts !== 'object') this.data.contracts = {};
      this.data.kbLock = this.data.kbLock !== false;
      this.data.autoFullscreen = this.data.autoFullscreen !== false;
      this.data.killcamEnabled = this.data.killcamEnabled !== false;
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
      this.data.adaptiveQuality = this.data.adaptiveQuality !== false;
      if (!VALID_WEATHER_PRESETS.includes(this.data.weatherPreset)) this.data.weatherPreset = DEFAULT_SETTINGS.weatherPreset;
      this.data.darkFlash = !!this.data.darkFlash;
      this.data.muted = !!this.data.muted;
      this.data.pickupEquipMode = normPickupEquipMode(this.data.pickupEquipMode);
      this.data.bombRingHud = this.data.bombRingHud !== false;
      // T03 迁移：旧档未含 opticProfiles 时，以旧全局 zoomSens 作为四档灵敏度初始回退值
      const legacyZoomSens = (parsed && parsed.opticProfiles === undefined && parsed.zoomSens !== undefined && Number.isFinite(Number(parsed.zoomSens)))
        ? clamp(Number(parsed.zoomSens), 0.2, 2.5)
        : undefined;
      this.data.opticProfiles = normOpticProfiles(parsed ? parsed.opticProfiles : this.data.opticProfiles, legacyZoomSens);
      // F01 迁移：双向兼容 tinnitus 与旧键 tinnitusOff
      if (parsed && parsed.tinnitus !== undefined) {
        this.data.tinnitus = !!parsed.tinnitus;
        this.data.tinnitusOff = !this.data.tinnitus;
      } else if (parsed && parsed.tinnitusOff !== undefined) {
        this.data.tinnitusOff = !!parsed.tinnitusOff;
        this.data.tinnitus = !this.data.tinnitusOff;
      } else {
        this.data.tinnitus = this.data.tinnitus !== false && !this.data.tinnitusOff;
        this.data.tinnitusOff = !this.data.tinnitus;
      }
      // F01 迁移：双向兼容 reducedMotion 与旧键 v8ReducedMotion
      if (parsed && parsed.reducedMotion !== undefined) {
        this.data.reducedMotion = !!parsed.reducedMotion;
        this.data.v8ReducedMotion = this.data.reducedMotion;
      } else if (parsed && parsed.v8ReducedMotion !== undefined) {
        this.data.v8ReducedMotion = !!parsed.v8ReducedMotion;
        this.data.reducedMotion = this.data.v8ReducedMotion;
      } else {
        this.data.reducedMotion = !!(this.data.reducedMotion || this.data.v8ReducedMotion);
        this.data.v8ReducedMotion = this.data.reducedMotion;
      }
      this._prevTinnitus = this.data.tinnitus;
      this._prevTinnitusOff = this.data.tinnitusOff;
      this._prevReducedMotion = this.data.reducedMotion;
      this._prevV8ReducedMotion = this.data.v8ReducedMotion;
      this.data.radarNorthLock = !!this.data.radarNorthLock;
      this.data.autoOpenBuy = this.data.autoOpenBuy !== false;
      this.data.motionFx = !!(this.data.fxShake || this.data.fxGrain || this.data.fxVignette || this.data.fxWeather);
    this.data.adaptiveQuality = this.data.adaptiveQuality !== false;
    this.data.adaptiveDownMs = Number.isFinite(Number(this.data.adaptiveDownMs))
      ? clamp(Number(this.data.adaptiveDownMs), 14, 60)
      : DEFAULT_SETTINGS.adaptiveDownMs;
    this.data.adaptiveUpMs = Number.isFinite(Number(this.data.adaptiveUpMs))
      ? clamp(Number(this.data.adaptiveUpMs), 5, 40)
      : DEFAULT_SETTINGS.adaptiveUpMs;
    if (this.data.adaptiveUpMs >= this.data.adaptiveDownMs - 1) {
      this.data.adaptiveUpMs = Math.max(5, Math.round((this.data.adaptiveDownMs - 2) * 10) / 10);
    }
    this.data.adaptiveRecoverySec = Number.isFinite(Number(this.data.adaptiveRecoverySec))
      ? clamp(Number(this.data.adaptiveRecoverySec), 1, 30)
      : DEFAULT_SETTINGS.adaptiveRecoverySec;
    if (!VALID_WEATHER_PRESETS.includes(this.data.weatherPreset)) this.data.weatherPreset = DEFAULT_SETTINGS.weatherPreset;

      const numClamp = (k, mn, mx, def) => {
        const n = Number(this.data[k]);
        this.data[k] = Number.isFinite(n) ? clamp(n, mn, mx) : def;
      };
      numClamp('wear', 0, 0.75, DEFAULT_SETTINGS.wear);
      numClamp('parkourBestMs', 0, 3600000, 0);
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
      numClamp('adaptiveDownMs', 14, 60, DEFAULT_SETTINGS.adaptiveDownMs);
      numClamp('adaptiveUpMs', 5, 40, DEFAULT_SETTINGS.adaptiveUpMs);
      if (this.data.adaptiveUpMs >= this.data.adaptiveDownMs - 1) {
        this.data.adaptiveUpMs = Math.max(5, Math.round((this.data.adaptiveDownMs - 2) * 10) / 10);
      }
      numClamp('adaptiveRecoverySec', 1, 30, DEFAULT_SETTINGS.adaptiveRecoverySec);
    } catch (e) { /* 隐私模式等 */ }
  },
  getWear(wid) {
    if (wid && this.data.weaponWear && typeof this.data.weaponWear[wid] === 'number') {
      return clamp(this.data.weaponWear[wid], 0, 0.75);
    }
    return clamp(Number(this.data.wear != null ? this.data.wear : 0.08), 0, 0.75);
  },
  setWear(wid, val) {
    const v = Math.round(clamp(Number(val) || 0, 0, 0.75) * 1000) / 1000;
    if (wid) {
      if (!this.data.weaponWear || typeof this.data.weaponWear !== 'object') this.data.weaponWear = {};
      this.data.weaponWear[wid] = v;
    } else {
      this.data.wear = v;
    }
    this.save();
    return v;
  },
  getCharm(wid) {
    if (wid && this.data.weaponCharms && VALID_CHARMS.includes(this.data.weaponCharms[wid])) {
      return this.data.weaponCharms[wid];
    }
    return VALID_CHARMS.includes(this.data.charm) ? this.data.charm : 'none';
  },
  setCharm(wid, charmId) {
    const cid = VALID_CHARMS.includes(charmId) ? charmId : 'none';
    if (wid) {
      if (!this.data.weaponCharms || typeof this.data.weaponCharms !== 'object') this.data.weaponCharms = {};
      if (cid === 'none') delete this.data.weaponCharms[wid];
      else this.data.weaponCharms[wid] = cid;
    } else {
      this.data.charm = cid;
    }
    this.save();
    return cid;
  },
  getOpticProfile(slot) {
    const key = OPTIC_SLOT_KEYS.includes(slot) ? slot : 'reddot';
    if (!this.data.opticProfiles || typeof this.data.opticProfiles !== 'object') {
      this.data.opticProfiles = normOpticProfiles(DEFAULT_OPTIC_PROFILES);
    }
    this.data.opticProfiles[key] = normOpticSlot(key, this.data.opticProfiles[key]);
    return Object.assign({}, this.data.opticProfiles[key]);
  },
  setOpticProfile(slot, patch) {
    const key = OPTIC_SLOT_KEYS.includes(slot) ? slot : 'reddot';
    const cur = this.getOpticProfile(key);
    const next = normOpticSlot(key, Object.assign({}, cur, patch && typeof patch === 'object' ? patch : {}));
    this.data.opticProfiles[key] = next;
    this.save();
    return Object.assign({}, next);
  },
  resetOpticProfiles(slot) {
    if (slot && OPTIC_SLOT_KEYS.includes(slot)) {
      if (!this.data.opticProfiles || typeof this.data.opticProfiles !== 'object') {
        this.data.opticProfiles = normOpticProfiles(DEFAULT_OPTIC_PROFILES);
      }
      this.data.opticProfiles[slot] = normOpticSlot(slot, DEFAULT_OPTIC_PROFILES[slot]);
    } else {
      this.data.opticProfiles = normOpticProfiles(DEFAULT_OPTIC_PROFILES);
    }
    this.save();
    return this.data.opticProfiles;
  },
  save() {
    this.data.motionFx = !!(this.data.fxShake || this.data.fxGrain || this.data.fxVignette || this.data.fxWeather);
    this.data.adaptiveQuality = this.data.adaptiveQuality !== false;
    this.data.adaptiveDownMs = Number.isFinite(Number(this.data.adaptiveDownMs))
      ? clamp(Number(this.data.adaptiveDownMs), 14, 60)
      : DEFAULT_SETTINGS.adaptiveDownMs;
    this.data.adaptiveUpMs = Number.isFinite(Number(this.data.adaptiveUpMs))
      ? clamp(Number(this.data.adaptiveUpMs), 5, 40)
      : DEFAULT_SETTINGS.adaptiveUpMs;
    if (this.data.adaptiveUpMs >= this.data.adaptiveDownMs - 1) {
      this.data.adaptiveUpMs = Math.max(5, Math.round((this.data.adaptiveDownMs - 2) * 10) / 10);
    }
    this.data.adaptiveRecoverySec = Number.isFinite(Number(this.data.adaptiveRecoverySec))
      ? clamp(Number(this.data.adaptiveRecoverySec), 1, 30)
      : DEFAULT_SETTINGS.adaptiveRecoverySec;
    if (!VALID_WEATHER_PRESETS.includes(this.data.weatherPreset)) this.data.weatherPreset = DEFAULT_SETTINGS.weatherPreset;
    this.data.pickupEquipMode = normPickupEquipMode(this.data.pickupEquipMode);
    this.data.bombRingHud = this.data.bombRingHud !== false;
    this.data.opticProfiles = normOpticProfiles(this.data.opticProfiles);
    if (this.data.tinnitus !== this._prevTinnitus) {
      this.data.tinnitus = !!this.data.tinnitus;
      this.data.tinnitusOff = !this.data.tinnitus;
    } else if (this.data.tinnitusOff !== this._prevTinnitusOff) {
      this.data.tinnitusOff = !!this.data.tinnitusOff;
      this.data.tinnitus = !this.data.tinnitusOff;
    }
    this._prevTinnitus = this.data.tinnitus;
    this._prevTinnitusOff = this.data.tinnitusOff;
    if (this.data.reducedMotion !== this._prevReducedMotion) {
      this.data.reducedMotion = !!this.data.reducedMotion;
      this.data.v8ReducedMotion = this.data.reducedMotion;
    } else if (this.data.v8ReducedMotion !== this._prevV8ReducedMotion) {
      this.data.v8ReducedMotion = !!this.data.v8ReducedMotion;
      this.data.reducedMotion = this.data.v8ReducedMotion;
    }
    this._prevReducedMotion = this.data.reducedMotion;
    this._prevV8ReducedMotion = this.data.v8ReducedMotion;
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
      merged.weaponCharms = normWeaponCharms(Object.assign({}, this.data.weaponCharms || {}, (cloud.weaponCharms && typeof cloud.weaponCharms === 'object') ? cloud.weaponCharms : {}));
      merged.weaponWear = normWeaponWear(Object.assign({}, this.data.weaponWear || {}, (cloud.weaponWear && typeof cloud.weaponWear === 'object') ? cloud.weaponWear : {}));
      merged.loadout = normLoadout(cloud.loadout || this.data.loadout);
      const localU = normUnlockedItems(this.data.unlockedItems);
      const cloudU = normUnlockedItems(cloud.unlockedItems);
      merged.unlockedItems = normUnlockedItems({
        skins: [...localU.skins, ...cloudU.skins],
        charms: [...localU.charms, ...cloudU.charms],
        honors: [...localU.honors, ...cloudU.honors],
        adminGranted: cloudU.adminGranted || localU.adminGranted,
      });
      merged.contracts = Object.assign({}, (this.data.contracts && typeof this.data.contracts === 'object') ? this.data.contracts : {}, (cloud.contracts && typeof cloud.contracts === 'object') ? cloud.contracts : {});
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
      if (!VALID_MAPS.includes(merged.map)) merged.map = 'dust';
      if (!VALID_KNIVES.includes(merged.knife)) merged.knife = 'butterfly';
      if (!VALID_CHARMS.includes(merged.charm)) merged.charm = 'none';
      merged.parkourTrack = 'hardcore';
      if (merged.lastTeam !== 'CT' && merged.lastTeam !== 'T') merged.lastTeam = 'CT';
      if (!VALID_DIFFS.includes(merged.lastDiff)) merged.lastDiff = 'normal';
      const ls = Math.round(Number(merged.lastSize));
      merged.lastSize = Number.isFinite(ls) ? clamp(ls, 1, 5) : 5;
      merged.wear = clamp(Number(merged.wear != null ? merged.wear : DEFAULT_SETTINGS.wear), 0, 0.75);
      const lPb = Math.max(0, Math.round(Number(this.data.parkourBestMs) || 0));
      const cPb = Math.max(0, Math.round(Number(cloud.parkourBestMs) || 0));
      merged.parkourBestMs = lPb > 0 && cPb > 0 ? Math.min(lPb, cPb) : Math.max(lPb, cPb);
      if (this.data.qualityChosen) merged.qualityChosen = true;
      merged.glbModels = merged.glbModels !== false;
      merged.adaptiveQuality = merged.adaptiveQuality !== false;
      merged.adaptiveDownMs = Number.isFinite(Number(merged.adaptiveDownMs))
        ? clamp(Number(merged.adaptiveDownMs), 14, 60)
        : DEFAULT_SETTINGS.adaptiveDownMs;
      merged.adaptiveUpMs = Number.isFinite(Number(merged.adaptiveUpMs))
        ? clamp(Number(merged.adaptiveUpMs), 5, 40)
        : DEFAULT_SETTINGS.adaptiveUpMs;
      if (merged.adaptiveUpMs >= merged.adaptiveDownMs - 1) {
        merged.adaptiveUpMs = Math.max(5, Math.round((merged.adaptiveDownMs - 2) * 10) / 10);
      }
      merged.adaptiveRecoverySec = Number.isFinite(Number(merged.adaptiveRecoverySec))
        ? clamp(Number(merged.adaptiveRecoverySec), 1, 30)
        : DEFAULT_SETTINGS.adaptiveRecoverySec;
      if (!VALID_WEATHER_PRESETS.includes(merged.weatherPreset)) merged.weatherPreset = DEFAULT_SETTINGS.weatherPreset;
      merged.pickupEquipMode = normPickupEquipMode(merged.pickupEquipMode);
      merged.bombRingHud = merged.bombRingHud !== false;
      const cloudZoomFallback = (cloud.opticProfiles === undefined && !this.data.opticProfiles && cloud.zoomSens !== undefined && Number.isFinite(Number(cloud.zoomSens)))
        ? clamp(Number(cloud.zoomSens), 0.2, 2.5)
        : undefined;
      merged.opticProfiles = normOpticProfiles(
        cloud.opticProfiles !== undefined ? cloud.opticProfiles : this.data.opticProfiles,
        cloudZoomFallback
      );
      if (cloud.tinnitus !== undefined) {
        merged.tinnitus = !!cloud.tinnitus;
        merged.tinnitusOff = !merged.tinnitus;
      } else if (cloud.tinnitusOff !== undefined) {
        merged.tinnitusOff = !!cloud.tinnitusOff;
        merged.tinnitus = !merged.tinnitusOff;
      } else {
        merged.tinnitus = merged.tinnitus !== false && !merged.tinnitusOff;
        merged.tinnitusOff = !merged.tinnitus;
      }
      if (cloud.reducedMotion !== undefined) {
        merged.reducedMotion = !!cloud.reducedMotion;
        merged.v8ReducedMotion = merged.reducedMotion;
      } else if (cloud.v8ReducedMotion !== undefined) {
        merged.v8ReducedMotion = !!cloud.v8ReducedMotion;
        merged.reducedMotion = merged.v8ReducedMotion;
      } else {
        merged.reducedMotion = !!(merged.reducedMotion || merged.v8ReducedMotion);
        merged.v8ReducedMotion = merged.reducedMotion;
      }
      merged.motionFx = !!(merged.fxShake || merged.fxGrain || merged.fxVignette || merged.fxWeather);
      this.data = merged;
      this._prevTinnitus = this.data.tinnitus;
      this._prevTinnitusOff = this.data.tinnitusOff;
      this._prevReducedMotion = this.data.reducedMotion;
      this._prevV8ReducedMotion = this.data.v8ReducedMotion;
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.data)); } catch (e) { /* ignore */ }
      for (const f of this.listeners) f(this.data);
    } finally {
      if (typeof SandstormAccount !== 'undefined') SandstormAccount._applyingCloud = prevApplying;
    }
  },
  // 重置玩法/画质/音频/键位/HUD，但永不清空玩家已装备皮肤、挂件、磨损、刀具、StatTrak、解锁项、合约、靶场/跑酷纪录与自动画质检测标记
  reset() {
    const keepSkins = Object.assign({}, (this.data && this.data.skins) || {});
    const keepKnife = (this.data && VALID_KNIVES.includes(this.data.knife)) ? this.data.knife : DEFAULT_SETTINGS.knife;
    const keepSt = normStatTrak(this.data && this.data.stattrak);
    const keepRb = normRangeBest(this.data && this.data.rangeBest);
    const keepQC = !!(this.data && this.data.qualityChosen);
    const keepWear = this.data && typeof this.data.wear === 'number' ? clamp(this.data.wear, 0, 0.75) : DEFAULT_SETTINGS.wear;
    const keepCharm = (this.data && VALID_CHARMS.includes(this.data.charm)) ? this.data.charm : 'none';
    const keepWC = normWeaponCharms(this.data && this.data.weaponCharms);
    const keepWW = normWeaponWear(this.data && this.data.weaponWear);
    const keepLoadout = normLoadout(this.data && this.data.loadout);
    const keepUnlocked = normUnlockedItems(this.data && this.data.unlockedItems);
    const keepContracts = Object.assign({}, (this.data && this.data.contracts) || {});
    const keepParkourBest = Math.max(0, Math.round(Number(this.data && this.data.parkourBestMs) || 0));
    this.data = Object.assign({}, DEFAULT_SETTINGS, {
      binds: Object.assign({}, DEFAULT_BINDS),
      opticProfiles: normOpticProfiles(DEFAULT_OPTIC_PROFILES),
      mutators: [],
      skins: keepSkins,
      knife: keepKnife,
      stattrak: keepSt,
      rangeBest: keepRb,
      qualityChosen: keepQC,
      wear: keepWear,
      charm: keepCharm,
      weaponCharms: keepWC,
      weaponWear: keepWW,
      loadout: keepLoadout,
      unlockedItems: keepUnlocked,
      contracts: keepContracts,
      parkourBestMs: keepParkourBest,
    });
    this._prevTinnitus = this.data.tinnitus;
    this._prevTinnitusOff = this.data.tinnitusOff;
    this._prevReducedMotion = this.data.reducedMotion;
    this._prevV8ReducedMotion = this.data.v8ReducedMotion;
    this.save();
  },
  resetBinds() {
    this.data.binds = Object.assign({}, DEFAULT_BINDS);
    this.save();
  },
  resetSkins() {
    this.data.skins = {};
    this.data.weaponCharms = {};
    this.data.weaponWear = {};
    this.data.charm = 'none';
    this.data.wear = DEFAULT_SETTINGS.wear;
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
  onFullscreenChange: null,
  onFsTransitionUnlock: null,
  cursorX: 0, cursorY: 0,  // 虚拟光标(购买菜单)
  lastBuyEscT: -1e9,
  _lastUnlockT: -1e9,
  _fsTransitionUntil: 0,   // 全屏过渡 650ms 防抖护盾时间戳
  _explicitEscT: -1e9,     // 显式按下 Esc 的时间戳
  _hostFullscreen: false,
  _hostKbLocked: false,
  _parentManagesFullscreen: false,
  _fsRelockScheduled: false,

  isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement || this._hostFullscreen);
  },
  isFsTransitioning() {
    return performance.now() < this._fsTransitionUntil;
  },
  markFsTransition(ms = 650) {
    this._fsTransitionUntil = Math.max(this._fsTransitionUntil, performance.now() + ms);
  },
  _postParent(payload) {
    try {
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        const origin = (typeof location !== 'undefined' && location.origin && location.origin !== 'null') ? location.origin : '*';
        window.parent.postMessage(payload, origin);
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  },

  isTyping() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  },
  isInteractive() {
    if (typeof HUD !== 'undefined' && HUD.isChatOpen) return false;
    if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen()) {
      return false;
    }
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
        if (this.isGameActive() && !this.isTyping()) {
          // 保留开发者工具
          if (e.code === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === 'KeyI' || e.code === 'KeyJ'))) {
            return;
          }
          // 窗口化非全屏下抑制 Ctrl+W/D/S/R/T/F/G/A/C/Tab、Alt+方向键、Backspace 与 F1/F2 防止 Edge 误关标签页或后退退出
          const ctrlDanger = (e.ctrlKey || e.metaKey) && (
            e.code === 'KeyW' || e.code === 'KeyD' || e.code === 'KeyS' || e.code === 'KeyR' ||
            e.code === 'KeyT' || e.code === 'KeyF' || e.code === 'KeyG' || e.code === 'KeyA' ||
            e.code === 'KeyC' || e.code === 'Tab'
          );
          const altNav = e.altKey && (e.code === 'ArrowLeft' || e.code === 'ArrowRight');
          if (ctrlDanger || altNav || e.code === 'Backspace' || e.code === 'AltLeft' || e.code === 'AltRight' || e.code === 'F1' || e.code === 'F2') {
            e.preventDefault();
          }
          // 联机自动重赛/开局时非房主端无鼠标手势会导致指针未自动锁定；玩家首次按移动/跳跃/蹲伏键时利用合法键盘用户激活自动回锁并立即响应
          const isMoveResumeKey =
            !composing && !e.ctrlKey && !e.metaKey && !e.altKey &&
            (e.code === this.codeFor('fwd') || e.code === this.codeFor('back') ||
              e.code === this.codeFor('left') || e.code === this.codeFor('right') ||
              e.code === this.codeFor('jump') || e.code === this.codeFor('duck') ||
              e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD');
          const uiBlocking =
            (typeof Engine !== 'undefined' && (Engine.paused || (Engine.armory && Engine.armory.open))) ||
            (typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen)) ||
            (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.isOpen === 'function' && FeedbackReporter.isOpen());
          if (isMoveResumeKey && !uiBlocking) {
            this.focusCanvas();
            this.lock({ skipFullscreen: true });
            if (!e.repeat && !this.down.has(e.code)) {
              this.pressed.add(e.code);
              if (typeof CounterStrafeDrill !== 'undefined' && CounterStrafeDrill.isActive && CounterStrafeDrill.isActive()) {
                CounterStrafeDrill.onKeyEvent(e.code, true, performance.now(), Settings.data && Settings.data.binds);
              }
            }
            this.down.add(e.code);
            e.preventDefault();
            return;
          }
        }
        return;
      }
      if (!e.code || e.code === 'Unidentified') return;
      if (e.code === 'Escape') {
        e.preventDefault();
        if (e.repeat) return;
        this._explicitEscT = performance.now();
        if (typeof HUD !== 'undefined' && HUD.isChatOpen) {
          if (typeof HUD.closeChat === 'function') HUD.closeChat(true);
          return;
        }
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
      if (!e.repeat) {
        this.down.add(e.code);
        this.pressed.add(e.code);
        if (typeof CounterStrafeDrill !== 'undefined' && CounterStrafeDrill.isActive && CounterStrafeDrill.isActive()) {
          CounterStrafeDrill.onKeyEvent(e.code, true, performance.now(), Settings.data && Settings.data.binds);
        }
      }
    }, true);

    window.addEventListener('keyup', (e) => {
      if (e.code) {
        this.down.delete(e.code);
        if (typeof CounterStrafeDrill !== 'undefined' && CounterStrafeDrill.isActive && CounterStrafeDrill.isActive()) {
          CounterStrafeDrill.onKeyEvent(e.code, false, performance.now(), Settings.data && Settings.data.binds);
        }
      }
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
        if (typeof HUD !== 'undefined' && HUD.isChatOpen) return;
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

    const isEditableOutsideLock = (t) => !this.locked && !!(
      t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || (t.closest && (t.closest('#fatal') || t.closest('#feedbackModal'))))
    );
    const isSideBackForwardBlocked = (e) =>
      (e.button === 3 || e.button === 4) &&
      (this.locked || this.softActive || !!this.keyCapture || this.isGameActive());
    const isRightGestureBlocked = (e) => {
      const isRight = e.button === 2 || ((e.buttons & 2) !== 0);
      if (!isRight) return false;
      if (isEditableOutsideLock(e.target)) return false;
      return this.locked || this.softActive || this.isGameActive();
    };

    const blockMatchPointerGesture = (e) => {
      if (isSideBackForwardBlocked(e) || isRightGestureBlocked(e)) {
        e.preventDefault();
      }
    };
    document.addEventListener('pointerdown', blockMatchPointerGesture, true);
    document.addEventListener('pointermove', blockMatchPointerGesture, true);
    document.addEventListener('pointerup', blockMatchPointerGesture, true);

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
      // 对局中非输入区域的右键按下始终拦截默认行为，降低 Edge 右键鼠标手势误触“后退/关页”风险
      if ((e.button === 2 && this.isGameActive() && !isEditableOutsideLock(e.target)) || isRightGestureBlocked(e)) {
        e.preventDefault();
      }
      if (this.locked) {
        if (document.activeElement !== this.canvas) this.focusCanvas();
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
      if (isSideBackForwardBlocked(e) || isRightGestureBlocked(e)) {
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
        return;
      }
      if (isRightGestureBlocked(e)) {
        e.preventDefault();
      }
    }, true);

    document.addEventListener('dragstart', (e) => {
      if (isEditableOutsideLock(e.target)) return;
      if (this.locked || this.softActive || this.isGameActive() || e.target === this.canvas) {
        e.preventDefault();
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

    // 对局中、游戏画布、指针锁定态或战内购买/轮盘面板在捕获阶段拦截右键菜单，允许大厅输入框与报错框正常右键粘贴/复制
    document.addEventListener('contextmenu', (e) => {
      const t = e.target;
      if (isEditableOutsideLock(t)) return;
      if (this.locked || this.softActive || this.isGameActive() || t === this.canvas || (t && t.closest && t.closest('#buymenu, #radioWheel'))) {
        e.preventDefault();
      }
    }, true);

    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (this.locked) {
        this.skipMoves = 1;
        this._clearSoftFire();
        this.dragging = false; this.dragBtn = -1; this.wheelAcc = 0;
        this._fsRelockScheduled = false;
        // 每次重新锁定指针时若已在全屏，立即续期 Keyboard Lock（防止 Edge 掉锁再锁后 Ctrl+W 穿透）
        if (this.isFullscreen() && Settings.data.kbLock !== false) {
          this.syncKeyboardLock(true);
        }
        if (this.onLock) this.onLock();
      } else {
        const now = performance.now();
        this._lastUnlockT = now;
        this._clearSoftFire();
        this.down.clear(); this.mouse.fill(false); this.dragging = false; this.dragBtn = -1; this.wheelAcc = 0;
        const explicitEsc = (now - this._explicitEscT) < 280;
        const inFsShield = now < this._fsTransitionUntil;
        if (was && inFsShield && !explicitEsc) {
          // 650ms 全屏过渡重排防抖护盾：屏蔽假掉锁自暂停，尝试下一帧静默续锁并退化为轻量微提示条
          if (!this._fsRelockScheduled && typeof requestAnimationFrame === 'function') {
            this._fsRelockScheduled = true;
            requestAnimationFrame(() => {
              this._fsRelockScheduled = false;
              if (!this.locked && this.isGameActive() && typeof Engine !== 'undefined' && !Engine.paused && !(typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen))) {
                this.lock({ skipFullscreen: true, silentRelock: true });
              }
            });
          }
          if (this.onFsTransitionUnlock) this.onFsTransitionUnlock();
          return;
        }
        if (was && this.onUnlock) this.onUnlock({ explicitEsc, inFsShield });
      }
    });

    document.addEventListener('pointerlockerror', () => {
      if (this.isFsTransitioning()) {
        if (this.onFsTransitionUnlock) this.onFsTransitionUnlock();
        return;
      }
      if (performance.now() - this._lastUnlockT < 1450) {
        if (this.onLockCooldown) this.onLockCooldown();
      } else if (this.onLockFail) {
        this.onLockFail();
      }
    });

    const handleFsNotify = () => {
      this.markFsTransition(1200);
      const fsActive = this.isFullscreen();
      const wantKb = fsActive && Settings.data.kbLock !== false;
      this.syncKeyboardLock(wantKb);
      if (typeof this.onFullscreenChange === 'function') {
        this.onFullscreenChange(fsActive, wantKb || this._hostKbLocked);
      }
    };
    document.addEventListener('fullscreenchange', handleFsNotify);
    document.addEventListener('webkitfullscreenchange', handleFsNotify);
    // 对局中窗口/iframe 尺寸突变（宿主全屏动画、任务栏/侧边栏弹出）同步激活防抖护盾，屏蔽假掉锁自暂停
    window.addEventListener('resize', () => {
      if (this.isGameActive()) this.markFsTransition(900);
    });

    window.addEventListener('message', (e) => {
      if (!e || !e.data || typeof e.data !== 'object') return;
      if (e.origin && typeof location !== 'undefined' && location.origin && location.origin !== 'null' && e.origin !== location.origin) return;
      if (e.data.type === 'sandstorm:fullscreenState') {
        this._parentManagesFullscreen = true;
        const prevFs = this._hostFullscreen;
        this._hostFullscreen = !!e.data.active;
        this._hostKbLocked = !!e.data.kbLocked;
        if (prevFs !== this._hostFullscreen) this.markFsTransition(1200);
        // 双端协同：宿主进入全屏时 iframe 侧同步调用本地 navigator.keyboard.lock
        try {
          if (navigator.keyboard) {
            if (this._hostFullscreen && Settings.data.kbLock !== false && navigator.keyboard.lock) {
              navigator.keyboard.lock(KB_LOCK_KEYS).catch(() => {});
            } else if (!this._hostFullscreen && navigator.keyboard.unlock) {
              navigator.keyboard.unlock();
            }
          }
        } catch (err) { /* ignore */ }
        if (typeof this.onFullscreenChange === 'function') {
          this.onFullscreenChange(this.isFullscreen(), this._hostKbLocked);
        }
      }
    });

    window.addEventListener('blur', () => {
      this._clearSoftFire();
      this.down.clear(); this.mouse.fill(false); this.dragging = false; this.dragBtn = -1; this.wheelAcc = 0;
    });
  },

  lastCtrlT: -1e9,
  syncKeyboardLock(enable, keys) {
    const lockKeys = Array.isArray(keys) && keys.length ? keys : KB_LOCK_KEYS;
    this._postParent({ type: 'sandstorm:kblock', lock: !!enable, enabled: !!enable, keys: lockKeys });
    try {
      if (!navigator.keyboard) return;
      const fsActive = Boolean(document.fullscreenElement || document.webkitFullscreenElement || this._hostFullscreen);
      if (enable && fsActive) {
        if (navigator.keyboard.lock) navigator.keyboard.lock(lockKeys).catch(() => {});
      } else if (!enable && navigator.keyboard.unlock) {
        navigator.keyboard.unlock();
      }
    } catch (e) { /* 不支持 */ }
  },
  // 零打断双端全屏 + Keyboard Lock：先激活 650ms 过渡护盾、通知宿主并同步双端键锁
  requestFullscreen(opts) {
    const force = !!(opts && opts.force);
    const wantKb = (opts && opts.kbLock !== undefined) ? !!opts.kbLock : (Settings.data.kbLock !== false);
    if (!force && Settings.data.autoFullscreen === false && !Settings.data.kbLock) {
      this.syncKeyboardLock(false);
      return;
    }
    this.markFsTransition(1500);
    this.syncKeyboardLock(wantKb);
    const sentToParent = this._postParent({ type: 'sandstorm:fullscreen', active: true, kbLock: wantKb });
    if (sentToParent && this._parentManagesFullscreen) {
      return;
    }
    const el = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    try {
      if (el.requestFullscreen) {
        const p = el.requestFullscreen({ navigationUI: 'hide' });
        if (p && p.then) {
          p.then(() => {
            this.markFsTransition(1200);
            this.syncKeyboardLock(wantKb);
          }).catch(() => {});
        }
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch (e) { /* 不支持全屏 */ }
  },
  fullscreen(opts) {
    this.requestFullscreen(opts);
  },
  exitFullscreen() {
    this.markFsTransition(1200);
    this.syncKeyboardLock(false);
    this._postParent({ type: 'sandstorm:fullscreen', active: false, kbLock: false });
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (e) { /* ignore */ }
  },
  toggleFullscreen() {
    if (this.isFullscreen()) {
      this.exitFullscreen();
      return false;
    }
    this.requestFullscreen({ force: true, kbLock: Settings.data.kbLock !== false });
    return true;
  },
  lock(opts) {
    const c = this.canvas;
    const silentRelock = !!(opts && opts.silentRelock);
    const skipFullscreen = !!(opts && opts.skipFullscreen);
    const wasFsTransitioning = this.isFsTransitioning();
    const handleLockErr = (err) => {
      if (silentRelock) {
        if (this.onFsTransitionUnlock) this.onFsTransitionUnlock(err);
        return;
      }
      const errName = err && err.name;
      if (wasFsTransitioning && (errName === 'SecurityError' || errName === 'NotAllowedError')) {
        if (this.onFsTransitionUnlock) this.onFsTransitionUnlock(err);
        return;
      }
      // 沙箱 iframe 缺少 allow-pointer-lock 或策略拦截抛 SecurityError（冷却窗口外）时直接降级到软视角（onLockFail），
      // 打破「点击回战 -> SecurityError -> 点击回战」死循环；
      // 桌面端刚退出锁定 1.45s 内的冷却 SecurityError 或手势过期 NotAllowedError 交由 onLockCooldown 提示重试，
      // 防止 Edge 桌面端被误降级到未锁指针态后右键开镜触发浏览器鼠标手势
      const isFinePointer = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: fine)').matches
        : true;
      const inUnlockCooldown = (performance.now() - this._lastUnlockT) < 1450;
      if ((errName === 'NotAllowedError' || (errName === 'SecurityError' && inUnlockCooldown)) && isFinePointer && c && typeof c.requestPointerLock === 'function') {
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
    if (!skipFullscreen && (Settings.data.autoFullscreen !== false || Settings.data.kbLock)) {
      if (!this.isFullscreen()) {
        this.requestFullscreen({ kbLock: Settings.data.kbLock !== false });
      } else if (Settings.data.kbLock !== false) {
        this.syncKeyboardLock(true);
      }
    }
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
  resetState() {
    this._clearSoftFire();
    this.down.clear();
    this.pressed.clear();
    this.mouse.fill(false);
    this.mPressed.fill(false);
    this.mReleased.fill(false);
    this.dx = 0; this.dy = 0; this.wheel = 0; this.wheelAcc = 0;
    this.dragging = false; this.dragBtn = -1;
    this.touchMove = null; this.touchSwitch = false;
  },
  endTick() { this.pressed.clear(); this.mPressed.fill(false); this.mReleased.fill(false); this.wheel = 0; },
};

// ============================================================
// Sandstorm 轻量节流系统日志上报器（异步批上报至 /api/logs/ingest）
// ============================================================
const SandstormLog = (() => {
  const INGEST_URL = '/api/logs/ingest';
  const MAX_EVENTS_PER_MIN = 25;
  const MAX_BATCH_ITEMS = 15;
  const MAX_BATCH_BYTES = 12 * 1024;
  const FLUSH_DELAY_MS = 2500;
  const DEDUPE_MS = 1500;
  const SENSITIVE_KEY_RE = /(token|password|passwd|secret|cookie|authorization|csrf|session|turnToken|archiveToken|reconnectToken)/i;
  const URL_SECRET_RE = /([?&](?:token|csrf|reconnectToken|archiveToken|turnToken|password|secret)=)[^&#\s]*/gi;
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  const queue = [];
  const localRing = [];
  let flushTimer = null;
  let winStart = 0;
  let winCount = 0;
  let lastSig = '';
  let lastSigAt = 0;
  let hooksBound = false;

  function byteLen(str) {
    if (encoder) return encoder.encode(str).byteLength;
    return str.length * 2;
  }

  function scrubText(val, maxLen) {
    return String(val == null ? '' : val).replace(URL_SECRET_RE, '$1[REDACTED]').slice(0, maxLen || 240);
  }

  function sanitizeMeta(raw, depth, seen) {
    if (!raw || typeof raw !== 'object') return undefined;
    const d = depth || 0;
    if (d > 2) return undefined;
    const vis = seen || new WeakSet();
    if (vis.has(raw)) return undefined;
    vis.add(raw);
    const out = {};
    let count = 0;
    for (const k of Object.keys(raw)) {
      if (count >= 16) break;
      const key = String(k).slice(0, 48);
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
        count++;
        continue;
      }
      const v = raw[k];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      if (v === null || typeof v === 'boolean') {
        out[key] = v;
        count++;
      } else if (typeof v === 'number') {
        if (Number.isFinite(v)) { out[key] = v; count++; }
      } else if (typeof v === 'string') {
        out[key] = scrubText(v, 220);
        count++;
      } else if (Array.isArray(v)) {
        out[key] = v.slice(0, 8).map((x) => (typeof x === 'string' ? scrubText(x, 80) : (typeof x === 'number' && Number.isFinite(x) ? x : String(x).slice(0, 40))));
        count++;
      } else if (typeof v === 'object') {
        const nested = sanitizeMeta(v, d + 1, vis);
        if (nested && Object.keys(nested).length) {
          out[key] = nested;
          count++;
        }
      }
    }
    return count > 0 ? out : undefined;
  }

  function canUpload() {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
    const proto = typeof location !== 'undefined' && location.protocol ? location.protocol : '';
    if (proto !== 'http:' && proto !== 'https:') return false;
    return true;
  }

  function allowRate() {
    const now = Date.now();
    if (now - winStart >= 60_000) {
      winStart = now;
      winCount = 0;
    }
    if (winCount >= MAX_EVENTS_PER_MIN) return false;
    winCount++;
    return true;
  }

  function takeBatchJson() {
    if (!queue.length) return '';
    const items = [];
    let bytes = 12;
    while (queue.length && items.length < MAX_BATCH_ITEMS) {
      const next = queue[0];
      let str = '';
      try { str = JSON.stringify(next); } catch (_) { queue.shift(); continue; }
      let len = byteLen(str) + (items.length ? 1 : 0);
      if (len > MAX_BATCH_BYTES - 12) {
        const compact = { at: next.at, level: next.level, category: next.category, message: next.message.slice(0, 180), path: next.path, host: next.host };
        try { str = JSON.stringify(compact); } catch (_) { queue.shift(); continue; }
        len = byteLen(str) + (items.length ? 1 : 0);
        if (len > MAX_BATCH_BYTES - 12) { queue.shift(); continue; }
      }
      if (items.length && bytes + len > MAX_BATCH_BYTES) break;
      queue.shift();
      items.push(str);
      bytes += len;
    }
    return items.length ? `{"items":[${items.join(',')}]}` : '';
  }

  function scheduleFlush(immediate) {
    if (!queue.length || !canUpload()) return;
    if (flushTimer !== null) {
      if (!immediate) return;
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush(false);
    }, immediate ? 0 : FLUSH_DELAY_MS);
  }

  function flush(useBeacon) {
    if (!queue.length || !canUpload()) return;
    const body = takeBatchJson();
    if (!body) return;
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const ok = navigator.sendBeacon(INGEST_URL, new Blob([body], { type: 'application/json' }));
        if (ok) {
          if (queue.length) scheduleFlush(false);
          return;
        }
      } catch (_) { /* fallback to keepalive fetch */ }
    }
    try {
      const p = fetch(INGEST_URL, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) { /* ignore upload errors */ }
    if (queue.length) scheduleFlush(false);
  }

  function bindLifecycle() {
    if (hooksBound || typeof window === 'undefined') return;
    hooksBound = true;
    try {
      window.addEventListener('pagehide', () => flush(true));
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) flush(true);
        });
      }
    } catch (_) { /* ignore */ }
  }

  function log(level, category, message, opts) {
    const lvl = (level === 'error' || level === 'warn' || level === 'debug') ? level : 'info';
    const cat = (category === 'arena' || category === 'sandstorm') ? category : 'sandstorm';
    const msg = scrubText(message, 280).trim();
    if (!msg) return;
    const now = Date.now();
    const sig = `${lvl}|${cat}|${msg}`;
    if (sig === lastSig && now - lastSigAt < DEDUPE_MS) return;
    lastSig = sig;
    lastSigAt = now;

    const o = (opts && typeof opts === 'object') ? opts : {};
    const pathStr = typeof o.path === 'string'
      ? scrubText(o.path, 200)
      : (typeof location !== 'undefined' ? scrubText((location.pathname || '') + (location.search || ''), 200) : '/sandstorm/');
    const hostStr = typeof o.host === 'string'
      ? o.host.slice(0, 120)
      : (typeof location !== 'undefined' && location.host ? String(location.host).slice(0, 120) : '');

    const entry = {
      at: now,
      level: lvl,
      category: cat,
      message: msg,
      path: pathStr,
      host: hostStr,
    };
    if (typeof o.method === 'string' && o.method) entry.method = o.method.slice(0, 16);
    if (typeof o.status === 'number' && Number.isFinite(o.status)) entry.status = Math.trunc(o.status);
    if (typeof o.durationMs === 'number' && Number.isFinite(o.durationMs)) entry.durationMs = Math.max(0, Math.round(o.durationMs));
    const safeMeta = sanitizeMeta(o.meta, 0);
    if (safeMeta) entry.meta = safeMeta;

    localRing.push(entry);
    if (localRing.length > 120) localRing.shift();
    if (!allowRate()) return;
    bindLifecycle();
    queue.push(entry);
    if (queue.length > 60) queue.shift();
    scheduleFlush(!!o.immediate || lvl === 'error');
  }

  return {
    log,
    info(category, message, opts) { log('info', category, message, opts); },
    warn(category, message, opts) { log('warn', category, message, opts); },
    error(category, message, opts) { log('error', category, message, opts); },
    flush,
    sanitizeMeta,
    recent() { return localRing.slice(); },
    _resetForTest() {
      queue.length = 0;
      localRing.length = 0;
      winStart = 0;
      winCount = 0;
      lastSig = '';
      lastSigAt = 0;
      if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
    },
  };
})();
