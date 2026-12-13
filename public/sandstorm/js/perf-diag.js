'use strict';
// Track B (Codex) owns this file — replace stub with 30Hz persistent-skeleton FPS/RTT/loss diagnostics & dynamic DPR.
(function (global) {
  var state = { fps: 60, p95FrameMs: 16.7, rttMs: 0, lossPct: 0, dprScale: 1 };
  global.PerfDiag = {
    init: function () {},
    recordFrame: function () {},
    recordNet: function (rtt, loss) {
      state.rttMs = Number(rtt) || 0;
      state.lossPct = Number(loss) || 0;
    },
    setVisible: function () {},
    setDynamicDprEnabled: function () {},
    getSnapshot: function () {
      return {
        fps: state.fps,
        p95FrameMs: state.p95FrameMs,
        rttMs: state.rttMs,
        lossPct: state.lossPct,
        dprScale: state.dprScale,
      };
    },
    dispose: function () {},
  };
})(typeof window !== 'undefined' ? window : globalThis);
