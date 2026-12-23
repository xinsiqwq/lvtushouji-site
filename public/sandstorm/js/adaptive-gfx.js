'use strict';
// ======================================================================
//  adaptive-gfx.js —— E04 自适应画质调节器（4 级渐进降档 + 迟滞防抖 + 公平性锁定）
// ======================================================================
(function (global) {
  const TIERS = Object.freeze([
    Object.freeze({ tier: 0, label: 'T0', name: '原生画质', decorScale: 1.0, shadowsEnabled: true, shadowScale: 1.0, worldRenderScale: 1.0 }),
    Object.freeze({ tier: 1, label: 'T1', name: '削减装饰粒子', decorScale: 0.45, shadowsEnabled: true, shadowScale: 1.0, worldRenderScale: 1.0 }),
    Object.freeze({ tier: 2, label: 'T2', name: '降低动态阴影', decorScale: 0.25, shadowsEnabled: false, shadowScale: 0.5, worldRenderScale: 1.0 }),
    Object.freeze({ tier: 3, label: 'T3', name: '世界分辨率缩放', decorScale: 0.2, shadowsEnabled: false, shadowScale: 0.5, worldRenderScale: 0.72 }),
  ]);

  const MAX_SAMPLES = 180;
  const MAX_TRANSITIONS = 64;

  const samples = new Float64Array(MAX_SAMPLES);
  let sampleCount = 0;
  let sampleCursor = 0;
  let sampleSum = 0;

  let enabled = true;
  let downThresholdMs = 22.0;
  let upThresholdMs = 13.5;
  let sustainDownSec = 2.0;
  let recoveryWaitSec = 6.0;

  let currentTier = 0;
  let overSec = 0;
  let underSec = 0;
  let lastFrameMs = 0;
  let p50Ms = 0;
  let p95Ms = 0;
  let p99Ms = 0;
  let avgMs = 0;
  let fps = 0;

  let catchupStepsLast = 0;
  let catchupStepsTotal = 0;
  let catchupStepsMax = 0;
  let expectedStepsLast = 1;
  let backlogStepsLast = 0;
  let clockSec = 0;
  let transitions = [];

  function clampNum(v, lo, hi, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return n < lo ? lo : n > hi ? hi : n;
  }

  function round2(v) {
    return Math.round((Number(v) || 0) * 100) / 100;
  }

  function computePercentiles() {
    if (sampleCount <= 0) {
      p50Ms = 0;
      p95Ms = 0;
      p99Ms = 0;
      avgMs = 0;
      fps = 0;
      return;
    }
    const arr = Array.from(samples.subarray(0, sampleCount));
    arr.sort((a, b) => a - b);
    const pickPct = (p) => {
      const idx = Math.max(0, Math.min(arr.length - 1, Math.ceil(arr.length * p) - 1));
      return round2(arr[idx]);
    };
    const mid = arr.length >> 1;
    p50Ms = arr.length % 2 === 1
      ? round2(arr[mid])
      : round2((arr[mid - 1] + arr[mid]) * 0.5);
    p95Ms = pickPct(0.95);
    p99Ms = pickPct(0.99);
    avgMs = round2(sampleSum / sampleCount);
    fps = avgMs > 0 ? round2(1000 / avgMs) : 0;
  }

  function recordTransition(fromTier, toTier, reason) {
    if (fromTier === toTier) return;
    transitions.push({
      atSec: round2(clockSec),
      from: fromTier,
      to: toTier,
      reason: String(reason || 'auto'),
      frameMs: round2(lastFrameMs),
      p50Ms,
      p95Ms,
      p99Ms,
      catchupSteps: catchupStepsLast,
    });
    if (transitions.length > MAX_TRANSITIONS) {
      transitions.splice(0, transitions.length - MAX_TRANSITIONS);
    }
  }

  function getTierSpec() {
    return TIERS[enabled ? currentTier : 0] || TIERS[0];
  }

  function configure(cfg) {
    if (!cfg || typeof cfg !== 'object') return getState();
    if (cfg.downThresholdMs !== undefined) {
      downThresholdMs = clampNum(cfg.downThresholdMs, 14, 60, 22.0);
    }
    if (cfg.upThresholdMs !== undefined) {
      upThresholdMs = clampNum(cfg.upThresholdMs, 5, 40, 13.5);
    }
    if (upThresholdMs >= downThresholdMs - 1) {
      upThresholdMs = Math.max(5, round2(downThresholdMs - 2));
    }
    if (cfg.sustainDownSec !== undefined) {
      sustainDownSec = clampNum(cfg.sustainDownSec, 0.25, 15, 2.0);
    }
    if (cfg.recoveryWaitSec !== undefined) {
      recoveryWaitSec = clampNum(cfg.recoveryWaitSec, 0.5, 30, 6.0);
    }
    if (cfg.enabled !== undefined) {
      setEnabled(!!cfg.enabled);
    }
    return getState();
  }

  function syncFromSettings(settingsData) {
    const src = settingsData || (global.Settings && global.Settings.data);
    if (!src || typeof src !== 'object') return getState();
    return configure({
      enabled: src.adaptiveQuality !== false,
      downThresholdMs: src.adaptiveDownMs !== undefined ? src.adaptiveDownMs : downThresholdMs,
      upThresholdMs: src.adaptiveUpMs !== undefined ? src.adaptiveUpMs : upThresholdMs,
      recoveryWaitSec: src.adaptiveRecoverySec !== undefined ? src.adaptiveRecoverySec : recoveryWaitSec,
    });
  }

  function setEnabled(nextEnabled) {
    const flag = !!nextEnabled;
    if (enabled === flag) return getState();
    enabled = flag;
    overSec = 0;
    underSec = 0;
    if (!enabled && currentTier !== 0) {
      const prev = currentTier;
      currentTier = 0;
      recordTransition(prev, 0, 'disabled');
    }
    return getState();
  }

  function tick(frameMs, catchupSteps, opts) {
    const ms = Number(frameMs);
    const validMs = Number.isFinite(ms) && ms > 0 && ms <= 1000;
    const steps = Math.max(0, Math.floor(Number(catchupSteps) || 0));

    catchupStepsLast = steps;
    if (steps > 0) {
      catchupStepsTotal += steps;
      if (steps > catchupStepsMax) catchupStepsMax = steps;
    }

    if (validMs) {
      lastFrameMs = round2(ms);
      if (sampleCount === MAX_SAMPLES) {
        sampleSum -= samples[sampleCursor];
      } else {
        sampleCount++;
      }
      samples[sampleCursor] = ms;
      sampleCursor = (sampleCursor + 1) % MAX_SAMPLES;
      sampleSum += ms;
      computePercentiles();
    }

    const rawDtSec = opts && Number.isFinite(Number(opts.dtSec))
      ? Number(opts.dtSec)
      : (validMs ? ms / 1000 : 0);
    const dtSec = clampNum(rawDtSec, 0, 0.25, 0);
    clockSec += dtSec;

    let changed = false;
    if (!enabled) {
      if (currentTier !== 0) {
        const prev = currentTier;
        currentTier = 0;
        overSec = 0;
        underSec = 0;
        recordTransition(prev, 0, 'disabled');
        changed = true;
      }
      return Object.assign(getState(), { changed });
    }

    if (!validMs || dtSec <= 0) {
      return Object.assign(getState(), { changed: false });
    }

    const tickHz = (opts && Number.isFinite(Number(opts.tickHz)) && Number(opts.tickHz) > 0)
      ? Number(opts.tickHz)
      : (typeof global.TICK === 'number' && global.TICK > 0 ? Math.round(1 / global.TICK) : 128);
    // At 128Hz fixed-step (7.8125ms), a normal 100 FPS (10ms) frame legitimately runs 1 or 2 substeps.
    // Only steps exceeding expectedSteps represent genuine simulation catch-up backlog.
    const expectedSteps = Math.max(1, Math.ceil((ms / 1000) * tickHz));
    const backlogSteps = Math.max(0, steps - expectedSteps);
    expectedStepsLast = expectedSteps;
    backlogStepsLast = backlogSteps;

    const heavyCatchup = steps >= 4 || backlogSteps >= 2;
    const isSlow = ms > downThresholdMs || heavyCatchup;
    const isFast = ms < upThresholdMs && backlogSteps === 0 && steps <= expectedSteps;

    if (isSlow) {
      overSec += dtSec;
      underSec = 0;
      if (overSec >= sustainDownSec && currentTier < TIERS.length - 1) {
        const prev = currentTier;
        currentTier += 1;
        overSec = 0;
        underSec = 0;
        recordTransition(prev, currentTier, heavyCatchup && ms <= downThresholdMs ? 'catchup' : 'frame_budget');
        changed = true;
      }
    } else if (isFast) {
      overSec = 0;
      if (currentTier > 0) {
        underSec += dtSec;
        if (underSec >= recoveryWaitSec) {
          const prev = currentTier;
          currentTier -= 1;
          underSec = 0;
          overSec = 0;
          recordTransition(prev, currentTier, 'recovery');
          changed = true;
        }
      } else {
        underSec = 0;
      }
    } else {
      // Deadband between upThresholdMs and downThresholdMs: prevent tier oscillation
      overSec = Math.max(0, overSec - dtSec * 0.5);
      underSec = 0;
    }

    return Object.assign(getState(), { changed });
  }

  function applyToWorldRenderer(target, baseOpts) {
    if (!target || typeof target !== 'object') return false;
    const spec = getTierSpec();
    const opts = baseOpts && typeof baseOpts === 'object' ? baseOpts : {};
    const basePr = clampNum(opts.basePixelRatio, 0.25, 4, 1);
    const userScale = clampNum(opts.userRenderScale, 0.5, 1.5, 1);
    const width = Math.max(1, Math.floor(Number(opts.width) || (typeof global.innerWidth === 'number' ? global.innerWidth : 1280)));
    const height = Math.max(1, Math.floor(Number(opts.height) || (typeof global.innerHeight === 'number' ? global.innerHeight : 720)));
    const baseShadows = opts.baseShadowsEnabled !== false;

    const effectivePr = basePr * userScale * spec.worldRenderScale;
    const renderer = target.renderer || target;
    if (renderer && typeof renderer.setPixelRatio === 'function') {
      renderer.setPixelRatio(effectivePr);
    }
    if (renderer && typeof renderer.setSize === 'function') {
      renderer.setSize(width, height);
    }
    if (renderer && renderer.shadowMap) {
      renderer.shadowMap.enabled = baseShadows && spec.shadowsEnabled;
    }
    if (target.sun && 'castShadow' in target.sun) {
      target.sun.castShadow = baseShadows && spec.shadowsEnabled;
    }
    if (target.composer && typeof target.composer.setSize === 'function' && renderer && typeof renderer.getDrawingBufferSize === 'function') {
      const sz = typeof global.THREE !== 'undefined' && global.THREE.Vector2
        ? renderer.getDrawingBufferSize(new global.THREE.Vector2())
        : renderer.getDrawingBufferSize({ x: width, y: height });
      const bw = Math.max(1, Math.floor(sz.x || width));
      const bh = Math.max(1, Math.floor(sz.y || height));
      target.composer.setSize(bw, bh);
      if (target.final && target.final.uniforms && target.final.uniforms.res && target.final.uniforms.res.value && typeof target.final.uniforms.res.value.set === 'function') {
        target.final.uniforms.res.value.set(bw, bh);
      }
      if (target.fxaa && target.fxaa.material && target.fxaa.material.uniforms) {
        const u = target.fxaa.material.uniforms;
        if (u.resolution && u.resolution.value && typeof u.resolution.value.set === 'function') {
          u.resolution.value.set(1 / bw, 1 / bh);
        }
        if (u.res && u.res.value && typeof u.res.value.set === 'function') {
          u.res.value.set(bw, bh);
        }
      }
    }
    return true;
  }

  function getState() {
    const spec = getTierSpec();
    return {
      enabled,
      tier: spec.tier,
      label: spec.label,
      tierName: spec.name,
      badge: spec.tier > 0 ? ('AQ ' + spec.label) : '',
      decorScale: spec.decorScale,
      shadowsEnabled: spec.shadowsEnabled,
      shadowScale: spec.shadowScale,
      worldRenderScale: spec.worldRenderScale,
      // Fairness guarantees: tactical smoke opacity, weather fog occlusion, collision/physics, and HUD/reticle/text DPR are NEVER downgraded
      tacticalSmokeLocked: true,
      collisionLocked: true,
      weatherFogLocked: true,
      hudDprLocked: true,
      downThresholdMs,
      upThresholdMs,
      sustainDownSec,
      recoveryWaitSec,
      overSec: round2(overSec),
      underSec: round2(underSec),
      samples: sampleCount,
      fps,
      avgMs,
      p50Ms,
      p95Ms,
      p99Ms,
      lastFrameMs,
      catchupStepsLast,
      catchupStepsTotal,
      catchupStepsMax,
      expectedStepsLast,
      backlogStepsLast,
      transitions: transitions.map((t) => Object.assign({}, t)),
    };
  }

  function reset(opts) {
    sampleCount = 0;
    sampleCursor = 0;
    sampleSum = 0;
    samples.fill(0);
    currentTier = 0;
    overSec = 0;
    underSec = 0;
    lastFrameMs = 0;
    p50Ms = 0;
    p95Ms = 0;
    p99Ms = 0;
    avgMs = 0;
    fps = 0;
    catchupStepsLast = 0;
    catchupStepsTotal = 0;
    catchupStepsMax = 0;
    expectedStepsLast = 1;
    backlogStepsLast = 0;
    clockSec = 0;
    transitions = [];
    if (opts && opts.resetConfig) {
      enabled = true;
      downThresholdMs = 22.0;
      upThresholdMs = 13.5;
      sustainDownSec = 2.0;
      recoveryWaitSec = 6.0;
    }
    return getState();
  }

  const api = {
    TIERS,
    tacticalSmokeLocked: true,
    collisionLocked: true,
    weatherFogLocked: true,
    hudDprLocked: true,
    configure,
    syncFromSettings,
    setEnabled,
    isEnabled() { return enabled; },
    tick,
    applyToWorldRenderer,
    getTier() { return getTierSpec().tier; },
    getDecorScale() { return getTierSpec().decorScale; },
    getWorldRenderScale() { return getTierSpec().worldRenderScale; },
    getShadowScale() { return getTierSpec().shadowScale; },
    areShadowsEnabled() { return getTierSpec().shadowsEnabled; },
    getBadgeText() { const t = getTierSpec().tier; return t > 0 ? ('AQ T' + t) : ''; },
    getState,
    getTelemetry: getState,
    getSnapshot: getState,
    reset,
  };

  if (global.Settings && global.Settings.data) {
    syncFromSettings(global.Settings.data);
  }

  global.AdaptiveGfx = api;
})(typeof window !== 'undefined' ? window : globalThis);
