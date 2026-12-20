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
  const SCREENSHOT_MAX_CHARS = 56 * 1024;
  const SCREENSHOT_MAX_W = 640;
  const SCREENSHOT_MAX_H = 360;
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
    screenshotMaxChars: 64 * 1024,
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
  let modalOpen = false;
  let openedFromPause = false;
  let returnFocusEl = null;
  let lastCapturedState = null;
  let lastScreenshot = null;
  let submitting = false;
  let lastSubmittedReportId = '';
  let previewExpanded = false;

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

  // ---------- 可选压缩画布截图（支持 Post-Render 钩子与安全降级） ----------
  function encodeCanvasToDataUrl(srcCanvas) {
    if (!srcCanvas || !global.document || typeof global.document.createElement !== 'function') return null;
    const sw = Number(srcCanvas.width) || 0;
    const sh = Number(srcCanvas.height) || 0;
    if (sw <= 0 || sh <= 0) return null;

    const scale = Math.min(1, SCREENSHOT_MAX_W / sw, SCREENSHOT_MAX_H / sh);
    const tw = Math.max(1, Math.round(sw * scale));
    const th = Math.max(1, Math.round(sh * scale));

    const off = global.document.createElement('canvas');
    off.width = tw;
    off.height = th;
    let ctx = null;
    try {
      ctx = typeof off.getContext === 'function' ? off.getContext('2d') : null;
    } catch (_) {
      ctx = null;
    }
    if (!ctx || typeof ctx.drawImage !== 'function' || typeof off.toDataURL !== 'function') {
      // 某些无 2D 上下文环境尝试直接从原画布导出
      try {
        if (typeof srcCanvas.toDataURL === 'function') {
          const direct = srcCanvas.toDataURL('image/jpeg', 0.55);
          if (typeof direct === 'string' && direct.length <= SCREENSHOT_MAX_CHARS && SCREENSHOT_DATA_URL_RE.test(direct)) {
            return direct;
          }
        }
      } catch (_) {
        /* ignore */
      }
      return null;
    }

    try {
      ctx.drawImage(srcCanvas, 0, 0, tw, th);
    } catch (_) {
      return null;
    }

    const attempts = [
      ['image/webp', 0.72],
      ['image/webp', 0.54],
      ['image/webp', 0.38],
      ['image/jpeg', 0.68],
      ['image/jpeg', 0.50],
      ['image/jpeg', 0.34],
      ['image/jpeg', 0.22],
    ];
    for (let i = 0; i < attempts.length; i++) {
      try {
        const dataUrl = off.toDataURL(attempts[i][0], attempts[i][1]);
        if (
          typeof dataUrl === 'string' &&
          dataUrl.length <= SCREENSHOT_MAX_CHARS &&
          SCREENSHOT_DATA_URL_RE.test(dataUrl)
        ) {
          return dataUrl;
        }
      } catch (_) {
        // SecurityError (tainted canvas) 或不支持编码格式，安全降级返回 null
        return null;
      }
    }
    return null;
  }

  function captureScreenshot(opts) {
    const immediate = !!(opts && opts.immediate);
    const eng = getEngineRef();
    const srcCanvas = (eng && eng.renderer && eng.renderer.domElement) || byId('game');
    if (!srcCanvas) return Promise.resolve(null);
    if (eng && eng._contextLost) return Promise.resolve(null);

    if (immediate || !eng || typeof global.requestAnimationFrame !== 'function') {
      return Promise.resolve(encodeCanvasToDataUrl(srcCanvas));
    }

    // WebGL 默认 preserveDrawingBuffer=false：挂接下一帧 composer.render() 后的同步捕获回调，并设 120ms 超时兜底
    return new Promise((resolve) => {
      let settled = false;
      const finish = (canvasEl) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(encodeCanvasToDataUrl(canvasEl || srcCanvas));
      };
      const timer = setTimeout(() => {
        if (eng._onPostRenderCapture === hook) eng._onPostRenderCapture = null;
        finish(srcCanvas);
      }, 120);
      const hook = (renderedCanvas) => finish(renderedCanvas || srcCanvas);
      eng._onPostRenderCapture = hook;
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
        screenshot = await captureScreenshot({ immediate: true });
        lastScreenshot = screenshot;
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

    const pre = byId('fbStatePreview');
    if (pre) {
      try {
        pre.textContent = JSON.stringify(state, null, 2);
      } catch (_) {
        pre.textContent = '{}';
      }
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

  function renderScreenshotPreview(dataUrl) {
    const wrap = byId('fbShotPreviewWrap');
    const img = byId('fbShotImg');
    const note = byId('fbShotMeta');
    if (!wrap || !img) return;
    if (dataUrl && SCREENSHOT_DATA_URL_RE.test(dataUrl)) {
      img.src = dataUrl;
      wrap.classList.remove('hidden');
      if (note) note.textContent = '已压缩截图（约 ' + Math.round(dataUrl.length / 1024) + ' KB）';
    } else {
      img.removeAttribute('src');
      wrap.classList.add('hidden');
      if (note) note.textContent = '当前画布暂不可截图，仍会完整附带实时运行状态';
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
    if (wantShot) {
      const shot = await captureScreenshot({ immediate: !!(opts && opts.immediateShot) });
      lastScreenshot = shot;
      renderScreenshotPreview(shot);
    } else {
      lastScreenshot = null;
      renderScreenshotPreview(null);
    }
    return { state, screenshot: lastScreenshot };
  }

  function open(opts) {
    init();
    const modal = byId('feedbackModal');
    if (!modal) return false;
    if (modalOpen) {
      void refreshState();
      return true;
    }

    const eng = getEngineRef();
    const input = getInputRef();
    const touchHud = getTouchHudRef();
    const hud = getHudRef();
    const pauseEl = byId('pause');
    const ctpEl = byId('clickToPlay');

    modalOpen = true;
    returnFocusEl = (global.document && global.document.activeElement) ? global.document.activeElement : null;
    openedFromPause = !!(pauseEl && !pauseEl.classList.contains('hidden'));

    // 释放指针锁定与触控遮罩，但不误弹暂停菜单
    if (eng) {
      eng._feedbackUnlockT = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (eng._voicePttHeld && typeof VoiceChat !== 'undefined' && VoiceChat.setPttActive) {
        eng._voicePttHeld = false;
        VoiceChat.setPttActive(false);
      }
    }
    if (input) {
      input.softActive = false;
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
    recordEvent('feedback_opened', { fromPause: openedFromPause, inMatch: !!(eng && eng.game) });
    renderHistoryList();
    void refreshState({ immediateShot: !!(opts && opts.immediateShot) });

    const sumEl = byId('fbSummary');
    if (sumEl && typeof sumEl.focus === 'function') {
      try { sumEl.focus(); } catch (_) { /* ignore */ }
    }
    return true;
  }

  function close(opts) {
    const modal = byId('feedbackModal');
    if (!modalOpen && (!modal || modal.classList.contains('hidden'))) return false;
    modalOpen = false;
    if (modal) modal.classList.add('hidden');
    const pauseEl = byId('pause');
    if (pauseEl) pauseEl.classList.remove('under-modal');

    const eng = getEngineRef();
    const input = getInputRef();
    const hud = getHudRef();

    const skipRelockHint = !!(opts && opts.skipRelockHint);
    const skipFocusReturn = !!(opts && opts.skipFocusReturn);

    if (eng && eng.game && !eng.paused && !eng.game.over) {
      if (hud && typeof hud.syncTouchHud === 'function') {
        hud.syncTouchHud();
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
        void refreshState().then(() => {
          setStatusMessage('已刷新实时运行状态与画布预览。', 'info');
        });
      });
    }

    const btnTogglePreview = byId('btnFbTogglePreview');
    const previewBody = byId('fbPreviewBody');
    if (btnTogglePreview && previewBody) {
      btnTogglePreview.addEventListener('click', () => {
        previewExpanded = !previewExpanded;
        previewBody.classList.toggle('hidden', !previewExpanded);
        btnTogglePreview.setAttribute('aria-expanded', previewExpanded ? 'true' : 'false');
        btnTogglePreview.textContent = previewExpanded ? '收起实时 JSON' : '展开实时 JSON';
      });
    }

    const shotChk = byId('fbIncludeShot');
    if (shotChk) {
      shotChk.addEventListener('change', () => {
        if (shotChk.checked) {
          void captureScreenshot().then((shot) => {
            lastScreenshot = shot;
            renderScreenshotPreview(shot);
          });
        } else {
          lastScreenshot = null;
          renderScreenshotPreview(null);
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
    bindModalDom();
    initialized = true;
  }

  // 脚本加载即挂接错误监听，确保 boot 阶段的异常也能被实时记录
  bindGlobalErrorListeners();

  const FeedbackReporter = {
    CATEGORIES,
    SEVERITIES,
    LIMITS,
    init,
    open,
    close,
    toggle,
    isOpen,
    refreshState,
    captureState,
    captureScreenshot,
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
      runtimeErrors.length = 0;
      recentEvents.length = 0;
      frameSamples.fill(0);
      frameCount = 0;
      frameCursor = 0;
      frameSum = 0;
      lastCapturedState = null;
      lastScreenshot = null;
      lastSubmittedReportId = '';
      modalOpen = false;
      openedFromPause = false;
      returnFocusEl = null;
      submitting = false;
    },
  };

  global.FeedbackReporter = FeedbackReporter;
})(typeof window !== 'undefined' ? window : globalThis);
