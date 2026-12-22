'use strict';
(function (global) {
  const samples = new Float64Array(180);
  const refresh = 1000 / 30;
  const stats = {
    fps: 0,
    p50FrameMs: 0,
    p95FrameMs: 0,
    p99FrameMs: 0,
    rttMs: 0,
    lossPct: 0,
    dprScale: 1,
    catchupStepsLast: 0,
    catchupStepsTotal: 0,
    catchupStepsMax: 0,
    adaptiveTier: 0,
    adaptiveBadge: '',
  };
  let panel, fields, aqBadgeEl, renderer, baseline = 1;
  let visible = false, dynamic = false;
  let count = 0, cursor = 0, sum = 0, paintMs = 0, elapsed = 0, goodWindows = 0;

  function init(container) {
    if (!global.document) return;
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'perf-diag';
      panel.setAttribute('aria-label', '渲染与网络诊断');
      panel.style.cssText = 'position:fixed;z-index:180;top:calc(env(safe-area-inset-top) + 8px);left:50%;' +
        'transform:translate3d(-50%,0,0);contain:layout style paint;pointer-events:none;' +
        'font:600 clamp(10px,1.7vw,12px)/24px monospace;font-variant-numeric:tabular-nums;' +
        'background:#08111ee6;color:#d2eeee;border-radius:5px;white-space:nowrap;max-width:100vw';
      fields = ['FPS', 'P95', 'RTT', '丢包', 'DPR'].map(function (label) {
        const cell = document.createElement('span');
        cell.style.cssText = 'display:inline-block;min-width:6.1em;text-align:center';
        cell.append(label + ' ');
        const value = document.createElement('b');
        cell.appendChild(value);
        panel.appendChild(cell);
        return value;
      });
      aqBadgeEl = document.createElement('span');
      aqBadgeEl.id = 'perf-diag-aq';
      aqBadgeEl.style.cssText = 'display:none;padding:0 6px;margin-left:4px;border-radius:3px;background:#f59e0b33;color:#fcd34d;font-weight:700';
      panel.appendChild(aqBadgeEl);
    }
    (container || document.body).appendChild(panel);
    setVisible(visible);
  }

  function paint() {
    if (!visible || !fields) return;
    const aq = global.AdaptiveGfx && typeof global.AdaptiveGfx.getState === 'function' ? global.AdaptiveGfx.getState() : null;
    const effScale = aq ? aq.worldRenderScale : stats.dprScale;
    const text = [stats.fps.toFixed(0), stats.p95FrameMs.toFixed(1) + 'ms',
      Math.round(stats.rttMs) + 'ms', stats.lossPct.toFixed(1) + '%', effScale.toFixed(2)];
    fields.forEach(function (field, i) {
      if (field.textContent !== text[i]) field.textContent = text[i];
    });
    if (aqBadgeEl) {
      const badge = aq && aq.tier > 0 ? ('AQ T' + aq.tier) : '';
      stats.adaptiveTier = aq ? aq.tier : 0;
      stats.adaptiveBadge = badge;
      if (badge) {
        if (aqBadgeEl.textContent !== badge) aqBadgeEl.textContent = badge;
        if (aqBadgeEl.style.display !== 'inline-block') aqBadgeEl.style.display = 'inline-block';
      } else if (aqBadgeEl.style.display !== 'none') {
        aqBadgeEl.style.display = 'none';
      }
    }
  }

  function setVisible(show) {
    visible = !!show;
    if (panel) panel.hidden = !visible;
    paint();
  }

  function applyScale(value) {
    const scale = Math.min(1, Math.max(0.65, Math.round(value * 100) / 100));
    if (scale === stats.dprScale) return;
    stats.dprScale = scale;
    if (renderer && renderer.setPixelRatio) renderer.setPixelRatio(baseline * scale);
  }

  function recordCatchup(steps) {
    const n = Math.max(0, Math.floor(Number(steps) || 0));
    stats.catchupStepsLast = n;
    if (n > 0) {
      stats.catchupStepsTotal += n;
      if (n > stats.catchupStepsMax) stats.catchupStepsMax = n;
    }
  }

  function recordFrame(dtMs, target, catchupSteps) {
    if (catchupSteps !== undefined) recordCatchup(catchupSteps);
    if (!visible && !dynamic) return;
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 1000) return;
    if (target && target !== renderer) {
      const ratio = target.getPixelRatio ? target.getPixelRatio() : global.devicePixelRatio;
      baseline = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
      renderer = target;
      if (stats.dprScale !== 1 && target.setPixelRatio) target.setPixelRatio(baseline * stats.dprScale);
    }
    if (count === samples.length) sum -= samples[cursor];
    else count++;
    samples[cursor] = dtMs;
    cursor = (cursor + 1) % samples.length;
    sum += dtMs;
    paintMs += dtMs;
    elapsed += dtMs;
    if (paintMs < refresh && !dynamic) return;
    if (paintMs >= refresh) paintMs %= refresh;
    stats.fps = 1000 * count / sum;
    const sorted = samples.slice(0, count).sort();
    const mid = sorted.length >> 1;
    stats.p50FrameMs = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
    stats.p95FrameMs = sorted[Math.max(0, Math.ceil(count * 0.95) - 1)];
    stats.p99FrameMs = sorted[Math.max(0, Math.ceil(count * 0.99) - 1)];

    // A slow window reduces resolution. Recovery requires two stable windows.
    if (dynamic && elapsed >= 1000 && count >= 12) {
      elapsed = 0;
      goodWindows = stats.p95FrameMs < 15 ? goodWindows + 1 : 0;
      if (stats.p95FrameMs > 21) applyScale(stats.dprScale - 0.05);
      else if (goodWindows >= 2) {
        goodWindows = 0;
        applyScale(stats.dprScale + 0.05);
      }
    }
    paint();
  }

  function setDynamicDprEnabled(enabled) {
    if (dynamic === !!enabled) return;
    dynamic = !!enabled;
    elapsed = goodWindows = 0;
    if (!dynamic) applyScale(1);
  }

  global.PerfDiag = {
    init, recordFrame, recordCatchup, setVisible, setDynamicDprEnabled,
    recordNet: function (rtt, loss) {
      stats.rttMs = Number.isFinite(rtt) ? Math.max(0, rtt) : 0;
      stats.lossPct = Number.isFinite(loss) ? Math.max(0, Math.min(100, loss)) : 0;
    },
    getSnapshot: function () {
      const aq = global.AdaptiveGfx && typeof global.AdaptiveGfx.getTelemetry === 'function'
        ? global.AdaptiveGfx.getTelemetry()
        : null;
      const p50Ms = aq && aq.samples > 0 ? aq.p50Ms : Math.round(stats.p50FrameMs * 100) / 100;
      const p95Ms = aq && aq.samples > 0 ? aq.p95Ms : Math.round(stats.p95FrameMs * 100) / 100;
      const p99Ms = aq && aq.samples > 0 ? aq.p99Ms : Math.round(stats.p99FrameMs * 100) / 100;
      return {
        ...stats,
        p50Ms,
        p95Ms,
        p99Ms,
        p95FrameMs: stats.p95FrameMs || p95Ms,
        catchupStepsTotal: aq ? Math.max(stats.catchupStepsTotal, aq.catchupStepsTotal) : stats.catchupStepsTotal,
        catchupStepsMax: aq ? Math.max(stats.catchupStepsMax, aq.catchupStepsMax) : stats.catchupStepsMax,
        adaptive: aq ? {
          enabled: aq.enabled,
          tier: aq.tier,
          badge: aq.badge,
          decorScale: aq.decorScale,
          shadowsEnabled: aq.shadowsEnabled,
          shadowScale: aq.shadowScale,
          worldRenderScale: aq.worldRenderScale,
          tacticalSmokeLocked: true,
          collisionLocked: true,
          transitions: aq.transitions,
        } : null,
      };
    },
    dispose: function () {
      setDynamicDprEnabled(false);
      if (panel) panel.remove();
      panel = fields = aqBadgeEl = renderer = null;
      visible = false;
      sum = cursor = count = paintMs = elapsed = goodWindows = 0;
      stats.fps = stats.p50FrameMs = stats.p95FrameMs = stats.p99FrameMs = stats.rttMs = stats.lossPct = 0;
      stats.catchupStepsLast = stats.catchupStepsTotal = stats.catchupStepsMax = 0;
      stats.adaptiveTier = 0;
      stats.adaptiveBadge = '';
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
