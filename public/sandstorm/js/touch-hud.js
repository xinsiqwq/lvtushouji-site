'use strict';
// Track B (Codex) owns this file — replace stub with mobile dual-stick touch HUD layout.
(function (global) {
  global.TouchHud = {
    init: function () {},
    setVisible: function () {},
    isTouchDevice: function () {
      return typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
    },
    dispose: function () {},
  };
})(typeof window !== 'undefined' ? window : globalThis);
