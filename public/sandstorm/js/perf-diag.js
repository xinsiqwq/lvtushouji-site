'use strict';
(function (global) {
  const samples = new Float64Array(180);
  const refresh = 1000 / 30;
  const stats = { fps: 0, p95FrameMs: 0, rttMs: 0, lossPct: 0, dprScale: 1 };
  let panel, fields, renderer, baseline = 1;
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
    }
    (container || document.body).appendChild(panel);
    setVisible(visible);
  }

  function paint() {
    if (!visible || !fields) return;
    const text = [stats.fps.toFixed(0), stats.p95FrameMs.toFixed(1) + 'ms',
      Math.round(stats.rttMs) + 'ms', stats.lossPct.toFixed(1) + '%', stats.dprScale.toFixed(2)];
    fields.forEach(function (field, i) {
      if (field.textContent !== text[i]) field.textContent = text[i];
    });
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

  function recordFrame(dtMs, target) {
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
    if (paintMs < refresh) return;
    paintMs %= refresh;
    stats.fps = 1000 * count / sum;
    stats.p95FrameMs = samples.slice(0, count).sort()[Math.ceil(count * 0.95) - 1];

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
    init, recordFrame, setVisible, setDynamicDprEnabled,
    recordNet: function (rtt, loss) {
      stats.rttMs = Number.isFinite(rtt) ? Math.max(0, rtt) : 0;
      stats.lossPct = Number.isFinite(loss) ? Math.max(0, Math.min(100, loss)) : 0;
    },
    getSnapshot: function () { return { ...stats }; },
    dispose: function () {
      setDynamicDprEnabled(false);
      if (panel) panel.remove();
      panel = fields = renderer = null;
      visible = false;
      sum = cursor = count = paintMs = elapsed = goodWindows = 0;
      stats.fps = stats.p95FrameMs = stats.rttMs = stats.lossPct = 0;
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
