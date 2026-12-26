'use strict';
// ======================================================================
//  audio.js —— 全程序化合成音效（无外部素材）+ HRTF 3D 定位
// ======================================================================
const Sound = (() => {
  let ctx = null, master = null, sfxBus = null, ambBus = null, uiBus = null, revIn = null, comp = null;
  let SR = 44100;
  const B = {};            // name → [AudioBuffer...]
  let voices = 0;
  let windNode = null, windGain = null;
  let ambKind = 'dust', activeAmbKind = null, ambStarted = false;
  let weatherAudioPreset = null, thunderTimer = null;
  const AMB_GAIN = {
    dust: 0.16, snow: 0.15, embers: 0.17, mars: 0.16, sea: 0.16, rain: 0.16, lab: 0.15, space: 0.14, arena: 0.15,
    noon: 0.12, sunset: 0.14, rainstorm: 0.20, night: 0.13, morning_fog: 0.13, sandstorm: 0.21,
  };
  function stopThunderTimer() {
    if (thunderTimer) { clearTimeout(thunderTimer); thunderTimer = null; }
  }
  let tinnitusOsc = null, tinnitusGain = null, tinnitusTimer = null;
  let tinnitusActive = false;
  let ambDuckTimer = null, ambDuckActive = false;
  // G06 低血量心跳音频生命周期节点追踪与战斗上下文门控
  let heartSrc = null, heartGain = null;
  let combatCtx = { alive: true, defusing: false, killcam: false, matchEnded: false, paused: false };
  // C04 原创程序化 MVP 音乐盒状态（去重/防重叠/支持跳过与静音）
  let mvpMusicSrc = null, mvpMusicGain = null, mvpMusicKit = null, mvpMusicPreview = false;
  const mvpPlayedMatchIds = new Set();
  const MVP_MUSIC_KITS = Object.freeze([
    Object.freeze({ id: 'default_sandstorm', name: '沙暴凯旋', en: 'Sandstorm Anthem', desc: '原创沙漠战术鼓点与胜利号角', accent: '#f59e0b' }),
    Object.freeze({ id: 'synth_overdrive',   name: '霓虹超频', en: 'Synth Overdrive',  desc: '原创合成波脉冲与霓虹琶音',   accent: '#ec4899' }),
    Object.freeze({ id: 'desert_brass',      name: '炽沙号角', en: 'Desert Brass',     desc: '原创荒漠铜管齐鸣与定音鼓',   accent: '#f97316' }),
    Object.freeze({ id: 'cyber_pulse',       name: '量子脉冲', en: 'Cyber Pulse',      desc: '原创赛博电音节拍与晶铃旋律', accent: '#38bdf8' }),
    Object.freeze({ id: 'orchestral_valor',  name: '荣耀战歌', en: 'Orchestral Valor', desc: '原创史诗管弦和弦与金钟终章', accent: '#a855f7' }),
    Object.freeze({ id: 'silent_kit',        name: '静默无声', en: 'Silent Kit',       desc: '不播放 MVP 音乐（保持安静）', accent: '#64748b' }),
  ]);
  const MVP_MUSIC_KIT_MAP = Object.freeze(Object.fromEntries(MVP_MUSIC_KITS.map((k) => [k.id, k])));

  function stopMvpMusicNow() {
    const src = mvpMusicSrc, g = mvpMusicGain;
    mvpMusicSrc = null; mvpMusicGain = null; mvpMusicKit = null; mvpMusicPreview = false;
    if (!src && !g) return false;
    try {
      if (g && ctx && ctx.state === 'running') {
        const t = ctx.currentTime;
        const cur = clamp(g.gain.value || 0, 0, 2);
        if (g.gain.cancelAndHoldAtTime) g.gain.cancelAndHoldAtTime(t);
        else { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(cur, t); }
        g.gain.linearRampToValueAtTime(0.0001, t + 0.045);
        if (src) {
          src.onended = () => {
            try { src.disconnect(); } catch (_) { /* noop */ }
            try { g.disconnect(); } catch (_) { /* noop */ }
          };
          src.stop(t + 0.055);
          return true;
        }
      } else if (src) {
        src.onended = null;
        src.stop();
      }
    } catch (_) { /* noop */ }
    try { if (src) src.disconnect(); } catch (_) { /* noop */ }
    try { if (g) g.disconnect(); } catch (_) { /* noop */ }
    return true;
  }
  function stopHeartbeatNow() {
    const hs = heartSrc, hg = heartGain;
    heartSrc = null; heartGain = null;
    if (!hs && !hg) return;
    try {
      if (hs) { hs.onended = null; hs.stop(); hs.disconnect(); }
    } catch (_) { /* noop */ }
    try { if (hg) hg.disconnect(); } catch (_) { /* noop */ }
  }
  function isTinnitusEnabled(d) {
    const src = d || (typeof Settings !== 'undefined' && Settings.data) || {};
    if (src.muted) return false;
    if (src.tinnitus === false) return false;
    if (src.tinnitusOff === true) return false;
    return true;
  }
  function restoreAmbDuckNow() {
    if (ambDuckTimer) { clearTimeout(ambDuckTimer); ambDuckTimer = null; }
    ambDuckActive = false;
    if (!ctx || !ambBus) return;
    const vols = readVols(typeof Settings !== 'undefined' ? Settings.data : null);
    const t = ctx.currentTime;
    try {
      if (ambBus.gain.cancelAndHoldAtTime) ambBus.gain.cancelAndHoldAtTime(t);
      else { ambBus.gain.cancelScheduledValues(t); ambBus.gain.setValueAtTime(clamp(ambBus.gain.value || vols.amb, 0, 1.5), t); }
      ambBus.gain.linearRampToValueAtTime(vols.amb, t + 0.04);
    } catch (_) { /* noop */ }
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopHeartbeatNow();
        stopTinnitusNow();
        restoreAmbDuckNow();
        stopMvpMusicNow();
        stopThunderTimer();
      }
    });
  }
  let muffle = null;       // 闪光/爆炸后的低通
  let muffleEndT = 0;      // 当前闷响预期恢复时间，防止弱次级闪光提前打断强闪光闷响
  const listenerPos = { x: 0, y: 0, z: 0 };
  let listenerInit = false;
  const lastPlayT = Object.create(null);

  // 高频并发战斗音效的最小触发间隔（秒），防止霰弹 8 弹丸/密集弹壳同帧相干叠加爆音
  const SOUND_COOLDOWN = {
    shell_clink: 0.055,
    shell_clink_metal: 0.045,
    shell_clink_hard: 0.045,
    shell_clink_wood: 0.050,
    shell_clink_sand: 0.060,
    bounce: 0.045,
    ricochet: 0.055,
    whiz: 0.080,
    fire_crackle: 0.18,
    imp_water: 0.045,
    water_wade: 0.14,
    sand_slide: 0.14,
    door_open: 0.10,
    door_close: 0.10,
  };
  function cooldownFor(name) {
    if (SOUND_COOLDOWN[name] != null) return SOUND_COOLDOWN[name];
    if (name.startsWith('imp_')) return 0.032;
    return 0;
  }
  function isLowPriority3D(name) {
    return name === 'shell_clink' || name.startsWith('shell_clink_') || name === 'bounce' || name === 'ricochet' || name === 'whiz'
      || name.startsWith('imp_') || name.startsWith('step_');
  }

  const NO_PITCH_SOUNDS = new Set([
    'beep', 'armed', 'defused', 'ui_click', 'ui_buy', 'ui_deny',
    'round_start', 'round_win', 'round_lose', 'ping', 'ping_danger',
    'level_up', 'level_down', 'challenge_tick', 'challenge_done',
    'c4_10s', 'radio',
    'checkpoint', 'parkour_finish', 'supply_drop', 'hero_awaken',
    'medal_unlock', 'medal_chime', 'killstreak', 'ace_banner', 'first_blood', 'announcer_tone',
  ]);

  function defaultBus(name) {
    if (name === 'radio' || name === 'checkpoint' || name === 'parkour_finish' || name === 'supply_drop'
      || name === 'hero_awaken' || name === 'medal_unlock' || name === 'medal_chime' || name === 'killstreak'
      || name === 'ace_banner' || name === 'first_blood' || name === 'announcer_tone'
      || name.startsWith('ui_') || name.startsWith('round_')
      || name.startsWith('level_') || name.startsWith('challenge_') || name.startsWith('ping')) {
      return 'ui';
    }
    if (name === 'wind' || name.startsWith('amb_')) return 'amb';
    return 'sfx';
  }

  function readVols(d) {
    const src = d || (typeof Settings !== 'undefined' && Settings.data) || {};
    const muted = !!src.muted;
    const mRaw = src.volume != null ? src.volume : (src.volMaster != null ? src.volMaster : 0.7);
    const m = muted ? 0 : clamp(Number.isFinite(Number(mRaw)) ? Number(mRaw) : 0.7, 0, 1.5);
    const sfx = clamp(src.volSfx != null && Number.isFinite(Number(src.volSfx)) ? Number(src.volSfx) : 1.0, 0, 1.5);
    const amb = clamp(src.volAmb != null && Number.isFinite(Number(src.volAmb)) ? Number(src.volAmb) : 0.75, 0, 1.5);
    const ui = clamp(src.volUi != null && Number.isFinite(Number(src.volUi)) ? Number(src.volUi) : 0.85, 0, 1.5);
    return { m, sfx, amb, ui };
  }

  function stopTinnitusNow() {
    if (tinnitusTimer) { clearTimeout(tinnitusTimer); tinnitusTimer = null; }
    tinnitusActive = false;
    const osc = tinnitusOsc, gain = tinnitusGain;
    tinnitusOsc = null; tinnitusGain = null;
    if (!osc && !gain) return;
    const cleanup = () => {
      try { if (osc) osc.disconnect(); } catch (e) { /* noop */ }
      try { if (gain) gain.disconnect(); } catch (e) { /* noop */ }
    };
    try {
      if (gain && ctx && ctx.state === 'running') {
        const t = ctx.currentTime;
        const cur = clamp(gain.gain.value || 0, 0, 1);
        if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(t);
        else { gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(cur, t); }
        gain.gain.linearRampToValueAtTime(0, t + 0.018);
        if (osc) {
          osc.onended = cleanup;
          osc.stop(t + 0.022);
          return;
        }
      } else if (osc) {
        osc.stop();
      }
    } catch (e) { /* noop */ }
    cleanup();
  }

  // ---------- 合成基元 ----------
  const len = (sec) => Math.max(1, Math.round(sec * SR));
  function white(n) { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = Math.random() * 2 - 1; return a; }
  function filt(x, type, f, q = 0.707) {
    f = Math.min(f, SR * 0.45);
    const w0 = 2 * Math.PI * f / SR, c = Math.cos(w0), s = Math.sin(w0), al = s / (2 * q);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
    else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
    else { b0 = al; b1 = 0; b2 = -al; }
    a0 = 1 + al; a1 = -2 * c; a2 = 1 - al;
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi; y[i] = yi;
    }
    return y;
  }
  // 时变带通（呼啸/挥刀）
  function sweepBP(n, f0, f1, q) {
    const x = white(n), y = new Float32Array(n);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0, b2, a1, a2;
    for (let i = 0; i < n; i++) {
      if ((i & 31) === 0) {
        const t = i / n, f = f0 * Math.pow(f1 / f0, t);
        const w0 = 2 * Math.PI * f / SR, c = Math.cos(w0), al = Math.sin(w0) / (2 * q), a0 = 1 + al;
        b0 = al / a0; b2 = -al / a0; a1 = -2 * c / a0; a2 = (1 - al) / a0;
      }
      const xi = x[i], yi = b0 * xi + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi; y[i] = yi;
    }
    return y;
  }
  function tone(sec, f0, f1, k) {
    const n = len(sec), a = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) { const t = i / SR; const f = f1 + (f0 - f1) * Math.exp(-t / k); ph += 2 * Math.PI * f / SR; a[i] = Math.sin(ph); }
    return a;
  }
  function ring(sec, partials) {
    const n = len(sec), a = new Float32Array(n);
    for (const [f, amp, dec] of partials) {
      const ph0 = Math.random() * 6.28;
      for (let i = 0; i < n; i++) { const t = i / SR; a[i] += Math.sin(ph0 + 2 * Math.PI * f * t) * amp * Math.exp(-t / dec); }
    }
    return a;
  }
  const env = (att, dec) => (t) => (att > 0 ? 1 - Math.exp(-t / att) : 1) * Math.exp(-t / dec);
  function mix(out, src, at, gain, envFn) {
    const o = Math.round(at * SR);
    for (let i = 0; i < src.length && i + o < out.length; i++) out[i + o] += src[i] * gain * (envFn ? envFn(i / SR) : 1);
  }
  function norm(x, peak = 0.9, isLoop = false) {
    let m = 0; for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > m) m = v; }
    if (m > 0) { const k = peak / m; for (let i = 0; i < x.length; i++) x[i] *= k; }
    if (!isLoop) {
      // 0.8ms 极短起音斜坡消除随机相位导致的采样 0 阶跃爆音，同时保持枪声瞬态利落
      const fi = Math.min(x.length >> 2, len(0.0008));
      for (let i = 0; i < fi; i++) x[i] *= 0.5 * (1 - Math.cos(Math.PI * i / fi));
      // 尾部淡出防爆音
      const f = Math.min(x.length, len(0.01));
      for (let i = 0; i < f; i++) x[x.length - 1 - i] *= i / f;
    }
    return x;
  }
  const click = (f, q, dec, sec = 0.04) => {
    const c = filt(white(len(sec)), 'bp', f, q); const e = env(0.0002, dec);
    for (let i = 0; i < c.length; i++) c[i] *= e(i / SR) * 3;
    return c;
  };
  function reg(name, count, gen) {
    B[name] = [];
    for (let i = 0; i < count; i++) {
      const data = gen(i);
      const b = ctx.createBuffer(1, data.length, SR);
      b.copyToChannel ? b.copyToChannel(data, 0) : b.getChannelData(0).set(data);
      B[name].push(b);
    }
  }

  // ---------- 枪声 ----------
  const SHOT = {
    ak: { dur: 1.3, crack: 0.9, crackHP: 2200, body: 1.0, bodyLP: 2500, bodyDecay: 0.055, mid: 0.5, midF: 620, midDecay: 0.11, thump: 0.95, f0: 140, f1: 46, thumpDecay: 0.09, tail: 0.24, tailLP: 800, tailDecay: 0.4, echo: 0.2, echoDelay: 0.11 },
    m4: { dur: 1.2, crack: 1.0, crackHP: 3000, body: 0.9, bodyLP: 3300, bodyDecay: 0.045, mid: 0.45, midF: 900, midDecay: 0.09, thump: 0.75, f0: 165, f1: 55, thumpDecay: 0.075, tail: 0.2, tailLP: 950, tailDecay: 0.34, echo: 0.17, echoDelay: 0.1 },
    famas: { dur: 1.15, crack: 1.0, crackHP: 3350, body: 0.88, bodyLP: 3600, bodyDecay: 0.038, mid: 0.48, midF: 1020, midDecay: 0.08, thump: 0.70, f0: 178, f1: 58, thumpDecay: 0.068, tail: 0.19, tailLP: 1020, tailDecay: 0.30, echo: 0.16, echoDelay: 0.095 },
    galil: { dur: 1.25, crack: 0.95, crackHP: 2700, body: 0.95, bodyLP: 2900, bodyDecay: 0.05, mid: 0.5, midF: 780, midDecay: 0.1, thump: 0.85, f0: 155, f1: 52, thumpDecay: 0.08, tail: 0.22, tailLP: 900, tailDecay: 0.36, echo: 0.18, echoDelay: 0.1 },
    ssg08: { dur: 1.8, crack: 1.0, crackHP: 2400, body: 0.95, bodyLP: 2400, bodyDecay: 0.075, mid: 0.55, midF: 520, midDecay: 0.14, thump: 1.05, f0: 128, f1: 40, thumpDecay: 0.12, tail: 0.3, tailLP: 720, tailDecay: 0.58, echo: 0.25, echoDelay: 0.14 },
    nova: { dur: 1.65, crack: 0.95, crackHP: 1600, body: 1.2, bodyLP: 1850, bodyDecay: 0.085, mid: 0.65, midF: 360, midDecay: 0.15, thump: 1.35, f0: 105, f1: 32, thumpDecay: 0.14, tail: 0.32, tailLP: 580, tailDecay: 0.55, echo: 0.26, echoDelay: 0.14 },
    awp: { dur: 2.2, crack: 1.0, crackHP: 1700, body: 1.1, bodyLP: 1900, bodyDecay: 0.095, mid: 0.6, midF: 400, midDecay: 0.18, thump: 1.25, f0: 110, f1: 34, thumpDecay: 0.17, tail: 0.36, tailLP: 600, tailDecay: 0.8, echo: 0.3, echoDelay: 0.17 },
    deagle: { dur: 1.5, crack: 1.0, crackHP: 2000, body: 1.0, bodyLP: 2300, bodyDecay: 0.06, mid: 0.55, midF: 520, midDecay: 0.12, thump: 1.05, f0: 130, f1: 42, thumpDecay: 0.11, tail: 0.26, tailLP: 700, tailDecay: 0.5, echo: 0.22, echoDelay: 0.13 },
    p250: { dur: 0.95, crack: 0.92, crackHP: 3200, body: 0.85, bodyLP: 3400, bodyDecay: 0.036, mid: 0.42, midF: 980, midDecay: 0.07, thump: 0.65, f0: 195, f1: 62, thumpDecay: 0.06, tail: 0.16, tailLP: 920, tailDecay: 0.28, echo: 0.14, echoDelay: 0.09 },
    glock: { dur: 0.9, crack: 0.9, crackHP: 3500, body: 0.8, bodyLP: 3800, bodyDecay: 0.03, mid: 0.35, midF: 1100, midDecay: 0.06, thump: 0.5, f0: 210, f1: 70, thumpDecay: 0.05, tail: 0.15, tailLP: 1000, tailDecay: 0.26, echo: 0.12, echoDelay: 0.09 },
    mp9: { dur: 0.9, crack: 0.85, crackHP: 3200, body: 0.85, bodyLP: 3500, bodyDecay: 0.035, mid: 0.4, midF: 1000, midDecay: 0.06, thump: 0.55, f0: 185, f1: 64, thumpDecay: 0.05, tail: 0.15, tailLP: 1000, tailDecay: 0.25, echo: 0.12, echoDelay: 0.09 },
    p90: { dur: 0.92, crack: 0.88, crackHP: 3300, body: 0.82, bodyLP: 3600, bodyDecay: 0.032, mid: 0.42, midF: 1150, midDecay: 0.065, thump: 0.52, f0: 195, f1: 68, thumpDecay: 0.05, tail: 0.16, tailLP: 1050, tailDecay: 0.26, echo: 0.12, echoDelay: 0.09 },
    xm1014: { dur: 1.45, crack: 0.98, crackHP: 1850, body: 1.18, bodyLP: 2100, bodyDecay: 0.072, mid: 0.62, midF: 430, midDecay: 0.13, thump: 1.25, f0: 118, f1: 36, thumpDecay: 0.115, tail: 0.28, tailLP: 640, tailDecay: 0.46, echo: 0.22, echoDelay: 0.12 },
    aug: { dur: 1.18, crack: 1.05, crackHP: 3400, body: 0.92, bodyLP: 3500, bodyDecay: 0.040, mid: 0.52, midF: 1080, midDecay: 0.085, thump: 0.80, f0: 172, f1: 56, thumpDecay: 0.072, tail: 0.21, tailLP: 980, tailDecay: 0.33, echo: 0.17, echoDelay: 0.10 },
    sg553: { dur: 1.28, crack: 0.96, crackHP: 2450, body: 1.02, bodyLP: 2650, bodyDecay: 0.052, mid: 0.58, midF: 710, midDecay: 0.105, thump: 0.96, f0: 148, f1: 48, thumpDecay: 0.088, tail: 0.24, tailLP: 840, tailDecay: 0.38, echo: 0.19, echoDelay: 0.11 },
    // v5.0 新增 8 款火器枪声
    m249: { dur: 1.38, crack: 0.96, crackHP: 2100, body: 1.12, bodyLP: 2350, bodyDecay: 0.062, mid: 0.62, midF: 540, midDecay: 0.115, thump: 1.14, f0: 132, f1: 42, thumpDecay: 0.105, tail: 0.27, tailLP: 760, tailDecay: 0.44, echo: 0.21, echoDelay: 0.115 },
    negev: { dur: 1.26, crack: 1.02, crackHP: 2550, body: 1.08, bodyLP: 2650, bodyDecay: 0.054, mid: 0.58, midF: 680, midDecay: 0.10, thump: 1.06, f0: 142, f1: 46, thumpDecay: 0.09, tail: 0.24, tailLP: 820, tailDecay: 0.38, echo: 0.19, echoDelay: 0.105 },
    vector: { dur: 0.72, crack: 0.92, crackHP: 3750, body: 0.78, bodyLP: 4100, bodyDecay: 0.022, mid: 0.46, midF: 1380, midDecay: 0.045, thump: 0.48, f0: 235, f1: 82, thumpDecay: 0.036, tail: 0.13, tailLP: 1180, tailDecay: 0.18, echo: 0.10, echoDelay: 0.08 },
    aa12: { dur: 1.48, crack: 0.90, crackHP: 1450, body: 1.28, bodyLP: 1650, bodyDecay: 0.088, mid: 0.72, midF: 330, midDecay: 0.145, thump: 1.42, f0: 98, f1: 30, thumpDecay: 0.135, tail: 0.30, tailLP: 540, tailDecay: 0.48, echo: 0.24, echoDelay: 0.125 },
    scar20: { dur: 1.65, crack: 1.06, crackHP: 2250, body: 1.04, bodyLP: 2450, bodyDecay: 0.068, mid: 0.60, midF: 580, midDecay: 0.13, thump: 1.10, f0: 134, f1: 42, thumpDecay: 0.11, tail: 0.30, tailLP: 740, tailDecay: 0.52, echo: 0.24, echoDelay: 0.13 },
    barrett: { dur: 2.65, crack: 1.22, crackHP: 1350, body: 1.38, bodyLP: 1550, bodyDecay: 0.135, mid: 0.78, midF: 290, midDecay: 0.24, thump: 1.65, f0: 92, f1: 24, thumpDecay: 0.22, tail: 0.45, tailLP: 480, tailDecay: 0.98, echo: 0.38, echoDelay: 0.18 },
    elite: { dur: 0.88, crack: 0.94, crackHP: 3450, body: 0.82, bodyLP: 3700, bodyDecay: 0.028, mid: 0.40, midF: 1120, midDecay: 0.058, thump: 0.54, f0: 205, f1: 66, thumpDecay: 0.048, tail: 0.15, tailLP: 980, tailDecay: 0.24, echo: 0.12, echoDelay: 0.088 },
    revolver: { dur: 1.62, crack: 1.08, crackHP: 1850, body: 1.12, bodyLP: 2150, bodyDecay: 0.072, mid: 0.62, midF: 470, midDecay: 0.135, thump: 1.24, f0: 122, f1: 38, thumpDecay: 0.125, tail: 0.30, tailLP: 660, tailDecay: 0.56, echo: 0.25, echoDelay: 0.135 },
    // Batch 5 W01–W08 独立程序化枪声参数
    mk14_dmr: { dur: 1.48, crack: 1.04, crackHP: 2450, body: 1.02, bodyLP: 2700, bodyDecay: 0.058, mid: 0.56, midF: 680, midDecay: 0.115, thump: 1.02, f0: 145, f1: 46, thumpDecay: 0.095, tail: 0.26, tailLP: 820, tailDecay: 0.42, echo: 0.21, echoDelay: 0.115 },
    db_shotgun: { dur: 1.72, crack: 1.02, crackHP: 1500, body: 1.28, bodyLP: 1720, bodyDecay: 0.092, mid: 0.72, midF: 340, midDecay: 0.16, thump: 1.48, f0: 102, f1: 28, thumpDecay: 0.15, tail: 0.34, tailLP: 540, tailDecay: 0.58, echo: 0.28, echoDelay: 0.14 },
    db_shotgun_double: { dur: 2.05, crack: 1.18, crackHP: 1250, body: 1.52, bodyLP: 1500, bodyDecay: 0.122, mid: 0.86, midF: 280, midDecay: 0.21, thump: 1.82, f0: 88, f1: 22, thumpDecay: 0.19, tail: 0.42, tailLP: 480, tailDecay: 0.72, echo: 0.35, echoDelay: 0.15 },
    lever_rifle: { dur: 1.55, crack: 1.06, crackHP: 2050, body: 1.08, bodyLP: 2280, bodyDecay: 0.068, mid: 0.58, midF: 560, midDecay: 0.125, thump: 1.18, f0: 130, f1: 40, thumpDecay: 0.115, tail: 0.28, tailLP: 720, tailDecay: 0.48, echo: 0.22, echoDelay: 0.125 },
    riot_pistol: { dur: 0.92, crack: 0.92, crackHP: 3300, body: 0.84, bodyLP: 3500, bodyDecay: 0.032, mid: 0.40, midF: 1040, midDecay: 0.065, thump: 0.60, f0: 198, f1: 66, thumpDecay: 0.055, tail: 0.15, tailLP: 940, tailDecay: 0.26, echo: 0.13, echoDelay: 0.088 },
  };
  function genShot(p) {
    const out = new Float32Array(len(p.dur));
    mix(out, filt(white(len(0.03)), 'hp', p.crackHP, 0.7), 0, p.crack * 1.4, env(0.0002, 0.0032));
    let body = filt(white(len(Math.min(p.dur, p.bodyDecay * 9))), 'lp', p.bodyLP, 0.7);
    body = filt(body, 'lp', p.bodyLP * 1.5, 0.6);
    mix(out, body, 0, p.body * 2.4, env(0.0007, p.bodyDecay));
    mix(out, filt(white(len(p.midDecay * 7)), 'bp', p.midF, 0.9), 0, p.mid * 3.5, env(0.001, p.midDecay));
    mix(out, tone(p.thumpDecay * 7, p.f0, p.f1, 0.025), 0, p.thump * 0.9, env(0.0012, p.thumpDecay));
    const tl = filt(filt(white(out.length), 'lp', p.tailLP, 0.6), 'hp', 90, 0.7);
    mix(out, tl, 0.012, p.tail * 4.0, (t) => (1 - Math.exp(-t / 0.02)) * Math.exp(-t / p.tailDecay));
    const ec = filt(white(len(0.3)), 'lp', p.tailLP * 1.4, 0.7);
    mix(out, ec, p.echoDelay, p.echo * 3.0, env(0.002, 0.05));
    mix(out, ec, p.echoDelay * 2.3, p.echo * 1.5, env(0.003, 0.07));
    return norm(out, 0.95);
  }
  function genSuppressed(rifle) {
    const dur = rifle ? 0.62 : 0.5;
    const out = new Float32Array(len(dur));
    mix(out, filt(filt(white(len(0.16)), 'bp', rifle ? 510 : 620, 0.9), 'lp', rifle ? 1600 : 1800), 0, rifle ? 2.6 : 2.4, env(0.0006, rifle ? 0.032 : 0.024));
    mix(out, tone(0.12, rifle ? 195 : 170, rifle ? 62 : 70, 0.03), 0, rifle ? 0.85 : 0.7, env(0.001, 0.035));
    mix(out, click(rifle ? 3100 : 3400, 3, 0.004), 0.003, 0.55);
    mix(out, click(2500, 4, 0.006), 0.034, 0.42);
    mix(out, filt(white(len(0.45)), 'lp', 500), 0.01, rifle ? 0.42 : 0.35, env(0.01, 0.14));
    return norm(out, 0.82);
  }

  // ---------- 生成全部 ----------
  function synthAll() {
    for (const k in SHOT) reg('shot_' + k, 3, () => genShot(SHOT[k]));
    reg('shot_usp', 3, () => genSuppressed(false));
    reg('shot_m4a1s', 3, () => genSuppressed(true));
    // W04 MP5-SD 一体消音微冲（更低闷闷噗声 + 干脆滚柱闭锁机械声）
    reg('shot_mp5sd', 3, () => {
      const o = new Float32Array(len(0.42));
      mix(o, filt(filt(white(len(0.12)), 'bp', 440, 1.0), 'lp', 1350), 0, 2.2, env(0.0005, 0.020));
      mix(o, tone(0.09, 155, 58, 0.022), 0, 0.65, env(0.0008, 0.024));
      mix(o, click(3600, 3.8, 0.0032), 0.002, 0.52);
      mix(o, click(2750, 4.2, 0.0045), 0.026, 0.38);
      mix(o, filt(white(len(0.28)), 'lp', 420), 0.008, 0.28, env(0.008, 0.09));
      return norm(o, 0.74);
    });
    // W03 杠杆步枪金属下压/上提杠杆循环音效
    reg('lever_cycle', 2, () => {
      const o = new Float32Array(len(0.44));
      mix(o, click(2500, 3.6, 0.0045), 0.0, 0.95);
      mix(o, filt(white(len(0.11)), 'bp', 1750, 1.5), 0.02, 0.55, env(0.005, 0.036));
      mix(o, click(1950, 3.4, 0.005), 0.16, 1.05);
      mix(o, ring(0.14, [[2150, 0.36, 0.032], [3280, 0.24, 0.022]]), 0.16, 0.9);
      mix(o, click(2850, 4.2, 0.0048), 0.29, 1.25);
      mix(o, tone(0.08, 220, 125, 0.02), 0.29, 0.45, env(0.001, 0.022));
      return norm(o, 0.88);
    });
    // W05 战术防暴盾正面防弹格挡铿锵声 & 举/收盾切换声
    reg('shield_block', 3, () => {
      const o = new Float32Array(len(0.36));
      mix(o, click(3200 + rand(-350, 350), 2.8, 0.005), 0, 1.35);
      const f0 = 920 + rand(-80, 80);
      mix(o, ring(0.32, [[f0, 0.85, 0.085], [f0 * 1.72, 0.62, 0.065], [f0 * 2.84, 0.42, 0.042], [f0 * 4.1, 0.24, 0.025]]), 0, 1.05);
      mix(o, tone(0.12, 160, 64, 0.025), 0, 0.9, env(0.0005, 0.04));
      return norm(o, 0.90);
    });
    reg('shield_toggle', 2, () => {
      const o = new Float32Array(len(0.24));
      mix(o, filt(white(len(0.14)), 'bp', 950, 1.1), 0, 0.72, env(0.01, 0.048));
      mix(o, click(1850, 3.2, 0.0055), 0.08, 1.0);
      mix(o, tone(0.09, 140, 82, 0.022), 0.08, 0.55, env(0.002, 0.028));
      return norm(o, 0.74);
    });
    // W06 弓弩弦震释放与弩箭命中入木/入体闷响
    reg('shot_crossbow', 3, () => {
      const o = new Float32Array(len(0.34));
      mix(o, click(2950, 3.4, 0.0038), 0, 1.15);
      mix(o, ring(0.28, [[245, 0.88, 0.075], [492, 0.54, 0.055], [985, 0.28, 0.034]]), 0.002, 0.95);
      const sw = sweepBP(len(0.16), 2400, 720, 1.8);
      mix(o, sw, 0.006, 0.78, env(0.002, 0.045));
      return norm(o, 0.82);
    });
    reg('bolt_impact', 2, () => {
      const o = new Float32Array(len(0.22));
      mix(o, tone(0.11, 185, 62, 0.024), 0, 1.1, env(0.001, 0.036));
      mix(o, filt(white(len(0.10)), 'bp', 880, 1.6), 0, 1.35, env(0.001, 0.028));
      mix(o, click(2400, 3.0, 0.004), 0.002, 0.75);
      return norm(o, 0.84);
    });
    // W07 信号枪闷炮弹出声与燃烧嘶鸣声
    reg('shot_flare_gun', 2, () => {
      const o = new Float32Array(len(0.85));
      mix(o, tone(0.22, 165, 52, 0.042), 0, 1.35, env(0.001, 0.075));
      mix(o, filt(white(len(0.24)), 'lp', 1450), 0, 1.55, env(0.002, 0.065));
      const hiss = sweepBP(len(0.65), 1400, 3400, 1.4);
      mix(o, hiss, 0.03, 0.92, env(0.02, 0.26));
      return norm(o, 0.90);
    });
    reg('flare_burn', 2, () => {
      const o = new Float32Array(len(0.60));
      const nz = filt(filt(white(o.length), 'bp', 2400, 0.9), 'hp', 650);
      for (let i = 0; i < o.length; i++) {
        const t = i / SR;
        o[i] = nz[i] * (0.7 + 0.3 * Math.sin(t * 42)) * Math.exp(-t / 0.35);
      }
      return norm(o, 0.62);
    });
    // W08 飞刀破风掷出、钉墙/落地质感与拾取回收清脆金属声
    reg('shot_throwing_knife', 3, () => {
      const n = len(0.24);
      const o = new Float32Array(n);
      const sw = sweepBP(n, rand(1400, 1800), rand(3800, 4600), 1.9);
      for (let i = 0; i < n; i++) o[i] = sw[i] * Math.pow(Math.sin(Math.PI * i / n), 1.4);
      mix(o, ring(0.14, [[3600, 0.32, 0.028], [5400, 0.20, 0.020]]), 0.015, 0.55);
      return norm(o, 0.72);
    });
    reg('knife_stick', 2, () => {
      const o = new Float32Array(len(0.20));
      mix(o, tone(0.09, 210, 74, 0.02), 0, 1.0, env(0.001, 0.03));
      mix(o, ring(0.18, [[2450, 0.55, 0.042], [4100, 0.32, 0.026]]), 0, 0.85);
      return norm(o, 0.80);
    });
    reg('knife_pickup', 2, () => {
      const o = new Float32Array(len(0.18));
      mix(o, click(3800, 3.8, 0.003), 0, 0.95);
      mix(o, ring(0.16, [[2950, 0.58, 0.045], [4420, 0.42, 0.035]]), 0.018, 0.85);
      return norm(o, 0.68);
    });
    // Zeus x27 高压电弧击发 + 低频爆裂
    reg('shot_zeus', 3, () => {
      const dur = 0.48, n = len(dur), o = new Float32Array(n);
      mix(o, filt(white(len(0.03)), 'hp', 3600), 0, 1.8, env(0.0002, 0.005));
      mix(o, tone(0.14, 220, 44, 0.022), 0, 1.15, env(0.0005, 0.045));
      // 高压电弧调制蜂鸣与电火花噼啪
      let ph = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const e = (1 - Math.exp(-t / 0.003)) * Math.exp(-t / 0.11);
        const f = 135 + 45 * Math.sin(t * 240) + (Math.random() - 0.5) * 30;
        ph += 2 * Math.PI * f / SR;
        const buzz = Math.sin(ph) * 0.45 + Math.sin(ph * 3) * 0.3 + Math.sin(ph * 7) * 0.25 + Math.sin(ph * 15) * 0.15;
        o[i] += buzz * e * 0.72;
      }
      const arc = filt(white(len(0.32)), 'bp', 4400, 1.3);
      mix(o, arc, 0.004, 1.45, env(0.002, 0.095));
      for (let k = 0; k < 7; k++) mix(o, click(rand(3600, 6800), 3.2, 0.0022, 0.02), rand(0.01, 0.24), rand(0.45, 0.95));
      return norm(o, 0.94);
    });
    // 兼容直接按武器名调用（如 Sound.play('zeus') / Sound.has('barrett')）
    B.xm1014 = B.shot_xm1014;
    B.aug = B.shot_aug;
    B.sg553 = B.shot_sg553;
    B.zeus = B.shot_zeus;
    B.m249 = B.shot_m249;
    B.negev = B.shot_negev;
    B.vector = B.shot_vector;
    B.aa12 = B.shot_aa12;
    B.scar20 = B.shot_scar20;
    B.barrett = B.shot_barrett;
    B.elite = B.shot_elite;
    B.revolver = B.shot_revolver;
    B.mk14_dmr = B.shot_mk14_dmr;
    B.db_shotgun = B.shot_db_shotgun;
    B.db_shotgun_double = B.shot_db_shotgun_double;
    B.lever_rifle = B.shot_lever_rifle;
    B.mp5sd = B.shot_mp5sd;
    B.riot_shield = B.shot_riot_pistol;
    B.riot_pistol = B.shot_riot_pistol;
    B.crossbow = B.shot_crossbow;
    B.flare_gun = B.shot_flare_gun;
    B.throwing_knife = B.shot_throwing_knife;
    // 诱饵弹金属罐弹跳 / 爆鸣触发
    reg('decoy', 3, () => {
      const o = new Float32Array(len(0.24));
      mix(o, ring(0.22, [[2150 + rand(-180, 180), 0.7, 0.055], [3420 + rand(-200, 200), 0.5, 0.04], [5180, 0.32, 0.025]]), 0, 1.0);
      mix(o, click(2800, 3.2, 0.004), 0, 0.95);
      mix(o, tone(0.09, 190, 76, 0.02), 0.015, 0.55, env(0.001, 0.032));
      mix(o, filt(white(len(0.07)), 'bp', 1650, 1.4), 0.015, 0.9, env(0.001, 0.022));
      return norm(o, 0.76);
    });

    // 武器机械
    reg('dry', 1, () => { const o = new Float32Array(len(0.08)); mix(o, click(2800, 5, 0.004), 0, 1); mix(o, click(1400, 3, 0.006), 0.01, 0.5); return norm(o, 0.7); });
    reg('magout', 2, () => { const o = new Float32Array(len(0.25)); mix(o, click(2400, 4, 0.004), 0, 1); mix(o, filt(white(len(0.1)), 'bp', 1800, 1.2), 0.012, 0.6, env(0.004, 0.03)); mix(o, click(1600, 3, 0.006), 0.075, 0.8); mix(o, tone(0.08, 220, 150, 0.03), 0.075, 0.25, env(0.001, 0.02)); return norm(o, 0.8); });
    reg('magin', 2, () => { const o = new Float32Array(len(0.25)); mix(o, filt(white(len(0.05)), 'bp', 2000, 1.2), 0, 0.4, env(0.003, 0.015)); mix(o, click(2600, 4, 0.005), 0.045, 1.2); mix(o, click(1300, 2.5, 0.008), 0.05, 0.8); mix(o, tone(0.1, 190, 120, 0.03), 0.045, 0.5, env(0.001, 0.03)); return norm(o, 0.85); });
    reg('bolt', 2, () => { const o = new Float32Array(len(0.35)); mix(o, click(2200, 4, 0.004), 0, 0.8); mix(o, filt(white(len(0.12)), 'bp', 1600, 1.4), 0.02, 0.5, env(0.005, 0.04)); mix(o, click(2400, 3, 0.006), 0.13, 1.3); mix(o, ring(0.15, [[1700, 0.3, 0.03], [2650, 0.2, 0.02]]), 0.13, 1); mix(o, tone(0.08, 200, 120, 0.02), 0.13, 0.4, env(0.001, 0.02)); return norm(o, 0.9); });
    reg('slideback', 1, () => { const o = new Float32Array(len(0.2)); mix(o, click(2600, 4, 0.004), 0, 0.8); mix(o, click(2000, 3, 0.006), 0.06, 1.2); mix(o, ring(0.1, [[2300, 0.3, 0.02]]), 0.06, 1); return norm(o, 0.85); });
    reg('awpbolt', 1, () => { const o = new Float32Array(len(0.65)); mix(o, click(2000, 4, 0.006), 0, 0.9); mix(o, filt(white(len(0.12)), 'bp', 1400, 1.5), 0.1, 0.6, env(0.006, 0.04)); mix(o, click(1700, 3, 0.006), 0.2, 0.7); mix(o, filt(white(len(0.12)), 'bp', 1700, 1.5), 0.3, 0.6, env(0.006, 0.04)); mix(o, click(2300, 4, 0.006), 0.42, 1.2); mix(o, ring(0.12, [[1900, 0.3, 0.03]]), 0.42, 1); return norm(o, 0.9); });
    reg('deploy', 2, () => { const o = new Float32Array(len(0.3)); mix(o, filt(white(len(0.2)), 'bp', 2400, 0.6), 0, 0.5, env(0.03, 0.06)); mix(o, click(2600, 4, 0.004), 0.16, 0.8); return norm(o, 0.6); });
    reg('pin', 1, () => { const o = new Float32Array(len(0.3)); mix(o, click(3000, 5, 0.004), 0, 1); mix(o, ring(0.25, [[2400, 0.4, 0.06], [3500, 0.3, 0.05]]), 0.002, 1); mix(o, click(2000, 3, 0.01), 0.12, 0.5); return norm(o, 0.7); });
    reg('throw', 1, () => { const n = len(0.3); const s = sweepBP(n, 500, 1800, 1.5); for (let i = 0; i < n; i++) s[i] *= Math.sin(Math.PI * i / n); return norm(s, 0.6); });
    reg('bounce', 3, () => { const o = new Float32Array(len(0.2)); mix(o, ring(0.2, [[1900 + rand(-200, 200), 0.6, 0.04], [2900, 0.4, 0.03], [4300, 0.3, 0.02]]), 0, 1); mix(o, click(1200, 2, 0.006), 0, 0.6); return norm(o, 0.7); });
    // 弹壳落地轻脆铜响（避免复用高响度手雷 bounce 金属嗡鸣）
    reg('shell_clink', 4, () => {
      const o = new Float32Array(len(0.095));
      const f0 = 3350 + rand(-350, 350);
      mix(o, ring(0.09, [[f0, 0.55, 0.014], [f0 * 1.62, 0.32, 0.010], [f0 * 2.35, 0.16, 0.007]]), 0, 0.9);
      mix(o, click(4600 + rand(-500, 500), 3.5, 0.002, 0.018), 0, 0.55);
      return norm(o, 0.38);
    });
    // G01 材质化弹壳落地声：金属 / 硬质(石/混凝土/瓷砖/沥青/冰) / 木材 / 沙土
    reg('shell_clink_metal', 3, () => {
      const o = new Float32Array(len(0.14));
      const f0 = 4600 + rand(-400, 500);
      mix(o, click(f0 * 1.15, 5.2, 0.0022), 0, 0.9);
      mix(o, ring(0.12, [[f0, 0.72, 0.024], [f0 * 1.48, 0.48, 0.017], [f0 * 1.92, 0.26, 0.012]]), 0, 1.0);
      mix(o, ring(0.07, [[f0 * 1.08, 0.42, 0.016], [f0 * 1.72, 0.24, 0.010]]), 0.036 + rand(0, 0.018), 0.55);
      return norm(o, 0.32);
    });
    reg('shell_clink_hard', 3, () => {
      const o = new Float32Array(len(0.11));
      const f0 = 3150 + rand(-320, 420);
      mix(o, click(f0 * 1.1, 4.0, 0.0024), 0, 0.85);
      mix(o, ring(0.09, [[f0, 0.62, 0.013], [f0 * 1.64, 0.34, 0.009], [f0 * 2.28, 0.16, 0.006]]), 0, 0.95);
      return norm(o, 0.28);
    });
    reg('shell_clink_wood', 3, () => {
      const o = new Float32Array(len(0.105));
      const f0 = 1150 + rand(-180, 220);
      mix(o, tone(0.045, 290 + rand(-40, 40), 140, 0.010), 0, 0.65, env(0.0005, 0.016));
      mix(o, ring(0.07, [[f0, 0.50, 0.011], [f0 * 2.6, 0.24, 0.008]]), 0, 0.8);
      return norm(o, 0.24);
    });
    reg('shell_clink_sand', 3, () => {
      const o = new Float32Array(len(0.085));
      mix(o, filt(white(len(0.05)), 'bp', 980 + rand(-180, 220), 1.4), 0, 0.95, env(0.001, 0.014));
      mix(o, ring(0.04, [[2200 + rand(-250, 250), 0.22, 0.005]]), 0, 0.38);
      return norm(o, 0.15);
    });
    reg('knife_deploy', 2, () => {
      const o = new Float32Array(len(0.26));
      const sw = sweepBP(len(0.14), rand(1800, 2200), rand(4600, 5600), 2.3);
      mix(o, sw, 0, 0.72, env(0.008, 0.055));
      mix(o, click(rand(3600, 4400), 3.6, 0.0035), 0.045, 0.95);
      mix(o, ring(0.20, [[rand(3100, 3550), 0.45, 0.045], [rand(5200, 5800), 0.28, 0.032]]), 0.042, 0.75);
      return norm(o, 0.58);
    });
    reg('knife_swing', 3, () => {
      const n = len(0.22);
      const o = new Float32Array(n);
      const s = sweepBP(n, rand(950, 1250), rand(2800, 3600), 1.35);
      for (let i = 0; i < n; i++) {
        const u = i / n;
        const shaped = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.78)), 1.75);
        o[i] = s[i] * shaped;
      }
      mix(o, filt(white(len(0.09)), 'bp', rand(2400, 3200), 1.8), 0.035, 0.42, env(0.006, 0.032));
      return norm(o, 0.68);
    });
    reg('knife_heavy_swing', 3, () => {
      const n = len(0.30);
      const o = new Float32Array(n);
      const s = sweepBP(n, rand(520, 680), rand(1950, 2550), 1.25);
      for (let i = 0; i < n; i++) {
        const u = i / n;
        const shaped = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.72)), 1.55);
        o[i] = s[i] * shaped;
      }
      mix(o, tone(0.14, 155, 62, 0.035), 0.04, 0.48, env(0.008, 0.05));
      mix(o, filt(white(len(0.12)), 'bp', rand(1500, 2100), 1.5), 0.045, 0.55, env(0.006, 0.04));
      return norm(o, 0.78);
    });
    reg('knife_wall', 2, () => {
      const o = new Float32Array(len(0.28));
      mix(o, click(2400 + rand(-250, 250), 2.2, 0.008), 0, 1.15);
      mix(o, filt(white(len(0.12)), 'bp', 1800, 1.2), 0.004, 0.85, env(0.001, 0.035));
      mix(o, ring(0.24, [[1650 + rand(-120, 120), 0.52, 0.055], [2680, 0.42, 0.045], [4150, 0.28, 0.028]]), 0, 0.92);
      return norm(o, 0.82);
    });
    reg('knife_wall_metal', 3, () => {
      const o = new Float32Array(len(0.36));
      mix(o, click(3600 + rand(-400, 400), 2.6, 0.005), 0, 1.25);
      const f0 = 2150 + rand(-220, 220);
      mix(o, ring(0.34, [[f0, 0.72, 0.095], [f0 * 1.48, 0.54, 0.075], [f0 * 2.19, 0.36, 0.052], [f0 * 3.05, 0.22, 0.032]]), 0, 1.1);
      mix(o, sweepBP(len(0.10), 4600, 2200, 2.2), 0.005, 0.48, env(0.002, 0.038));
      return norm(o, 0.86);
    });
    reg('knife_wall_wood', 2, () => {
      const o = new Float32Array(len(0.26));
      mix(o, tone(0.13, 215, 78, 0.025), 0, 1.05, env(0.001, 0.042));
      mix(o, filt(white(len(0.11)), 'bp', 760 + rand(-90, 90), 1.9), 0, 1.45, env(0.001, 0.036));
      mix(o, click(2100 + rand(-250, 250), 2.8, 0.006), 0.003, 0.72);
      mix(o, ring(0.20, [[310 + rand(-25, 25), 0.55, 0.055], [640, 0.32, 0.038]]), 0, 0.75);
      return norm(o, 0.84);
    });
    reg('bfly_click', 4, () => { const o = new Float32Array(len(0.14)); mix(o, click(rand(3800, 4600), 3, 0.003), 0, 1); mix(o, ring(0.12, [[rand(2900, 3300), 0.5, 0.03], [rand(5200, 5800), 0.35, 0.02], [rand(7600, 8200), 0.2, 0.012]]), 0, 0.7); mix(o, click(rand(2400, 2800), 4, 0.002), rand(0.012, 0.02), 0.5); return norm(o, 0.5); });
    reg('bfly_swish', 3, () => { const n = len(0.16); const s = sweepBP(n, rand(1500, 1900), rand(3600, 4400), 1.6); for (let i = 0; i < n; i++) s[i] *= Math.pow(Math.sin(Math.PI * i / n), 2); return norm(s, 0.3); });
    reg('nova_pump', 2, () => {
      const o = new Float32Array(len(0.32));
      mix(o, click(1950, 3, 0.005), 0, 1.0);
      mix(o, filt(white(len(0.07)), 'bp', 1200, 1.4), 0.01, 0.6, env(0.003, 0.025));
      mix(o, click(2350, 3.5, 0.006), 0.14, 1.25);
      mix(o, tone(0.06, 180, 110, 0.02), 0.14, 0.45, env(0.001, 0.02));
      return norm(o, 0.85);
    });
    reg('karambit_spin', 3, () => {
      const n = len(0.24);
      const s = sweepBP(n, rand(2100, 2600), rand(4600, 5600), 2.2);
      for (let i = 0; i < n; i++) s[i] *= Math.pow(Math.sin(Math.PI * i / n), 1.6);
      mix(s, click(rand(4200, 5000), 4, 0.003), 0.015, 0.35);
      return norm(s, 0.38);
    });
    reg('knife_flesh', 3, () => {
      const o = new Float32Array(len(0.28));
      mix(o, tone(0.14, 145, 58, 0.026), 0, 1.05, env(0.001, 0.048));
      mix(o, filt(white(len(0.14)), 'lp', 1050), 0, 1.55, env(0.0015, 0.045));
      mix(o, sweepBP(len(0.12), rand(2200, 2800), rand(750, 1050), 1.7), 0.006, 0.92, env(0.002, 0.036));
      mix(o, click(1850 + rand(-220, 220), 2.4, 0.005), 0.004, 0.65);
      return norm(o, 0.88);
    });
    reg('knife_stab_flesh', 3, () => {
      const o = new Float32Array(len(0.36));
      mix(o, tone(0.22, 118, 38, 0.036), 0, 1.45, env(0.001, 0.072));
      mix(o, filt(white(len(0.20)), 'lp', 820), 0, 1.75, env(0.0015, 0.068));
      mix(o, sweepBP(len(0.18), rand(2800, 3500), rand(580, 820), 1.6), 0.008, 1.1, env(0.002, 0.052));
      mix(o, click(2550 + rand(-300, 300), 2.6, 0.006), 0.002, 0.95);
      mix(o, filt(white(len(0.09)), 'bp', 1250, 1.8), 0.035, 0.72, env(0.004, 0.03));
      return norm(o, 0.94);
    });

    // 脚步（四种地面）
    reg('step_sand', 4, () => {
      const o = new Float32Array(len(0.22)); const nz = filt(white(o.length), 'bp', 1300, 0.8);
      for (let i = 0; i < o.length; i++) { const t = i / SR; const g = Math.random() < 0.07 ? Math.random() * 1.6 : 0.25; o[i] += nz[i] * g * Math.exp(-t / 0.05) * (1 - Math.exp(-t / 0.004)); }
      mix(o, tone(0.08, 110, 60, 0.03), 0, 0.45, env(0.002, 0.03));
      mix(o, filt(white(len(0.08)), 'bp', 900, 1.0), 0.06, 0.5, env(0.002, 0.025));
      return norm(o, 0.8);
    });
    reg('step_stone', 4, () => {
      const o = new Float32Array(len(0.2));
      mix(o, filt(white(len(0.05)), 'bp', 2100 + rand(-300, 300), 1.2), 0, 1.6, env(0.0005, 0.012));
      mix(o, tone(0.06, 170, 90, 0.02), 0, 0.6, env(0.001, 0.02));
      mix(o, filt(white(len(0.08)), 'bp', 3000, 0.8), 0.05, 0.5, env(0.004, 0.025));
      return norm(o, 0.8);
    });
    reg('step_wood', 4, () => {
      const o = new Float32Array(len(0.25));
      mix(o, ring(0.25, [[190 + rand(-15, 15), 1, 0.06], [430, 0.6, 0.04], [880, 0.3, 0.03]]), 0, 0.8);
      mix(o, filt(white(len(0.05)), 'bp', 650, 2), 0, 1.2, env(0.001, 0.015));
      return norm(o, 0.8);
    });
    reg('step_metal', 4, () => {
      const o = new Float32Array(len(0.4));
      mix(o, ring(0.4, [[520 + rand(-40, 40), 1, 0.11], [1340, 0.7, 0.08], [2710, 0.5, 0.06], [3900, 0.3, 0.04]]), 0, 0.7);
      mix(o, filt(white(len(0.04)), 'bp', 1500, 1.5), 0, 1.2, env(0.0005, 0.01));
      return norm(o, 0.8);
    });
    reg('step_snow', 4, () => {
      const o = new Float32Array(len(0.26));
      const crunch = filt(white(o.length), 'bp', 1650 + rand(-220, 220), 0.9);
      const low = filt(white(o.length), 'bp', 440 + rand(-60, 60), 1.1);
      for (let i = 0; i < o.length; i++) {
        const t = i / SR;
        const e = (1 - Math.exp(-t / 0.018)) * Math.exp(-t / 0.068);
        const grain = Math.random() < 0.09 ? rand(1.1, 2.0) : 0.38;
        o[i] += (crunch[i] * grain * 1.1 + low[i] * 1.35) * e;
      }
      mix(o, tone(0.09, 96, 52, 0.03), 0, 0.42, env(0.006, 0.04));
      mix(o, filt(white(len(0.11)), 'bp', 2100 + rand(-200, 200), 1.2), 0.055, 0.55, env(0.006, 0.035));
      return norm(o, 0.78);
    });
    reg('step_ice', 4, () => {
      const o = new Float32Array(len(0.24));
      mix(o, filt(white(len(0.04)), 'hp', 2900), 0, 1.5, env(0.0004, 0.01));
      mix(o, ring(0.18, [[2550 + rand(-250, 250), 0.55, 0.035], [4120 + rand(-300, 300), 0.42, 0.026], [6100, 0.25, 0.016]]), 0, 0.72);
      mix(o, tone(0.05, 195, 105, 0.018), 0, 0.48, env(0.0005, 0.018));
      for (let k = 0; k < 4; k++) mix(o, click(rand(3200, 6400), 3.4, 0.0025, 0.025), 0.01 + k * 0.022 + rand(0, 0.01), 0.45);
      return norm(o, 0.8);
    });
    reg('jump', 2, () => { const o = new Float32Array(len(0.2)); mix(o, filt(white(len(0.2)), 'bp', 2400, 0.6), 0, 0.8, env(0.02, 0.05)); mix(o, click(3000, 4, 0.004), 0.03, 0.3); return norm(o, 0.5); });
    reg('land', 2, () => {
      const o = new Float32Array(len(0.3));
      mix(o, tone(0.15, 95, 48, 0.03), 0, 1, env(0.002, 0.06));
      mix(o, filt(white(len(0.15)), 'lp', 520), 0, 1.6, env(0.002, 0.05));
      for (let k = 0; k < 3; k++) mix(o, click(2600 + rand(-500, 500), 4, 0.004), 0.02 + k * 0.025 + rand(0, 0.01), 0.35);
      return norm(o, 0.85);
    });
    reg('slidemove', 1, () => {
      const o = new Float32Array(len(0.95)); const nz = filt(filt(white(o.length), 'lp', 1900), 'hp', 250);
      const nz2 = filt(white(o.length), 'bp', 800, 0.9);
      for (let i = 0; i < o.length; i++) {
        const t = i / SR; const e = (1 - Math.exp(-t / 0.02)) * (t < 0.45 ? 1 : Math.exp(-(t - 0.45) / 0.16));
        const grain = Math.random() < 0.05 ? 1.8 : 1;
        o[i] = (nz[i] * 0.9 * grain + nz2[i] * 1.2) * e;
      }
      mix(o, filt(white(len(0.9)), 'lp', 180), 0, 2.0, (t) => (1 - Math.exp(-t / 0.03)) * Math.exp(-t / 0.4));
      return norm(o, 0.75);
    });

    // 子弹命中
    reg('imp_stone', 3, () => { const o = new Float32Array(len(0.25)); mix(o, filt(white(len(0.03)), 'hp', 2500), 0, 1.6, env(0.0002, 0.006)); mix(o, filt(white(len(0.2)), 'bp', 1500, 0.8), 0.004, 0.8, env(0.002, 0.04)); mix(o, tone(0.05, 200, 120, 0.02), 0, 0.3, env(0.001, 0.015)); return norm(o, 0.8); });
    reg('imp_wood', 3, () => { const o = new Float32Array(len(0.2)); mix(o, filt(white(len(0.08)), 'bp', 700, 2), 0, 2, env(0.0005, 0.035)); mix(o, tone(0.1, 240, 180, 0.03), 0, 0.5, env(0.001, 0.04)); mix(o, filt(white(len(0.02)), 'hp', 3000), 0, 0.5, env(0.0002, 0.004)); return norm(o, 0.8); });
    reg('imp_metal', 3, () => { const o = new Float32Array(len(0.3)); mix(o, ring(0.3, [[1800 + rand(-200, 200), 0.6, 0.1], [2650, 0.45, 0.08], [4100, 0.35, 0.05]]), 0, 1); mix(o, click(3000, 2, 0.003), 0, 0.7); return norm(o, 0.75); });
    reg('imp_sand', 3, () => { const o = new Float32Array(len(0.18)); mix(o, filt(white(len(0.18)), 'lp', 1000), 0, 2, env(0.001, 0.045)); mix(o, filt(white(len(0.03)), 'bp', 2500, 1), 0, 0.4, env(0.0003, 0.006)); return norm(o, 0.6); });
    reg('imp_snow', 3, () => {
      const o = new Float32Array(len(0.22));
      mix(o, filt(white(len(0.2)), 'lp', 720), 0, 1.85, env(0.003, 0.055));
      mix(o, filt(white(len(0.12)), 'bp', 1850 + rand(-200, 200), 1.1), 0.003, 0.95, env(0.002, 0.032));
      mix(o, tone(0.07, 105, 52, 0.022), 0, 0.38, env(0.002, 0.028));
      return norm(o, 0.64);
    });
    reg('imp_ice', 3, () => {
      const o = new Float32Array(len(0.3));
      mix(o, filt(white(len(0.03)), 'hp', 3400), 0, 1.8, env(0.0002, 0.007));
      mix(o, ring(0.26, [[2850 + rand(-260, 260), 0.72, 0.055], [4620 + rand(-350, 350), 0.56, 0.04], [6900 + rand(-400, 400), 0.38, 0.026]]), 0, 0.9);
      for (let k = 0; k < 5; k++) mix(o, click(rand(3500, 7400), 3.6, 0.0025, 0.025), 0.006 + rand(0, 0.07), rand(0.35, 0.7));
      mix(o, filt(white(len(0.14)), 'bp', 2000, 1.1), 0.002, 0.85, env(0.001, 0.032));
      return norm(o, 0.82);
    });
    reg('imp_flesh', 3, () => { const o = new Float32Array(len(0.2)); mix(o, tone(0.1, 120, 70, 0.02), 0, 1, env(0.001, 0.04)); mix(o, filt(white(len(0.12)), 'lp', 700), 0, 1.6, env(0.001, 0.05)); mix(o, filt(white(len(0.05)), 'bp', 1200, 2), 0.004, 0.8, env(0.001, 0.02)); return norm(o, 0.8); });
    // 命中反馈（射手听到：强化低频厚重感 + 高频清脆打击感）
    reg('hit_body', 2, () => {
      const o = new Float32Array(len(0.16));
      mix(o, tone(0.11, 175, 68, 0.022), 0, 1.25, env(0.0005, 0.038));
      mix(o, filt(white(len(0.11)), 'bp', 1120, 0.9), 0, 2.1, env(0.0005, 0.028));
      mix(o, click(3100, 3.2, 0.003), 0, 0.85);
      return norm(o, 0.84);
    });
    reg('hs_helmet', 2, () => {
      const o = new Float32Array(len(0.62));
      mix(o, ring(0.62, [[3200, 1.05, 0.28], [4520, 0.7, 0.20], [6250, 0.45, 0.14], [2100, 0.4, 0.30]]), 0, 1);
      mix(o, filt(white(len(0.025)), 'hp', 3800), 0, 1.5, env(0.0002, 0.004));
      mix(o, tone(0.09, 210, 82, 0.02), 0, 0.8, env(0.0004, 0.03));
      return norm(o, 0.88);
    });
    reg('hs_flesh', 2, () => {
      const o = new Float32Array(len(0.22));
      mix(o, filt(white(len(0.025)), 'hp', 2800), 0, 1.3, env(0.0002, 0.004));
      mix(o, filt(white(len(0.13)), 'bp', 1750, 1.4), 0.002, 1.6, env(0.0008, 0.03));
      mix(o, tone(0.11, 220, 78, 0.02), 0, 1.0, env(0.0006, 0.032));
      return norm(o, 0.9);
    });
    reg('hs_dink', 2, () => {
      const o = new Float32Array(len(0.32));
      mix(o, ring(0.32, [[3420, 1.05, 0.13], [5140, 0.72, 0.095], [6860, 0.48, 0.065]]), 0, 1);
      mix(o, click(4600, 3.2, 0.0025), 0, 1.05);
      mix(o, tone(0.08, 240, 95, 0.018), 0, 0.65, env(0.0004, 0.026));
      return norm(o, 0.85);
    });
    // F01 短促清脆爆头受击/命中反馈（~130ms，瞬态干脆、零拖尾残音）
    reg('hs_hit_short', 2, () => {
      const o = new Float32Array(len(0.13));
      mix(o, click(4950, 3.8, 0.0022, 0.025), 0, 1.2);
      mix(o, ring(0.12, [[3680, 0.95, 0.042], [5420, 0.62, 0.030]]), 0, 0.95);
      mix(o, tone(0.055, 260, 105, 0.014), 0, 0.68, env(0.0003, 0.018));
      return norm(o, 0.84);
    });
    reg('hs_victim_short', 2, () => {
      const o = new Float32Array(len(0.16));
      mix(o, tone(0.09, 155, 52, 0.022), 0, 1.15, env(0.0004, 0.032));
      mix(o, click(3150, 2.8, 0.0032, 0.03), 0, 1.1);
      mix(o, ring(0.14, [[2240, 0.72, 0.045], [3380, 0.42, 0.032]]), 0, 0.82);
      return norm(o, 0.86);
    });
    reg('kill_confirm', 1, () => {
      const o = new Float32Array(len(0.22));
      mix(o, tone(0.09, 130, 52, 0.02), 0, 0.75, env(0.0005, 0.035));
      mix(o, ring(0.16, [[1046, 0.85, 0.06], [1568, 0.62, 0.055]]), 0, 1, env(0.001, 0.095));
      mix(o, click(3600, 4, 0.0025), 0, 0.65);
      return norm(o, 0.56);
    });
    reg('kill_hs', 1, () => {
      const o = new Float32Array(len(0.32));
      mix(o, tone(0.1, 145, 55, 0.022), 0, 0.8, env(0.0005, 0.04));
      mix(o, click(4800, 3.5, 0.0025), 0, 0.95);
      mix(o, ring(0.22, [[1318.5, 0.85, 0.07], [1975.5, 0.75, 0.075], [2637, 0.52, 0.065]]), 0.012, 1, env(0.001, 0.13));
      return norm(o, 0.68);
    });
    reg('hurt', 2, () => { const o = new Float32Array(len(0.35)); mix(o, tone(0.3, 85, 42, 0.05), 0, 1, env(0.002, 0.11)); mix(o, filt(white(len(0.3)), 'lp', 320), 0, 2, env(0.002, 0.09)); return norm(o, 0.8); });
    reg('armor_break', 2, () => {
      const o = new Float32Array(len(0.42));
      mix(o, filt(white(len(0.032)), 'hp', 3400), 0, 1.85, env(0.0002, 0.007));
      mix(o, ring(0.36, [[1620, 0.85, 0.075], [2580, 0.72, 0.06], [4200, 0.58, 0.042], [5850, 0.38, 0.028]]), 0, 1.0);
      mix(o, tone(0.14, 210, 54, 0.024), 0, 1.15, env(0.0006, 0.042));
      mix(o, filt(white(len(0.18)), 'bp', 1480, 1.4), 0.005, 1.5, env(0.002, 0.045));
      for (let k = 0; k < 5; k++) mix(o, click(rand(2900, 6200), 3.4, 0.0026, 0.024), 0.012 + k * 0.021, 0.6);
      return norm(o, 0.90);
    });
    reg('whiz', 3, () => {
      const n = len(0.20);
      const o = new Float32Array(n);
      const crack = filt(white(len(0.028)), 'bp', rand(2800, 4200), 2.1);
      mix(o, crack, 0.012, 1.35, env(0.0004, 0.009));
      const s = sweepBP(n, rand(3200, 4200), rand(820, 1220), 2.8);
      for (let i = 0; i < n; i++) { const t = i / n; s[i] *= Math.pow(Math.sin(Math.PI * Math.pow(t, 0.65)), 2); }
      mix(o, s, 0, 1.0);
      return norm(o, 0.62);
    });
    reg('ricochet', 2, () => { const n = len(0.4); const o = new Float32Array(n); let ph = 0; for (let i = 0; i < n; i++) { const t = i / SR; const f = 1300 + 1300 * Math.exp(-t / 0.12) + 60 * Math.sin(t * 90); ph += 2 * Math.PI * f / SR; o[i] = Math.sin(ph) * Math.exp(-t / 0.13) * (1 - Math.exp(-t / 0.004)); } mix(o, click(3000, 2, 0.003), 0, 0.8); return norm(o, 0.45); });

    // 投掷物 / 炸弹
    const boom = (sec, crackHP, bodyLP, bodyDec, tailDec, subF) => {
      const o = new Float32Array(len(sec));
      mix(o, filt(white(len(0.05)), 'hp', crackHP), 0, 1.5, env(0.0003, 0.01));
      mix(o, filt(white(len(1.5)), 'lp', bodyLP), 0, 3.2, env(0.002, bodyDec));
      mix(o, tone(1.2, subF * 2, subF, 0.06), 0, 1.2, env(0.003, 0.4));
      mix(o, filt(white(o.length), 'lp', 220), 0.02, 3.0, (t) => (1 - Math.exp(-t / 0.05)) * Math.exp(-t / tailDec));
      mix(o, filt(white(len(1.0)), 'hp', 2200), 0.25, 0.12, env(0.05, 0.35));
      return norm(o, 0.98);
    };
    reg('explode', 2, () => boom(2.6, 1500, 600, 0.35, 0.9, 32));
    reg('c4boom', 1, () => boom(4.0, 1200, 450, 0.55, 1.6, 26));
    reg('flashbang', 1, () => { const o = new Float32Array(len(1.6)); mix(o, filt(white(len(0.05)), 'hp', 2500), 0, 2, env(0.0002, 0.008)); mix(o, filt(white(len(0.6)), 'lp', 1300), 0, 2.2, env(0.001, 0.12)); mix(o, filt(white(o.length), 'lp', 500), 0.01, 1.6, env(0.02, 0.5)); return norm(o, 0.98); });
    reg('smokepop', 1, () => { const o = new Float32Array(len(4.0)); mix(o, tone(0.15, 140, 70, 0.03), 0, 0.6, env(0.001, 0.05)); mix(o, filt(filt(white(o.length), 'hp', 2200), 'lp', 7000), 0.03, 0.8, (t) => (1 - Math.exp(-t / 0.15)) * Math.exp(-t / 1.4)); return norm(o, 0.6); });
    reg('beep', 1, () => { const o = new Float32Array(len(0.14)); mix(o, ring(0.14, [[2950, 1, 1], [5900, 0.25, 1]]), 0, 1, (t) => (1 - Math.exp(-t / 0.002)) * (t < 0.09 ? 1 : Math.exp(-(t - 0.09) / 0.01))); return norm(o, 0.55); });
    reg('keypad', 3, () => { const o = new Float32Array(len(0.12)); mix(o, ring(0.12, [[1800 + randi(0, 6) * 150, 1, 1]]), 0, 1, (t) => (1 - Math.exp(-t / 0.002)) * Math.exp(-t / 0.05)); mix(o, click(3000, 3, 0.003), 0, 0.5); return norm(o, 0.45); });
    reg('armed', 1, () => { const o = new Float32Array(len(0.6)); mix(o, ring(0.25, [[1800, 1, 1]]), 0, 1, (t) => (t < 0.2 ? 1 : 0)); mix(o, ring(0.3, [[2400, 1, 1]]), 0.26, 1, (t) => (t < 0.25 ? 1 : 0)); return norm(o, 0.5); });
    reg('defused', 1, () => { const o = new Float32Array(len(0.6)); mix(o, ring(0.2, [[2400, 1, 1]]), 0, 1, (t) => (t < 0.16 ? 1 : 0)); mix(o, ring(0.3, [[1600, 1, 1]]), 0.2, 1, (t) => (t < 0.25 ? 1 : 0)); return norm(o, 0.5); });

    // 界面
    reg('ui_click', 1, () => { const o = new Float32Array(len(0.06)); mix(o, ring(0.06, [[1500, 1, 0.015]]), 0, 1); return norm(o, 0.35); });
    reg('ui_buy', 1, () => { const o = new Float32Array(len(0.25)); mix(o, click(2600, 4, 0.004), 0, 1); mix(o, ring(0.2, [[1760, 0.6, 0.05], [2640, 0.4, 0.05]]), 0.04, 1); return norm(o, 0.45); });
    reg('ui_deny', 1, () => { const o = new Float32Array(len(0.2)); for (let i = 0; i < o.length; i++) { const t = i / SR; o[i] = Math.sign(Math.sin(2 * Math.PI * 200 * t)) * 0.3 * Math.exp(-t / 0.06); } return norm(filt(o, 'lp', 1500), 0.35); });
    const chord = (notes, step, dec) => { const o = new Float32Array(len(notes.length * step + 1.2)); notes.forEach((f, k) => mix(o, ring(1.2, [[f, 1, dec], [f * 2, 0.3, dec * 0.6], [f * 3, 0.12, dec * 0.4]]), k * step, 1, env(0.01, 5))); return norm(o, 0.5); };
    reg('round_start', 1, () => chord([660, 880], 0.14, 0.15));
    reg('round_win', 1, () => chord([523, 659, 784, 1046], 0.12, 0.5));
    reg('round_lose', 1, () => chord([440, 392, 330], 0.2, 0.5));
    reg('heart', 1, () => {
      // G06 柔和低通双搏心跳（不掩盖脚步与拆弹高频信号）
      const o = new Float32Array(len(0.50));
      mix(o, tone(0.14, 66, 38, 0.028), 0, 0.95, env(0.006, 0.048));
      mix(o, tone(0.14, 58, 36, 0.028), 0.21, 0.65, env(0.006, 0.045));
      return norm(filt(o, 'lp', 180, 0.7), 0.56);
    });

    // v3.0 武器/燃烧弹/标点/模式音效
    reg('burst_toggle', 2, () => {
      const o = new Float32Array(len(0.09));
      mix(o, click(3400, 4.5, 0.003), 0, 1.1);
      mix(o, click(1950, 3.5, 0.004), 0.018, 0.85);
      mix(o, ring(0.06, [[4200, 0.28, 0.012]]), 0.018, 0.6);
      return norm(o, 0.72);
    });
    reg('moly_break', 2, () => {
      const o = new Float32Array(len(1.15));
      // 玻璃碎裂高频叮当 + 脆响
      mix(o, filt(white(len(0.08)), 'hp', 4200), 0, 1.5, env(0.0003, 0.022));
      for (let k = 0; k < 7; k++) {
        const f = rand(3200, 7800);
        mix(o, ring(0.14, [[f, 0.5, 0.035], [f * 1.37, 0.3, 0.025]]), rand(0, 0.11), 0.55);
      }
      // 爆燃呼啸声
      const nW = len(0.75);
      const sw = sweepBP(nW, 240, 1450, 1.1);
      mix(o, sw, 0.02, 2.2, (t) => (1 - Math.exp(-t / 0.035)) * Math.exp(-t / 0.24));
      mix(o, tone(0.32, 165, 56, 0.07), 0.015, 0.9, env(0.008, 0.14));
      mix(o, filt(white(len(0.9)), 'lp', 850), 0.04, 1.5, (t) => (1 - Math.exp(-t / 0.05)) * Math.exp(-t / 0.38));
      return norm(o, 0.95);
    });
    reg('fire_crackle', 3, () => {
      const n = len(0.95);
      const o = filt(filt(white(n), 'lp', 680), 'hp', 90);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const e = Math.sin(Math.PI * i / n);
        o[i] *= (0.35 + 0.25 * Math.sin(t * 17 + i * 0.0002)) * e;
      }
      for (let k = 0; k < 14; k++) {
        mix(o, click(rand(2200, 5200), rand(2.2, 4.5), rand(0.002, 0.006), 0.025), rand(0.05, 0.86), rand(0.4, 1.1));
      }
      return norm(o, 0.72);
    });
    reg('fire_extinguish', 2, () => {
      const n = len(1.45);
      const o = new Float32Array(n);
      mix(o, tone(0.2, 140, 58, 0.05), 0, 0.7, env(0.005, 0.08));
      const hiss = filt(filt(white(n), 'hp', 1750), 'lp', 6800);
      mix(o, hiss, 0.01, 1.5, (t) => (1 - Math.exp(-t / 0.025)) * Math.exp(-t / 0.48));
      const sw = sweepBP(len(1.1), 4400, 1450, 1.3);
      mix(o, sw, 0.02, 1.2, (t) => (1 - Math.exp(-t / 0.04)) * Math.exp(-t / 0.42));
      return norm(o, 0.82);
    });
    reg('ping', 1, () => {
      const o = new Float32Array(len(0.36));
      mix(o, ring(0.18, [[1568, 0.9, 0.055], [3136, 0.25, 0.03]]), 0, 1, env(0.002, 0.09));
      mix(o, ring(0.22, [[2093, 1.0, 0.075], [4186, 0.22, 0.035]]), 0.085, 1, env(0.002, 0.12));
      return norm(o, 0.52);
    });
    reg('ping_danger', 1, () => {
      const o = new Float32Array(len(0.44));
      mix(o, click(3600, 3, 0.003), 0, 0.5);
      mix(o, ring(0.16, [[988, 0.9, 0.05], [1480, 0.65, 0.045]]), 0, 1, env(0.001, 0.08));
      mix(o, click(3800, 3, 0.003), 0.115, 0.5);
      mix(o, ring(0.24, [[1175, 1.0, 0.07], [1760, 0.72, 0.06]]), 0.115, 1, env(0.001, 0.12));
      return norm(o, 0.62);
    });
    reg('level_up', 1, () => chord([587.3, 740.0, 880.0, 1174.7], 0.065, 0.24));
    reg('level_down', 1, () => {
      const o = chord([392.0, 311.1, 246.9], 0.11, 0.22);
      return norm(filt(o, 'lp', 1200), 0.52);
    });
    reg('challenge_tick', 1, () => {
      const o = new Float32Array(len(0.12));
      mix(o, click(3200, 4, 0.0025), 0, 0.55);
      mix(o, ring(0.1, [[1320, 0.9, 0.026]]), 0, 1, env(0.001, 0.04));
      return norm(o, 0.48);
    });
    reg('challenge_done', 1, () => chord([659.25, 880.0, 1046.5, 1318.5], 0.08, 0.30));
    // v4.0 燃烧弹打火机、C4 十秒警报、战术无线电
    reg('lighter', 2, () => {
      const o = new Float32Array(len(0.44));
      // 金属防风盖弹开叮响
      mix(o, click(3900 + rand(-250, 250), 4.2, 0.003), 0, 1.0);
      mix(o, ring(0.14, [[3150 + rand(-150, 150), 0.55, 0.04], [4880, 0.35, 0.025]]), 0.002, 0.75);
      // 打火轮摩擦火花
      mix(o, filt(white(len(0.045)), 'hp', 4200), 0.075, 1.35, env(0.001, 0.014));
      mix(o, click(5200, 3.0, 0.003), 0.085, 0.9);
      // 火焰点燃轻呼声
      const fl = sweepBP(len(0.28), 320, 1280, 1.15);
      mix(o, fl, 0.11, 1.7, (t) => (1 - Math.exp(-t / 0.025)) * Math.exp(-t / 0.095));
      mix(o, filt(white(len(0.26)), 'lp', 520), 0.115, 1.15, env(0.02, 0.085));
      return norm(o, 0.74);
    });
    reg('c4_10s', 1, () => {
      const o = new Float32Array(len(0.86));
      for (const at of [0, 0.42]) {
        mix(o, tone(0.18, 112, 68, 0.045), at, 0.85, env(0.004, 0.09));
        mix(o, ring(0.28, [[880, 0.85, 0.085], [1318.5, 0.48, 0.07], [1760, 0.36, 0.055]]), at, 0.9, env(0.002, 0.16));
      }
      return norm(o, 0.58);
    });
    reg('radio', 2, () => {
      const o = new Float32Array(len(0.20));
      mix(o, filt(white(len(0.032)), 'bp', 2400, 1.8), 0, 0.9, env(0.001, 0.012));
      mix(o, ring(0.055, [[1360, 0.95, 0.04], [2720, 0.25, 0.02]]), 0.014, 0.85, (t) => (t < 0.04 ? 1 : Math.exp(-(t - 0.04) / 0.008)));
      mix(o, ring(0.07, [[1780, 1.0, 0.05], [3560, 0.22, 0.02]]), 0.068, 0.9, (t) => (t < 0.05 ? 1 : Math.exp(-(t - 0.05) / 0.008)));
      mix(o, click(3100, 4.0, 0.0025), 0.145, 0.65);
      return norm(o, 0.48);
    });

    // ==================== v5.0 新武器机械 / 冷兵器 / 生化 / 机关 / 跑酷 / 播报音效 ====================
    // R8 左轮蓄力扳锤与弹巢棘轮卡嗒
    reg('revolver_cock', 2, () => {
      const o = new Float32Array(len(0.18));
      mix(o, click(3200, 4.5, 0.003), 0, 0.9);
      mix(o, click(2400, 4.0, 0.0035), 0.042, 1.0);
      mix(o, click(4100, 5.0, 0.003), 0.095, 1.2);
      mix(o, ring(0.11, [[2850, 0.45, 0.024], [4620, 0.28, 0.016]]), 0.095, 0.85);
      return norm(o, 0.72);
    });
    // M9 刺刀掏刀抛接翻转清脆金属响
    reg('m9_flip', 2, () => {
      const o = new Float32Array(len(0.32));
      const sw = sweepBP(len(0.18), 1100, 2900, 1.8);
      for (let i = 0; i < sw.length; i++) sw[i] *= Math.sin(Math.PI * i / sw.length);
      mix(o, sw, 0.02, 0.75);
      mix(o, click(3500, 3.8, 0.004), 0.18, 1.1);
      mix(o, ring(0.12, [[2200, 0.42, 0.032], [3800, 0.25, 0.020]]), 0.18, 0.7);
      return norm(o, 0.68);
    });
    // 赤霄唐横刀拔刀清脆出鞘龙吟
    reg('katana_draw', 2, () => {
      const o = new Float32Array(len(0.54));
      const sw = sweepBP(len(0.34), 1800, 5600, 2.6);
      mix(o, sw, 0.01, 0.95, (t) => (1 - Math.exp(-t / 0.03)) * Math.exp(-t / 0.14));
      mix(o, ring(0.48, [[2420, 0.72, 0.14], [3890, 0.56, 0.11], [5920, 0.38, 0.08], [7840, 0.22, 0.05]]), 0.02, 1.0);
      mix(o, click(4800, 4.2, 0.003), 0.012, 0.8);
      return norm(o, 0.78);
    });
    // 赤霄唐横刀纳刀归鞘锁扣清鸣
    reg('katana_sheath', 2, () => {
      const o = new Float32Array(len(0.36));
      const sw = sweepBP(len(0.16), 4400, 1800, 2.4);
      mix(o, sw, 0, 0.65, env(0.008, 0.07));
      mix(o, click(3200, 4.5, 0.004), 0.15, 1.25);
      mix(o, tone(0.08, 340, 140, 0.018), 0.15, 0.5, env(0.001, 0.025));
      mix(o, ring(0.22, [[2950, 0.65, 0.055], [4720, 0.42, 0.04]]), 0.152, 0.95);
      return norm(o, 0.74);
    });
    // 唐横刀极速斩风弧光挥砍
    reg('katana_slash', 3, () => {
      const n = len(0.32);
      const o = new Float32Array(n);
      const sw = sweepBP(n, rand(1100, 1450), rand(3600, 4600), 1.6);
      for (let i = 0; i < n; i++) o[i] = sw[i] * Math.pow(Math.sin(Math.PI * i / n), 1.5);
      mix(o, ring(0.22, [[3200 + rand(-200, 200), 0.35, 0.05], [5100, 0.20, 0.03]]), 0.04, 0.65);
      return norm(o, 0.74);
    });
    // 战术双刃斧沉重破风劈砍
    reg('tomahawk_chop', 3, () => {
      const n = len(0.30);
      const o = new Float32Array(n);
      const sw = sweepBP(n, rand(420, 560), rand(1350, 1750), 1.3);
      for (let i = 0; i < n; i++) o[i] = sw[i] * Math.pow(Math.sin(Math.PI * i / n), 1.4);
      mix(o, tone(0.12, 140, 52, 0.03), 0.06, 0.65, env(0.006, 0.045));
      return norm(o, 0.78);
    });
    // 生化母体低沉嘶吼
    reg('zombie_roar', 2, () => {
      const dur = 1.25, n = len(dur), o = new Float32Array(n);
      let ph1 = 0, ph2 = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const e = (1 - Math.exp(-t / 0.09)) * Math.exp(-Math.max(0, t - 0.32) / 0.38);
        const f1 = 92 + 52 * Math.exp(-t * 1.4) + 18 * Math.sin(t * 28);
        const f2 = f1 * 2.18 + 24 * Math.sin(t * 47);
        ph1 += 2 * Math.PI * f1 / SR;
        ph2 += 2 * Math.PI * f2 / SR;
        const grit = Math.tanh((Math.sin(ph1) * 1.4 + Math.sin(ph2) * 0.75 + Math.sin(ph1 * 3.1) * 0.5) * 1.6);
        o[i] = grit * e;
      }
      const rasp = filt(white(n), 'bp', 680, 1.5);
      mix(o, rasp, 0.04, 1.35, (t) => (1 - Math.exp(-t / 0.12)) * Math.exp(-t / 0.45));
      return norm(o, 0.90);
    });
    // 生化感染异变突刺警报
    reg('zombie_infect', 2, () => {
      const dur = 0.85, n = len(dur), o = new Float32Array(n);
      mix(o, tone(0.45, 160, 34, 0.09), 0, 1.3, env(0.004, 0.22));
      mix(o, filt(white(len(0.28)), 'bp', 920, 1.6), 0.01, 1.6, env(0.005, 0.09));
      mix(o, ring(0.55, [[466.2, 0.8, 0.18], [493.9, 0.72, 0.18], [932.3, 0.4, 0.14]]), 0.02, 0.95);
      return norm(o, 0.88);
    });
    // 生化利爪疾速撕裂
    reg('zombie_claw', 3, () => {
      const n = len(0.26), o = new Float32Array(n);
      const sw = sweepBP(n, rand(1200, 1600), rand(3800, 4800), 1.4);
      for (let i = 0; i < n; i++) o[i] = sw[i] * Math.pow(Math.sin(Math.PI * i / n), 1.3);
      mix(o, filt(white(len(0.12)), 'bp', 760, 1.8), 0.03, 1.2, env(0.003, 0.04));
      return norm(o, 0.80);
    });
    // 生化母体嗜血暴走激活
    reg('zombie_rage', 1, () => {
      const dur = 0.95, n = len(dur), o = new Float32Array(n);
      mix(o, tone(0.55, 62, 145, 0.22), 0, 1.25, env(0.03, 0.35));
      mix(o, sweepBP(len(0.75), 320, 1950, 2.0), 0.04, 1.4, env(0.05, 0.32));
      mix(o, ring(0.6, [[220, 0.7, 0.22], [311.1, 0.55, 0.20]]), 0.05, 0.85);
      return norm(o, 0.86);
    });
    // G10 灯具碎裂（灯泡爆裂 + 短促灯丝电火花）
    reg('lamp_break', 2, () => {
      const o = new Float32Array(len(0.52));
      mix(o, filt(white(len(0.04)), 'hp', 3800), 0, 1.8, env(0.0002, 0.012));
      mix(o, ring(0.24, [[5200, 0.65, 0.028], [6900, 0.45, 0.022], [3200, 0.38, 0.03]]), 0, 0.95);
      mix(o, filt(white(len(0.16)), 'bp', 2400, 2.2), 0.02, 0.7, env(0.002, 0.055));
      for (let k = 0; k < 4; k++) mix(o, click(rand(3600, 7400), 4.2, 0.002, 0.02), 0.04 + k * 0.045, 0.45);
      return norm(o, 0.78);
    });
    // 钢化战术玻璃迸裂飞溅
    reg('glass_shatter', 3, () => {
      const dur = 0.85, o = new Float32Array(len(dur));
      mix(o, filt(white(len(0.05)), 'hp', 3200), 0, 1.9, env(0.0003, 0.015));
      mix(o, tone(0.09, 260, 88, 0.02), 0, 0.7, env(0.0005, 0.03));
      for (let k = 0; k < 14; k++) {
        const at = k < 4 ? rand(0, 0.04) : rand(0.03, 0.42);
        const f = rand(3400, 8400);
        mix(o, ring(0.18, [[f, 0.55, 0.035], [f * 1.31, 0.38, 0.025], [f * 1.79, 0.22, 0.018]]), at, rand(0.32, 0.78));
      }
      return norm(o, 0.92);
    });
    // 金属通风口百叶栅栏破拆撞击
    reg('vent_break', 2, () => {
      const o = new Float32Array(len(0.68));
      mix(o, tone(0.16, 185, 58, 0.03), 0, 1.2, env(0.001, 0.055));
      mix(o, ring(0.52, [[420, 0.9, 0.14], [790, 0.75, 0.12], [1480, 0.55, 0.09], [2620, 0.38, 0.06]]), 0, 1.05);
      mix(o, filt(white(len(0.18)), 'bp', 1250, 1.4), 0.01, 1.3, env(0.002, 0.06));
      for (let k = 0; k < 3; k++) mix(o, click(rand(1600, 3200), 2.8, 0.008, 0.04), 0.08 + k * 0.09, 0.55);
      return norm(o, 0.88);
    });
    // 高能气流弹跳板定向抛射呼啸
    reg('jumppad', 2, () => {
      const dur = 0.52, n = len(dur), o = new Float32Array(n);
      mix(o, tone(0.36, 130, 560, 0.12), 0, 1.05, (t) => (1 - Math.exp(-t / 0.012)) * Math.exp(-t / 0.16));
      const sw = sweepBP(len(0.45), 360, 3200, 1.8);
      mix(o, sw, 0.01, 1.8, (t) => (1 - Math.exp(-t / 0.018)) * Math.exp(-t / 0.18));
      mix(o, ring(0.32, [[660, 0.55, 0.09], [990, 0.42, 0.08]]), 0.02, 0.7);
      return norm(o, 0.82);
    });
    // 跑酷分段存档点 / 通关庆祝
    reg('checkpoint', 1, () => chord([880, 1318.5], 0.06, 0.18));
    reg('parkour_finish', 1, () => chord([523.25, 659.25, 783.99, 1046.5, 1318.5], 0.075, 0.38));
    // 生化空投军火箱 & 剑圣觉醒
    reg('supply_drop', 1, () => {
      const o = chord([440, 554.37, 659.25, 880], 0.09, 0.32);
      mix(o, tone(0.24, 110, 48, 0.05), 0, 0.75, env(0.005, 0.1));
      return norm(o, 0.64);
    });
    reg('hero_awaken', 1, () => {
      const o = chord([392.0, 587.33, 783.99, 1174.66], 0.08, 0.45);
      mix(o, ring(0.55, [[2420, 0.4, 0.14], [3890, 0.3, 0.11]]), 0.08, 0.65);
      return norm(o, 0.72);
    });
    // 勋章横幅 / 连杀 / 首杀 / ACE 战地合成提示音
    reg('medal_unlock', 1, () => chord([783.99, 987.77, 1174.66, 1567.98], 0.065, 0.30));
    reg('killstreak', 1, () => {
      const o = new Float32Array(len(0.46));
      mix(o, tone(0.14, 150, 62, 0.03), 0, 0.8, env(0.001, 0.06));
      mix(o, ring(0.34, [[740, 0.85, 0.12], [1108.7, 0.72, 0.14], [1480, 0.55, 0.14]]), 0.01, 1.0);
      return norm(o, 0.62);
    });
    reg('first_blood', 1, () => {
      const o = new Float32Array(len(0.55));
      mix(o, tone(0.20, 180, 52, 0.04), 0, 0.95, env(0.002, 0.09));
      mix(o, ring(0.42, [[587.33, 0.85, 0.14], [880, 0.8, 0.16], [1174.66, 0.65, 0.18]]), 0.02, 0.95);
      mix(o, click(4200, 3.8, 0.003), 0.01, 0.7);
      return norm(o, 0.68);
    });
    reg('ace_banner', 1, () => chord([523.25, 659.25, 783.99, 1046.5, 1567.98], 0.08, 0.48));
    reg('announcer_tone', 1, () => {
      const o = new Float32Array(len(0.28));
      mix(o, ring(0.14, [[987.77, 0.85, 0.06], [1975.5, 0.28, 0.04]]), 0, 0.95);
      mix(o, ring(0.18, [[1318.5, 0.95, 0.08], [2637, 0.25, 0.05]]), 0.075, 0.95);
      return norm(o, 0.55);
    });
    // 跨模块兼容别名（供 game.js / net.js / killcam-mvp.js 直接调用）
    if (B.glass_shatter) B.glass_break = B.glass_shatter;
    if (B.medal_unlock) B.medal_chime = B.medal_unlock;

    // F04 水面与沙地表面反馈音效（纯程序化合成）
    reg('imp_water', 3, () => {
      const o = new Float32Array(len(0.38));
      // 水柱入水气泡低频扑通 + 高频水花飞溅
      mix(o, tone(0.11, 210 + rand(-30, 30), 75, 0.028), 0, 1.05, env(0.002, 0.038));
      mix(o, sweepBP(len(0.24), rand(1400, 1900), rand(3600, 4600), 1.3), 0.006, 1.45, env(0.008, 0.085));
      mix(o, filt(white(len(0.32)), 'bp', 2400 + rand(-300, 300), 0.9), 0.015, 1.15, env(0.012, 0.11));
      return norm(o, 0.80);
    });
    reg('water_wade', 3, () => {
      const o = new Float32Array(len(0.34));
      mix(o, tone(0.10, 145 + rand(-20, 20), 62, 0.03), 0, 0.72, env(0.004, 0.04));
      mix(o, sweepBP(len(0.26), 950, 2900, 1.1), 0.005, 1.35, env(0.01, 0.095));
      mix(o, filt(white(len(0.22)), 'bp', 1800 + rand(-250, 250), 1.0), 0.03, 0.88, env(0.012, 0.08));
      return norm(o, 0.68);
    });
    B.step_water = B.water_wade;
    reg('sand_slide', 2, () => {
      const o = new Float32Array(len(0.30));
      const nz = filt(white(o.length), 'bp', 1550 + rand(-180, 180), 0.85);
      for (let i = 0; i < o.length; i++) {
        const t = i / SR;
        const grain = Math.random() < 0.08 ? 1.7 : 0.45;
        o[i] = nz[i] * grain * (1 - Math.exp(-t / 0.015)) * Math.exp(-t / 0.09);
      }
      mix(o, filt(white(len(0.18)), 'lp', 650), 0, 0.75, env(0.005, 0.065));
      return norm(o, 0.56);
    });

    // F03 动态门开关音效
    reg('door_open', 2, () => {
      const o = new Float32Array(len(0.42));
      mix(o, click(2500 + rand(-200, 200), 3.4, 0.006, 0.045), 0, 1.15);
      mix(o, tone(0.09, 170, 92, 0.025), 0.008, 0.65, env(0.002, 0.035));
      mix(o, sweepBP(len(0.28), 380, 740, 3.2), 0.04, 0.62, env(0.02, 0.11));
      mix(o, ring(0.22, [[420 + rand(-25, 25), 0.35, 0.06], [890, 0.22, 0.045]]), 0.05, 0.55);
      return norm(o, 0.74);
    });
    reg('door_close', 2, () => {
      const o = new Float32Array(len(0.44));
      mix(o, sweepBP(len(0.16), 620, 310, 2.4), 0, 0.55, env(0.01, 0.06));
      mix(o, tone(0.16, 128, 44, 0.035), 0.12, 1.35, env(0.002, 0.055));
      mix(o, filt(white(len(0.12)), 'lp', 520), 0.12, 1.65, env(0.001, 0.042));
      mix(o, click(2100 + rand(-180, 180), 3.2, 0.006, 0.04), 0.135, 0.95);
      return norm(o, 0.84);
    });

    // F08 暴雨远雷滚鸣
    reg('thunder', 2, () => {
      const dur = 3.6, n = len(dur), o = new Float32Array(n);
      mix(o, filt(white(len(0.16)), 'bp', 950 + rand(-150, 150), 0.9), 0, 1.1, env(0.008, 0.06));
      const rum = filt(filt(white(n), 'lp', 185), 'hp', 28);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const roll = (1 - Math.exp(-t / 0.14)) * Math.exp(-t / 1.35) * (0.62 + 0.38 * Math.sin(t * 4.3 + 0.6) * Math.sin(t * 1.9));
        o[i] += rum[i] * 2.6 * roll;
      }
      mix(o, tone(1.8, 72, 29, 0.45), 0.08, 0.68, env(0.04, 0.85));
      return norm(o, 0.85);
    });
  }

  // 多地图程序化环境循环音（按需惰性合成，避免启动时生成全部 5 张地图 ~2.9M 采样）
  function makeLoop(f, fadeSec = 1.0, peak = 0.5) {
    const x = Math.min(len(fadeSec), f.length >> 2);
    for (let i = 0; i < x; i++) {
      const k = i / x;
      f[i] = f[i] * k + f[f.length - x + i] * (1 - k);
    }
    return norm(f.subarray(0, f.length - x), peak, true);
  }
  const AMB_GEN = {
    dust() {
      const n = len(12); const o = new Float32Array(n); let b = 0;
      for (let i = 0; i < n; i++) { b = (b + (Math.random() * 2 - 1) * 0.02) * 0.998; o[i] = b; }
      const f = filt(filt(o, 'lp', 650), 'hp', 40);
      for (let i = 0; i < n; i++) { const t = i / SR; f[i] *= 0.55 + 0.25 * Math.sin(t * 0.7) + 0.2 * Math.sin(t * 0.23 + 1.3); }
      return makeLoop(f, 1.0, 0.5);
    },
    snow() {
      const n = len(11);
      const base = filt(filt(white(n), 'lp', 480), 'hp', 55);
      const w1 = filt(white(n), 'bp', 940, 5.5);
      const w2 = filt(white(n), 'bp', 1580, 6.5);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const g1 = 0.45 + 0.4 * Math.sin(t * 0.58 + 0.4) + 0.15 * Math.sin(t * 1.31);
        const g2 = 0.35 + 0.45 * Math.sin(t * 0.41 + 2.2);
        f[i] = base[i] * (0.65 + 0.25 * Math.sin(t * 0.35)) + w1[i] * 1.15 * g1 + w2[i] * 0.72 * g2;
      }
      return makeLoop(f, 1.0, 0.48);
    },
    embers() {
      const n = len(12);
      const surf = filt(filt(white(n), 'lp', 360), 'hp', 35);
      const air = filt(white(n), 'bp', 780, 1.2);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const wave = 0.52 + 0.38 * Math.sin(t * 0.85) + 0.1 * Math.sin(t * 0.31 + 1.1);
        const drone = (Math.sin(2 * Math.PI * 62 * t) * 0.14 + Math.sin(2 * Math.PI * 124 * t) * 0.06) * (0.7 + 0.3 * Math.sin(t * 0.45));
        f[i] = surf[i] * 1.5 * wave + air[i] * 0.24 * (0.6 + 0.4 * Math.sin(t * 0.5 + 1.8)) + drone;
      }
      return makeLoop(f, 1.0, 0.5);
    },
    mars() {
      const n = len(12);
      const sub = filt(filt(white(n), 'lp', 220), 'hp', 38);
      const res1 = filt(white(n), 'bp', 285, 6.0);
      const res2 = filt(white(n), 'bp', 440, 7.2);
      const hiss = filt(white(n), 'bp', 1240, 1.4);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const swell = 0.5 + 0.35 * Math.sin(t * 0.52) + 0.15 * Math.sin(t * 1.17 + 0.8);
        const eerie = 0.55 + 0.45 * Math.sin(t * 0.37 + 1.9);
        f[i] = sub[i] * 1.1 * swell + res1[i] * 1.65 * eerie + res2[i] * 1.05 * (0.5 + 0.5 * Math.sin(t * 0.29 + 3.1)) + hiss[i] * 0.48 * swell;
      }
      return makeLoop(f, 1.0, 0.5);
    },
    sea() {
      const n = len(12);
      const surf = filt(filt(white(n), 'lp', 560), 'hp', 48);
      const breeze = filt(white(n), 'bp', 1120, 1.25);
      const hull = filt(filt(white(n), 'lp', 150), 'hp', 32);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const wave = 0.46 + 0.40 * Math.sin(t * 0.78) + 0.14 * Math.sin(t * 0.33 + 1.4);
        const wind = 0.50 + 0.35 * Math.sin(t * 0.48 + 0.9);
        const engine = Math.sin(2 * Math.PI * 56 * t) * 0.08 + Math.sin(2 * Math.PI * 112 * t) * 0.03;
        f[i] = surf[i] * 1.45 * wave + breeze[i] * 0.38 * wind + hull[i] * 0.75 + engine;
      }
      return makeLoop(f, 1.0, 0.48);
    },
    rain() {
      const n = len(11);
      const shower = filt(filt(white(n), 'lp', 3400), 'hp', 480);
      const city = filt(filt(white(n), 'lp', 190), 'hp', 38);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const gust = 0.72 + 0.20 * Math.sin(t * 0.65) + 0.08 * Math.sin(t * 1.42 + 0.7);
        const hum = Math.sin(2 * Math.PI * 72 * t) * 0.06 + Math.sin(2 * Math.PI * 144 * t) * 0.025;
        f[i] = shower[i] * 0.85 * gust + city[i] * 0.75 + hum;
      }
      return makeLoop(f, 1.0, 0.46);
    },
    lab() {
      const n = len(12);
      const vent = filt(filt(white(n), 'lp', 420), 'hp', 45);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const pulse = 0.78 + 0.22 * Math.sin(t * 1.15);
        const core = Math.sin(2 * Math.PI * 58 * t) * 0.18 + Math.sin(2 * Math.PI * 116 * t) * 0.08 + Math.sin(2 * Math.PI * 174 * t) * 0.04;
        f[i] = vent[i] * 0.95 + core * pulse;
      }
      return makeLoop(f, 1.0, 0.46);
    },
    space() {
      const n = len(12);
      const air = filt(filt(white(n), 'lp', 300), 'hp', 36);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const swell = 0.65 + 0.35 * Math.sin(t * 0.42);
        const pad = Math.sin(2 * Math.PI * 64 * t) * 0.14 + Math.sin(2 * Math.PI * 96 * t) * 0.07 + Math.sin(2 * Math.PI * 192 * t) * 0.025 * swell;
        f[i] = air[i] * 0.72 + pad;
      }
      return makeLoop(f, 1.0, 0.44);
    },
    arena() {
      const n = len(12);
      const wind = filt(filt(white(n), 'lp', 520), 'hp', 42);
      const res = filt(white(n), 'bp', 340, 5.0);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const sw = 0.55 + 0.32 * Math.sin(t * 0.54) + 0.13 * Math.sin(t * 1.18 + 1.2);
        f[i] = wind[i] * 1.15 * sw + res[i] * 0.95 * (0.5 + 0.5 * Math.sin(t * 0.38 + 2.1));
      }
      return makeLoop(f, 1.0, 0.46);
    },
    // F08 6 套气候预设专属环境风/雨/夜底噪
    noon() {
      const n = len(11);
      const air = filt(filt(white(n), 'lp', 480), 'hp', 55);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        f[i] = air[i] * (0.45 + 0.25 * Math.sin(t * 0.52) + 0.15 * Math.sin(t * 1.1 + 0.9));
      }
      return makeLoop(f, 1.0, 0.38);
    },
    sunset() {
      const n = len(12);
      const breeze = filt(filt(white(n), 'lp', 580), 'hp', 45);
      const warm = filt(white(n), 'bp', 310, 3.2);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const sw = 0.52 + 0.32 * Math.sin(t * 0.48 + 0.3) + 0.16 * Math.sin(t * 0.96);
        f[i] = breeze[i] * 0.85 * sw + warm[i] * 0.55 * (0.55 + 0.45 * Math.sin(t * 0.31 + 1.5));
      }
      return makeLoop(f, 1.0, 0.44);
    },
    rainstorm() {
      const n = len(11);
      const downpour = filt(filt(white(n), 'lp', 4200), 'hp', 520);
      const gale = filt(filt(white(n), 'lp', 340), 'hp', 42);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const gust = 0.72 + 0.20 * Math.sin(t * 0.78) + 0.08 * Math.sin(t * 1.65 + 0.4);
        f[i] = downpour[i] * 1.05 * gust + gale[i] * 1.18 * (0.65 + 0.35 * Math.sin(t * 0.44 + 1.1));
      }
      return makeLoop(f, 1.0, 0.52);
    },
    night() {
      const n = len(12);
      const hush = filt(filt(white(n), 'lp', 320), 'hp', 38);
      const cricket = filt(white(n), 'bp', 4100, 14.0);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const chirp = Math.max(0, Math.sin(t * 2.4)) * Math.max(0, Math.sin(t * 36.0)) * 0.12;
        f[i] = hush[i] * (0.62 + 0.28 * Math.sin(t * 0.36)) + cricket[i] * chirp;
      }
      return makeLoop(f, 1.0, 0.40);
    },
    morning_fog() {
      const n = len(12);
      const mist = filt(filt(white(n), 'lp', 420), 'hp', 50);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        f[i] = mist[i] * (0.52 + 0.24 * Math.sin(t * 0.32 + 0.7));
      }
      return makeLoop(f, 1.0, 0.38);
    },
    sandstorm() {
      const n = len(12);
      const gale = filt(filt(white(n), 'lp', 760), 'hp', 55);
      const grit = filt(white(n), 'bp', 1850, 1.6);
      const howl = filt(white(n), 'bp', 520, 6.5);
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const surge = 0.58 + 0.28 * Math.sin(t * 0.68) + 0.14 * Math.sin(t * 1.48 + 0.9);
        f[i] = gale[i] * 1.25 * surge + grit[i] * 0.52 * surge + howl[i] * 1.05 * (0.45 + 0.55 * Math.sin(t * 0.41 + 2.0));
      }
      return makeLoop(f, 1.0, 0.54);
    },
  };
  function ensureAmb(kind) {
    const k = AMB_GEN[kind] ? kind : 'dust';
    const bk = 'amb_' + k;
    if (!B[bk] && ctx) {
      reg(bk, 1, AMB_GEN[k]);
      if (k === 'dust') B.wind = B.amb_dust;
    }
    return B[bk];
  }

  // C04 原创程序化 MVP 音乐盒合成器（100% WebAudio 算法生成，零外部音频）
  function synthWaveVoice(sec, freq, type, detune = 0.003) {
    const n = len(sec);
    const o = new Float32Array(n);
    const f1 = freq * (1 - detune);
    const f2 = freq * (1 + detune);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let s = 0;
      if (type === 'saw') {
        const p1 = (f1 * t) % 1;
        const p2 = (f2 * t) % 1;
        s = ((2 * p1 - 1) + (2 * p2 - 1)) * 0.5;
      } else if (type === 'brass') {
        const p = 2 * Math.PI * freq * t;
        s = Math.sin(p) * 0.55 + Math.sin(p * 2) * 0.30 + Math.sin(p * 3) * 0.16 + Math.sin(p * 4) * 0.08 + Math.sin(p * 5) * 0.04;
      } else if (type === 'bell') {
        const p = 2 * Math.PI * freq * t;
        const mod = Math.sin(p * 2.0) * 1.4 * Math.exp(-t / 0.25);
        s = Math.sin(p + mod) * 0.75 + Math.sin(p * 3.0) * 0.18 * Math.exp(-t / 0.14);
      } else {
        const p1 = 2 * Math.PI * f1 * t;
        const p2 = 2 * Math.PI * f2 * t;
        s = (Math.sin(p1) + Math.sin(p2) + 0.35 * Math.sin(p1 * 2) + 0.15 * Math.sin(p2 * 3)) * 0.42;
      }
      o[i] = s;
    }
    return o;
  }

  const MVP_KIT_GEN = {
    default_sandstorm() {
      const dur = 3.9, o = new Float32Array(len(dur));
      // 沙漠低鼓节奏
      const kicks = [0, 0.32, 0.64, 0.96, 1.28, 1.60, 1.92, 2.24, 2.56];
      for (const at of kicks) {
        mix(o, tone(0.18, 118, 42, 0.045), at, 0.72, env(0.002, 0.095));
      }
      for (const at of [0.32, 0.96, 1.60, 2.24, 2.56]) {
        mix(o, filt(white(len(0.12)), 'bp', 1800, 1.1), at, 0.45, env(0.001, 0.045));
      }
      // 英雄主旋律（D4 -> F4 -> A4 -> G4 -> A4 -> D5）
      const melody = [
        [0.00, 293.66, 0.30], [0.32, 349.23, 0.30], [0.64, 440.00, 0.46],
        [1.12, 392.00, 0.22], [1.36, 440.00, 0.28], [1.68, 523.25, 0.34],
        [2.04, 587.33, 1.35],
      ];
      for (const [at, f, d] of melody) {
        mix(o, filt(synthWaveVoice(d, f, 'brass'), 'lp', 2800, 0.8), at, 0.52, env(0.014, d * 0.55));
        mix(o, ring(d * 0.9, [[f * 2, 0.24, 0.18]]), at, 0.32, env(0.008, d * 0.5));
      }
      // 尾音大三和弦收束
      for (const f of [146.83, 293.66, 369.99, 440.0, 587.33]) {
        mix(o, filt(synthWaveVoice(1.5, f, 'pad'), 'lp', 2400, 0.7), 2.04, 0.28, env(0.04, 0.65));
      }
      return norm(o, 0.78);
    },
    synth_overdrive() {
      const dur = 3.8, o = new Float32Array(len(dur));
      // 合成波四拍强底鼓 + 门限军鼓
      for (let k = 0; k < 10; k++) {
        const at = k * 0.34;
        mix(o, tone(0.16, 138, 38, 0.036), at, 0.78, env(0.001, 0.08));
        if (k % 2 === 1) {
          mix(o, filt(white(len(0.16)), 'hp', 1400), at, 0.52, env(0.001, 0.06));
        }
      }
      // 16 分音符电音贝斯与霓虹琶音
      const arp = [220, 261.63, 329.63, 440, 329.63, 261.63, 293.66, 349.23, 440, 523.25, 587.33, 659.25, 880, 659.25, 587.33, 880];
      for (let i = 0; i < arp.length; i++) {
        const at = i * 0.17;
        const v = filt(synthWaveVoice(0.22, arp[i], 'saw', 0.005), 'lp', 3400, 1.1);
        mix(o, v, at, 0.34, env(0.005, 0.11));
        if (i % 2 === 0) {
          const bass = filt(synthWaveVoice(0.24, arp[i] * 0.25, 'saw', 0.002), 'lp', 620, 0.9);
          mix(o, bass, at, 0.44, env(0.004, 0.13));
        }
      }
      for (const f of [220, 329.63, 440, 659.25, 880]) {
        mix(o, filt(synthWaveVoice(1.2, f, 'saw', 0.006), 'lp', 2600, 0.8), 2.45, 0.24, env(0.03, 0.55));
      }
      return norm(o, 0.78);
    },
    desert_brass() {
      const dur = 4.0, o = new Float32Array(len(dur));
      // 荒漠号角（弗里吉亚调式：E -> F -> G# -> A -> B -> E5）
      const notes = [
        [0.00, 164.81, 0.45], [0.46, 174.61, 0.34], [0.82, 207.65, 0.44],
        [1.28, 220.00, 0.34], [1.64, 246.94, 0.44], [2.10, 329.63, 1.55],
      ];
      for (const [at, f, d] of notes) {
        mix(o, filt(synthWaveVoice(d, f, 'brass'), 'lp', 2200, 0.9), at, 0.58, env(0.025, d * 0.6));
        mix(o, filt(synthWaveVoice(d, f * 2, 'brass'), 'lp', 3000, 0.8), at, 0.28, env(0.03, d * 0.55));
      }
      for (const at of [0.0, 0.82, 1.64, 2.10]) {
        mix(o, tone(0.32, 92, 46, 0.09), at, 0.85, env(0.004, 0.18));
      }
      for (const f of [164.81, 246.94, 329.63, 415.30]) {
        mix(o, filt(synthWaveVoice(1.6, f, 'brass'), 'lp', 2100, 0.7), 2.10, 0.26, env(0.05, 0.72));
      }
      return norm(o, 0.78);
    },
    cyber_pulse() {
      const dur = 3.7, o = new Float32Array(len(dur));
      // 子弹节拍 + FM 晶铃主音
      for (let i = 0; i < 16; i++) {
        const at = i * 0.18;
        if (i % 4 === 0) mix(o, tone(0.16, 125, 36, 0.04), at, 0.82, env(0.001, 0.09));
        if (i % 4 === 2) mix(o, click(3600, 2.2, 0.015, 0.06), at, 0.55);
        mix(o, filt(white(len(0.03)), 'hp', 6200), at, i % 2 === 0 ? 0.22 : 0.14, env(0.0005, 0.012));
      }
      const bells = [
        [0.00, 523.25], [0.18, 659.25], [0.36, 783.99], [0.72, 1046.5],
        [1.08, 987.77], [1.26, 783.99], [1.44, 880.00], [1.80, 1046.5],
        [2.16, 1318.5], [2.52, 1567.98],
      ];
      for (const [at, f] of bells) {
        mix(o, synthWaveVoice(0.65, f, 'bell'), at, 0.42, env(0.003, 0.26));
      }
      for (const f of [130.81, 261.63, 392.0, 523.25]) {
        mix(o, filt(synthWaveVoice(1.3, f, 'pad'), 'lp', 1800, 0.8), 2.16, 0.30, env(0.03, 0.58));
      }
      return norm(o, 0.78);
    },
    orchestral_valor() {
      const dur = 4.2, o = new Float32Array(len(dur));
      // 管弦进行：C大调史诗四和弦进行 -> 终章高音齐鸣
      const chords = [
        [0.00, 0.78, [130.81, 261.63, 329.63, 392.00]],
        [0.78, 0.78, [196.00, 246.94, 293.66, 392.00]],
        [1.56, 0.78, [174.61, 220.00, 261.63, 349.23]],
        [2.34, 1.70, [130.81, 261.63, 329.63, 392.00, 523.25, 659.25]],
      ];
      for (const [at, d, freqs] of chords) {
        mix(o, tone(0.28, 86, 44, 0.08), at, 0.72, env(0.006, 0.16));
        for (const f of freqs) {
          mix(o, filt(synthWaveVoice(d, f, 'pad', 0.004), 'lp', 2600, 0.7), at, 0.22, env(0.045, d * 0.62));
          mix(o, filt(synthWaveVoice(d * 0.9, f * 2, 'brass'), 'lp', 3100, 0.8), at + 0.02, 0.10, env(0.05, d * 0.45));
        }
      }
      // 终章金钟点睛
      mix(o, ring(1.3, [[1046.5, 0.8, 0.42], [1567.98, 0.45, 0.32], [2093.0, 0.3, 0.24]]), 2.36, 0.44, env(0.004, 0.65));
      return norm(o, 0.78);
    },
  };

  function ensureMvpKitBuffer(kitId) {
    const id = MVP_KIT_GEN[kitId] ? kitId : 'default_sandstorm';
    const bk = 'mvp_kit_' + id;
    if (!B[bk] && ctx) {
      reg(bk, 1, MVP_KIT_GEN[id]);
    }
    return B[bk];
  }

  function makeIR(sec, decay) {
    const n = len(sec); const ir = ctx.createBuffer(2, n, SR);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < n; i++) { const t = i / n; d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (i < len(0.008) ? 0 : 1); }
    }
    return ir;
  }

  const api = {
    get ctx() { return ctx; },
    get uiBus() { return uiBus; },
    get sfxBus() { return sfxBus; },
    get masterBus() { return master; },
    onInterrupted: null,
    ready: false,
    init() {
      if (ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try { ctx = new AC({ latencyHint: 'balanced' }); } catch (e) { ctx = new AC(); }
      SR = ctx.sampleRate;
      const vols = readVols(Settings.data);
      master = ctx.createGain(); master.gain.value = vols.m;
      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12; comp.knee.value = 10; comp.ratio.value = 5; comp.attack.value = 0.002; comp.release.value = 0.2;
      muffle = ctx.createBiquadFilter(); muffle.type = 'lowpass'; muffle.frequency.value = 20000; muffle.Q.value = 0.5;
      // Split volume buses:
      // sfxBus + rev -> muffle -> master; ambBus -> muffle -> master; uiBus -> master (bypasses flashbang muffle)
      muffle.connect(master); master.connect(comp); comp.connect(ctx.destination);
      sfxBus = ctx.createGain(); sfxBus.gain.value = vols.sfx; sfxBus.connect(muffle);
      ambBus = ctx.createGain(); ambBus.gain.value = vols.amb; ambBus.connect(muffle);
      uiBus = ctx.createGain(); uiBus.gain.value = vols.ui; uiBus.connect(master);
      const rev = ctx.createConvolver(); rev.buffer = makeIR(1.8, 3.2);
      revIn = ctx.createGain(); revIn.gain.value = 0.32; revIn.connect(rev); rev.connect(sfxBus);
      if ('onstatechange' in ctx) {
        ctx.onstatechange = () => {
          if (!ctx) return;
          if (ctx.state === 'running' && ambStarted && !windNode) {
            api.setAmbience(ambKind);
          } else if (ctx.state === 'interrupted' || ctx.state === 'suspended') {
            if (typeof api.onInterrupted === 'function') {
              try { api.onInterrupted(ctx.state); } catch (_) { /* ignore */ }
            }
          }
        };
      }
      synthAll();
      api.ready = true;
    },
    resume() {
      if (!ctx) return Promise.resolve();
      if (ctx.state === 'running') {
        if (ambStarted && !windNode) api.setAmbience(ambKind);
        return Promise.resolve();
      }
      try {
        const p = ctx.resume();
        if (p && typeof p.then === 'function') {
          return p.then(() => {
            if (ctx && ctx.state === 'running' && ambStarted && !windNode) api.setAmbience(ambKind);
          }).catch(() => {});
        }
      } catch (e) { /* noop */ }
      return Promise.resolve();
    },
    setVolume(v) {
      if (!ctx || !master) return;
      const muted = !!(Settings.data && Settings.data.muted);
      master.gain.setTargetAtTime(muted ? 0 : clamp(Number(v) || 0, 0, 1.5), ctx.currentTime, 0.05);
    },
    applySettings(d) {
      if (!ctx) return;
      const vols = readVols(d);
      const t = ctx.currentTime;
      if (master) master.gain.setTargetAtTime(vols.m, t, 0.05);
      if (sfxBus) sfxBus.gain.setTargetAtTime(vols.sfx, t, 0.05);
      if (ambBus) ambBus.gain.setTargetAtTime(vols.amb, t, 0.05);
      if (uiBus) uiBus.gain.setTargetAtTime(vols.ui, t, 0.05);
      if (d && (d.tinnitusOff || d.tinnitus === false || d.muted)) {
        stopTinnitusNow();
        if (d.muted) restoreAmbDuckNow();
      }
      if (d && (d.muted || (d.mvpMusicMute && !mvpMusicPreview))) {
        stopMvpMusicNow();
      }
    },
    has(name) {
      if (B[name]) return true;
      if (name === 'wind') return true;
      if (typeof name === 'string' && name.startsWith('amb_') && AMB_GEN[name.slice(4)]) return true;
      return false;
    },

    stopHeartbeat: stopHeartbeatNow,
    setCombatContext(next) {
      if (!next || typeof next !== 'object') return;
      combatCtx.alive = next.alive !== false;
      combatCtx.defusing = !!next.defusing;
      combatCtx.killcam = !!next.killcam;
      combatCtx.matchEnded = !!next.matchEnded;
      combatCtx.paused = !!next.paused;
      const S = (typeof Settings !== 'undefined' && Settings.data) || {};
      if (!combatCtx.alive || combatCtx.killcam || combatCtx.matchEnded || combatCtx.paused || S.v8Heartbeat === 'off' || S.muted || (typeof document !== 'undefined' && document.hidden)) {
        stopHeartbeatNow();
      }
    },

    // o: {pos, vol, rate, delay, lp, ref, roll, rev, noPitch, bus, dist}
    play(name, o = {}) {
      if (!ctx || ctx.state !== 'running') return null;
      const S = (typeof Settings !== 'undefined' && Settings.data) || {};
      if (name === 'heart') {
        const hidden = typeof document !== 'undefined' && !!document.hidden;
        if (hidden || S.muted || S.v8Heartbeat === 'off' || !combatCtx.alive || combatCtx.killcam || combatCtx.matchEnded || combatCtx.paused) {
          stopHeartbeatNow();
          return null;
        }
        stopHeartbeatNow();
        o = Object.assign({}, o);
        let mul = S.v8Heartbeat === 'soft' ? 0.48 : 0.85;
        if (combatCtx.defusing) mul *= 0.35;
        if (S.v8LowStimAudio) mul *= 0.55;
        o.vol = (o.vol == null ? 0.45 : Number(o.vol)) * mul;
      } else if (S.v8LowStimAudio && (name === 'whiz' || name === 'armor_break' || name === 'hurt')) {
        o = Object.assign({}, o, { vol: (o.vol == null ? 1 : Number(o.vol)) * 0.58 });
      }
      if (!B[name]) {
        if (name === 'wind') ensureAmb('dust');
        else if (typeof name === 'string' && name.startsWith('amb_') && AMB_GEN[name.slice(4)]) ensureAmb(name.slice(4));
      }
      const list = B[name];
      if (!list || !list.length) return null;
      const delay = Math.max(0, Number.isFinite(Number(o.delay)) ? Number(o.delay) : 0);
      const nowT = ctx.currentTime + delay;
      const cd = cooldownFor(name);
      if (cd > 0) {
        const prevT = lastPlayT[name];
        if (prevT != null && Math.abs(nowT - prevT) < cd) return null;
        lastPlayT[name] = prevT != null ? Math.max(prevT, nowT) : nowT;
      }
      if (o.pos) {
        if (voices >= 48) return null;
        if (voices >= 32 && isLowPriority3D(name)) return null;
      }
      const src = ctx.createBufferSource();
      src.buffer = list[(Math.random() * list.length) | 0];
      const noPitch = o.noPitch !== undefined ? !!o.noPitch : NO_PITCH_SOUNDS.has(name);
      const baseRate = clamp(Number.isFinite(Number(o.rate)) && Number(o.rate) > 0 ? Number(o.rate) : 1, 0.25, 4);
      src.playbackRate.value = baseRate * (noPitch ? 1 : 1 + (Math.random() - 0.5) * 0.06);
      let node = src;
      let lpFilter = null;
      if (o.lp && Number.isFinite(o.lp) && o.lp < 18000) {
        lpFilter = ctx.createBiquadFilter();
        lpFilter.type = 'lowpass'; lpFilter.frequency.value = clamp(o.lp, 120, 18000); lpFilter.Q.value = 0.6;
        node.connect(lpFilter); node = lpFilter;
      }
      const g = ctx.createGain();
      const vol = o.vol == null ? 1 : clamp(Number.isFinite(Number(o.vol)) ? Number(o.vol) : 1, 0, 3);
      g.gain.value = vol;
      node.connect(g);
      const busKind = o.bus || defaultBus(name);
      const targetBus = busKind === 'ui' ? uiBus : busKind === 'amb' ? ambBus : sfxBus;
      const revAmt = o.rev != null ? clamp(Number(o.rev) || 0, 0, 1.5) : (busKind === 'ui' || busKind === 'amb' ? 0 : 0.2);
      let panner = null, revSend = null;
      const hasValidPos = !!(o.pos && Number.isFinite(o.pos.x) && Number.isFinite(o.pos.y) && Number.isFinite(o.pos.z));
      if (hasValidPos) {
        const d = (o.dist != null && Number.isFinite(o.dist))
          ? o.dist
          : Math.hypot(o.pos.x - listenerPos.x, o.pos.y - listenerPos.y, o.pos.z - listenerPos.z);
        panner = ctx.createPanner();
        // 全距离统一使用 HRTF 双耳定位，避免 >20m 切 equalpower 时侧向单耳静音与响度跳变
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = o.ref || 3; panner.rolloffFactor = o.roll || 1; panner.maxDistance = 10000;
        if (panner.positionX) { panner.positionX.value = o.pos.x; panner.positionY.value = o.pos.y; panner.positionZ.value = o.pos.z; }
        else panner.setPosition(o.pos.x, o.pos.y, o.pos.z);
        g.connect(panner); panner.connect(targetBus);
        if (revAmt > 0) {
          revSend = ctx.createGain();
          revSend.gain.value = revAmt * (o.ref || 3) / ((o.ref || 3) + d * 0.6);
          g.connect(revSend); revSend.connect(revIn);
        }
      } else {
        g.connect(targetBus);
        if (revAmt > 0) {
          revSend = ctx.createGain();
          revSend.gain.value = revAmt;
          g.connect(revSend); revSend.connect(revIn);
        }
      }
      src.start(nowT);
      voices++;
      if (name === 'heart') { heartSrc = src; heartGain = g; }
      src.onended = () => {
        if (heartSrc === src) { heartSrc = null; heartGain = null; }
        voices = Math.max(0, voices - 1);
        try { src.disconnect(); } catch (e) { /* noop */ }
        if (lpFilter) try { lpFilter.disconnect(); } catch (e) { /* noop */ }
        try { g.disconnect(); } catch (e) { /* noop */ }
        if (panner) try { panner.disconnect(); } catch (e) { /* noop */ }
        if (revSend) try { revSend.disconnect(); } catch (e) { /* noop */ }
      };
      return src;
    },

    setListener(pos, fwd, up) {
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
        listenerPos.x = pos.x; listenerPos.y = pos.y; listenerPos.z = pos.z;
      } else return;
      if (!ctx || ctx.state !== 'running') return;
      if (!fwd || !up || !Number.isFinite(fwd.x) || !Number.isFinite(up.x)) return;
      const L = ctx.listener;
      if (L.positionX) {
        const t = ctx.currentTime;
        if (!listenerInit) {
          listenerInit = true;
          L.positionX.setValueAtTime(pos.x, t); L.positionY.setValueAtTime(pos.y, t); L.positionZ.setValueAtTime(pos.z, t);
          L.forwardX.setValueAtTime(fwd.x, t); L.forwardY.setValueAtTime(fwd.y, t); L.forwardZ.setValueAtTime(fwd.z, t);
          L.upX.setValueAtTime(up.x, t); L.upY.setValueAtTime(up.y, t); L.upZ.setValueAtTime(up.z, t);
        } else {
          L.positionX.setTargetAtTime(pos.x, t, 0.012); L.positionY.setTargetAtTime(pos.y, t, 0.012); L.positionZ.setTargetAtTime(pos.z, t, 0.012);
          L.forwardX.setTargetAtTime(fwd.x, t, 0.012); L.forwardY.setTargetAtTime(fwd.y, t, 0.012); L.forwardZ.setTargetAtTime(fwd.z, t, 0.012);
          L.upX.setTargetAtTime(up.x, t, 0.012); L.upY.setTargetAtTime(up.y, t, 0.012); L.upZ.setTargetAtTime(up.z, t, 0.012);
        }
      } else {
        L.setPosition(pos.x, pos.y, pos.z);
        L.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
      }
    },

    setAmbience(weatherKind) {
      const next = AMB_GEN[weatherKind] ? weatherKind : 'dust';
      ambKind = next;
      if (!ctx || !ambStarted || ctx.state !== 'running') return;
      if (windNode && activeAmbKind === next) return;
      const list = ensureAmb(next);
      if (!list || !list[0]) return;
      const t = ctx.currentTime;
      const hadPrev = !!(windNode && windGain);
      if (hadPrev) {
        const oldNode = windNode, oldGain = windGain;
        try {
          oldGain.gain.cancelScheduledValues(t);
          oldGain.gain.setValueAtTime(Math.max(oldGain.gain.value, 0.0001), t);
          oldGain.gain.setTargetAtTime(0.0001, t, 0.35);
          oldNode.stop(t + 1.6);
          oldNode.onended = () => {
            try { oldNode.disconnect(); } catch (e) { /* noop */ }
            try { oldGain.disconnect(); } catch (e) { /* noop */ }
          };
        } catch (e) { /* noop */ }
      }
      const nextNode = ctx.createBufferSource();
      nextNode.buffer = list[0];
      nextNode.loop = true;
      const nextGain = ctx.createGain();
      nextGain.gain.value = 0.0001;
      nextNode.connect(nextGain);
      nextGain.connect(ambBus);
      nextNode.start(t);
      const target = AMB_GAIN[next] || 0.16;
      nextGain.gain.setTargetAtTime(target, t, hadPrev ? 0.55 : 1.4);
      windNode = nextNode;
      windGain = nextGain;
      activeAmbKind = next;
    },

    startAmbience() {
      ambStarted = true;
      if (!ctx) return;
      if (windNode && activeAmbKind === ambKind) return;
      api.setAmbience(ambKind);
    },

    // F08 6 套气候预设专属环境风雷音效（切回菜单/切预设自动清理雷声定时器）
    setWeatherAudio(preset) {
      stopThunderTimer();
      if (!preset || preset === 'off' || preset === 'none') {
        weatherAudioPreset = null;
        return { preset: null, ambKind, thunderScheduled: false };
      }
      const key = String(preset).trim().toLowerCase();
      weatherAudioPreset = key;
      const mapped = AMB_GEN[key] ? key : (key === 'default' ? 'dust' : 'dust');
      api.setAmbience(mapped);
      let thunderScheduled = false;
      if (key === 'rainstorm') {
        thunderScheduled = true;
        const scheduleNextThunder = () => {
          if (weatherAudioPreset !== 'rainstorm') return;
          const delayMs = Math.round(rand(11000, 22000));
          thunderTimer = setTimeout(() => {
            thunderTimer = null;
            if (weatherAudioPreset !== 'rainstorm') return;
            const S = (typeof Settings !== 'undefined' && Settings.data) || {};
            const hidden = typeof document !== 'undefined' && !!document.hidden;
            if (ctx && ctx.state === 'running' && !S.muted && !hidden) {
              api.play('thunder', { vol: rand(0.38, 0.58), bus: 'amb', rev: 0.12 });
            }
            scheduleNextThunder();
          }, delayMs);
        };
        scheduleNextThunder();
      }
      return { preset: weatherAudioPreset, ambKind: mapped, thunderScheduled };
    },

    getWeatherAudioState() {
      return {
        preset: weatherAudioPreset,
        ambKind,
        thunderActive: !!thunderTimer,
      };
    },

    // F01 短促清脆爆头受击/命中反馈（严格尊重静音、低动态/低刺激设置）
    playHeadshotHit(opts = {}) {
      const S = (typeof Settings !== 'undefined' && Settings.data) || {};
      if (!ctx || ctx.state !== 'running' || S.muted) return null;
      if (typeof document !== 'undefined' && document.hidden) return null;
      const isVictim = !!(opts && opts.isVictim);
      const reduced = opts && opts.reducedMotion !== undefined
        ? !!opts.reducedMotion
        : !!(S.reducedMotion || S.v8ReducedMotion || S.v8LowStimAudio);
      const name = isVictim ? 'hs_victim_short' : 'hs_hit_short';
      const baseVol = opts && Number.isFinite(Number(opts.vol))
        ? clamp(Number(opts.vol), 0, 1.5)
        : (isVictim ? 0.82 : 0.78);
      const vol = baseVol * (reduced ? 0.62 : 1.0);
      return api.play(name, {
        vol,
        bus: isVictim ? 'sfx' : 'ui',
        rev: 0,
        noPitch: true,
      });
    },

    // F01 爆炸近距可选耳鸣 + 环境低通/音量压低（严格尊重 tinnitus === false / tinnitusOff / reducedMotion / muted）
    triggerExplosionTinnitus(distanceM = 0, intensity = 1) {
      const S = (typeof Settings !== 'undefined' && Settings.data) || {};
      const hidden = typeof document !== 'undefined' && !!document.hidden;
      if (!ctx || ctx.state !== 'running' || S.muted || hidden) {
        stopTinnitusNow();
        restoreAmbDuckNow();
        return { triggered: false, ringActive: false, ducked: false, strength: 0, duration: 0 };
      }
      const dist = Math.max(0, Number.isFinite(Number(distanceM)) ? Number(distanceM) : 0);
      const inten = clamp(Number.isFinite(Number(intensity)) ? Number(intensity) : 1, 0, 1.5);
      // 14m 以外不再触发爆炸耳鸣与环境压低
      const falloff = clamp(1 - dist / 14, 0, 1);
      const reduced = !!(S.reducedMotion || S.v8ReducedMotion || S.v8LowStimAudio);
      const strength = clamp(falloff * inten * (reduced ? 0.55 : 1.0), 0, 1);
      if (strength <= 0.05) {
        return { triggered: false, ringActive: false, ducked: false, strength: 0, duration: 0 };
      }
      const duration = Math.round(lerp(0.65, 2.4, strength) * 100) / 100;
      const t = ctx.currentTime;
      const allowRing = isTinnitusEnabled(S);

      // 1. 可选高频耳鸣（tinnitus === false 或 tinnitusOff === true 时绝对不发声）
      if (!allowRing) {
        stopTinnitusNow();
      } else {
        if (!tinnitusOsc) {
          tinnitusOsc = ctx.createOscillator();
          tinnitusOsc.type = 'sine';
          tinnitusOsc.frequency.value = 3850;
          tinnitusGain = ctx.createGain();
          tinnitusGain.gain.value = 0.0001;
          tinnitusOsc.connect(tinnitusGain);
          tinnitusGain.connect(master);
          tinnitusOsc.start(t);
        }
        tinnitusActive = true;
        const peakGain = (reduced ? 0.032 : 0.068) * strength;
        const curG = Math.max(tinnitusGain.gain.value || 0.0001, 0.0001);
        if (tinnitusGain.gain.cancelAndHoldAtTime) tinnitusGain.gain.cancelAndHoldAtTime(t);
        else { tinnitusGain.gain.cancelScheduledValues(t); tinnitusGain.gain.setValueAtTime(curG, t); }
        tinnitusGain.gain.linearRampToValueAtTime(Math.max(curG, peakGain), t + 0.04);
        tinnitusGain.gain.setTargetAtTime(0.0001, t + duration * 0.45, Math.max(0.05, duration * 0.22));
        if (tinnitusTimer) clearTimeout(tinnitusTimer);
        const stopDelayMs = Math.round((duration * 0.45 + Math.max(0.05, duration * 0.22) * 6.0 + 0.12) * 1000);
        tinnitusTimer = setTimeout(() => { stopTinnitusNow(); }, stopDelayMs);
      }

      // 2. 临时环境低通 + 环境总线压低（静音/关闭耳鸣时仍可轻度低通或当 tinnitus 关闭时不产生耳鸣尖啸）
      if (muffle) {
        const curFreq = clamp(muffle.frequency.value || 20000, 200, 20000);
        const targetFreq = Math.min(curFreq, lerp(20000, allowRing ? 820 : 1650, strength));
        const newEnd = Math.max(muffleEndT, t + duration);
        muffleEndT = newEnd;
        const effD = Math.max(duration, newEnd - t);
        if (muffle.frequency.cancelAndHoldAtTime) muffle.frequency.cancelAndHoldAtTime(t);
        else { muffle.frequency.cancelScheduledValues(t); muffle.frequency.setValueAtTime(curFreq, t); }
        muffle.frequency.linearRampToValueAtTime(targetFreq, t + 0.018);
        muffle.frequency.setTargetAtTime(20000, t + effD * 0.4, Math.max(0.05, effD * 0.28));
      }
      if (ambBus) {
        const vols = readVols(S);
        const duckVol = vols.amb * lerp(1.0, 0.22, strength);
        ambDuckActive = true;
        if (ambBus.gain.cancelAndHoldAtTime) ambBus.gain.cancelAndHoldAtTime(t);
        else { ambBus.gain.cancelScheduledValues(t); ambBus.gain.setValueAtTime(clamp(ambBus.gain.value || vols.amb, 0, 1.5), t); }
        ambBus.gain.linearRampToValueAtTime(duckVol, t + 0.025);
        ambBus.gain.setTargetAtTime(vols.amb, t + duration * 0.45, Math.max(0.06, duration * 0.26));
        if (ambDuckTimer) clearTimeout(ambDuckTimer);
        ambDuckTimer = setTimeout(() => { restoreAmbDuckNow(); }, Math.round((duration + 0.25) * 1000));
      }

      return {
        triggered: true,
        ringActive: allowRing,
        ducked: !!ambBus,
        strength: Math.round(strength * 1000) / 1000,
        duration,
      };
    },

    clearTinnitus() {
      stopTinnitusNow();
      restoreAmbDuckNow();
      if (ctx && muffle) {
        const t = ctx.currentTime;
        muffleEndT = 0;
        const curFreq = clamp(muffle.frequency.value || 20000, 200, 20000);
        if (muffle.frequency.cancelAndHoldAtTime) muffle.frequency.cancelAndHoldAtTime(t);
        else { muffle.frequency.cancelScheduledValues(t); muffle.frequency.setValueAtTime(curFreq, t); }
        muffle.frequency.linearRampToValueAtTime(20000, t + 0.015);
      }
    },

    getTinnitusState() {
      return {
        ringActive: !!(tinnitusActive && tinnitusOsc),
        ambDuckActive: !!ambDuckActive,
        muffleFreq: muffle ? muffle.frequency.value : 20000,
      };
    },

    // 闪光弹耳鸣 & 听觉闷响（15ms 顺滑低通斜坡 + 尊重 tinnitus/tinnitusOff + 结束自动停振）
    deafen(amount, dur) {
      if (!ctx || ctx.state !== 'running') return;
      const amt = clamp(Number(amount) || 0, 0, 1);
      const d = Math.max(0.15, Number(dur) || 1);
      const t = ctx.currentTime;
      if (!isTinnitusEnabled(Settings.data)) {
        stopTinnitusNow();
      } else if (amt > 0.01) {
        if (!tinnitusOsc) {
          tinnitusOsc = ctx.createOscillator(); tinnitusOsc.type = 'sine'; tinnitusOsc.frequency.value = 3700;
          tinnitusGain = ctx.createGain(); tinnitusGain.gain.value = 0.0001;
          tinnitusOsc.connect(tinnitusGain); tinnitusGain.connect(master); tinnitusOsc.start(t);
        }
        tinnitusActive = true;
        const curG = Math.max(tinnitusGain.gain.value || 0.0001, 0.0001);
        if (tinnitusGain.gain.cancelAndHoldAtTime) tinnitusGain.gain.cancelAndHoldAtTime(t);
        else { tinnitusGain.gain.cancelScheduledValues(t); tinnitusGain.gain.setValueAtTime(curG, t); }
        tinnitusGain.gain.linearRampToValueAtTime(Math.max(curG, 0.09 * amt), t + 0.05);
        tinnitusGain.gain.setTargetAtTime(0.0001, t + d * 0.5, Math.max(0.05, d * 0.25));
        if (tinnitusTimer) clearTimeout(tinnitusTimer);
        const stopDelayMs = Math.round((d * 0.5 + Math.max(0.05, d * 0.25) * 6.5 + 0.15) * 1000);
        tinnitusTimer = setTimeout(() => { stopTinnitusNow(); }, stopDelayMs);
      }
      if (muffle) {
        const curFreq = clamp(muffle.frequency.value || 20000, 200, 20000);
        const targetFreq = Math.min(curFreq, lerp(20000, 700, amt));
        const newEnd = Math.max(muffleEndT, t + d);
        muffleEndT = newEnd;
        const effD = Math.max(d, newEnd - t);
        if (muffle.frequency.cancelAndHoldAtTime) muffle.frequency.cancelAndHoldAtTime(t);
        else { muffle.frequency.cancelScheduledValues(t); muffle.frequency.setValueAtTime(curFreq, t); }
        muffle.frequency.linearRampToValueAtTime(targetFreq, t + 0.015);
        muffle.frequency.setTargetAtTime(20000, t + effD * 0.4, Math.max(0.05, effD * 0.3));
      }
    },
    stopAll() {
      stopHeartbeatNow();
      stopMvpMusicNow();
      stopThunderTimer();
      weatherAudioPreset = null;
      if (!ctx) return;
      const t = ctx.currentTime;
      muffleEndT = 0;
      stopTinnitusNow();
      restoreAmbDuckNow();
      if (muffle) {
        const curFreq = clamp(muffle.frequency.value || 20000, 200, 20000);
        if (muffle.frequency.cancelAndHoldAtTime) muffle.frequency.cancelAndHoldAtTime(t);
        else { muffle.frequency.cancelScheduledValues(t); muffle.frequency.setValueAtTime(curFreq, t); }
        muffle.frequency.linearRampToValueAtTime(20000, t + 0.015);
      }
    },

    // C04 原创程序化 MVP 音乐盒 API
    MVP_MUSIC_KITS,
    MVP_MUSIC_KIT_MAP,
    getMvpKitMeta(kitId) {
      return MVP_MUSIC_KIT_MAP[kitId] || MVP_MUSIC_KIT_MAP.default_sandstorm;
    },
    playMvpMusic(kitId, opts = {}) {
      const S = (typeof Settings !== 'undefined' && Settings.data) || {};
      const id = MVP_MUSIC_KIT_MAP[kitId] ? kitId : 'default_sandstorm';
      const preview = !!(opts && opts.preview);
      const matchId = opts && opts.matchId != null ? String(opts.matchId) : '';
      if (id === 'silent_kit') {
        stopMvpMusicNow();
        return { played: false, kitId: id, reason: 'silent_kit' };
      }
      if (S.muted) {
        stopMvpMusicNow();
        return { played: false, kitId: id, reason: 'muted' };
      }
      if (!preview && S.mvpMusicMute) {
        stopMvpMusicNow();
        return { played: false, kitId: id, reason: 'mvp_muted' };
      }
      if (!preview && matchId) {
        if (mvpPlayedMatchIds.has(matchId)) {
          return { played: false, kitId: id, reason: 'duplicate_match' };
        }
        mvpPlayedMatchIds.add(matchId);
        if (mvpPlayedMatchIds.size > 32) {
          const first = mvpPlayedMatchIds.values().next();
          if (!first.done) mvpPlayedMatchIds.delete(first.value);
        }
      }
      if (!ctx) api.init();
      if (!ctx) return { played: false, kitId: id, reason: 'no_audio_ctx' };
      if (ctx.state === 'suspended') {
        try { api.resume(); } catch (_) { /* noop */ }
      }
      const list = ensureMvpKitBuffer(id);
      if (!list || !list[0]) return { played: false, kitId: id, reason: 'no_buffer' };
      stopMvpMusicNow();
      try {
        const src = ctx.createBufferSource();
        src.buffer = list[0];
        const g = ctx.createGain();
        const baseVol = opts && Number.isFinite(Number(opts.vol)) ? clamp(Number(opts.vol), 0, 1.5) : 0.72;
        g.gain.value = baseVol;
        src.connect(g);
        g.connect(uiBus || master || ctx.destination);
        mvpMusicSrc = src;
        mvpMusicGain = g;
        mvpMusicKit = id;
        mvpMusicPreview = preview;
        src.onended = () => {
          if (mvpMusicSrc === src) {
            mvpMusicSrc = null;
            mvpMusicGain = null;
            mvpMusicKit = null;
            mvpMusicPreview = false;
          }
          try { src.disconnect(); } catch (_) { /* noop */ }
          try { g.disconnect(); } catch (_) { /* noop */ }
        };
        src.start(ctx.currentTime);
        return { played: true, kitId: id, preview, matchId };
      } catch (_) {
        stopMvpMusicNow();
        return { played: false, kitId: id, reason: 'start_failed' };
      }
    },
    skipMvpMusic() {
      return stopMvpMusicNow();
    },
    isMvpMusicPlaying() {
      return !!mvpMusicSrc;
    },
    getMvpMusicState() {
      return {
        playing: !!mvpMusicSrc,
        kitId: mvpMusicKit,
        preview: !!mvpMusicPreview,
        muted: !!((typeof Settings !== 'undefined' && Settings.data && (Settings.data.muted || Settings.data.mvpMusicMute))),
      };
    },
    resetMvpMusicHistory() {
      mvpPlayedMatchIds.clear();
    },
  };
  Settings.onChange((d) => api.applySettings(d));
  return api;
})();
