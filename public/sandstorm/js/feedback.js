'use strict';
// ======================================================================
//  feedback.js —— E07 问题反馈上报与实时玩家运行状态采集器（前端模块）
//  - 严格 IIFE 封装，仅向全局暴露 window.FeedbackReporter，零全局辅助污染
//  - 采集 100% 真实运行态：对局/玩家/同步/网络/渲染/性能/事件环/错误环
//  - 客户端隐私脱敏 + 64KB UTF-8 体积保护 + 可选压缩画布截图 + 离线导出兜底
// ======================================================================
(function (global) {
  const MAX_ERRORS = 25;
  const MAX_EVENTS = 40;
  const MAX_FRAME_SAMPLES = 120;
  const MAX_HISTORY = 20;
  const HISTORY_KEY = 'sandstorm_feedback_history_v1';
  const STATE_SAFE_MAX_BYTES = 60 * 1024;
  const SCREENSHOT_MAX_CHARS = 340 * 1024;
  const SCREENSHOT_MAX_W = 1280;
  const SCREENSHOT_MAX_H = 720;
  const AUTO_SHOT_MAX_W = 960;
  const AUTO_SHOT_MAX_H = 540;
  const MAX_UPLOAD_IMAGE_BYTES = 20 * 1024 * 1024;
  const MAX_DEPTH = 10;
  const MAX_ARRAY_LEN = 100;
  const MAX_OBJECT_KEYS = 80;
  const MAX_STRING_LEAF = 2000;

  const CATEGORIES = Object.freeze([
    { id: 'render_flicker', label: '画面闪烁 / 渲染异常' },
    { id: 'net_sync', label: '联机同步 / 掉线延迟' },
    { id: 'gameplay_bug', label: '玩法逻辑 / 武器异常' },
    { id: 'controls_stuck', label: '按键卡死 / 视角锁定' },
    { id: 'audio_ui', label: '音频 / HUD 界面' },
    { id: 'performance', label: '帧率卡顿 / 性能' },
    { id: 'other', label: '其他问题' },
  ]);
  const CATEGORY_SET = new Set(CATEGORIES.map((c) => c.id));

  const SEVERITIES = Object.freeze([
    { id: 'low', label: '低（轻微体验）' },
    { id: 'medium', label: '中（影响对局）' },
    { id: 'high', label: '高（严重故障）' },
    { id: 'critical', label: '紧急（崩溃 / 无法游玩）' },
  ]);
  const SEVERITY_SET = new Set(SEVERITIES.map((s) => s.id));

  const LIMITS = Object.freeze({
    summaryMin: 2,
    summaryMax: 120,
    descriptionMax: 2000,
    reproStepsMax: 1500,
    playerNameMax: 32,
    clientVersionMax: 64,
    stateMaxBytes: 64 * 1024,
    screenshotMaxChars: 360 * 1024,
    screenshotTargetChars: SCREENSHOT_MAX_CHARS,
    screenshotMaxDecodedBytes: 270 * 1024,
    screenshotTargetDecodedBytes: 255 * 1024,
    screenshotMaxUploadBytes: MAX_UPLOAD_IMAGE_BYTES,
  });

  const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
  const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
  const SVG_EXT_RE = /\.svgz?$/i;
  const SHOT_SOURCE_LABELS = Object.freeze({
    canvas: '自动游戏画布',
    file: '本地上传',
    paste: '剪贴板粘贴',
    drop: '拖拽上传',
  });

  const SENSITIVE_KEY_RE =
    /(?:^|[_-])?(?:token|pass(?:word|wd|code)|cookie|authorization|secret|session|email|csrf|private[_-]?key|api[_-]?key|credential|recovery|bearer|jwt)(?:[_-]|$)?/i;
  const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{6,}=*/gi;
  const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
  const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,128}\.[A-Za-z]{2,24}\b/g;
  const INLINE_SECRET_PAIR_RE =
    /\b(cookie|set-cookie|authorization|x-travel-csrf|x-feedback-token)\s*[:=]\s*[^\s,;'"`]+/gi;
  const SCREENSHOT_DATA_URL_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

  // 实时有界环形缓冲
  const runtimeErrors = [];
  const recentEvents = [];
  const frameSamples = new Float64Array(MAX_FRAME_SAMPLES);
  let frameCount = 0;
  let frameCursor = 0;
  let frameSum = 0;

  let initialized = false;
  let listenersBound = false;
  let pasteListenerBound = false;
  let modalOpen = false;
  let openedFromPause = false;
  let returnFocusEl = null;
  let lastCapturedState = null;
  let lastScreenshot = null;
  let lastScreenshotMeta = null;
  let submitting = false;
  let lastSubmittedReportId = '';
  let previewExpanded = false;
  let dragDepth = 0;
  let captureSeq = 0;
  let activeCaptureHook = null;
  let activeCaptureAbort = null;
  let pendingOpenRefreshTimer = null;
  let webpEncodeSupported = null;

  // ---------- 辅助函数（全部私有，零全局泄漏） ----------
  function byId(id) {
    return global.document && typeof global.document.getElementById === 'function'
      ? global.document.getElementById(id)
      : null;
  }

  function nowIso() {
    try {
      return new Date().toISOString();
    } catch (_) {
      return '';
    }
  }

  function stripControlChars(input, preserveNewlines) {
    const str = String(input == null ? '' : input);
    const re = preserveNewlines
      ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g
      : /[\u0000-\u001f\u007f]+/g;
    return str.replace(re, ' ').trim();
  }

  function redactSensitiveString(raw) {
    if (typeof raw !== 'string') return '';
    return raw
      .replace(BEARER_RE, 'Bearer [REDACTED]')
      .replace(JWT_RE, '[REDACTED_JWT]')
      .replace(EMAIL_RE, '[REDACTED_EMAIL]')
      .replace(INLINE_SECRET_PAIR_RE, '$1=[REDACTED]');
  }

  function isSensitiveKey(key) {
    return typeof key === 'string' && SENSITIVE_KEY_RE.test(key);
  }

  function redactSensitiveDeep(value, depth, seen) {
    const curDepth = depth || 0;
    if (value === null || value === undefined) return null;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') {
      const cleaned = stripControlChars(value, true).slice(0, MAX_STRING_LEAF);
      return redactSensitiveString(cleaned);
    }
    if (typeof value !== 'object') {
      return redactSensitiveString(String(value).slice(0, 200));
    }
    if (curDepth >= MAX_DEPTH) return '[TRUNCATED]';
    const tracker = seen || new WeakSet();
    if (tracker.has(value)) return '[CIRCULAR]';
    tracker.add(value);
    try {
      if (Array.isArray(value)) {
        const len = Math.min(value.length, MAX_ARRAY_LEN);
        const arr = new Array(len);
        for (let i = 0; i < len; i++) {
          arr[i] = redactSensitiveDeep(value[i], curDepth + 1, tracker);
        }
        return arr;
      }
      const out = {};
      const keys = Object.keys(value);
      let count = 0;
      for (let i = 0; i < keys.length; i++) {
        if (count >= MAX_OBJECT_KEYS) break;
        const rawKey = keys[i];
        const key = stripControlChars(rawKey, false).slice(0, 64);
        if (!key) continue;
        if (isSensitiveKey(key)) {
          out[key] = '[REDACTED]';
        } else {
          out[key] = redactSensitiveDeep(value[rawKey], curDepth + 1, tracker);
        }
        count++;
      }
      return out;
    } finally {
      tracker.delete(value);
    }
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).byteLength;
    }
    try {
      return unescape(encodeURIComponent(str)).length;
    } catch (_) {
      return str.length * 2;
    }
  }

  function maskRoomCode(rawCode) {
    if (typeof rawCode !== 'string') return null;
    const clean = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!clean) return null;
    if (clean.length <= 2) return '**';
    if (clean.length <= 4) return clean.slice(0, 1) + '**' + clean.slice(-1);
    return clean.slice(0, 2) + '**' + clean.slice(-2);
  }

  function round1(n) {
    return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
  }

  function round2(n) {
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  function getEngineRef() {
    if (global.__engine && typeof global.__engine === 'object') return global.__engine;
    if (typeof Engine !== 'undefined' && Engine && typeof Engine === 'object') return Engine;
    return null;
  }

  function getLobbyRef() {
    if (global.Lobby && typeof global.Lobby === 'object') return global.Lobby;
    if (typeof Lobby !== 'undefined' && Lobby && typeof Lobby === 'object') return Lobby;
    return null;
  }

  function getAccountRef() {
    if (global.SandstormAccount && typeof global.SandstormAccount === 'object') return global.SandstormAccount;
    if (typeof SandstormAccount !== 'undefined' && SandstormAccount && typeof SandstormAccount === 'object') return SandstormAccount;
    if (global.Account && typeof global.Account === 'object') return global.Account;
    return null;
  }

  function getSettingsRef() {
    if (global.Settings && typeof global.Settings === 'object') return global.Settings;
    if (typeof Settings !== 'undefined' && Settings && typeof Settings === 'object') return Settings;
    return null;
  }

  function getPerfDiagRef() {
    if (global.PerfDiag && typeof global.PerfDiag === 'object') return global.PerfDiag;
    if (typeof PerfDiag !== 'undefined' && PerfDiag && typeof PerfDiag === 'object') return PerfDiag;
    return null;
  }

  function getInputRef() {
    if (global.Input && typeof global.Input === 'object') return global.Input;
    if (typeof Input !== 'undefined' && Input && typeof Input === 'object') return Input;
    return null;
  }

  function getTouchHudRef() {
    if (global.TouchHud && typeof global.TouchHud === 'object') return global.TouchHud;
    if (typeof TouchHud !== 'undefined' && TouchHud && typeof TouchHud === 'object') return TouchHud;
    return null;
  }

  function getHudRef() {
    if (global.HUD && typeof global.HUD === 'object') return global.HUD;
    if (typeof HUD !== 'undefined' && HUD && typeof HUD === 'object') return HUD;
    return null;
  }

  function getVersionStr() {
    if (typeof global.VERSION === 'string' && global.VERSION) return global.VERSION;
    if (typeof VERSION !== 'undefined' && VERSION) return String(VERSION);
    return null;
  }

  // ---------- 实时环形缓冲写入 ----------
  function recordFrame(dtMs) {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 1000) return;
    if (frameCount === MAX_FRAME_SAMPLES) {
      frameSum -= frameSamples[frameCursor];
    } else {
      frameCount++;
    }
    frameSamples[frameCursor] = dtMs;
    frameCursor = (frameCursor + 1) % MAX_FRAME_SAMPLES;
    frameSum += dtMs;
  }

  function computeFrameStats() {
    if (frameCount <= 0 || !(frameSum > 0)) {
      return { fps: null, p95Ms: null, samples: 0 };
    }
    const fps = round1((1000 * frameCount) / frameSum);
    const copy = new Float64Array(frameCount);
    for (let i = 0; i < frameCount; i++) copy[i] = frameSamples[i];
    copy.sort();
    const p95Idx = Math.max(0, Math.min(frameCount - 1, Math.ceil(frameCount * 0.95) - 1));
    return {
      fps,
      p95Ms: round1(copy[p95Idx]),
      samples: frameCount,
    };
  }

  function recordError(source, message, detail) {
    const entry = {
      t: nowIso(),
      source: stripControlChars(source || 'runtime', false).slice(0, 40) || 'runtime',
      message: redactSensitiveString(stripControlChars(message || 'Unknown error', true)).slice(0, 320),
    };
    if (detail !== undefined && detail !== null) {
      entry.detail = redactSensitiveDeep(detail, 1);
    }
    runtimeErrors.push(entry);
    while (runtimeErrors.length > MAX_ERRORS) runtimeErrors.shift();
    return entry;
  }

  function recordEvent(type, detail) {
    const entry = {
      t: nowIso(),
      type: stripControlChars(type || 'event', false).slice(0, 48) || 'event',
    };
    if (detail !== undefined && detail !== null) {
      entry.detail = redactSensitiveDeep(detail, 1);
    }
    recentEvents.push(entry);
    while (recentEvents.length > MAX_EVENTS) recentEvents.shift();
    return entry;
  }

  function bindGlobalErrorListeners() {
    if (listenersBound || typeof global.addEventListener !== 'function') return;
    listenersBound = true;
    global.addEventListener('error', (ev) => {
      const msg = (ev && ev.message) ? String(ev.message) : 'window.error';
      const detail = {};
      if (ev && ev.filename) detail.file = String(ev.filename).split('?')[0].slice(-120);
      if (ev && Number.isFinite(ev.lineno)) detail.line = ev.lineno;
      if (ev && Number.isFinite(ev.colno)) detail.col = ev.colno;
      recordError('window.error', msg, Object.keys(detail).length ? detail : null);
    });
    global.addEventListener('unhandledrejection', (ev) => {
      const reason = ev ? ev.reason : null;
      const msg = reason && typeof reason === 'object' && reason.message
        ? String(reason.message)
        : String(reason || 'Unhandled promise rejection');
      const detail = {};
      if (reason && typeof reason === 'object' && reason.name) detail.name = String(reason.name).slice(0, 48);
      if (reason && typeof reason === 'object' && reason.stack) detail.stack = String(reason.stack).slice(0, 260);
      recordError('unhandledrejection', msg, Object.keys(detail).length ? detail : null);
    });
  }

  // ---------- 100% 真实运行状态采集 ----------
  function enforceStateSizeLimit(stateObj, maxBytes) {
    const limit = Number.isFinite(maxBytes) && maxBytes > 1024 ? Math.floor(maxBytes) : STATE_SAFE_MAX_BYTES;
    let clone = redactSensitiveDeep(stateObj);
    if (!clone || typeof clone !== 'object' || Array.isArray(clone)) clone = {};
    let json = JSON.stringify(clone);
    if (utf8ByteLength(json) <= limit) {
      return { state: clone, json, bytes: utf8ByteLength(json), truncated: false };
    }

    // 1. 优先丢弃较旧的 recentEvents
    if (Array.isArray(clone.recentEvents)) {
      while (clone.recentEvents.length > 0 && utf8ByteLength(json) > limit) {
        clone.recentEvents.shift();
        clone._truncated = true;
        json = JSON.stringify(clone);
      }
    }
    // 2. 仍超限时丢弃较旧的 runtimeErrors
    if (Array.isArray(clone.runtimeErrors)) {
      while (clone.runtimeErrors.length > 0 && utf8ByteLength(json) > limit) {
        clone.runtimeErrors.shift();
        clone._truncated = true;
        json = JSON.stringify(clone);
      }
    }
    // 3. 仍超限时裁剪大字段字符串
    if (utf8ByteLength(json) > limit) {
      const shrink = (node, maxLen) => {
        if (typeof node === 'string') return node.length > maxLen ? node.slice(0, maxLen) + '…' : node;
        if (Array.isArray(node)) return node.slice(0, 12).map((x) => shrink(x, maxLen));
        if (node && typeof node === 'object') {
          const out = {};
          for (const k of Object.keys(node)) out[k] = shrink(node[k], maxLen);
          return out;
        }
        return node;
      };
      clone = shrink(clone, 160);
      clone._truncated = true;
      json = JSON.stringify(clone);
    }
    // 4. 最终保底
    if (utf8ByteLength(json) > limit) {
      clone = {
        capturedAt: clone.capturedAt || nowIso(),
        match: clone.match || null,
        client: clone.client || null,
        worldSync: clone.worldSync ? { net: clone.worldSync.net || null } : null,
        recentEvents: [],
        runtimeErrors: [],
        _truncated: true,
      };
      json = JSON.stringify(clone);
    }
    return { state: clone, json, bytes: utf8ByteLength(json), truncated: !!clone._truncated };
  }

  function resolveLivePlayerName(eng, game, acc, lobby, settings) {
    if (game && game.player && typeof game.player.name === 'string' && game.player.name.trim()) {
      return game.player.name.trim().slice(0, LIMITS.playerNameMax);
    }
    if (acc && typeof acc.getDisplayName === 'function') {
      const dn = acc.getDisplayName();
      if (typeof dn === 'string' && dn.trim()) return dn.trim().slice(0, LIMITS.playerNameMax);
    }
    if (lobby && typeof lobby.myName === 'function') {
      const ln = lobby.myName();
      if (typeof ln === 'string' && ln.trim()) return ln.trim().slice(0, LIMITS.playerNameMax);
    }
    if (settings && settings.data && typeof settings.data.name === 'string' && settings.data.name.trim()) {
      return settings.data.name.trim().slice(0, LIMITS.playerNameMax);
    }
    return '';
  }

  function captureState() {
    const eng = getEngineRef();
    const game = eng && eng.game ? eng.game : null;
    const lobby = getLobbyRef();
    const acc = getAccountRef();
    const settings = getSettingsRef();
    const perfDiag = getPerfDiagRef();
    const input = getInputRef();
    const touchHud = getTouchHudRef();

    let gameDebug = null;
    if (game && typeof game.getDebugState === 'function') {
      try {
        gameDebug = game.getDebugState();
      } catch (err) {
        recordError('feedback.capture', 'Game.getDebugState failed', { err: err && err.message });
      }
    }

    const rawRoomCode =
      (lobby && typeof lobby.roomCode === 'string' && lobby.roomCode) ||
      (lobby && lobby.conn && typeof lobby.conn.roomCode === 'string' && lobby.conn.roomCode) ||
      (game && game.net && game.net.conn && typeof game.net.conn.roomCode === 'string' && game.net.conn.roomCode) ||
      '';
    const roomCodeMasked = maskRoomCode(rawRoomCode);

    const lobbyConnected = !!(lobby && lobby.conn && lobby.conn.ok);
    const isOnline = gameDebug && gameDebug.match
      ? !!gameDebug.match.isOnline
      : (!!(game && game.net) || lobbyConnected);

    // 1. match（对局或大厅实时状态）
    let matchState;
    if (gameDebug && gameDebug.match) {
      matchState = Object.assign({}, gameDebug.match, {
        isOnline,
        roomCodeMasked,
        region: isOnline && lobby && typeof lobby.region === 'string' ? lobby.region : null,
        paused: !!(eng && eng.paused),
      });
    } else {
      const lobbyOpts = (lobbyConnected && lobby && lobby.opts)
        ? lobby.opts
        : ((eng && eng.opts) || (lobby && lobby.opts) || {});
      const mapId = (eng && eng.map && eng.map.id) || lobbyOpts.map || null;
      matchState = {
        inMatch: false,
        mode: lobbyOpts.mode || null,
        map: mapId,
        round: 0,
        phase: lobbyConnected ? 'lobby_room' : 'lobby',
        scoreCT: 0,
        scoreT: 0,
        timeLeft: null,
        isOnline,
        role: lobby && lobby.role ? String(lobby.role) : 'lobby',
        roomCodeMasked,
        region: isOnline && lobby && typeof lobby.region === 'string' ? lobby.region : null,
        over: false,
        frozen: false,
        paused: !!(eng && eng.paused),
        sameLoadout: !!(lobbyOpts.sameLoadout),
        kitId: null,
        kitVersion: null,
        mutators: Array.isArray(lobbyOpts.mutators) ? lobbyOpts.mutators.slice(0, 12) : [],
        lowGrav: !!lobbyOpts.lowGrav,
      };
    }

    // 2. player（局内真实玩家状态；大厅非局内为 null，绝不造假）
    const playerState = gameDebug && gameDebug.player ? gameDebug.player : null;

    // 3. worldSync & net（局内世界同步与联机指标）
    let netState = null;
    if (game && game.net && typeof game.net.getDebugState === 'function') {
      try {
        netState = game.net.getDebugState();
      } catch (err) {
        recordError('feedback.capture', 'Net.getDebugState failed', { err: err && err.message });
      }
    } else if (lobby && lobby.conn) {
      const conn = lobby.conn;
      netState = {
        connected: !!conn.ok,
        isHost: lobby.role === 'host',
        isSpectator: lobby.role === 'spec',
        transport: conn.transport || 'ws',
        rtt: null,
        jitter: 0,
        loss: 0,
        snapSeq: 0,
        peerCount: Array.isArray(lobby.players) ? lobby.players.length : 0,
        spectatorCount: Array.isArray(lobby.spectators) ? lobby.spectators.length : 0,
        lastRxAgeMs: null,
      };
    } else {
      netState = {
        connected: false,
        isHost: false,
        isSpectator: false,
        transport: 'offline',
        rtt: null,
        jitter: null,
        loss: null,
        snapSeq: 0,
        peerCount: 0,
        lastRxAgeMs: null,
      };
    }

    const worldSync = gameDebug && gameDebug.worldSync
      ? Object.assign({}, gameDebug.worldSync, { net: netState })
      : {
          dropVer: 0,
          dropSeq: 0,
          dropFullVer: -1,
          dropsCount: 0,
          breakablesBrokenCount: 0,
          botCount: 0,
          actorCount: 0,
          aliveCT: 0,
          aliveT: 0,
          bombState: 'none',
          bombSite: null,
          bombTimer: null,
          bombPos: null,
          contextTarget: null,
          net: netState,
        };

    // 4. client（渲染、帧率、视口、设置、输入与账号认证状态）
    const perfSnap = (perfDiag && typeof perfDiag.getSnapshot === 'function') ? perfDiag.getSnapshot() : null;
    const ringStats = computeFrameStats();
    let fps = null;
    if (perfSnap && Number.isFinite(perfSnap.fps) && perfSnap.fps > 0) {
      fps = round1(perfSnap.fps);
    } else if (ringStats.fps !== null) {
      fps = ringStats.fps;
    } else if (eng && Number.isFinite(eng.fps) && eng.fps > 0) {
      fps = round1(eng.fps);
    }
    let p95Ms = null;
    if (perfSnap && Number.isFinite(perfSnap.p95FrameMs) && perfSnap.p95FrameMs > 0) {
      p95Ms = round1(perfSnap.p95FrameMs);
    } else if (ringStats.p95Ms !== null) {
      p95Ms = ringStats.p95Ms;
    }

    // 若 PerfDiag 有实时 RTT 且 netState 未记录 RTT，补充真实测量值
    if (netState && netState.rtt === null && perfSnap && Number.isFinite(perfSnap.rttMs) && perfSnap.rttMs > 0 && isOnline) {
      netState.rtt = Math.round(perfSnap.rttMs);
    }

    const rInfo = eng && eng.renderer && eng.renderer.info ? eng.renderer.info : null;
    const renderStats = rInfo && rInfo.render ? rInfo.render : null;
    const memStats = rInfo && rInfo.memory ? rInfo.memory : null;
    const sData = (settings && settings.data) ? settings.data : null;

    const isAuth = !!(acc && typeof acc.isAuthenticated === 'function' && acc.isAuthenticated());
    const displayName = resolveLivePlayerName(eng, game, acc, lobby, settings);

    const clientState = {
      version: getVersionStr(),
      fps,
      p95Ms,
      frameSamples: ringStats.samples,
      dpr: Number.isFinite(global.devicePixelRatio) ? round2(global.devicePixelRatio) : 1,
      dprScale: (perfSnap && Number.isFinite(perfSnap.dprScale)) ? round2(perfSnap.dprScale) : 1,
      viewport: [
        Number.isFinite(global.innerWidth) ? Math.round(global.innerWidth) : 0,
        Number.isFinite(global.innerHeight) ? Math.round(global.innerHeight) : 0,
      ],
      pointerLocked: !!(input && input.locked),
      softLook: !!(input && input.softActive),
      isTouch: !!(touchHud && typeof touchHud.isTouchDevice === 'function' && touchHud.isTouchDevice()),
      isWebGL2: eng && typeof eng.isGL2 === 'boolean' ? eng.isGL2 : null,
      contextLost: !!(eng && eng._contextLost),
      gpu: (eng && typeof eng.gpu === 'string' && eng.gpu) ? eng.gpu.slice(0, 120) : null,
      quality: sData && sData.quality ? String(sData.quality) : null,
      renderScale: sData && Number.isFinite(sData.renderScale) ? round2(sData.renderScale) : null,
      hudScale: sData && Number.isFinite(sData.hudScale) ? round2(sData.hudScale) : null,
      fov: sData && Number.isFinite(sData.fov) ? round1(sData.fov) : null,
      colorblind: sData && sData.colorblind ? String(sData.colorblind) : 'none',
      glbModels: sData ? sData.glbModels !== false : null,
      drawCalls: (renderStats && Number.isFinite(renderStats.calls)) ? renderStats.calls : null,
      triangles: (renderStats && Number.isFinite(renderStats.triangles)) ? renderStats.triangles : null,
      geometries: (memStats && Number.isFinite(memStats.geometries)) ? memStats.geometries : null,
      textures: (memStats && Number.isFinite(memStats.textures)) ? memStats.textures : null,
      auth: {
        authenticated: isAuth,
        displayName: displayName || null,
      },
    };

    const pagePath = (global.location && typeof global.location.pathname === 'string')
      ? global.location.pathname.slice(0, 160)
      : '/sandstorm/';

    const rawState = {
      capturedAt: nowIso(),
      pagePath,
      match: matchState,
      player: playerState,
      worldSync,
      client: clientState,
      recentEvents: recentEvents.slice(-MAX_EVENTS),
      runtimeErrors: runtimeErrors.slice(-MAX_ERRORS),
    };

    const limited = enforceStateSizeLimit(rawState, STATE_SAFE_MAX_BYTES);
    lastCapturedState = limited.state;
    return limited.state;
  }

  // ---------- 可选压缩截图（非阻塞异步编码 + WebP 回退早停 + Post-Render 轻量拷贝 + 上传/粘贴/拖拽） ----------
  function estimateDataUrlDecodedBytes(dataUrl) {
    if (typeof dataUrl !== 'string') return 0;
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return 0;
    const b64 = dataUrl.slice(commaIdx + 1);
    if (!b64.length) return 0;
    const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
  }

  function formatKiB(bytesOrChars) {
    const kib = Number(bytesOrChars) / 1024;
    if (!Number.isFinite(kib) || kib < 0) return '0.0';
    return kib >= 100 ? String(Math.round(kib)) : kib.toFixed(1);
  }

  function yieldToMainThread() {
    if (typeof setTimeout !== 'function') return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function cancelPendingCapture() {
    captureSeq++;
    if (pendingOpenRefreshTimer !== null) {
      clearTimeout(pendingOpenRefreshTimer);
      pendingOpenRefreshTimer = null;
    }
    const eng = getEngineRef();
    if (eng && activeCaptureHook && eng._onPostRenderCapture === activeCaptureHook) {
      eng._onPostRenderCapture = null;
    }
    activeCaptureHook = null;
    if (typeof activeCaptureAbort === 'function') {
      const abortFn = activeCaptureAbort;
      activeCaptureAbort = null;
      try { abortFn(); } catch (_) { /* ignore */ }
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      if (!blob || typeof global.FileReader !== 'function') {
        resolve(null);
        return;
      }
      try {
        const reader = new global.FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      } catch (_) {
        resolve(null);
      }
    });
  }

  function tryEncodeViaDataUrl(off, mime, quality) {
    if (!off || typeof off.toDataURL !== 'function') return null;
    try {
      const dataUrl = off.toDataURL(mime, quality);
      if (mime === 'image/webp' && typeof dataUrl === 'string' && !dataUrl.startsWith('data:image/webp')) {
        webpEncodeSupported = false;
        return { unsupportedWebp: true, dataUrl: null };
      }
      if (typeof dataUrl !== 'string') return null;
      return { dataUrl, decodedBytes: estimateDataUrlDecodedBytes(dataUrl) };
    } catch (_) {
      return { securityError: true, dataUrl: null };
    }
  }

  function encodeCanvasAttemptAsync(off, mime, quality) {
    // 优先使用浏览器异步 canvas.toBlob，避免在主线程同步阻塞编码大图；
    // 若 toBlob 返回 null 或当前环境不可用，则安全回退到 toDataURL。
    if (typeof off.toBlob === 'function' && typeof global.FileReader === 'function') {
      return new Promise((resolve) => {
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };
        const timer = setTimeout(() => done(null), 1500);
        try {
          off.toBlob((blob) => {
            if (!blob) {
              done(tryEncodeViaDataUrl(off, mime, quality));
              return;
            }
            if (mime === 'image/webp' && blob.type && blob.type !== 'image/webp') {
              webpEncodeSupported = false;
              done({ unsupportedWebp: true, dataUrl: null });
              return;
            }
            // base64 约膨胀 4/3，超过上限直接提前跳过 FileReader 读取
            if (typeof blob.size === 'number' && Math.ceil((blob.size * 4) / 3) + 32 > SCREENSHOT_MAX_CHARS) {
              done({ tooLarge: true, dataUrl: null });
              return;
            }
            void blobToDataUrl(blob).then((url) => {
              if (!url) {
                done(tryEncodeViaDataUrl(off, mime, quality));
                return;
              }
              const decodedBytes =
                typeof blob.size === 'number' && Number.isFinite(blob.size) && blob.size > 0
                  ? blob.size
                  : estimateDataUrlDecodedBytes(url);
              done({ dataUrl: url, decodedBytes });
            });
          }, mime, quality);
        } catch (_) {
          done({ securityError: true, dataUrl: null });
        }
      });
    }
    return Promise.resolve(tryEncodeViaDataUrl(off, mime, quality));
  }

  function copySourceToOffscreenCanvas(src, maxW, maxH) {
    if (!src || !global.document || typeof global.document.createElement !== 'function') return null;
    const sw = Number(src.naturalWidth) || Number(src.width) || 0;
    const sh = Number(src.naturalHeight) || Number(src.height) || 0;
    if (sw <= 0 || sh <= 0) return null;
    const scale = Math.min(1, maxW / sw, maxH / sh);
    const tw = Math.max(1, Math.round(sw * scale));
    const th = Math.max(1, Math.round(sh * scale));
    const off = global.document.createElement('canvas');
    let ctx = null;
    try {
      ctx = typeof off.getContext === 'function' ? off.getContext('2d') : null;
    } catch (_) {
      ctx = null;
    }
    if (!ctx || typeof ctx.drawImage !== 'function') return null;
    off.width = tw;
    off.height = th;
    try {
      ctx.drawImage(src, 0, 0, tw, th);
    } catch (_) {
      return null;
    }
    return { canvas: off, width: tw, height: th };
  }

  async function encodeImageSourceAsync(src, srcW, srcH, opts) {
    if (!src || !global.document || typeof global.document.createElement !== 'function') return null;
    const sw = Number(srcW) || Number(src.naturalWidth) || Number(src.width) || 0;
    const sh = Number(srcH) || Number(src.naturalHeight) || Number(src.height) || 0;
    if (sw <= 0 || sh <= 0) return null;

    const fast = !!(opts && opts.fast);
    const token = opts && opts.token != null ? opts.token : null;
    const maxW = fast ? AUTO_SHOT_MAX_W : SCREENSHOT_MAX_W;
    const maxH = fast ? AUTO_SHOT_MAX_H : SCREENSHOT_MAX_H;
    const baseScale = Math.min(1, maxW / sw, maxH / sh);
    const scaleSteps = fast ? [1, 0.75] : [1, 0.85, 0.7, 0.55];
    const attempts = fast
      ? [
          ['image/webp', 0.78],
          ['image/webp', 0.58],
          ['image/jpeg', 0.76],
          ['image/jpeg', 0.54],
        ]
      : [
          ['image/webp', 0.86],
          ['image/webp', 0.74],
          ['image/webp', 0.60],
          ['image/webp', 0.46],
          ['image/jpeg', 0.84],
          ['image/jpeg', 0.70],
          ['image/jpeg', 0.56],
          ['image/jpeg', 0.42],
        ];

    const off = global.document.createElement('canvas');
    let ctx = null;
    try {
      ctx = typeof off.getContext === 'function' ? off.getContext('2d') : null;
    } catch (_) {
      ctx = null;
    }
    if (!ctx || typeof ctx.drawImage !== 'function' || (typeof off.toDataURL !== 'function' && typeof off.toBlob !== 'function')) {
      try {
        if (typeof src.toDataURL === 'function') {
          const direct = src.toDataURL('image/jpeg', 0.65);
          if (
            typeof direct === 'string' &&
            direct.length <= SCREENSHOT_MAX_CHARS &&
            SCREENSHOT_DATA_URL_RE.test(direct)
          ) {
            return {
              dataUrl: direct,
              width: sw,
              height: sh,
              chars: direct.length,
              dataUrlChars: direct.length,
              decodedBytes: estimateDataUrlDecodedBytes(direct),
            };
          }
        }
      } catch (_) {
        /* ignore */
      }
      return null;
    }

    const useAsyncYield = typeof off.toBlob === 'function' && typeof global.FileReader === 'function';

    for (let si = 0; si < scaleSteps.length; si++) {
      if (token !== null && token !== captureSeq) return null;
      if (si > 0 && useAsyncYield) await yieldToMainThread();
      if (token !== null && token !== captureSeq) return null;

      const s = Math.min(1, baseScale * scaleSteps[si]);
      const tw = Math.max(1, Math.round(sw * s));
      const th = Math.max(1, Math.round(sh * s));
      off.width = tw;
      off.height = th;
      try {
        if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, tw, th);
        ctx.drawImage(src, 0, 0, tw, th);
      } catch (_) {
        return null;
      }
      for (let i = 0; i < attempts.length; i++) {
        if (token !== null && token !== captureSeq) return null;
        const mime = attempts[i][0];
        const quality = attempts[i][1];
        if (mime === 'image/webp' && webpEncodeSupported === false) continue;

        const attemptRes = await encodeCanvasAttemptAsync(off, mime, quality);
        if (token !== null && token !== captureSeq) return null;
        if (!attemptRes) continue;
        if (attemptRes.securityError) return null;
        if (attemptRes.unsupportedWebp) continue;
        const dataUrl = attemptRes.dataUrl;
        if (
          typeof dataUrl === 'string' &&
          dataUrl.length <= SCREENSHOT_MAX_CHARS &&
          SCREENSHOT_DATA_URL_RE.test(dataUrl)
        ) {
          if (mime === 'image/webp') webpEncodeSupported = true;
          const decodedBytes =
            typeof attemptRes.decodedBytes === 'number' && Number.isFinite(attemptRes.decodedBytes)
              ? attemptRes.decodedBytes
              : estimateDataUrlDecodedBytes(dataUrl);
          return {
            dataUrl,
            width: tw,
            height: th,
            chars: dataUrl.length,
            dataUrlChars: dataUrl.length,
            decodedBytes,
          };
        }
      }
    }
    return null;
  }

  function captureScreenshotResult(opts) {
    const immediate = !!(opts && opts.immediate);
    const eng = getEngineRef();
    const srcCanvas = (eng && eng.renderer && eng.renderer.domElement) || byId('game');
    if (!srcCanvas) return Promise.resolve(null);
    if (eng && eng._contextLost) return Promise.resolve(null);

    const token = ++captureSeq;
    if (eng && activeCaptureHook && eng._onPostRenderCapture === activeCaptureHook) {
      eng._onPostRenderCapture = null;
      activeCaptureHook = null;
    }

    if (immediate || !eng || typeof global.requestAnimationFrame !== 'function') {
      return encodeImageSourceAsync(srcCanvas, srcCanvas.width, srcCanvas.height, { fast: true, token });
    }

    // WebGL 默认 preserveDrawingBuffer=false：在下一帧 composer.render() 后仅做一次轻量 2D 拷贝，
    // 随后立刻退出 rAF 并在独立事件循环中异步压缩编码，杜绝点击反馈时卡住渲染主线程
    return new Promise((resolve) => {
      let settled = false;
      const cleanupHook = () => {
        clearTimeout(timer);
        if (activeCaptureHook && eng._onPostRenderCapture === activeCaptureHook) {
          eng._onPostRenderCapture = null;
        }
        activeCaptureHook = null;
        if (activeCaptureAbort === abort) activeCaptureAbort = null;
      };
      const abort = () => {
        if (settled) return;
        settled = true;
        cleanupHook();
        resolve(null);
      };
      const finishFromCanvas = (canvasEl) => {
        if (settled) return;
        settled = true;
        cleanupHook();
        if (token !== captureSeq) {
          resolve(null);
          return;
        }
        const target = canvasEl || srcCanvas;
        const copied = copySourceToOffscreenCanvas(target, AUTO_SHOT_MAX_W, AUTO_SHOT_MAX_H);
        const runEncode = () => {
          if (token !== captureSeq) {
            resolve(null);
            return;
          }
          if (copied) {
            void encodeImageSourceAsync(copied.canvas, copied.width, copied.height, { fast: true, token }).then(resolve);
          } else {
            void encodeImageSourceAsync(target, target && target.width, target && target.height, { fast: true, token }).then(resolve);
          }
        };
        if (typeof setTimeout === 'function') setTimeout(runEncode, 0);
        else runEncode();
      };
      const timer = setTimeout(() => {
        finishFromCanvas(srcCanvas);
      }, 140);
      const hook = (renderedCanvas) => finishFromCanvas(renderedCanvas || srcCanvas);
      activeCaptureHook = hook;
      activeCaptureAbort = abort;
      eng._onPostRenderCapture = hook;
    });
  }

  function captureScreenshot(opts) {
    return captureScreenshotResult(opts).then((res) => (res ? res.dataUrl : null));
  }

  function validateImageFile(file) {
    if (!file || typeof file !== 'object') {
      return { ok: false, error: '未检测到有效图片文件。' };
    }
    const type = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
    const name = typeof file.name === 'string' ? file.name.trim() : '';
    if (type === 'image/svg+xml' || (name && SVG_EXT_RE.test(name))) {
      return { ok: false, error: '出于安全限制不支持 SVG 图片，请上传 PNG、JPG 或 WebP 截图。' };
    }
    if (type) {
      if (!ALLOWED_IMAGE_MIMES.has(type)) {
        return { ok: false, error: '仅支持 PNG、JPG、WebP 格式图片，请重新选择或粘贴截图。' };
      }
    } else if (!name || !ALLOWED_IMAGE_EXT_RE.test(name)) {
      return { ok: false, error: '无法识别该文件格式，请上传 PNG、JPG 或 WebP 截图。' };
    }
    if (typeof file.size === 'number' && Number.isFinite(file.size) && file.size > MAX_UPLOAD_IMAGE_BYTES) {
      return { ok: false, error: '原始图片超过 20 MiB 上限，请裁剪后重试。' };
    }
    return { ok: true };
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      if (typeof global.Image !== 'function') {
        reject(new Error('Image decoder unavailable'));
        return;
      }
      let settled = false;
      let objectUrl = '';
      const cleanup = () => {
        clearTimeout(timer);
        if (objectUrl && global.URL && typeof global.URL.revokeObjectURL === 'function') {
          try { global.URL.revokeObjectURL(objectUrl); } catch (_) { /* ignore */ }
        }
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err || 'decode failed')));
      };
      const done = (img) => {
        if (settled) return;
        settled = true;
        cleanup();
        const w = Number(img.naturalWidth) || Number(img.width) || 0;
        const h = Number(img.naturalHeight) || Number(img.height) || 0;
        if (w <= 0 || h <= 0) {
          reject(new Error('Invalid image dimensions'));
          return;
        }
        resolve({ img, width: w, height: h });
      };
      const timer = setTimeout(() => fail(new Error('Image load timeout')), 5000);

      const decodeSrc = (srcUrl) => {
        if (!srcUrl || typeof srcUrl !== 'string') {
          fail(new Error('Empty image source'));
          return;
        }
        if (/^data:image\/svg\+xml/i.test(srcUrl)) {
          fail(new Error('SVG not allowed'));
          return;
        }
        const img = new global.Image();
        img.onload = () => done(img);
        img.onerror = () => fail(new Error('Image decode error'));
        img.src = srcUrl;
      };

      if (typeof global.FileReader === 'function') {
        try {
          const reader = new global.FileReader();
          reader.onload = () => decodeSrc(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => fail(new Error('FileReader error'));
          reader.readAsDataURL(file);
          return;
        } catch (err) {
          fail(err);
          return;
        }
      }
      if (global.URL && typeof global.URL.createObjectURL === 'function') {
        try {
          objectUrl = global.URL.createObjectURL(file);
          decodeSrc(objectUrl);
          return;
        } catch (err) {
          fail(err);
          return;
        }
      }
      fail(new Error('No FileReader or URL.createObjectURL available'));
    });
  }

  function getScreenshotMeta() {
    if (!lastScreenshot || !lastScreenshotMeta) {
      return {
        hasScreenshot: false,
        source: null,
        sourceLabel: '',
        width: 0,
        height: 0,
        chars: 0,
        dataUrlChars: 0,
        decodedBytes: 0,
      };
    }
    const src = lastScreenshotMeta.source || 'file';
    const dataUrlChars = lastScreenshot.length;
    const decodedBytes =
      typeof lastScreenshotMeta.decodedBytes === 'number' && Number.isFinite(lastScreenshotMeta.decodedBytes)
        ? lastScreenshotMeta.decodedBytes
        : estimateDataUrlDecodedBytes(lastScreenshot);
    return {
      hasScreenshot: true,
      source: src,
      sourceLabel: SHOT_SOURCE_LABELS[src] || '本地上传',
      width: lastScreenshotMeta.width || 0,
      height: lastScreenshotMeta.height || 0,
      chars: dataUrlChars,
      dataUrlChars,
      decodedBytes,
    };
  }

  async function attachImageFile(file, source) {
    const check = validateImageFile(file);
    if (!check.ok) {
      setStatusMessage(check.error, 'warn');
      return { ok: false, error: check.error };
    }
    let decoded;
    try {
      decoded = await loadImageFromFile(file);
    } catch (_) {
      const msg = '图片读取失败，请确认文件未损坏且为有效的 PNG / JPG / WebP 图片。';
      setStatusMessage(msg, 'err');
      return { ok: false, error: msg };
    }

    const token = ++captureSeq;
    const encoded = await encodeImageSourceAsync(decoded.img, decoded.width, decoded.height, { fast: false, token });
    if (token !== captureSeq) {
      return { ok: false, error: '截图处理已取消。' };
    }
    if (!encoded || !encoded.dataUrl) {
      const msg = '图片体积过大，自动压缩后仍超出客户端 340 KiB Data URL 编码目标（约 255 KiB 解码图像；服务端上限 360 KiB / 368,640 字符），请适当裁剪或降低分辨率后重试。';
      setStatusMessage(msg, 'warn');
      return { ok: false, error: msg };
    }

    const normSource = Object.prototype.hasOwnProperty.call(SHOT_SOURCE_LABELS, source) ? source : 'file';
    const decodedBytes =
      typeof encoded.decodedBytes === 'number' && Number.isFinite(encoded.decodedBytes)
        ? encoded.decodedBytes
        : estimateDataUrlDecodedBytes(encoded.dataUrl);
    lastScreenshot = encoded.dataUrl;
    lastScreenshotMeta = {
      source: normSource,
      width: encoded.width,
      height: encoded.height,
      chars: encoded.chars,
      dataUrlChars: encoded.chars,
      decodedBytes,
    };
    const shotChk = byId('fbIncludeShot');
    if (shotChk) shotChk.checked = true;
    renderScreenshotPreview(lastScreenshot, lastScreenshotMeta);
    const decodedKiBText = formatKiB(decodedBytes);
    const encodedKiBText = formatKiB(encoded.chars);
    setStatusMessage(
      '已附带截图（' + SHOT_SOURCE_LABELS[normSource] + ' · ' + encoded.width + '×' + encoded.height + ' · 图像 ' + decodedKiBText + ' KiB / 编码 ' + encodedKiBText + ' KiB）。',
      'ok',
    );
    recordEvent('feedback_screenshot_attached', {
      source: normSource,
      width: encoded.width,
      height: encoded.height,
      dataUrlChars: encoded.chars,
      decodedBytes,
      kb: Number((encoded.chars / 1024).toFixed(1)),
    });
    return { ok: true, dataUrl: encoded.dataUrl, meta: getScreenshotMeta() };
  }

  async function captureCanvasToPreview(opts) {
    const res = await captureScreenshotResult(opts);
    if (res && res.dataUrl) {
      const decodedBytes =
        typeof res.decodedBytes === 'number' && Number.isFinite(res.decodedBytes)
          ? res.decodedBytes
          : estimateDataUrlDecodedBytes(res.dataUrl);
      lastScreenshot = res.dataUrl;
      lastScreenshotMeta = {
        source: 'canvas',
        width: res.width,
        height: res.height,
        chars: res.chars,
        dataUrlChars: res.chars,
        decodedBytes,
      };
      const shotChk = byId('fbIncludeShot');
      if (shotChk) shotChk.checked = true;
      renderScreenshotPreview(lastScreenshot, lastScreenshotMeta);
      if (opts && opts.announce) {
        setStatusMessage(
          '已抓取当前游戏画面（' + res.width + '×' + res.height + ' · 图像 ' + formatKiB(decodedBytes) + ' KiB / 编码 ' + formatKiB(res.chars) + ' KiB）。',
          'ok',
        );
      }
      return { ok: true, dataUrl: res.dataUrl, meta: getScreenshotMeta() };
    }
    if (opts && opts.announce) {
      setStatusMessage('当前游戏画布暂不可抓取，可改用「选择本地图片」或 Ctrl+V 粘贴截图。', 'warn');
    } else if (!lastScreenshotMeta || lastScreenshotMeta.source === 'canvas') {
      lastScreenshot = null;
      lastScreenshotMeta = null;
      renderScreenshotPreview(null, null);
    }
    return { ok: false, dataUrl: null, meta: getScreenshotMeta() };
  }

  function clearScreenshot(opts) {
    lastScreenshot = null;
    lastScreenshotMeta = null;
    const fileInput = byId('fbShotFile');
    if (fileInput) {
      try { fileInput.value = ''; } catch (_) { /* ignore */ }
    }
    const shotChk = byId('fbIncludeShot');
    if (shotChk) shotChk.checked = false;
    renderScreenshotPreview(null, null);
    if (!(opts && opts.silent)) {
      setStatusMessage('已清除截图，可点击「抓取游戏画面」、上传、Ctrl+V 粘贴或拖拽新截图。', 'info');
    }
    return true;
  }

  function extractImageFileFromTransfer(transfer) {
    if (!transfer) return null;
    if (transfer.items && transfer.items.length) {
      let fallbackFile = null;
      for (let i = 0; i < transfer.items.length; i++) {
        const item = transfer.items[i];
        if (!item || item.kind !== 'file') continue;
        const f = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (!f) continue;
        const t = String(f.type || item.type || '').trim().toLowerCase();
        if (t.startsWith('image/') || (f.name && (ALLOWED_IMAGE_EXT_RE.test(f.name) || SVG_EXT_RE.test(f.name)))) {
          return f;
        }
        if (!fallbackFile) fallbackFile = f;
      }
      if (fallbackFile) return fallbackFile;
    }
    if (transfer.files && transfer.files.length) {
      return transfer.files[0] || null;
    }
    return null;
  }

  function handlePasteEvent(ev) {
    if (!isOpen() || !ev || !ev.clipboardData) return false;
    const cd = ev.clipboardData;
    let file = null;
    if (cd.items && cd.items.length) {
      for (let i = 0; i < cd.items.length; i++) {
        const item = cd.items[i];
        if (!item || item.kind !== 'file') continue;
        const f = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (!f) continue;
        const t = String(f.type || item.type || '').trim().toLowerCase();
        if (t.startsWith('image/') || (f.name && (ALLOWED_IMAGE_EXT_RE.test(f.name) || SVG_EXT_RE.test(f.name)))) {
          file = f;
          break;
        }
      }
    } else if (cd.files && cd.files.length) {
      const f = cd.files[0];
      if (f) {
        const t = String(f.type || '').trim().toLowerCase();
        if (t.startsWith('image/') || (f.name && (ALLOWED_IMAGE_EXT_RE.test(f.name) || SVG_EXT_RE.test(f.name)))) {
          file = f;
        }
      }
    }
    // 剪贴板仅为纯文本时绝不拦截，保证摘要/描述/步骤输入框原生 Ctrl+V 正常粘贴
    if (!file) return false;
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    void attachImageFile(file, 'paste');
    return true;
  }

  function bindPasteListener() {
    if (pasteListenerBound) return;
    const target = (global.document && typeof global.document.addEventListener === 'function')
      ? global.document
      : (typeof global.addEventListener === 'function' ? global : null);
    if (!target) return;
    pasteListenerBound = true;
    target.addEventListener('paste', (ev) => {
      handlePasteEvent(ev);
    });
  }

  // ---------- 本地提交历史（localStorage） ----------
  function readHistory() {
    try {
      if (!global.localStorage) return [];
      const raw = global.localStorage.getItem(HISTORY_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.slice(0, MAX_HISTORY) : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistoryEntry(entry) {
    try {
      if (!global.localStorage || !entry || !entry.reportId) return;
      const list = readHistory().filter((item) => item && item.reportId !== entry.reportId);
      list.unshift({
        reportId: String(entry.reportId),
        reporterToken: entry.reporterToken ? String(entry.reporterToken) : '',
        createdAt: entry.createdAt ? String(entry.createdAt) : nowIso(),
        category: entry.category || 'other',
        severity: entry.severity || 'medium',
        summary: String(entry.summary || '').slice(0, 120),
      });
      global.localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
    } catch (_) {
      /* ignore quota/private mode */
    }
  }

  // ---------- 离线诊断导出（剪贴板 + 文件下载） ----------
  function buildDiagnosticExport(overrides) {
    const state = lastCapturedState || captureState();
    const form = readFormValues(overrides);
    const exp = {
      exportedAt: nowIso(),
      clientVersion: getVersionStr() ? 'sandstorm-' + getVersionStr() : 'sandstorm',
      report: {
        category: form.category,
        severity: form.severity,
        summary: form.summary,
        description: form.description,
        reproSteps: form.reproSteps,
      },
      state,
    };
    return JSON.stringify(redactSensitiveDeep(exp), null, 2);
  }

  async function copyTextToClipboard(text) {
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      try {
        await global.navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        /* fallback below */
      }
    }
    if (!global.document || !global.document.body || typeof global.document.createElement !== 'function') {
      return false;
    }
    try {
      const ta = global.document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      global.document.body.appendChild(ta);
      ta.select();
      const ok = typeof global.document.execCommand === 'function' ? global.document.execCommand('copy') : false;
      ta.remove();
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  async function copyDiagnostics() {
    const text = buildDiagnosticExport();
    const ok = await copyTextToClipboard(text);
    setStatusMessage(
      ok ? '已复制脱敏诊断 JSON 到剪贴板，可直接粘贴发送给维护者。' : '浏览器禁止自动写入剪贴板，请使用「下载诊断文件」导出。',
      ok ? 'ok' : 'warn',
    );
    return { ok, text };
  }

  function downloadDiagnostics() {
    const text = buildDiagnosticExport();
    const stamp = nowIso().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
    const filename = 'sandstorm-diagnostic-' + (stamp || 'snapshot') + '.json';
    try {
      if (typeof Blob !== 'undefined' && global.URL && typeof global.URL.createObjectURL === 'function' && global.document) {
        const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
        const url = global.URL.createObjectURL(blob);
        const a = global.document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        (global.document.body || global.document.documentElement).appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => {
          try { global.URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
        }, 1500);
        setStatusMessage('已下载脱敏诊断文件：' + filename, 'ok');
        return { ok: true, filename, text };
      }
    } catch (_) {
      /* fallback */
    }
    setStatusMessage('当前环境暂不支持自动下载文件，请使用「复制诊断 JSON」。', 'warn');
    return { ok: false, filename, text };
  }

  // ---------- 表单读取、校验与上报 ----------
  function readFormValues(overrides) {
    const catEl = byId('fbCategory');
    const sevEl = byId('fbSeverity');
    const sumEl = byId('fbSummary');
    const descEl = byId('fbDescription');
    const repEl = byId('fbRepro');
    const shotEl = byId('fbIncludeShot');

    const rawCat = overrides && overrides.category !== undefined ? overrides.category : (catEl ? catEl.value : 'gameplay_bug');
    const rawSev = overrides && overrides.severity !== undefined ? overrides.severity : (sevEl ? sevEl.value : 'medium');
    const rawSum = overrides && overrides.summary !== undefined ? overrides.summary : (sumEl ? sumEl.value : '');
    const rawDesc = overrides && overrides.description !== undefined ? overrides.description : (descEl ? descEl.value : '');
    const rawRep = overrides && overrides.reproSteps !== undefined ? overrides.reproSteps : (repEl ? repEl.value : '');
    const includeShot = overrides && overrides.includeScreenshot !== undefined
      ? !!overrides.includeScreenshot
      : (shotEl ? !!shotEl.checked : true);

    return {
      category: CATEGORY_SET.has(rawCat) ? rawCat : 'other',
      severity: SEVERITY_SET.has(rawSev) ? rawSev : 'medium',
      summary: stripControlChars(rawSum, false),
      description: stripControlChars(rawDesc, true),
      reproSteps: stripControlChars(rawRep, true),
      includeScreenshot: includeShot,
    };
  }

  function validateForm(form) {
    if (!CATEGORY_SET.has(form.category)) return '请选择有效的问题分类。';
    if (!SEVERITY_SET.has(form.severity)) return '请选择有效的严重程度。';
    if (form.summary.length < LIMITS.summaryMin || form.summary.length > LIMITS.summaryMax) {
      return '请填写 2～120 字的问题摘要。';
    }
    if (form.description.length > LIMITS.descriptionMax) {
      return '详细描述不能超过 2000 个字符。';
    }
    if (form.reproSteps.length > LIMITS.reproStepsMax) {
      return '复现步骤不能超过 1500 个字符。';
    }
    return '';
  }

  async function resolveCsrfToken(forceRefresh) {
    const acc = getAccountRef();
    if (!acc) return '';
    try {
      if (forceRefresh && typeof acc.refreshCsrfToken === 'function') {
        const refreshed = await acc.refreshCsrfToken();
        return typeof refreshed === 'string' ? refreshed : '';
      }
      if (typeof acc.getCsrfToken === 'function') {
        const cached = acc.getCsrfToken();
        if (cached) return String(cached);
      }
      const isAuth = typeof acc.isAuthenticated === 'function' && acc.isAuthenticated();
      if (isAuth && typeof acc.ensureCsrfToken === 'function') {
        const fetched = await acc.ensureCsrfToken();
        return typeof fetched === 'string' ? fetched : '';
      }
    } catch (_) {
      /* ignore */
    }
    return '';
  }

  async function submit(overrides) {
    if (submitting) return { ok: false, error: '正在上传中，请稍候…' };
    const form = readFormValues(overrides);
    const valErr = validateForm(form);
    if (valErr) {
      setStatusMessage(valErr, 'err');
      const sumEl = byId('fbSummary');
      if (sumEl && typeof sumEl.focus === 'function') sumEl.focus();
      return { ok: false, error: valErr };
    }

    const eng = getEngineRef();
    const game = eng && eng.game ? eng.game : null;
    const lobby = getLobbyRef();
    const acc = getAccountRef();
    const settings = getSettingsRef();

    const state = (overrides && overrides.state)
      ? enforceStateSizeLimit(overrides.state, STATE_SAFE_MAX_BYTES).state
      : (lastCapturedState || captureState());

    let screenshot = null;
    if (form.includeScreenshot) {
      if (overrides && typeof overrides.screenshot === 'string') {
        screenshot = overrides.screenshot;
      } else if (lastScreenshot) {
        screenshot = lastScreenshot;
      } else {
        const cap = await captureScreenshotResult({ immediate: true });
        if (cap && cap.dataUrl) {
          screenshot = cap.dataUrl;
          lastScreenshot = cap.dataUrl;
          lastScreenshotMeta = {
            source: 'canvas',
            width: cap.width,
            height: cap.height,
            chars: cap.chars,
            dataUrlChars: cap.chars,
            decodedBytes:
              typeof cap.decodedBytes === 'number' && Number.isFinite(cap.decodedBytes)
                ? cap.decodedBytes
                : estimateDataUrlDecodedBytes(cap.dataUrl),
          };
        }
      }
      if (screenshot && (screenshot.length > LIMITS.screenshotMaxChars || !SCREENSHOT_DATA_URL_RE.test(screenshot))) {
        screenshot = null;
      }
    }

    const ver = getVersionStr();
    const playerName = resolveLivePlayerName(eng, game, acc, lobby, settings);

    const payload = {
      category: form.category,
      severity: form.severity,
      summary: redactSensitiveString(form.summary).slice(0, LIMITS.summaryMax),
      description: redactSensitiveString(form.description).slice(0, LIMITS.descriptionMax),
      reproSteps: redactSensitiveString(form.reproSteps).slice(0, LIMITS.reproStepsMax),
      playerName: redactSensitiveString(playerName).slice(0, LIMITS.playerNameMax),
      clientVersion: ver ? ('sandstorm-' + ver).slice(0, LIMITS.clientVersionMax) : 'sandstorm',
      state,
      screenshot,
    };

    const fetchFn = (overrides && typeof overrides.fetch === 'function') ? overrides.fetch : global.fetch;
    if (typeof fetchFn !== 'function') {
      const msg = '当前环境无法连接反馈服务器，请使用「复制诊断 JSON」或「下载诊断文件」离线保存。';
      setStatusMessage(msg, 'err');
      return { ok: false, offline: true, error: msg };
    }

    submitting = true;
    setSubmittingUI(true);
    setStatusMessage('正在上传实时状态与反馈报告…', 'info');

    try {
      const sendOnce = async (forceCsrfRefresh) => {
        const csrf = await resolveCsrfToken(forceCsrfRefresh);
        const headers = { 'Content-Type': 'application/json' };
        if (csrf) headers['X-Travel-CSRF'] = csrf;
        return fetchFn('/api/sandstorm/feedback', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify(payload),
        });
      };

      let res = await sendOnce(false);
      if (res && res.status === 403 && acc && typeof acc.isAuthenticated === 'function' && acc.isAuthenticated()) {
        res = await sendOnce(true);
      }

      const data = res && typeof res.json === 'function' ? await res.json().catch(() => null) : null;
      if (!res || !res.ok || !data || !data.ok || !data.reportId) {
        const errMsg = (data && data.error)
          ? String(data.error)
          : (res && res.status === 429
            ? '提交过于频繁，请稍后再试；也可先「下载诊断文件」留档。'
            : '上传失败（HTTP ' + (res ? res.status : 0) + '），可先「复制诊断 JSON」或「下载诊断文件」离线留档。');
        setStatusMessage(errMsg, 'err');
        return { ok: false, status: res ? res.status : 0, error: errMsg };
      }

      lastSubmittedReportId = String(data.reportId);
      saveHistoryEntry({
        reportId: data.reportId,
        reporterToken: data.reporterToken || '',
        createdAt: data.createdAt || nowIso(),
        category: payload.category,
        severity: payload.severity,
        summary: payload.summary,
      });
      recordEvent('feedback_submitted', {
        reportId: data.reportId,
        category: payload.category,
        severity: payload.severity,
      });
      renderSuccessBanner(data.reportId, data.createdAt || nowIso(), data.errorCount);
      renderHistoryList();
      setStatusMessage('反馈已成功上传！', 'ok');
      return { ok: true, data };
    } catch (err) {
      const msg = '网络异常，反馈未能上传（表单内容已保留）。请点击「复制诊断 JSON」或「下载诊断文件」离线保存。';
      recordError('feedback.submit', err && err.message ? err.message : 'fetch failed');
      setStatusMessage(msg, 'err');
      return { ok: false, offline: true, error: msg };
    } finally {
      submitting = false;
      setSubmittingUI(false);
    }
  }

  // ---------- UI 渲染与交互 ----------
  function setSubmittingUI(busy) {
    const btn = byId('btnFbSubmit');
    if (btn) {
      btn.disabled = !!busy;
      btn.textContent = busy ? '上传中…' : '上传反馈';
    }
  }

  function setStatusMessage(msg, kind) {
    const el = byId('fbStatus');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'fb-status' + (kind ? ' is-' + kind : '');
  }

  function renderSuccessBanner(reportId, createdAt, errorCount) {
    const box = byId('fbSuccess');
    const idEl = byId('fbReportId');
    const metaEl = byId('fbSuccessMeta');
    if (idEl) idEl.textContent = reportId || '';
    if (metaEl) {
      const errs = Number.isFinite(errorCount) ? ' · 附带 ' + errorCount + ' 条错误日志' : '';
      metaEl.textContent = '已记录于 ' + (createdAt ? createdAt.replace('T', ' ').slice(0, 19) + ' UTC' : nowIso()) + errs;
    }
    if (box) box.classList.remove('hidden');
  }

  function hideSuccessBanner() {
    const box = byId('fbSuccess');
    if (box) box.classList.add('hidden');
  }

  function renderStateJsonPreview(state) {
    const pre = byId('fbStatePreview');
    if (!pre) return;
    try {
      pre.textContent = JSON.stringify(state || lastCapturedState || {}, null, 2);
    } catch (_) {
      pre.textContent = '{}';
    }
  }

  function renderStateSummaryAndPreview(state) {
    const chipsEl = byId('fbStateChips');
    if (chipsEl && global.document) {
      chipsEl.textContent = '';
      const m = state.match || {};
      const c = state.client || {};
      const net = state.worldSync && state.worldSync.net ? state.worldSync.net : {};
      const errCnt = Array.isArray(state.runtimeErrors) ? state.runtimeErrors.length : 0;
      const items = [
        m.inMatch ? ('局内 · ' + (m.mode || '-') + ' / ' + (m.map || '-')) : ('大厅 · ' + (m.map || '-')),
        m.isOnline ? ('联机 ' + (net.transport || 'ws') + (net.rtt != null ? ' ' + net.rtt + 'ms' : '')) : '单机/离线',
        'FPS ' + (c.fps != null ? c.fps : '--') + (c.p95Ms != null ? ' · P95 ' + c.p95Ms + 'ms' : ''),
        '错误 ' + errCnt + ' · 事件 ' + (Array.isArray(state.recentEvents) ? state.recentEvents.length : 0),
      ];
      for (let i = 0; i < items.length; i++) {
        const span = global.document.createElement('span');
        span.className = 'fb-chip';
        span.textContent = items[i];
        chipsEl.appendChild(span);
      }
    }

    if (previewExpanded) {
      renderStateJsonPreview(state);
    }
    const sizeEl = byId('fbStateSize');
    if (sizeEl) {
      try {
        const bytes = utf8ByteLength(JSON.stringify(state));
        sizeEl.textContent = (bytes / 1024).toFixed(1) + ' KB / 64 KB（已自动隐私脱敏）';
      } catch (_) {
        sizeEl.textContent = '';
      }
    }
  }

  function renderScreenshotPreview(dataUrl, meta) {
    const wrap = byId('fbShotPreviewWrap');
    const img = byId('fbShotImg');
    const note = byId('fbShotMeta');
    const badge = byId('fbShotSource');
    const clearBtn = byId('btnFbClearShot');
    if (dataUrl && SCREENSHOT_DATA_URL_RE.test(dataUrl)) {
      if (img) img.src = dataUrl;
      if (wrap) wrap.classList.remove('hidden');
      const m = meta || lastScreenshotMeta || {};
      const srcKey = m.source && Object.prototype.hasOwnProperty.call(SHOT_SOURCE_LABELS, m.source) ? m.source : 'file';
      const srcLabel = SHOT_SOURCE_LABELS[srcKey];
      if (badge) {
        badge.textContent = srcLabel;
        badge.dataset.source = srcKey;
        badge.classList.remove('hidden');
      }
      if (clearBtn) clearBtn.disabled = false;
      if (note) {
        const dims = (m.width > 0 && m.height > 0) ? (m.width + '×' + m.height + ' · ') : '';
        const decodedBytes =
          typeof m.decodedBytes === 'number' && Number.isFinite(m.decodedBytes)
            ? m.decodedBytes
            : estimateDataUrlDecodedBytes(dataUrl);
        note.textContent =
          dims +
          '图像 ' + formatKiB(decodedBytes) + ' KiB (编码 ' + formatKiB(dataUrl.length) + ' KiB)' +
          '（支持 Ctrl+V 粘贴或拖拽图片替换）';
      }
    } else {
      if (img) img.removeAttribute('src');
      if (wrap) wrap.classList.add('hidden');
      if (badge) {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
      if (clearBtn) clearBtn.disabled = true;
      if (note) note.textContent = '未附带截图 · 可点击「抓取游戏画面」「选择本地图片」，或直接 Ctrl+V 粘贴 / 拖拽 PNG、JPG、WebP';
    }
  }

  function renderHistoryList() {
    const wrap = byId('fbHistoryWrap');
    const listEl = byId('fbHistoryList');
    if (!wrap || !listEl || !global.document) return;
    const items = readHistory();
    listEl.textContent = '';
    if (!items.length) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    const show = items.slice(0, 5);
    for (let i = 0; i < show.length; i++) {
      const it = show[i];
      const row = global.document.createElement('div');
      row.className = 'fb-hist-row';
      const code = global.document.createElement('code');
      code.className = 'fb-hist-id';
      code.textContent = it.reportId;
      const sum = global.document.createElement('span');
      sum.className = 'fb-hist-sum';
      sum.textContent = it.summary || it.category || '';
      const copyBtn = global.document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'fb-mini-btn';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', () => {
        void copyTextToClipboard(it.reportId).then((ok) => {
          setStatusMessage(ok ? '已复制编号：' + it.reportId : '复制失败', ok ? 'ok' : 'warn');
        });
      });
      row.appendChild(code);
      row.appendChild(sum);
      row.appendChild(copyBtn);
      listEl.appendChild(row);
    }
  }

  async function refreshState(opts) {
    const state = captureState();
    renderStateSummaryAndPreview(state);
    const shotEl = byId('fbIncludeShot');
    const wantShot = (opts && opts.includeScreenshot !== undefined)
      ? !!opts.includeScreenshot
      : (shotEl ? !!shotEl.checked : true);
    const forceCanvas = !!(opts && opts.forceCanvas);
    const isManualShot = !!(lastScreenshot && lastScreenshotMeta && lastScreenshotMeta.source !== 'canvas');
    if (wantShot) {
      if (isManualShot && !forceCanvas) {
        renderScreenshotPreview(lastScreenshot, lastScreenshotMeta);
      } else {
        await captureCanvasToPreview({ immediate: !!(opts && opts.immediateShot) });
      }
    } else {
      lastScreenshot = null;
      lastScreenshotMeta = null;
      renderScreenshotPreview(null, null);
    }
    return { state, screenshot: lastScreenshot, screenshotMeta: getScreenshotMeta() };
  }

  function ensureModalLayoutFallback(modal) {
    if (!modal || !modal.style || typeof global.getComputedStyle !== 'function') return false;
    try {
      const cs = global.getComputedStyle(modal);
      if (cs && cs.position === 'fixed') return false;
    } catch (_) {
      return false;
    }
    // 兜底：若外部样式表因浏览器/CDN 缓存陈旧尚未包含 #feedbackModal 规则，强制内联关键浮层布局防止弹窗被压在 #game/#menu 后导致卡死
    modal.style.position = 'fixed';
    modal.style.inset = '0';
    modal.style.zIndex = '35';
    modal.style.display = 'flex';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.background = 'rgba(4, 6, 10, 0.86)';
    modal.style.padding = '12px';
    const panel = typeof modal.querySelector === 'function' ? modal.querySelector('.fb-panel') : null;
    if (panel && panel.style) {
      panel.style.width = 'min(740px, 96vw)';
      panel.style.maxHeight = '92vh';
      panel.style.overflowY = 'auto';
      panel.style.background = 'rgba(16, 18, 22, 0.98)';
      panel.style.border = '1px solid rgba(255, 255, 255, 0.16)';
      panel.style.borderRadius = '10px';
      panel.style.padding = '16px 20px';
      panel.style.color = '#f3f4f6';
    }
    return true;
  }

  function open(opts) {
    init();
    const modal = byId('feedbackModal');
    if (!modal) return false;
    if (modalOpen) {
      modal.classList.remove('hidden');
      ensureModalLayoutFallback(modal);
      void refreshState();
      return true;
    }

    const eng = getEngineRef();
    const input = getInputRef();
    const touchHud = getTouchHudRef();
    const hud = getHudRef();
    const pauseEl = byId('pause');
    const ctpEl = byId('clickToPlay');

    try {
      modalOpen = true;
      returnFocusEl = (global.document && global.document.activeElement) ? global.document.activeElement : null;
      openedFromPause = !!(pauseEl && !pauseEl.classList.contains('hidden'));

      // 释放指针锁定、全屏键锁与触控遮罩，但不误弹暂停菜单
      if (eng) {
        eng._feedbackUnlockT = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (eng._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
          eng._voicePttHeld = false;
          VoiceChat.setPttActive(false);
        }
      }
      if (input) {
        input.softActive = false;
        if (typeof input.syncKeyboardLock === 'function') {
          input.syncKeyboardLock(false);
        }
        if (input.locked && typeof input.unlock === 'function') {
          input.unlock();
        }
      }
      if (hud) {
        if (hud.radioOpen && typeof hud.closeRadio === 'function') hud.closeRadio(false);
      }
      if (touchHud && typeof touchHud.setVisible === 'function') {
        touchHud.setVisible(false);
      }
      if (ctpEl) ctpEl.classList.add('hidden');
      if (openedFromPause && pauseEl) pauseEl.classList.add('under-modal');

      if (opts && opts.category && CATEGORY_SET.has(opts.category)) {
        const catEl = byId('fbCategory');
        if (catEl) catEl.value = opts.category;
      }
      if (opts && opts.severity && SEVERITY_SET.has(opts.severity)) {
        const sevEl = byId('fbSeverity');
        if (sevEl) sevEl.value = opts.severity;
      }

      hideSuccessBanner();
      setStatusMessage('', '');
      modal.classList.remove('hidden');
      ensureModalLayoutFallback(modal);
      recordEvent('feedback_opened', { fromPause: openedFromPause, inMatch: !!(eng && eng.game) });
      renderHistoryList();

      const state = captureState();
      renderStateSummaryAndPreview(state);
      const shotEl = byId('fbIncludeShot');
      const wantShot = shotEl ? !!shotEl.checked : true;
      const isManualShot = !!(lastScreenshot && lastScreenshotMeta && lastScreenshotMeta.source !== 'canvas');
      if (!wantShot) {
        lastScreenshot = null;
        lastScreenshotMeta = null;
        renderScreenshotPreview(null, null);
      } else if (isManualShot) {
        renderScreenshotPreview(lastScreenshot, lastScreenshotMeta);
      } else if (opts && opts.immediateShot) {
        void captureCanvasToPreview({ immediate: true });
      } else {
        // 先让弹窗完成首帧绘制，再异步抓取画布截图，彻底消除点击卡顿
        if (pendingOpenRefreshTimer !== null) clearTimeout(pendingOpenRefreshTimer);
        if (typeof setTimeout === 'function') {
          pendingOpenRefreshTimer = setTimeout(() => {
            pendingOpenRefreshTimer = null;
            if (!modalOpen) return;
            const chk = byId('fbIncludeShot');
            if (chk && !chk.checked) return;
            if (lastScreenshot && lastScreenshotMeta && lastScreenshotMeta.source !== 'canvas') return;
            void captureCanvasToPreview({ immediate: false });
          }, 0);
        } else {
          void captureCanvasToPreview({ immediate: false });
        }
      }

      const sumEl = byId('fbSummary');
      if (sumEl && typeof sumEl.focus === 'function') {
        try {
          sumEl.focus({ preventScroll: true });
        } catch (_) {
          try { sumEl.focus(); } catch (_2) { /* ignore */ }
        }
      }
      return true;
    } catch (err) {
      modalOpen = false;
      openedFromPause = false;
      modal.classList.add('hidden');
      if (pauseEl) pauseEl.classList.remove('under-modal');
      recordError('feedback.open', err && err.message ? err.message : 'Failed to open feedback modal');
      return false;
    }
  }

  function close(opts) {
    const modal = byId('feedbackModal');
    if (!modalOpen && (!modal || modal.classList.contains('hidden'))) return false;
    modalOpen = false;
    cancelPendingCapture();
    if (modal) modal.classList.add('hidden');
    const pauseEl = byId('pause');
    if (pauseEl) pauseEl.classList.remove('under-modal');

    const eng = getEngineRef();
    const input = getInputRef();
    const hud = getHudRef();
    const settings = getSettingsRef();

    const skipRelockHint = !!(opts && opts.skipRelockHint);
    const skipFocusReturn = !!(opts && opts.skipFocusReturn);

    if (eng && eng.game && !eng.paused && !eng.game.over) {
      if (hud && typeof hud.syncTouchHud === 'function') {
        hud.syncTouchHud();
      }
      if (!openedFromPause && input && typeof input.isFullscreen === 'function' && input.isFullscreen() &&
        typeof input.syncKeyboardLock === 'function' && (!settings || !settings.data || settings.data.kbLock !== false)) {
        input.syncKeyboardLock(true);
      }
      if (!openedFromPause && !skipRelockHint && input && !input.locked && !input.softActive && !eng.forceRun) {
        if (typeof eng.showClickToPlayPill === 'function') {
          eng.showClickToPlayPill('反馈窗口已关闭 · 点击画面即刻回战');
        }
      }
    } else if (!skipFocusReturn && returnFocusEl && typeof returnFocusEl.focus === 'function') {
      try { returnFocusEl.focus(); } catch (_) { /* ignore */ }
    }

    returnFocusEl = null;
    openedFromPause = false;
    return true;
  }

  function toggle(opts) {
    return modalOpen ? close(opts) : open(opts);
  }

  function isOpen() {
    if (modalOpen) return true;
    const modal = byId('feedbackModal');
    return !!(modal && !modal.classList.contains('hidden'));
  }

  function bindModalDom() {
    const modal = byId('feedbackModal');
    if (!modal || modal.dataset.fbBound === '1') return;
    modal.dataset.fbBound = '1';

    // 点击半透明背景遮罩关闭
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });

    const btnClose = byId('btnFbClose');
    if (btnClose) btnClose.addEventListener('click', () => close());

    const btnCancel = byId('btnFbCancel');
    if (btnCancel) btnCancel.addEventListener('click', () => close());

    const btnRefresh = byId('btnFbRefresh');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        const hadManual = !!(lastScreenshot && lastScreenshotMeta && lastScreenshotMeta.source !== 'canvas');
        void refreshState().then(() => {
          setStatusMessage(
            hadManual ? '已刷新实时运行状态（已保留当前手动上传截图）。' : '已刷新实时运行状态与画布预览。',
            'info',
          );
        });
      });
    }

    const btnTogglePreview = byId('btnFbTogglePreview');
    const previewBody = byId('fbPreviewBody');
    if (btnTogglePreview && previewBody) {
      btnTogglePreview.addEventListener('click', () => {
        previewExpanded = !previewExpanded;
        if (previewExpanded) renderStateJsonPreview(lastCapturedState);
        previewBody.classList.toggle('hidden', !previewExpanded);
        btnTogglePreview.setAttribute('aria-expanded', previewExpanded ? 'true' : 'false');
        btnTogglePreview.textContent = previewExpanded ? '收起实时 JSON' : '展开实时 JSON';
      });
    }

    const shotChk = byId('fbIncludeShot');
    if (shotChk) {
      shotChk.addEventListener('change', () => {
        if (shotChk.checked) {
          if (lastScreenshot && lastScreenshotMeta) {
            renderScreenshotPreview(lastScreenshot, lastScreenshotMeta);
          } else {
            void captureCanvasToPreview();
          }
        } else {
          lastScreenshot = null;
          lastScreenshotMeta = null;
          renderScreenshotPreview(null, null);
        }
      });
    }

    const btnCapCanvas = byId('btnFbCaptureCanvas');
    if (btnCapCanvas) {
      btnCapCanvas.addEventListener('click', () => {
        void captureCanvasToPreview({ announce: true });
      });
    }

    const fileInput = byId('fbShotFile');
    const btnUpload = byId('btnFbUploadShot');
    if (btnUpload && fileInput) {
      btnUpload.addEventListener('click', () => {
        if (typeof fileInput.click === 'function') fileInput.click();
      });
    }
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const files = fileInput.files;
        const picked = files && files.length ? files[0] : null;
        try { fileInput.value = ''; } catch (_) { /* ignore */ }
        if (picked) void attachImageFile(picked, 'file');
      });
    }

    const btnClearShot = byId('btnFbClearShot');
    if (btnClearShot) {
      btnClearShot.addEventListener('click', () => {
        clearScreenshot();
      });
    }

    const dropzone = byId('fbShotDropzone');
    if (dropzone) {
      dropzone.addEventListener('dragenter', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        dragDepth++;
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragover', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (e && e.dataTransfer) {
          try { e.dataTransfer.dropEffect = 'copy'; } catch (_) { /* ignore */ }
        }
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dropzone.classList.remove('is-dragover');
      });
      dropzone.addEventListener('drop', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        dragDepth = 0;
        dropzone.classList.remove('is-dragover');
        const dropped = extractImageFileFromTransfer(e && e.dataTransfer);
        if (dropped) {
          void attachImageFile(dropped, 'drop');
        } else {
          setStatusMessage('未检测到图片文件，请拖拽 PNG、JPG 或 WebP 截图。', 'warn');
        }
      });
    }

    const btnCopy = byId('btnFbCopyJson');
    if (btnCopy) btnCopy.addEventListener('click', () => { void copyDiagnostics(); });

    const btnDownload = byId('btnFbDownloadJson');
    if (btnDownload) btnDownload.addEventListener('click', () => { downloadDiagnostics(); });

    const btnCopyId = byId('btnFbCopyId');
    if (btnCopyId) {
      btnCopyId.addEventListener('click', () => {
        if (!lastSubmittedReportId) return;
        void copyTextToClipboard(lastSubmittedReportId).then((ok) => {
          setStatusMessage(ok ? '已复制反馈编号：' + lastSubmittedReportId : '复制编号失败', ok ? 'ok' : 'warn');
        });
      });
    }

    const formEl = byId('fbForm');
    if (formEl) {
      formEl.addEventListener('submit', (e) => {
        e.preventDefault();
        void submit();
      });
    }
  }

  function init() {
    bindGlobalErrorListeners();
    bindPasteListener();
    bindModalDom();
    initialized = true;
  }

  // 脚本加载即挂接错误监听，确保 boot 阶段的异常也能被实时记录
  bindGlobalErrorListeners();

  const FeedbackReporter = {
    CATEGORIES,
    SEVERITIES,
    LIMITS,
    SHOT_SOURCE_LABELS,
    init,
    open,
    close,
    toggle,
    isOpen,
    refreshState,
    captureState,
    captureScreenshot,
    captureCanvasToPreview,
    attachImageFile,
    clearScreenshot,
    getScreenshotMeta,
    estimateDataUrlDecodedBytes,
    handlePasteEvent,
    validateImageFile,
    submit,
    copyDiagnostics,
    downloadDiagnostics,
    recordFrame,
    recordError,
    recordEvent,
    redactSensitiveDeep,
    redactSensitiveString,
    maskRoomCode,
    enforceStateSizeLimit,
    getHistory: readHistory,
    getErrors: () => runtimeErrors.slice(),
    getEvents: () => recentEvents.slice(),
    resetState: () => {
      cancelPendingCapture();
      runtimeErrors.length = 0;
      recentEvents.length = 0;
      frameSamples.fill(0);
      frameCount = 0;
      frameCursor = 0;
      frameSum = 0;
      lastCapturedState = null;
      lastScreenshot = null;
      lastScreenshotMeta = null;
      lastSubmittedReportId = '';
      modalOpen = false;
      openedFromPause = false;
      returnFocusEl = null;
      submitting = false;
      previewExpanded = false;
      dragDepth = 0;
      webpEncodeSupported = null;
    },
  };

  global.FeedbackReporter = FeedbackReporter;
})(typeof window !== 'undefined' ? window : globalThis);
